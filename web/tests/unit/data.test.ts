import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { momentOfPaper } from '../../src/sky/codec.ts';
import { checkManifest, decodeDetails, decodePapers, decodeStars, loadSky } from '../../src/sky/data.ts';
import { DAY_2024, editionsOf, manifestFor, varint } from './helpers.ts';

/** Two stars: one towards +z, one towards +x. */
const STAR_BYTES = Uint8Array.from([
  0x00, 0xff, // u low: 32768, then +32767 = 65535
  0x80, 0x7f, // u high
  0x00, 0x00, // v low: 32768, then no change
  0x80, 0x00, // v high
  1, 4, // flags
  0, 1, // field
  2, 0, // country
  0x2c, 0, // institution low: 300, 0
  0x01, 0, // institution high
  7, 1, // papers low: 7, 257
  0, 1, // papers high
]);

const EDITIONS = editionsOf([
  { venues: [0], start: DAY_2024, end: DAY_2024 + 2, papers: 2 },
  { venues: [1], start: DAY_2024 + 30, end: DAY_2024 + 30, papers: 1 },
]);
const EVENT_BYTES = Uint8Array.from([2, 1, 1, ...varint(0), ...varint(1), ...varint(2), ...varint(1)]);

test('decodes a hand-made star file', () => {
  const stars = decodeStars(STAR_BYTES, 2);
  const [x0, y0, z0, x1, y1, z1] = stars.position;
  expect([x0, y0]).toEqual([expect.closeTo(0, 4), expect.closeTo(0, 4)]);
  expect(z0).toBeCloseTo(1, 6);
  expect(x1).toBeCloseTo(1, 6);
  expect([y1, z1]).toEqual([expect.closeTo(0, 4), expect.closeTo(0, 4)]);
  expect([...stars.flags]).toEqual([1, 4]);
  expect([...stars.field]).toEqual([0, 1]);
  expect([...stars.country]).toEqual([2, 0]);
  expect([...stars.institution]).toEqual([300, 0]);
  expect([...stars.papers]).toEqual([7, 257]);
});

test('rejects a star file of the wrong length', () => {
  expect(() => decodeStars(STAR_BYTES, 3)).toThrow(/expected 33 bytes, found 22/);
});

test('decodes papers with their edition and moment', () => {
  const papers = decodePapers(EVENT_BYTES, EDITIONS);
  expect(papers.count).toBe(3);
  expect([...papers.start]).toEqual([0, 2, 3, 4]);
  // First authors: 0, then +1, then -1.
  expect([...papers.authors]).toEqual([0, 1, 1, 0]);
  expect([...papers.edition]).toEqual([0, 0, 1]);
  expect(papers.moment[1]).toBe(momentOfPaper(1, DAY_2024, DAY_2024 + 2));
  expect(papers.moment[2]).toBe(momentOfPaper(2, DAY_2024 + 30, DAY_2024 + 30));
});

test('decodes details', () => {
  const bytes = new Uint8Array([3, 255, ...new TextEncoder().encode('142/5030\nl/Someone\n')]);
  const details = decodeDetails(bytes, 2);
  expect([...details.institutionPapers]).toEqual([3, 255]);
  expect(details.dblpId).toEqual(['142/5030', 'l/Someone']);
});

test('rejects another data format', () => {
  expect(() => checkManifest({ ...manifestFor(2), format: 2 })).toThrow(/format 1.*format 2/);
});

describe('loading', () => {
  afterEach(() => vi.unstubAllGlobals());

  const manifest = {
    ...manifestFor(2),
    files: {
      stars: 'stars.aa.bin.gz',
      editions: 'editions.aa.json',
      events: 'events.aa.bin.gz',
      names: 'names.aa.txt.gz',
      institutions: 'institutions.aa.json',
      regions: 'regions.aa.json',
      details: 'details.aa.bin.gz',
    },
  };
  const files: Record<string, BodyInit> = {
    '/data/manifest.json': JSON.stringify(manifest),
    '/data/stars.aa.bin.gz': gzipSync(STAR_BYTES),
    '/data/editions.aa.json': JSON.stringify(EDITIONS),
    // Already unpacked, as when the server adds a Content-Encoding header.
    '/data/events.aa.bin.gz': EVENT_BYTES,
    '/data/names.aa.txt.gz': gzipSync('Ada Example\nÉva Példa\n'),
    '/data/institutions.aa.json': JSON.stringify({ name: ['Unknown'], country: [0] }),
    '/data/regions.aa.json': '[]',
    '/data/details.aa.bin.gz': gzipSync(new Uint8Array([1, 2, 0x61, 0x0a, 0x62, 0x0a])),
  };

  test('asks for the files in the documented order and reads both packed and unpacked files', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url);
      return new Response(files[url]);
    });
    const loader = loadSky('/data/');
    const { stars } = await loader.stars;
    expect(stars.count).toBe(2);
    expect(asked.slice(0, 2)).toEqual(['/data/manifest.json', '/data/stars.aa.bin.gz']);
    expect((await loader.publications).papers.count).toBe(3);
    expect(await loader.names).toEqual(['Ada Example', 'Éva Példa']);
    expect(await loader.regions).toEqual([]);
    const position = (name: string) => asked.findIndex((url) => url.includes(name));
    expect(position('events')).toBeGreaterThan(position('stars'));
    expect(position('names')).toBeGreaterThan(position('events'));
    expect(position('details')).toBe(-1);
    expect((await loader.details()).dblpId).toEqual(['a', 'b']);
  });

  test('says which file is missing', async () => {
    vi.stubGlobal('fetch', async (url: string) =>
      url.endsWith('manifest.json') ? new Response(files[url]) : new Response('', { status: 404 }),
    );
    const loader = loadSky('/data/');
    await expect(loader.stars).rejects.toThrow('/data/stars.aa.bin.gz: HTTP 404');
    await expect(loader.publications).rejects.toThrow('HTTP 404');
  });
});
