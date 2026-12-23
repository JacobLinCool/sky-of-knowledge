"""Decide which author entries belong to the same person when DBLP has not.

DBLP numbers people who share a name (pid 60/826-1). Entries it cannot assign stay on a page without a
number (pid 60/826), which is not one person. The entries of such a page are grouped here:

1. Start with the numbered people of that name. They never join each other.
2. Join groups with the same ORCID, then groups that share the most co-authors, down to one co-author.
3. After each step look again at all pairs, until none is left. Never join groups with different ORCIDs or
   two authors of the same paper.
4. If a numbered person got more papers in this way than DBLP gave them, take all of them back: somebody else
   is probably among the authors. That person gets only the papers with the same ORCID or several shared
   co-authors, and the rest is grouped without that person.

This rarely puts two people together, but it often leaves one person in several groups.
"""

import heapq
import re
import tomllib
from collections import Counter, defaultdict
from collections.abc import Collection, Iterable
from dataclasses import dataclass, field, replace
from pathlib import Path

import polars as pl

from skymap.config import CONFIG_DIR, LEFT_OUT

# A numbered person is confirmed if at most this share of the papers was added by the rule below.
MOST_ADDED = 0.25
# Shared co-authors that are enough for step 4. With 2, more hidden papers find their person again than with 3
# or with whole groups, and fewer go to a wrong one.
SEVERAL_OTHERS = 2
# A challenge report can have more than a hundred authors. A paper with more authors than this may still find
# its person, but its author list does not bring in other papers.
MOST_AUTHORS = 50


@dataclass
class Group:
    """Papers taken to be by one person. `person` is the numbered DBLP id, if there is one.

    `entries` are the author entries without a number. For a numbered person these are the added papers.
    """

    person: str | None = None
    papers: set[int] = field(default_factory=set)
    others: set[str] = field(default_factory=set)
    orcids: set[str] = field(default_factory=set)
    entries: list[int] = field(default_factory=list)
    crowd: bool = False  # every paper has more than MOST_AUTHORS authors

    def may_join(self, other: "Group") -> bool:
        if self.person and other.person:
            return False
        if self.orcids and other.orcids and self.orcids.isdisjoint(other.orcids):
            return False
        return self.papers.isdisjoint(other.papers)

    def joined(self, other: "Group") -> "Group":
        crowd = self.crowd and other.crowd
        return Group(
            self.person or other.person,
            self.papers | other.papers,
            set().union(*(group.others for group in (self, other) if crowd or not group.crowd)),
            self.orcids | other.orcids,
            self.entries + other.entries,
            crowd,
        )

    def mostly_added(self) -> bool:
        return self.person is not None and len(self.entries) > len(self.papers) - len(self.entries)

    def confirmed(self) -> bool:
        return self.person is not None and len(self.entries) <= MOST_ADDED * len(self.papers)


def join_groups(groups: Iterable[Group]) -> list[Group]:
    """Join groups, but ask for more evidence if a numbered person would get more papers than they had."""
    open_groups, alone = list(groups), []
    while True:
        joined = join_all(open_groups)
        too_many = {group.person for group in joined if group.mostly_added()}
        if not too_many:
            break
        alone += [group for group in open_groups if group.person in too_many]
        open_groups = [group for group in open_groups if group.person not in too_many]
    if not alone:
        return joined
    entries = [group for group in open_groups if not group.person]
    sure = [group for group in join_all(alone + entries, SEVERAL_OTHERS) if group.person]
    used = {entry for group in sure for entry in group.entries}
    return sure + join_all(group for group in open_groups if used.isdisjoint(group.entries))


def join_all(groups: Iterable[Group], enough_others: int = 1) -> list[Group]:
    """Join the pair with the strongest evidence, look again, and stop when no pair is left.

    A pair needs the same ORCID or `enough_others` shared co-authors.
    """
    alive: dict[int, Group] = {}
    by_other: dict[str, set[int]] = defaultdict(set)
    by_orcid: dict[str, set[int]] = defaultdict(set)
    queue: list[tuple] = []
    number = 0

    def add(group: Group) -> None:
        nonlocal number
        shared: dict[int, int] = defaultdict(int)
        for other in group.others:
            for index in by_other[other]:
                shared[index] += 1
        same_orcid = {index for orcid in group.orcids for index in by_orcid[orcid]}
        for index in same_orcid | shared.keys():
            enough = index in same_orcid or shared[index] >= enough_others
            if enough and group.may_join(alive[index]):
                size = len(alive[index].papers) + len(group.papers)
                heapq.heappush(queue, (index not in same_orcid, -shared[index], -size, index, number))
        alive[number] = group
        for other in group.others:
            by_other[other].add(number)
        for orcid in group.orcids:
            by_orcid[orcid].add(number)
        number += 1

    def remove(index: int) -> Group:
        group = alive.pop(index)
        for other in group.others:
            by_other[other].discard(index)
        for orcid in group.orcids:
            by_orcid[orcid].discard(index)
        return group

    for group in groups:
        add(group)
    while queue:
        *_, first, second = heapq.heappop(queue)
        if first in alive and second in alive:
            add(remove(first).joined(remove(second)))
    return list(alive.values())


def name_page(person: str) -> str:
    """The page without a number that belongs to a numbered person: 60/826-1 gives 60/826."""
    head, dash, tail = person.rpartition("-")
    return head if dash and tail.isdigit() else person


def load_same_people(path: Path = CONFIG_DIR / "same_people.toml") -> dict[str, str]:
    """People with several DBLP ids: every further id = the first id."""
    listed = tomllib.loads(path.read_text())["same"]
    if len({person for people in listed for person in people}) < sum(map(len, listed)):
        raise ValueError(f"{path.name} lists an id twice")
    return {person: people[0] for people in listed for person in people[1:]}


def join_ids(
    entries: pl.DataFrame,
    person_orcids: dict[str, set[str]],
    same: dict[str, str],
    known: Collection[str],
) -> tuple[pl.DataFrame, dict[str, set[str]]]:
    """Give the papers and ORCIDs of every further id to the first one. `known` are ids that may be listed."""
    if unknown := (same.keys() | set(same.values())) - set(known):
        raise ValueError(f"same_people.toml: not the id of one person in these tables: {sorted(unknown)}")
    renamed = entries.with_columns(pl.col("creator").replace(same))
    written = pl.DataFrame({"paper": entries["paper"], "first": renamed["creator"], "id": entries["creator"]})
    twice = written.filter(pl.col("first").is_in(list(same.values()))).group_by("paper", "first")
    if both := twice.agg(pl.col("id").n_unique()).filter(pl.col("id") > 1)["first"].to_list():
        raise ValueError(f"same_people.toml: two ids of one person wrote the same paper: {sorted(both)}")
    orcids: dict[str, set[str]] = defaultdict(set)
    for person, found in person_orcids.items():
        orcids[same.get(person, person)] |= found
    return renamed, orcids


def load_left_out(path: Path = LEFT_OUT) -> list[str]:
    """DBLP ids of the people who asked to be left out, from lines with an id or its address at DBLP."""
    lines = path.read_text().splitlines() if path.exists() else []
    written = [text for line in lines if (text := re.split(r"[#?]", line)[0].strip())]
    if unclear := [text for text in written if re.search(r"[\s,;]", text)]:
        raise ValueError(f"{path.name}: one id on each line, and remarks only after a #: {unclear}")
    return sorted({re.sub(r"\.\w+$", "", text.rpartition("/pid/")[2]) for text in written})


def without_orcids(groups: Iterable[Group]) -> list[Group]:
    return [replace(group, orcids=set()) for group in groups]


def read_pages(
    entries: pl.DataFrame, ambiguous: set[str], person_orcids: dict[str, set[str]]
) -> dict[str, list[Group]]:
    """The evidence on every ambiguous page before joining: its numbered people, and one group per entry.

    `entries` has paper, creator and orcid, one row per author entry. The row number identifies the entry.
    """
    authors: dict[int, set[str]] = defaultdict(set)
    numbered = {
        person: Group(person, orcids=set(orcids), crowd=True)
        for person, orcids in person_orcids.items()
        if person not in ambiguous and name_page(person) in ambiguous
    }
    rows = entries.select("paper", "creator", "orcid").rows()
    for paper, creator, _ in rows:
        authors[paper].add(creator)
    single: dict[str, list[Group]] = defaultdict(list)
    for index, (paper, creator, orcid) in enumerate(rows):
        crowd = len(authors[paper]) > MOST_AUTHORS
        entry = Group(None, {paper}, authors[paper] - {creator}, {orcid} if orcid else set(), [index], crowd)
        if creator in ambiguous:
            single[creator].append(entry)
        elif name_page(creator) in ambiguous:
            group = numbered.get(creator, Group(creator, crowd=True))
            numbered[creator] = group.joined(replace(entry, entries=[]))
    pages = {page: [] for page in sorted(single)}
    for person in sorted(numbered):
        if name_page(person) in pages:
            pages[name_page(person)].append(numbered[person])
    return {page: people + single[page] for page, people in pages.items()}


def score_hidden_orcids(pages: dict[str, list[Group]]) -> dict[str, float]:
    """Join without ORCIDs, then compare with them.

    Precision: of the pairs of entries put together, how many have the same ORCID. Recall: of the pairs with
    the same ORCID, how many were put together. Only entries on ambiguous pages with an ORCID count.
    """
    right = grouped = same = 0
    for groups in pages.values():
        orcid_of = {g.entries[0]: next(iter(g.orcids)) for g in groups if g.entries and g.orcids}
        if len(orcid_of) < 2:
            continue
        same += _pairs(Counter(orcid_of.values()))
        for group in join_groups(without_orcids(groups)):
            counts = Counter(orcid_of[entry] for entry in group.entries if entry in orcid_of)
            grouped += _pairs({"all": sum(counts.values())})
            right += _pairs(counts)
    return {
        "precision": right / grouped,
        "recall": right / same,
        "grouped_pairs": grouped,
        "same_pairs": same,
    }


def _pairs(counts: dict) -> int:
    return sum(count * (count - 1) // 2 for count in counts.values())


def score_hidden_numbers(
    entries: pl.DataFrame, ambiguous: set[str], person_orcids: dict[str, set[str]], share: float = 0.1
) -> dict[str, float]:
    """Move some entries of numbered people to the page without a number and see where the rule puts them."""
    pages = [name_page(creator) for creator in entries["creator"]]
    table = entries.with_row_index("entry").with_columns(pl.Series("page", pages))
    numbered = table.filter((pl.col("page") != pl.col("creator")) & pl.col("page").is_in(list(ambiguous)))
    truth = dict(numbered.sample(fraction=share, seed=1).select("entry", "creator").rows())
    moved = pl.col("entry").is_in(list(truth))
    hidden = table.with_columns(
        pl.when(moved).then(pl.col("page")).otherwise(pl.col("creator")).alias("creator"),
        pl.when(moved).then(None).otherwise(pl.col("orcid")).alias("orcid"),
    )
    right = wrong = 0
    for groups in read_pages(hidden, ambiguous, person_orcids).values():
        for group in join_groups(groups):
            found = [truth[entry] for entry in group.entries if entry in truth]
            if group.person:
                right += found.count(group.person)
                wrong += len(found) - found.count(group.person)
    return {"hidden": len(truth), "right": right, "wrong": wrong, "left_over": len(truth) - right - wrong}


@dataclass
class People:
    """`stars` has star, pid, name and confirmed. `star_of_entry` follows the rows of the entry table.

    A star is confirmed if DBLP tells the person apart from others and assigned most of the papers itself.
    `left_out` counts the stars that were not made because somebody asked for it, by DBLP id.
    """

    stars: pl.DataFrame
    star_of_entry: list[int | None]
    pages: dict[str, list[Group]]
    star_of_group: dict[tuple[str, int], int]
    left_out: Counter[str]


def assign_stars(
    entries: pl.DataFrame,
    pages: dict[str, list[Group]],
    names: dict[str, str],
    left_out: Collection[str] = (),
) -> People:
    """Number the stars. `pages` holds the joined groups.

    A creator missing from `names` gets no star, and neither do the DBLP ids in `left_out`.
    """
    keys: dict[tuple[str, int], int] = {}  # (DBLP id, 0) or, for an unresolved group, (page, 1, 2, ...)
    not_made: set[tuple[str, int]] = set()
    star_of_entry: list[int | None] = [None] * entries.height

    def star(key: tuple[str, int]) -> int | None:
        if key[0] in left_out:
            not_made.add(key)
            return None
        return keys.setdefault(key, len(keys))

    for index, creator in enumerate(entries["creator"]):
        if creator in names and creator not in pages:
            star_of_entry[index] = star((creator, 0))
    star_of_group = {}
    unsure = set()
    for page, groups in pages.items():
        for position, group in enumerate(groups):
            if group.entries:
                number = star((group.person, 0) if group.person else (page, position + 1))
                if number is None:
                    continue
                star_of_group[(page, position)] = number
                if not group.confirmed():
                    unsure.add(number)
                for entry in group.entries:
                    star_of_entry[entry] = number
    stars = pl.DataFrame(
        [
            (number, pid, names.get(pid) or names[name_page(pid)], number not in unsure)
            for (pid, _), number in keys.items()
        ],
        schema={"star": pl.UInt32, "pid": pl.String, "name": pl.String, "confirmed": pl.Boolean},
        orient="row",
    )
    return People(stars, star_of_entry, pages, star_of_group, Counter(pid for pid, _ in not_made))
