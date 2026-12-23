"""Folders, the venue list and helpers shared by the import steps."""

import hashlib
import json
import tomllib
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

import polars as pl

ROOT = Path(__file__).resolve().parents[2]
CONFIG_DIR = ROOT / "config"
RAW_DIR = ROOT / "data" / "raw"
BUILD_DIR = ROOT / "data" / "build"
# People who asked to be left out. A list of them in public would tell everybody, so git ignores this file.
LEFT_OUT = ROOT / "data" / "left_out.txt"
# What a person can change between two builds.
SETTINGS = [
    CONFIG_DIR / "venues.toml",
    CONFIG_DIR / "date_overrides.toml",
    CONFIG_DIR / "companies.toml",
    CONFIG_DIR / "same_people.toml",
    LEFT_OUT,
]

DBLP = "https://dblp.org/"


@dataclass(frozen=True)
class Field:
    key: str
    name: str


@dataclass(frozen=True)
class Venue:
    key: str
    name: str
    field: int
    workshop_is_main: bool = False
    page_numbers: bool = False


def load_venues(path: Path = CONFIG_DIR / "venues.toml") -> tuple[list[Field], list[Venue]]:
    data = tomllib.loads(path.read_text())
    fields = [Field(**entry) for entry in data["field"]]
    order = {field.key: index for index, field in enumerate(fields)}
    for entry in data["venue"]:
        if entry.get("field") not in order:
            raise SystemExit(
                f"{path.name}: the field of {entry.get('key')} must be one of {', '.join(order)}, "
                f"not {entry.get('field')}"
            )
    venues = [Venue(**{**entry, "field": order[entry["field"]]}) for entry in data["venue"]]
    keys = [venue.key for venue in venues]
    if twice := sorted({key for key in keys if keys.count(key) > 1}):
        raise SystemExit(f"{path.name} lists a venue twice: {', '.join(twice)}")
    return fields, venues


def field_of_venue(venues: list[Venue]) -> dict[str, int]:
    return {venue.key: venue.field for venue in venues}


def settings_hash(files: Iterable[Path] = SETTINGS) -> str:
    """Another value after every change of a settings file. A missing file counts as an empty one."""
    contents = (path.read_bytes() if path.exists() else b"" for path in files)
    return hashlib.sha256(b"".join(hashlib.sha256(content).digest() for content in contents)).hexdigest()[:16]


def read_meta(folder: Path = BUILD_DIR) -> dict:
    """What the build noted about its tables. Stops if there are none or the settings have changed since."""
    path = folder / "meta.json"
    if not path.exists():
        raise SystemExit("No built tables. Run: uv run skymap build")
    meta = json.loads(path.read_text())
    if meta.get("settings") != settings_hash():
        raise SystemExit("A file in config/ or left_out.txt has changed. Run: uv run skymap build")
    return meta


def read_raw(path: Path) -> pl.DataFrame:
    """Read a stored response. All columns are text and an empty value is null."""
    return pl.read_csv(path, infer_schema=False)


def latest_raw() -> Path:
    folders = sorted(path for path in RAW_DIR.glob("????-??-??") if path.is_dir())
    if not folders:
        raise SystemExit("No raw data. Run: uv run skymap fetch")
    return folders[-1]
