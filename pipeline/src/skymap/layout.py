"""Gives every star one fixed place, so that people who write together end up close.

1. `smoothed_start`: random places, averaged again and again over collaborators.
2. `spread`: collaborators pull each other closer, random stars push each other apart.
3. `swap`: two stars trade places when that brings collaborators closer.
4. `place`: stars enter the sky one at a time, and move aside when their place is taken.
5. `swap` again, only between stars of the same radius, which keeps the spacing from step 4.

Every step is seeded and gives the same result for any number of threads.
"""

import argparse
import json
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import NamedTuple

import numba
import numpy as np
import polars as pl
from numba import njit, prange

from skymap import quality
from skymap.config import ROOT
from skymap.graph import Graph, build_graph, graph_of, read_tables
from skymap.sphere import (
    Bands,
    cell_of,
    column_range,
    decode,
    decode_one,
    encode,
    encode_one,
    make_bands,
    make_grid,
    random_points,
    ring_and_turn,
    ring_range,
)

LAYOUT_DIR = ROOT / "data" / "layouts"

BRIGHT_PAPERS = 5
RADIUS_RATIO = 0.30 / 0.13
SQUARED_RADIUS_SUM = 0.6
# The page may decode positions in 32-bit floats, which moves a distance by up to 0.005 percent.
SPACING_MARGIN = 1.0001

# Strength of the push in `spread`. 1 fills the sky almost evenly; smaller values leave more dark sky.
DENSITIES = {"even": 1.0, "middle": 0.3, "clumped": 0.15}
WORKING_RADIUS = 60.0
RANDOM_STARS = 5
FIRST_STEP = 0.5
LONGEST_MOVE = 2.0  # in units of 1 / working radius

# `place`: how often a star tries a random spot near its place before it searches for the nearest one.
# With 40 tries a few stars land very far away; with 20 a tight group stays packed.
RANDOM_TRIES = 30
WIDER_EACH_TRY = 1.1
ALL_USED = np.uint64(0xFFFFFFFFFFFFFFFF)


@dataclass(frozen=True)
class Radii:
    bright: float
    faint: float

    def of(self, bright: np.ndarray) -> np.ndarray:
        return np.where(bright, self.bright, self.faint)


def choose_radii(bright: np.ndarray) -> Radii:
    """Two radii in a fixed ratio whose squares add up to `SQUARED_RADIUS_SUM` over all stars.

    A sum below 1 leaves room for every star: n discs of radius 2r cover at most n * r**2 of the sphere.
    """
    many, few = int((~bright).sum()), int(bright.sum())
    faint = np.sqrt(SQUARED_RADIUS_SUM / (few * RADIUS_RATIO**2 + many))
    return Radii(bright=float(faint * RADIUS_RATIO), faint=float(faint))


# --- repeatable random numbers for parallel loops -----------------------------------------------------


@njit(cache=True, inline="always")
def _mix(state: np.uint64) -> np.uint64:
    """splitmix64: turns a counter into 64 random bits."""
    z = np.uint64(state) + np.uint64(0x9E3779B97F4A7C15)
    z = (z ^ (z >> np.uint64(30))) * np.uint64(0xBF58476D1CE4E5B9)
    z = (z ^ (z >> np.uint64(27))) * np.uint64(0x94D049BB133111EB)
    return z ^ (z >> np.uint64(31))


@njit(cache=True, inline="always")
def _stream(seed: int, step: int, star: int) -> np.uint64:
    return _mix(_mix(_mix(np.uint64(seed)) ^ np.uint64(step)) ^ np.uint64(star))


@njit(cache=True, inline="always")
def _fraction(bits: np.uint64) -> float:
    return (bits >> np.uint64(11)) * (1.0 / 9007199254740992.0)


# --- step 1 -------------------------------------------------------------------------------------------


@njit(parallel=True, cache=True)
def _average_over_collaborators(graph_start, other, weight, points):
    result = np.empty_like(points)
    for i in prange(len(points)):
        x = y = z = total = 0.0
        for e in range(graph_start[i], graph_start[i + 1]):
            w, j = weight[e], other[e]
            total += w
            x += w * points[j, 0]
            y += w * points[j, 1]
            z += w * points[j, 2]
        if total > 0.0:
            # Half of the old place is kept: without it, groups can flip between two states for ever.
            result[i, 0] = 0.5 * points[i, 0] + 0.5 * x / total
            result[i, 1] = 0.5 * points[i, 1] + 0.5 * y / total
            result[i, 2] = 0.5 * points[i, 2] + 0.5 * z / total
        else:
            result[i] = points[i]
    return result


@njit(cache=True)
def components(graph_start: np.ndarray, other: np.ndarray) -> np.ndarray:
    """Number of the connected group each star belongs to, counted from 0."""
    n = len(graph_start) - 1
    group = np.full(n, -1, dtype=np.int64)
    queue = np.empty(n, dtype=np.int64)
    count = 0
    for seed in range(n):
        if group[seed] >= 0:
            continue
        group[seed] = count
        queue[0] = seed
        head, tail = 0, 1
        while head < tail:
            i = queue[head]
            head += 1
            for e in range(graph_start[i], graph_start[i + 1]):
                j = other[e]
                if group[j] < 0:
                    group[j] = count
                    queue[tail] = j
                    tail += 1
        count += 1
    return group


def smoothed_start(graph: Graph, seed: int, rounds: int = 150) -> np.ndarray:
    """Random vectors averaged over collaborators, so that groups already start together.

    Averaging pulls the largest connected group to one point. Removing its mean and evening out its three
    axes spreads it over the whole sphere again. Small groups end at a random place each, and so do stars
    without collaborators.
    """
    points = random_points(np.random.default_rng(seed), graph.stars)
    for _ in range(rounds):
        points = _average_over_collaborators(graph.start, graph.other, graph.weight, points)
    group = components(graph.start, graph.other)
    largest = group == np.argmax(np.bincount(group))
    main = points[largest] - points[largest].mean(axis=0)
    if len(main) > 3:
        size, axes = np.linalg.eigh(np.cov(main.T))
        main = main @ axes / np.sqrt(np.maximum(size, size.max() * 1e-12))
    points[largest] = main
    length = np.linalg.norm(points, axis=1, keepdims=True)
    return points / np.maximum(length, 1e-300)


# --- step 2 -------------------------------------------------------------------------------------------


@njit(parallel=True, cache=True)
def _spread_round(graph_start, other, cumulative, old, new, radius, push, step, seed, number):
    n = len(old)
    for i in prange(n):
        x, y, z = old[i, 0], old[i, 1], old[i, 2]
        gx = gy = gz = 0.0
        bits = _stream(seed, number, i)
        first, last = graph_start[i], graph_start[i + 1]
        if last > first:
            draw = _fraction(bits) * cumulative[last - 1]
            e = first + np.searchsorted(cumulative[first:last], draw, side="right")
            j = other[min(e, last - 1)]
            dx, dy, dz = (old[j, 0] - x) * radius, (old[j, 1] - y) * radius, (old[j, 2] - z) * radius
            pull = 1.0 / (1.0 + dx * dx + dy * dy + dz * dz)
            gx += pull * dx
            gy += pull * dy
            gz += pull * dz
        for _ in range(RANDOM_STARS):
            bits = _mix(bits)
            j = int(_fraction(bits) * n)
            dx, dy, dz = (old[j, 0] - x) * radius, (old[j, 1] - y) * radius, (old[j, 2] - z) * radius
            away = push / RANDOM_STARS / (1.0 + dx * dx + dy * dy + dz * dz) ** 2
            gx -= away * dx
            gy -= away * dy
            gz -= away * dz
        size = np.sqrt(gx * gx + gy * gy + gz * gz)
        move = min(step, LONGEST_MOVE / (size + 1e-12)) / radius
        x += move * gx
        y += move * gy
        z += move * gz
        length = np.sqrt(x * x + y * y + z * z)
        new[i, 0] = x / length
        new[i, 1] = y / length
        new[i, 2] = z / length


def spread(graph: Graph, start: np.ndarray, push: float, seed: int, rounds: int = 6000) -> np.ndarray:
    """Pull collaborators together and push random stars apart. `push` sets the density of the sky.

    In round t of T every star i looks at the places from the round before and moves once:

        g = r * (x_j - x_i) / (1 + d_ij^2)
            - P / 5 * (sum over five random stars k of r * (x_k - x_i) / (1 + d_ik^2)^2)
        x_i <- normalise(x_i + g / r * min(step, 2 / |g|))

    where
        j      one collaborator of i, drawn with a chance proportional to the balanced weight
        d_ij   r * |x_i - x_j|, the straight distance in units of the working radius
        r      60 ^ min(1, t / (0.65 * T)), the working radius
        P      push * 4 r^2 / ln(1 + 4 r^2)
        step   0.5 * (1 - t / T)

    The pull fades beyond a distance of 1 / r. With a large r from the start, distant collaborators never
    find each other. With r growing from 1 to 60, the fields settle first and the small groups after them.

    The forces are those of t-SNE, except that t-SNE divides the push by the mean of 1 / (1 + d^2) over all
    pairs. ln(1 + 4 r^2) / (4 r^2) is that mean for evenly spread stars. So `push` = 1 fills the sky almost
    evenly, and smaller values draw groups together and leave dark gaps between them.
    """
    cumulative = np.cumsum(graph.weight.astype(np.float64))
    before = np.concatenate([[0.0], cumulative])[graph.start[:-1]]
    cumulative = cumulative - np.repeat(before, np.diff(graph.start))
    old, new = start.astype(np.float32), np.empty_like(start, dtype=np.float32)
    for number in range(rounds):
        done = number / rounds
        radius = WORKING_RADIUS ** min(1.0, done / 0.65)
        balance = 4.0 * radius**2 / np.log(1.0 + 4.0 * radius**2)
        step = FIRST_STEP * (1.0 - done)
        _spread_round(
            graph.start, graph.other, cumulative, old, new, radius, push * balance, step, seed, number
        )
        old, new = new, old
    return old.astype(np.float64)


# --- steps 3 and 5 ------------------------------------------------------------------------------------


@njit(cache=True, inline="always")
def _distance(points, a, b):
    dx = points[a, 0] - points[b, 0]
    dy = points[a, 1] - points[b, 1]
    dz = points[a, 2] - points[b, 2]
    return np.sqrt(dx * dx + dy * dy + dz * dz)


@njit(cache=True)
def _saving_of_one(graph_start, other, weight, points, i, k):
    """How much closer star i gets to its collaborators by moving to the place of star k."""
    saving = 0.0
    for e in range(graph_start[i], graph_start[i + 1]):
        j = other[e]
        if j != k:
            saving += weight[e] * (_distance(points, i, j) - _distance(points, k, j))
    return saving


@njit(cache=True)
def _saving(graph_start, other, weight, points, i, k):
    """How much shorter the weighted distances get when stars i and k trade places."""
    return _saving_of_one(graph_start, other, weight, points, i, k) + _saving_of_one(
        graph_start, other, weight, points, k, i
    )


@njit(parallel=True, cache=True)
def _propose_swaps(graph_start, other, weight, points, tier, grid, seed, number, tries):
    """For every star, the best of a few random partners near its collaborators, or -1."""
    n = len(points)
    partner = np.full(n, -1, dtype=np.int64)
    for i in prange(n):
        first, last = graph_start[i], graph_start[i + 1]
        if last == first:
            continue
        bits = _stream(seed, number, i)
        best = 1e-12
        for _ in range(tries):
            bits = _mix(bits)
            j = other[first + int(_fraction(bits) * (last - first))]
            # Look around the collaborator, from very near up to the present distance.
            reach = _distance(points, i, j)
            bits = _mix(bits)
            reach *= 0.001 ** _fraction(bits)
            bits = _mix(bits)
            x = points[j, 0] + reach * (2.0 * _fraction(bits) - 1.0)
            bits = _mix(bits)
            y = points[j, 1] + reach * (2.0 * _fraction(bits) - 1.0)
            bits = _mix(bits)
            z = points[j, 2] + reach * (2.0 * _fraction(bits) - 1.0)
            length = np.sqrt(x * x + y * y + z * z)
            cell = cell_of(grid, x / length, y / length, z / length)
            low, high = grid.start[cell], grid.start[cell + 1]
            if high == low:
                continue
            bits = _mix(bits)
            k = grid.item[low + int(_fraction(bits) * (high - low))]
            if k == i or tier[k] != tier[i]:
                continue
            saving = _saving(graph_start, other, weight, points, i, k)
            if saving > best:
                best = saving
                partner[i] = k
    return partner


@njit(cache=True)
def _apply_swaps(graph_start, other, weight, points, partner):
    done = 0
    for i in range(len(partner)):
        k = partner[i]
        # Earlier swaps of this round may have moved the collaborators, so the saving is checked again.
        if k >= 0 and _saving(graph_start, other, weight, points, i, k) > 1e-12:
            for axis in range(3):
                points[i, axis], points[k, axis] = points[k, axis], points[i, axis]
            done += 1
    return done


def swap(graph: Graph, points: np.ndarray, tier: np.ndarray, seed: int, rounds: int = 60, tries: int = 4):
    """Let stars of the same `tier` trade places while that shortens weighted distances."""
    points = points.copy()
    bands = make_bands(np.sqrt(4 * np.pi / len(points)) * 2.0)
    weight = graph.weight.astype(np.float64)
    for number in range(rounds):
        grid = make_grid(bands, points)
        partner = _propose_swaps(graph.start, graph.other, weight, points, tier, grid, seed, number, tries)
        _apply_swaps(graph.start, graph.other, weight, points, partner)
    return points


# --- step 4 -------------------------------------------------------------------------------------------


class Occupied(NamedTuple):
    """Stars placed so far, in the cells of `Bands`. Each cell is a chain: `head`, then `following`."""

    height: float
    first: np.ndarray
    head: np.ndarray
    following: np.ndarray
    placed: np.ndarray
    radius: np.ndarray
    largest: float


@njit(cache=True)
def _is_free(sky: Occupied, x, y, z, own):
    polar, turn = ring_and_turn(sky, x, y, z)
    reach = 2.0 * np.arcsin(min(1.0, (own + sky.largest) * SPACING_MARGIN / 2.0))
    low, high = ring_range(sky, polar, reach)
    for ring in range(low, high + 1):
        column, visits, columns = column_range(sky, ring, polar, turn, reach)
        for c in range(visits):
            j = sky.head[sky.first[ring] + (column + c) % columns]
            while j >= 0:
                dx, dy, dz = sky.placed[j, 0] - x, sky.placed[j, 1] - y, sky.placed[j, 2] - z
                needed = (own + sky.radius[j]) * SPACING_MARGIN
                if dx * dx + dy * dy + dz * dz < needed * needed:
                    return False
                j = sky.following[j]
    return True


@njit(cache=True)
def _rounded(x, y, z):
    u, v = encode_one(x, y, z)
    return decode_one(u, v)


@njit(cache=True)
def _angle(ax, ay, az, bx, by, bz):
    distance = np.sqrt((ax - bx) ** 2 + (ay - by) ** 2 + (az - bz) ** 2)
    return 2.0 * np.arcsin(min(1.0, distance / 2.0))


@njit(cache=True)
def _around(x, y, z, angle, direction):
    """The point at `angle` from (x, y, z), going in `direction`."""
    if abs(z) < 0.9:
        ax, ay, az = -y, x, 0.0
    else:
        ax, ay, az = 0.0, -z, y
    length = np.sqrt(ax * ax + ay * ay + az * az)
    ax, ay, az = ax / length, ay / length, az / length
    bx, by, bz = y * az - z * ay, z * ax - x * az, x * ay - y * ax
    ahead, along, across = np.cos(angle), np.cos(direction) * np.sin(angle), np.sin(direction) * np.sin(angle)
    return (
        ahead * x + along * ax + across * bx,
        ahead * y + along * ay + across * by,
        ahead * z + along * az + across * bz,
    )


@njit(cache=True)
def _best_in_block(sky: Occupied, blocks: Bands, used, block, x, y, z, own, seed):
    """The free test point of a block nearest to (x, y, z), or an infinite angle if there is none.

    Each block has 8 by 8 test points, shifted at random so that crowded parts show no grid. A point that
    was not free once never will be, because the sky only fills up. `used` keeps one bit for each of them.
    """
    ring = np.searchsorted(blocks.first, block, side="right") - 1
    columns = blocks.first[ring + 1] - blocks.first[ring]
    best, bx, by, bz = np.inf, x, y, z
    for point in range(64):
        bit = np.uint64(1) << np.uint64(point)
        if used[block] & bit:
            continue
        shift = _stream(seed, block, point)
        polar = (ring + (point // 8 + _fraction(shift)) / 8.0) * blocks.height
        around = (block - blocks.first[ring] + (point % 8 + _fraction(_mix(shift))) / 8.0) / columns
        flat = np.sin(polar)
        cx, cy, cz = _rounded(
            flat * np.cos(2.0 * np.pi * around), flat * np.sin(2.0 * np.pi * around), np.cos(polar)
        )
        away = _angle(x, y, z, cx, cy, cz)
        if away < best:
            if _is_free(sky, cx, cy, cz, own):
                best, bx, by, bz = away, cx, cy, cz
            else:
                used[block] |= bit
    return best, bx, by, bz


@njit(cache=True)
def _search(sky: Occupied, blocks: Bands, used, seen, mark, x, y, z, own, start, seed):
    """Nearest free test point, going outwards from the angle `start` in circles over the blocks."""
    best, bx, by, bz = np.inf, x, y, z
    step = blocks.height / 2.0
    circle = max(0, int(start / step) - 1)
    while circle * step < min(best + blocks.height, np.pi):
        angle = circle * step
        count = max(1, int(np.ceil(2.0 * np.pi * np.sin(angle) / step)))
        for k in range(count):
            block = cell_of(blocks, *_around(x, y, z, angle, 2.0 * np.pi * k / count))
            if used[block] == ALL_USED or seen[block] == mark:
                continue
            seen[block] = mark
            away, cx, cy, cz = _best_in_block(sky, blocks, used, block, x, y, z, own, seed)
            if away < best:
                best, bx, by, bz = away, cx, cy, cz
        circle += 1
    if best == np.inf:
        raise ValueError("no free place left in the sky")
    return best, bx, by, bz


@njit(cache=True)
def _random_spot(sky: Occupied, x, y, z, own, bits):
    """(found, spot): a free spot near (x, y, z), at random distances that grow with every try."""
    width = own
    for _ in range(RANDOM_TRIES):
        bits = _mix(bits)
        angle = width * np.sqrt(-2.0 * np.log(1.0 - _fraction(bits)))
        bits = _mix(bits)
        cx, cy, cz = _rounded(*_around(x, y, z, angle, 2.0 * np.pi * _fraction(bits)))
        if _is_free(sky, cx, cy, cz, own):
            return True, cx, cy, cz
        width *= WIDER_EACH_TRY
    return False, x, y, z


@njit(cache=True)
def _place(points, radius, order, bands: Bands, blocks: Bands, areas, seed):
    n = len(points)
    head, following = np.full(bands.first[-1], -1, dtype=np.int64), np.full(n, -1, dtype=np.int64)
    placed = np.empty((n, 3), dtype=np.float64)
    sky = Occupied(bands.height, bands.first, head, following, placed, radius, radius.max())
    used = np.zeros(blocks.first[-1], dtype=np.uint64)
    seen = np.full(blocks.first[-1], -1, dtype=np.int64)
    # How far earlier stars had to go tells where a search nearby can start. This is kept for small and
    # large areas, because in a crowded part most small areas have no earlier search yet.
    known = [np.zeros(level.first[-1]) for level in areas]
    known_at = [np.zeros((level.first[-1], 3)) for level in areas]
    previous = 0.0
    for i in order:
        own = radius[i]
        if own != previous:  # smaller stars find room where larger ones did not
            used[:] = 0
            for level in range(len(areas)):
                known[level][:] = 0.0
            previous = own
        x, y, z = points[i, 0], points[i, 1], points[i, 2]
        cx, cy, cz = _rounded(x, y, z)
        found = _is_free(sky, cx, cy, cz, own)
        if not found:
            found, cx, cy, cz = _random_spot(sky, x, y, z, own, _stream(seed, -1, i))
        if not found:
            start = 0.0
            for level in range(len(areas)):
                area = cell_of(areas[level], x, y, z)
                at = known_at[level][area]
                if known[level][area] > 0.0:
                    start = max(start, known[level][area] - _angle(x, y, z, at[0], at[1], at[2]))
            away, cx, cy, cz = _search(sky, blocks, used, seen, i, x, y, z, own, start, seed)
            for level in range(len(areas)):
                area = cell_of(areas[level], x, y, z)
                known[level][area] = away
                known_at[level][area, 0], known_at[level][area, 1], known_at[level][area, 2] = x, y, z
        placed[i, 0], placed[i, 1], placed[i, 2] = cx, cy, cz
        cell = cell_of(bands, cx, cy, cz)
        following[i] = head[cell]
        head[cell] = i
    return placed


def place(points: np.ndarray, radius: np.ndarray, papers: np.ndarray, seed: int) -> np.ndarray:
    """Final places on the 16-bit format, none closer to another than the sum of the two radii.

    Large stars choose first, then stars with more papers. A star whose place is taken tries random spots
    around it, farther and farther away. Always taking the nearest free spot would pack every group at the
    smallest distance, and groups would look like honeycombs instead of star clusters. If all tries fail,
    the star does go to the nearest free test point, searching outwards in rings. Every candidate is
    rounded to the export format before it is tested, because rounding afterwards would push thousands of
    stars into each other.
    """
    order = np.lexsort((np.arange(len(points)), -papers.astype(np.int64), -radius))
    smallest = radius.min()
    bands = make_bands(2.0 * radius.max())
    blocks = make_bands(4.0 * smallest)
    areas = tuple(make_bands(size * smallest) for size in (4.0, 16.0, 64.0, 256.0))
    return _place(points, radius, order, bands, blocks, areas, seed)


# --- all steps ----------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Layout:
    u: np.ndarray
    v: np.ndarray
    bright: np.ndarray
    radii: Radii

    @property
    def points(self) -> np.ndarray:
        return decode(self.u, self.v)

    @property
    def radius(self) -> np.ndarray:
        return self.radii.of(self.bright)


def make_layout(
    graph: Graph, default_papers: np.ndarray, push: float, seed: int, rounds: int = 6000
) -> Layout:
    bright = default_papers >= BRIGHT_PAPERS
    radii = choose_radii(bright)
    everyone = np.zeros(graph.stars, dtype=np.int64)
    points = smoothed_start(graph, seed)
    points = spread(graph, points, push, seed + 1, rounds)
    points = swap(graph, points, everyone, seed + 2)
    points = place(points, radii.of(bright), default_papers, seed + 3)
    points = swap(graph, points, bright.astype(np.int64), seed + 4)
    u, v = encode(points)
    return Layout(u, v, bright, radii)


def write_layout(folder: Path, layout: Layout, settings: dict) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    star = np.arange(len(layout.u), dtype=np.uint32)
    pl.DataFrame({"star": star, "u": layout.u, "v": layout.v, "bright": layout.bright}).write_parquet(
        folder / "layout.parquet"
    )
    about = {"radius": asdict(layout.radii), "settings": settings}
    (folder / "layout.json").write_text(json.dumps(about, indent=2) + "\n")


def read_layout(folder: Path) -> Layout:
    table = pl.read_parquet(folder / "layout.parquet").sort("star")
    radii = Radii(**json.loads((folder / "layout.json").read_text())["radius"])
    return Layout(table["u"].to_numpy(), table["v"].to_numpy(), table["bright"].to_numpy(), radii)


# --- command ------------------------------------------------------------------------------------------


def add_arguments(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--density", choices=DENSITIES, default="middle", help="how much dark sky to leave")
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--threads", type=int, help="does not change the result (default: all cores)")


def run(args: argparse.Namespace) -> None:
    """Lay out the real tables, measure the result, and lay out shuffled authors for comparison."""
    if args.threads:
        numba.set_num_threads(args.threads)
    begin = time.monotonic()

    def report(text: str) -> None:
        print(f"{time.monotonic() - begin:6.1f} s  {text}", flush=True)

    tables = read_tables()
    graph = graph_of(tables)
    default_papers = tables.stars["default_papers"].to_numpy()
    push = DENSITIES[args.density]
    report(f"{graph.stars} stars, {len(graph.other) // 2} pairs of collaborators")

    layout = make_layout(graph, default_papers, push, args.seed)
    folder = LAYOUT_DIR / args.density
    settings = {"density": args.density, "push": push, "seed": args.seed, "tables": tables.fingerprint()}
    write_layout(folder, layout, settings)
    report(f"layout written to {folder}")

    result = quality.measure(layout.points, layout.radius, graph, layout.bright, quality.labels_of(tables))
    report("measured")
    pairs = tables.authorships
    shuffled_star = np.random.default_rng(args.seed).permutation(pairs["star"].to_numpy())
    shuffled = build_graph(pairs["paper"].to_numpy(), shuffled_star, graph.stars)
    shuffled_layout = make_layout(shuffled, default_papers, push, args.seed)
    result["shuffled_authors"] = quality.measure_closeness(
        shuffled_layout.points, shuffled, shuffled_layout.bright
    )
    report("laid out and measured again with shuffled authors")
    (folder / "quality.json").write_text(json.dumps(result, indent=2) + "\n")
    table = quality.as_table(result)
    (folder / "quality.md").write_text(table)
    print(table)
