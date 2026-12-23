import polars as pl
import pytest

from skymap.people import Group
from skymap.places import (
    EVIDENCE,
    CountryRules,
    choose_places,
    country_sources,
    drop_wrong_links,
    foreign_co_authors,
    institution_table,
    load_country_rules,
    owner_of,
    page_evidence,
    read_links,
)

RULES = CountryRules(
    companies={"company": "company", "company-us": "company"},
    names={"company": "Firm"},
    branches={"company-de": "company"},
    home={"kent": "United Kingdom"},
    read_as={"wrong": "a", "nowhere": ""},
    doubtful=frozenset({"doubtful"}),
    country_names={"People's Republic of China": "China"},
)


def evidence(*rows: tuple) -> pl.DataFrame:
    return pl.DataFrame(rows, schema=EVIDENCE, orient="row")


@pytest.fixture
def institutions() -> pl.DataFrame:
    raw = pl.DataFrame(
        [
            ("a", "A", "Taiwan"),
            ("b", "B", "People's Republic of China"),
            ("b2", "B2", "People's Republic of China"),
            ("company", "Company", "United States of America"),
            ("company-us", "Company (US)", "United States of America"),
            ("company-de", "Company (Germany)", "Germany"),
            ("doubtful", "Doubtful", "Taiwan"),
            ("kent", "Kent", "France"),
            ("kent", "Kent", "United Kingdom"),
            ("two", "Two", "France"),
            ("two", "Two", "Spain"),
            ("none", "None", None),
        ],
        schema=["institution", "name", "country"],
        orient="row",
    )
    return institution_table(raw, RULES)


def test_country_of_an_institution(institutions):
    countries = dict(institutions.select("institution", "country").rows())
    assert countries == {
        "a": "Taiwan", "b": "China", "b2": "China", "company": "", "company-us": "", "company-de": "Germany",
        "doubtful": "Taiwan", "kent": "United Kingdom", "two": "", "none": "",
    }  # fmt: skip


def test_the_shown_name_comes_from_the_settings(institutions):
    names = dict(institutions.select("institution", "name").rows())
    assert (names["company"], names["a"]) == ("Firm", "A")


def chosen(institutions, *rows: tuple) -> dict:
    return choose_places(evidence(*rows), institutions).row(0, named=True)


def test_most_papers_wins(institutions):
    place = chosen(institutions, (0, "a", 2, 2024), (0, "b", 5, 2001))
    assert (place["institution"], place["country"], place["institution_support"]) == ("b", "China", 5)


def test_a_tie_goes_to_the_most_recent_and_then_to_the_first_id(institutions):
    assert chosen(institutions, (0, "a", 2, 2001), (0, "b", 2, 2002))["institution"] == "b"
    assert chosen(institutions, (0, "b", 2, 2002), (0, "a", 2, 2002))["institution"] == "a"


def test_a_company_does_not_decide_the_country(institutions):
    place = chosen(institutions, (0, "company", 9, 2024), (0, "a", 3, 2020))
    assert (place["institution"], place["country"]) == ("company", "Taiwan")
    assert chosen(institutions, (0, "company", 9, 2024))["country"] == ""


def test_a_company_and_its_branch_are_shown_as_one(institutions):
    place = chosen(institutions, (0, "company", 3, 2024), (0, "company-de", 3, 2024), (0, "a", 4, 2024))
    assert (place["institution"], place["institution_support"]) == ("a", 4)
    place = chosen(institutions, (0, "company-de", 5, 2024), (0, "company", 2, 2024), (0, "a", 4, 2024))
    assert (place["institution"], place["country"], place["institution_support"]) == ("company", "Germany", 5)


@pytest.mark.parametrize(
    ("company", "home", "country"),
    [
        (0, 1, "Taiwan"),
        (1, 1, "Taiwan"),  # 1 of 2
        (2, 1, ""),  # 1 of 3
        (10, 2, ""),
        (10, 3, "Taiwan"),
        (27, 3, "Taiwan"),  # just a tenth
        (28, 3, ""),
    ],
)
def test_a_country_needs_enough_papers(institutions, company, home, country):
    rows = [(0, "company", company, 2024)] * (company > 0) + [(0, "a", home, 2020)]
    assert chosen(institutions, *rows)["country"] == country


@pytest.mark.parametrize(("latest", "country"), [(2019, "Taiwan"), (2018, "")])
def test_an_early_job_does_not_decide_the_country_of_company_people(institutions, latest, country):
    assert chosen(institutions, (0, "company", 9, 2024), (0, "a", 8, latest))["country"] == country


def test_the_country_never_contradicts_the_institution(institutions):
    # One paper named two institutions in China. They are not two papers from China.
    place = chosen(institutions, (0, "a", 1, 2024), (0, "b", 1, 2020), (0, "b2", 1, 2020))
    assert (place["institution"], place["country"]) == ("a", "Taiwan")
    # The main institution decides even if only few of many papers name it.
    others = [(0, name, 1, 2024) for name in ("b", "b2", "kent", "none")]
    assert chosen(institutions, (0, "a", 2, 2001), *others)["country"] == "Taiwan"


def test_the_ids_of_a_company_are_counted_once(institutions):
    links = read_links(evidence((0, "company", 5, 2020), (0, "company-us", 4, 2024)), RULES, institutions)
    assert links.rows() == [(0, "company", 5, 2024)]


def test_a_link_can_mean_another_institution_or_none(institutions):
    links = read_links(evidence((0, "wrong", 5, 2020), (0, "nowhere", 9, 2024)), RULES, institutions)
    assert links.rows() == [(0, "a", 5, 2020)]


@pytest.mark.parametrize(
    ("others", "stays"),
    [
        ([], False),
        ([("b", 9)], False),  # another country
        ([("a", 2)], False),
        ([("a", 3)], True),
    ],
)
def test_a_doubtful_institution_needs_another_one_in_its_country(institutions, others, stays):
    rows = [(0, "doubtful", 5, 2020), *((0, place, papers, 2020) for place, papers in others)]
    links = read_links(evidence(*rows), RULES, institutions)
    assert ("doubtful" in links["institution"].to_list()) == stays


def test_institutions_with_foreign_co_authors_are_found(institutions):
    # Stars 0 to 5 are linked to "a" and write with 10 to 15, who are in China. Star 6 has no co-author.
    links = evidence(
        *((star, "a", 1, 2024) for star in range(7)), *((star, "b", 1, 2024) for star in range(10, 16))
    )
    sources = country_sources(links, choose_places(links, institutions), institutions)
    pairs = [(star, star) for star in range(6)] + [(star, star + 10) for star in range(6)] + [(99, 6)]
    authorships = pl.DataFrame(pairs, schema=["paper", "star"], orient="row").cast(pl.UInt32)
    found = {row["source"]: row for row in foreign_co_authors(sources, authorships).rows(named=True)}
    assert tuple(found["a"].values()) == ("a", "Taiwan", 7, 6, 0, "China", 6)


def test_a_wrong_link_is_dropped_only_without_papers_of_its_own():
    links = {"illinois": ["bombay", "madras"]}
    kept = drop_wrong_links(
        evidence(
            (0, "illinois", 3, 2024), (0, "bombay", 3, 2024), (1, "illinois", 9, 2024), (1, "madras", 2, 2024)
        ),
        links,
    )
    assert set(kept.select("star", "institution").rows()) == {(0, "bombay"), (1, "illinois"), (1, "madras")}


GROUPS = [
    Group("1/1-1", {10, 11}, {"a", "b"}, {"X"}),
    Group(None, {12}, {"b", "c", "d"}),
    Group(None, {13}, {"e"}),
]


@pytest.mark.parametrize(
    ("paper", "orcid", "others", "owner"),
    [
        (12, None, {"a", "b"}, 1),  # a paper of our own has its group already
        (None, "X", {"c", "d"}, 0),  # an ORCID counts more than co-authors
        (None, None, {"c", "d"}, 1),
        (None, None, {"b"}, None),  # two groups fit equally well
        (None, None, {"z"}, None),
        (None, "Y", {"a", "b"}, 1),  # another ORCID rules out the first group
    ],
)
def test_owner_of_a_paper(paper, orcid, others, owner):
    assert owner_of(paper, orcid, others, GROUPS) == owner


def test_evidence_from_a_mixed_page():
    raw = pl.DataFrame(
        [
            ("1/1", "conf/x/1", "2020", None, "a", "1/1 b c d"),
            ("1/1", "conf/x/2", "2022", None, "a", "1/1 e"),
            ("1/1", "conf/x/3", "2023", None, "b", "1/1 z"),
            ("7/7", "conf/x/4", "2023", None, "b", "1/1 z"),
        ],
        schema=["page", "paper", "year", "orcid", "institution", "others"],
        orient="row",
    )
    found = page_evidence(raw, {"1/1": GROUPS}, {("1/1", 1): 5, ("1/1", 2): 6}, {"conf/x/1": 12})
    assert set(found.rows()) == {(5, "a", 1, 2020), (6, "a", 1, 2022)}


def test_the_country_list_is_usable():
    rules = load_country_rules()
    assert len(rules.companies) > 20
    assert not rules.companies.keys() & rules.home.keys()
    assert not rules.companies.keys() & rules.branches.keys()
    assert not rules.read_as.keys() & set(rules.read_as.values()), "a link is replaced only once"
    assert not rules.read_as.keys() & (rules.companies.keys() | rules.doubtful)
    assert rules.country_names["People's Republic of China"] == "China"
