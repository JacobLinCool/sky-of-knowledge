"""Download the raw DBLP tables over SPARQL, one request at a time.

Every answer is stored as a gzipped CSV under data/raw/<date>/, and its query in requests.jsonl. A question
that has an answer is never asked again, so an interrupted run continues where it stopped.

A question that has changed is asked again, and the new answer replaces the file once it is complete. This
happens when venues.toml changes: with one more venue, a run into an existing folder asks for the papers of
that venue, again for the tables that cover all venues or all venues of its field, and for the ambiguous pages
that are new. The order of the venues does not matter.
"""

import argparse
import csv
import gzip
import io
import json
import re
import time
from collections.abc import Iterable
from datetime import date
from pathlib import Path

import httpx

from skymap.config import DBLP, RAW_DIR, Field, Venue, load_venues, read_raw

ENDPOINT = "https://sparql.dblp.org/sparql"
SECONDS_BETWEEN_REQUESTS = 10  # Crawl-delay in the site's robots.txt
SECONDS_AFTER_REFUSAL = 90
TIMEOUT = 180
ATTEMPTS = 4
PAGES_PER_BATCH = 100
# The server writes this into the body when a query fails after the first rows were already sent.
ERROR_MARK = "!!!!>>#"

PAGE_IRI = re.compile(r"<(https://dblp\.org/pid/[^>]+)>")
LIST = re.compile(r"\{ (<[^{}]+>) \}")  # the items after VALUES

PREFIX = "PREFIX dblp: <https://dblp.org/rdf/schema#>\n"

STREAM = """SELECT ?paper ?title ?event ?year ?month ?volume ?journal ?journalVolume ?journalIssue
       ?ordinal ?creator ?name ?orcid WHERE {
  ?paper dblp:publishedInStream <%s> .
  OPTIONAL { ?paper dblp:title ?title }
  OPTIONAL { ?paper dblp:yearOfEvent ?event }
  OPTIONAL { ?paper dblp:yearOfPublication ?year }
  OPTIONAL { ?paper dblp:monthOfPublication ?month }
  OPTIONAL { ?paper dblp:publishedAsPartOf ?volume }
  OPTIONAL { ?paper dblp:publishedInJournal ?journal }
  OPTIONAL { ?paper dblp:publishedInJournalVolume ?journalVolume }
  OPTIONAL { ?paper dblp:publishedInJournalVolumeIssue ?journalIssue }
  OPTIONAL {
    ?paper dblp:hasSignature ?entry .
    ?entry dblp:signatureOrdinal ?ordinal ; dblp:signatureCreator ?creator ; dblp:signatureDblpName ?name .
    OPTIONAL { ?entry dblp:signatureOrcid ?orcid }
  }
  FILTER NOT EXISTS { ?paper a dblp:Editorship }
}"""

VOLUMES = """SELECT DISTINCT ?volume ?title ?event ?year WHERE {
  VALUES ?stream { %s }
  ?paper dblp:publishedInStream ?stream ; dblp:publishedAsPartOf ?volume .
  ?volume dblp:title ?title .
  OPTIONAL { ?volume dblp:yearOfEvent ?event }
  OPTIONAL { ?volume dblp:yearOfPublication ?year }
}"""

# The journals publish papers of many conferences. These two tables say which, and when those took place.
JOURNAL_STREAMS = """SELECT DISTINCT ?paper ?stream WHERE {
  VALUES ?journal { %s }
  ?paper dblp:publishedInStream ?journal ; dblp:publishedInStream ?stream .
}"""

JOURNAL_CONFERENCES = """SELECT DISTINCT ?stream ?volume ?title ?event ?year WHERE {
  { SELECT DISTINCT ?stream WHERE {
      VALUES ?journal { %s }
      ?paper dblp:publishedInStream ?journal ; dblp:publishedInStream ?stream .
  } }
  ?volume dblp:publishedInStream ?stream ; a dblp:Editorship ; dblp:title ?title .
  OPTIONAL { ?volume dblp:yearOfEvent ?event }
  OPTIONAL { ?volume dblp:yearOfPublication ?year }
}"""

# Some main volumes also hold short reports. The page numbers tell the two apart.
PAGE_NUMBERS = """SELECT ?paper ?pages WHERE {
  ?paper dblp:publishedInStream <%s> ; dblp:pagination ?pages .
}"""

CREATORS = """SELECT DISTINCT ?creator ?name ?type WHERE {
  VALUES ?stream { %s }
  ?paper dblp:publishedInStream ?stream ; dblp:createdBy ?creator .
  ?creator dblp:primaryCreatorName ?name ; a ?type .
  FILTER(?type != dblp:Creator)
}"""

ORCIDS = """SELECT DISTINCT ?creator ?orcid WHERE {
  VALUES ?stream { %s }
  ?paper dblp:publishedInStream ?stream ; dblp:createdBy ?creator .
  ?creator dblp:orcid ?orcid .
}"""

# People who share a name with an ambiguous page, including those without a paper in our venues.
NAMESAKES = """SELECT DISTINCT ?page ?person ?orcid WHERE {
  VALUES ?stream { %s }
  ?paper dblp:publishedInStream ?stream ; dblp:createdBy ?page .
  ?page a dblp:AmbiguousCreator ; dblp:creatorName ?name .
  ?person dblp:creatorName ?name ; a dblp:Person .
  OPTIONAL { ?person dblp:orcid ?orcid }
}"""

AUTHOR_INSTITUTIONS = """SELECT ?creator ?institution (COUNT(DISTINCT ?paper) AS ?papers)
       (MAX(?year) AS ?latest) WHERE {
  { SELECT DISTINCT ?creator WHERE {
      VALUES ?stream { %s }
      ?own dblp:publishedInStream ?stream ; dblp:createdBy ?creator .
  } }
  ?entry dblp:signatureCreator ?creator ; dblp:signatureInstitution ?institution ;
         dblp:signaturePublication ?paper .
  ?paper dblp:yearOfPublication ?year .
} GROUP BY ?creator ?institution"""

INSTITUTIONS = """SELECT ?institution ?name ?city ?country WHERE {
  ?institution dblp:primaryInstitutionName ?name .
  OPTIONAL {
    ?institution dblp:hasLocation ?place .
    ?place dblp:countryName ?country .
    OPTIONAL { ?place dblp:cityName ?city }
  }
}"""

# All DBLP papers of an ambiguous page that name an institution, with the other people on the paper.
PAGE_INSTITUTIONS = """SELECT ?page ?paper ?year ?orcid ?institution
       (GROUP_CONCAT(DISTINCT STR(?other); separator=" ") AS ?others) WHERE {
  VALUES ?page { %s }
  ?entry dblp:signatureCreator ?page ; dblp:signatureInstitution ?institution ;
         dblp:signaturePublication ?paper .
  ?paper dblp:yearOfPublication ?year ; dblp:createdBy ?other .
  OPTIONAL { ?entry dblp:signatureOrcid ?orcid }
} GROUP BY ?page ?paper ?year ?orcid ?institution"""


class RateLimited(Exception):
    pass


class Dblp:
    """A client that waits between requests and asks each question once."""

    def __init__(self, folder: Path):
        self.folder = folder
        self.requests = 0
        self._logged = logged_queries(folder)
        self._last = 0.0
        self._http = httpx.Client(
            timeout=TIMEOUT, headers={"Accept": "text/csv", "User-Agent": "research-data-import/0.1"}
        )

    def path(self, name: str) -> Path:
        return self.folder / f"{name}.csv.gz"

    def _ask(self, query: str) -> str:
        pause = self._last + SECONDS_BETWEEN_REQUESTS - time.monotonic()
        if pause > 0:
            time.sleep(pause)
        self.requests += 1
        try:
            response = self._http.get(ENDPOINT, params={"query": PREFIX + query})
        finally:
            self._last = time.monotonic()
        if response.status_code == 429:
            raise RateLimited
        response.raise_for_status()
        if ERROR_MARK in response.text:
            raise httpx.TransportError("the server stopped in the middle of the result")
        return response.text

    def save(self, name: str, query: str, attempts: int = ATTEMPTS) -> None:
        """Run a query unless it has an answer. Raises RateLimited after the last refused attempt."""
        if has_answer(self.folder, self._logged, name, query):
            return
        target = self.path(name)
        started = time.monotonic()
        for attempt in range(1, attempts + 1):
            try:
                text = self._ask(query)
                break
            except (RateLimited, httpx.TransportError, httpx.HTTPStatusError) as error:
                print(f"{name}: attempt {attempt} failed: {error!r}", flush=True)
                if isinstance(error, httpx.HTTPStatusError) and error.response.status_code < 500:
                    raise
                time.sleep(SECONDS_AFTER_REFUSAL)
                if attempt == attempts:
                    raise
        rows = sum(1 for _ in csv.reader(io.StringIO(text))) - 1
        target.parent.mkdir(parents=True, exist_ok=True)
        partial = target.with_suffix(".part")
        partial.write_bytes(gzip.compress(text.encode(), 6))
        partial.rename(target)
        with (self.folder / "requests.jsonl").open("a") as log:
            log.write(json.dumps({"name": name, "rows": rows, "query": PREFIX + query}) + "\n")
        self._logged[name] = PREFIX + query
        print(f"{name}: {rows:,} rows in {time.monotonic() - started:.1f} s", flush=True)

    def save_batch(self, name: str, template: str, items: list[str]) -> None:
        """Like save, but halves the batch each time the server refuses it."""
        if self.path(name).exists():
            return
        halved = any(self.folder.glob(f"{name}a*.csv.gz"))
        if not halved:
            try:
                self.save(name, template % values(items), attempts=1 if len(items) > 1 else ATTEMPTS)
                return
            except (RateLimited, httpx.TransportError, httpx.HTTPStatusError):
                if len(items) == 1:
                    raise
        middle = (len(items) + 1) // 2
        self.save_batch(name + "a", template, items[:middle])
        self.save_batch(name + "b", template, items[middle:])


def values(iris: Iterable[str]) -> str:
    return " ".join(f"<{iri}>" for iri in iris)


def logged_queries(folder: Path) -> dict[str, str]:
    """The last query stored under each name."""
    log = folder / "requests.jsonl"
    lines = log.read_text().splitlines() if log.exists() else []
    return {request["name"]: request["query"] for request in map(json.loads, lines)}


def same_question(old: str, new: str) -> bool:
    """Whether two queries differ at most in the order of the items they list."""

    def in_order(query: str) -> str:
        return LIST.sub(lambda found: " ".join(sorted(found[1].split())), query)

    return in_order(old) == in_order(new)


def has_answer(folder: Path, logged: dict[str, str], name: str, query: str) -> bool:
    """Whether the table is stored and its query is the same. A table without a query counts as the same."""
    same = name not in logged or same_question(logged[name], PREFIX + query)
    return same and (folder / f"{name}.csv.gz").exists()


def ambiguous_pages(folder: Path) -> list[str]:
    creators = read_raw(folder / "creators.csv.gz")
    return sorted(set(creators.filter(creators["type"] == DBLP + "rdf/schema#AmbiguousCreator")["creator"]))


def missing_pages(folder: Path) -> list[str]:
    """The ambiguous pages that no stored answer covers. A longer venue list asks only for its new ones."""
    asked: set[str] = set()
    for name, query in logged_queries(folder).items():
        if name.startswith("pages/"):
            asked.update(PAGE_IRI.findall(query))
    return [page for page in ambiguous_pages(folder) if page not in asked]


def stream(venue: Venue) -> str:
    return f"{DBLP}streams/{venue.key}"


def stream_file(key: str, folder: str = "streams") -> str:
    return f"{folder}/" + key.replace("/", "-")


def venue_questions(venues: list[Venue]) -> dict[str, str]:
    """The queries about one venue each, by the name of their table."""
    papers = {stream_file(venue.key): STREAM % stream(venue) for venue in venues}
    pages = {
        stream_file(venue.key, "page-numbers"): PAGE_NUMBERS % stream(venue)
        for venue in venues
        if venue.page_numbers
    }
    return papers | pages


def shared_questions(fields: list[Field], venues: list[Venue]) -> dict[str, str]:
    """The queries about several venues at once, by the name of their table."""
    everything = values(map(stream, venues))
    journals = values(stream(venue) for venue in venues if venue.key.startswith("journals/"))
    questions = {
        "volumes": VOLUMES % everything,
        "journal-streams": JOURNAL_STREAMS % journals,
        "journal-conferences": JOURNAL_CONFERENCES % journals,
        "creators": CREATORS % everything,
        "orcids": ORCIDS % everything,
        "namesakes": NAMESAKES % everything,
        "institutions": INSTITUTIONS,
    }
    for index, field in enumerate(fields):
        own = values(stream(venue) for venue in venues if venue.field == index)
        questions[f"author-institutions/{field.key}"] = AUTHOR_INSTITUTIONS % own
    return questions


def unanswered(folder: Path, fields: list[Field], venues: list[Venue]) -> list[str]:
    """The tables that are missing, or that were asked for other venues than those of today."""
    logged = logged_queries(folder)
    questions = venue_questions(venues) | shared_questions(fields, venues)
    return [name for name, query in questions.items() if not has_answer(folder, logged, name, query)]


def venues_without_papers(folder: Path, venues: list[Venue]) -> list[str]:
    return [venue.key for venue in venues if read_raw(folder / f"{stream_file(venue.key)}.csv.gz").is_empty()]


def add_arguments(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--date", default=date.today().isoformat(), help="folder under data/raw to fill or continue"
    )


def fetch(dblp: Dblp, fields: list[Field], venues: list[Venue]) -> None:
    for name, query in venue_questions(venues).items():
        dblp.save(name, query)
    # A wrong key would also change the questions below, and they would be asked twice.
    if empty := venues_without_papers(dblp.folder, venues):
        raise SystemExit(
            f"DBLP has no papers under {', '.join(empty)}. Correct the key in venues.toml and run this again."
            f' It is the part after "db/" in the address of the venue at DBLP, such as {DBLP}db/conf/acl/'
        )
    for name, query in shared_questions(fields, venues).items():
        dblp.save(name, query)

    pages = missing_pages(dblp.folder)
    stored = [int(path.name[:4]) for path in (dblp.folder / "pages").glob("*.csv.gz")]
    for number, start in enumerate(range(0, len(pages), PAGES_PER_BATCH), max(stored, default=-1) + 1):
        dblp.save_batch(f"pages/{number:04d}", PAGE_INSTITUTIONS, pages[start : start + PAGES_PER_BATCH])


def run(args: argparse.Namespace) -> None:
    fields, venues = load_venues()
    folder = RAW_DIR / args.date
    folder.mkdir(parents=True, exist_ok=True)
    dblp = Dblp(folder)
    print(f"{folder}: {len(unanswered(folder, fields, venues))} tables to ask, then the new ambiguous pages")
    try:
        fetch(dblp, fields, venues)
    except (RateLimited, httpx.TransportError, httpx.HTTPStatusError):
        raise SystemExit(
            f"DBLP refused or failed, see above. The answers so far are stored in {folder}. Wait an hour or "
            f"more, then go on with: uv run skymap fetch --date {args.date}"
        ) from None
    print(f"{folder}: complete, {dblp.requests} requests in this run")
