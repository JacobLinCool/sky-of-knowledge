import { upperBound, yearOfDay } from './clock.ts';
import type { Publications, Stars, Venue } from './data.ts';

/** Main conference, Findings and industry. */
export const DEFAULT_TYPES: ReadonlySet<number> = new Set([0, 1, 2]);

export interface PaperFilter {
  /** Venue ids, or null for every venue. A paper that belongs to two venues needs only one of them. */
  venues: ReadonlySet<number> | null;
  types: ReadonlySet<number>;
  /** First and last year of the event, both included. */
  years: readonly [first: number, last: number] | null;
}

export const DEFAULT_PAPER_FILTER: PaperFilter = { venues: null, types: DEFAULT_TYPES, years: null };

export interface MatchingPapers {
  /** 1 for each edition whose papers match. */
  editionMatches: Uint8Array;
  /** Number of matching papers. */
  count: number;
  /** Days since 1960-01-01, ascending. */
  moment: Float64Array;
  /** The events of matching paper `i` are `events[eventStart[i]]` up to `events[eventStart[i + 1]]`. */
  eventStart: Uint32Array;
  /** One entry per author of a matching paper: the star in the low 24 bits, the field above them. */
  events: Uint32Array;
}

export const EVENT_STAR_BITS = 24;
export const EVENT_STAR_MASK = 0xffffff;

/** Sorts the papers by moment once, so that every later filter change is a single pass. */
export class PaperIndex {
  private readonly byMoment: Uint32Array;

  constructor(
    private readonly publications: Publications,
    private readonly venues: Venue[],
  ) {
    const { count, moment } = publications.papers;
    this.byMoment = Uint32Array.from({ length: count }, (_, p) => p);
    this.byMoment.sort((a, b) => moment[a] - moment[b] || a - b);
  }

  match(filter: PaperFilter): MatchingPapers {
    const { papers } = this.publications;
    const { editionMatches, editionField } = this.matchEditions(filter);

    let count = 0;
    let eventCount = 0;
    for (let p = 0; p < papers.count; p++) {
      if (!editionMatches[papers.edition[p]]) continue;
      count++;
      eventCount += papers.start[p + 1] - papers.start[p];
    }

    const moment = new Float64Array(count);
    const eventStart = new Uint32Array(count + 1);
    const events = new Uint32Array(eventCount);
    let paperOut = 0;
    let eventOut = 0;
    for (const p of this.byMoment) {
      const edition = papers.edition[p];
      if (!editionMatches[edition]) continue;
      const field = editionField[edition] << EVENT_STAR_BITS;
      for (let i = papers.start[p]; i < papers.start[p + 1]; i++) {
        events[eventOut++] = papers.authors[i] | field;
      }
      moment[paperOut++] = papers.moment[p];
      eventStart[paperOut] = eventOut;
    }
    return { editionMatches, count, moment, eventStart, events };
  }

  private matchEditions(filter: PaperFilter) {
    const { editions } = this.publications;
    const count = editions.name.length;
    const editionMatches = new Uint8Array(count);
    const editionField = new Uint8Array(count);
    for (let e = 0; e < count; e++) {
      const venue = editions.venues[e].find((v) => !filter.venues || filter.venues.has(v));
      if (venue === undefined || !filter.types.has(editions.type[e])) continue;
      const year = yearOfDay(editions.start[e]);
      if (filter.years && (year < filter.years[0] || year > filter.years[1])) continue;
      editionMatches[e] = 1;
      editionField[e] = this.venues[venue].field;
    }
    return { editionMatches, editionField };
  }
}

/** A star is as bright as its papers of this many days: the last five years. */
const RECENT_DAYS = 5 * 365.25;
/**
 * Papers stop counting spread over this many days around that age. Otherwise everybody at a large conference
 * would turn darker at the same moment, five years later.
 */
const SPREAD_DAYS = 365;
const DAY_STEPS = 1024;
const PAPER_LIMIT = 2 ** 22;

/** How many matching papers every star has at a date, and how many are recent. Works in both directions. */
export class RunningCounts {
  readonly all: Uint16Array;
  readonly recent: Uint16Array;
  /** Number of papers at or before the current date, and of those that no longer count as recent. */
  private arrived = 0;
  private aged = 0;
  /** The papers in the order in which they stop counting as recent, and the days when they do. */
  private readonly agingOrder: Uint32Array;
  private readonly agingDay: Float64Array;

  constructor(
    starCount: number,
    private readonly matching: MatchingPapers,
  ) {
    this.all = new Uint16Array(starCount);
    this.recent = new Uint16Array(starCount);
    // The moments are spread at random within each conference, so their digits serve as a fixed random number.
    const aging = matching.moment.map((moment, paper) => {
      const day = moment + RECENT_DAYS + SPREAD_DAYS * (((moment * 997) % 1) - 0.5);
      // Day and paper in one number, because sorting plain numbers is many times faster.
      return Math.floor(day * DAY_STEPS) * PAPER_LIMIT + paper;
    });
    aging.sort();
    this.agingOrder = Uint32Array.from(aging, (value) => value % PAPER_LIMIT);
    this.agingDay = aging.map((value) => Math.floor(value / PAPER_LIMIT) / DAY_STEPS);
  }

  /** Moves to a date and calls `onChange` for every star whose counts changed, with repeats. */
  moveTo(day: number, onChange?: (star: number) => void): void {
    const arrived = upperBound(this.matching.moment, day);
    const aged = upperBound(this.agingDay, day);
    this.pass(this.arrived, arrived, null, onChange);
    this.pass(this.aged, aged, this.agingOrder, onChange);
    this.arrived = arrived;
    this.aged = aged;
  }

  /** Papers `from` up to `to` arrive, or stop being recent if an order is given. The reverse if `to` is lower. */
  private pass(from: number, to: number, order: Uint32Array | null, onChange?: (star: number) => void): void {
    const { eventStart, events } = this.matching;
    const step = to > from ? 1 : -1;
    for (let k = Math.min(from, to); k < Math.max(from, to); k++) {
      const paper = order ? order[k] : k;
      for (let i = eventStart[paper]; i < eventStart[paper + 1]; i++) {
        const star = events[i] & EVENT_STAR_MASK;
        if (order) {
          this.recent[star] -= step;
        } else {
          this.recent[star] += step;
          this.all[star] += step;
        }
        onChange?.(star);
      }
    }
  }
}

export interface PeopleGroup {
  /** Index into the country list, or into the institution list. Exactly one is set. */
  country?: number;
  institution?: number;
}

export interface PeopleFilter {
  /** Up to five groups, each shown in its own colour. Empty means that nobody is singled out. */
  groups: readonly PeopleGroup[];
  /** Stars with fewer default papers are dimmed. */
  minPapers: number;
}

export const DEFAULT_PEOPLE_FILTER: PeopleFilter = { groups: [], minPapers: 1 };
export const MAX_PEOPLE_GROUPS = 5;

/** How a star is shown: dimmed, as usual, or highlighted. Group `k` is `STANCE_GROUP + k`. */
export const STANCE_DIM = 0;
export const STANCE_NORMAL = 1;
export const STANCE_GROUP = 2;

export function matchPeople(stars: Stars, filter: PeopleFilter): Uint8Array {
  if (filter.groups.length > MAX_PEOPLE_GROUPS) {
    throw new Error(`At most ${MAX_PEOPLE_GROUPS} groups can be highlighted`);
  }
  const stance = new Uint8Array(stars.count).fill(filter.groups.length ? STANCE_DIM : STANCE_NORMAL);
  // Backwards, so that a star in several groups takes the first of them.
  for (let g = filter.groups.length - 1; g >= 0; g--) {
    const { country, institution } = filter.groups[g];
    const values = institution === undefined ? stars.country : stars.institution;
    const wanted = institution ?? country;
    for (let i = 0; i < stars.count; i++) {
      if (values[i] === wanted) stance[i] = STANCE_GROUP + g;
    }
  }
  if (filter.minPapers > 1) {
    for (let i = 0; i < stars.count; i++) {
      if (stars.papers[i] < filter.minPapers) stance[i] = STANCE_DIM;
    }
  }
  return stance;
}
