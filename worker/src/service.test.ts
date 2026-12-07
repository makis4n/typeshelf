import { describe, expect, it } from 'vitest';
import { handle, looksLikeGutenberg, MAX_BOOK_BYTES, type Deps } from './service';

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
}

function setup(
  overrides: Partial<Deps> = {},
  opts: { missing?: number[]; delay?: boolean; bytes?: ArrayBuffer } = {},
): Fakes {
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
    allowedOrigins: [ORIGIN],
    ...overrides,
  };
  return { deps, store, fetchCalls };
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

  it('returns 404 for an unknown book and does not cache it', async () => {
    const f = setup({}, { missing: [5] });
    const res = await handle(get('/books/5'), f.deps);
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ error: expect.any(String) });
    expect(f.store.size).toBe(0);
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
    expect(await res.json()).toEqual({ error: expect.any(String) });
    expect(f.store.size).toBe(0);
    fail = false;
    expect((await handle(get('/books/9'), f.deps)).status).toBe(200);
  });

  it('returns 422 when the text has no Gutenberg start marker, and does not cache it', async () => {
    const f = setup({}, { bytes: toBuffer('<html>Not a book</html>') });
    const res = await handle(get('/books/3'), f.deps);
    expect(res.status).toBe(422);
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ error: expect.any(String) });
    expect(f.store.size).toBe(0);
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
