import { DEFAULT_TYPES } from '../sky/filter.ts';
import { FLAG_UNRESOLVED_SINGLE, type SkyData, type SkyLoader } from '../sky/data.ts';
import type { Found, SearchData } from './search.ts';
import type { Answer, Request } from './worker.ts';

export type { Found, Result } from './search.ts';

/** Finds people, institutions, countries and conferences by name. */
export class Search {
  private readonly worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  private readonly waiting = new Map<number, (found: Found) => void>();
  private readonly ready: Promise<void>;
  private last = 0;

  /** The names may arrive later than the sky. Searches wait for them. */
  constructor(sky: SkyData, loader: Pick<SkyLoader, 'names' | 'institutions'>) {
    this.worker.onmessage = ({ data }: MessageEvent<Answer>) => {
      this.waiting.get(data.id)?.(data.found);
      this.waiting.delete(data.id);
    };
    this.ready = Promise.all([loader.names, loader.institutions]).then(([names, institutions]) => {
      this.send({ data: searchData(sky, names, institutions) });
    });
    this.ready.catch(() => {});
  }

  async find(query: string): Promise<Found> {
    await this.ready;
    const id = ++this.last;
    return new Promise((resolve) => {
      this.waiting.set(id, resolve);
      this.send({ id, query });
    });
  }

  dispose(): void {
    this.worker.terminate();
  }

  private send(request: Request): void {
    this.worker.postMessage(request);
  }
}

function searchData(
  { manifest, stars, editions }: SkyData,
  names: string[],
  institutions: SearchData['institutions'],
): SearchData {
  return {
    names,
    papers: stars.papers,
    field: stars.field,
    country: stars.country,
    institution: stars.institution,
    isLonePaper: stars.flags.map((flags) => (flags & FLAG_UNRESOLVED_SINGLE ? 1 : 0)),
    countries: manifest.countries,
    institutions,
    editions: editions.name
      .map((name, index) => ({ index, name, city: editions.city[index], papers: editions.papers[index] }))
      .filter(({ index }) => DEFAULT_TYPES.has(editions.type[index])),
  };
}
