/**
 * Searches Project Gutenberg's catalogue from the page. The work is done in a
 * background worker, started by the first search and kept for later ones.
 */

import type { CatalogueEntry } from './catalogue';

export interface SearchRequest {
  /** Ties a reply to its request. */
  turn: number;
  query: string;
  limit: number;
}

export type SearchReply =
  | { turn: number; ok: true; entries: CatalogueEntry[] }
  | { turn: number; ok: false; detail: string };

/** The part of a `Worker` this module uses, so tests can stand in for one. */
export interface SearchWorker {
  postMessage(request: SearchRequest): void;
  terminate(): void;
  onmessage: ((event: { data: SearchReply }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export type SearchCatalogue = (query: string, limit: number) => Promise<CatalogueEntry[]>;

const startWorker = (): SearchWorker =>
  new Worker(new URL('./searchWorker.ts', import.meta.url), { type: 'module' }) as unknown as SearchWorker;

/** Makes a search with a worker of its own. A worker that fails is replaced on the next search. */
export function createSearch(start: () => SearchWorker = startWorker): SearchCatalogue {
  let worker: SearchWorker | undefined;
  let turns = 0;
  const waiting = new Map<number, { resolve: (entries: CatalogueEntry[]) => void; reject: (error: Error) => void }>();

  const running = (): SearchWorker => {
    if (worker) return worker;
    const started = start();
    started.onmessage = ({ data }) => {
      const asked = waiting.get(data.turn);
      waiting.delete(data.turn);
      if (data.ok) asked?.resolve(data.entries);
      else asked?.reject(new Error(data.detail));
    };
    started.onerror = () => {
      started.terminate();
      worker = undefined;
      const lost = [...waiting.values()];
      waiting.clear();
      for (const { reject } of lost) reject(new Error('the search worker failed'));
    };
    return (worker = started);
  };

  return (query, limit) =>
    new Promise((resolve, reject) => {
      const target = running();
      const turn = ++turns;
      waiting.set(turn, { resolve, reject });
      target.postMessage({ turn, query, limit });
    });
}

/** The page's one catalogue search. */
export const searchCatalogue: SearchCatalogue = createSearch();
