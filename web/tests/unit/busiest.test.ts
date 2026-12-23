import { expect, test } from 'vitest';
import { busiestDirection } from '../../src/sky/busiest.ts';
import type { Stars } from '../../src/sky/data.ts';

/** Stars on the equator at these angles. */
function starsAt(degrees: number[]): Stars {
  const position = degrees.flatMap((angle) => {
    const turn = (angle * Math.PI) / 180;
    return [Math.cos(turn), Math.sin(turn), 0];
  });
  return { count: degrees.length, position: Float32Array.from(position) } as Stars;
}
const angleOf = ([x, y]: readonly number[]) => (Math.atan2(y, x) * 180) / Math.PI;

test('faces the middle of the largest group, not one of its stars', () => {
  const stars = starsAt([0, 2, 10, 90, 92, 150]);
  expect(angleOf(busiestDirection(stars, [0, 1, 2, 3, 4, 5])!)).toBeCloseTo(4, 1);
  expect(angleOf(busiestDirection(stars, [2, 3, 4, 5])!)).toBeCloseTo(91, 1);
});

test('a smaller area can give another place', () => {
  const stars = starsAt([0, 15, 30, 100, 101]);
  const all = [0, 1, 2, 3, 4];
  expect(angleOf(busiestDirection(stars, all)!)).toBeCloseTo(15, 1);
  expect(angleOf(busiestDirection(stars, all, 5)!)).toBeCloseTo(100.5, 1);
});

test('nobody chosen gives no place', () => {
  expect(busiestDirection(starsAt([0]), [])).toBeNull();
});

test('a small sample of a long list still finds the crowd', () => {
  const crowd = Array.from({ length: 700 }, (_, i) => 40 + (i % 19));
  const others = Array.from({ length: 300 }, (_, i) => 100 + (i % 180));
  const stars = starsAt([...crowd, ...others]);
  const all = Array.from({ length: 1000 }, (_, i) => i);
  expect(Math.abs(angleOf(busiestDirection(stars, all, 25, 50)!) - 49)).toBeLessThan(5);
});
