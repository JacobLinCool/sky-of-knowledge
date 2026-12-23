import { describe, expect, test } from 'vitest';
import {
  decodeAuthors,
  decodeDeltaPlanes,
  decodeOctahedral,
  encodeOctahedral,
  momentOfPaper,
  unitHash,
} from '../../src/sky/codec.ts';
import { varint } from './helpers.ts';

const decode = (u: number, v: number) => {
  const out = new Float64Array(3);
  decodeOctahedral(u, v, out, 0);
  return [...out];
};

describe('octahedral coding', () => {
  test('maps the corners and the centre of the square to the poles', () => {
    expect(encodeOctahedral(0, 0, 1)).toEqual([32768, 32768]);
    // sgn(0) counts as +1, so the south pole goes to the upper right corner.
    expect(encodeOctahedral(0, 0, -1)).toEqual([65535, 65535]);
    for (const corner of [
      [0, 0],
      [65535, 0],
      [0, 65535],
      [65535, 65535],
    ]) {
      expect(decode(corner[0], corner[1])[2]).toBeCloseTo(-1, 12);
    }
  });

  test('keeps the axes', () => {
    expect(encodeOctahedral(1, 0, 0)).toEqual([65535, 32768]);
    expect(encodeOctahedral(0, -1, 0)).toEqual([32768, 0]);
    const [x, y, z] = decode(65535, 32768);
    expect(x).toBeCloseTo(1, 4);
    expect(y).toBeCloseTo(0, 4);
    expect(z).toBeCloseTo(0, 4);
  });

  test('returns close to every direction, in both halves of the sky', () => {
    // Half a step on both axes, at the middle of a face where the square is stretched most.
    const largestError = (1 / 65535) * Math.sqrt(6) * Math.sqrt(3);
    for (let i = 0; i < 5000; i++) {
      const z = (2 * (i + 0.5)) / 5000 - 1;
      const angle = i * 2.399963;
      const ring = Math.sqrt(1 - z * z);
      const wanted = [ring * Math.cos(angle), ring * Math.sin(angle), z];
      const got = decode(...encodeOctahedral(wanted[0], wanted[1], wanted[2]));
      expect(Math.hypot(...got.map((g, k) => g - wanted[k]))).toBeLessThan(largestError);
    }
  });

  test('is stable: a decoded position encodes to the same numbers', () => {
    for (let i = 0; i < 2000; i++) {
      const u = (i * 7919) % 65536;
      const v = (i * 104729 + 13) % 65536;
      const [x, y, z] = decode(u, v);
      // Points on the edge of the square have two names, so compare positions there.
      const again = decode(...encodeOctahedral(x, y, z));
      expect(Math.hypot(again[0] - x, again[1] - y, again[2] - z)).toBeLessThan(1e-9);
    }
  });
});

test('delta planes undo the running difference, also across 65536', () => {
  // 65000, then +1000 wraps to 464, then -464 back to 0.
  const steps = [65000, 1000, 65536 - 464];
  const low = Uint8Array.from(steps, (s) => s & 255);
  const high = Uint8Array.from(steps, (s) => s >> 8);
  expect([...decodeDeltaPlanes(low, high)]).toEqual([65000, 464, 0]);
});

describe('author stream', () => {
  test('decodes a hand-made stream', () => {
    // Paper 0: 300, 301, 500. Paper 1: 2. Paper 2: 2, 70000.
    const stream = [
      ...varint(600), // +300
      ...varint(1),
      ...varint(199),
      ...varint(2 * 298 - 1), // -298
      ...varint(0),
      ...varint(69998),
    ];
    const start = Uint32Array.of(0, 3, 4, 6);
    expect([...decodeAuthors(Uint8Array.from(stream), start)]).toEqual([300, 301, 500, 2, 2, 70000]);
  });

  test('reports a stream that is too short or too long', () => {
    expect(() => decodeAuthors(Uint8Array.of(0x80), Uint32Array.of(0, 1))).toThrow(/too early/);
    expect(() => decodeAuthors(Uint8Array.of(0, 0), Uint32Array.of(0, 1))).toThrow(/left over/);
  });
});

describe('moment of a paper', () => {
  test('uses the hash from the data format', () => {
    // Worked out with BigInt arithmetic, apart from the 32-bit code under test.
    const slowHash = (key: number) => {
      const mask = 0xffffffffn;
      let k = BigInt(key);
      k = k ^ 61n ^ (k >> 16n);
      k = (k * 9n) & mask;
      k = k ^ (k >> 4n);
      k = (k * 0x27d4eb2dn) & mask;
      k = k ^ (k >> 15n);
      return Number(k) / 2 ** 32;
    };
    for (const key of [0, 1, 2, 3, 999, 123456, 933321, 0xffffffff]) {
      expect(unitHash(key)).toBe(slowHash(key));
    }
  });

  test('stays within three days of the event and is spread over its days', () => {
    const moments = Array.from({ length: 6000 }, (_, p) => momentOfPaper(p, 100, 104));
    expect(Math.min(...moments)).toBeGreaterThan(97);
    expect(Math.max(...moments)).toBeLessThan(108);
    const mean = moments.reduce((a, b) => a + b, 0) / moments.length;
    expect(mean).toBeCloseTo(102.5, 1);
    for (let day = 100; day < 105; day++) {
      const share = moments.filter((m) => Math.floor(m) === day).length / moments.length;
      expect(share).toBeGreaterThan(0.12);
    }
  });
});
