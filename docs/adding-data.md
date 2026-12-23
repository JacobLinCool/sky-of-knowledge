# Adding and correcting data

Everything in the sky comes from [DBLP](https://dblp.org) and from five small files of decisions in
[`pipeline/config`](../pipeline/config). To change the sky, change one of these files or ask DBLP again, then run the
same five steps.

You need not do all of this yourself. To suggest a conference or a correction,
[open an issue](https://github.com/JacobLinCool/sky-of-knowledge/issues), or send a pull request that changes only the
files in `pipeline/config`. The rest of this page is for whoever makes and publishes the data.

| I want to | Go to |
| --- | --- |
| add the newest papers | [Update the papers](#update-the-papers) |
| add a conference | [Add a conference](#add-a-conference) |
| add a field | [Add a field](#add-a-field) |
| correct a date, a city, an institution or a person | [Correct a mistake](#correct-a-mistake) |
| take somebody out of the sky | [Leave a person out](#leave-a-person-out) |

## The five steps

Install [uv](https://docs.astral.sh/uv/) once. It brings the right Python with it. Then, in `pipeline/`:

| Step | What it does | Time |
| --- | --- | --- |
| `uv run skymap fetch` | asks DBLP and stores the answers in `data/raw/<date>/` | about an hour for everything |
| `uv run skymap build` | turns the newest answers into papers, people and institutions in `data/build/` | a minute |
| `uv run skymap report` | describes the result in `data/build/report.md`, for you to read | seconds |
| `uv run skymap layout` | gives every star its place, in `data/layouts/` | four minutes |
| `uv run skymap export` | writes the files for the page into `web/public/data/` | a minute |

**A correction starts at `build`.** It needs no new `fetch`, but it does need the answers in `data/raw`. They are not in
the release, so on a new computer you have to run `fetch` once.

The steps after `build` stop with a message if you have changed a file that `build` reads, and `export` stops if the
layout belongs to other tables. They do not notice a newer `fetch`. After that, run `build` yourself.

Then look at the page with `pnpm dev` in `web/`, and [publish the data](deployment.md#publish-new-data).

Some things to know:

- **DBLP is a free public service.** `fetch` asks one question at a time, with ten seconds between them. Leave it that
  way. If DBLP refuses, `fetch` waits, tries again and in the end stops. Wait an hour, and continue with
  `uv run skymap fetch --date <date>`. Answers that are already stored are not asked for again.
- **A volume** is one book of proceedings at DBLP. **An edition** is one conference in one year, such as ACL 2024, and
  can have several volumes.
- **`layout` starts from nothing each time.** The same tables always give the same sky, but after a change of the
  tables a person can be in a different part of it.

## Update the papers

```sh
cd pipeline
uv run skymap fetch     # a new folder with the date of today
uv run skymap build
uv run skymap report
```

Read `data/build/report.md` before you go on. These parts tell you whether something needs your attention:

| Part of the report | What to look for |
| --- | --- |
| Comparison with the last checked tables | Numbers should grow a little. A number that falls, or a jump, has a reason that you should know |
| Papers by venue | No venue has lost its papers. The last year is the one you expect |
| Volumes without exact days, Editions without a city | New conferences here need an entry in `date_overrides.toml` |
| Dates and cities to check | Conferences of a single day, or with many days, are often a mistake in the title |
| Volumes switched off by default | A main conference in this list needs an entry under `[volume_types]` in `venues.toml` |
| Institutions to check | New lines near the top. Large institutions with mostly foreign co-authors may be a wrong link |

After corrections, run `build` and `report` again. When you are content:

```sh
uv run pytest           # also checks some well-known cases in your tables
uv run skymap layout
uv run skymap export
```

Finally, bring the numbers up to date: `CHECKED` in `pipeline/src/skymap/report.py`, the table of numbers in the
[README](../README.md#the-papers), and the ones in [How it works](how-it-works.md), which come from the report and from
what `layout` prints. The page itself takes its numbers from the data.

## Add a conference

The example is SIGDIAL, a conference on spoken dialogue that is not in the sky.

**1. Find its key.** Open the conference at DBLP. The address is `https://dblp.org/db/conf/sigdial/`, so the key is
`conf/sigdial`. Journals begin with `journals/`.

**2. Add it to `config/venues.toml`**, below the other conferences of its field:

```toml
[[venue]]
key = "conf/sigdial"
name = "SIGDIAL"
field = "nlp"
```

**3. Ask DBLP for the rest.** Name the newest folder in your `data/raw`, and `fetch` asks only what is missing: seven
questions in this example, in less than two minutes. Without such a folder, run `fetch` with no date. It then asks for
everything.

```sh
uv run skymap fetch --date 2026-12-23
uv run skymap build
uv run skymap report --venue conf/sigdial
```

`build` may warn that a few authors get no star, because DBLP has changed their ids since the folder was made. If
they are many, fetch everything into a new folder.

**4. Check each year of the conference.** The last command prints a table of them. For SIGDIAL it showed three
problems:

- *The first nine years were marked as workshops*, because their titles say "Workshop". For a conference with that
  word in its official name, add `workshop_is_main = true` to its entry. For single years, name the volumes under
  `[volume_types]` instead.
- *The city of 2001 was "Saturday"*, and that of 2002 was "Thursday". Both also had only their first day. The titles
  have an unusual order.
- *2010 lasted a single day*, because its title says "24-15 September".

Years with a wrong day or city need an entry in `date_overrides.toml`, as described [below](#dates-and-cities).

Compare the number of papers of some years with the pages at DBLP. If the volumes also hold demos or short reports,
`page_numbers = true` and `[short_reports]` can tell them apart. The file explains both.

**5. Finish.** Run `layout` and `export`, add the conference to the table in the [README](../README.md#the-papers),
and look at the page. Search for the conference, and watch one of its years.

## Add a field

1. Add a `[[field]]` with a `key` and a `name` to `config/venues.toml`. The order there is the order on the page.
2. Give it at least one conference, [as above](#add-a-conference).
3. Give it a colour in `FIELD_COLOURS` in [`web/src/sky/palette.ts`](../web/src/sky/palette.ts). Small stars of all
   fields must be easy to tell apart, also for people who see red and green alike. Avoid strong red, which is the most
   dangerous colour for people with photosensitive epilepsy.
4. If the name is short for something, add the long form to `LONG_NAMES` in
   [`web/src/ui/About.svelte`](../web/src/ui/About.svelte).

A conference belongs to one field. A field with far fewer papers than the others is hard to see in the sky.

## Correct a mistake

First ask whether the mistake is in DBLP. If it is, [tell DBLP](https://dblp.org/faq/). The correction then helps
everybody, and arrives here with the next update. The files below are for what DBLP cannot or does not record.

**Give the reason for every entry in a comment**, best with the source. The next person has to be able to check it.
Use DBLP ids, and write no names of people into these files.

### Dates and cities

In `config/date_overrides.toml`. The key of a volume is the end of its address at DBLP: `conf/sigdial/2001` for
`https://dblp.org/rec/conf/sigdial/2001`.

```toml
[[volume]]  # the title prints the weekday before the date
keys = ["conf/sigdial/2001"]
start = 2001-09-01
end = 2001-09-02
city = "Aalborg, Denmark"
```

If the volume has an entry already, add to that one. `name` gives an edition another name, and `[city_names]` at the end
of the file brings different spellings of a city together. Use `[[conference]]` instead of `[[volume]]` for the days of
a whole conference whose papers appear in a journal.

### Institutions and countries

In `config/companies.toml`. The id is the end of the address at DBLP, such as `11/711` for
`https://dblp.org/inst/11/711`. Each part of the file begins with an explanation. The most useful ones are:

| Part | For |
| --- | --- |
| `company` | a company with labs in several countries, which must not decide the country of its people |
| `[names]` | another name to show |
| `[home_country]` | an institution whose country is missing or wrong |
| `[read_as]` | links that nearly always mean another institution |

### One person with two stars

In `config/same_people.toml`, if the person has two ids at DBLP. The file says how sure you have to be. When in doubt,
leave the stars apart: two people in one star are worse than one person in two.

If the page says that DBLP does not know who wrote the papers of a star, only DBLP can put this right.

### Names of regions

The page does not show these names yet. They are only in the data files.

`export` suggests a name for each large region of the sky and writes it to `config/region_names.toml`. Fill in `name`
to replace a suggestion, and run `export` again. After an update, your names stay with the regions that resemble the
old ones most. Names that fit no region any more are kept at the end of the file.

## Leave a person out

Somebody who does not want to be in the sky need not give a reason.

1. Write the address of their DBLP page, or only its id, on a line of its own in `pipeline/data/left_out.txt`. Create
   the file if there is none. Anything after `#` is a comment.
2. Run `build`, and read what it says about the entry. The person may have more stars, from papers that DBLP has not
   assigned. `build` tells you when other stars with the same name remain.
3. Run `layout`, `export`, and [publish the data](deployment.md#publish-new-data).
4. Delete the issue in which the person asked, if there is one. A closed issue still tells everybody.

The star, the name and the links to other people are gone from the data files. The papers still flash for the other
authors. A paper with no other author is left out as well.

`left_out.txt` is not in git, because it would tell everybody who has asked. **Keep a private copy of it**: without
the file, the next update brings these people back.

## Before you publish

- [ ] `uv run pytest` passes, and you have read the report.
- [ ] `config/` holds no names of people, and each new entry has its reason.
- [ ] The page starts, plays, and finds a person, an institution and a new conference.
- [ ] The README shows the present conferences and numbers.
- [ ] Changes in `config/` are committed. The data goes to the release with `scripts/publish-data.sh`, never into git.
