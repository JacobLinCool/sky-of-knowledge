import numba
import numpy as np
import pytest
from synthetic import synthetic_tables

from skymap import quality
from skymap.graph import Graph, build_graph, graph_of
from skymap.layout import (
    SQUARED_RADIUS_SUM,
    choose_radii,
    make_layout,
    place,
    swap,
)
from skymap.sphere import decode, encode, hilbert_index, random_points

STARS = 5000


@pytest.fixture(scope="module")
def tables():
    return synthetic_tables(STARS)


@pytest.fixture(scope="module")
def graph(tables):
    return graph_of(tables)


@pytest.fixture(scope="module")
def default_papers(tables):
    return tables.stars["default_papers"].to_numpy()


@pytest.fixture(scope="module")
def layout(graph, default_papers):
    return make_layout(graph, default_papers, push=0.3, rounds=1000, seed=7)


def test_octahedral_format_matches_the_document():
    points = random_points(np.random.default_rng(0), 20_000)
    axes = np.concatenate([np.eye(3), -np.eye(3)])
    points = np.concatenate([axes, points])
    u, v = encode(points)
    back = decode(u, v)
    assert np.linalg.norm(back - points, axis=1).max() < 7e-5
    # Written out from docs/data-format.md. The downward pole folds to the corner of the square.
    assert (u[0], v[0]) == (65535, 32768)
    assert (u[2], v[2]) == (32768, 32768)
    assert (u[5], v[5]) == (65535, 65535)
    # Rounding a rounded place changes nothing, except where two codes share a place on the fold.
    again = decode(*encode(back))
    assert np.abs(again - back).max() < 1e-12


def test_hilbert_order_visits_neighbouring_squares():
    side = 16
    scale = 65536 // side
    u, v = (
        (np.arange(side**2) % side * scale).astype(np.uint16),
        (np.arange(side**2) // side * scale).astype(np.uint16),
    )
    order = np.argsort(hilbert_index(u, v))
    step = np.abs(np.diff(u[order].astype(int))) + np.abs(np.diff(v[order].astype(int)))
    assert (step == scale).all()


def test_graph_weights_by_hand():
    # Paper 0 has stars 0, 1, 2; paper 1 has stars 0, 1; paper 2 has star 3 alone.
    graph = build_graph(np.array([0, 0, 0, 1, 1, 2]), np.array([0, 1, 2, 0, 1, 3]), stars=4)
    assert graph.start.tolist() == [0, 2, 4, 6, 6]
    assert graph.other.tolist() == [1, 2, 0, 2, 0, 1]
    assert graph.credit.tolist() == [1.5, 0.5, 1.5, 0.5, 0.5, 0.5]
    assert graph.shared.tolist() == [2, 1, 2, 1, 1, 1]
    # Totals are 2, 2 and 1, so the pair 0-1 gets 1.5/2 + 1.5/2 and the pair 0-2 gets 0.5/2 + 0.5/1.
    assert graph.weight.tolist() == [1.5, 0.75, 1.5, 0.75, 0.75, 0.75]


def test_papers_with_more_than_50_authors_make_no_links():
    small = build_graph(np.zeros(50, dtype=int), np.arange(50), stars=51)
    large = build_graph(np.zeros(51, dtype=int), np.arange(51), stars=51)
    assert len(small.other) == 50 * 49
    assert len(large.other) == 0


def test_radii_fill_the_planned_share(default_papers):
    bright = default_papers >= 5
    radii = choose_radii(bright)
    assert (radii.of(bright) ** 2).sum() == pytest.approx(SQUARED_RADIUS_SUM)
    assert radii.bright / radii.faint == pytest.approx(0.30 / 0.13)


def test_no_two_stars_overlap(layout):
    assert quality.smallest_spacing(layout.points, layout.radius) >= 1.0


def test_place_separates_stars_that_all_want_the_same_spot():
    n = 3000
    points = np.tile([[0.0, 0.0, 1.0]], (n, 1))
    papers = np.arange(n) % 9
    bright = papers >= 5
    radius = choose_radii(bright).of(bright)
    placed = place(points, radius, papers, seed=0)
    assert quality.smallest_spacing(placed, radius) >= 1.0
    assert np.array_equal(placed, decode(*encode(placed)))


def test_a_tight_group_becomes_a_loose_cluster():
    group, radius = 200, 0.0024
    points = np.tile([[0.0, 0.0, 1.0]], (group, 1))
    placed = place(points, np.full(group, radius), np.arange(group), seed=0)
    assert quality.packed_share(placed, radius) < 0.35
    # The group stays together: packed side by side, it would reach out to about 2.2 degrees.
    assert np.degrees(np.median(np.arccos(placed[:, 2]))) < 4


def test_packed_share_of_a_row_and_of_far_stars():
    radius = 0.01
    turn = np.arange(20) * 2 * np.arcsin(radius)
    row = np.column_stack([np.cos(turn), np.sin(turn), np.zeros(20)])
    assert quality.packed_share(row, radius) == 1.0
    assert quality.packed_share(row[::2], radius) == 0.0


def test_far_share_counts_only_pairs_with_many_shared_papers():
    turn = np.radians([0, 5, 60, 90])
    points = np.column_stack([np.cos(turn), np.sin(turn), np.zeros(4)])
    pairs = {(0, 1): 12, (0, 2): 10, (0, 3): 2}
    both = sorted([(a, b, n) for (a, b), n in pairs.items()] + [(b, a, n) for (a, b), n in pairs.items()])
    source, other, shared = (np.array(column) for column in zip(*both, strict=True))
    start = np.searchsorted(source, np.arange(5))
    graph = Graph(start, other, weight=np.ones(6), credit=np.ones(6), shared=shared)
    assert quality.far_share(points, graph) == 0.5
    assert quality.far_share(points, graph, papers=20) is None


def test_both_spacing_checks_find_an_overlap(layout):
    points, radius = layout.points.copy(), layout.radius
    points[17] = points[4000] + [2e-4, 0, 0]
    points[17] /= np.linalg.norm(points[17])
    full = quality.smallest_spacing(points, radius)
    assert full < 0.1
    assert quality.smallest_spacing(points, radius, exhaustive=False) == pytest.approx(full)


def test_swaps_keep_the_places_of_each_size_and_shorten_links(graph, layout):
    bright = layout.bright
    mixed = layout.points.copy()
    rng = np.random.default_rng(1)
    for group in (np.flatnonzero(bright), np.flatnonzero(~bright)):
        mixed[group] = mixed[rng.permutation(group)]
    after = swap(graph, mixed, bright.astype(np.int64), seed=3)

    def length(points):
        source = np.repeat(np.arange(graph.stars), np.diff(graph.start))
        return (graph.weight * np.linalg.norm(points[source] - points[graph.other], axis=1)).sum()

    assert length(after) < 0.5 * length(mixed)
    for group in (bright, ~bright):
        assert np.array_equal(np.unique(after[group], axis=0), np.unique(mixed[group], axis=0))


def test_same_seed_gives_the_same_sky_for_any_number_of_threads(graph, default_papers, layout):
    threads = numba.get_num_threads()
    numba.set_num_threads(1)
    try:
        again = make_layout(graph, default_papers, push=0.3, rounds=1000, seed=7)
    finally:
        numba.set_num_threads(threads)
    assert np.array_equal(again.u, layout.u) and np.array_equal(again.v, layout.v)
    other = make_layout(graph, default_papers, push=0.3, rounds=1000, seed=8)
    assert not np.array_equal(other.u, layout.u)


def test_collaborators_are_close_and_shuffled_authors_are_not(tables, graph, default_papers, layout):
    real = quality.measure_closeness(layout.points, graph, layout.bright, seed=0)
    pairs = tables.authorships
    star = np.random.default_rng(0).permutation(pairs["star"].to_numpy())
    mixed_graph = build_graph(pairs["paper"].to_numpy(), star, len(tables.stars))
    mixed_layout = make_layout(mixed_graph, default_papers, push=0.3, rounds=1000, seed=7)
    mixed = quality.measure_closeness(mixed_layout.points, mixed_graph, layout.bright, seed=0)
    assert real["rank_of_closest_collaborator_bright"] * 20 < mixed["rank_of_closest_collaborator_bright"]
    assert real["degrees_by_shared_papers"]["1"] * 5 < mixed["degrees_by_shared_papers"]["1"]


def test_view_share_of_an_even_sky_is_the_area_of_the_view():
    points = random_points(np.random.default_rng(0), 50_000)
    share = quality.view_shares(points, directions=200)
    # Solid angle of a rectangular view: 4 * asin(sin(width / 2) * sin(height / 2)) for its corner planes.
    half_height = np.arctan(np.tan(np.radians(30)))
    half_width = np.arctan(np.tan(np.radians(30)) * 16 / 9)
    area = 4 * np.arcsin(np.sin(half_height) * np.sin(half_width)) / (4 * np.pi)
    assert np.median(share) == pytest.approx(area, rel=0.03)
