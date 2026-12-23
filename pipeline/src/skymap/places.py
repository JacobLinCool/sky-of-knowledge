"""Find the institution and the country of every star from the institutions DBLP links to papers."""

import tomllib
from collections import defaultdict
from collections.abc import Collection
from dataclasses import dataclass, field
from pathlib import Path

import polars as pl

from skymap.config import CONFIG_DIR, DBLP, read_raw
from skymap.people import Group

# When a person's main institution has no country, another institution can name it. That one needs this many
# papers, and this share of all links from the person's papers to institutions. For a person with few papers a
# larger share alone is enough, so 1 of 2 counts. Its latest paper may be this many years older than the
# person's latest one. For people whose country is known, such a guess is right in about 70% of the cases, and
# in about 60% if the papers are older.
ENOUGH_PAPERS, ENOUGH_SHARE, SHARE_ALONE, YEARS_AGO = 3, 0.1, 0.5, 5

# The check for wrong links leaves out papers with more authors than this, and institutions with fewer people.
MANY_AUTHORS, ENOUGH_PEOPLE = 30, 5

EVIDENCE = {"star": pl.UInt32, "institution": pl.String, "papers": pl.UInt32, "latest": pl.Int32}


@dataclass(frozen=True)
class CountryRules:
    """The settings in companies.toml. Every institution is given by its DBLP id."""

    companies: dict[str, str] = field(default_factory=dict)  # id of a company = its main id
    names: dict[str, str] = field(default_factory=dict)
    branches: dict[str, str] = field(default_factory=dict)
    home: dict[str, str] = field(default_factory=dict)
    read_as: dict[str, str] = field(default_factory=dict)
    doubtful: frozenset[str] = frozenset()
    wrong_links: dict[str, list[str]] = field(default_factory=dict)
    country_names: dict[str, str] = field(default_factory=dict)


def load_country_rules(path: Path = CONFIG_DIR / "companies.toml") -> CountryRules:
    data = tomllib.loads(path.read_text())
    return CountryRules(
        companies={key: entry["ids"][0] for entry in data["company"] for key in entry["ids"]},
        names=data["names"] | {entry["ids"][0]: entry["name"] for entry in data["company"]},
        branches=data["branches"],
        home=data["home_country"],
        read_as=data["read_as"],
        doubtful=frozenset(data["doubtful"]),
        wrong_links=data["wrong_links"],
        country_names=data["country_names"],
    )


def institution_table(raw: pl.DataFrame, rules: CountryRules) -> pl.DataFrame:
    """One row per institution. `country` is empty if the entry does not say where its people work.

    `shown` is the institution to show for it: the company if this is a branch, or else itself.
    """
    rows = []
    for key, names, countries in (
        raw.group_by("institution")
        .agg("name", pl.col("country").drop_nulls().unique())
        .sort("institution")
        .rows()
    ):
        country = rules.home.get(key) or (countries[0] if len(countries) == 1 else "")
        if key in rules.companies:
            country = ""
        name = rules.names.get(key, min(names))
        rows.append((key, name, rules.country_names.get(country, country), rules.branches.get(key, key)))
    return pl.DataFrame(rows, schema=["institution", "name", "country", "shown"], orient="row").cast(
        pl.String
    )


def read_links(evidence: pl.DataFrame, rules: CountryRules, institutions: pl.DataFrame) -> pl.DataFrame:
    """Correct the links that DBLP often gets wrong, and count all ids of a company as one."""
    meant = rules.companies | rules.read_as
    merged = (
        evidence.with_columns(pl.col("institution").replace(meant))
        .filter(pl.col("institution") != "")
        .group_by("star", "institution")
        # DBLP links one paper to several of these ids at once, so adding them up would count it twice.
        .agg(pl.col("papers").max(), pl.col("latest").max())
        .select(list(EVIDENCE))
    )
    return drop_doubtful(drop_wrong_links(merged, rules.wrong_links), rules.doubtful, institutions)


def drop_doubtful(
    evidence: pl.DataFrame, doubtful: Collection[str], institutions: pl.DataFrame
) -> pl.DataFrame:
    """Keep a link to a doubtful institution only for a person who is seen elsewhere in the same country."""
    table = evidence.join(institutions.select("institution", "country"), on="institution", how="left")
    is_doubtful = pl.col("institution").is_in(list(doubtful))
    elsewhere = (
        table.filter(~is_doubtful, pl.col("country") != "")
        .group_by("star", "country")
        .agg(pl.col("papers").sum().alias("elsewhere"))
    )
    wrong = (
        table.filter(is_doubtful)
        .join(elsewhere, on=["star", "country"], how="left")
        .filter(pl.col("elsewhere").fill_null(0) < pl.min_horizontal("papers", ENOUGH_PAPERS))
    )
    return evidence.join(wrong, on=["star", "institution"], how="anti")


def drop_wrong_links(evidence: pl.DataFrame, wrong_links: dict[str, list[str]]) -> pl.DataFrame:
    """Drop an institution of a star if one that DBLP confuses with it has at least as many papers."""
    pairs = [(wrong, right) for wrong, rights in wrong_links.items() for right in rights]
    table = pl.DataFrame(pairs, schema={"institution": pl.String, "right": pl.String}, orient="row")
    rival = evidence.select("star", pl.col("institution").alias("right"), pl.col("papers").alias("rival"))
    wrong = (
        evidence.join(table, on="institution")
        .join(rival, on=["star", "right"])
        .filter(pl.col("rival") >= pl.col("papers"))
    )
    return evidence.join(wrong, on=["star", "institution"], how="anti")


def choose_places(evidence: pl.DataFrame, institutions: pl.DataFrame) -> pl.DataFrame:
    """Pick one institution and one country per star. `institutions` is from `institution_table`.

    Institutions are ranked by papers, then by the most recent paper, then by id. The country is that of the
    chosen institution. If its entry names none, as for a company with labs in several countries, the next
    one in the ranking decides, if enough recent papers name it. A few papers out of many say little: they are
    often a guest stay, a co-author's address or a wrong link.
    """
    ranked = evidence.join(institutions, on="institution", how="inner").sort(
        "star", "papers", "latest", "institution", descending=[False, True, True, False]
    )
    # A company and its branches count as one, and one paper can be linked to both.
    top = (
        ranked.group_by("star", "shown")
        .agg(pl.col("papers").max().alias("institution_support"), pl.col("latest").max())
        .sort("star", "institution_support", "latest", "shown", descending=[False, True, True, False])
        .group_by("star", maintain_order=True)
        .first()
        .select("star", pl.col("shown").alias("institution"), "institution_support")
    )
    # One paper often names several institutions of one country, so their papers are not added up.
    share = pl.col("papers") / pl.col("papers").sum().over("star")
    is_enough = (pl.col("papers") >= ENOUGH_PAPERS) & (share >= ENOUGH_SHARE) | (share >= SHARE_ALONE)
    is_recent = pl.col("latest") >= pl.col("latest").max().over("star") - YEARS_AGO
    elsewhere = (
        ranked.filter(is_enough & is_recent & (pl.col("country") != ""))
        .group_by("star", maintain_order=True)
        .agg(pl.col("country").first().alias("elsewhere"))
    )
    own = institutions.select("institution", pl.col("country").replace("", None))
    return (
        top.join(own, on="institution", how="left")
        .join(elsewhere, on="star", how="left")
        .with_columns(pl.coalesce("country", "elsewhere", pl.lit("")).alias("country"))
        .drop("elsewhere")
    )


def check_countries(chosen: pl.DataFrame, institutions: pl.DataFrame) -> None:
    """The country next to a name must be that of the institution shown there, if that has one."""
    own = institutions.select("institution", pl.col("country").alias("own"))
    wrong = chosen.join(own, on="institution").filter(pl.col("own") != "", pl.col("own") != pl.col("country"))
    if wrong.height:
        raise ValueError(f"{wrong.height} stars have another country than their institution")


def country_sources(evidence: pl.DataFrame, chosen: pl.DataFrame, institutions: pl.DataFrame) -> pl.DataFrame:
    """The institution that each star has its country from: star, source and country."""
    return (
        evidence.join(institutions.select("institution", "country"), on="institution")
        .join(chosen.filter(pl.col("country") != "").select("star", "country"), on=["star", "country"])
        .sort("star", "papers", "latest", "institution", descending=[False, True, True, False])
        .group_by("star", maintain_order=True)
        .first()
        .select("star", pl.col("institution").alias("source"), "country")
    )


def foreign_co_authors(sources: pl.DataFrame, authorships: pl.DataFrame) -> pl.DataFrame:
    """Institutions whose people write mostly with people of one other country, a sign of a wrong link.

    Co-authors with the same institution do not count, because a wrong link often reaches them too. `people`
    is how many get their country from the institution, `judged` how many of them have co-authors with a
    country, `at_home` and `abroad` how many write mostly within the country and mostly with the `other` one.
    """
    small = authorships.filter(pl.len().over("paper") <= MANY_AUTHORS).join(sources, on="star")
    pairs = small.join(small, on="paper", suffix="_other").filter(pl.col("source") != pl.col("source_other"))
    mostly = (
        pairs.group_by("star", "source", "country", "country_other")
        .len()
        .sort("star", "len", "country_other", descending=[False, True, False])
        .group_by("star", maintain_order=True)
        .first()
    )
    judged = mostly.group_by("source").agg(
        pl.len().alias("judged"), (pl.col("country_other") == pl.col("country")).sum().alias("at_home")
    )
    abroad = (
        mostly.filter(pl.col("country_other") != pl.col("country"))
        .group_by("source", "country", pl.col("country_other").alias("other"))
        .agg(pl.len().alias("abroad"))
        .sort("abroad", "other", descending=[True, False])
        .group_by("source", maintain_order=True)
        .first()
    )
    return (
        abroad.join(judged, on="source")
        .join(sources.group_by("source").agg(pl.len().alias("people")), on="source")
        .filter(
            pl.col("judged") >= ENOUGH_PEOPLE,
            3 * pl.col("abroad") >= pl.col("judged"),
            pl.col("abroad") > 1.5 * pl.col("at_home"),
        )
        .sort("people", "source", descending=[True, False])
        .select("source", "country", "people", "judged", "at_home", "other", "abroad")
    )


def owner_of(paper: int | None, orcid: str | None, others: set[str], groups: list[Group]) -> int | None:
    """Which group of an ambiguous page a paper belongs to, or None if that cannot be told.

    A paper from our venues already has its group. Any other paper is matched by ORCID, then by the most
    shared co-authors, if one group has more than the rest.
    """
    own = [index for index, group in enumerate(groups) if paper is not None and paper in group.papers]
    if len(own) == 1:
        return own[0]
    possible = own or range(len(groups))
    if orcid:
        same = [index for index in possible if orcid in groups[index].orcids]
        if same:
            return same[0] if len(same) == 1 else None
        possible = [index for index in possible if not groups[index].orcids]
    shared = sorted(((len(others & groups[index].others), index) for index in possible), reverse=True)
    if not shared or shared[0][0] == 0 or (len(shared) > 1 and shared[1][0] == shared[0][0]):
        return None
    return shared[0][1]


def page_evidence(
    raw: pl.DataFrame,
    groups: dict[str, list[Group]],
    star_of: dict[tuple[str, int], int],
    papers: dict[str, int],
    same: dict[str, str] | None = None,
) -> pl.DataFrame:
    """Institutions on ambiguous pages, given to the star that wrote each paper.

    `star_of` maps a page and the position of a group on it to a star. `papers` maps a DBLP key to a paper.
    `same` maps further ids of a person to the first one.
    """
    same = same or {}
    seen: dict[tuple[int, str], dict[str, int]] = defaultdict(dict)
    for page, key, year, orcid, institution, others in raw.select(
        "page", "paper", "year", "orcid", "institution", "others"
    ).iter_rows():
        if page not in groups:  # a creator in the raw tables without a paper of our own
            continue
        co_authors = {same.get(other, other) for other in others.split(" ")} - {page}
        owner = owner_of(papers.get(key), orcid, co_authors, groups[page])
        star = star_of.get((page, owner)) if owner is not None else None
        if star is not None:
            seen[(star, institution)][key] = int(year)
    rows = [(star, place, len(years), max(years.values())) for (star, place), years in seen.items()]
    return pl.DataFrame(rows, schema=EVIDENCE, orient="row")


def read_author_institutions(folder: Path) -> pl.DataFrame:
    """Papers per person and institution over all of DBLP, with the most recent year."""
    tables = [read_raw(path) for path in sorted((folder / "author-institutions").glob("*.csv.gz"))]
    return (
        pl.concat(tables)
        .unique(["creator", "institution"])
        .select(
            pl.col("creator").str.strip_prefix(DBLP + "pid/"),
            pl.col("institution").str.strip_prefix(DBLP + "inst/"),
            pl.col("papers").cast(pl.UInt32),
            pl.col("latest").cast(pl.Int32),
        )
    )


def read_page_institutions(folder: Path) -> pl.DataFrame:
    tables = [read_raw(path) for path in sorted((folder / "pages").glob("*.csv.gz"))]
    return pl.concat(tables).with_columns(
        pl.col("page").str.strip_prefix(DBLP + "pid/"),
        pl.col("paper").str.strip_prefix(DBLP + "rec/"),
        pl.col("orcid").str.strip_prefix("https://orcid.org/"),
        pl.col("institution").str.strip_prefix(DBLP + "inst/"),
        pl.col("others").str.replace_all(DBLP + "pid/", "", literal=True),
    )


def read_institutions(folder: Path, rules: CountryRules) -> pl.DataFrame:
    raw = read_raw(folder / "institutions.csv.gz")
    return institution_table(raw.with_columns(pl.col("institution").str.strip_prefix(DBLP + "inst/")), rules)
