import type { Editions, Manifest, SkyData, Stars } from '../../src/sky/data.ts';
import { schedulePapers } from '../../src/sky/data.ts';

/** Days since 1960-01-01 of 1 January 2024. */
export const DAY_2024 = 23376;

export function varint(value: number): number[] {
  const bytes: number[] = [];
  for (let rest = value; ; rest = Math.floor(rest / 128)) {
    if (rest < 128) return [...bytes, rest];
    bytes.push((rest % 128) + 128);
  }
}

export function manifestFor(stars: number): Manifest {
  return {
    format: 1,
    dataDate: '2026-01-01',
    counts: { stars, researchers: stars, papers: 0, authorships: 0 },
    radius: { bright: 0.0024, faint: 0.001 },
    fields: [
      { id: 0, key: 'nlp', name: 'NLP' },
      { id: 1, key: 'ml', name: 'Machine Learning' },
    ],
    venues: [
      { id: 0, key: 'conf/acl', name: 'ACL', field: 0 },
      { id: 1, key: 'conf/icml', name: 'ICML', field: 1 },
    ],
    countries: ['Unknown', 'Taiwan', 'Japan'],
    partialYears: [],
    files: { stars: '', editions: '', events: '', names: '', institutions: '', regions: '', details: '' },
  };
}

/** Editions in order of `start`, as in the file. */
export function editionsOf(
  rows: { venues: number[]; type?: number; start: number; end: number; papers: number }[],
): Editions {
  return {
    name: rows.map((_, i) => `Edition ${i}`),
    city: rows.map(() => ''),
    venues: rows.map((r) => r.venues),
    type: rows.map((r) => r.type ?? 0),
    start: rows.map((r) => r.start),
    end: rows.map((r) => r.end),
    dated: rows.map(() => 1),
    papers: rows.map((r) => r.papers),
  };
}

export function skyOf(editions: Editions, authorLists: number[][], starCount: number): SkyData {
  const start = new Uint32Array(authorLists.length + 1);
  authorLists.forEach((list, p) => (start[p + 1] = start[p] + list.length));
  return {
    manifest: manifestFor(starCount),
    stars: blankStars(starCount),
    editions,
    papers: {
      count: authorLists.length,
      start,
      authors: Uint32Array.from(authorLists.flat()),
      ...schedulePapers(editions, authorLists.length),
    },
  };
}

export function blankStars(count: number): Stars {
  return {
    count,
    position: new Float32Array(3 * count),
    flags: new Uint8Array(count),
    field: new Uint8Array(count),
    country: new Uint8Array(count),
    institution: new Uint16Array(count),
    papers: new Uint16Array(count),
  };
}
