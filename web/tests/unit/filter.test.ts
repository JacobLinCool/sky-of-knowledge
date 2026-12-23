import { describe, expect, test } from 'vitest';
import {
  DEFAULT_PAPER_FILTER,
  EVENT_STAR_BITS,
  EVENT_STAR_MASK,
  matchPeople,
  PaperIndex,
  RunningCounts,
  type MatchingPapers,
  type PaperFilter,
} from '../../src/sky/filter.ts';
import { activeSlice, USUAL_FLASH } from '../../src/sky/flash.ts';
import { createSyntheticSky } from '../../src/sky/synthetic.ts';
import { blankStars, DAY_2024, editionsOf, skyOf } from './helpers.ts';

const SKY = skyOf(
  editionsOf([
    { venues: [0], start: DAY_2024 - 200, end: DAY_2024 - 198, papers: 1 },
    { venues: [0], start: DAY_2024 + 10, end: DAY_2024 + 12, papers: 2 },
    { venues: [1], start: DAY_2024 + 11, end: DAY_2024 + 13, papers: 1 },
    { venues: [0], type: 4, start: DAY_2024 + 13, end: DAY_2024 + 13, papers: 1 },
    { venues: [0, 1], start: DAY_2024 + 60, end: DAY_2024 + 61, papers: 1 },
  ]),
  [[0, 1], [1, 2], [0], [3], [4], [0, 3]],
  5,
);
const index = new PaperIndex(SKY, SKY.manifest.venues);
const match = (change: Partial<PaperFilter>) => index.match({ ...DEFAULT_PAPER_FILTER, ...change });
const starsOf = (matching: MatchingPapers) =>
  Array.from({ length: matching.count }, (_, i) =>
    [...matching.events.slice(matching.eventStart[i], matching.eventStart[i + 1])].map(
      (event) => event & EVENT_STAR_MASK,
    ),
  );

describe('paper filter', () => {
  test('leaves out workshops by default and sorts by moment', () => {
    const matching = match({});
    expect(matching.count).toBe(5);
    expect([...matching.editionMatches]).toEqual([1, 1, 1, 0, 1]);
    expect([...matching.moment]).toEqual([...matching.moment].sort((a, b) => a - b));
    expect(starsOf(matching).flat()).not.toContain(4);
  });

  test('keeps the authors of a paper together', () => {
    const lists = starsOf(match({})).map((stars) => stars.join());
    expect(lists.sort()).toEqual(['0', '0,1', '0,3', '1,2', '3']);
  });

  test('filters by venue, and colours a shared paper by the venue that was asked for', () => {
    const matching = match({ venues: new Set([1]) });
    expect(starsOf(matching)).toEqual([[3], [0, 3]]);
    expect([...matching.events].map((event) => event >>> EVENT_STAR_BITS)).toEqual([1, 1, 1]);
    const nlp = match({ venues: new Set([0]) });
    expect(new Set([...nlp.events].map((event) => event >>> EVENT_STAR_BITS))).toEqual(new Set([0]));
  });

  test('filters by type and by year', () => {
    expect(starsOf(match({ types: new Set([4]) }))).toEqual([[4]]);
    expect(starsOf(match({ years: [2023, 2023] }))).toEqual([[0, 1]]);
    expect(match({ years: [2024, 2024] }).count).toBe(4);
    expect(match({ venues: new Set() }).count).toBe(0);
  });
});

describe('running counts', () => {
  test('counts papers at or before the date', () => {
    const matching = match({});
    const counts = new RunningCounts(5, matching);
    counts.moveTo(matching.moment[0] - 1e-6);
    expect([...counts.all]).toEqual([0, 0, 0, 0, 0]);
    counts.moveTo(matching.moment[0]);
    expect([...counts.all]).toEqual([1, 1, 0, 0, 0]);
    counts.moveTo(DAY_2024 + 365);
    expect([...counts.all]).toEqual([3, 2, 1, 2, 0]);
    expect([...counts.recent]).toEqual([3, 2, 1, 2, 0]);
  });

  test('papers stop counting as recent after about five years, and still count among all', () => {
    const matching = match({});
    const counts = new RunningCounts(5, matching);
    counts.moveTo(matching.moment[0] + 4.4 * 365.25);
    expect([...counts.recent]).toEqual([3, 2, 1, 2, 0]);
    counts.moveTo(matching.moment.at(-1)! + 5.6 * 365.25);
    expect([...counts.recent]).toEqual([0, 0, 0, 0, 0]);
    expect([...counts.all]).toEqual([3, 2, 1, 2, 0]);
  });

  test('the papers of one conference do not all stop counting at once', () => {
    const sky = skyOf(
      editionsOf([{ venues: [0], start: DAY_2024, end: DAY_2024 + 4, papers: 600 }]),
      Array.from({ length: 600 }, (_, star) => [star]),
      600,
    );
    const counts = new RunningCounts(600, new PaperIndex(sky, sky.manifest.venues).match(DEFAULT_PAPER_FILTER));
    const recentAfter = (years: number) => {
      counts.moveTo(DAY_2024 + years * 365.25);
      return counts.recent.reduce((sum, count) => sum + count, 0);
    };
    for (let month = 0, before = 600; month < 13; month++) {
      const now = recentAfter(4.5 + month / 12);
      expect(before - now).toBeLessThan(75);
      before = now;
    }
    expect(recentAfter(5.6)).toBe(0);
  });

  test('gives the same counts forwards, backwards and after a jump', () => {
    const sky = createSyntheticSky({ stars: 3000, authorships: 11_000, seed: 3 });
    const matching = new PaperIndex(sky, sky.manifest.venues).match(DEFAULT_PAPER_FILTER);
    const direct = (day: number) => {
      const fresh = new RunningCounts(sky.stars.count, matching);
      fresh.moveTo(day);
      return fresh;
    };
    const wandering = new RunningCounts(sky.stars.count, matching);
    const last: number[] = Array.from({ length: sky.stars.count }, () => 0);
    const [first, end] = [matching.moment[0], matching.moment.at(-1)!];
    for (const share of [0.2, 0.9, 0.5, 0.51, 0.1, 1, 0]) {
      const day = first + share * (end - first);
      wandering.moveTo(day, (star) => (last[star] = wandering.recent[star]));
      expect(wandering.recent).toEqual(direct(day).recent);
      expect(wandering.all).toEqual(direct(day).all);
      expect(last).toEqual([...wandering.recent]);
    }
  });

  test('reports exactly the stars that changed', () => {
    const matching = match({});
    const counts = new RunningCounts(5, matching);
    counts.moveTo(DAY_2024 + 365);
    const changed: number[] = [];
    counts.moveTo(matching.moment[3], (star) => changed.push(star));
    expect(changed).toEqual(starsOf(matching)[4]);
  });
});

describe('active slice', () => {
  // Papers at positions 10, 20, 20, 30 with 1, 2, 1 and 3 authors, at one second per unit.
  const matching = {
    eventStart: Uint32Array.of(0, 1, 3, 4, 7),
    count: 4,
  } as MatchingPapers;
  const positions = Float64Array.of(10, 20, 20, 30);
  const slice = (now: number, speed = 1) => activeSlice(matching, positions, now, speed, USUAL_FLASH);

  test('holds the papers whose flash is rising or fading', () => {
    expect(slice(20)).toEqual({ first: 1, count: 3 });
    expect(slice(19.95)).toEqual({ first: 1, count: 3 });
    expect(slice(19.85).count).toBe(0);
    expect(slice(20.79)).toEqual({ first: 1, count: 3 });
    expect(slice(20.81).count).toBe(0);
    expect(slice(30.4)).toEqual({ first: 4, count: 3 });
  });

  test('covers more of the calendar when playing faster', () => {
    expect(slice(20.5, 0.05)).toEqual({ first: 0, count: 4 });
  });

  test('is empty outside the data', () => {
    expect(slice(-100).count).toBe(0);
    expect(slice(100).count).toBe(0);
  });
});

describe('people filter', () => {
  const stars = blankStars(5);
  stars.country.set([1, 2, 1, 0, 2]);
  stars.institution.set([7, 7, 8, 0, 9]);
  stars.papers.set([1, 6, 12, 3, 0]);

  test('shows everyone as usual without groups', () => {
    expect([...matchPeople(stars, { groups: [], minPapers: 1 })]).toEqual([1, 1, 1, 1, 1]);
  });

  test('highlights groups in order and dims the others', () => {
    const groups = [{ country: 1 }, { institution: 7 }];
    expect([...matchPeople(stars, { groups, minPapers: 1 })]).toEqual([2, 3, 2, 0, 0]);
  });

  test('dims people with too few papers', () => {
    expect([...matchPeople(stars, { groups: [], minPapers: 5 })]).toEqual([0, 1, 1, 0, 0]);
    expect([...matchPeople(stars, { groups: [{ country: 1 }], minPapers: 5 })]).toEqual([0, 0, 2, 0, 0]);
  });
});
