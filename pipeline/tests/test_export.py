import json

import numpy as np
import polars as pl
import pytest
from synthetic import synthetic_tables

from skymap.config import Field, Venue
from skymap.decode import paper_moments, read_sky, scramble
from skymap.export import export
from skymap.graph import graph_of
from skymap.labels import Region, find_regions, name_regions, place_regions, title_phrases
from skymap.layout import make_layout
from skymap.quality import smallest_spacing

STARS = 5000
FIELDS = [Field("nlp", "NLP"), Field("ml", "Machine Learning")]
VENUES = [Venue("conf/acl", "ACL", 0), Venue("conf/icml", "ICML", 1)]
REGIONS = [{"name": "Speech · Taiwan", "x": 0.0, "y": 0.6, "z": 0.8, "stars": 12}]


@pytest.fixture(scope="module")
def tables():
    return synthetic_tables(STARS, seed=1)


@pytest.fixture(scope="module")
def layout(tables):
    return make_layout(
        graph_of(tables), tables.stars["default_papers"].to_numpy(), push=0.3, rounds=1000, seed=1
    )


@pytest.fixture(scope="module")
def folder(tables, layout, tmp_path_factory):
    out = tmp_path_factory.mktemp("data")
    export(tables, layout, REGIONS, FIELDS, VENUES, out)
    return out


@pytest.fixture(scope="module")
def sky(folder):
    return read_sky(folder)


@pytest.fixture(scope="module")
def original(tables, sky):
    """Row of `tables.stars` behind each exported star. The made-up ids are unique."""
    row = {pid: i for i, pid in enumerate(tables.stars["pid"])}
    return np.array([row[pid] for pid in sky.pids])


def test_every_star_comes_back(tables, layout, sky, original):
    assert np.array_equal(np.sort(original), np.arange(STARS))
    stars = tables.stars[original]
    assert np.array_equal(sky.u, layout.u[original]) and np.array_equal(sky.v, layout.v[original])
    assert np.array_equal(sky.bright, stars["default_papers"].to_numpy() >= 5)
    assert np.array_equal((sky.flags & 2) > 0, ~stars["confirmed"].to_numpy())
    assert np.array_equal((sky.flags & 4) > 0, stars["fragment"].to_numpy())
    assert np.array_equal(sky.field, stars["field"])
    assert np.array_equal(sky.institution, stars["institution"])
    assert np.array_equal(sky.default_papers, stars["default_papers"])
    assert np.array_equal(sky.institution_support, np.minimum(stars["institution_support"], 255))
    assert sky.names == stars["name"].to_list()
    countries = sky.manifest["countries"]
    assert countries[0] == "Unknown"
    assert [countries[c] if c else "" for c in sky.country] == stars["country"].to_list()


def test_every_paper_keeps_its_authors_and_edition(tables, sky, original):
    editions = sky.editions
    assert sum(editions["papers"]) == sky.manifest["counts"]["papers"] == len(sky.author_start) - 1
    assert list(zip(editions["start"], editions["name"], strict=True)) == sorted(
        zip(editions["start"], editions["name"], strict=True)
    )
    key = list(zip(editions["name"], editions["type"], editions["start"], strict=True))
    exported = []
    edition = np.repeat(np.arange(len(key)), editions["papers"])
    for p, e in enumerate(edition):
        authors = sky.author[sky.author_start[p] : sky.author_start[p + 1]]
        assert (np.diff(authors) > 0).all()
        exported.append((key[e], tuple(sorted(original[authors].tolist()))))

    table = (
        tables.authorships.group_by("paper")
        .agg("star")
        .join(tables.papers, on="paper")
        .join(tables.editions, on="edition")
    )
    expected = [
        ((name, kind, start), tuple(sorted(stars)))
        for name, kind, start, stars in table.select("name", "type", "start", "star").iter_rows()
    ]
    assert sorted(exported) == sorted(expected)


def test_a_paper_with_too_many_authors_is_cut_to_255(tables, layout, tmp_path):
    crowd = pl.DataFrame({"paper": 0, "star": np.arange(400)}, schema=tables.authorships.schema)
    authorships = pl.concat([tables.authorships.filter(pl.col("paper") != 0), crowd]).sort("paper", "star")
    changed = type(tables)(**{**vars(tables), "authorships": authorships})
    export(changed, layout, REGIONS, FIELDS, VENUES, tmp_path)
    assert np.diff(read_sky(tmp_path).author_start).max() == 255


def test_no_overlap_in_the_exported_files(sky):
    assert smallest_spacing(sky.points, sky.radius) >= 1.0


def test_no_overlap_when_positions_are_read_as_32_bit_floats(sky):
    points = sky.points.astype(np.float32).astype(np.float64)
    assert smallest_spacing(points, sky.radius) >= 1.0


def test_side_files(tables, sky, folder):
    assert sky.regions == REGIONS
    assert sky.institutions["name"] == tables.institutions["name"].to_list()
    assert sky.manifest["counts"]["researchers"] == STARS - tables.stars["fragment"].sum()
    assert sky.manifest["partialYears"] == [2026]
    assert {path.name for path in folder.iterdir()} == {"manifest.json", *sky.manifest["files"].values()}


def test_exporting_again_gives_the_same_names_and_removes_old_files(tables, layout, folder, tmp_path):
    first = export(tables, layout, REGIONS, FIELDS, VENUES, tmp_path)
    assert first == json.loads((folder / "manifest.json").read_text())
    second = export(tables, layout, [], FIELDS, VENUES, tmp_path)
    assert second["files"]["stars"] == first["files"]["stars"]
    assert second["files"]["regions"] != first["files"]["regions"]
    assert {path.name for path in tmp_path.iterdir()} == {"manifest.json", *second["files"].values()}


def plain_hash(k: int) -> int:
    """The hash of docs/data-format.md, written with Python integers."""
    k = (k ^ 61) ^ (k >> 16)
    k = k * 9 % 2**32
    k = k ^ (k >> 4)
    k = k * 0x27D4EB2D % 2**32
    return k ^ (k >> 15)


def test_both_versions_of_the_hash_agree():
    keys = [0, 1, 2, 3, 61, 65535, 65536, 933_363, 2**31, 2**32 - 1]
    assert scramble(np.array(keys)).tolist() == [plain_hash(k) for k in keys]


def test_moment_of_a_paper(sky):
    moments = paper_moments(sky.editions)
    start = np.repeat(sky.editions["start"], sky.editions["papers"])
    end = np.repeat(sky.editions["end"], sky.editions["papers"])
    for p in (0, 1, 1234, len(moments) - 1):
        a, b, c = (plain_hash(3 * p + extra) / 2**32 for extra in range(3))
        assert moments[p] == start[p] + a * (end[p] - start[p] + 1) + 3 * (b + c - 1)
    assert (moments >= start - 3).all() and (moments <= end + 4).all()
    middle = moments - start - (end - start + 1) / 2
    assert abs(middle.mean()) < 0.15


def region(phrases, country="", members=20) -> Region:
    return Region(np.arange(members), "NLP", ["ACL"], country, phrases, suggested=phrases[0].title())


def test_names_changed_by_hand_survive_new_data(tmp_path):
    path = tmp_path / "region_names.toml"
    speech = ["speech recognition", "speaker verification", "voice conversion"]
    vision = ["object detection", "point cloud", "image generation"]
    assert [r.name for r in name_regions([region(speech, "Japan"), region(vision)], path)] == [
        "Speech Recognition",
        "Object Detection",
    ]
    path.write_text(path.read_text().replace('name = ""', 'name = "Kansai \\"speech\\""', 1))

    # The order and some phrases change, and the edited name follows its group.
    changed = [region(vision), region([*speech[1:], "speech synthesis"], "Japan")]
    assert [r.name for r in name_regions(changed, path)] == ["Object Detection", 'Kansai "speech"']
    # The group is gone: the name is kept in the file, and comes back with the group.
    assert [r.name for r in name_regions([region(vision)], path)] == ["Object Detection"]
    assert [r.name for r in name_regions(changed, path)] == ["Object Detection", 'Kansai "speech"']


def test_phrases_are_completed_and_common_words_left_out():
    titles = ["Large Language Models for Speech", "A Study of Large Language Models", "The Speech: Language"]
    papers = pl.DataFrame({"paper": range(3), "title": titles})
    phrases = title_phrases(papers)
    assert sorted(phrases["phrase"]) == ["large language", "large language"]
    assert phrases["after"].to_list() == ["models", "models"]


def test_regions_of_made_up_tables(tables, layout):
    regions = find_regions(tables, graph_of(tables), FIELDS * 2, VENUES)
    assert 10 <= len(regions) <= 40
    for entry, found in zip(place_regions(regions, layout), regions, strict=True):
        assert entry["stars"] == len(found.members)
        centre = np.array([entry["x"], entry["y"], entry["z"]])
        assert np.linalg.norm(centre) == pytest.approx(1, abs=1e-4)
        # A circle of 20 degrees is 3 percent of the sky. The group's share in it must be far above that.
        assert (layout.points[found.members] @ centre > np.cos(np.radians(20))).mean() > 0.15
