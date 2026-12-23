import json

import polars as pl
import pytest

from skymap.build import check_left_out, main_fields
from skymap.config import BUILD_DIR, Venue
from skymap.people import (
    MOST_AUTHORS,
    Group,
    People,
    assign_stars,
    join_groups,
    join_ids,
    load_left_out,
    load_same_people,
    name_page,
    read_pages,
    score_hidden_orcids,
)
from skymap.report import NAMED_CASES


def entry(paper: int, others: str = "", orcid: str = "") -> Group:
    return Group(None, {paper}, set(others.split()), {orcid} if orcid else set(), [paper])


def papers_of(groups: list[Group]) -> set[frozenset[int]]:
    return {frozenset(group.papers) for group in groups}


def test_the_page_of_a_numbered_person():
    assert name_page("60/826-1") == "60/826"
    assert name_page("142/5030") == "142/5030"
    assert name_page("m/A-B") == "m/A-B"


def test_a_shared_co_author_joins_and_its_absence_does_not():
    assert papers_of(join_groups([entry(1, "a"), entry(2, "a b"), entry(3, "c")])) == {
        frozenset({1, 2}),
        frozenset({3}),
    }


def test_joining_goes_on_through_co_authors_found_later():
    assert len(join_groups([entry(1, "a"), entry(2, "a b"), entry(3, "b c"), entry(4, "c")])) == 1


def test_the_same_orcid_joins_without_co_authors():
    assert len(join_groups([entry(1, "a", "X"), entry(2, "b", "X")])) == 1


def test_different_orcids_never_join():
    assert len(join_groups([entry(1, "a b c", "X"), entry(2, "a b c", "Y")])) == 2


def test_a_paper_with_a_crowd_of_authors_does_not_link_other_papers():
    crowd = [f"9/{number}" for number in range(MOST_AUTHORS)]
    rows = [(1, "1/1", crowd), (2, "1/1", [crowd[0]]), (3, "1/1", [crowd[1]])]
    entries = pl.DataFrame(
        [(paper, creator, None) for paper, own, others in rows for creator in [own, *others]],
        schema={"paper": pl.Int64, "creator": pl.String, "orcid": pl.String},
        orient="row",
    )
    groups = join_groups(read_pages(entries, {"1/1"}, {})["1/1"])
    # The large paper finds one of the two, but does not tie them together.
    assert sorted(len(group.papers) for group in groups) == [1, 2]


def test_two_authors_of_one_paper_never_join():
    assert len(join_groups([entry(1, "a"), entry(1, "a")])) == 2


def test_numbered_people_take_entries_but_never_join_each_other():
    first = Group("1/1-1", {10}, {"a", "b"})
    second = Group("1/1-2", {11}, {"a", "c"})
    groups = join_groups([first, second, entry(1, "a b"), entry(2, "c")])
    assert {group.person: group.entries for group in groups} == {"1/1-1": [1], "1/1-2": [2]}


def test_a_numbered_person_does_not_take_more_papers_than_they_had():
    person = Group("1/1-1", {10, 11}, {"a"})
    groups = join_groups([person, entry(1, "a b"), entry(2, "a b"), entry(3, "a b")])
    assert papers_of(groups) == {frozenset({10, 11}), frozenset({1, 2, 3})}, "one larger group"
    groups = join_groups([person, entry(1, "a b"), entry(2, "a c"), entry(3, "a d")])
    assert papers_of(groups) == {frozenset({10, 11}), frozenset({1, 2, 3})}, "one paper at a time"
    groups = join_groups([person, entry(1, "a b"), entry(2, "a b")])
    assert papers_of(groups) == {frozenset({1, 2, 10, 11})}, "as many as they had"


def test_strong_evidence_gives_a_numbered_person_more_papers_than_they_had():
    person = Group("1/1-1", {10}, {"a", "b", "c"}, {"orcid"})
    weak = [entry(1, "a x"), entry(2, "a x")]
    sure = [entry(3, "y", "orcid"), entry(4, "y", "orcid")]
    assert papers_of(join_groups([person, *weak, *sure])) == {frozenset({10, 3, 4}), frozenset({1, 2})}
    several = [entry(5, "a b z"), entry(6, "c z")]
    groups = join_groups([Group("1/1-1", {10}, {"a", "b", "c"}), *several])
    assert papers_of(groups) == {frozenset({10, 5, 6})}
    assert not groups[0].confirmed()


def test_each_paper_is_judged_by_itself_if_a_numbered_person_would_get_too_many():
    person = Group("1/1-1", {10}, {"a", "b"})
    groups = join_groups([person, entry(1, "a b x"), entry(2, "a y"), entry(3, "y z"), entry(4, "y z")])
    assert papers_of(groups) == {frozenset({10, 1}), frozenset({2, 3, 4})}


def test_a_numbered_person_is_confirmed_if_few_papers_were_added():
    assert Group("1/1-1", {1, 2, 3, 4}, entries=[0]).confirmed()
    assert not Group("1/1-1", {1, 2, 3}, entries=[0]).confirmed()
    assert Group("1/1-1", {1}).confirmed()
    assert not Group(None, {1}, entries=[0]).confirmed()


def test_the_strongest_evidence_goes_first():
    groups = join_groups([entry(1, "a b c"), entry(2, "a b c", "X"), entry(3, "a", "Y")])
    assert frozenset({1, 2}) in papers_of(groups)


ENTRIES = pl.DataFrame(
    [
        (0, "1/1", None), (0, "2/2", None),
        (1, "1/1", None), (1, "2/2", None),
        (2, "1/1", None), (2, "3/3", None),
        (3, "1/1-1", None), (3, "3/3", None),
        (4, "9/9", None),
    ],
    schema={"paper": pl.UInt32, "creator": pl.String, "orcid": pl.String},
    orient="row",
)  # fmt: skip
NAMES = {"1/1": "A B", "1/1-1": "A B", "2/2": "C", "3/3": "D"}


def test_stars_of_a_mixed_page():
    pages = {page: join_groups(groups) for page, groups in read_pages(ENTRIES, {"1/1"}, {}).items()}
    people = assign_stars(ENTRIES, pages, NAMES)
    star = people.star_of_entry
    assert star[0] == star[2], "two papers with the same co-author"
    assert star[4] == star[6], "the numbered person shares a co-author"
    assert star[0] != star[4]
    assert star[8] is None, "a team is not a star"
    by_star = {row["star"]: row for row in people.stars.rows(named=True)}
    assert (by_star[star[0]]["pid"], by_star[star[0]]["confirmed"]) == ("1/1", False)
    assert (by_star[star[4]]["pid"], by_star[star[4]]["confirmed"]) == ("1/1-1", False), "one paper of two"
    assert by_star[star[1]]["confirmed"], "a person with a page of their own"


KNOWN = {"1/1-1", "2/2", "3/3", "9/9"}


def test_the_ids_of_one_person_are_joined():
    orcids = {"2/2": {"X"}, "9/9": {"Y"}}
    entries, found = join_ids(ENTRIES, orcids, {"9/9": "2/2"}, KNOWN)
    assert entries["creator"].to_list() == [
        "1/1", "2/2", "1/1", "2/2", "1/1", "3/3", "1/1-1", "3/3", "2/2",
    ]  # fmt: skip
    assert found == {"2/2": {"X", "Y"}}


def test_a_list_of_ids_that_cannot_be_right_stops_the_build():
    with pytest.raises(ValueError, match="same paper"):
        join_ids(ENTRIES, {}, {"3/3": "1/1-1"}, KNOWN)
    with pytest.raises(ValueError, match="not the id of one person"):
        join_ids(ENTRIES, {}, {"1/1": "2/2"}, KNOWN)


def test_no_id_is_listed_twice(tmp_path):
    same = load_same_people()
    assert not same.keys() & set(same.values())
    path = tmp_path / "same_people.toml"
    path.write_text('same = [["1/1", "2/2"], ["2/2", "3/3"]]')
    with pytest.raises(ValueError, match="twice"):
        load_same_people(path)


def test_the_list_of_people_to_leave_out(tmp_path):
    path = tmp_path / "left_out.txt"
    assert load_left_out(path) == []
    path.write_text(
        "# asked by e-mail\n\n12/3456-7\n  12/3457   # a comment\nhttps://dblp.org/pid/12/3458-1.html\n"
        "http://dblp.org/pid/12/3459\nhttps://dblp.org/pid/x/Example.html?view=by-type#top\n12/3457\n"
    )
    assert load_left_out(path) == ["12/3456-7", "12/3457", "12/3458-1", "12/3459", "x/Example"]
    for line in ("https://dblp.org/pid/1/1.html https://dblp.org/pid/2/2.html", "1/1, 2/2", "1/1 by e-mail"):
        path.write_text(line)
        with pytest.raises(ValueError, match="one id on each line"):
            load_left_out(path)


def leave_out(*listed: str, same: dict[str, str] | None = None) -> tuple[People, list[str]]:
    same = same or {}
    entries, _ = join_ids(ENTRIES, {}, same, KNOWN)
    pages = {page: join_groups(groups) for page, groups in read_pages(entries, {"1/1"}, {}).items()}
    people = assign_stars(entries, pages, NAMES, {same.get(pid, pid) for pid in listed})
    assert people.stars["star"].to_list() == list(range(people.stars.height)), "numbers without gaps"
    return people, check_left_out(sorted(listed), same, {"1/1"}, people)


def test_a_person_who_asked_gets_no_star():
    everyone, lines = leave_out()
    assert everyone.stars["pid"].to_list() == ["2/2", "3/3", "1/1-1", "1/1"] and not lines
    people, lines = leave_out("2/2")
    assert people.stars["pid"].to_list() == ["3/3", "1/1-1", "1/1"] and not lines
    assert people.star_of_entry[1] is None and people.star_of_entry[0] is not None, "co-authors stay"


def test_every_id_of_a_joined_person_counts():
    for listed in ("2/2", "9/9"):
        people, lines = leave_out(listed, same={"9/9": "2/2"})
        assert people.stars["pid"].to_list() == ["3/3", "1/1-1", "1/1"] and not lines


def test_leaving_out_a_page_of_several_people():
    people, lines = leave_out("1/1")
    assert people.stars["pid"].to_list() == ["2/2", "3/3", "1/1-1"]
    assert lines == [
        "left_out.txt: DBLP marks 1/1 as shared by several people. All its stars are left out (1)."
    ]


def test_leaving_out_a_numbered_person_tells_of_the_stars_with_the_same_name():
    people, lines = leave_out("1/1-1")
    assert people.stars["pid"].to_list() == ["2/2", "3/3", "1/1"]
    assert len(lines) == 1 and "other stars with this name stay (1)" in lines[0]
    assert not any(("1/1", 0) == key for key in people.star_of_group), "nor the papers added to that person"


def test_the_stars_with_the_same_name_are_told_for_every_id_of_a_person():
    for listed in ("2/2", "1/1-1"):
        people, lines = leave_out(listed, same={"1/1-1": "2/2"})
        assert people.stars["pid"].to_list() == ["3/3", "1/1", "1/1"]
        assert len(lines) == 1 and "other stars with this name stay (2). They come from 1/1," in lines[0]


def test_an_id_that_nobody_has_is_reported():
    people, lines = leave_out("7/7")
    assert people.stars.height == 4
    assert lines == ["left_out.txt: no star has the id 7/7. Look it up: https://dblp.org/pid/7/7.html"]


def test_scores_count_pairs():
    entries = pl.DataFrame(
        [(0, "1/1", "X"), (0, "a", None), (1, "1/1", "X"), (1, "a", None), (2, "1/1", "X"), (2, "b", None),
         (3, "1/1", "Y"), (3, "b", None)],
        schema=ENTRIES.schema, orient="row",
    )  # fmt: skip
    score = score_hidden_orcids(read_pages(entries, {"1/1"}, {}))
    assert (score["same_pairs"], score["grouped_pairs"]) == (3, 2)
    assert score["precision"] == pytest.approx(1 / 2)
    assert score["recall"] == pytest.approx(1 / 3)


def test_main_field():
    venues = [Venue("v0", "V0", 0), Venue("v1", "V1", 1)]
    editions = pl.DataFrame(
        {"edition": [0, 1, 2], "venues": [["v0"], ["v1"], ["v1"]], "start": [100, 50, 60]},
        schema_overrides={"edition": pl.UInt32},
    )
    papers = pl.DataFrame(
        {"paper": [0, 1, 2, 3], "edition": [0, 1, 2, 2], "default": [True, True, False, False]},
        schema_overrides={"paper": pl.UInt32, "edition": pl.UInt32},
    )
    authorships = pl.DataFrame(
        # Star 0 ties on default papers, and the first field is more recent. Star 1 has no default papers.
        {"paper": [0, 1, 2, 3, 2], "star": [0, 0, 0, 0, 1]},
        schema_overrides={"paper": pl.UInt32, "star": pl.UInt32},
    )
    found = dict(main_fields(authorships, papers, editions, venues).rows())
    assert found == {0: 0, 1: 1}


built = pytest.mark.skipif(not (BUILD_DIR / "notes.json").exists(), reason="no built tables")


@built
def test_the_rule_on_real_data():
    score = json.loads((BUILD_DIR / "notes.json").read_text())["checks"]["hidden_orcids"]
    assert score["precision"] >= 0.97
    assert score["recall"] >= 0.75


@built
@pytest.mark.parametrize("person", NAMED_CASES)
def test_a_well_known_person_is_one_star(person):
    stars = pl.read_parquet(BUILD_DIR / "stars.parquet")
    names = stars.filter(pl.col("pid") == person)["name"]
    if names.is_empty():
        pytest.skip("has no star, perhaps because of left_out.txt")
    same = stars.filter((pl.col("name") == names[0]) & (pl.col("papers") >= 5))
    assert same["pid"].to_list() == [person]
