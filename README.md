<div align="center">

# Sky of Knowledge

**A night sky in which every star is a researcher.**<br />
People who write papers together are close together, and a star flashes when one of its papers appears at a conference.

[**Open the sky →**](https://jacoblincool.github.io/sky-of-knowledge/)

[![Site](https://github.com/JacobLinCool/sky-of-knowledge/actions/workflows/site.yml/badge.svg)](https://github.com/JacobLinCool/sky-of-knowledge/actions/workflows/site.yml)
[![Code: MIT](https://img.shields.io/badge/code-MIT-blue)](LICENSE)
[![Data: DBLP, CC0](https://img.shields.io/badge/data-DBLP%2C%20CC0-blue)](https://dblp.org)

<a href="https://jacoblincool.github.io/sky-of-knowledge/"><img src="docs/images/sky.jpg" alt="A dark sky full of small coloured stars in June 2024. NAACL makes stars in the upper half glow yellow, and CVPR makes others below glow orange. A timeline runs along the bottom." /></a>

</div>

Open the page, and a quarter of a century of research passes by. Whole communities light up together when their
conference comes round, and quiet parts of the sky slowly fill with stars. The sky covers the main conferences on
natural language processing, machine learning, computer vision, speech and audio, and human–computer interaction.

## What you see

| In the sky | Meaning |
| --- | --- |
| A star | One researcher |
| Stars close together | Mostly people who write papers together or share a co-author. No star ever covers another one |
| A flash | A paper at a conference. All of its authors flash together, in the colour of the conference's field |
| The colour of a star | The field in which the person publishes most |
| The brightness of a star | How many papers the person had at these conferences in the five years before the date on the screen. It says nothing about their quality |

At first you see everybody with five papers or more. Zoom in, and all the others appear.

## What you can do

- **Look around.** Drag the sky, and zoom with the wheel or two fingers.
- **Meet a star.** Click it to see the name, the institution and the number of papers. Lines lead to the people who
  wrote most with this person.
- **Travel in time.** Play in both directions, drag the date along the timeline, or go from one conference to the
  next. A year takes 20 seconds unless you choose another pace. The page starts in 2000, because there are few papers
  before. The years since 1965 are there too.
- **Follow the action.** The camera turns to the busiest places by itself until you take over.
- **Search** for a person, an institution, a country or region, or a conference. Small typing errors are fine. An
  institution or a country lights up as a group.
- **Share a moment.** Add a date to the address, and the seconds for a year if you like (10, 20, 40 or 80), such as
  [`?date=2024-12-01&speed=40`](https://jacoblincool.github.io/sky-of-knowledge/?date=2024-12-01&speed=40).

Keys: <kbd>space</kbd> plays and pauses, <kbd>←</kbd> and <kbd>→</kbd> go to the previous and next conference, and
<kbd>/</kbd> starts a search.

> [!NOTE]
> Many small stars flash on this page. If your system is set to reduce motion, the page starts paused at a recent
> conference, the camera does not turn by itself, and the flashes are slower and fainter.

## The papers

All papers come from [DBLP](https://dblp.org), the open bibliography of computer science.

| Field | Colour | Conferences |
| --- | --- | --- |
| Natural language processing | yellow | ACL, EMNLP, NAACL, EACL, AACL, IJCNLP, COLING, CoNLL, LREC |
| Machine learning | pale blue | NeurIPS, ICML, ICLR, AISTATS, UAI, COLT |
| Computer vision | orange | CVPR, ICCV, ECCV, WACV, BMVC, ACCV, 3DV |
| Speech and audio | green | ICASSP, Interspeech, Eurospeech, ASRU, SLT, WASPAA, ISMIR, Odyssey, SSW, DCASE, ISCSLP |
| Human–computer interaction | purple | CHI, UIST, CSCW, DIS, IUI, UbiComp, IMWUT, PACMHCI, ASSETS, TEI, MobileHCI, HRI |

IMWUT and PACMHCI are journals. Their papers are presented at conferences such as UbiComp and CSCW.

| Data of 23 December 2026 | |
| --- | --- |
| Researchers | 372,620 |
| Papers | 393,833, of which 344,634 flash. The others are workshop papers, demos, extended abstracts and the like |
| Years | 1965 to 2026, the last one not yet complete |

## How it works

```mermaid
flowchart LR
  dblp[(DBLP)] -->|fetch| raw[Raw tables]
  raw -->|build| tables[Papers, people,<br/>institutions]
  tables -->|layout| places[One place<br/>for every star]
  places -->|export| files[Data files]
  files --> page[Web page]
```

A Python pipeline downloads the papers, separates people who share a name, and gives every star one fixed place on a
sphere. The page draws the sky with WebGL2 and needs no server of its own.
[How it works](docs/how-it-works.md) explains each step, how well it does, and where it goes wrong.

## Run it yourself

You need [Node.js](https://nodejs.org) 24 and [pnpm](https://pnpm.io).

```sh
git clone https://github.com/JacobLinCool/sky-of-knowledge.git
cd sky-of-knowledge/web
pnpm install

# The data is kept outside git.
mkdir -p public/data
curl -L https://github.com/JacobLinCool/sky-of-knowledge/releases/download/data/sky-data.tar |
  tar -x -f - -C public/data

pnpm dev
```

To make the data yourself, see [Adding and correcting data](docs/adding-data.md).

## Documents

| Document | What it is for |
| --- | --- |
| [How it works](docs/how-it-works.md) | What the sky shows, how it is made, and its limits |
| [Adding and correcting data](docs/adding-data.md) | New papers, conferences and fields, corrections, and leaving people out |
| [Development](docs/development.md) | Set-up, commands, tests, and where things are |
| [Deployment](docs/deployment.md) | Publishing the page and the data |
| [Data format](docs/data-format.md) | The files between the pipeline and the page |

## Corrections

The sky is built from DBLP, so mistakes in names and papers are best [corrected there](https://dblp.org/faq/). They
reach the sky with the next update.

For anything else, [open an issue](https://github.com/JacobLinCool/sky-of-knowledge/issues). You can also ask there to
be left out of the sky. The address of your DBLP page is enough, and you need not give a reason. Your star, your name
and your links to other people then disappear with the next update of the data. Issues are public. When your star is
gone, the issue can be deleted too.

## Related work

- O. Aichholzer, H. A. Akitaya, A. Brötzner, P. Kramer, C. Rieck and F. Stock,
  ["Visualizing" the CG Community](https://doi.org/10.4230/LIPIcs.SoCG.2026.97), SoCG 2026. An interactive map of the
  people of computational geometry, also made from DBLP.
- C. Schulz, [Visualizing spreading phenomena on complex networks](https://arxiv.org/abs/1807.01390), 2018. A way to
  draw very large networks, tried on scientists who work together. Its first step places them on a sphere.

## Licence

The code is under the [MIT licence](LICENSE). The data comes from [DBLP](https://dblp.org), which publishes it under
[CC0](https://creativecommons.org/publicdomain/zero/1.0/).
