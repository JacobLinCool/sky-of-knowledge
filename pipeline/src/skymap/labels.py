"""Finds the large groups of collaborators and names the region of the sky each one fills.

Groups come from the co-author graph, so they are the same for every layout; only their place changes.
Names are suggested from paper titles and can be changed by hand in config/region_names.toml.
"""

import json
import tomllib
from dataclasses import dataclass
from pathlib import Path

import networkit as nk
import numpy as np
import polars as pl

from skymap.config import CONFIG_DIR, Field, Venue
from skymap.graph import Graph, Tables
from skymap.layout import Layout

NAMES_FILE = CONFIG_DIR / "region_names.toml"
REGIONS = 40
RESOLUTION = 1.0
PHRASES = 12
CLEAR_COUNTRY = 0.5
LEAST_SHARE = 0.005  # a phrase must be in this share of a group's titles

COMMON_WORDS = frozenset(
    """a an and are as at be been being between beyond but by can do does for from has have how in into is it
    its more my no not of on one or our out over so than that the their them there these they this to toward
    towards two under up via vs was we what when where which who why will with within without you your
    using use used based approach approaches method methods new novel study studies analysis system systems
    model models improving improved improve learning paper towards through case investigating exploring
    understanding evaluating evaluation shared task tasks effect effects application applications""".split()
)


LINKING_WORDS = frozenset("and as at by for from in into of on or the to under via with".split())
ABBREVIATIONS = {
    word.lower(): word
    for word in """AI AR ASR BERT CNN CTC DNN DOA EEG EMG GAN GPT GUI HCI HMM LLM LLMs MIMO MRI mmWave MT NLP
    RNN TTS UI VR""".split()
}


def communities(graph: Graph, seed: int = 1) -> np.ndarray:
    """Leiden groups of the co-author graph. One thread, because the result depends on their number."""
    source = np.repeat(np.arange(graph.stars), np.diff(graph.start))
    once = source < graph.other
    links = nk.GraphFromCoo(
        (graph.weight[once].astype(np.float64), (source[once], graph.other[once].astype(np.int64))),
        n=graph.stars,
        weighted=True,
        directed=False,
    )
    threads = nk.getMaxNumberOfThreads()
    nk.setSeed(seed, False)
    nk.setNumberOfThreads(1)
    leiden = nk.community.ParallelLeiden(links, iterations=5, randomize=True, gamma=RESOLUTION)
    leiden.run()
    nk.setNumberOfThreads(threads)
    return np.asarray(leiden.getPartition().getVector(), dtype=np.int64)


def title_phrases(papers: pl.DataFrame) -> pl.DataFrame:
    """Two neighbouring title words, neither too common. Columns: paper, phrase and the word after it."""
    title = pl.col("title").str.to_lowercase().str.replace_all(r"[^\p{L}\p{N}\s\-]+", " | ")
    words = papers.select("paper", word=title.str.split(" ")).explode("word").filter(pl.col("word") != "")
    words = words.with_columns(
        usable=pl.col("word").str.contains(r"^\p{L}[\p{L}\p{N}\-]+$") & ~pl.col("word").is_in(COMMON_WORDS)
    )
    second, third = (
        words.select(pl.all().shift(-ahead).name.prefix("next_")).with_columns(row=pl.int_range(pl.len()))
        for ahead in (1, 2)
    )
    return (
        words.with_columns(row=pl.int_range(pl.len()))
        .join(second, on="row")
        .join(third.rename({"next_word": "after", "next_paper": "after_paper"}).drop("next_usable"), on="row")
        .filter("usable", "next_usable", pl.col("paper") == pl.col("next_paper"))
        .select(
            "paper",
            phrase=pl.col("word") + " " + pl.col("next_word"),
            after=pl.when(pl.col("after_paper") == pl.col("paper")).then("after"),
        )
        .unique(["paper", "phrase"], keep="first", maintain_order=True)
    )


@dataclass
class Region:
    members: np.ndarray
    field: str
    venues: list[str]
    country: str  # "" when no country has at least half of the members with a known country
    phrases: list[str]
    suggested: str = ""
    name: str = ""


def _papers_of_groups(tables: Tables, group: np.ndarray) -> pl.DataFrame:
    """Columns paper and group: each paper goes to the group with most of its authors."""
    return (
        tables.authorships.select("paper", group=pl.Series(group[tables.authorships["star"].to_numpy()]))
        .group_by("paper", "group")
        .agg(authors=pl.len())
        .sort("paper", "authors", "group", descending=[False, True, False])
        .unique("paper", keep="first", maintain_order=True)
        .select("paper", "group")
    )


def _leading_phrases(phrases: pl.DataFrame, papers: pl.DataFrame, group: int) -> list[str]:
    """Phrases that a group uses often, and much more often than all papers together."""
    inside = phrases.join(papers.filter(pl.col("group") == group), on="paper", how="semi")
    count = inside.group_by("phrase").agg(inside=pl.len())
    everywhere = phrases.join(count, on="phrase", how="semi").group_by("phrase").agg(everywhere=pl.len())
    lift = (pl.col("inside") / len(inside)) / (pl.col("everywhere") / len(phrases))
    ranked = (
        count.join(everywhere, on="phrase")
        .with_columns(lift=lift)
        .filter(pl.col("inside") >= LEAST_SHARE * inside["paper"].n_unique(), pl.col("lift") > 1.0)
        .with_columns(score=pl.col("inside") * pl.col("lift").log() ** 1.5)
        .sort("score", "phrase", descending=[True, False])
        .head(PHRASES)
    )
    completed = [_complete(phrase, inside.filter(pl.col("phrase") == phrase)) for phrase in ranked["phrase"]]
    return list(dict.fromkeys(completed))


def _complete(phrase: str, uses: pl.DataFrame) -> str:
    """Add the word that nearly always follows: "large language" becomes "large language models"."""
    after = uses["after"].drop_nulls()
    if len(after) == 0:
        return phrase
    word = _leading(after, 1)[0]
    often = (after == word).sum() >= 0.6 * len(uses)
    return f"{phrase} {word}" if often and word.isalpha() and word not in LINKING_WORDS else phrase


def _leading(values: pl.Series, count: int) -> list:
    return (
        values.value_counts()
        .sort("count", values.name, descending=[True, False])[values.name]
        .head(count)
        .to_list()
    )


def find_regions(tables: Tables, graph: Graph, fields: list[Field], venues: list[Venue]) -> list[Region]:
    """The largest groups, each with its main field, venues, country and typical title phrases."""
    group = communities(graph)
    size = np.bincount(group)
    papers = _papers_of_groups(tables, group)
    phrases = title_phrases(tables.papers)
    venue_of_paper = (
        tables.papers.join(tables.editions, on="edition").select("paper", venue="venues").explode("venue")
    )
    venue_name = {venue.key: venue.name for venue in venues}
    regions = []
    for g in np.argsort(-size, kind="stable")[:REGIONS]:
        members = np.flatnonzero(group == g)
        stars = tables.stars[members]
        known = stars["country"].filter(stars["country"] != "")
        country = _leading(known, 1)
        clear = bool(country) and (known == country[0]).mean() >= CLEAR_COUNTRY
        used = venue_of_paper.join(papers.filter(pl.col("group") == int(g)), on="paper", how="semi")["venue"]
        regions.append(
            Region(
                members=members,
                field=fields[_leading(stars["field"], 1)[0]].name,
                venues=[venue_name[key] for key in _leading(used, 3)],
                country=country[0] if clear else "",
                phrases=_leading_phrases(phrases, papers, int(g)),
            )
        )
    _suggest_names(regions)
    return regions


def _title_case(phrase: str) -> str:
    return " ".join(ABBREVIATIONS.get(word, word[0].upper() + word[1:]) for word in phrase.split())


def _suggest_names(regions: list[Region]) -> None:
    taken = set()
    for region in regions:
        ending = f" · {region.country}" if region.country else ""
        phrases = [phrase for phrase in region.phrases if phrase != region.country.lower()]
        options = [f"{_title_case(phrase)}{ending}" for phrase in phrases] + [f"{region.field}{ending}"]
        region.suggested = next((name for name in options if name not in taken), options[-1])
        taken.add(region.suggested)


# --- names changed by hand ----------------------------------------------------------------------------

HEADER = """\
# Names for regions of the sky. This file is written by `skymap export`.
# Fill in `name` to replace the suggested name; everything else is rewritten on each run.
# After a data update an edited name follows the group whose phrases match best. Names that no longer
# match any group are kept at the end as [[unmatched]].
"""


def _similarity(entry: dict, region: Region) -> float:
    old = {phrase.lower() for phrase in entry.get("phrases", [])}
    new = {phrase.lower() for phrase in region.phrases}
    same = len(old & new) / max(len(old | new), 1)
    return same + 0.1 * (entry.get("country", "") == region.country)


def _entry(kind: str, values: dict) -> str:
    lines = [f"{key} = {json.dumps(value, ensure_ascii=False)}" for key, value in values.items()]
    return "\n".join([f"[[{kind}]]", *lines]) + "\n"


def name_regions(regions: list[Region], path: Path = NAMES_FILE) -> list[Region]:
    """Set the name of every region, keep earlier edits, and write the file again for the next edit."""
    saved = tomllib.loads(path.read_text()) if path.exists() else {}
    edited = [entry for entry in saved.get("region", []) + saved.get("unmatched", []) if entry.get("name")]
    pairs = sorted(
        (
            (_similarity(entry, region), -e, -r)
            for e, entry in enumerate(edited)
            for r, region in enumerate(regions)
        ),
        reverse=True,
    )
    placed = {}
    for similarity, e, r in pairs:
        if similarity >= 0.3 and -e not in placed and -r not in placed.values():
            placed[-e] = -r
    chosen = {r: edited[e]["name"] for e, r in placed.items()}
    entries = []
    for r, region in enumerate(regions):
        region.name = chosen.get(r) or region.suggested
        entries.append(
            _entry(
                "region",
                {
                    "name": chosen.get(r, ""),
                    "suggested": region.suggested,
                    "stars": len(region.members),
                    "field": region.field,
                    "venues": region.venues,
                    "country": region.country,
                    "phrases": region.phrases,
                },
            )
        )
    entries += [_entry("unmatched", entry) for e, entry in enumerate(edited) if e not in placed]
    path.write_text("\n".join([HEADER, *entries]))
    return regions


# --- place in the sky ---------------------------------------------------------------------------------


def _densest_place(points: np.ndarray, reach_degrees: float = 6.0, sample: int = 1500) -> np.ndarray:
    """Middle of the circle that holds most of the points, looking only at circles around some of them."""
    limit = np.cos(np.radians(reach_degrees))
    centres = points[:: max(1, len(points) // sample)]
    counts = np.concatenate([(part @ points.T > limit).sum(axis=1) for part in np.array_split(centres, 8)])
    middle = points[points @ centres[np.argmax(counts)] > limit].mean(axis=0)
    return middle / np.linalg.norm(middle)


def place_regions(regions: list[Region], layout: Layout) -> list[dict]:
    """Entries of regions.json: each name sits where its brighter members are densest."""
    points = layout.points
    result = []
    for region in regions:
        bright = region.members[layout.bright[region.members]]
        x, y, z = _densest_place(points[bright if len(bright) >= 10 else region.members])
        result.append(
            {
                "name": region.name,
                "x": round(float(x), 5),
                "y": round(float(y), 5),
                "z": round(float(z), 5),
                "stars": len(region.members),
            }
        )
    return result
