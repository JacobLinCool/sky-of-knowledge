"""Turn the raw tables into the tables that the layout reads, in data/build/."""

import argparse
import json
import re
from collections import defaultdict
from collections.abc import Collection
from pathlib import Path

import polars as pl

from skymap import people, places
from skymap.config import (
    BUILD_DIR,
    DBLP,
    LEFT_OUT,
    Venue,
    field_of_venue,
    latest_raw,
    load_venues,
    read_raw,
    settings_hash,
)
from skymap.fetch import ambiguous_pages, missing_pages, unanswered
from skymap.papers import import_papers

UNKNOWN_INSTITUTION = 0
FEW_PEOPLE = 10
NEVER = -(10**6)  # earlier than any event, in days


def add_arguments(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--raw", type=Path, help="folder with the raw tables (default: the latest date)")


def read_creators(folder: Path) -> tuple[dict[str, str], set[str], set[str]]:
    """Names of people by DBLP id, the ids that are ambiguous pages, and the ids of teams."""
    raw = read_raw(folder / "creators.csv.gz").with_columns(pl.col("creator").str.strip_prefix(DBLP + "pid/"))
    kinds: dict[str, set[str]] = defaultdict(set)
    names = {}
    for creator, name, kind in raw.select("creator", "name", "type").rows():
        kinds[creator].add(kind.rpartition("#")[2])
        names[creator] = re.sub(r" \d+$", "", name)
    ambiguous = {creator for creator, found in kinds.items() if "AmbiguousCreator" in found}
    teams = {creator for creator, found in kinds.items() if "Group" in found}
    return {creator: name for creator, name in names.items() if creator not in teams}, ambiguous, teams


def read_person_orcids(folder: Path) -> dict[str, set[str]]:
    found: dict[str, set[str]] = defaultdict(set)
    for name, column in (("orcids", "creator"), ("namesakes", "person")):
        for person, orcid in read_raw(folder / f"{name}.csv.gz").select(column, "orcid").drop_nulls().rows():
            found[person.removeprefix(DBLP + "pid/")].add(orcid.removeprefix("https://orcid.org/"))
    return found


def main_fields(
    authorships: pl.DataFrame, papers: pl.DataFrame, editions: pl.DataFrame, venues: list[Venue]
) -> pl.DataFrame:
    """The field where a star has most default papers, or most papers if it has none; ties by most recent."""
    field_of = field_of_venue(venues)
    fields = (
        editions.select("edition", "start", pl.col("venues").alias("venue"))
        .explode("venue")
        .with_columns(pl.col("venue").replace_strict(field_of, return_dtype=pl.UInt8).alias("field"))
        .select("edition", "start", "field")
        .unique()
    )
    counts = (
        authorships.join(papers.select("paper", "edition", "default"), on="paper")
        .join(fields, on="edition")
        .group_by("star", "field")
        .agg(
            pl.col("default").sum().alias("defaults"),
            pl.col("start").filter(pl.col("default")).max().fill_null(NEVER).alias("latest_default"),
            pl.len().alias("papers"),
            pl.col("start").max().alias("latest"),
        )
    )
    # A star without default papers has the same first two values everywhere, so the next two decide.
    order = ["star", "defaults", "latest_default", "papers", "latest", "field"]
    ranked = counts.sort(order, descending=[False, True, True, True, True, False])
    return ranked.group_by("star", maintain_order=True).first().select("star", "field")


def drop_unsigned(papers: pl.DataFrame, authorships: pl.DataFrame) -> tuple[pl.DataFrame, pl.DataFrame]:
    """Remove papers that are left without a star, and number the rest again."""
    kept = papers.join(authorships, on="paper", how="semi", maintain_order="left").rename({"paper": "old"})
    kept = kept.with_columns(pl.int_range(pl.len(), dtype=pl.UInt32).alias("paper"))
    renumbered = authorships.rename({"paper": "old"}).join(kept.select("old", "paper"), on="old")
    return kept.select(papers.columns), renumbered.select(authorships.columns).sort(authorships.columns)


def find_places(
    folder: Path, found: people.People, papers: pl.DataFrame, same: dict[str, str]
) -> tuple[pl.DataFrame, pl.DataFrame, pl.DataFrame]:
    """Institution and country per star, the institutions in use, and where each star has its country from."""
    rules = places.load_country_rules()
    known = places.read_institutions(folder, rules)
    numbered = found.stars.filter(~pl.col("pid").is_in(list(found.pages)))
    by_author = places.read_author_institutions(folder).with_columns(pl.col("creator").replace(same))
    direct = numbered.join(by_author, left_on="pid", right_on="creator").select(list(places.EVIDENCE))
    numbers = {iri.removeprefix(DBLP + "rec/"): paper for paper, iri in papers.select("paper", "iri").rows()}
    from_pages = places.page_evidence(
        places.read_page_institutions(folder), found.pages, found.star_of_group, numbers, same
    )
    evidence = (
        pl.concat([direct, from_pages])
        .group_by("star", "institution")
        .agg(pl.col("papers").sum(), pl.col("latest").max())
    )
    evidence = places.read_links(evidence, rules, known)
    chosen = places.choose_places(evidence, known)
    places.check_countries(chosen, known)
    used = known.filter(pl.col("institution").is_in(chosen["institution"].unique().to_list())).drop("shown")
    names = known.select(pl.col("institution").alias("source"), pl.col("name").alias("source_name"))
    sources = places.country_sources(evidence, chosen, known).join(names, on="source")
    return chosen, used, sources


def small_countries(stars: pl.DataFrame, sources: pl.DataFrame) -> list[dict]:
    """Countries with few people, where one wrong link already shows, and the institutions that name them."""
    return (
        sources.join(stars.select("star"), on="star", how="semi")
        .group_by("country", "source", "source_name")
        .len("people")
        .filter(pl.col("people").sum().over("country") <= FEW_PEOPLE)
        .sort("country", "people", "source", descending=[False, True, False])
        .to_dicts()
    )


def check_left_out(
    listed: list[str], same: dict[str, str], ambiguous: Collection[str], found: people.People
) -> list[str]:
    """What a person should know about each id in left_out.txt that is not simply the id of one star."""
    lines = []
    for pid in listed:
        person = same.get(pid, pid)
        stars = found.left_out[person]
        ids = {person, *(further for further, first in same.items() if first == person)}
        pages = {people.name_page(each) for each in ids} & set(ambiguous)
        rest = found.stars.filter(pl.col("pid").is_in(pages))["pid"]
        if not stars:
            lines.append(f"no star has the id {pid}. Look it up: {DBLP}pid/{pid}.html")
        elif person in ambiguous:
            lines.append(
                f"DBLP marks {pid} as shared by several people. All its stars are left out ({stars})."
            )
        elif len(rest):
            lines.append(
                f"{pid} is left out, but other stars with this name stay ({len(rest)}). They come from "
                f"{' and '.join(sorted(set(rest)))}, "
                "which DBLP marks as shared by several people. Some may be the person who asked."
            )
    return [f"{LEFT_OUT.name}: {line}" for line in lines]


def run(args: argparse.Namespace) -> None:
    settings = settings_hash()
    folder = args.raw or latest_raw()
    fields, venues = load_venues()
    if missing := unanswered(folder, fields, venues):
        raise SystemExit(
            f"{folder} lacks {len(missing)} tables for the venues in venues.toml, such as {missing[0]}. "
            f"Run: uv run skymap fetch --date {folder.name}"
        )
    if unasked := len(missing_pages(folder)):
        print(
            f"Warning: {unasked} ambiguous pages have not been asked for institutions. "
            f"Run: uv run skymap fetch --date {folder.name}"
        )
    papers, editions, entries, notes = import_papers(folder, venues)
    names, ambiguous, teams = read_creators(folder)
    by_person, by_team = (pl.col("creator").is_in(list(ids)) for ids in (names, teams))
    if unknown := entries.filter(~by_person & ~by_team).height:
        print(
            f"Warning: {unknown} author entries get no star, because DBLP has changed their ids since the "
            "papers were fetched. If these are many, fetch all tables into a new folder: uv run skymap fetch"
        )
    same = people.load_same_people()
    entries, person_orcids = people.join_ids(
        entries, read_person_orcids(folder), same, names.keys() - ambiguous
    )

    pages = people.read_pages(entries, ambiguous, person_orcids)
    checks = {
        "hidden_orcids": people.score_hidden_orcids(pages),
        "hidden_numbers": people.score_hidden_numbers(entries, ambiguous, person_orcids),
    }
    joined = {page: people.join_groups(groups) for page, groups in pages.items()}
    listed = people.load_left_out()
    left_out = {same.get(pid, pid) for pid in listed}
    found = people.assign_stars(entries, joined, names, left_out)
    for line in check_left_out(listed, same, ambiguous, found):
        print(line)

    authorships = (
        entries.select("paper", pl.Series("star", found.star_of_entry, dtype=pl.UInt32))
        .drop_nulls()
        .unique()
        .sort("paper", "star")
    )
    # Places come first: the groups still use the old paper numbers.
    chosen, used, sources = find_places(folder, found, papers, same)
    signed_by_people = entries.filter(by_person)["paper"].n_unique()
    signed_by_teams = papers.height - entries.filter(~by_team)["paper"].n_unique()
    foreign = places.foreign_co_authors(sources.drop("source_name"), authorships)
    foreign = foreign.join(
        sources.select("source", "source_name").unique(), on="source", maintain_order="left"
    )
    papers, authorships = drop_unsigned(papers, authorships)

    counts = (
        authorships.join(papers.select("paper", "default"), on="paper")
        .group_by("star")
        .agg(
            pl.col("default").sum().cast(pl.UInt32).alias("default_papers"),
            pl.len().cast(pl.UInt32).alias("papers"),
        )
    )
    institutions = pl.concat(
        [pl.DataFrame({"institution": [""], "name": ["Unknown"], "country": [""]}), used]
    ).with_row_index("number")
    stars = (
        found.stars.join(counts, on="star")
        .join(main_fields(authorships, papers, editions, venues), on="star")
        .join(chosen, on="star", how="left")
        .join(institutions.select("institution", "number"), on="institution", how="left")
        .sort("star")
        .select(
            "star", "pid", "name", "confirmed",
            (~pl.col("confirmed") & (pl.col("papers") == 1)).alias("fragment"),
            "default_papers", "papers", "field",
            pl.col("country").fill_null(""),
            pl.col("number").fill_null(UNKNOWN_INSTITUTION).cast(pl.UInt32).alias("institution"),
            pl.col("institution_support").fill_null(0).cast(pl.UInt32),
        )
    )  # fmt: skip

    numbered = [group for groups in joined.values() for group in groups if group.person and group.entries]
    numbered = [group for group in numbered if group.person not in left_out]
    added = {
        "people": len(numbered),
        "papers": sum(len(group.entries) for group in numbered),
        "unsure": sum(not group.confirmed() for group in numbered),
    }

    meta = {"dataDate": folder.name, "settings": settings}
    BUILD_DIR.mkdir(parents=True, exist_ok=True)
    tables = {
        "papers": papers,
        "authorships": authorships,
        "stars": stars,
        "editions": editions,
        "institutions": institutions.select(pl.col("number").alias("institution"), "name", "country"),
    }
    for name, table in tables.items():
        partial = BUILD_DIR / f"{name}.parquet.part"
        table.write_parquet(partial)
        partial.rename(BUILD_DIR / f"{name}.parquet")
    (BUILD_DIR / "meta.json").write_text(json.dumps(meta) + "\n")
    notes = vars(notes) | {
        "author_pages": entries["creator"].n_unique(),
        "entries": entries.height,
        "papers_signed_only_by_teams": signed_by_teams,
        "left_out": {
            "entries": sum(found.left_out[same.get(pid, pid)] > 0 for pid in listed),
            "papers": signed_by_people - papers.height,
        },
        "unknown_ids": unknown,
        "mixed_pages": {"all": len(ambiguous_pages(folder)), "missing": unasked},
        "checks": checks,
        "added_to_numbered": added,
        "joined_ids": len(same),
        "foreign_co_authors": foreign.to_dicts(),
        "small_countries": small_countries(stars, sources),
    }
    (BUILD_DIR / "notes.json").write_text(json.dumps(notes, indent=1, ensure_ascii=False) + "\n")
    print(f"{papers.height:,} papers, {stars.height:,} stars, {authorships.height:,} authorships")
