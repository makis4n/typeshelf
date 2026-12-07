/**
 * The book service: fetches a Project Gutenberg book's plain text once from a
 * mirror, caches the bytes, and serves the cached copy afterwards.
 *
 * It serves the raw text, not a cleaned `Book`: on the Workers Free plan a
 * request gets 10 ms of CPU, and cleaning a novel takes longer than that. The
 * browser cleans the text with the same code it uses for imports.
 */

/** Stores a book's raw UTF-8 text, keyed by Gutenberg id. */
export interface BookCache {
  get(id: number): Promise<ArrayBuffer | null>;
  put(id: number, bytes: ArrayBuffer): Promise<void>;
}

/** Where raw book text comes from. */
export interface BookSource {
  /** Resolves to the raw UTF-8 bytes, or `null` when no such book exists. Rejects on upstream failure. */
  fetchText(id: number): Promise<ArrayBuffer | null>;
}

export interface Deps {
  cache: BookCache;
  source: BookSource;
  allowedOrigins: string[];
}

/** War and Peace is 3.3 MB; KV takes values up to 25 MiB. */
export const MAX_BOOK_BYTES = 16 * 1024 * 1024;
/** How far into the file the start marker must appear. */
const MARKER_WINDOW = 64 * 1024;
const START_MARKER = /^\s*\*{3}\s*START OF (?:THE|THIS)\s+PROJECT GUTENBERG/imu;
const BOOK_CACHE_CONTROL = 'public, max-age=86400, immutable';

type LoadResult = { ok: true; bytes: ArrayBuffer } | { ok: false; status: 404 | 422 | 502; error: string };

// One upstream fetch per id per isolate, however many requests miss at once.
const inFlight = new Map<number, Promise<LoadResult>>();

function corsHeaders(request: Request, deps: Deps): Record<string, string> {
  const headers: Record<string, string> = { vary: 'origin' };
  const origin = request.headers.get('origin');
  if (origin !== null && deps.allowedOrigins.includes(origin)) {
    headers['access-control-allow-origin'] = origin;
  }
  return headers;
}

function errorResponse(status: number, error: string, cors: Record<string, string>): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...cors },
  });
}

function bookResponse(bytes: ArrayBuffer, cors: Record<string, string>): Response {
  return new Response(bytes, {
    status: 200,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': BOOK_CACHE_CONTROL, ...cors },
  });
}

/** True when the start of the file has a "*** START OF THE PROJECT GUTENBERG EBOOK" line. */
export function looksLikeGutenberg(bytes: ArrayBuffer): boolean {
  const head = new TextDecoder('utf-8').decode(bytes.slice(0, MARKER_WINDOW));
  return START_MARKER.test(head);
}

async function loadFromUpstream(id: number, deps: Deps): Promise<LoadResult> {
  let bytes: ArrayBuffer | null;
  try {
    bytes = await deps.source.fetchText(id);
  } catch {
    return { ok: false, status: 502, error: 'Upstream fetch failed' };
  }
  if (bytes === null) return { ok: false, status: 404, error: 'Book not found' };
  if (bytes.byteLength > MAX_BOOK_BYTES) return { ok: false, status: 422, error: 'Book is too large' };
  if (!looksLikeGutenberg(bytes)) return { ok: false, status: 422, error: 'Not a Project Gutenberg text' };

  // A failed write only costs a refetch next time, so it must not fail the request.
  try {
    await deps.cache.put(id, bytes);
  } catch {
    // ignored on purpose
  }
  return { ok: true, bytes };
}

function load(id: number, deps: Deps): Promise<LoadResult> {
  const existing = inFlight.get(id);
  if (existing) return existing;
  const started = loadFromUpstream(id, deps).finally(() => inFlight.delete(id));
  inFlight.set(id, started);
  return started;
}

async function handleBook(rawId: string, deps: Deps, cors: Record<string, string>): Promise<Response> {
  if (!/^[1-9]\d{0,6}$/u.test(rawId)) {
    return errorResponse(400, 'Book id must be a positive integer of up to 7 digits', cors);
  }
  const id = Number(rawId);

  let cached: ArrayBuffer | null = null;
  try {
    cached = await deps.cache.get(id);
  } catch {
    // A broken cache read falls through to a fresh fetch.
  }
  if (cached !== null) return bookResponse(cached, cors);

  const result = await load(id, deps);
  if (!result.ok) return errorResponse(result.status, result.error, cors);
  return bookResponse(result.bytes, cors);
}

/**
 * Handles one book-service request.
 *
 * Routes: `GET /books/:id` (the raw text), `GET /health`.
 *
 * @param request Incoming request.
 * @param deps Injected cache, upstream source and CORS allow-list.
 * @returns The response; never rejects for expected failures, which become JSON `{ error }`.
 */
export async function handle(request: Request, deps: Deps): Promise<Response> {
  const cors = corsHeaders(request, deps);

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...cors,
        'access-control-allow-methods': 'GET, OPTIONS',
        'access-control-allow-headers': 'content-type',
        'access-control-max-age': '86400',
      },
    });
  }
  if (request.method !== 'GET') {
    return errorResponse(405, 'Method not allowed', { ...cors, allow: 'GET, OPTIONS' });
  }

  const url = new URL(request.url);
  if (url.pathname === '/health') {
    return new Response('ok', {
      status: 200,
      headers: { ...cors, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
    });
  }
  const match = /^\/books\/([^/]+)$/u.exec(url.pathname);
  if (match) return handleBook(match[1], deps, cors);
  return errorResponse(404, 'Not found', cors);
}
