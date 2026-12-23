# Development

The project has two parts that share nothing but [the data files](data-format.md):

| Folder | What it does | Tools |
| --- | --- | --- |
| `pipeline/` | makes the data files from DBLP | Python 3.13, [uv](https://docs.astral.sh/uv/), Polars, NumPy, Numba, NetworKit |
| `web/` | shows them | TypeScript, Svelte 5, WebGL2, Vite, [pnpm](https://pnpm.io), Node.js 24 |

To work on the page you only need `web/` and the finished data files: see
[Run it yourself](../README.md#run-it-yourself).

## Commands

| In `web/` | |
| --- | --- |
| `pnpm dev` | the page at http://localhost:5173, updated while you edit |
| `pnpm check` | types |
| `pnpm test` | unit tests |
| `pnpm test:e2e` | the page in a real browser. Needs an installed Chrome |
| `pnpm test:speed` | time per frame. Run it alone, because other programs disturb it |
| `pnpm build` | the finished page in `web/dist` |

| In `pipeline/` | |
| --- | --- |
| `uv sync` | installs everything, including the right Python |
| `uv run pytest` | tests, on made-up data. If you have built tables, a few well-known cases in them are checked too |
| `uv run ruff check` and `uv run ruff format` | style |
| `uv run skymap --help` | the steps from DBLP to the data files. See [Adding and correcting data](adding-data.md) |

No test needs the real data. GitHub runs all of them except `test:e2e` and `test:speed` for every push to
`main` and every pull request.

## Where things are

```
pipeline/
  config/            what a person decides: venues, dates, companies, people with two ids, names of regions
  src/skymap/
    fetch.py         asks DBLP and stores each answer
    papers.py        papers, their type and their edition        dates.py    days and cities from titles
    people.py        who is who                                  places.py   institutions and countries
    build.py         runs the three above and writes the tables  report.py   describes them for a person
    layout.py        a place for every star                      quality.py  measures the result
    labels.py        names for regions of the sky                export.py   writes the files for the page
web/
  src/sky/           the sky itself, without any page around it: data, camera, clock, filters, renderer, shaders
  src/playback/      playing, conference names, and the camera that turns by itself
  src/search/        the search, in a worker
  src/ui/            what lies over the sky
  bench.html         speed test with made-up stars, also useful on a phone: /bench.html
  tests/             unit, e2e (browser) and speed tests
scripts/             publishing
```

## Worth knowing

- **The picture depends only on the date, the filters, the pace and the camera**, never on how they were reached.
  Playing backwards, jumping and dragging the date therefore need no code of their own. Keep it that way. The one
  exception is that everything is fainter while the camera moves fast, for the reason below.
- **Both sides compute the moment of a paper from its number** and must agree on the formula in
  [the data format](data-format.md#when-a-paper-flashes).
- **A change of the data format** starts in that document, then goes into `export.py` and `web/src/sky/data.ts`. If old
  files can no longer be read, raise `format` on both sides.
- **No names of real people in git**, neither in tests nor in settings or examples. Use DBLP ids, or made-up names. A
  name that is in the history cannot be taken out again when somebody asks for it.
- **Many flashing stars can be harmful to people with photosensitive epilepsy.** After a change to flashes, glow or
  the movement of the camera, take any part of the screen of 341 by 256 pixels, and check that less than a quarter of
  its points flash more than three times within a second
  ([WCAG 2.3.1](https://www.w3.org/WAI/WCAG22/Understanding/three-flashes-or-below-threshold.html)). A fast camera
  matters as much as the flashes, because resting stars that rush past a point make it flash too. The hardest places to
  test are ACL 2026 and EMNLP 2026 at 10 seconds per year. The highest value we have measured there is 21%.
