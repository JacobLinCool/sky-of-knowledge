"""Made-up build tables with the same shape as the real ones: labs inside fields, few prolific authors."""

import numpy as np
import polars as pl

from skymap.graph import Tables

FIELDS = 4
COUNTRIES = ["", "Taiwan", "Japan", "Germany", "Brazil"]


def synthetic_tables(stars: int, seed: int = 0) -> Tables:
    rng = np.random.default_rng(seed)
    papers = stars
    labs = max(FIELDS, stars // 40)
    lab_field = rng.integers(0, FIELDS, labs)
    lab_of_star = rng.integers(0, labs, stars)
    activity = rng.pareto(1.1, stars) + 0.2
    members = [np.flatnonzero(lab_of_star == lab) for lab in range(labs)]
    members = [m for m in members if len(m) > 0]
    chance = [activity[m] / activity[m].sum() for m in members]
    size = np.array([activity[m].sum() for m in members])
    same_field = {
        f: np.flatnonzero([lab_field[lab_of_star[m[0]]] == f for m in members]) for f in range(FIELDS)
    }

    paper_column, star_column = [], []
    lab_of_paper = rng.choice(len(members), papers, p=size / size.sum())
    for paper, lab in enumerate(lab_of_paper):
        wanted = 1 + rng.poisson(2.6)
        authors = set(rng.choice(members[lab], wanted, p=chance[lab]).tolist())
        if rng.random() < 0.25:
            field = lab_field[lab_of_star[members[lab][0]]]
            near = same_field[field][
                (np.searchsorted(same_field[field], lab) + rng.integers(1, 6)) % len(same_field[field])
            ]
            other = near if rng.random() < 0.8 else rng.integers(0, len(members))
            authors.update(rng.choice(members[other], 2, p=chance[other]).tolist())
        paper_column += [paper] * len(authors)
        star_column += list(authors)

    # Every star needs a paper: those left out write alone or join a paper of their lab.
    missing = np.setdiff1d(np.arange(stars), star_column)
    first_of_lab = {}
    for paper, lab in enumerate(lab_of_paper):
        first_of_lab.setdefault(lab_of_star[members[lab][0]], paper)
    for star in missing:
        paper = first_of_lab.get(lab_of_star[star]) if rng.random() < 0.95 else None
        if paper is None:
            paper = papers
            papers += 1
        paper_column.append(paper)
        star_column.append(int(star))

    editions = 24
    edition_of_paper = rng.integers(0, editions, papers)
    kind = (np.arange(editions) % 4).astype(np.uint8)
    default = kind[edition_of_paper] <= 2
    authorships = (
        pl.DataFrame(
            {"paper": paper_column, "star": star_column}, schema={"paper": pl.UInt32, "star": pl.UInt32}
        )
        .unique()
        .sort("paper", "star")
    )
    counts = np.bincount(authorships["star"], minlength=stars)
    default_counts = np.bincount(authorships["star"], weights=default[authorships["paper"]], minlength=stars)
    lab_country = rng.integers(0, len(COUNTRIES), labs)
    start = 14000 + np.sort(rng.integers(0, 9000, editions))
    return Tables(
        papers=pl.DataFrame(
            {
                "paper": np.arange(papers, dtype=np.uint32),
                "iri": [f"https://example.org/rec/{i}" for i in range(papers)],
                "title": [
                    f"Topic{lab_field[lab]} model study {lab}" for lab in rng.integers(0, labs, papers)
                ],
                "edition": edition_of_paper.astype(np.uint32),
                "default": default,
            }
        ),
        authorships=authorships,
        stars=pl.DataFrame(
            {
                "star": np.arange(stars, dtype=np.uint32),
                "pid": [f"{i % 300}/{i}" for i in range(stars)],
                "name": [f"Àda Example {i}" for i in range(stars)],
                "confirmed": rng.random(stars) < 0.95,
                "fragment": (counts == 1) & (rng.random(stars) < 0.1),
                "default_papers": default_counts.astype(np.uint32),
                "papers": counts.astype(np.uint32),
                "field": lab_field[lab_of_star].astype(np.uint8),
                "country": [COUNTRIES[c] for c in lab_country[lab_of_star]],
                "institution": (lab_of_star % 400).astype(np.uint32),
                "institution_support": rng.integers(0, 400, stars).astype(np.uint32),
            }
        ),
        editions=pl.DataFrame(
            {
                "edition": np.arange(editions, dtype=np.uint32),
                "name": [f"Meeting {i // 4}" for i in range(editions)],
                "city": ["Taipei, Taiwan" if i % 2 else "" for i in range(editions)],
                "venues": [["conf/acl"] if i % 3 else ["conf/acl", "conf/icml"] for i in range(editions)],
                "type": kind,
                "start": start.astype(np.int32),
                "end": (start + rng.integers(0, 6, editions)).astype(np.int32),
                "dated": rng.random(editions) < 0.9,
            }
        ),
        institutions=pl.DataFrame(
            {
                "institution": np.arange(400, dtype=np.uint32),
                "name": ["Unknown"] + [f"University {i}" for i in range(1, 400)],
                "country": [""] + [COUNTRIES[i % 5] for i in range(1, 400)],
            }
        ),
        data_date="2026-12-23",
    )
