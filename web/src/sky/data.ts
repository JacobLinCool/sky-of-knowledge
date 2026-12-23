import {
  decodeAuthors,
  decodeDeltaPlanes,
  decodeOctahedral,
  joinPlanes,
  momentOfPaper,
} from './codec.ts';

const SUPPORTED_FORMAT = 1;

export interface Field {
  id: number;
  key: string;
  name: string;
}

export interface Venue {
  id: number;
  key: string;
  name: string;
  field: number;
}

type DataFile =
  | 'stars'
  | 'editions'
  | 'events'
  | 'names'
  | 'institutions'
  | 'regions'
  | 'details';

export interface Manifest {
  format: number;
  dataDate: string;
  counts: { stars: number; researchers: number; papers: number; authorships: number };
  /** Straight-line radii on the unit sphere. No two stars are closer than the sum of their radii. */
  radius: { bright: number; faint: number };
  fields: Field[];
  venues: Venue[];
  countries: string[];
  partialYears: number[];
  files: Record<DataFile, string>;
}

export const FLAG_BRIGHT = 1;
export const FLAG_UNCONFIRMED = 2;
export const FLAG_UNRESOLVED_SINGLE = 4;

export interface Stars {
  count: number;
  /** Unit vectors, three values per star. */
  position: Float32Array;
  flags: Uint8Array;
  field: Uint8Array;
  country: Uint8Array;
  institution: Uint16Array;
  /** Papers of the types that flash by default. */
  papers: Uint16Array;
}

/** One value per conference edition and paper type. */
export interface Editions {
  name: string[];
  city: string[];
  venues: number[][];
  type: number[];
  start: number[];
  end: number[];
  dated: number[];
  papers: number[];
}

export interface Papers {
  count: number;
  edition: Uint16Array;
  /** Days since 1960-01-01, with the time of day as the fraction. */
  moment: Float64Array;
  /** The authors of paper `p` are `authors[start[p]]` up to, not including, `authors[start[p + 1]]`. */
  start: Uint32Array;
  authors: Uint32Array;
}

export interface Publications {
  editions: Editions;
  papers: Papers;
}

/** What is needed to draw the resting sky, before any paper has arrived. */
export interface StarData {
  manifest: Manifest;
  stars: Stars;
}

export interface SkyData extends StarData, Publications {}

export interface Institutions {
  name: string[];
  country: number[];
}

export interface Region {
  name: string;
  x: number;
  y: number;
  z: number;
  stars: number;
}

export interface Details {
  /** Papers that support the institution of each star, capped at 255. */
  institutionPapers: Uint8Array;
  dblpId: string[];
}

export interface SkyLoader {
  manifest: Promise<Manifest>;
  stars: Promise<StarData>;
  publications: Promise<Publications>;
  names: Promise<string[]>;
  institutions: Promise<Institutions>;
  regions: Promise<Region[]>;
  /** Fetched on the first call only. */
  details(): Promise<Details>;
}

/** Starts loading. Each stage begins when the one before it has arrived, so stars come first. */
export function loadSky(baseUrl: string): SkyLoader {
  const url = (name: string) => baseUrl + name;
  // It names the other files, so an old copy would ask for files that are gone.
  const manifest = fetchJson<Manifest>(url('manifest.json'), { cache: 'no-cache' }).then(checkManifest);
  const file = async (key: DataFile) => url((await manifest).files[key]);

  const stars = manifest.then(async (m) => ({
    manifest: m,
    stars: decodeStars(await fetchBytes(await file('stars')), m.counts.stars),
  }));

  const publications = stars.then(async () => {
    const [editions, events] = await Promise.all([
      fetchJson<Editions>(await file('editions')),
      fetchBytes(await file('events')),
    ]);
    return { editions, papers: decodePapers(events, editions) };
  });

  const names = publications.then(async () => {
    const lines = splitLines(await fetchBytes(await file('names')));
    const expected = (await manifest).counts.stars;
    if (lines.length !== expected) {
      throw new Error(`names: expected ${expected} lines, found ${lines.length}`);
    }
    return lines;
  });
  const institutions = publications.then(async () =>
    fetchJson<Institutions>(await file('institutions')),
  );
  const regions = publications.then(async () => fetchJson<Region[]>(await file('regions')));

  let details: Promise<Details> | undefined;
  const loadDetails = async () =>
    decodeDetails(await fetchBytes(await file('details')), (await manifest).counts.stars);

  // A stage that fails also fails the stages after it. Callers may await only the first one, so mark
  // the rest as handled to avoid a second report of the same error.
  for (const stage of [publications, names, institutions, regions]) stage.catch(() => {});

  return {
    manifest,
    stars,
    publications,
    names,
    institutions,
    regions,
    details: () => (details ??= loadDetails()),
  };
}

export function checkManifest(manifest: Manifest): Manifest {
  if (manifest.format !== SUPPORTED_FORMAT) {
    throw new Error(
      `This page reads data format ${SUPPORTED_FORMAT}, but the data is format ${manifest.format}`,
    );
  }
  return manifest;
}

const STAR_BYTES = 11;

export function decodeStars(bytes: Uint8Array, count: number): Stars {
  if (bytes.length !== STAR_BYTES * count) {
    throw new Error(`stars: expected ${STAR_BYTES * count} bytes, found ${bytes.length}`);
  }
  let plane = 0;
  const next = () => bytes.slice(plane * count, ++plane * count);
  const u = decodeDeltaPlanes(next(), next());
  const v = decodeDeltaPlanes(next(), next());
  const position = new Float32Array(3 * count);
  for (let i = 0; i < count; i++) decodeOctahedral(u[i], v[i], position, 3 * i);
  return {
    count,
    position,
    flags: next(),
    field: next(),
    country: next(),
    institution: joinPlanes(next(), next()),
    papers: joinPlanes(next(), next()),
  };
}

export function decodePapers(bytes: Uint8Array, editions: Editions): Papers {
  const count = editions.papers.reduce((sum, n) => sum + n, 0);
  if (bytes.length < count) throw new Error('events: fewer author counts than papers');
  const start = new Uint32Array(count + 1);
  for (let p = 0; p < count; p++) start[p + 1] = start[p] + bytes[p];
  return {
    count,
    start,
    authors: decodeAuthors(bytes.subarray(count), start),
    ...schedulePapers(editions, count),
  };
}

/** The number of the first paper of each edition, plus one closing entry. */
export function firstPapers(editions: Editions): number[] {
  const first = [0];
  editions.papers.forEach((count, e) => first.push(first[e] + count));
  return first;
}

/** The edition and the moment of every paper, both of which follow from its place in the file. */
export function schedulePapers(editions: Editions, count: number): Pick<Papers, 'edition' | 'moment'> {
  const edition = new Uint16Array(count);
  const moment = new Float64Array(count);
  let paper = 0;
  for (let e = 0; e < editions.papers.length; e++) {
    for (let k = 0; k < editions.papers[e]; k++, paper++) {
      edition[paper] = e;
      moment[paper] = momentOfPaper(paper, editions.start[e], editions.end[e]);
    }
  }
  return { edition, moment };
}

export function decodeDetails(bytes: Uint8Array, count: number): Details {
  return { institutionPapers: bytes.slice(0, count), dblpId: splitLines(bytes.subarray(count)) };
}

function splitLines(bytes: Uint8Array): string[] {
  const lines = new TextDecoder().decode(bytes).split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

async function fetchOk(url: string, options?: RequestInit): Promise<Response> {
  const response = await fetch(url, options);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response;
}

async function fetchJson<T>(url: string, options?: RequestInit): Promise<T> {
  return (await fetchOk(url, options)).json() as Promise<T>;
}

async function fetchBytes(url: string): Promise<Uint8Array> {
  return gunzip(new Uint8Array(await (await fetchOk(url)).arrayBuffer()));
}

/**
 * Some servers, Vite's among them, label `.gz` files with `Content-Encoding: gzip`. The browser has
 * then unpacked them already, so look at the first bytes instead of trusting the file name.
 */
async function gunzip(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const isGzip = bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (!isGzip) return bytes;
  const unpacked = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(unpacked).arrayBuffer());
}
