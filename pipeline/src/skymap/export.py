"""Writes the files the web page reads. Follows docs/data-format.md."""

import argparse
import gzip
import hashlib
import json
from pathlib import Path

import numpy as np
import polars as pl
from numba import njit

from skymap.config import ROOT, Field, Venue, load_venues
from skymap.graph import Tables, graph_of, read_tables
from skymap.labels import find_regions, name_regions, place_regions
from skymap.layout import LAYOUT_DIR, Layout, read_layout
from skymap.sphere import hilbert_index

DEFAULT_OUT = ROOT.parent / "web" / "public" / "data"
FORMAT = 1
MOST_AUTHORS = 255


def _low_high(values: np.ndarray) -> list[np.ndarray]:
    values = values.astype(np.int64) % 65536
    return [(values & 255).astype(np.uint8), (values >> 8).astype(np.uint8)]


def pack_stars(u, v, flags, field, country, institution, default_papers) -> bytes:
    steps = [np.diff(value.astype(np.int64), prepend=0) for value in (u, v)]
    small = [value.astype(np.uint8) for value in (flags, field, country)]
    wide = [np.minimum(value, 65535) for value in (institution, default_papers)]
    columns = [*_low_high(steps[0]), *_low_high(steps[1]), *small, *_low_high(wide[0]), *_low_high(wide[1])]
    return b"".join(column.tobytes() for column in columns)


@njit(cache=True)
def _write_varints(values: np.ndarray) -> np.ndarray:
    data = np.empty(len(values) * 5, dtype=np.uint8)
    at = 0
    for value in values:
        while value >= 128:
            data[at] = (value & 127) | 128
            value >>= 7
            at += 1
        data[at] = value
        at += 1
    return data[:at]


def pack_events(author_count: np.ndarray, author: np.ndarray) -> bytes:
    """`author` holds the star indexes paper by paper, in ascending order inside each paper."""
    first = np.concatenate([[0], np.cumsum(author_count)[:-1]]).astype(np.int64)
    step = np.diff(author.astype(np.int64), prepend=0)
    jump = np.diff(author[first].astype(np.int64), prepend=0)
    step[first] = (jump << 1) ^ (jump >> 63)
    return author_count.astype(np.uint8).tobytes() + _write_varints(step).tobytes()


def _countries(tables: Tables) -> list[str]:
    known = set(tables.stars["country"].unique()) | set(tables.institutions["country"].unique())
    countries = ["Unknown", *sorted(known - {""})]
    if len(countries) > 256:
        raise ValueError(f"{len(countries)} countries do not fit in one byte")
    return countries


def _country_ids(column: pl.Series, countries: list[str]) -> np.ndarray:
    return column.replace_strict({"": 0} | {name: i for i, name in enumerate(countries) if i}).to_numpy()


def _order_papers(tables: Tables, new_star: np.ndarray) -> tuple[pl.DataFrame, np.ndarray, np.ndarray]:
    """Editions with their paper counts, then the author count and authors of each paper in file order.

    Inside an edition, papers follow the place of their first author in the sky, which packs better.
    """
    authorships = (
        tables.authorships.select("paper", star=pl.Series(new_star[tables.authorships["star"].to_numpy()]))
        .sort("paper", "star")
        .filter(pl.int_range(pl.len()).over("paper") < MOST_AUTHORS)
    )
    papers = authorships.group_by("paper", maintain_order=True).agg(
        first=pl.col("star").first(), authors=pl.len()
    )
    papers = papers.join(tables.papers.select("paper", "edition"), on="paper")
    editions = (
        tables.editions.join(papers.group_by("edition").agg(papers=pl.len()), on="edition")
        .sort("start", "name", "type", "edition")
        .with_row_index("place")
    )
    papers = (
        papers.join(editions.select("edition", "place"), on="edition")
        .sort("place", "first", "paper")
        .with_row_index("position")
    )
    author = authorships.join(papers.select("paper", "position"), on="paper").sort("position", "star")
    return editions, papers["authors"].to_numpy(), author["star"].to_numpy()


def _json(value) -> bytes:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()


def export(
    tables: Tables, layout: Layout, regions: list[dict], fields: list[Field], venues: list[Venue], out: Path
) -> dict:
    """Write every file into `out` and return the manifest."""
    order = np.argsort(hilbert_index(layout.u, layout.v), kind="stable")
    new_star = np.empty(len(order), dtype=np.int64)
    new_star[order] = np.arange(len(order))
    stars = tables.stars[order]
    countries = _countries(tables)
    flags = (
        layout.bright[order].astype(np.uint8)
        | (~stars["confirmed"].to_numpy()).astype(np.uint8) << 1
        | stars["fragment"].to_numpy().astype(np.uint8) << 2
    )
    editions, author_count, author = _order_papers(tables, new_star)
    venue_id = {venue.key: i for i, venue in enumerate(venues)}

    support = np.minimum(stars["institution_support"].to_numpy(), 255).astype(np.uint8)
    contents = {
        "stars": pack_stars(
            layout.u[order],
            layout.v[order],
            flags,
            stars["field"].to_numpy(),
            _country_ids(stars["country"], countries),
            stars["institution"].to_numpy(),
            stars["default_papers"].to_numpy(),
        ),
        "editions": _json(
            {
                "name": editions["name"].to_list(),
                "city": editions["city"].to_list(),
                "venues": [[venue_id[key] for key in keys] for keys in editions["venues"]],
                "type": editions["type"].to_list(),
                "start": editions["start"].to_list(),
                "end": editions["end"].to_list(),
                "dated": editions["dated"].cast(pl.Int8).to_list(),
                "papers": editions["papers"].to_list(),
            }
        ),
        "events": pack_events(author_count, author),
        "names": "\n".join(stars["name"]).encode(),
        "institutions": _json(
            {
                "name": tables.institutions["name"].to_list(),
                "country": _country_ids(tables.institutions["country"], countries).tolist(),
            }
        ),
        "regions": _json(regions),
        "details": support.tobytes() + "\n".join(stars["pid"]).encode(),
    }
    endings = {"stars": "bin.gz", "events": "bin.gz", "details": "bin.gz", "names": "txt.gz"}
    files = {}
    out.mkdir(parents=True, exist_ok=True)
    for name, content in contents.items():
        ending = endings.get(name, "json")
        if ending.endswith("gz"):
            content = gzip.compress(content, compresslevel=9, mtime=0)
        files[name] = f"{name}.{hashlib.sha256(content).hexdigest()[:8]}.{ending}"
        (out / files[name]).write_bytes(content)

    manifest = {
        "format": FORMAT,
        "dataDate": tables.data_date,
        "counts": {
            "stars": len(stars),
            "researchers": int((~stars["fragment"]).sum()),
            "papers": len(author_count),
            "authorships": len(author),
        },
        "radius": {"bright": layout.radii.bright, "faint": layout.radii.faint},
        "fields": [{"id": i, "key": field.key, "name": field.name} for i, field in enumerate(fields)],
        "venues": [
            {"id": i, "key": venue.key, "name": venue.name, "field": venue.field}
            for i, venue in enumerate(venues)
        ],
        "countries": countries,
        "partialYears": [int(tables.data_date[:4])],
        "files": files,
    }
    path = out / "manifest.json"
    if path.exists():
        for old in set(json.loads(path.read_text())["files"].values()) - set(files.values()):
            (out / old).unlink(missing_ok=True)
    path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
    return manifest


def add_arguments(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--layout", default="middle", help="folder name inside data/layouts")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT, help="folder to write into")


def run(args: argparse.Namespace) -> None:
    tables = read_tables()
    fields, venues = load_venues()
    folder = LAYOUT_DIR / args.layout
    if not (folder / "layout.json").exists():
        raise SystemExit(f"There is no {folder}. Run: uv run skymap layout --density {args.layout}")
    if json.loads((folder / "layout.json").read_text())["settings"]["tables"] != tables.fingerprint():
        raise SystemExit(
            f"{folder} was made from other tables. Run: uv run skymap layout --density {args.layout}"
        )
    layout = read_layout(folder)
    regions = name_regions(find_regions(tables, graph_of(tables), fields, venues))
    manifest = export(tables, layout, place_regions(regions, layout), fields, venues, args.out)
    print(f"{args.out}: {manifest['counts']}")
    for name, file in manifest["files"].items():
        print(f"  {name:13}{(args.out / file).stat().st_size / 1e6:6.2f} MB")
