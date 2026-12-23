import { gzipSync } from 'node:zlib';
import { encodeOctahedral } from '../src/sky/codec.ts';
import type { SkyData } from '../src/sky/data.ts';

/** Writes a sky as the files of docs/data-format.md, by file name. It stands in for the pipeline. */
export function encodeSky({ manifest, stars, editions, papers }: SkyData): Record<string, Buffer> {
  const coordinates = Array.from({ length: stars.count }, (_, i) =>
    encodeOctahedral(...(stars.position.slice(3 * i, 3 * i + 3) as unknown as [number, number, number])),
  );
  const planes = (values: ArrayLike<number>) => [
    Uint8Array.from(values, (v) => v & 255),
    Uint8Array.from(values, (v) => v >> 8),
  ];
  const differences = (values: number[]) =>
    values.map((v, i) => (v - (i > 0 ? values[i - 1] : 0) + 65536) % 65536);

  const starBytes = Buffer.concat([
    ...planes(differences(coordinates.map(([u]) => u))),
    ...planes(differences(coordinates.map(([, v]) => v))),
    stars.flags,
    stars.field,
    stars.country,
    ...planes(stars.institution),
    ...planes(stars.papers),
  ]);

  const authorCount = Uint8Array.from({ length: papers.count }, (_, p) => papers.start[p + 1] - papers.start[p]);
  const stream: number[] = [];
  const varint = (value: number) => {
    for (; value > 127; value >>>= 7) stream.push((value & 127) | 128);
    stream.push(value);
  };
  let previousFirst = 0;
  for (let p = 0; p < papers.count; p++) {
    const authors = papers.authors.subarray(papers.start[p], papers.start[p + 1]);
    const step = authors[0] - previousFirst;
    varint(step < 0 ? -2 * step - 1 : 2 * step);
    previousFirst = authors[0];
    for (let i = 1; i < authors.length; i++) varint(authors[i] - authors[i - 1]);
  }

  const json = (value: unknown) => Buffer.from(JSON.stringify(value));
  const files = {
    stars: ['stars.test.bin.gz', gzipSync(starBytes)],
    editions: ['editions.test.json', json(editions)],
    events: ['events.test.bin.gz', gzipSync(Buffer.concat([authorCount, Uint8Array.from(stream)]))],
    names: ['names.test.txt.gz', gzipSync(Array.from({ length: stars.count }, (_, i) => `Person ${i}\n`).join(''))],
    institutions: ['institutions.test.json', json({ name: ['Unknown'], country: [0] })],
    regions: ['regions.test.json', json([])],
    details: ['details.test.bin.gz', gzipSync(Buffer.alloc(stars.count))],
  } as const;
  const names = Object.fromEntries(Object.entries(files).map(([key, [name]]) => [key, name]));
  return {
    'manifest.json': json({ ...manifest, files: names }),
    ...Object.fromEntries(Object.values(files)),
  };
}
