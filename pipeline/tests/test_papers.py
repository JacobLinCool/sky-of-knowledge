from datetime import date

import polars as pl
import pytest

from skymap.config import Venue
from skymap.dates import Event, from_days, read_event, title_years, to_days
from skymap.papers import (
    TYPES,
    BuildError,
    Calendar,
    Occasion,
    PagePart,
    VolumeNotes,
    check_editions,
    date_papers,
    find_short_reports,
    join_close_occasions,
    load_overrides,
    load_short_reports,
    merge_papers,
    number_papers,
    read_pages,
    title_type,
)

ACL = "Proceedings of the 62nd Annual Meeting of the ACL, ACL 2024, Bangkok, Thailand, August 11-16, 2024"
STREAMS = pl.DataFrame(schema={"paper": pl.String, "streams": pl.List(pl.String)})


@pytest.mark.parametrize(
    ("title", "year", "start", "end", "city"),
    [
        (ACL, 2024, "2024-08-11", "2024-08-16", "Bangkok, Thailand"),
        (
            "X 2007, June 28 - July 3, 2007, Prague, Czech Republic",
            2007,
            "2007-06-28",
            "2007-07-03",
            "Prague, Czech Republic",
        ),
        ("X 2013, 4-9 August 2013, Sofia, Bulgaria", 2013, "2013-08-04", "2013-08-09", "Sofia, Bulgaria"),
        (
            "Causality (NIPS 2008 Workshop), Whistler, Canada, December 12, 2008",
            2008,
            "2008-12-12",
            "2008-12-12",
            "Whistler, Canada",
        ),
        ("X 2023, July 31 - 4 August 2023, Pittsburgh, USA", 2023, "2023-07-31", "2023-08-04",
         "Pittsburgh, USA"),
        (
            "Proceedings of a Workshop Held at Hidden Valley, Pennsylvania, USA, June 24-27, 1990",
            1990,
            "1990-06-24",
            "1990-06-27",
            "Hidden Valley, Pennsylvania, USA",
        ),
        ("X 2006, University Park, PA, USA, June 26-28, 2006", 2006, "2006-06-26", "2006-06-28",
         "University Park, PA, USA"),
        ("X 2022, Virtual and Singapore, May 23-27, 2022", 2022, "2022-05-23", "2022-05-27", "Singapore"),
        ("X 2021, Virtual Event, USA, May 23-27, 2021", 2021, "2021-05-23", "2021-05-27", "Online"),
    ],
)  # fmt: skip
def test_days_and_city_come_from_the_title(title, year, start, end, city):
    event = read_event(title, year)
    assert (str(event.start), str(event.end), event.exact, event.city) == (start, end, True, city)


def test_a_wrong_year_in_the_title_does_not_move_the_event():
    event = read_event("Conference on Learning Theory, June 30 - July 3, 2023, Edmonton, Canada.", 2024)
    assert event.start == date(2024, 6, 30)


def test_a_title_without_days_takes_the_whole_year():
    event = read_event("Semantic Processing of Legal Texts", 2010)
    assert (event.start, event.end, event.exact) == (date(2010, 1, 1), date(2010, 12, 31), False)


def test_days_are_counted_from_1960():
    assert to_days(date(1960, 1, 1)) == 0
    assert to_days(date(1959, 12, 31)) == -1
    assert from_days(to_days(date(2024, 2, 29))) == date(2024, 2, 29)


def test_years_in_a_title():
    assert title_years("SLT 2022, Doha, Qatar, January 9-12, 2023") >= {2023}
    assert title_years("Semantic Processing of Legal Texts") == set()


@pytest.mark.parametrize(
    ("title", "kind"),
    [
        (ACL, "main"),
        ("Findings of the Association for Computational Linguistics: EMNLP 2023", "findings"),
        ("ACL 2024: Industry Track", "industry"),
        ("ACL 2024 - System Demonstrations", "demo"),
        ("BUCC@ACL/IJCNLP 2009, Singapore", "workshop"),
        ("Extended Abstracts of the 2021 CHI Conference", "companion"),
        ("ACL 2024: Student Research Workshop", "student"),
        ("EMNLP 2021: Tutorial Abstracts", "tutorial"),
    ],
)
def test_type_of_a_volume(title, kind):
    assert TYPES[title_type(title)] == kind


def test_a_workshop_series_is_a_main_venue():
    title = "IEEE Automatic Speech Recognition and Understanding Workshop, ASRU 2023"
    assert TYPES[title_type(title, workshop_is_main=True)] == "main"
    assert TYPES[title_type(title)] == "workshop"
    assert TYPES[title_type("8th ISCA Tutorial and Research Workshop on Speech Synthesis", True)] == "main"


def rows(*changes: dict) -> pl.DataFrame:
    base = {
        "paper": "conf/acl/A24", "title": "A", "event": 2024, "year": 2024, "volume": "conf/acl/2024-1",
        "journalVolume": None, "journalIssue": None, "ordinal": 1, "creator": "1/1", "orcid": None,
        "venue": 0,
    }  # fmt: skip
    schema = {name: pl.Int32 if name in ("event", "year", "ordinal", "venue") else pl.String for name in base}
    return pl.DataFrame([base | change for change in changes], schema=schema)


def test_a_paper_in_two_venues_is_one_paper():
    merged = merge_papers(rows({}, {"venue": 1}, {"ordinal": 2, "creator": "1/2"}))
    assert merged.height == 1
    assert merged["venues"].to_list() == [[0, 1]]


def test_papers_without_authors_are_dropped():
    assert merge_papers(rows({}, {"paper": "conf/acl/Front", "creator": None}))["paper"].to_list() == [
        "conf/acl/A24"
    ]


def test_a_missing_year_stops_the_build():
    with pytest.raises(BuildError, match="no year"):
        merge_papers(rows({"event": None}))
    with pytest.raises(BuildError, match="no year"):
        merge_papers(rows({"volume": None, "year": None}))


def test_two_versions_of_a_paper_stop_the_build():
    with pytest.raises(BuildError, match="different facts"):
        merge_papers(rows({}, {"title": "B"}))


def test_a_repeated_address_stops_the_build():
    papers = pl.DataFrame({"paper": ["a", "a"], "title": ["A", "A"], "edition": [0, 0], "type": [0, 0]})
    with pytest.raises(BuildError, match="twice"):
        number_papers(papers)


@pytest.fixture
def calendar(tmp_path):
    volumes = {
        "conf/acl/2024-1": ACL,
        "conf/acl/2024-2": ACL.replace("ACL 2024,", "ACL 2024 (Volume 2: Short Papers),"),
        "conf/acl/2024f": "Findings of the Association for Computational Linguistics, ACL 2024, Bangkok, "
        "Thailand and virtual meeting, August 11-16, 2024",
        "conf/acl/2023": "ACL 2023, Toronto, Canada, July 9-14, 2022",
    }
    pl.DataFrame(
        {"volume": ["https://dblp.org/rec/" + key for key in volumes], "title": list(volumes.values())}
    ).write_csv(tmp_path / "volumes.csv.gz", compression="gzip")
    pl.DataFrame({"stream": [], "volume": [], "title": [], "year": []}, schema=dict.fromkeys(
        ["stream", "volume", "title", "year"], pl.String)).write_csv(
        tmp_path / "journal-conferences.csv.gz", compression="gzip")  # fmt: skip
    return Calendar(tmp_path, [Venue("conf/acl", "ACL", 0)])


def test_volumes_of_one_event_share_an_edition(calendar):
    papers = merge_papers(
        rows({}, {"paper": "p2", "volume": "conf/acl/2024-2"}, {"paper": "p3", "volume": "conf/acl/2024f"})
    )
    dated, editions = date_papers(papers, calendar, STREAMS)
    assert editions["name"].to_list() == ["ACL 2024", "ACL 2024 Findings"]
    assert editions["city"].to_list() == ["Bangkok, Thailand", "Bangkok, Thailand"]
    assert dict(dated.select("paper", "edition").rows()) == {"conf/acl/A24": 0, "p2": 0, "p3": 1}


def test_a_year_that_disagrees_with_the_title_is_noted(calendar):
    date_papers(merge_papers(rows({"volume": "conf/acl/2023", "event": 2023})), calendar, STREAMS)
    assert [note["volume"] for note in calendar.notes.mismatches] == ["conf/acl/2023"]


def test_the_settings_of_a_volume_replace_its_name_venues_and_city(calendar):
    calendar.overrides.volumes["conf/acl/2024f"] = {
        "name": "HLT 2024",
        "venues": ["conf/acl"],
        "city": "Oslo",
    }
    papers = merge_papers(rows({}, {"paper": "p3", "volume": "conf/acl/2024f"}))
    _, editions = date_papers(papers, calendar, STREAMS)
    found = {row["name"]: row for row in editions.rows(named=True)}
    assert found["HLT 2024"]["city"] == "Oslo"
    assert found["ACL 2024"]["city"] == "Bangkok, Thailand"


def test_one_spelling_per_city(calendar):
    calendar.overrides.city_names["Bangkok, Thailand"] = "Bangkok"
    _, editions = date_papers(merge_papers(rows({})), calendar, STREAMS)
    assert editions["city"].to_list() == ["Bangkok"]


@pytest.mark.parametrize(
    ("text", "first", "count"),
    [
        ("441-444", 441, 4),
        ("7", 7, 1),
        ("47:1-47:15", 47, 15),
        ("e12-e13", 12, 2),
        ("100-", 100, None),
        ("i-xii", None, None),
        (None, None, None),
    ],
)
def test_page_numbers(text, first, count):
    assert read_pages(text) == (first, count)


def test_the_part_of_a_volume_with_short_reports():
    after = PagePart(first=300)
    assert after.holds(300, 8) and not after.holds(299, 1)
    short = PagePart(first=100, last=200, most_pages=2)
    assert short.holds(150, 2)
    assert not short.holds(150, 3) and not short.holds(150, None) and not short.holds(201, 2)
    assert after.holds(None, None), "the heading of a session"


def short_reports(calendar, parts: dict, pages: dict) -> pl.DataFrame:
    papers = merge_papers(rows(*({"paper": paper} for paper in pages)))
    table = pl.DataFrame({"paper": list(pages), "pages": list(pages.values())})
    return find_short_reports(papers, table, parts, calendar)


def test_short_reports_become_companion_papers(calendar):
    pages = {"conf/acl/A": "1-10", "conf/acl/B": "301-302"}
    papers = short_reports(calendar, {"conf/acl/2024-1": [PagePart(first=300)]}, pages)
    dated, editions = date_papers(papers, calendar, STREAMS)
    assert editions.select("name", "type").rows() == [
        ("ACL 2024", 0),
        ("ACL 2024 Companion", TYPES.index("companion")),
    ]
    assert dict(dated.select("paper", "edition").rows()) == {"conf/acl/A": 0, "conf/acl/B": 1}
    assert [note["short"] for note in calendar.notes.short_reports] == [1]


def test_a_volume_without_a_setting_keeps_its_short_papers_and_is_noted(calendar):
    pages = {f"conf/acl/P{number}": "1-2" for number in range(10)}
    assert not short_reports(calendar, {}, pages)["short"].any()
    assert [note["short"] for note in calendar.notes.many_short] == [10]


def test_a_setting_for_a_volume_that_is_not_there_stops_the_build(calendar):
    with pytest.raises(BuildError, match="without papers"):
        short_reports(calendar, {"conf/acl/1999": [PagePart(300)]}, {"conf/acl/A": "1-2"})


def side_volume(first: int, last: int, kind: str = "workshop") -> Occasion:
    event = Event(date(2024, 8, first), date(2024, 8, last), True)
    return Occasion("ACL 2024 Workshops", (0,), TYPES.index(kind), event)


def test_side_volumes_before_and_after_a_conference_share_their_days():
    near = [side_volume(10, 10), side_volume(15, 16)]
    join_close_occasions(near)
    assert {(o.event.start.day, o.event.end.day) for o in near} == {(10, 16)}
    far = [side_volume(1, 2), side_volume(20, 21)]
    join_close_occasions(far)
    assert [(o.event.start.day, o.event.end.day) for o in far] == [(1, 2), (20, 21)]


def test_editions_that_do_not_fit_the_main_conference_are_noted():
    main = ("ACL 2024", "Rome", 0, 100, 104)
    editions = [
        main,
        ("ACL 2024 Findings", "Rome", 1, 109, 113),
        ("ACL 2024 Demos", "Oslo", 3, 100, 104),
        ("ACL 2024 Industry", "Rome", 2, 103, 103),
        ("ACL 2030 Companion", "Rome", 5, 2000, 2001),
        ("ACL 2025", "Rome", 0, 400, 400),
        ("ACL 2025", "Rome", 0, 500, 504),
    ]
    table = pl.DataFrame(
        [(number, *row, ["conf/acl"], True) for number, row in enumerate(editions)],
        schema=["edition", "name", "city", "type", "start", "end", "venues", "dated"],
        orient="row",
    )
    notes = VolumeNotes()
    check_editions(table, notes)
    assert [(note["name"], note["why"], note["gap"]) for note in notes.apart] == [
        ("ACL 2024 Findings", "days", 5),
        ("ACL 2024 Demos", "city", 0),
        ("ACL 2030 Companion", "no main conference", None),
    ]
    assert [note["name"] for note in notes.odd_length] == ["ACL 2025"]
    assert [note["name"] for note in notes.same_name] == ["ACL 2025", "ACL 2025"]


def test_the_settings_can_be_read():
    overrides = load_overrides()
    assert overrides.issues[("journals/pacmhci", "1", "CSCW")] == ("conf/cscw", 2018)
    assert overrides.city_names["Hong Kong, China"] == "Hong Kong"
    parts = load_short_reports()
    assert parts and all(part.first <= part.last for entry in parts.values() for part in entry)


def test_a_volume_has_one_entry_for_its_dates(tmp_path):
    path = tmp_path / "date_overrides.toml"
    path.write_text(
        '[[volume]]\nkeys = ["conf/a/1"]\ncity = "A"\n[[volume]]\nkeys = ["conf/a/1", "conf/a/2"]\n'
    )
    with pytest.raises(SystemExit, match="more than one entry for conf/a/1. "):
        load_overrides(path)
