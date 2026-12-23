"""Measures a finished layout. All numbers are taken from positions decoded from the 16-bit format."""

from dataclasses import dataclass

import numpy as np
from numba import njit, prange

from skymap.graph import Graph, Tables
from skymap.sphere import (
    Grid,
    column_range,
    fibonacci_points,
    make_bands,
    make_grid,
    ring_and_turn,
    ring_range,
    straight_to_degrees,
)

SHARED_PAPER_GROUPS = {"1": (1, 1), "2": (2, 2), "3-4": (3, 4), "5-9": (5, 9), "10+": (10, 1 << 30)}
VIEW_HEIGHT_DEGREES = 60.0
VIEW_ASPECT = 16 / 9
NEIGHBOURS = 20


# --- spacing ------------------------------------------------------------------------------------------


@njit(parallel=True, cache=True)
def _smallest_ratio_all_pairs(points, radius):
    n = len(points)
    smallest = np.empty(n)
    for i in prange(n):
        x, y, z, own = points[i, 0], points[i, 1], points[i, 2], radius[i]
        best = np.inf
        for j in range(i + 1, n):
            dx, dy, dz = points[j, 0] - x, points[j, 1] - y, points[j, 2] - z
            needed = own + radius[j]
            ratio = (dx * dx + dy * dy + dz * dz) / (needed * needed)
            best = min(best, ratio)
        smallest[i] = best
    return smallest


@njit(parallel=True, cache=True)
def _smallest_ratio_nearby(points, radius, grid: Grid, reach):
    n = len(points)
    smallest = np.empty(n)
    for i in prange(n):
        x, y, z, own = points[i, 0], points[i, 1], points[i, 2], radius[i]
        best = np.inf
        polar, turn = ring_and_turn(grid, x, y, z)
        low, high = ring_range(grid, polar, reach)
        for ring in range(low, high + 1):
            column, visits, columns = column_range(grid, ring, polar, turn, reach)
            for c in range(visits):
                cell = grid.first[ring] + (column + c) % columns
                for at in range(grid.start[cell], grid.start[cell + 1]):
                    j = grid.item[at]
                    if j != i:
                        dx, dy, dz = points[j, 0] - x, points[j, 1] - y, points[j, 2] - z
                        needed = own + radius[j]
                        best = min(best, (dx * dx + dy * dy + dz * dz) / (needed * needed))
        smallest[i] = best
    return smallest


def smallest_spacing(points: np.ndarray, radius: np.ndarray, exhaustive: bool = True) -> float:
    """Smallest value of distance / (radius i + radius j) over all pairs. Overlap means below 1.

    The exhaustive version looks at every pair. The other one only looks near each star, which finds
    every pair whose ratio is below 1.05.
    """
    if exhaustive:
        return float(np.sqrt(_smallest_ratio_all_pairs(points, radius).min()))
    reach = 2.0 * np.arcsin(1.05 * radius.max())
    grid = make_grid(make_bands(reach), points)
    return float(np.sqrt(_smallest_ratio_nearby(points, radius, grid, reach).min()))


def packed_share(points: np.ndarray, radius: float) -> float:
    """Share of equally large stars whose nearest neighbour is within 5% of the smallest distance.

    A high share means that groups look like honeycombs instead of star clusters.
    """
    sizes = np.full(len(points), radius)
    grid = make_grid(make_bands(2.0 * np.arcsin(1.05 * radius)), points)
    nearest = _smallest_ratio_nearby(points, sizes, grid, 2.0 * np.arcsin(1.05 * radius))
    return float((nearest < 1.05**2).mean())


# --- collaborators ------------------------------------------------------------------------------------


def _collaborators(points: np.ndarray, graph: Graph) -> tuple[np.ndarray, np.ndarray]:
    """Shared papers of every pair of collaborators, and the angle between the two."""
    source = np.repeat(np.arange(graph.stars), np.diff(graph.start))
    once = source < graph.other
    a, b = source[once], graph.other[once]
    return graph.shared[once], straight_to_degrees(np.linalg.norm(points[a] - points[b], axis=1))


def far_share(points: np.ndarray, graph: Graph, papers: int = 10, degrees: float = 10.0) -> float | None:
    """Share of the pairs with many shared papers that are far apart.

    Medians hide these pairs. Someone who works with several groups can only be next to one of them.
    """
    shared, angle = _collaborators(points, graph)
    often = shared >= papers
    return float((angle[often] > degrees).mean()) if often.any() else None


def degrees_by_shared_papers(points: np.ndarray, graph: Graph) -> dict[str, float | None]:
    """Median angle between two collaborators, grouped by how many papers they share."""
    shared, angle = _collaborators(points, graph)
    result = {}
    for name, (low, high) in SHARED_PAPER_GROUPS.items():
        chosen = (shared >= low) & (shared <= high)
        result[name] = float(np.median(angle[chosen])) if chosen.any() else None
    return result


def closest_collaborator(graph: Graph) -> np.ndarray:
    """The collaborator with the most credit in shared papers, or -1."""
    source = np.repeat(np.arange(graph.stars), np.diff(graph.start))
    order = np.lexsort((graph.other, -graph.credit, source))
    best = np.full(graph.stars, -1, dtype=np.int64)
    has_any = np.diff(graph.start) > 0
    best[has_any] = graph.other[order][graph.start[:-1][has_any]]
    return best


@njit(parallel=True, cache=True)
def _look_around(points, chosen, target):
    """For each chosen star: how many stars are nearer than its target, and its nearest stars."""
    rank = np.zeros(len(chosen), dtype=np.int64)
    nearest = np.empty((len(chosen), NEIGHBOURS), dtype=np.int64)
    for c in prange(len(chosen)):
        i, t = chosen[c], target[c]
        x, y, z = points[i, 0], points[i, 1], points[i, 2]
        limit = 0.0
        if t >= 0:
            limit = (points[t, 0] - x) ** 2 + (points[t, 1] - y) ** 2 + (points[t, 2] - z) ** 2
        near = np.full(NEIGHBOURS, np.inf)
        who = np.full(NEIGHBOURS, -1, dtype=np.int64)
        nearer = 0
        for j in range(len(points)):
            if j == i:
                continue
            d = (points[j, 0] - x) ** 2 + (points[j, 1] - y) ** 2 + (points[j, 2] - z) ** 2
            if d < limit:
                nearer += 1
            if d < near[-1]:
                at = NEIGHBOURS - 1
                while at > 0 and near[at - 1] > d:
                    near[at], who[at] = near[at - 1], who[at - 1]
                    at -= 1
                near[at], who[at] = d, j
        rank[c] = nearer + 1
        nearest[c] = who
    return rank, nearest


def _same_share(label: np.ndarray, chosen: np.ndarray, nearest: np.ndarray, unknown: int | None) -> float:
    own = label[chosen][:, None]
    around = label[nearest]
    counted = np.ones(around.shape, dtype=bool) if unknown is None else (own != unknown) & (around != unknown)
    return float(((own == around) & counted).sum() / max(counted.sum(), 1))


# --- the sky as a whole -------------------------------------------------------------------------------


@njit(parallel=True, cache=True)
def _has_star_within(places, points, grid: Grid, reach):
    found = np.zeros(len(places), dtype=np.bool_)
    limit = (2.0 * np.sin(reach / 2.0)) ** 2
    for p in prange(len(places)):
        x, y, z = places[p, 0], places[p, 1], places[p, 2]
        polar, turn = ring_and_turn(grid, x, y, z)
        low, high = ring_range(grid, polar, reach)
        for ring in range(low, high + 1):
            column, visits, columns = column_range(grid, ring, polar, turn, reach)
            for c in range(visits):
                if found[p]:
                    break
                cell = grid.first[ring] + (column + c) % columns
                for at in range(grid.start[cell], grid.start[cell + 1]):
                    j = grid.item[at]
                    dx, dy, dz = points[j, 0] - x, points[j, 1] - y, points[j, 2] - z
                    if dx * dx + dy * dy + dz * dz <= limit:
                        found[p] = True
                        break
    return found


def empty_sky_share(points: np.ndarray, degrees: float = 1.0) -> float:
    """Share of the sky without any star within the given angle, from 200,000 even test places."""
    reach = np.radians(degrees)
    grid = make_grid(make_bands(reach), points)
    return float(1.0 - _has_star_within(fibonacci_points(200_000), points, grid, reach).mean())


@njit(parallel=True, cache=True)
def _share_in_view(directions, points, tan_height, tan_width):
    share = np.empty(len(directions))
    for d in prange(len(directions)):
        fx, fy, fz = directions[d, 0], directions[d, 1], directions[d, 2]
        # The y axis points up in the picture.
        flat = np.sqrt(fx * fx + fz * fz)
        rx, rz = -fz / flat, fx / flat
        ux, uy, uz = -rz * fy, rz * fx - rx * fz, rx * fy
        inside = 0
        for j in range(len(points)):
            x, y, z = points[j, 0], points[j, 1], points[j, 2]
            ahead = x * fx + y * fy + z * fz
            if ahead > 0.0:
                right = abs(x * rx + z * rz)
                up = abs(x * ux + y * uy + z * uz)
                inside += (right < tan_width * ahead) & (up < tan_height * ahead)
        share[d] = inside / len(points)
    return share


def view_shares(points: np.ndarray, directions: int = 2000) -> np.ndarray:
    """Share of the stars in a 60 degree high 16:9 view, for evenly spread viewing directions."""
    tan_height = np.tan(np.radians(VIEW_HEIGHT_DEGREES / 2))
    return _share_in_view(fibonacci_points(directions), points, tan_height, tan_height * VIEW_ASPECT)


# --- report -------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Labels:
    """What is known about each star, as small integers. `country` and `institution` use 0 for unknown."""

    field: np.ndarray
    country: np.ndarray
    institution: np.ndarray


def labels_of(tables: Tables) -> Labels:
    stars = tables.stars
    country = stars["country"].rank("dense").to_numpy().astype(np.int64)
    country[(stars["country"] == "").to_numpy()] = 0
    return Labels(stars["field"].to_numpy(), country, stars["institution"].to_numpy())


def measure_closeness(
    points: np.ndarray, graph: Graph, bright: np.ndarray, seed: int = 0, sample: int = 20_000
) -> dict:
    """How close collaborators are. Ranks are medians over a random sample of stars.

    The rank of a faint star says little: most have one paper, and any layout can put its few authors
    side by side, even when the authors were shuffled.
    """
    best = closest_collaborator(graph)
    result = {
        "degrees_by_shared_papers": degrees_by_shared_papers(points, graph),
        "far_share": far_share(points, graph),
    }
    rng = np.random.default_rng(seed)
    for name, group in [("bright", bright), ("faint", ~bright)]:
        candidates = np.flatnonzero(group & (best >= 0))
        chosen = np.sort(rng.permutation(candidates)[: sample // 2])
        rank, _ = _look_around(points, chosen, best[chosen])
        result[f"rank_of_closest_collaborator_{name}"] = float(np.median(rank)) if len(rank) else None
    return result


def measure(
    points: np.ndarray,
    radius: np.ndarray,
    graph: Graph,
    bright: np.ndarray,
    labels: Labels,
    seed: int = 0,
    exhaustive: bool = True,
    sample: int = 20_000,
) -> dict:
    result = {
        "smallest_spacing": smallest_spacing(points, radius, exhaustive),
        "spacing_pairs": "all pairs" if exhaustive else "nearby pairs",
        "packed_share_bright": packed_share(points[bright], float(radius[bright][0])),
        **measure_closeness(points, graph, bright, seed, sample),
        "same_among_20_nearest": {},
        "empty_sky_share": {"all": empty_sky_share(points), "bright": empty_sky_share(points[bright])},
    }
    rng = np.random.default_rng(seed)
    chosen = np.sort(rng.permutation(len(points))[:sample])
    _, nearest = _look_around(points, chosen, np.full(len(chosen), -1))
    shuffle = rng.permutation(len(points))
    for name, label, unknown in [
        ("field", labels.field, None),
        ("country", labels.country, 0),
        ("institution", labels.institution, 0),
    ]:
        result["same_among_20_nearest"][name] = {
            "share": _same_share(label, chosen, nearest, unknown),
            "shuffled": _same_share(label[shuffle], chosen, nearest, unknown),
        }
    for name, group in [("all", points), ("bright", points[bright])]:
        share = view_shares(group)
        result[f"view_share_{name}"] = {"largest": float(share.max()), "median": float(np.median(share))}
    return result


def _text(value: float | None, style: str, unit: str = "") -> str:
    return "none" if value is None else f"{value:{style}}{unit}"


def as_table(result: dict) -> str:
    """The numbers of `measure` as a Markdown table, next to those for shuffled authors."""
    shuffled = result.get("shuffled_authors", {})
    rows = [
        (
            f"Smallest distance / sum of radii ({result['spacing_pairs']})",
            f"{result['smallest_spacing']:.6f}",
            "",
        ),
        ("Bright stars packed at the smallest distance", f"{result['packed_share_bright']:.1%}", ""),
    ]
    for name in SHARED_PAPER_GROUPS:
        values = [r["degrees_by_shared_papers"][name] for r in (result, shuffled) if r]
        rows.append((f"Median angle, shared papers: {name}", *[_text(v, ".2f", " deg") for v in values]))
    values = [r["far_share"] for r in (result, shuffled) if r]
    rows.append(("Pairs with 10+ shared papers over 10 deg apart", *[_text(v, ".1%") for v in values]))
    for name in ("bright", "faint"):
        values = [r[f"rank_of_closest_collaborator_{name}"] for r in (result, shuffled) if r]
        rows.append(
            (f"Median rank of closest collaborator, {name} stars", *[_text(v, ".0f") for v in values])
        )
    for name, value in result["same_among_20_nearest"].items():
        rows.append((f"Same {name} among 20 nearest", f"{value['share']:.1%}", f"{value['shuffled']:.1%}"))
    for name in ("all", "bright"):
        rows.append(
            (
                f"Sky without a star within 1 degree, {name} stars",
                f"{result['empty_sky_share'][name]:.1%}",
                "",
            )
        )
    for name in ("all", "bright"):
        share = result[f"view_share_{name}"]
        rows.append((f"Share of {name} stars in one view, largest", f"{share['largest']:.1%}", ""))
        rows.append((f"Share of {name} stars in one view, median", f"{share['median']:.1%}", ""))
    lines = ["| Measure | Layout | Shuffled |", "|---|---|---|"]
    lines += ["| " + " | ".join([*row, ""][:3]) + " |" for row in rows]
    return "\n".join(lines) + "\n"
