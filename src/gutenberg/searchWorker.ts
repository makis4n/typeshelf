/**
 * The background side of the catalogue search. Loading and preparing about
 * 80,000 titles takes long enough to be felt, so none of it happens on the
 * page's thread. `search.ts` is the page's side.
 */

import { createCatalogueIndex, fromCatalogueFile, type CatalogueFile, type CatalogueIndex } from './catalogue';
import type { SearchReply, SearchRequest } from './search';

let index: Promise<CatalogueIndex> | undefined;

async function load(): Promise<CatalogueIndex> {
  const response = await fetch(new URL(`${import.meta.env.BASE_URL}catalogue.json`, location.origin));
  if (!response.ok) throw new Error(`catalogue.json: status ${response.status}`);
  // Built by `pnpm catalogue`. Without it a dev server answers with the page itself, which is not JSON.
  return createCatalogueIndex(fromCatalogueFile((await response.json()) as CatalogueFile));
}

addEventListener('message', (event: MessageEvent<SearchRequest>) => {
  const { turn, query, limit } = event.data;
  const reply = (message: SearchReply) => postMessage(message);
  index ??= load();
  index.then(
    (ready) => reply({ turn, ok: true, entries: ready.search(query, limit) }),
    (error: unknown) => {
      index = undefined; // the next search tries again
      reply({ turn, ok: false, detail: String(error) });
    },
  );
});
