import { expect, test } from 'vitest';
import type { Conference } from '../../src/playback/conferences.ts';
import { dayFromDate } from '../../src/sky/clock.ts';
import { eventDates, longMonth, shortDay } from '../../src/ui/dates.ts';

type Date3 = [year: number, month: number, day: number];

function event(first: Date3, last: Date3, dated = true): Conference {
  const [start, end] = [dayFromDate(...first), dayFromDate(...last)];
  return { name: 'Example 2024', city: '', start, end, dated, papers: 1, field: 0, editions: [0] };
}

test.each<[Date3, Date3, string]>([
  [[2024, 8, 11], [2024, 8, 16], '11–16 Aug 2024'],
  [[2024, 8, 11], [2024, 8, 11], '11 Aug 2024'],
  [[2024, 7, 31], [2024, 8, 5], '31 Jul – 5 Aug 2024'],
  [[2023, 12, 29], [2024, 1, 3], '29 Dec 2023 – 3 Jan 2024'],
  [[2024, 2, 27], [2024, 3, 1], '27 Feb – 1 Mar 2024'],
])('writes the days from %j to %j', (first, last, expected) => {
  expect(eventDates(event(first, last))).toBe(expected);
});

test('writes only what is known', () => {
  expect(eventDates(event([1967, 8, 1], [1967, 8, 31], false))).toBe('Aug 1967');
  expect(eventDates(event([1967, 8, 1], [1967, 8, 31], false), 'long')).toBe('August 1967');
  expect(eventDates(event([1965, 1, 1], [1965, 12, 31], false))).toBe('1965');
});

test('takes the day from the whole part of a date', () => {
  expect(shortDay(dayFromDate(2024, 8, 14) + 0.99)).toBe('14 Aug 2024');
  expect(longMonth(dayFromDate(2024, 8, 31) + 0.99)).toBe('August 2024');
});
