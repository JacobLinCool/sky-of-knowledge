"""Merge the venue tables into one list of papers, with a type, dates and an edition for each."""

import math
import re
import tomllib
from collections import Counter, defaultdict
from dataclasses import dataclass, field, replace
from pathlib import Path

import polars as pl

from skymap.config import CONFIG_DIR, DBLP, Venue, read_raw
from skymap.dates import Event, from_days, read_event, title_years, to_days, whole_year
from skymap.fetch import stream_file

TYPES = ["main", "findings", "industry", "demo", "workshop", "companion", "student", "tutorial"]
TYPE_SUFFIX = [
    "",
    " Findings",
    " Industry",
    " Demos",
    " Workshops",
    " Companion",
    " Student Papers",
    " Tutorials",
]
DEFAULT_TYPES = [TYPES.index(name) for name in ("main", "findings", "industry")]

# The first pattern found in a volume title decides its type. "ISCA Tutorial and Research Workshop" is the
# name of a workshop series, not a tutorial, and "SIGCHI" sessions hide behind several spellings.
_TITLE_TYPES = [
    ("findings", r"\bfindings of\b"),
    ("main", r"\bshort papers\b"),
    ("companion", r"\b(?:companion|adjunct|exten[dt]ed abstracts?|late.breaking)\b"),
    ("student", r"\bstudent\b"),
    ("tutorial", r"\btutorials?\b(?! and research)"),
    ("demo", r"\bdemo(?:s|nstrations?|strations?)?\b|\bcompetitions?\b"),
    ("industry", r"\bindustr(?:y|ial)\b"),
    ("workshop", r"\bworkshops?\b|\S@\S"),
]

UBICOMP = "conf/huc"
IMWUT = "journals/imwut"
PACMHCI = "journals/pacmhci"

# A main volume with this many papers of so few pages should be looked at: it may contain demos or posters.
BRIEF, MANY_BRIEF = 3, 10
# Editions of one conference are compared with each other if they start within this many days.
SAME_EVENT_DAYS = 200
# Two side volumes with one name become one edition if there are at most this many days between them.
JOIN_DAYS = 7


class BuildError(Exception):
    """The raw tables break a rule the web page relies on."""


@dataclass(frozen=True)
class Overrides:
    volumes: dict[str, dict]
    conferences: dict[tuple[str, int], Event]
    issues: dict[tuple[str, str, str], tuple[str, int]]
    city_names: dict[str, str] = field(default_factory=dict)


def load_overrides(path: Path = CONFIG_DIR / "date_overrides.toml") -> Overrides:
    data = tomllib.loads(path.read_text())
    keys = Counter(key for entry in data["volume"] for key in entry["keys"])
    if twice := sorted(key for key, count in keys.items() if count > 1):
        raise SystemExit(f"{path.name} has more than one entry for {', '.join(twice)}. Put them together.")
    return Overrides(
        {key: entry for entry in data["volume"] for key in entry["keys"]},
        {
            (entry["key"], entry["year"]): Event(entry["start"], entry["end"], True, entry["city"])
            for entry in data["conference"]
        },
        {
            (entry["journal"], entry["volume"], entry["issue"]): (entry["conference"], entry["year"])
            for entry in data["issue"]
        },
        data["city_names"],
    )


@dataclass(frozen=True)
class PagePart:
    """The part of a volume that holds short reports. Pages are article numbers if DBLP gives those."""

    first: int = 0
    last: float = math.inf
    most_pages: float = math.inf

    def holds(self, first: int | None, pages: int | None) -> bool:
        if first is None:  # the heading of a session, not a paper
            return True
        if not self.first <= first <= self.last:
            return False
        return self.most_pages == math.inf or (pages is not None and pages <= self.most_pages)


def load_short_reports(path: Path = CONFIG_DIR / "venues.toml") -> dict[str, list[PagePart]]:
    parts = {}
    for volume, entry in tomllib.loads(path.read_text())["short_reports"].items():
        parts[volume] = [
            PagePart(part.get("from", 0), part.get("to", math.inf), part.get("most_pages", math.inf))
            for part in (entry if isinstance(entry, list) else [entry])
        ]
    return parts


_PAGES = re.compile(r"(?:(\d+):)?[A-Za-z]*(\d+)(?:-(?:\d+:)?[A-Za-z]*(\d+)?)?")


def read_pages(text: str | None) -> tuple[int | None, int | None]:
    """First page and number of pages: "441-444" gives 441 and 4. "47:1-47:15" is article 47 with 15 pages."""
    found = _PAGES.fullmatch(text or "")
    if not found:
        return None, None
    article, first, last = found.groups()
    if last is None:
        pages = None if text.endswith("-") else 1
    else:
        pages = int(last) - int(first) + 1
    return int(article or first), pages


def title_type(title: str, workshop_is_main: bool = False) -> int:
    for name, pattern in _TITLE_TYPES:
        if re.search(pattern, title, re.IGNORECASE):
            return 0 if name == "workshop" and workshop_is_main else TYPES.index(name)
    return 0


def load_rows(folder: Path, venues: list[Venue]) -> pl.DataFrame:
    """One row per venue, paper and author entry, as DBLP returned them."""
    tables = [
        read_raw(folder / f"{stream_file(venue.key)}.csv.gz").with_columns(pl.lit(index).alias("venue"))
        for index, venue in enumerate(venues)
    ]
    return pl.concat(tables).with_columns(
        pl.col("paper", "volume").str.strip_prefix(DBLP + "rec/"),
        pl.col("creator").str.strip_prefix(DBLP + "pid/"),
        pl.col("orcid").str.strip_prefix("https://orcid.org/"),
        pl.col("event", "year", "ordinal").cast(pl.Int32),
    )


def merge_papers(rows: pl.DataFrame) -> pl.DataFrame:
    """One row per paper with an author, keeping every venue it is listed under."""
    facts = ["paper", "title", "event", "year", "volume", "journalVolume", "journalIssue"]
    distinct = rows.select(facts).unique()
    twice = distinct.filter(distinct["paper"].is_duplicated())["paper"].unique().sort()
    if len(twice):
        raise BuildError(
            f"{len(twice)} papers are listed with different facts, perhaps because their tables were fetched "
            f"on different days: {twice.head(5).to_list()}"
        )
    papers = (
        rows.filter(pl.col("creator").is_not_null())
        .group_by("paper")
        .agg(
            pl.col("title", "event", "year", "volume", "journalVolume", "journalIssue").drop_nulls().first(),
            pl.col("venue").unique().sort().alias("venues"),
        )
        .sort("paper")
    )
    undated = papers.filter(
        pl.when(pl.col("volume").is_null()).then(pl.col("year")).otherwise(pl.col("event")).is_null()
    )
    if undated.height:
        raise BuildError(f"{undated.height} papers have no year: {undated['paper'].head(5).to_list()}")
    return papers


@dataclass
class Occasion:
    """What the papers of one volume or journal issue share."""

    name: str
    venues: tuple[int, ...]
    type: int
    event: Event


@dataclass
class VolumeNotes:
    """What a person should look at after a build."""

    mismatches: list[dict] = field(default_factory=list)
    undated: list[dict] = field(default_factory=list)
    switched_off: list[dict] = field(default_factory=list)
    short_reports: list[dict] = field(default_factory=list)
    many_short: list[dict] = field(default_factory=list)
    apart: list[dict] = field(default_factory=list)
    odd_length: list[dict] = field(default_factory=list)
    same_name: list[dict] = field(default_factory=list)


class Calendar:
    """Finds the name, type and dates of every volume and journal issue."""

    def __init__(self, folder: Path, venues: list[Venue], config: Path = CONFIG_DIR / "venues.toml"):
        data = tomllib.loads(config.read_text())
        self.venues = venues
        self.volume_types = {key: TYPES.index(name) for key, name in data["volume_types"].items()}
        self.names = {venue.key: venue.name for venue in venues} | data["journal_conferences"]
        self.overrides = load_overrides()
        self.notes = VolumeNotes()
        titles = read_raw(folder / "volumes.csv.gz")
        self.titles = {
            volume.removeprefix(DBLP + "rec/"): title
            for volume, title in titles.select("volume", "title").rows()
        }
        self.conferences = self._read_conferences(read_raw(folder / "journal-conferences.csv.gz"))

    def _read_conferences(self, table: pl.DataFrame) -> dict[tuple[str, int], Event]:
        """The days of each conference that publishes in PACMHCI, from its own volumes."""
        found: dict[tuple[str, int], tuple[tuple, Event]] = {}
        for stream, volume, title, year in table.select("stream", "volume", "title", "year").rows():
            years = title_years(title)
            event = read_event(title, max(years) if years else int(year))
            if not event.exact:
                continue
            key = (stream.removeprefix(DBLP + "streams/"), event.start.year)
            # Prefer the main volume, then a companion, then anything else; then the longest.
            order = [0, 5].index(kind) if (kind := title_type(title)) in (0, 5) else 2
            rank = (order, (event.start - event.end).days, volume)
            if key not in found or rank < found[key][0]:
                found[key] = (rank, event)
        return {key: event for key, (_, event) in found.items()} | self.overrides.conferences

    def add_ubicomp(self, papers: pl.DataFrame) -> None:
        """UbiComp has no papers in PACMHCI, so its days come from its own volumes in the venue list."""
        for volume, year in papers.select("volume", "event").drop_nulls().unique().sort("volume").rows():
            if volume.startswith(UBICOMP + "/") and title_type(self.titles[volume]) in (0, 5):
                event = read_event(self.titles[volume], year)
                if event.exact:
                    self.conferences.setdefault((UBICOMP, year), event)

    def _name(self, venues: tuple[int, ...], year: int, kind: int) -> str:
        conferences = [i for i in venues if not self.venues[i].key.startswith("journals/")]
        return "-".join(self.venues[i].name for i in conferences) + f" {year}" + TYPE_SUFFIX[kind]

    def city(self, event: Event) -> Event:
        return replace(event, city=self.overrides.city_names.get(event.city, event.city))

    def volume(
        self, key: str, year: int, venues: tuple[int, ...], papers: int, short: bool = False
    ) -> Occasion:
        """`short` is true for the short reports of a main volume, which become companion papers."""
        title = self.titles[key]
        entry = self.overrides.volumes.get(key, {})
        if "venues" in entry:
            order = {venue.key: index for index, venue in enumerate(self.venues)}
            venues = tuple(sorted({*venues, *(order[venue] for venue in entry["venues"])}))
        event = read_event(title, year)
        if (key.split("/")[0] + "/" + key.split("/")[1], year) in self.overrides.conferences:
            event = self.overrides.conferences[(key.rsplit("/", 1)[0], year)]
        if "start" in entry:
            event = Event(entry["start"], entry["end"], True, event.city)
        if "city" in entry:
            event = replace(event, city=entry["city"])

        named = any(self.venues[i].workshop_is_main for i in venues)
        kind = self.volume_types.get(key, title_type(title, named))
        edition_year = entry.get("edition_year", event.start.year if "start" in entry else year)
        event = self.city(event)
        if short:
            kind = TYPES.index("companion")
            name = entry["name"] + TYPE_SUFFIX[kind] if "name" in entry else None
            return Occasion(name or self._name(venues, edition_year, kind), venues, kind, event)
        note = {"volume": key, "papers": papers, "title": title}
        years = title_years(title)
        if years and year not in years:
            self.notes.mismatches.append(
                note | {"event_year": year, "title_years": sorted(years), "used": str(event.start)}
            )
        if not event.exact:
            self.notes.undated.append(note | {"start": str(event.start), "end": str(event.end)})
        if kind not in DEFAULT_TYPES:
            self.notes.switched_off.append(note | {"type": TYPES[kind], "by_hand": key in self.volume_types})
        return Occasion(entry.get("name") or self._name(venues, edition_year, kind), venues, kind, event)

    def issue(self, journal: str, volume: str, issue: str, year: int, streams: tuple[str, ...],
              venues: tuple[int, ...], papers: int) -> Occasion:  # fmt: skip
        """A journal issue takes the days of the conference where its papers are presented."""
        if journal == IMWUT:
            # Issue 4 appears in December, after that year's UbiComp.
            conference, held = UBICOMP, year + (issue == "4")
        elif (journal, volume, issue) in self.overrides.issues:
            conference, held = self.overrides.issues[(journal, volume, issue)]
        else:
            conference, held = (streams[0], year) if streams else ("", year)
        event = self.conferences.get((conference, held))
        if event is None:
            held = year
            event = whole_year(year)
            name = f"{self.venues[venues[-1]].name} {volume}({issue})"
            self.notes.undated.append(
                {
                    "volume": name,
                    "papers": papers,
                    "title": f"no date for {conference or 'an unnamed conference'}",
                    "start": str(event.start),
                    "end": str(event.end),
                }  # fmt: skip
            )
        name = f"{self.names[conference]} {held}" if conference else f"{self.venues[venues[-1]].name} {year}"
        return Occasion(name, venues, 0, self.city(event))

    def is_main(self, key: str, venues: tuple[int, ...]) -> bool:
        named = any(self.venues[i].workshop_is_main for i in venues)
        return self.volume_types.get(key, title_type(self.titles[key], named)) == 0


def find_short_reports(
    papers: pl.DataFrame, pages: pl.DataFrame, parts: dict[str, list[PagePart]], calendar: Calendar
) -> pl.DataFrame:
    """Add the column `short`: a report of a few pages inside a main volume, by the parts in venues.toml.

    `pages` has paper and pages for the venues whose page numbers were fetched.
    """
    table = papers.join(pages, on="paper", how="left", maintain_order="left")
    known = set(pages["paper"].str.extract(r"^(conf/[^/]+)/").unique())
    short = []
    counts: dict[str, list] = defaultdict(list)
    for paper, volume, venues, text in table.select("paper", "volume", "venues", "pages").rows():
        first, length = read_pages(text)
        main = volume is not None and calendar.is_main(volume, tuple(venues))
        if volume in parts and not main:
            raise BuildError(f"short_reports lists {volume}, which is not a main volume")
        is_short = volume in parts and any(part.holds(first, length) for part in parts[volume])
        short.append(is_short)
        if main and paper.rsplit("/", 1)[0] in known:
            counts[volume].append((is_short, length))
    if missing := sorted(parts.keys() - counts.keys()):
        raise BuildError(f"short_reports lists volumes without papers or page numbers: {missing}")
    for volume, found in sorted(counts.items()):
        note = {"volume": volume, "papers": len(found), "title": calendar.titles[volume]}
        if volume in parts:
            moved = sum(is_short for is_short, _ in found)
            calendar.notes.short_reports.append(note | {"short": moved})
        else:
            brief = sum(length is not None and length <= BRIEF for _, length in found)
            if brief >= MANY_BRIEF:
                calendar.notes.many_short.append(note | {"short": brief})
    return papers.with_columns(pl.Series("short", short, dtype=pl.Boolean))


def date_papers(
    papers: pl.DataFrame, calendar: Calendar, streams: pl.DataFrame
) -> tuple[pl.DataFrame, pl.DataFrame]:
    """Give every paper an edition. Returns the papers with an `edition` column, and the editions."""
    calendar.add_ubicomp(papers)
    keys = ["volume", "journalVolume", "journalIssue", "when", "streams", "venues", "short"]
    if "short" not in papers.columns:
        papers = papers.with_columns(pl.lit(False).alias("short"))
    journal_of = {index: venue.key for index, venue in enumerate(calendar.venues)}
    papers = papers.join(streams, on="paper", how="left").with_columns(
        pl.col("streams").fill_null(pl.lit([], dtype=pl.List(pl.String))),
        pl.when(pl.col("volume").is_null()).then(pl.col("year")).otherwise(pl.col("event")).alias("when"),
        pl.when(pl.col("volume").is_not_null())
        .then(None)
        .otherwise(pl.col("journalIssue"))
        .alias("journalIssue"),
    )
    groups = papers.group_by(keys).len().sort(keys)

    occasions: list[Occasion] = []
    for volume, journal_volume, issue, year, its_streams, venues, short, count in groups.rows():
        venues = tuple(venues)
        if volume is not None:
            occasions.append(calendar.volume(volume, year, venues, count, short))
        else:
            journal = journal_of[venues[-1]] if IMWUT != journal_of[venues[0]] else IMWUT
            occasions.append(
                calendar.issue(journal, journal_volume, issue or "", year, tuple(its_streams), venues, count)
            )

    join_close_occasions(occasions)

    # Volumes with the same name, venues, type and days are one edition. The city is the most common spelling.
    cities: dict[tuple, Counter] = defaultdict(Counter)
    identity = []
    for occasion, count in zip(occasions, groups["len"], strict=True):
        event = occasion.event
        key = (event.start, occasion.name, occasion.type, occasion.venues, event.end, event.exact)
        identity.append(key)
        cities[key][event.city] += count
    order = {key: number for number, key in enumerate(sorted(cities))}
    editions = pl.DataFrame(
        [
            (number, name, _pick_city(cities[key]), [calendar.venues[i].key for i in venues], kind,
             to_days(start), to_days(end), exact)
            for key, number in order.items()
            for start, name, kind, venues, end, exact in [key]
        ],
        schema={"edition": pl.UInt32, "name": pl.String, "city": pl.String, "venues": pl.List(pl.String),
                "type": pl.UInt8, "start": pl.Int32, "end": pl.Int32, "dated": pl.Boolean},
        orient="row",
    )  # fmt: skip
    groups = groups.with_columns(
        pl.Series("edition", [order[key] for key in identity], dtype=pl.UInt32),
        pl.Series("type", [occasion.type for occasion in occasions], dtype=pl.UInt8),
    )
    dated = papers.join(groups.drop("len"), on=keys, how="left", nulls_equal=True)
    if dated.height != papers.height or dated["edition"].null_count():
        raise BuildError("a paper did not get exactly one edition")
    editions = _fill_cities(editions)
    check_editions(editions, calendar.notes)
    return dated, editions


def join_close_occasions(occasions: list[Occasion]) -> None:
    """Side volumes with one name, such as the workshops before and after a conference, share their days."""
    alike: dict[tuple, list[Occasion]] = defaultdict(list)
    for occasion in occasions:
        if occasion.type and occasion.event.exact:
            alike[(occasion.name, occasion.venues, occasion.type)].append(occasion)
    for group in alike.values():
        group.sort(key=lambda occasion: (occasion.event.start, occasion.event.end))
        run = [group[0]]
        for occasion in [*group[1:], None]:
            end = max(member.event.end for member in run)
            if occasion and (occasion.event.start - end).days <= JOIN_DAYS:
                run.append(occasion)
                continue
            for member in run:
                member.event = replace(member.event, start=run[0].event.start, end=end)
            run = [occasion]


def check_editions(editions: pl.DataFrame, notes: VolumeNotes) -> None:
    """Note what is probably a mistake in a title: days or a city that do not fit the main conference."""
    rows = editions.filter("dated").rows(named=True)
    mains = [row for row in rows if row["type"] == 0]
    for row in rows:
        its_days = row["end"] - row["start"] + 1
        shown = {
            "name": row["name"], "city": row["city"], "start": str(from_days(row["start"])),
            "end": str(from_days(row["end"])),
        }  # fmt: skip
        if row["type"] == 0:
            if its_days < 2 or its_days > 9:
                notes.odd_length.append(shown | {"days": its_days})
            continue
        if TYPES[row["type"]] not in ("findings", "industry", "demo", "companion"):
            continue
        near = [
            (max(main["start"] - row["end"], row["start"] - main["end"], 0), main["city"] != row["city"],
             main["edition"], main)
            for main in mains
            if set(main["venues"]) & set(row["venues"]) or row["name"].startswith(main["name"] + " ")
        ]  # fmt: skip
        gap, other_city, _, main = min(near, default=(SAME_EVENT_DAYS + 1, True, 0, None))
        if gap > SAME_EVENT_DAYS:
            notes.apart.append(shown | {"main": "none", "gap": None, "why": "no main conference"})
        elif gap or other_city:
            why = "days" if gap else "city"
            notes.apart.append(
                shown | {"main": main["name"], "gap": gap, "why": why, "main_city": main["city"],
                         "main_start": str(from_days(main["start"])), "main_end": str(from_days(main["end"]))}
            )  # fmt: skip
    twice = editions.filter(pl.col("name").is_duplicated()).sort("name", "start")
    for name, city, start, end in twice.select("name", "city", "start", "end").rows():
        notes.same_name.append(
            {"name": name, "city": city, "start": str(from_days(start)), "end": str(from_days(end))}
        )


def _pick_city(spellings: Counter) -> str:
    known = {city: count for city, count in spellings.items() if city}
    return max(known, key=lambda city: (known[city], city)) if known else ""


def _town(city: str) -> str:
    return re.sub(r"\W", "", city.split(",")[0]).casefold()


def _fill_cities(editions: pl.DataFrame) -> pl.DataFrame:
    """Give an edition the city of another one of the same venues that overlaps in time.

    This is done if the edition has no city, or if it names the town of the main conference in another
    spelling, such as "Miami, FL, USA" and "Miami, Florida, USA".
    """
    rows = editions.rows(named=True)
    known = [row for row in rows if row["city"]]
    cities = []
    for row in rows:
        near = [
            other
            for other in known
            if set(other["venues"]) & set(row["venues"])
            and row["dated"] and other["start"] <= row["end"] and row["start"] <= other["end"]
        ]  # fmt: skip
        same = [
            other["city"]
            for other in near
            if not other["type"] and _town(other["city"]) == _town(row["city"])
        ]
        if row["city"]:
            cities.append(same[0] if row["type"] and same else row["city"])
        else:
            cities.append(near[0]["city"] if near else "")
    return editions.with_columns(pl.Series("city", cities))


def number_papers(papers: pl.DataFrame) -> pl.DataFrame:
    """The final paper table, in order of edition."""
    table = papers.sort("edition", "paper").select(
        pl.int_range(pl.len(), dtype=pl.UInt32).alias("paper"),
        (pl.lit(DBLP + "rec/") + pl.col("paper")).alias("iri"),
        "title",
        "edition",
        pl.col("type").is_in(DEFAULT_TYPES).alias("default"),
    )
    if table["iri"].n_unique() != table.height:
        raise BuildError("a paper appears twice")
    return table


def import_papers(
    folder: Path, venues: list[Venue]
) -> tuple[pl.DataFrame, pl.DataFrame, pl.DataFrame, VolumeNotes]:
    """Returns the papers, the editions, one row per author entry with its paper number, and the notes."""
    rows = load_rows(folder, venues)
    streams = (
        read_raw(folder / "journal-streams.csv.gz")
        .with_columns(
            pl.col("paper").str.strip_prefix(DBLP + "rec/"),
            pl.col("stream").str.strip_prefix(DBLP + "streams/"),
        )
        .filter(~pl.col("stream").str.starts_with("journals/"))
        .group_by("paper")
        .agg(pl.col("stream").sort().alias("streams"))
    )
    pages = pl.concat(
        [
            read_raw(folder / f"{stream_file(venue.key, 'page-numbers')}.csv.gz")
            for venue in venues
            if venue.page_numbers
        ]
    ).with_columns(pl.col("paper").str.strip_prefix(DBLP + "rec/"))
    calendar = Calendar(folder, venues)
    if unknown := (calendar.overrides.volumes.keys() | calendar.volume_types.keys()) - calendar.titles.keys():
        raise BuildError(
            f"venues.toml or date_overrides.toml name volumes that are not in these tables: {sorted(unknown)}"
        )
    merged = find_short_reports(merge_papers(rows), pages, load_short_reports(), calendar)
    dated, editions = date_papers(merged, calendar, streams)
    papers = number_papers(dated)
    numbers = papers.select("paper", pl.col("iri").str.strip_prefix(DBLP + "rec/").alias("key"))
    entries = (
        rows.filter(pl.col("creator").is_not_null())
        .group_by(pl.col("paper").alias("key"), "ordinal", "creator")
        .agg(pl.col("orcid").drop_nulls().min())
        .join(numbers, on="key")
        .select("paper", "ordinal", "creator", "orcid")
        .sort("paper", "ordinal", "creator")
    )
    return papers, editions, entries, calendar.notes


def paper_years(papers: pl.DataFrame, editions: pl.DataFrame) -> pl.DataFrame:
    """`paper` and the `year` in which its event starts."""
    years = [from_days(start).year for start in editions["start"]]
    table = editions.select("edition").with_columns(pl.Series("year", years, dtype=pl.Int32))
    return papers.join(table, on="edition", how="left", maintain_order="left").select("paper", "year")
