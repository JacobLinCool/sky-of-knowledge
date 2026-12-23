/**
 * A made-up sky with the size and the habits of the real one, for speed tests and for the browser tests.
 * The same options always give the same sky.
 */

import { decodeOctahedral, encodeOctahedral } from './codec.ts';
import { dayFromDate } from './clock.ts';
import {
  FLAG_BRIGHT,
  schedulePapers,
  type Editions,
  type Manifest,
  type SkyData,
  type Stars,
} from './data.ts';
import { normalise, type Vec3 } from './vec.ts';

export interface SyntheticOptions {
  stars: number;
  authorships: number;
  seed: number;
}

export const FULL_SIZE: SyntheticOptions = { stars: 345_000, authorships: 1_250_000, seed: 1 };

/** The direction with the most stars. A 60 degree view towards it holds about half of the sky's stars. */
export const BUSIEST_DIRECTION: Vec3 = [0, 0, -1];
/** The edition with about 34,000 authorships over six days. */
export const BURST_EDITION = 'Burst 2025';
const BURST_AUTHORSHIPS = 34_000;

const FIRST_YEAR = 2000;
const LAST_YEAR = 2025;
const BRIGHT_FROM_PAPERS = 5;
/** Sum of squared straight-line radii, as in the pipeline. */
const TOTAL_SQUARED_RADIUS = 0.6;
const RADIUS_RATIO = 0.27 / 0.12;

/** `place` is the centre of the field's region in the dense part. */
const FIELDS = [
  { key: 'nlp', name: 'NLP', place: [-0.42, 0.16] },
  { key: 'ml', name: 'Machine Learning', place: [0.06, 0.1] },
  { key: 'speech', name: 'Speech & Audio', place: [-0.2, -0.36] },
  { key: 'hci', name: 'HCI', place: [0.6, -0.12] },
] as const;
const VENUES_PER_FIELD = 6;

export function createSyntheticSky(options: SyntheticOptions = FULL_SIZE): SkyData {
  const random = seededRandom(options.seed);
  const people = createPeople(options, random);
  const publications = createPublications(people, options, random);
  const { stars, radius, order } = placeStars(people, publications.defaultPapers, random);

  // Star indexes follow the Hilbert curve in the real files, so give the authors their final numbers.
  const { authors, start } = publications;
  const newIndex = new Uint32Array(options.stars);
  order.forEach((person, star) => (newIndex[person] = star));
  for (let i = 0; i < authors.length; i++) authors[i] = newIndex[authors[i]];
  for (let p = 0; p + 1 < start.length; p++) authors.subarray(start[p], start[p + 1]).sort();

  const count = start.length - 1;
  const manifest: Manifest = {
    format: 1,
    dataDate: '2026-01-01',
    counts: {
      stars: options.stars,
      researchers: options.stars,
      papers: count,
      authorships: authors.length,
    },
    radius,
    fields: FIELDS.map(({ key, name }, id) => ({ id, key, name })),
    venues: FIELDS.flatMap(({ key }, field) =>
      Array.from({ length: VENUES_PER_FIELD }, (_, k) => ({
        id: field * VENUES_PER_FIELD + k,
        key: `synthetic/${key}${k}`,
        name: `${key.toUpperCase()} ${k + 1}`,
        field,
      })),
    ),
    countries: Array.from({ length: COUNTRY_COUNT }, (_, i) => (i ? `Country ${i}` : 'Unknown')),
    partialYears: [],
    files: { stars: '', editions: '', events: '', names: '', institutions: '', regions: '', details: '' },
  };
  return {
    manifest,
    stars,
    editions: publications.editions,
    papers: { count, start, authors, ...schedulePapers(publications.editions, count) },
  };
}

const COUNTRY_COUNT = 40;
const PEOPLE_PER_LAB = 60;
/** Share of the labs in the dense part around BUSIEST_DIRECTION. */
const DENSE_SHARE = 0.44;
/** Half the width and height of the dense part, about a 60 degree view of a laptop screen. */
const DENSE_HALF_SIZE = [0.77, 0.52] as const;
/** The other labs form this many clusters all over the sky. */
const CLUSTERS = 60;

interface People {
  count: number;
  lab: Uint32Array;
  labs: Lab[];
  /** A first position for each person, before the stars are pushed apart. */
  position: Float64Array;
}

interface Lab {
  field: number;
  country: number;
  firstYear: number;
}

/** Groups of about 60 people who mostly write with each other and sit next to each other in the sky. */
function createPeople({ stars }: SyntheticOptions, random: () => number): People {
  const labCount = Math.max(4, Math.round(stars / PEOPLE_PER_LAB));
  const lab = Uint32Array.from({ length: stars }, (_, i) => Math.floor((i * labCount) / stars));
  const position = new Float64Array(3 * stars);
  const labs: Lab[] = [];
  const addLab = (field: number) =>
    labs.push({
      field,
      country: Math.floor(COUNTRY_COUNT * random() ** 2.5),
      // More and more labs start as the years go by.
      firstYear: FIRST_YEAR + Math.floor((LAST_YEAR - FIRST_YEAR - 1) * Math.sqrt(random())),
    });

  // Stars fill more than half of the dense part, so it only works when they start evenly spread.
  const denseCount = Math.round(labCount * DENSE_SHARE);
  const [halfWidth, halfHeight] = DENSE_HALF_SIZE;
  const rows = Math.ceil(Math.sqrt((denseCount * halfHeight) / halfWidth));
  const columns = Math.ceil(denseCount / rows);
  let person = 0;
  for (let l = 0; l < denseCount; l++) {
    const left = (l % columns) / columns;
    const bottom = Math.floor(l / columns) / rows;
    addLab(nearestField(halfWidth * (2 * left - 1), halfHeight * (2 * bottom - 1), random));
    for (let seat = 0; person < stars && lab[person] === l; seat++, person++) {
      // An additive sequence covers the lab's rectangle evenly for any number of people.
      const x = left + ((0.7548776662 * seat + 0.1 * random()) % 1) / columns;
      const y = bottom + ((0.5698402909 * seat + 0.1 * random()) % 1) / rows;
      // Two shears bend the straight edges and leave every area as it is.
      const bentX = halfWidth * (2 * x - 1) + 0.06 * Math.sin(9 * y + 1) + 0.03 * Math.sin(23 * y);
      const bentY = halfHeight * (2 * y - 1) + 0.05 * Math.sin(8 * bentX) + 0.025 * Math.sin(21 * bentX + 2);
      position.set(fromEqualAreaPlane(bentX, bentY), 3 * person);
    }
  }

  const clusters = Array.from({ length: CLUSTERS }, () => ({
    centre: randomDirection(random),
    field: Math.floor(random() * FIELDS.length),
    spread: 0.09 + 0.12 * random(),
  }));
  for (let l = denseCount; l < labCount; l++) {
    const cluster = clusters[l % CLUSTERS];
    const centre = jitter(cluster.centre, cluster.spread, random);
    const spread = 0.012 + 0.012 * random();
    addLab(cluster.field);
    for (; person < stars && lab[person] === l; person++) {
      position.set(jitter(centre, spread, random), 3 * person);
    }
  }
  return { count: stars, lab, labs, position };
}

/** Lambert's projection around -z, backwards. Equal areas of the plane give equal areas of the sky. */
function fromEqualAreaPlane(x: number, y: number): Vec3 {
  const squared = x * x + y * y;
  const k = Math.sqrt(1 - squared / 4);
  return [x * k, y * k, squared / 2 - 1];
}

/** The regions of the fields have soft borders. */
function nearestField(x: number, y: number, random: () => number): number {
  const distances = FIELDS.map(
    ({ place }) => Math.hypot(x - place[0], y - place[1]) + 0.07 * gaussian(random),
  );
  return distances.indexOf(Math.min(...distances));
}

function jitter(centre: Vec3, spread: number, random: () => number): Vec3 {
  return normalise([
    centre[0] + spread * gaussian(random),
    centre[1] + spread * gaussian(random),
    centre[2] + spread * gaussian(random),
  ]);
}

interface SyntheticPublications {
  editions: Editions;
  start: Uint32Array;
  authors: Uint32Array;
  defaultPapers: Uint16Array;
}

function createPublications(
  people: People,
  { authorships }: SyntheticOptions,
  random: () => number,
): SyntheticPublications {
  const { editions, field, weight } = createEditions(random);
  // Some places are lost below, because nobody can be on the same paper twice.
  const papersOfPerson = drawPaperCounts(people.count, 1.26 * authorships, random);

  // Shuffle each lab's places on papers, then cut the row into papers of three to seven authors.
  const paperAuthors: number[][] = [];
  const paperEdition: number[] = [];
  const editionsOfField = FIELDS.map((_, f) => cumulativeEditions(editions, field, weight, f));
  let person = 0;
  for (let l = 0; l < people.labs.length; l++) {
    const places: number[] = [];
    for (; person < people.count && people.lab[person] === l; person++) {
      for (let k = 0; k < papersOfPerson[person]; k++) places.push(person);
    }
    shuffle(places, random);
    const choices = editionsOfField[people.labs[l].field];
    for (let at = 0; at < places.length; ) {
      const size = 3 + Math.floor(random() * 5);
      const authors = [...new Set(places.slice(at, at + size))];
      at += size;
      paperAuthors.push(authors);
      paperEdition.push(chooseEdition(choices, people.labs[l].firstYear, random));
    }
  }

  // The file lists papers edition by edition.
  const order = Array.from(paperEdition.keys()).sort((a, b) => paperEdition[a] - paperEdition[b] || a - b);
  const total = paperAuthors.reduce((sum, a) => sum + a.length, 0);
  const start = new Uint32Array(order.length + 1);
  const authors = new Uint32Array(total);
  const defaultPapers = new Uint16Array(people.count);
  order.forEach((paper, p) => {
    const edition = paperEdition[paper];
    editions.papers[edition]++;
    authors.set(paperAuthors[paper], start[p]);
    start[p + 1] = start[p] + paperAuthors[paper].length;
    if (editions.type[edition] <= 2) for (const a of paperAuthors[paper]) defaultPapers[a]++;
  });
  return { editions, start, authors, defaultPapers };
}

/** Most people have one paper and a few have hundreds, as on DBLP. */
function drawPaperCounts(people: number, authorships: number, random: () => number): Uint16Array {
  const shape = 1.25;
  const most = 200;
  const raw = Float64Array.from({ length: people }, () => Math.min(most, random() ** (-1 / shape)));
  // Raise the busy people until the total fits, and leave the many single papers alone.
  let low = 0.5;
  let high = 3;
  const totalAt = (stretch: number) => {
    let sum = 0;
    for (const r of raw) sum += Math.floor(1 + (r - 1) * stretch);
    return sum;
  };
  for (let i = 0; i < 30; i++) {
    const middle = (low + high) / 2;
    if (totalAt(middle) < authorships) low = middle;
    else high = middle;
  }
  return Uint16Array.from(raw, (r) => Math.floor(1 + (r - 1) * low));
}

function createEditions(random: () => number) {
  const rows: { name: string; venue: number; type: number; start: number; days: number; weight: number }[] = [];
  let ordinary = 0;
  for (let year = FIRST_YEAR; year <= LAST_YEAR; year++) {
    const growth = ((year - FIRST_YEAR + 4) / 30) ** 2;
    for (let venue = 0; venue < FIELDS.length * VENUES_PER_FIELD; venue++) {
      const rank = venue % VENUES_PER_FIELD;
      const weight = (growth * (0.7 + 0.6 * random())) / (1 + rank);
      const start = dayFromDate(year, 1, 1) + Math.floor(30 + ((venue * 67) % 300) + 6 * random());
      const name = `${FIELDS[Math.floor(venue / VENUES_PER_FIELD)].key.toUpperCase()} ${rank + 1} ${year}`;
      rows.push({ name, venue, type: 0, start, days: 3 + Math.floor(4 * random()), weight });
      ordinary += weight;
      if (rank < 2) {
        const side = { name: `${name} Workshops`, venue, type: 4, start: start + 4, days: 2 };
        rows.push({ ...side, weight: weight * 0.12 });
        ordinary += weight * 0.12;
      }
    }
  }
  const burstVenue = 1 * VENUES_PER_FIELD;
  rows.push({
    name: BURST_EDITION,
    venue: burstVenue,
    type: 0,
    start: dayFromDate(LAST_YEAR, 12, 2),
    days: 6,
    weight: NaN,
  });
  rows.sort((a, b) => a.start - b.start || (a.name < b.name ? -1 : 1));
  const editions: Editions = {
    name: rows.map((r) => r.name),
    city: rows.map(() => ''),
    venues: rows.map((r) => [r.venue]),
    type: rows.map((r) => r.type),
    start: rows.map((r) => r.start),
    end: rows.map((r) => r.start + r.days - 1),
    dated: rows.map(() => 1),
    papers: rows.map(() => 0),
  };
  const share = ordinary / FULL_SIZE.authorships;
  return {
    editions,
    field: rows.map((r) => Math.floor(r.venue / VENUES_PER_FIELD)),
    // The burst has a fixed share of all authorships, whatever the size of the sky. Labs that start late
    // choose among fewer editions, which favours it, so its weight is smaller than its share.
    weight: rows.map((r) => (Number.isNaN(r.weight) ? 0.71 * BURST_AUTHORSHIPS * share : r.weight)),
  };
}

interface EditionChoices {
  edition: number[];
  cumulative: number[];
  /** The place of the first edition of each year in `edition`. */
  firstOfYear: Map<number, number>;
}

function cumulativeEditions(editions: Editions, field: number[], weight: number[], wanted: number): EditionChoices {
  const choices: EditionChoices = { edition: [], cumulative: [0], firstOfYear: new Map() };
  for (let e = 0; e < field.length; e++) {
    if (field[e] !== wanted) continue;
    const year = Math.floor(2000 + (editions.start[e] - dayFromDate(2000)) / 365.25);
    if (!choices.firstOfYear.has(year)) choices.firstOfYear.set(year, choices.edition.length);
    choices.edition.push(e);
    choices.cumulative.push(choices.cumulative.at(-1)! + weight[e]);
  }
  return choices;
}

function chooseEdition(choices: EditionChoices, fromYear: number, random: () => number): number {
  const { edition, cumulative, firstOfYear } = choices;
  const from = cumulative[firstOfYear.get(fromYear) ?? 0];
  const target = from + random() * (cumulative.at(-1)! - from);
  let low = 0;
  let high = edition.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >>> 1;
    if (cumulative[middle] <= target) low = middle;
    else high = middle - 1;
  }
  return edition[low];
}

interface Placement {
  stars: Stars;
  radius: { bright: number; faint: number };
  /** The person behind each star. */
  order: number[];
}

function placeStars(people: People, defaultPapers: Uint16Array, random: () => number): Placement {
  const { count } = people;
  const isBright = Uint8Array.from(defaultPapers, (n) => (n >= BRIGHT_FROM_PAPERS ? 1 : 0));
  const brightCount = isBright.reduce((sum, b) => sum + b, 0);
  const faintSquared =
    TOTAL_SQUARED_RADIUS / (brightCount * RADIUS_RATIO ** 2 + (count - brightCount));
  const faint = Math.sqrt(faintSquared);
  const radius = { faint, bright: faint * RADIUS_RATIO };

  const radii = Float64Array.from(isBright, (b) => (b ? radius.bright : radius.faint));
  const uv = separate(people.position, radii, random);

  const order = Array.from(hilbertOrder(uv));
  const stars: Stars = {
    count,
    position: new Float32Array(3 * count),
    flags: new Uint8Array(count),
    field: new Uint8Array(count),
    country: new Uint8Array(count),
    institution: new Uint16Array(count),
    papers: new Uint16Array(count),
  };
  order.forEach((person, star) => {
    const lab = people.labs[people.lab[person]];
    decodeOctahedral(uv[2 * person], uv[2 * person + 1], stars.position, 3 * star);
    stars.flags[star] = isBright[person] ? FLAG_BRIGHT : 0;
    stars.field[star] = lab.field;
    stars.country[star] = lab.country;
    stars.institution[star] = 1 + people.lab[person];
    stars.papers[star] = defaultPapers[person];
  });
  return { stars, radius, order };
}

/**
 * Pushes stars apart until almost none touch, rounds them to the file format, and moves the rest to a
 * free place nearby. Returns the octahedral (u, v) of each star.
 */
function separate(position: Float64Array, radii: Float64Array, random: () => number): Uint16Array {
  const count = radii.length;
  const largest = radii.reduce((a, b) => Math.max(a, b), 0);
  relax(position, radii, 2.8 * largest);

  const uv = new Uint16Array(2 * count);
  const round = (i: number) => {
    uv.set(encodeOctahedral(position[3 * i], position[3 * i + 1], position[3 * i + 2]), 2 * i);
    decodeOctahedral(uv[2 * i], uv[2 * i + 1], position, 3 * i);
  };
  for (let i = 0; i < count; i++) round(i);

  const grid = new SphereGrid(position, 2.1 * largest);
  const moved: number[] = [];
  const isFree = (i: number) => {
    const at = position.subarray(3 * i, 3 * i + 3);
    const touches = (j: number, squared: number) => j !== i && squared < (radii[i] + radii[j]) ** 2;
    // The grid does not know the new places of moved stars, so compare with each of them.
    return !grid.someNear(at[0], at[1], at[2], touches) && !moved.some((j) => touches(j, squaredDistance(position, i, j)));
  };
  const touching = grid.closePairs((i, j) => radii[i] + radii[j]);
  for (let k = 0; k < touching.length; k += 2) {
    const [a, b] = [touching[k], touching[k + 1]];
    const mover = radii[a] < radii[b] ? a : b;
    if (isFree(mover)) continue;
    const home = position.slice(3 * mover, 3 * mover + 3);
    let reach = 2 * largest;
    do {
      const place = normalise([
        home[0] + reach * gaussian(random),
        home[1] + reach * gaussian(random),
        home[2] + reach * gaussian(random),
      ]);
      position.set(place, 3 * mover);
      round(mover);
      reach *= 1.03;
    } while (!isFree(mover));
    moved.push(mover);
  }
  return uv;
}

/** Repeatedly moves touching stars away from each other. Momentum lets crowded places empty quickly. */
function relax(position: Float64Array, radii: Float64Array, cellSize: number): void {
  const rounds = 12;
  const stepsPerRound = 10;
  const roundsWithMomentum = 6;
  // Absorbs most of the rounding to 16 bits, which moves a star by up to 0.000065.
  const margin = 0.00008;
  const previous = position.slice();
  const movement = new Float64Array(position.length);
  for (let round = 0; round < rounds; round++) {
    // Pairs that are close enough to meet during this round.
    const pairs = new SphereGrid(position, cellSize).closePairs((i, j) => (radii[i] + radii[j]) * 1.25);
    const momentum = 0.8 * Math.max(0, 1 - round / roundsWithMomentum);
    for (let step = 0; step < stepsPerRound; step++) {
      pushApart(position, radii, pairs, margin);
      for (let i = 0; i < position.length; i++) {
        position[i] += momentum * movement[i];
        movement[i] = position[i] - previous[i];
        previous[i] = position[i];
      }
      for (let i = 0; i < position.length; i += 3) {
        const k = 1 / Math.hypot(position[i], position[i + 1], position[i + 2]);
        position[i] *= k;
        position[i + 1] *= k;
        position[i + 2] *= k;
      }
    }
  }
}

function pushApart(position: Float64Array, radii: Float64Array, pairs: Uint32Array, margin: number): void {
  for (let k = 0; k < pairs.length; k += 2) {
    const i = 3 * pairs[k];
    const j = 3 * pairs[k + 1];
    const wanted = radii[pairs[k]] + radii[pairs[k + 1]] + margin;
    const dx = position[j] - position[i];
    const dy = position[j + 1] - position[i + 1];
    const dz = position[j + 2] - position[i + 2];
    const squared = dx * dx + dy * dy + dz * dz;
    if (squared >= wanted * wanted) continue;
    const distance = Math.sqrt(squared) || 1e-9;
    const push = (0.55 * (wanted - distance)) / distance;
    position[i] -= dx * push;
    position[i + 1] -= dy * push;
    position[i + 2] -= dz * push;
    position[j] += dx * push;
    position[j + 1] += dy * push;
    position[j + 2] += dz * push;
  }
}

/**
 * Finds near neighbours on the unit sphere. The sphere is cut into rows of equal height and each row into
 * columns of about the same width, so that the neighbours of a star lie in three short runs of `members`.
 */
class SphereGrid {
  private readonly rows: number;
  private readonly columns: Uint32Array;
  /** Index of the first cell of each row. */
  private readonly rowStart: Uint32Array;
  private readonly cellStart: Uint32Array;
  private readonly members: Uint32Array;

  constructor(
    private readonly position: Float64Array,
    private readonly cellSize: number,
  ) {
    const count = position.length / 3;
    this.rows = Math.ceil(Math.PI / cellSize);
    this.columns = new Uint32Array(this.rows);
    this.rowStart = new Uint32Array(this.rows + 1);
    for (let row = 0; row < this.rows; row++) {
      const middle = Math.sin((row + 0.5) * cellSize);
      this.columns[row] = Math.max(1, Math.floor((2 * Math.PI * middle) / cellSize));
      this.rowStart[row + 1] = this.rowStart[row] + this.columns[row];
    }

    const cellOf = Uint32Array.from({ length: count }, (_, i) => this.cellOf(i));
    this.cellStart = new Uint32Array(this.rowStart[this.rows] + 1);
    for (const cell of cellOf) this.cellStart[cell + 1]++;
    for (let c = 1; c < this.cellStart.length; c++) this.cellStart[c] += this.cellStart[c - 1];
    const next = this.cellStart.slice();
    this.members = new Uint32Array(count);
    for (let i = 0; i < count; i++) this.members[next[cellOf[i]]++] = i;
  }

  /** Flat list of i, j for all pairs closer than `limit(i, j)`, which may not exceed the cell size. */
  closePairs(limit: (i: number, j: number) => number): Uint32Array {
    const { position } = this;
    let pairs = new Uint32Array(position.length * 2);
    let length = 0;
    for (let i = 0; i < position.length / 3; i++) {
      this.someNear(position[3 * i], position[3 * i + 1], position[3 * i + 2], (j, squared) => {
        if (j <= i || squared >= limit(i, j) ** 2) return false;
        if (length === pairs.length) {
          const longer = new Uint32Array(2 * length);
          longer.set(pairs);
          pairs = longer;
        }
        pairs[length++] = i;
        pairs[length++] = j;
        return false;
      });
    }
    return pairs.slice(0, length);
  }

  /** Calls `visit` with each star that may be within one cell size, until it returns true. */
  someNear(
    x: number,
    y: number,
    z: number,
    visit: (star: number, squaredDistance: number) => boolean,
  ): boolean {
    const { position, cellSize } = this;
    const row = this.rowAt(z);
    const turn = Math.atan2(y, x) / (2 * Math.PI) + 0.5;
    for (let r = Math.max(0, row - 1); r <= Math.min(this.rows - 1, row + 1); r++) {
      const columns = this.columns[r];
      const narrowest = Math.min(Math.sin(r * cellSize), Math.sin(Math.min((r + 1) * cellSize, Math.PI)));
      const reach = (1.1 * cellSize) / (2 * Math.PI * Math.max(narrowest, 1e-9));
      const span = Math.min(columns - 1, Math.floor((turn + reach) * columns) - Math.floor((turn - reach) * columns));
      let column = Math.floor((turn - reach) * columns);
      for (let k = 0; k <= span; k++, column++) {
        const cell = this.rowStart[r] + (((column % columns) + columns) % columns);
        for (let m = this.cellStart[cell]; m < this.cellStart[cell + 1]; m++) {
          const j = this.members[m];
          const dx = position[3 * j] - x;
          const dy = position[3 * j + 1] - y;
          const dz = position[3 * j + 2] - z;
          if (visit(j, dx * dx + dy * dy + dz * dz)) return true;
        }
      }
    }
    return false;
  }

  private rowAt(z: number): number {
    return Math.min(this.rows - 1, Math.floor(Math.acos(Math.min(1, Math.max(-1, z))) / this.cellSize));
  }

  private cellOf(i: number): number {
    const row = this.rowAt(this.position[3 * i + 2]);
    const turn = Math.atan2(this.position[3 * i + 1], this.position[3 * i]) / (2 * Math.PI) + 0.5;
    return this.rowStart[row] + (Math.floor(turn * this.columns[row]) % this.columns[row]);
  }
}

function squaredDistance(p: Float64Array, i: number, j: number): number {
  const dx = p[3 * i] - p[3 * j];
  const dy = p[3 * i + 1] - p[3 * j + 1];
  const dz = p[3 * i + 2] - p[3 * j + 2];
  return dx * dx + dy * dy + dz * dz;
}

function hilbertOrder(uv: Uint16Array): Uint32Array {
  const count = uv.length / 2;
  const keys = Float64Array.from({ length: count }, (_, i) => hilbertIndex(uv[2 * i], uv[2 * i + 1]));
  return Uint32Array.from({ length: count }, (_, i) => i).sort((a, b) => keys[a] - keys[b] || a - b);
}

function hilbertIndex(u: number, v: number): number {
  let index = 0;
  for (let side = 32768; side >= 1; side /= 2) {
    const right = u & side ? 1 : 0;
    const up = v & side ? 1 : 0;
    index = index * 4 + ((3 * right) ^ up);
    if (!up) {
      if (right) {
        u = 65535 - u;
        v = 65535 - v;
      }
      [u, v] = [v, u];
    }
  }
  return index;
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(random: () => number): number {
  return Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
}

function randomDirection(random: () => number): Vec3 {
  const z = 2 * random() - 1;
  const angle = 2 * Math.PI * random();
  const ring = Math.sqrt(1 - z * z);
  return [ring * Math.cos(angle), ring * Math.sin(angle), z];
}

function shuffle(values: number[], random: () => number): void {
  for (let i = values.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [values[i], values[j]] = [values[j], values[i]];
  }
}
