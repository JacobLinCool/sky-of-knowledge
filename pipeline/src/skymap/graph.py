"""Tables from the build step, and the co-author graph made from them."""

import hashlib
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import polars as pl
from numba import njit

from skymap.config import BUILD_DIR, read_meta

LARGEST_PAPER = 50


@dataclass(frozen=True)
class Tables:
    """What `skymap build` writes. Every table is sorted by its own index, which counts from 0."""

    papers: pl.DataFrame
    authorships: pl.DataFrame
    stars: pl.DataFrame
    editions: pl.DataFrame
    institutions: pl.DataFrame
    data_date: str

    def fingerprint(self) -> str:
        """Changes when star numbers or papers change, which makes an older layout useless."""
        digest = hashlib.sha256("\n".join(self.stars["pid"]).encode())
        for column in ("paper", "star"):
            digest.update(self.authorships[column].to_numpy().tobytes())
        return digest.hexdigest()[:16]


def read_tables(folder: Path = BUILD_DIR) -> Tables:
    def table(name: str, *key: str) -> pl.DataFrame:
        return pl.read_parquet(folder / f"{name}.parquet").sort(*key)

    meta = read_meta(folder)
    tables = Tables(
        papers=table("papers", "paper"),
        authorships=table("authorships", "paper", "star").unique(maintain_order=True),
        stars=table("stars", "star"),
        editions=table("editions", "edition"),
        institutions=table("institutions", "institution"),
        data_date=meta["dataDate"],
    )
    for frame, key in [(tables.papers, "paper"), (tables.stars, "star")]:
        if not np.array_equal(frame[key].to_numpy(), np.arange(len(frame))):
            raise ValueError(f"{key} numbers must run from 0 to {len(frame) - 1} without gaps")
    return tables


@dataclass(frozen=True)
class Graph:
    """Collaborators of star `i` are entries `start[i]` to `start[i + 1]` of the other arrays."""

    start: np.ndarray
    other: np.ndarray
    weight: np.ndarray  # balanced weight, used by the layout
    credit: np.ndarray  # sum over shared papers of 1 / (authors - 1)
    shared: np.ndarray  # number of shared papers

    @property
    def stars(self) -> int:
        return len(self.start) - 1


@njit(cache=True)
def _pairs(first: np.ndarray, star: np.ndarray, n: int, largest: int) -> tuple[np.ndarray, np.ndarray]:
    total = 0
    for p in range(len(first) - 1):
        k = first[p + 1] - first[p]
        if k <= largest:
            total += k * (k - 1) // 2
    key = np.empty(total, dtype=np.int64)
    credit = np.empty(total, dtype=np.float64)
    at = 0
    for p in range(len(first) - 1):
        k = first[p + 1] - first[p]
        if k > largest:
            continue
        for a in range(first[p], first[p + 1]):
            for b in range(a + 1, first[p + 1]):
                key[at] = min(star[a], star[b]) * n + max(star[a], star[b])
                credit[at] = 1.0 / (k - 1)
                at += 1
    return key, credit


def build_graph(paper: np.ndarray, star: np.ndarray, stars: int) -> Graph:
    """Co-author graph with balanced weights.

    Each paper with k authors (2 <= k <= 50) adds 1 / (k - 1) to every pair of its authors. With W(i) the
    sum of these credits over the collaborators of star i, the balanced weight of a pair is
    credit / W(i) + credit / W(j), so a link matters most to the person who has few of them.
    """
    order = np.argsort(paper, kind="stable")
    star = star[order].astype(np.int64)
    first = np.concatenate([[0], np.cumsum(np.bincount(paper))])
    key, credit = _pairs(first, star, stars, LARGEST_PAPER)

    pair, inverse, shared = np.unique(key, return_inverse=True, return_counts=True)
    credit = np.bincount(inverse, weights=credit, minlength=len(pair))
    low, high = pair // stars, pair % stars
    total = np.bincount(low, credit, stars) + np.bincount(high, credit, stars)
    weight = credit / total[low] + credit / total[high]

    source = np.concatenate([low, high])
    order = np.lexsort((np.concatenate([high, low]), source))
    return Graph(
        start=np.concatenate([[0], np.cumsum(np.bincount(source, minlength=stars))]),
        other=np.concatenate([high, low])[order].astype(np.int32),
        weight=np.tile(weight, 2)[order].astype(np.float32),
        credit=np.tile(credit, 2)[order].astype(np.float32),
        shared=np.tile(shared, 2)[order].astype(np.int32),
    )


def graph_of(tables: Tables) -> Graph:
    pairs = tables.authorships
    return build_graph(pairs["paper"].to_numpy(), pairs["star"].to_numpy(), len(tables.stars))
