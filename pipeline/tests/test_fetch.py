import gzip
import json

import pytest

from skymap import fetch
from skymap.config import DBLP, Field, Venue, read_raw
from skymap.fetch import PAGE_INSTITUTIONS, Dblp, RateLimited, missing_pages, unanswered, values

FIELDS = [Field("a", "A"), Field("b", "B")]
VENUES = [Venue("conf/one", "One", 0), Venue("conf/two", "Two", 1), Venue("journals/three", "Three", 1)]
FOUR = Venue("conf/four", "Four", 0)


class MadeUpServer(Dblp):
    """Answers without a network. Each venue has one ambiguous page, except conf/nothing, which has none."""

    def __init__(self, folder):
        super().__init__(folder)
        self.asked = []

    def save(self, name, query, attempts=1):
        self.name = name
        super().save(name, query, attempts)

    def _ask(self, query):
        self.asked.append(self.name)
        venues = [key for key in ("one", "two", "three", "four") if f"/{key}>" in query]
        rows = [f"{DBLP}pid/{key}/1,Ada Example,{DBLP}rdf/schema#AmbiguousCreator" for key in venues]
        return "\n".join(["creator,name,type", *rows]) + "\n"


def questions_of(folder, venues) -> list[str]:
    server = MadeUpServer(folder)
    fetch.fetch(server, FIELDS, venues)
    return server.asked


def test_asks_only_for_pages_that_no_answer_covers(tmp_path):
    pages = [f"{DBLP}pid/{number}" for number in ("a/1", "a/2", "b/3")]
    rows = [f"{page},Ada Example,{DBLP}rdf/schema#AmbiguousCreator" for page in pages]
    rows.append(f"{DBLP}pid/c/4,Bo Example,{DBLP}rdf/schema#Person")
    (tmp_path / "creators.csv.gz").write_bytes(
        gzip.compress("\n".join(["creator,name,type", *rows]).encode())
    )
    assert missing_pages(tmp_path) == pages

    stored = [("pages/0000a", PAGE_INSTITUTIONS % values(pages[:2])), ("orcids", values(pages[2:]))]
    lines = [json.dumps({"name": name, "rows": 0, "query": query}) for name, query in stored]
    (tmp_path / "requests.jsonl").write_text("\n".join(lines) + "\n")
    assert missing_pages(tmp_path) == pages[2:]


def test_a_question_with_an_answer_is_not_asked_again(tmp_path):
    assert len(questions_of(tmp_path, VENUES)) == 3 + 7 + 2 + 1, "venues, shared tables, fields and pages"
    assert questions_of(tmp_path, VENUES) == []
    assert questions_of(tmp_path, VENUES[::-1]) == [], "the order does not matter"
    (tmp_path / "requests.jsonl").write_text("")
    assert unanswered(tmp_path, FIELDS, VENUES) == [], "a table without a query counts as unchanged"


def test_one_more_venue_asks_only_for_what_it_changes(tmp_path):
    questions_of(tmp_path, VENUES)
    assert questions_of(tmp_path, [*VENUES, FOUR]) == [
        "streams/conf-four",
        "volumes",
        "creators",
        "orcids",
        "namesakes",
        "author-institutions/a",
        "pages/0001",
    ]
    assert read_raw(tmp_path / "volumes.csv.gz").height == 4
    assert questions_of(tmp_path, [*VENUES, FOUR]) == []


def test_a_refusal_keeps_the_old_answer_and_the_next_run_goes_on(tmp_path, monkeypatch):
    questions_of(tmp_path, VENUES)
    monkeypatch.setattr(fetch, "SECONDS_AFTER_REFUSAL", 0)

    class Refuses(MadeUpServer):
        def _ask(self, query):
            if self.name == "creators":
                raise RateLimited
            return super()._ask(query)

    with pytest.raises(RateLimited):
        fetch.fetch(Refuses(tmp_path), FIELDS, [*VENUES, FOUR])
    assert read_raw(tmp_path / "volumes.csv.gz").height == 4
    assert read_raw(tmp_path / "creators.csv.gz").height == 3
    assert questions_of(tmp_path, [*VENUES, FOUR])[0] == "creators"


def test_a_venue_that_dblp_does_not_know_stops_before_the_shared_tables(tmp_path):
    questions_of(tmp_path, VENUES)
    wrong = [*VENUES, Venue("conf/nothing", "Nothing", 0)]
    for asked in (["streams/conf-nothing"], []):
        server = MadeUpServer(tmp_path)
        with pytest.raises(SystemExit, match="no papers under conf/nothing"):
            fetch.fetch(server, FIELDS, wrong)
        assert server.asked == asked
