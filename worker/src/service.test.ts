import { describe, expect, it, vi } from 'vitest';
import { BookTooLargeError, handle, IsolateMemory, looksLikeGutenberg, MAX_BOOK_BYTES, type Deps } from './service';

const ORIGIN = 'http://localhost:5173';
const MARKER = '*** START OF THE PROJECT GUTENBERG EBOOK TEST ***';

function toBuffer(text: string): ArrayBuffer {
  const u = new TextEncoder().encode(text);
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
}

const bookText = (id: number) => `Title: Book ${id}\n\n${MARKER}\n\nHello.\n`;

interface Fakes {
  deps: Deps;
  store: Map<number, ArrayBuffer>;
  fetchCalls: number[];
  memory: IsolateMemory;
  logs: string[];
  clock: { now: number };
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function setup(
  overrides: Partial<Deps> = {},
  opts: { missing?: number[]; delay?: boolean; bytes?: ArrayBuffer; maxBytes?: number } = {},
): Fakes {
  const clock = { now: 1_000_000 };
  const memory = new IsolateMemory(opts.maxBytes, () => clock.now);
  const logs: string[] = [];
  const store = new Map<number, ArrayBuffer>();
  const fetchCalls: number[] = [];
  const deps: Deps = {
    cache: {
      get: async (id) => store.get(id) ?? null,
      put: async (id, bytes) => void store.set(id, bytes),
    },
    source: {
      fetchText: async (id) => {
        fetchCalls.push(id);
        if (opts.delay) await new Promise((r) => setTimeout(r, 5));
        return opts.missing?.includes(id) ? null : (opts.bytes ?? toBuffer(bookText(id)));
      },
    },
    memory,
    log: (line) => void logs.push(line),
    allowedOrigins: [ORIGIN],
    ...overrides,
  };
  return { deps, store, fetchCalls, memory, logs, clock };
}

const get = (path: string, headers: Record<string, string> = {}) =>
  new Request(`https://books.test${path}`, { headers });

describe('GET /books/:id', () => {
  it('fetches on a miss, then serves from cache', async () => {
    const f = setup();
    const first = await handle(get('/books/84'), f.deps);
    expect(first.status).toBe(200);
    expect(first.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(first.headers.get('cache-control')).toContain('immutable');
    expect(await first.text()).toBe(bookText(84));
    const second = await handle(get('/books/84'), f.deps);
    expect(second.status).toBe(200);
    expect(await second.text()).toBe(bookText(84));
    expect(f.fetchCalls).toEqual([84]);
  });

  it('serves the exact source bytes, including non-ASCII UTF-8', async () => {
    const text = `${MARKER}\n“Curly quotes” and café, naïve — done.\n`;
    const source = toBuffer(text);
    const f = setup({}, { bytes: source });
    const res = await handle(get('/books/11'), f.deps);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array(source));
    const cached = await handle(get('/books/11'), f.deps);
    expect(new Uint8Array(await cached.arrayBuffer())).toEqual(new Uint8Array(source));
  });

  it('shares one upstream fetch between concurrent misses', async () => {
    const f = setup({}, { delay: true });
    const responses = await Promise.all([
      handle(get('/books/7'), f.deps),
      handle(get('/books/7'), f.deps),
      handle(get('/books/7'), f.deps),
    ]);
    expect(responses.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(f.fetchCalls).toEqual([7]);
  });

  it.each(['abc', '0', '-5', '1.5', '12345678', '01', '1e3'])('rejects id %s with 400', async (id) => {
    const f = setup();
    const res = await handle(get(`/books/${id}`), f.deps);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: expect.any(String) });
    expect(f.fetchCalls).toEqual([]);
  });

  it('accepts a 7-digit id', async () => {
    const f = setup();
    expect((await handle(get('/books/9999999'), f.deps)).status).toBe(200);
  });

  it('returns 404 for an unknown book, keeps it out of KV and remembers it for an hour', async () => {
    const f = setup({}, { missing: [5] });
    const res = await handle(get('/books/5'), f.deps);
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('public, max-age=3600');
    expect(await res.json()).toEqual({ error: expect.any(String) });
    expect(f.store.size).toBe(0);
    const again = await handle(get('/books/5'), f.deps);
    expect(again.status).toBe(404);
    expect(f.fetchCalls).toEqual([5]);
    f.clock.now += HOUR + 1;
    await handle(get('/books/5'), f.deps);
    expect(f.fetchCalls).toEqual([5, 5]);
  });

  it('returns 502 when upstream fails, and retries next time', async () => {
    let fail = true;
    const f = setup({
      source: {
        fetchText: async () => {
          if (fail) throw new Error('down');
          return toBuffer(bookText(9));
        },
      },
    });
    const res = await handle(get('/books/9'), f.deps);
    expect(res.status).toBe(502);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ error: expect.any(String) });
    expect(f.store.size).toBe(0);
    fail = false;
    expect((await handle(get('/books/9'), f.deps)).status).toBe(200);
  });

  it('returns 422 when the text has no Gutenberg start marker, keeps it out of KV and remembers it for a day', async () => {
    const f = setup({}, { bytes: toBuffer('<html>Not a book</html>') });
    const res = await handle(get('/books/3'), f.deps);
    expect(res.status).toBe(422);
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('public, max-age=86400');
    expect(await res.json()).toEqual({ error: expect.any(String) });
    expect(f.store.size).toBe(0);
    f.clock.now += DAY - 1;
    expect((await handle(get('/books/3'), f.deps)).status).toBe(422);
    expect(f.fetchCalls).toEqual([3]);
    f.clock.now += 2;
    await handle(get('/books/3'), f.deps);
    expect(f.fetchCalls).toEqual([3, 3]);
  });

  it('returns 422 for an empty body', async () => {
    const f = setup({}, { bytes: new ArrayBuffer(0) });
    expect((await handle(get('/books/3'), f.deps)).status).toBe(422);
    expect(f.store.size).toBe(0);
  });

  it('returns 422 when the bytes exceed MAX_BOOK_BYTES, and does not cache them', async () => {
    const big = new Uint8Array(MAX_BOOK_BYTES + 1);
    big.set(new TextEncoder().encode(`${MARKER}\n`));
    const f = setup({}, { bytes: big.buffer });
    const res = await handle(get('/books/4'), f.deps);
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: expect.any(String) });
    expect(f.store.size).toBe(0);
  });

  it('accepts a book of exactly MAX_BOOK_BYTES', async () => {
    const exact = new Uint8Array(MAX_BOOK_BYTES);
    exact.set(new TextEncoder().encode(`${MARKER}\n`));
    const f = setup({}, { bytes: exact.buffer });
    expect((await handle(get('/books/4'), f.deps)).status).toBe(200);
  });

  it('accepts the "THIS PROJECT GUTENBERG" marker variant', async () => {
    const f = setup({}, { bytes: toBuffer('*** START OF THIS PROJECT GUTENBERG EBOOK X ***\nText\n') });
    expect((await handle(get('/books/6'), f.deps)).status).toBe(200);
  });

  it('accepts a marker preceded by a BOM', async () => {
    const f = setup({}, { bytes: toBuffer(`﻿${MARKER}\nText\n`) });
    expect((await handle(get('/books/6'), f.deps)).status).toBe(200);
  });

  it('accepts a marker preceded by a few header lines', async () => {
    const header = 'The Project Gutenberg eBook of X\n\nTitle: X\nAuthor: Y\nLanguage: English\n\n';
    const f = setup({}, { bytes: toBuffer(`${header}${MARKER}\nText\n`) });
    expect((await handle(get('/books/6'), f.deps)).status).toBe(200);
  });

  it('matches the marker case-insensitively', async () => {
    const f = setup({}, { bytes: toBuffer('*** start of the project gutenberg ebook x ***\nText\n') });
    expect((await handle(get('/books/6'), f.deps)).status).toBe(200);
  });

  it('rejects a marker that is not at the start of a line', async () => {
    const f = setup({}, { bytes: toBuffer(`see ${MARKER}\nText\n`) });
    expect((await handle(get('/books/6'), f.deps)).status).toBe(422);
  });

  it('rejects a marker that only appears beyond the first 64 KiB', async () => {
    const padding = 'filler line\n'.repeat(Math.ceil((64 * 1024) / 12) + 10);
    const f = setup({}, { bytes: toBuffer(`${padding}${MARKER}\nText\n`) });
    const res = await handle(get('/books/8'), f.deps);
    expect(res.status).toBe(422);
    expect(f.store.size).toBe(0);
  });

  it('still serves the book when the cache write fails', async () => {
    const f = setup({
      cache: {
        get: async () => null,
        put: async () => {
          throw new Error('kv down');
        },
      },
    });
    const res = await handle(get('/books/2'), f.deps);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(bookText(2));
  });

  it('falls through to a fetch when the cache read fails', async () => {
    const f = setup({
      cache: {
        get: async () => {
          throw new Error('kv down');
        },
        put: async () => undefined,
      },
    });
    const res = await handle(get('/books/2'), f.deps);
    expect(res.status).toBe(200);
    expect(f.fetchCalls).toEqual([2]);
  });
});

describe('memory and failure handling', () => {
  const failingPut = (): Partial<Deps> => ({
    cache: {
      get: async () => null,
      put: async () => {
        throw new Error('kv put limit');
      },
    },
  });

  it('serves a book from memory after a KV hit, without another KV read', async () => {
    const f = setup();
    let reads = 0;
    const bytes = toBuffer(bookText(12));
    f.deps.cache = {
      get: async () => {
        reads += 1;
        return bytes;
      },
      put: async () => undefined,
    };
    expect((await handle(get('/books/12'), f.deps)).status).toBe(200);
    const second = await handle(get('/books/12'), f.deps);
    expect(await second.text()).toBe(bookText(12));
    expect(reads).toBe(1);
    expect(f.fetchCalls).toEqual([]);
  });

  it('logs one kv_write_failed line and fetches once for 10 requests when the KV put rejects', async () => {
    const f = setup(failingPut());
    for (let i = 0; i < 10; i++) {
      const res = await handle(get('/books/21'), f.deps);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(bookText(21));
    }
    expect(f.fetchCalls).toEqual([21]);
    expect(f.logs).toHaveLength(1);
    expect(JSON.parse(f.logs[0])).toEqual({ event: 'kv_write_failed', id: 21, error: 'kv put limit' });
  });

  it('logs kv_read_failed and fetches once for 10 requests when the KV get rejects', async () => {
    const f = setup({
      cache: {
        get: async () => {
          throw new Error('kv read limit');
        },
        put: async () => undefined,
      },
    });
    for (let i = 0; i < 10; i++) expect((await handle(get('/books/22'), f.deps)).status).toBe(200);
    expect(f.fetchCalls).toEqual([22]);
    expect(f.logs).toHaveLength(1);
    expect(JSON.parse(f.logs[0])).toEqual({ event: 'kv_read_failed', id: 22, error: 'kv read limit' });
  });

  it('falls back to console.error when no log is given', async () => {
    const f = setup(failingPut());
    f.deps.log = undefined;
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect((await handle(get('/books/23'), f.deps)).status).toBe(200);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(spy.mock.calls[0][0])).event).toBe('kv_write_failed');
    } finally {
      spy.mockRestore();
    }
  });

  it('fetches a missing id once in 10 requests within the hour, and once more after it', async () => {
    const f = setup({}, { missing: [31] });
    for (let i = 0; i < 10; i++) expect((await handle(get('/books/31'), f.deps)).status).toBe(404);
    expect(f.fetchCalls).toEqual([31]);
    f.clock.now += HOUR + 1;
    expect((await handle(get('/books/31'), f.deps)).status).toBe(404);
    expect(f.fetchCalls).toEqual([31, 31]);
  });

  it('does not remember a 502: the next request fetches again', async () => {
    let calls = 0;
    const f = setup({
      source: {
        fetchText: async () => {
          calls += 1;
          throw new Error('down');
        },
      },
    });
    await handle(get('/books/32'), f.deps);
    await handle(get('/books/32'), f.deps);
    expect(calls).toBe(2);
  });

  it('maps BookTooLargeError to 422 "Book is too large" and remembers it for a day', async () => {
    let calls = 0;
    const f = setup({
      source: {
        fetchText: async (id) => {
          calls += 1;
          throw new BookTooLargeError(id);
        },
      },
    });
    const res = await handle(get('/books/33'), f.deps);
    expect(res.status).toBe(422);
    expect(res.headers.get('cache-control')).toBe('public, max-age=86400');
    expect(await res.json()).toEqual({ error: 'Book is too large' });
    await handle(get('/books/33'), f.deps);
    expect(calls).toBe(1);
    f.clock.now += DAY + 1;
    await handle(get('/books/33'), f.deps);
    expect(calls).toBe(2);
  });

  it('keeps a remembered failure out of the in-flight and KV paths (no KV read)', async () => {
    const f = setup({}, { missing: [34] });
    let reads = 0;
    f.deps.cache = { get: async () => (reads++, null), put: async () => undefined };
    await handle(get('/books/34'), f.deps);
    await handle(get('/books/34'), f.deps);
    expect(reads).toBe(1);
  });

  it('keeps the error cache-control no-store for 400, 405 and 502', async () => {
    const f = setup({
      source: {
        fetchText: async () => {
          throw new Error('down');
        },
      },
    });
    expect((await handle(get('/books/abc'), f.deps)).headers.get('cache-control')).toBe('no-store');
    const post = await handle(new Request('https://books.test/books/1', { method: 'POST' }), f.deps);
    expect(post.headers.get('cache-control')).toBe('no-store');
    expect((await handle(get('/books/35'), f.deps)).headers.get('cache-control')).toBe('no-store');
  });

  describe('LRU by bytes', () => {
    const size = toBuffer(bookText(41)).byteLength; // every test book has the same length for 2-digit ids
    const fromMemory = async (f: Fakes, id: number) => {
      const before = f.fetchCalls.length;
      await handle(get(`/books/${id}`), f.deps);
      return f.fetchCalls.length === before;
    };

    it('evicts the least recently used book when the byte limit is passed', async () => {
      const f = setup({}, { maxBytes: size * 2 });
      f.deps.cache = { get: async () => null, put: async () => undefined };
      await handle(get('/books/41'), f.deps);
      await handle(get('/books/42'), f.deps);
      await handle(get('/books/43'), f.deps); // evicts 41
      expect(f.fetchCalls).toEqual([41, 42, 43]);
      expect(await fromMemory(f, 43)).toBe(true);
      expect(await fromMemory(f, 42)).toBe(true);
      expect(await fromMemory(f, 41)).toBe(false);
    });

    it('refreshes recency when a book is read again', async () => {
      const f = setup({}, { maxBytes: size * 2 });
      f.deps.cache = { get: async () => null, put: async () => undefined };
      await handle(get('/books/41'), f.deps);
      await handle(get('/books/42'), f.deps);
      await handle(get('/books/41'), f.deps); // 42 is now the oldest
      await handle(get('/books/43'), f.deps); // evicts 42
      expect(await fromMemory(f, 41)).toBe(true);
      expect(await fromMemory(f, 43)).toBe(true);
      expect(await fromMemory(f, 42)).toBe(false);
    });

    it('serves a book bigger than maxBytes but does not keep it', async () => {
      const f = setup({}, { maxBytes: size - 1 });
      f.deps.cache = { get: async () => null, put: async () => undefined };
      const res = await handle(get('/books/41'), f.deps);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(bookText(41));
      expect(f.memory.book(41)).toBeNull();
      await handle(get('/books/41'), f.deps);
      expect(f.fetchCalls).toEqual([41, 41]);
    });

    it('keeps a book of exactly maxBytes', async () => {
      const f = setup({}, { maxBytes: size });
      await handle(get('/books/41'), f.deps);
      expect(f.memory.book(41)).not.toBeNull();
    });
  });

  describe('failure cap', () => {
    const notFound = { ok: false, status: 404, error: 'Book not found' } as const;

    it('drops the oldest remembered failure past 10,000', () => {
      const clock = { now: 0 };
      const memory = new IsolateMemory(undefined, () => clock.now);
      for (let id = 1; id <= 10_000; id++) memory.keepFailure(id, notFound);
      expect(memory.failure(1)).not.toBeNull();
      memory.keepFailure(10_001, notFound);
      expect(memory.failure(1)).toBeNull();
      expect(memory.failure(2)).not.toBeNull();
      expect(memory.failure(10_001)).not.toBeNull();
    });

    it('does not remember a 502', () => {
      const memory = new IsolateMemory();
      memory.keepFailure(1, { ok: false, status: 502, error: 'x' });
      expect(memory.failure(1)).toBeNull();
    });
  });
});

describe('looksLikeGutenberg', () => {
  it('is true for a text with the marker and false for one without', () => {
    expect(looksLikeGutenberg(toBuffer(`${MARKER}\n`))).toBe(true);
    expect(looksLikeGutenberg(toBuffer('plain text'))).toBe(false);
  });
});

describe('removed routes', () => {
  it('no longer serves /search', async () => {
    const res = await handle(get('/search?q=moby'), setup().deps);
    expect(res.status).toBe(404);
  });
});

describe('other routes', () => {
  it('GET /health returns ok', async () => {
    const res = await handle(get('/health'), setup().deps);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('ok');
  });

  it.each(['/', '/nope', '/books', '/books/1/extra'])('404 for %s', async (path) => {
    const res = await handle(get(path), setup().deps);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: expect.any(String) });
  });

  it.each(['POST', 'PUT', 'DELETE'])('405 for %s', async (method) => {
    const res = await handle(new Request('https://books.test/books/1', { method }), setup().deps);
    expect(res.status).toBe(405);
    expect(await res.json()).toEqual({ error: expect.any(String) });
  });
});

describe('CORS', () => {
  it('allows a listed origin and always varies on origin', async () => {
    const res = await handle(get('/books/1', { origin: ORIGIN }), setup().deps);
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(res.headers.get('vary')).toBe('origin');
  });

  it('omits the allow header for an unlisted origin', async () => {
    const res = await handle(get('/books/1', { origin: 'https://evil.example' }), setup().deps);
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(res.headers.get('vary')).toBe('origin');
  });

  it('adds CORS headers to error responses too', async () => {
    const res = await handle(get('/books/abc', { origin: ORIGIN }), setup().deps);
    expect(res.status).toBe(400);
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
  });

  it('answers OPTIONS preflight for an allowed origin', async () => {
    const req = new Request('https://books.test/books/1', { method: 'OPTIONS', headers: { origin: ORIGIN } });
    const res = await handle(req, setup().deps);
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(res.headers.get('access-control-allow-methods')).toContain('GET');
  });

  it('answers OPTIONS without allow-origin for an unlisted origin', async () => {
    const req = new Request('https://books.test/books/1', { method: 'OPTIONS', headers: { origin: 'https://evil.example' } });
    const res = await handle(req, setup().deps);
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });
});
