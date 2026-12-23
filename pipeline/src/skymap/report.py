"""Describe the built tables in data/build/report.md, so that a person can check them."""

import argparse
import json
from collections.abc import Iterable, Sequence
from pathlib import Path

import polars as pl

from skymap.config import BUILD_DIR, load_venues, read_meta
from skymap.dates import from_days
from skymap.papers import DEFAULT_TYPES, TYPES, paper_years

# The counts when the tables were last checked by hand, on 2026-12-23. A large difference needs a new look.
CHECKED = {"papers": 393_833, "author pages": 374_851, "authorships": 1_628_311, "stars": 415_065}

# Well-known people who share their name with others. Each should be one star with at least five papers.
NAMED_CASES = ["60/826-1", "39/3245-1", "89/579-1", "36/4118"]

MANY_PAPERS = 5


def table(header: Sequence[str], rows: Iterable[Sequence]) -> str:
    def line(cells: Iterable) -> str:
        shown = (f"{cell:,}" if type(cell) is int else str(cell).replace("|", "/") for cell in cells)
        return "| " + " | ".join(shown) + " |"

    return "\n".join([line(header), line("---" for _ in header), *(line(row) for row in rows)])


def percent(part: float, whole: float) -> str:
    return f"{100 * part / whole:.1f}%" if whole else "-"


def compare_with_checked(tables: dict[str, pl.DataFrame], notes: dict) -> str:
    found = {
        "papers": tables["papers"].height,
        "author pages": notes["author_pages"],
        "authorships": tables["authorships"].height,
        "stars": tables["stars"].height,
    }
    rows = [(name, CHECKED[name], count, f"{count - CHECKED[name]:+,}") for name, count in found.items()]
    return table(["", "Last checked", "Now", "Difference"], rows)


def papers_by_venue(papers: pl.DataFrame) -> str:
    fields, venues = load_venues()
    counts = {
        key: rest
        for key, *rest in papers.explode("venues")
        .group_by("venues")
        .agg(pl.len(), pl.col("default").sum(), pl.col("year").min(), pl.col("year").max().alias("last"))
        .rows()
    }
    rows = []
    for venue in venues:
        total, default, first, last = counts.get(venue.key, (0, 0, "-", "-"))
        rows.append((fields[venue.field].name, venue.name, total, default, str(first), str(last)))
    return table(["Field", "Venue", "Papers", "Shown by default", "First year", "Last year"], rows)


def papers_by_year(papers: pl.DataFrame) -> str:
    counts = papers.group_by("year").agg(pl.len(), pl.col("default").sum()).sort("year")
    return table(
        ["Year", "Papers", "Shown by default"], [(str(year), *rest) for year, *rest in counts.rows()]
    )


def papers_by_type(papers: pl.DataFrame) -> str:
    counts = dict(papers.group_by("type").len().rows())
    shown = [
        (name, counts.get(index, 0), "yes" if index in DEFAULT_TYPES else "no")
        for index, name in enumerate(TYPES)
    ]
    return table(["Type", "Papers", "Shown by default"], shown)


def short_papers(notes: dict) -> str:
    moved, left = notes["short_reports"], notes["many_short"]
    return "\n\n".join(
        [
            f"{sum(note['short'] for note in moved):,} short reports in {len(moved)} main volumes count as "
            "companion papers. The pages and the longest length are set in venues.toml.",
            table(
                ["Volume", "Papers", "Short reports", "Title"],
                [(note["volume"], note["papers"], note["short"], note["title"]) for note in moved],
            ),
            "These main volumes also have many papers of three pages or fewer, but no setting. Check whether "
            "short papers were regular papers there.",
            table(
                ["Volume", "Papers", "Short papers", "Title"],
                [(note["volume"], note["papers"], note["short"], note["title"]) for note in left],
            ),
        ]
    )


def edition_checks(notes: dict) -> str:
    apart = [
        (note["name"], note["city"], f"{note['start']} to {note['end']}", note["main"], note["main_city"],
         f"{note['main_start']} to {note['main_end']}")
        for note in notes["apart"]
    ]  # fmt: skip
    same = [f"{note['name']} ({note['city']}, {note['start']})" for note in notes["same_name"]]
    odd = [
        (note["name"], note["city"], note["start"], note["end"], note["days"]) for note in notes["odd_length"]
    ]
    return "\n\n".join(
        [
            "Side volumes in another city than their main conference, or on days that are not close to it:",
            table(["Edition", "City", "Days", "Main edition", "Its city", "Its days"], apart),
            "Editions of a single day or of more than nine days:",
            table(["Edition", "City", "Start", "End", "Days"], odd),
            f"Editions that share their name with another one: {', '.join(same) or 'none'}.",
        ]
    )


def institution_checks(notes: dict) -> str:
    foreign = [
        (note["source"], note["source_name"], note["country"], note["people"], note["judged"],
         note["at_home"], note["other"], note["abroad"])
        for note in notes["foreign_co_authors"]
    ]  # fmt: skip
    small: dict[str, list[dict]] = {}
    for note in notes["small_countries"]:
        small.setdefault(note["country"], []).append(note)
    return "\n\n".join(
        [
            "Institutions whose people write mostly with people of one other country. Many are right, such "
            "as universities in small countries. The others are links that DBLP got wrong, and belong in "
            "companies.toml.",
            table(
                ["Id", "Institution", "Country", "People", "Judged", "Mostly at home", "Other country",
                 "Mostly there"],
                foreign,
            ),
            "Countries with few people, where a single wrong link shows:",
            table(
                ["Country", "People", "Institutions"],
                [
                    (country, sum(note["people"] for note in found),
                     ", ".join(f"{note['source_name']} ({note['source']})" for note in found))
                    for country, found in small.items()
                ],
            ),
        ]
    )  # fmt: skip


def shared_names(stars: pl.DataFrame, notes: dict) -> str:
    checks, added = notes["checks"], notes["added_to_numbered"]
    unsure = stars.filter(~pl.col("confirmed"))
    orcids, numbers = checks["hidden_orcids"], checks["hidden_numbers"]
    cases = []
    for (name,) in stars.filter(pl.col("pid").is_in(NAMED_CASES)).select("name").rows():
        same = stars.filter(pl.col("name") == name)
        cases.append(
            (name, same.height, same.filter(pl.col("papers") >= MANY_PAPERS).height, same["papers"].max())
        )
    summary = [
        ("People that DBLP tells apart", stars.height - unsure.height + added["unsure"]),
        ("Of these, not confirmed because more than a quarter of the papers were added", added["unsure"]),
        ("Stars from pages that mix several people", unsure.height - added["unsure"]),
        ("Of these, with a single paper", stars["fragment"].sum()),
    ]
    results = [
        ("Pair precision with ORCIDs hidden", f"{orcids['precision']:.4f}", "at least 0.97"),
        ("Pair recall with ORCIDs hidden", f"{orcids['recall']:.4f}", "at least 0.75"),
        ("Share of assigned entries that are right, with numbers hidden",
         f"{numbers['right'] / (numbers['right'] + numbers['wrong']):.4f}", "-"),
        ("Share of all hidden entries that are assigned rightly",
         f"{numbers['right'] / numbers['hidden']:.4f}", "-"),
    ]  # fmt: skip
    return "\n\n".join(
        [
            table(["", "Stars"], summary),
            f"{added['papers']:,} papers from mixed pages were added to {added['people']:,} people that DBLP "
            f"tells apart. {notes['joined_ids']} ids were joined with another id of the same person, as "
            "listed in same_people.toml.",
            "The first check joins papers without their ORCIDs and then compares with them: precision over "
            f"{orcids['grouped_pairs']:,} joined pairs, recall over {orcids['same_pairs']:,} pairs with the "
            f"same ORCID. The second moves {numbers['hidden']:,} papers of known people back to the "
            "mixed page.",
            table(["Check", "Result", "Goal"], results),
            f"{len(cases)} of {len(NAMED_CASES)} well-known people with a common name were found. Each "
            f"should be one star with {MANY_PAPERS} or more papers:",
            table(["Name", "Stars", f"With {MANY_PAPERS} or more papers", "Most papers"], cases),
        ]
    )


def coverage(stars: pl.DataFrame) -> str:
    unsure = ~pl.col("confirmed")
    many = pl.col("papers") >= MANY_PAPERS
    groups = [
        (f"{MANY_PAPERS} or more papers", stars.filter(many)),
        ("All", stars),
        (f"Not confirmed, {MANY_PAPERS} or more papers", stars.filter(unsure & many)),
        ("Not confirmed, all", stars.filter(unsure)),
    ]
    rows = [
        (
            name,
            part.height,
            percent(part.filter(pl.col("institution") > 0).height, part.height),
            percent(part.filter(pl.col("country") != "").height, part.height),
        )
        for name, part in groups
    ]
    countries = stars.filter(pl.col("country") != "").group_by("country").agg(pl.len(), many.sum())
    top = countries.sort("len", "country", descending=[True, False]).head(25).rows()
    return "\n\n".join(
        [
            table(["Stars", "Count", "With institution", "With country"], rows),
            f"{countries.height} countries. The largest:",
            table(["Country", "Stars", f"With {MANY_PAPERS} or more papers"], top),
        ]
    )


def editions_of(venue: str, papers: pl.DataFrame, editions: pl.DataFrame) -> str:
    """Everything the page says about the editions of one venue, to check a venue that is new."""
    rows = (
        editions.filter(pl.col("venues").list.contains(venue))
        .join(papers.group_by("edition").agg(pl.len().alias("papers")), on="edition")
        .sort("start", "name")
        .rows(named=True)
    )
    return table(
        ["Edition", "Type", "City", "Start", "End", "Exact days", "Papers"],
        [
            (row["name"], TYPES[row["type"]], row["city"], from_days(row["start"]), from_days(row["end"]),
             "yes" if row["dated"] else "no", row["papers"])
            for row in rows
        ],
    )  # fmt: skip


def write_report(tables: dict[str, pl.DataFrame], notes: dict, data_date: str) -> str:
    editions = tables["editions"]
    papers = (
        tables["papers"]
        .join(editions.select("edition", "venues", "type"), on="edition", maintain_order="left")
        .join(paper_years(tables["papers"], editions), on="paper", maintain_order="left")
    )
    mismatches = [
        (note["volume"], note["papers"], str(note["event_year"]), ", ".join(map(str, note["title_years"])),
         note["used"], note["title"])
        for note in notes["mismatches"]
    ]  # fmt: skip
    undated = [
        (note["volume"], note["papers"], note["start"], note["end"], note["title"])
        for note in notes["undated"]
    ]
    off = sorted(notes["switched_off"], key=lambda note: (TYPES.index(note["type"]), note["volume"]))
    switched_off = [
        (
            note["type"],
            note["volume"],
            note["papers"],
            "by hand" if note["by_hand"] else "title",
            note["title"],
        )
        for note in off
    ]
    no_city = editions.filter(pl.col("city") == "")
    mixed = notes["mixed_pages"]
    unknown = notes.get("unknown_ids", 0)
    left_out = notes.get("left_out", {"entries": 0, "papers": 0})
    sections = [
        "# Data report",
        f"DBLP tables of {data_date}. Written by `uv run skymap report`.",
        "## Comparison with the last checked tables",
        compare_with_checked(tables, notes),
        f"{notes['entries']:,} author entries belong to these papers. Entries of teams get no star, and two "
        "entries of one person on one paper count once. "
        f"{notes['papers_signed_only_by_teams']} papers signed only by a team were dropped.",
        f"{left_out['entries']} entries of data/left_out.txt were left out, and with them "
        f"{left_out['papers']} papers that nobody else signed.",
        f"{unknown:,} author entries have no star because DBLP changed their ids between two requests. A few "
        "are normal after a venue was added to an older folder.",
        "## Papers by type",
        papers_by_type(papers),
        "## Papers by venue",
        "A paper listed in two venues counts in both.",
        papers_by_venue(papers),
        "## Papers by year of the event",
        papers_by_year(papers),
        "## Volumes whose title and DBLP event year disagree",
        table(["Volume", "Papers", "DBLP year", "Title year", "Start used", "Title"], mismatches),
        "## Volumes without exact days",
        table(["Volume", "Papers", "Start used", "End used", "Title"], undated),
        "## Editions without a city",
        table(
            ["Edition", "Venues"],
            [(name, ", ".join(keys)) for name, keys in no_city.select("name", "venues").rows()],
        ),
        "## Dates and cities to check",
        edition_checks(notes),
        "## Short reports in main volumes",
        short_papers(notes),
        "## Shared names",
        shared_names(tables["stars"], notes),
        "## Institutions and countries",
        f"{mixed['missing']:,} of {mixed['all']:,} mixed pages have not been asked for institutions.",
        coverage(tables["stars"]),
        "## Institutions to check",
        institution_checks(notes),
        "## Volumes switched off by default",
        f"{len(off)} volumes with {sum(note['papers'] for note in off):,} papers.",
        table(["Type", "Volume", "Papers", "Decided by", "Title"], switched_off),
    ]
    return "\n\n".join(sections) + "\n"


def add_arguments(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--venue", help="also print the editions of this venue, such as conf/acl")


def run(args: argparse.Namespace) -> None:
    data_date = read_meta()["dataDate"]
    names = ["papers", "authorships", "stars", "editions", "institutions"]
    tables = {name: pl.read_parquet(BUILD_DIR / f"{name}.parquet") for name in names}
    notes = json.loads((BUILD_DIR / "notes.json").read_text())
    path: Path = BUILD_DIR / "report.md"
    path.write_text(write_report(tables, notes, data_date))
    print(path)
    if args.venue:
        print(editions_of(args.venue, tables["papers"], tables["editions"]))
