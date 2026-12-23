import { describe, expect, test } from 'vitest';
import { captionOfGoal, listConferences, MAX_LANES, scheduleCaptions, spanOf } from '../../src/playback/conferences.ts';
import { Clock, dayFromDate } from '../../src/sky/clock.ts';
import { schedulePapers } from '../../src/sky/data.ts';
import { editionsOf, manifestFor } from './helpers.ts';

const { venues } = manifestFor(0);
const august = dayFromDate(2024, 8, 11);

function conferencesOf(rows: { name: string; start: number; days?: number; papers: number; venue?: number }[]) {
  const editions = editionsOf(
    rows.map(({ start, days = 5, papers, venue = 0 }) => ({ venues: [venue], start, end: start + days, papers })),
  );
  editions.name = rows.map((r) => r.name);
  const { moment } = schedulePapers(editions, rows.reduce((sum, r) => sum + r.papers, 0));
  return {
    editions,
    list: (matches = rows.map(() => 1)) => listConferences(editions, venues, matches),
    clock: new Clock(moment, 2023, 2025),
  };
}

describe('listConferences', () => {
  const { list } = conferencesOf([
    { name: 'ICML 2024', start: august - 20, papers: 50, venue: 1 },
    { name: 'ACL 2024', start: august, papers: 90 },
    { name: 'ACL 2024 Findings', start: august, papers: 80 },
    { name: 'ACL 2024 Industry', start: august + 1, days: 6, papers: 10 },
  ]);

  test('joins the volumes of one conference', () => {
    expect(list().map((c) => [c.name, c.papers, c.field, c.editions])).toEqual([
      ['ICML 2024', 50, 1, [0]],
      ['ACL 2024', 180, 0, [1, 2, 3]],
    ]);
    expect(list()[1]).toMatchObject({ start: august, end: august + 7 });
  });

  test('leaves out what the filter leaves out', () => {
    expect(list([0, 0, 1, 0]).map((c) => [c.name, c.papers])).toEqual([['ACL 2024', 80]]);
  });
});

describe('scheduleCaptions', () => {
  const crowd = conferencesOf(
    Array.from({ length: 40 }, (_, i) => ({ name: `C${i} 2024`, start: august + 4 * i, papers: 10 + ((7 * i) % 40) })),
  );

  test.each([10, 20, 40, 80])('keeps every name long enough and never two on one line, at %i seconds a year', (speed) => {
    const captions = scheduleCaptions(crowd.list(), crowd.clock, speed);
    expect(captions.length).toBeGreaterThan(3);
    for (const { from, to, lane } of captions) {
      expect((to - from) * speed).toBeGreaterThan(1.5 - 1e-6);
      expect(lane).toBeLessThan(MAX_LANES);
    }
    for (let lane = 0; lane < MAX_LANES; lane++) {
      const line = captions.filter((c) => c.lane === lane);
      line.slice(1).forEach((c, i) => expect(c.from).toBeGreaterThan(line[i].to));
    }
  });

  test('prefers large conferences and covers their papers', () => {
    const { list, clock, editions } = crowd;
    const captions = scheduleCaptions(list(), clock, 10);
    const largest = list().sort((a, b) => b.papers - a.papers)[0];
    const caption = captions.find((c) => c.conference.name === largest.name)!;
    expect(caption.lane).toBe(0);
    const { edition, moment } = schedulePapers(editions, editions.papers.reduce((a, b) => a + b));
    moment.forEach((day, p) => {
      if (edition[p] !== largest.editions[0]) return;
      expect(clock.positionOf(day)).toBeGreaterThanOrEqual(caption.from);
      expect(clock.positionOf(day)).toBeLessThanOrEqual(caption.to);
    });
  });

  test.each([
    { room: 1, papersLast: 1, expected: null },
    { room: 1.3, papersLast: 1, expected: [-0.4, 1.1] },
    { room: 1.7, papersLast: 1, expected: [0, 1.5] },
    { room: 3, papersLast: 14, expected: [0, 2.8] },
  ])('a name makes the best of $room seconds before the next ones', ({ room, papersLast, expected }) => {
    const { list, clock } = conferencesOf([
      { name: 'Small 2024', start: august, days: papersLast, papers: 20 },
      ...['A', 'B', 'C'].map((name) => ({ name: `${name} 2024`, start: august + 10, papers: 90 })),
    ]);
    const first = clock.positionOf(august - 3);
    const speed = room / (clock.positionOf(august + 7) - first);
    const caption = scheduleCaptions(list(), clock, speed).find((c) => c.conference.name === 'Small 2024');
    const seconds = caption && [caption.from, caption.to].map((position) => (position - first) * speed);
    expect(seconds?.map((s) => Number(s.toFixed(6))) ?? null).toEqual(expected);
  });

  test('gives no caption without a real date', () => {
    const [conference] = crowd.list();
    expect(scheduleCaptions([{ ...conference, dated: false }], crowd.clock, 20)).toEqual([]);
  });
});

describe('captionOfGoal', () => {
  const { list, clock } = conferencesOf([{ name: 'ACL 2024', start: august, papers: 90 }]);
  const [goal] = list();
  const [first, last] = spanOf(goal, clock);
  const quarter = (last - first) / 4;

  test.each([
    { planned: 'the usual time', from: first, to: last },
    { planned: 'a late beginning', from: first + quarter, to: last },
    { planned: 'an early end', from: first, to: last - quarter },
    { planned: 'more than its own days', from: first - quarter, to: last + quarter },
  ])('covers the arrival and all papers with $planned', ({ from, to }) => {
    for (const speed of [10, 20, 40, 80]) {
      for (const backwards of [false, true]) {
        const caption = captionOfGoal(goal, [{ conference: goal, lane: 1, from, to }], clock, speed, backwards);
        expect(caption.lane).toBe(1);
        expect(caption.from).toBeLessThanOrEqual(Math.min(first, from) - (backwards ? 0 : 1.5 / speed) + 1e-9);
        expect(caption.to).toBeGreaterThanOrEqual(Math.max(last, to) + (backwards ? 1.5 / speed : 0) - 1e-9);
      }
    }
  });

  test('has a line even if the conference has no name of its own', () => {
    expect(captionOfGoal(goal, [], clock, 20, false)).toMatchObject({ conference: goal, lane: MAX_LANES - 1 });
  });
});
