"""Geometry on the unit sphere: the 16-bit octahedral format, Hilbert order and a cell grid.

Distances called "straight" are chord lengths between points of the unit sphere. A straight distance `d`
spans the angle `2 * asin(d / 2)`.
"""

from typing import NamedTuple

import numpy as np
from numba import njit

TOP = 65535


@njit(cache=True)
def encode_one(x: float, y: float, z: float) -> tuple[int, int]:
    """Octahedral coding of one unit vector, as defined in docs/data-format.md."""
    s = abs(x) + abs(y) + abs(z)
    x /= s
    y /= s
    if z < 0.0:
        folded_x = (1.0 - abs(y)) * (1.0 if x >= 0.0 else -1.0)
        folded_y = (1.0 - abs(x)) * (1.0 if y >= 0.0 else -1.0)
        x, y = folded_x, folded_y
    u = int(np.floor((x * 0.5 + 0.5) * TOP + 0.5))
    v = int(np.floor((y * 0.5 + 0.5) * TOP + 0.5))
    return u, v


@njit(cache=True)
def decode_one(u: int, v: int) -> tuple[float, float, float]:
    x = u / TOP * 2.0 - 1.0
    y = v / TOP * 2.0 - 1.0
    z = 1.0 - abs(x) - abs(y)
    t = max(-z, 0.0)
    x -= t if x >= 0.0 else -t
    y -= t if y >= 0.0 else -t
    length = np.sqrt(x * x + y * y + z * z)
    return x / length, y / length, z / length


@njit(cache=True)
def encode(points: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    n = len(points)
    u = np.empty(n, dtype=np.uint16)
    v = np.empty(n, dtype=np.uint16)
    for i in range(n):
        u[i], v[i] = encode_one(points[i, 0], points[i, 1], points[i, 2])
    return u, v


@njit(cache=True)
def decode(u: np.ndarray, v: np.ndarray) -> np.ndarray:
    points = np.empty((len(u), 3), dtype=np.float64)
    for i in range(len(u)):
        points[i] = decode_one(int(u[i]), int(v[i]))
    return points


def hilbert_index(u: np.ndarray, v: np.ndarray) -> np.ndarray:
    """Place of each 16-bit point (u, v) along a Hilbert curve that fills the 65536 x 65536 square."""
    x = u.astype(np.int64)
    y = v.astype(np.int64)
    index = np.zeros(len(x), dtype=np.int64)
    side = 1 << 15
    while side:
        right = (x & side) > 0
        upper = (y & side) > 0
        index += side * side * ((3 * right) ^ upper)
        flip = ~upper & right
        x = np.where(flip, TOP - x, x)
        y = np.where(flip, TOP - y, y)
        x, y = np.where(upper, x, y), np.where(upper, y, x)
        side >>= 1
    return index


def fibonacci_points(n: int) -> np.ndarray:
    """`n` nearly even points on the unit sphere."""
    k = np.arange(n) + 0.5
    z = 1.0 - 2.0 * k / n
    angle = np.pi * (1.0 + np.sqrt(5.0)) * k
    ring = np.sqrt(1.0 - z * z)
    return np.column_stack([ring * np.cos(angle), ring * np.sin(angle), z])


def normalise(points: np.ndarray) -> np.ndarray:
    return points / np.linalg.norm(points, axis=1, keepdims=True)


def random_points(rng: np.random.Generator, n: int) -> np.ndarray:
    return normalise(rng.standard_normal((n, 3)))


def straight_to_degrees(distance: np.ndarray | float) -> np.ndarray | float:
    return np.degrees(2.0 * np.arcsin(np.minimum(np.asarray(distance) / 2.0, 1.0)))


class Bands(NamedTuple):
    """Cells of about equal size: rings of equal height in polar angle, each cut into equal columns."""

    height: float
    first: np.ndarray  # number of the first cell in each ring, with the total at the end


class Grid(NamedTuple):
    """Points sorted into the cells of `Bands`, whose fields are repeated here because numba cannot pass
    one tuple inside another to a parallel loop. Functions that take `bands` accept a `Grid` too."""

    height: float
    first: np.ndarray
    start: np.ndarray  # first entry of each cell in `item`
    item: np.ndarray


def make_bands(cell: float) -> Bands:
    """Cells about `cell` radians wide, never much narrower."""
    rings = max(1, int(np.pi / cell))
    height = np.pi / rings
    edges = np.arange(rings + 1) * height
    widest = np.sin(np.clip(np.pi / 2, edges[:-1], edges[1:]))
    columns = np.maximum(1, (2 * np.pi * widest / cell).astype(np.int64))
    return Bands(height, np.concatenate([[0], np.cumsum(columns)]))


@njit(cache=True)
def ring_and_turn(bands: Bands, x: float, y: float, z: float) -> tuple[float, float]:
    """Polar angle of a point, and its position around the axis as a fraction of a full turn."""
    polar = np.arccos(min(1.0, max(-1.0, z)))
    turn = np.arctan2(y, x) / (2.0 * np.pi)
    if turn < 0.0:
        turn += 1.0
    return polar, min(turn, 1.0 - 1e-12)


@njit(cache=True)
def cell_of(bands: Bands, x: float, y: float, z: float) -> int:
    polar, turn = ring_and_turn(bands, x, y, z)
    ring = min(int(polar / bands.height), len(bands.first) - 2)
    first = bands.first[ring]
    return first + int(turn * (bands.first[ring + 1] - first))


@njit(cache=True)
def ring_range(bands: Bands, polar: float, reach: float) -> tuple[int, int]:
    """Rings touched by a circle of angular radius `reach`."""
    last = len(bands.first) - 2
    low = max(0, int((polar - reach) / bands.height)) if polar > reach else 0
    high = min(last, int((polar + reach) / bands.height))
    return low, high


@njit(cache=True)
def column_range(bands: Bands, ring: int, polar: float, turn: float, reach: float) -> tuple[int, int, int]:
    """(first column, number of columns to visit, columns in the ring); columns wrap around."""
    columns = bands.first[ring + 1] - bands.first[ring]
    if polar - reach <= 0.0 or polar + reach >= np.pi:
        return 0, columns, columns
    half = np.arcsin(min(1.0, np.sin(reach) / np.sin(polar))) / (2.0 * np.pi) + 1e-9
    low = int(np.floor((turn - half) * columns))
    high = int(np.floor((turn + half) * columns))
    if high - low + 1 >= columns:
        return 0, columns, columns
    return low % columns, high - low + 1, columns


@njit(cache=True)
def make_grid(bands: Bands, points: np.ndarray) -> Grid:
    n = len(points)
    cell = np.empty(n, dtype=np.int64)
    start = np.zeros(bands.first[-1] + 1, dtype=np.int64)
    for i in range(n):
        cell[i] = cell_of(bands, points[i, 0], points[i, 1], points[i, 2])
        start[cell[i] + 1] += 1
    start = np.cumsum(start)
    free = start.copy()
    item = np.empty(n, dtype=np.int64)
    for i in range(n):
        item[free[cell[i]]] = i
        free[cell[i]] += 1
    return Grid(bands.height, bands.first, start, item)
