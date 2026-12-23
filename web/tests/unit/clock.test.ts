import { describe, expect, test } from 'vitest';
import { Clock, dateFromDay, dayFromDate, upperBound, yearOfDay } from '../../src/sky/clock.ts';

test('counts days from 1960-01-01, as in the data format', () => {
  expect(dayFromDate(1960)).toBe(0);
  // The example edition in docs/data-format.md: ACL 2024 began on 11 August.
  expect(dayFromDate(2024, 8, 11)).toBe(23599);
  expect(dateFromDay(23599.5).toISOString()).toBe('2024-08-11T12:00:00.000Z');
  expect(yearOfDay(dayFromDate(2025) - 0.001)).toBe(2024);
});

test('upperBound finds the first greater value', () => {
  const sorted = Float64Array.of(1, 2, 2, 5);
  expect([0, 1, 2, 4, 5, 9].map((v) => upperBound(sorted, v))).toEqual([0, 1, 3, 3, 4, 4]);
});

describe('Clock', () => {
  const august = dayFromDate(2024, 8, 11);
  /** 400 papers on one day, 100 on another, nothing else in three years. */
  const moments = Float64Array.from([
    ...Array.from({ length: 400 }, (_, i) => august + i / 400),
    ...Array.from({ length: 100 }, (_, i) => august + 50 + i / 100),
  ]);
  const clock = new Clock(moments, 2023, 2025);

  test('gives every year the same length', () => {
    for (const year of [2023, 2024, 2025, 2026]) {
      expect(clock.positionOf(dayFromDate(year))).toBeCloseTo(year, 12);
    }
  });

  test('shares 35% evenly and 65% by the square root of the papers of the day', () => {
    const lengthOf = (day: number) => clock.positionOf(day + 1) - clock.positionOf(day);
    const even = 0.35 / 366;
    expect(lengthOf(august)).toBeCloseTo(even + (0.65 * 20) / 30, 10);
    expect(lengthOf(august + 50)).toBeCloseTo(even + (0.65 * 10) / 30, 10);
    expect(lengthOf(august + 1)).toBeCloseTo(even, 10);
    // A year without papers runs at an even pace.
    expect(lengthOf(dayFromDate(2023, 5, 1))).toBeCloseTo(1 / 365, 10);
  });

  test('always moves forward and can be inverted', () => {
    let last = -Infinity;
    for (let day = dayFromDate(2023); day <= dayFromDate(2026); day += 0.37) {
      const position = clock.positionOf(day);
      expect(position).toBeGreaterThan(last);
      expect(clock.dayAt(position)).toBeCloseTo(day, 6);
      last = position;
    }
  });

  test('stops at both ends', () => {
    expect(clock.positionOf(dayFromDate(2010))).toBe(2023);
    expect(clock.positionOf(dayFromDate(2030))).toBe(2026);
    expect(clock.dayAt(1900)).toBe(dayFromDate(2023));
    expect(clock.dayAt(2100)).toBe(dayFromDate(2026));
  });

  test('plays forwards and back to the same date', () => {
    const start = august + 0.3;
    const later = clock.advance(start, 3, 20);
    expect(later).toBeGreaterThan(start);
    expect(clock.positionOf(later) - clock.positionOf(start)).toBeCloseTo(3 / 20, 10);
    expect(clock.advance(later, -3, 20)).toBeCloseTo(start, 6);
  });
});
