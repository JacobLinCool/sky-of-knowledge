/** Searches outside the page's own thread, so that the sky never waits for it. */

import { SearchIndex, type Found, type SearchData } from './search.ts';

export type Request = { data: SearchData } | { id: number; query: string };
export type Answer = { id: number; found: Found };

let index: SearchIndex | undefined;

self.onmessage = ({ data: request }: MessageEvent<Request>) => {
  if ('data' in request) index = new SearchIndex(request.data);
  else if (index) self.postMessage({ id: request.id, found: index.find(request.query) } satisfies Answer);
};
