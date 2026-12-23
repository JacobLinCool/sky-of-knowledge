# Data format

The pipeline writes these files to `web/public/data/`. The web page reads them. This page is the only
agreement between the two sides: change it first, then change both sides.

All binary files are little-endian and gzip-compressed on disk (`.gz`). The page unpacks them itself. They can be
served with or without a `Content-Encoding: gzip` header.

| File | Loaded | Content |
|---|---|---|
| `manifest.json` | first | version, dates, counts, star radii, fields, venues, countries, file list |
| `stars.<hash>.bin.gz` | first | position and basic facts of every star |
| `editions.<hash>.json` | second | one entry per conference edition and paper type |
| `events.<hash>.bin.gz` | second | papers and their authors |
| `names.<hash>.txt.gz` | third | one display name per line, in star order |
| `institutions.<hash>.json` | third | institution names and countries |
| `regions.<hash>.json` | third | names for regions of the sky, not shown yet |
| `details.<hash>.bin.gz` | not yet | DBLP ids, and how many papers support the institution |

`N` is the number of stars, `P` the number of papers, `A` the number of paper-author pairs.
A star is known everywhere by its index `0..N-1`. Stars are ordered along a Hilbert curve over the
octahedral square, so that neighbours in the sky are neighbours in the file.

## manifest.json

```jsonc
{
  "format": 1,
  "dataDate": "2026-12-23",          // day the DBLP data was fetched
  "counts": { "stars": 0, "researchers": 0, "papers": 0, "authorships": 0 },
  "radius": { "bright": 0.0, "faint": 0.0 },   // straight-line radius on the unit sphere
  "fields": [{ "id": 0, "key": "nlp", "name": "NLP" }],     // also ml, vision, speech and hci
  "venues": [{ "id": 0, "key": "conf/acl", "name": "ACL", "field": 0 }],
  "countries": ["Unknown", "Taiwan"],           // index 0 is always Unknown
  "partialYears": [2026],
  "files": { "stars": "stars.ab12cd34.bin.gz" } // one entry per file above
}
```

`researchers` leaves out the one-paper stars whose identity is unresolved (flag bit 2).

Two stars `i` and `j` never have centres closer than `radius(i) + radius(j)`, measured as a straight
line between points on the unit sphere. The angular radius is `2 * asin(radius / 2)`.

## stars.bin

Arrays one after another, in this order:

| Array | Type | Meaning |
|---|---|---|
| `uLow`, `uHigh` | `u8[N]`, `u8[N]` | octahedral `u`, stored as the difference from the previous star modulo 65536, low bytes then high bytes |
| `vLow`, `vHigh` | `u8[N]`, `u8[N]` | the same for `v` |
| `flags` | `u8[N]` | bit 0: bright tier (5 or more default papers). bit 1: identity unconfirmed. bit 2: one-paper star of an unresolved name |
| `field` | `u8[N]` | main field id |
| `country` | `u8[N]` | index into `manifest.countries` |
| `instLow`, `instHigh` | `u8[N]`, `u8[N]` | index into the institution list; 0 is unknown |
| `papersLow`, `papersHigh` | `u8[N]`, `u8[N]` | number of default papers |

"Default papers" are those of the types that flash: main conference, Findings and industry.

### Octahedral coding

```
encode(x, y, z):                       # unit vector
  s = |x| + |y| + |z|;  x /= s;  y /= s
  if z < 0:  (x, y) = ((1 - |y|) * sgn(x), (1 - |x|) * sgn(y))     # sgn(0) = +1, uses the old x and y
  u = round((x * 0.5 + 0.5) * 65535);  v = round((y * 0.5 + 0.5) * 65535)

decode(u, v):
  x = u / 65535 * 2 - 1;  y = v / 65535 * 2 - 1;  z = 1 - |x| - |y|
  t = max(-z, 0);  x -= sgn(x) * t;  y -= sgn(y) * t               # sgn(0) = +1
  normalise (x, y, z)
```

`round` is half away from zero (`floor(value + 0.5)` for these non-negative values). The no-overlap rule
is checked on decoded positions.

## editions.json

An edition is a set of papers that share the same venues, paper type and dates. Columns, one value per
edition, sorted by `start`, then by name:

```jsonc
{
  "name":   ["ACL 2024"],
  "city":   ["Bangkok, Thailand"],   // "" if unknown
  "venues": [[0]],                    // venue ids; a paper can belong to two venues
  "type":   [0],                      // 0 main, 1 Findings, 2 industry, 3 demo, 4 workshop,
                                      // 5 companion or extended abstract, 6 student, 7 tutorial
  "start":  [23599],                  // first day of the event, in days since 1960-01-01
  "end":    [23604],                  // last day, inclusive
  "dated":  [1],                      // 1 real dates, 0 estimated
  "papers": [940]                     // number of papers, in the order of events.bin
}
```

Types 0, 1 and 2 are on by default.

## events.bin

Papers follow each other edition by edition, in the order of `editions.json`.

| Part | Type | Meaning |
|---|---|---|
| `authorCount` | `u8[P]` | authors per paper, capped at 255 |
| `authors` | varint stream | for each paper, its star indexes in ascending order |

For each paper, the first author is stored as the zigzag difference from the first author of the previous
paper (the first paper of the file uses 0 as previous). Each further author is stored as the plain
difference from the author before it in the same paper. Varints are LEB128: seven bits per byte, low
bits first, high bit set when more bytes follow. Author order on the paper is not kept.

### When a paper flashes

The moment of a paper is not stored. Both sides compute it from the paper's index `p` in the file:

```
hash(k)  = 32-bit integer hash below, divided by 2^32
moment   = start + hash(3p) * (end - start + 1) + 3 * (hash(3p+1) + hash(3p+2) - 1)     # in days

h(k): k = (k ^ 61) ^ (k >>> 16);  k = k * 9;  k = k ^ (k >>> 4);  k = k * 0x27d4eb2d;  k = k ^ (k >>> 15)
      (all operations modulo 2^32)
```

So papers are spread over the real days of the event, softened by at most three days on each side. All
authors of a paper share the same moment.

## names.txt, institutions.json, regions.json, details.bin

- `names.txt`: DBLP's current name without its number, so `Ada Example 0001` is written `Ada Example`.
- `institutions.json`: `{ "name": ["Unknown", ...], "country": [0, ...] }`, index 0 is unknown.
- `regions.json`: `[{ "name": "", "x": 0, "y": 0, "z": 0, "stars": 0 }]`, with a unit vector.
- `details.bin`: `u8[N]` number of papers that support the institution (capped at 255), then the DBLP ids
  such as `142/5030` as UTF-8 text, one per line. Several stars can share one id when DBLP has not
  separated people of the same name.
