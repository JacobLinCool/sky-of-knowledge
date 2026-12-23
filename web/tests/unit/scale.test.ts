import { describe, expect, test } from 'vitest';
import { TrackScale } from '../../src/ui/scale.ts';

describe('with earlier years', () => {
  const scale = new TrackScale(1965, 2000, 2027);

  test('they get a small part of the track and the usual years get the rest', () => {
    expect(scale.bend).toBe(0.15);
    expect([1965, 1982.5, 2000, 2013.5, 2027].map((year) => scale.shareOf(year))).toEqual([
      0, 0.075, 0.15, 0.575, 1,
    ]);
  });

  test('every place on the track has one position, and the other way round', () => {
    for (let share = 0; share <= 1; share += 1 / 64) {
      expect(scale.shareOf(scale.positionAt(share))).toBeCloseTo(share, 12);
    }
  });
});

test('earlier years are never wider than the usual ones', () => {
  const scale = new TrackScale(1999, 2000, 2020);
  expect(scale.shareOf(2000) - scale.shareOf(1999)).toBeCloseTo(1 / 21, 12);
  expect(scale.shareOf(2001) - scale.shareOf(2000)).toBeCloseTo(1 / 21, 12);
});

test.each([2000, 2010])('without earlier years, all years are equally wide: from %i', (first) => {
  const scale = new TrackScale(first, 2000, 2020);
  expect(scale.bend).toBe(0);
  expect(scale.shareOf(first)).toBe(0);
  expect(scale.shareOf((first + 2020) / 2)).toBe(0.5);
  expect(scale.positionAt(0)).toBe(first);
  expect(scale.positionAt(0.5)).toBe((first + 2020) / 2);
});
