from synthetic import synthetic_tables

from skymap.dates import from_days
from skymap.report import editions_of


def test_the_editions_of_one_venue():
    tables = synthetic_tables(500)
    lines = editions_of("conf/icml", tables.papers, tables.editions).splitlines()[2:]
    own = [row for row in tables.editions.rows(named=True) if "conf/icml" in row["venues"]]
    assert len(lines) == len(own) < tables.editions.height
    assert all(str(from_days(row["start"])) in line for row, line in zip(own, lines, strict=True))
    papers = tables.papers.filter(tables.papers["edition"].is_in([row["edition"] for row in own])).height
    assert sum(int(line.split("|")[-2]) for line in lines) == papers
