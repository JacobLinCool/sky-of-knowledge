import { expect, test } from 'vitest';
import { FLAG_BRIGHT } from '../../src/sky/data.ts';
import { BURST_EDITION, createSyntheticSky } from '../../src/sky/synthetic.ts';

const sky = createSyntheticSky({ stars: 6000, authorships: 21_700, seed: 7 });

test('no two stars are closer than the sum of their radii', () => {
  const { position, flags, count } = sky.stars;
  const { bright, faint } = sky.manifest.radius;
  const radius = (i: number) => (flags[i] & FLAG_BRIGHT ? bright : faint);
  let closest = Infinity;
  for (let i = 0; i < count; i++) {
    for (let j = i + 1; j < count; j++) {
      const distance = Math.hypot(
        position[3 * i] - position[3 * j],
        position[3 * i + 1] - position[3 * j + 1],
        position[3 * i + 2] - position[3 * j + 2],
      );
      closest = Math.min(closest, distance / (radius(i) + radius(j)));
    }
  }
  // The positions are 32-bit numbers, which adds a very small error.
  expect(closest).toBeGreaterThan(1 - 1e-4);
});

test('has the shape of the real data', () => {
  const { stars, papers, editions } = sky;
  const bright = stars.flags.filter((f) => f & FLAG_BRIGHT).length / stars.count;
  expect(bright).toBeGreaterThan(0.12);
  expect(bright).toBeLessThan(0.2);
  expect(papers.authors.length / 21_700).toBeCloseTo(1, 0);
  expect(editions.name).toContain(BURST_EDITION);
  for (let i = 0; i < stars.count; i++) {
    expect(Boolean(stars.flags[i] & FLAG_BRIGHT)).toBe(stars.papers[i] >= 5);
  }
  for (let p = 0; p < papers.count; p++) {
    const authors = [...papers.authors.slice(papers.start[p], papers.start[p + 1])];
    expect(authors).toEqual([...new Set(authors)].sort((a, b) => a - b));
  }
});

test('is the same every time', () => {
  const again = createSyntheticSky({ stars: 6000, authorships: 21_700, seed: 7 });
  expect(again.stars.position).toEqual(sky.stars.position);
  expect(again.papers.authors).toEqual(sky.papers.authors);
});
