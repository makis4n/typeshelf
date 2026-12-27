import { describe, expect, it } from 'vitest';
import type { CatalogueEntry } from './catalogue';
import { createSearch, type SearchReply, type SearchRequest, type SearchWorker } from './search';

const entry = (id: number): CatalogueEntry => ({ id, title: `Book ${id}`, author: 'Ada Example', language: 'en' });

/** Stand-in workers that answer only when the test says. */
function fakeWorkers() {
  const started: (SearchWorker & { asked: SearchRequest[]; stopped: number; reply: (reply: SearchReply) => void })[] = [];
  const start = (): SearchWorker => {
    const worker: (typeof started)[number] = {
      asked: [],
      stopped: 0,
      onmessage: null,
      onerror: null,
      postMessage: (request) => void worker.asked.push(request),
      terminate: () => void worker.stopped++,
      reply: (data) => worker.onmessage?.({ data }),
    };
    started.push(worker);
    return worker;
  };
  return { started, start };
}

describe('createSearch', () => {
  it('starts no worker before the first search', () => {
    const { started, start } = fakeWorkers();
    createSearch(start);
    expect(started).toHaveLength(0);
  });

  it('sends the query and limit to one worker that is reused', async () => {
    const { started, start } = fakeWorkers();
    const search = createSearch(start);
    const first = search('emma', 21);
    started[0]!.reply({ turn: started[0]!.asked[0]!.turn, ok: true, entries: [entry(1)] });
    await first;
    void search('', 5);
    expect(started).toHaveLength(1);
    expect(started[0]!.asked).toMatchObject([
      { query: 'emma', limit: 21 },
      { query: '', limit: 5 },
    ]);
  });

  it('gives replies that arrive out of order to the right callers', async () => {
    const { started, start } = fakeWorkers();
    const search = createSearch(start);
    const first = search('a', 1);
    const second = search('b', 1);
    const [a, b] = started[0]!.asked;
    started[0]!.reply({ turn: b!.turn, ok: true, entries: [entry(2)] });
    started[0]!.reply({ turn: a!.turn, ok: true, entries: [] });
    expect(await first).toEqual([]);
    expect(await second).toEqual([entry(2)]);
  });

  it('rejects a search the worker reports as failed, and keeps the worker', async () => {
    const { started, start } = fakeWorkers();
    const search = createSearch(start);
    const failure = search('a', 1);
    started[0]!.reply({ turn: started[0]!.asked[0]!.turn, ok: false, detail: 'status 500' });
    await expect(failure).rejects.toThrow('status 500');
    void search('b', 1);
    expect(started).toHaveLength(1);
    expect(started[0]!.stopped).toBe(0);
  });

  it('rejects everything waiting and stops the worker when it breaks', async () => {
    const { started, start } = fakeWorkers();
    const search = createSearch(start);
    const first = search('a', 1);
    const second = search('b', 1);
    const outcomes = Promise.allSettled([first, second]);
    started[0]!.onerror?.(new Error('boom'));
    for (const outcome of await outcomes) {
      expect(outcome).toMatchObject({ status: 'rejected', reason: { message: 'the search worker failed' } });
    }
    expect(started[0]!.stopped).toBe(1);
  });

  it('starts a new worker for the search after a broken one', async () => {
    const { started, start } = fakeWorkers();
    const search = createSearch(start);
    const lost = search('a', 1);
    started[0]!.onerror?.(new Error('boom'));
    await expect(lost).rejects.toThrow();
    const next = search('b', 1);
    expect(started).toHaveLength(2);
    started[1]!.reply({ turn: started[1]!.asked[0]!.turn, ok: true, entries: [entry(3)] });
    expect(await next).toEqual([entry(3)]);
  });
});
