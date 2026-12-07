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
  /** This isolate's memory of recent books and failures; create one per isolate, not per request. */
  memory: IsolateMemory;
  allowedOrigins: string[];
  /** Receives one JSON line per cache failure. Defaults to `console.error`, which Workers Logs records. */
  log?: (line: string) => void;
}

/** Thrown by a `BookSource` when the book is larger than `MAX_BOOK_BYTES`. */
export class BookTooLargeError extends Error {
  constructor(id: number) {
    super(`book ${id} is larger than ${MAX_BOOK_BYTES} bytes`);
    this.name = 'BookTooLargeError';
  }
}

/** War and Peace is 3.3 MB; KV takes values up to 25 MiB. */
export const MAX_BOOK_BYTES = 16 * 1024 * 1024;
/** How far into the file the start marker must appear. */
const MARKER_WINDOW = 64 * 1024;
const START_MARKER = /^\s*\*{3}\s*START OF (?:THE|THIS)\s+PROJECT GUTENBERG/imu;
const BOOK_CACHE_CONTROL = 'public, max-age=86400, immutable';

type Failure = { ok: false; status: 404 | 422 | 502; error: string };
type LoadResult = { ok: true; bytes: ArrayBuffer } | Failure;

/** Books an isolate keeps in memory. An isolate gets 128 MB; War and Peace is 3.3 MB. */
const MEMORY_BYTES = 32 * 1024 * 1024;
/** How long a missing book is remembered. Short, because a mirror can be a day behind on new books. */
const MISSING_TTL_MS = 60 * 60 * 1000;
/** How long a refused text (too large, or not a Gutenberg file) is remembered. */
const REFUSED_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_REMEMBERED_FAILURES = 10_000;

/**
 * What one isolate remembers between requests: the books it served last, and
 * the ids that were missing or refused. It saves KV reads and mirror fetches,
 * and keeps serving popular books when KV's daily limits run out. Best effort:
 * Cloudflare runs many isolates and recycles them.
 */
export class IsolateMemory {
  private readonly books = new Map<number, ArrayBuffer>();
  private bookBytes = 0;
  private readonly failures = new Map<number, { failure: Failure; until: number }>();

  constructor(
    private readonly maxBytes = MEMORY_BYTES,
    private readonly now: () => number = Date.now,
  ) {}

  book(id: number): ArrayBuffer | null {
    const bytes = this.books.get(id);
    if (bytes === undefined) return null;
    // Most recently used last, so eviction takes the oldest first.
    this.books.delete(id);
    this.books.set(id, bytes);
    return bytes;
  }

  keepBook(id: number, bytes: ArrayBuffer): void {
    if (this.books.has(id) || bytes.byteLength > this.maxBytes) return;
    this.books.set(id, bytes);
    this.bookBytes += bytes.byteLength;
    for (const [oldId, old] of this.books) {
      if (this.bookBytes <= this.maxBytes) break;
      this.books.delete(oldId);
      this.bookBytes -= old.byteLength;
    }
  }

  failure(id: number): Failure | null {
    const remembered = this.failures.get(id);
    if (remembered === undefined) return null;
    if (remembered.until > this.now()) return remembered.failure;
    this.failures.delete(id);
    return null;
  }

  /** Remembers a 404 or 422. A 502 is not remembered: the next request should try again. */
  keepFailure(id: number, failure: Failure): void {
    if (failure.status === 502) return;
    if (this.failures.size >= MAX_REMEMBERED_FAILURES) {
      const oldest = this.failures.keys().next();
      if (!oldest.done) this.failures.delete(oldest.value);
    }
    const ttl = failure.status === 404 ? MISSING_TTL_MS : REFUSED_TTL_MS;
    this.failures.set(id, { failure, until: this.now() + ttl });
  }
}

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
  // Browsers may keep a missing or refused book's answer as long as this isolate does.
  const cacheControl =
    status === 404 ? `public, max-age=${MISSING_TTL_MS / 1000}` : status === 422 ? `public, max-age=${REFUSED_TTL_MS / 1000}` : 'no-store';
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': cacheControl, ...cors },
  });
}

/** Logs a cache failure as one JSON line, so Workers Logs can count them. */
function logCacheFailure(deps: Deps, event: 'kv_read_failed' | 'kv_write_failed', id: number, error: unknown): void {
  const line = JSON.stringify({ event, id, error: error instanceof Error ? error.message : String(error) });
  (deps.log ?? console.error)(line);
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
  } catch (error) {
    if (error instanceof BookTooLargeError) return { ok: false, status: 422, error: 'Book is too large' };
    return { ok: false, status: 502, error: 'Upstream fetch failed' };
  }
  if (bytes === null) return { ok: false, status: 404, error: 'Book not found' };
  if (bytes.byteLength > MAX_BOOK_BYTES) return { ok: false, status: 422, error: 'Book is too large' };
  if (!looksLikeGutenberg(bytes)) return { ok: false, status: 422, error: 'Not a Project Gutenberg text' };

  // A failed write (KV's daily write limit, say) must not fail the request. The isolate's memory
  // still holds the book, and the log shows the failure.
  try {
    await deps.cache.put(id, bytes);
  } catch (error) {
    logCacheFailure(deps, 'kv_write_failed', id, error);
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

  const inMemory = deps.memory.book(id);
  if (inMemory !== null) return bookResponse(inMemory, cors);
  const failed = deps.memory.failure(id);
  if (failed !== null) return errorResponse(failed.status, failed.error, cors);

  let cached: ArrayBuffer | null = null;
  try {
    cached = await deps.cache.get(id);
  } catch (error) {
    // A broken cache read (KV's daily read limit, say) falls through to a fresh fetch.
    logCacheFailure(deps, 'kv_read_failed', id, error);
  }
  if (cached !== null) {
    deps.memory.keepBook(id, cached);
    return bookResponse(cached, cors);
  }

  const result = await load(id, deps);
  if (!result.ok) {
    deps.memory.keepFailure(id, result);
    return errorResponse(result.status, result.error, cors);
  }
  deps.memory.keepBook(id, result.bytes);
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
