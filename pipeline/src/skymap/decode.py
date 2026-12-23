"""Reads the exported files back, the way the web page does. Follows docs/data-format.md."""

import gzip
import json
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from skymap.sphere import decode


@dataclass(frozen=True)
class Sky:
    manifest: dict
    u: np.ndarray
    v: np.ndarray
    flags: np.ndarray
    field: np.ndarray
    country: np.ndarray
    institution: np.ndarray
    default_papers: np.ndarray
    editions: dict[str, list]
    author_start: np.ndarray  # authors of paper p are author[author_start[p]:author_start[p + 1]]
    author: np.ndarray
    names: list[str]
    institutions: dict[str, list]
    regions: list[dict]
    institution_support: np.ndarray
    pids: list[str]

    @property
    def points(self) -> np.ndarray:
        return decode(self.u, self.v)

    @property
    def bright(self) -> np.ndarray:
        return (self.flags & 1) == 1

    @property
    def radius(self) -> np.ndarray:
        sizes = self.manifest["radius"]
        return np.where(self.bright, sizes["bright"], sizes["faint"])


def read_varints(data: bytes) -> np.ndarray:
    raw = np.frombuffer(data, dtype=np.uint8)
    last = raw < 128
    number = np.concatenate([[0], np.cumsum(last)[:-1]])
    first = np.flatnonzero(np.concatenate([[True], last[:-1]]))
    place = np.arange(len(raw)) - first[number]
    values = np.zeros(int(last.sum()), dtype=np.int64)
    np.add.at(values, number, (raw & 127).astype(np.int64) << (7 * place))
    return values


def _authors(count: np.ndarray, stream: np.ndarray) -> np.ndarray:
    first = np.concatenate([[0], np.cumsum(count)[:-1]])
    zigzag = stream[first]
    first_author = np.cumsum((zigzag >> 1) ^ -(zigzag & 1))
    step = stream.copy()
    step[first] = 0
    along = np.cumsum(step)
    return np.repeat(first_author - along[first], count) + along


def read_sky(folder: Path) -> Sky:
    manifest = json.loads((folder / "manifest.json").read_text())

    def text(name: str) -> str:
        return (folder / manifest["files"][name]).read_text()

    def unpacked(name: str) -> bytes:
        return gzip.decompress((folder / manifest["files"][name]).read_bytes())

    stars, papers = manifest["counts"]["stars"], manifest["counts"]["papers"]
    column = np.frombuffer(unpacked("stars"), dtype=np.uint8).reshape(11, stars).astype(np.int64)
    pair = lambda low: column[low] | column[low + 1] << 8  # noqa: E731
    events = unpacked("events")
    count = np.frombuffer(events[:papers], dtype=np.uint8).astype(np.int64)
    details = unpacked("details")
    return Sky(
        manifest=manifest,
        u=(np.cumsum(pair(0)) & 65535).astype(np.uint16),
        v=(np.cumsum(pair(2)) & 65535).astype(np.uint16),
        flags=column[4],
        field=column[5],
        country=column[6],
        institution=pair(7),
        default_papers=pair(9),
        editions=json.loads(text("editions")),
        author_start=np.concatenate([[0], np.cumsum(count)]),
        author=_authors(count, read_varints(events[papers:])),
        names=unpacked("names").decode().split("\n"),
        institutions=json.loads(text("institutions")),
        regions=json.loads(text("regions")),
        institution_support=np.frombuffer(details[:stars], dtype=np.uint8),
        pids=details[stars:].decode().split("\n"),
    )


def scramble(k: np.ndarray) -> np.ndarray:
    """The 32-bit integer hash `h` of the data format."""
    k = np.asarray(k, dtype=np.uint32)
    with np.errstate(over="ignore"):
        k = (k ^ np.uint32(61)) ^ (k >> np.uint32(16))
        k = k * np.uint32(9)
        k = k ^ (k >> np.uint32(4))
        k = k * np.uint32(0x27D4EB2D)
        return k ^ (k >> np.uint32(15))


def paper_moments(editions: dict[str, list]) -> np.ndarray:
    """When each paper flashes, in days since 1960-01-01."""
    papers = np.asarray(editions["papers"])
    start = np.repeat(np.asarray(editions["start"], dtype=np.float64), papers)
    days = np.repeat(np.asarray(editions["end"]) - np.asarray(editions["start"]) + 1, papers)
    p = np.arange(len(start))
    chance = [scramble(3 * p + extra) / 2.0**32 for extra in range(3)]
    return start + chance[0] * days + 3.0 * (chance[1] + chance[2] - 1.0)
