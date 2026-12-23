# How it works

The sky should answer one question at a glance: who works with whom, and when. Everything on this page follows from
two choices. A person has one fixed place, so that the eye can learn the sky. And time is shown by light alone, so
that a conference looks like what it is: many people doing something at the same moment.

The numbers on this page belong to the data of 23 December 2026.

## 1. Papers

All papers come from the SPARQL service of [DBLP](https://dblp.org). The list of venues and their fields is in
[`pipeline/config/venues.toml`](../pipeline/config/venues.toml).

- **What counts.** Main papers, industry papers and Findings (a second series of reviewed papers at some language
  conferences) flash and count for the brightness. Extended abstracts, demos, workshop papers, student papers and
  tutorials are in the data files, but do not flash. About one star in eight has only such papers. It stays very
  faint. The type is read from the title of the proceedings and, for some HCI conferences, from the page numbers.
- **The field belongs to the conference, not to the paper.** A paper about language at NeurIPS counts as machine
  learning.
- **Dates.** The days and the city of a conference are read from the title of its proceedings. Where titles are
  incomplete or wrong, `date_overrides.toml` has the right days with their source. For two volumes of the 1960s, only
  the year or the month is known. One journal issue of 2026 belongs to a conference that is still to come, so its
  papers are spread over the year.
- **Two journals.** IMWUT and PACMHCI are included, because UbiComp and CSCW publish their papers there. PACMHCI also
  carries papers of CHI PLAY, EICS, ETRA, GROUP, ISS and MobileHCI. The first five of these are in the sky with those
  papers only. The papers of a journal issue flash on the days of the conference to which the issue belongs.

## 2. People

DBLP gives most people a page of their own. Papers that it cannot assign stay on a page that several people of the
same name share. The pipeline groups the papers on such a page: first by the people whom DBLP has already told
apart, then by ORCID, then by shared co-authors. A group that fits a person whom DBLP knows is added to that person's
star. Every other group becomes a star of its own. About one star in seven is of this kind, most of them with a single
paper. The page says so when you click such a star. The number of researchers in the README leaves out these single
papers, so it is lower than the number of stars.

The rule prefers to leave one person in two stars over putting two people into one. We test it by hiding what DBLP
knows and comparing afterwards:

| Check | Result |
| --- | --- |
| Two papers that the rule puts together are by one person (ORCIDs hidden) | 99.0% |
| Two papers by one person are put together (ORCIDs hidden) | 77.0% |
| A paper of a known person that the rule gives to somebody goes to the right one | 99.2% |
| A paper of a known person is given to nobody | 11% |

The first two checks can only use papers that carry an ORCID. On these shared pages that is about one entry in twelve,
nearly all from 2018 or later. How well the rule works for older papers is not known.

**Institution and country** come from the institutions that DBLP links to a person's papers. The one on most papers
is shown, so it can be an earlier one. The country is that of the institution, not of the person. Large companies with
labs in many countries never decide it. Among people with five papers or more of any type, 95% have an institution and
88% a country or region.

## 3. Places

`skymap layout` gives every star one place on the sphere, for all years.

1. Every star starts at a random place and moves again and again to the middle of its collaborators.
2. Collaborators pull each other closer, while random stars push each other apart.
3. Pairs of stars trade places when this brings collaborators closer.
4. The stars enter the sky one after the other. If a place is taken, the star moves aside.
5. Stars of the same size trade places once more.

Step 4 is the reason why no star covers another one: each star keeps a small circle around it free. The circle is
larger for people with five or more papers that flash. The glow of a flash may reach over a neighbour, the star itself
never does.

People who have never written with each other can still be neighbours, and somebody who works with two distant groups
can only be next to one of them. To see what the layout achieves, we compare it with chance. For the distances, the same
steps are run on a copy of the data in which the authors were shuffled. For the nearest stars, the fields, countries and
institutions were shuffled among the stars. Stars without a known country or institution do not count there. A dash
means that there are no such pairs.

| Measure | Sky | Shuffled |
| --- | --- | --- |
| Distance between two people with one shared paper, median | 1.24° | 33.55° |
| Distance between two people with ten or more shared papers, median | 0.69° | – |
| Of the 20 nearest stars, those with the same field | 67% | 20% |
| Of the 20 nearest stars, those from the same country or region | 62% | 14% |
| Of the 20 nearest stars, those with the same institution | 26% | 0.3% |
| Pairs with ten or more shared papers that are more than 10° apart | 15% | – |

For comparison, the usual view is 60° high.

## 4. Time and light

- **The clock.** Every year takes the same time on the screen. Within a year, days with many papers pass more slowly
  than quiet ones. Otherwise a large conference would be over in a fraction of a second.
- **The moment of a paper.** The conference days are real. Within them, and up to three days before and after, the
  papers are spread at random, always in the same way. **The order of the papers of one conference therefore means
  nothing.**
- **Brightness** follows the number of papers in the five years before the date on the screen, so the sky shows who is
  active at the time, not who has the longest list. A star stays faintly visible after its last paper.
- **The camera** looks about half a minute ahead and turns to where most flashes will be. Now and then it travels to a
  field that has been out of view for long. Even so it misses much. Choose a conference to go there.
- **A fast camera makes everything fainter.** Otherwise so many stars would rush past the same point of the screen that
  the point itself would flash, which can be harmful to people with photosensitive epilepsy.

## Limits

- **It shows papers at selected conferences, not careers.** Other journals, arXiv and all other conferences are missing.
  A dark star can belong to a very active person.
- **DBLP is not complete.** The proceedings of recent conferences often arrive months later. The last year is
  therefore marked as incomplete. Some conferences are missing for single years, such as CoNLL 2024 and 2025 and SSW
  2025, and some series begin late, such as ASRU in 2007.
- **Some people are two stars, and a few stars are two people**, as described above.
- **Some institutions and countries are wrong**, because DBLP finds them by comparing words. For about a quarter of the
  people with an institution, it rests on a single paper.
- **A few workshop papers count as main papers**, because older proceedings of CVPR and ICCV do not separate them.
- **Tested on few devices.** The page was developed with Chrome on a Mac. Speed on phones, and other browsers, have
  not been measured.
