import json

import pytest

from skymap.config import load_venues, read_meta, settings_hash

VENUES = """
[[field]]
key = "a"
name = "A"

[[venue]]
key = "conf/one"
name = "One"
field = "a"

[[venue]]
key = "conf/two"
name = "Two"
field = "{}"
"""


def test_a_field_that_is_not_listed_is_named(tmp_path):
    path = tmp_path / "venues.toml"
    path.write_text(VENUES.format("a"))
    fields, venues = load_venues(path)
    assert [(venue.key, fields[venue.field].name) for venue in venues] == [
        ("conf/one", "A"),
        ("conf/two", "A"),
    ]
    path.write_text(VENUES.format("b"))
    with pytest.raises(SystemExit, match="field of conf/two must be one of a, not b"):
        load_venues(path)


def test_a_venue_is_listed_once(tmp_path):
    path = tmp_path / "venues.toml"
    path.write_text(VENUES.format("a").replace("conf/two", "conf/one"))
    with pytest.raises(SystemExit, match="twice: conf/one"):
        load_venues(path)


def test_tables_that_are_missing_or_were_built_with_other_settings(tmp_path, monkeypatch):
    settings = tmp_path / "left_out.txt"
    monkeypatch.setattr("skymap.config.settings_hash", lambda: settings_hash([settings]))
    with pytest.raises(SystemExit, match="skymap build"):
        read_meta(tmp_path)
    (tmp_path / "meta.json").write_text(
        json.dumps({"dataDate": "2026-12-23", "settings": settings_hash([settings])})
    )
    assert read_meta(tmp_path)["dataDate"] == "2026-12-23"
    settings.write_text("1/2345\n")
    with pytest.raises(SystemExit, match="has changed"):
        read_meta(tmp_path)
