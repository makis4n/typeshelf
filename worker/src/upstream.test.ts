import { describe, expect, it } from 'vitest';
import { BookTooLargeError, MAX_BOOK_BYTES } from './service';
import { MIRRORS, USER_AGENT, mirrorSource } from './upstream';

type Reply = Response | Error;

function setup(replies: Reply[]) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchFn = async (url: string, init?: RequestInit): Promise<Response> => {
    const reply = replies[calls.length];
    calls.push({ url, init });
    if (reply === undefined) throw new Error('unexpected extra fetch');
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return { source: mirrorSource(fetchFn), calls };
}

const ok = (text: string, headers: Record<string, string> = {}) => new Response(text, { status: 200, headers });
const status = (code: number) => new Response('x', { status: code });
const decode = (b: ArrayBuffer | null) => new TextDecoder().decode(b ?? new ArrayBuffer(0));

describe('mirrorSource', () => {
  it('uses the first mirror when it answers 200 and never calls the second', async () => {
    const { source, calls } = setup([ok('first')]);
    expect(decode(await source.fetchText(1342))).toBe('first');
    expect(calls).toHaveLength(1);
  });

  it('tries the second mirror when the first answers 404', async () => {
    const { source, calls } = setup([status(404), ok('second')]);
    expect(decode(await source.fetchText(1342))).toBe('second');
    expect(calls.map((c) => c.url)).toEqual([MIRRORS[0](1342), MIRRORS[1](1342)]);
  });

  it('resolves to null when every mirror answers 404', async () => {
    const { source, calls } = setup([status(404), status(404)]);
    expect(await source.fetchText(1342)).toBeNull();
    expect(calls).toHaveLength(2);
  });

  it('rejects when the first mirror fails with 500 and the second answers 404', async () => {
    const { source } = setup([status(500), status(404)]);
    await expect(source.fetchText(1342)).rejects.toThrow();
  });

  it('rejects when the first mirror answers 404 and the second fails', async () => {
    const { source } = setup([status(404), status(503)]);
    await expect(source.fetchText(1342)).rejects.toThrow();
  });

  it('falls back to the second mirror when the first answers 500', async () => {
    const { source } = setup([status(500), ok('second')]);
    expect(decode(await source.fetchText(1342))).toBe('second');
  });

  it('falls back to the second mirror when the first fetch throws', async () => {
    const { source } = setup([new Error('network down'), ok('second')]);
    expect(decode(await source.fetchText(1342))).toBe('second');
  });

  it('rejects when every mirror throws', async () => {
    const { source } = setup([new Error('a'), new Error('b')]);
    await expect(source.fetchText(1342)).rejects.toThrow();
  });

  it('throws BookTooLargeError for a content-length over the max and does not try the next mirror', async () => {
    const { source, calls } = setup([ok('huge', { 'content-length': String(MAX_BOOK_BYTES + 1) }), ok('second')]);
    await expect(source.fetchText(1342)).rejects.toBeInstanceOf(BookTooLargeError);
    expect(calls).toHaveLength(1);
  });

  it('accepts a content-length of exactly the max', async () => {
    const { source } = setup([ok('fine', { 'content-length': String(MAX_BOOK_BYTES) })]);
    expect(decode(await source.fetchText(1342))).toBe('fine');
  });

  it('returns the exact bytes including non-ASCII UTF-8', async () => {
    const text = '“café”';
    const { source } = setup([ok(text)]);
    expect(decode(await source.fetchText(1342))).toBe(text);
  });

  it('sends the user-agent header and an abort signal on every request', async () => {
    const { source, calls } = setup([status(404), ok('second')]);
    await source.fetchText(1342);
    for (const call of calls) {
      expect(new Headers(call.init?.headers).get('user-agent')).toBe(USER_AGENT);
      expect(call.init?.signal).toBeInstanceOf(AbortSignal);
    }
  });
});

function stream(chunks: Uint8Array[], pulled: { count: number }, headers: Record<string, string> = {}) {
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i >= chunks.length) return controller.close();
      pulled.count += 1;
      controller.enqueue(chunks[i++]);
    },
  });
  return new Response(body, { status: 200, headers });
}

describe('mirrorSource body reading and redirects', () => {
  it('rejects a chunked body over the max with BookTooLargeError without reading it all', async () => {
    const chunk = new Uint8Array(1024 * 1024);
    const chunks = Array.from({ length: 40 }, () => chunk);
    const pulled = { count: 0 };
    const { source, calls } = setup([stream(chunks, pulled), ok('second')]);
    await expect(source.fetchText(1342)).rejects.toBeInstanceOf(BookTooLargeError);
    expect(pulled.count).toBeLessThan(40);
    expect(calls).toHaveLength(1);
  });

  it('returns a streamed body of exactly the max intact', async () => {
    const part = MAX_BOOK_BYTES / 4;
    const chunks = [1, 2, 3, 4].map((n) => new Uint8Array(part).fill(n));
    const { source } = setup([stream(chunks, { count: 0 })]);
    const bytes = new Uint8Array((await source.fetchText(1342)) as ArrayBuffer);
    expect(bytes.byteLength).toBe(MAX_BOOK_BYTES);
    expect(bytes[0]).toBe(1);
    expect(bytes[part]).toBe(2);
    expect(bytes[2 * part]).toBe(3);
    expect(bytes[MAX_BOOK_BYTES - 1]).toBe(4);
  });

  it('rejects a streamed body one byte over the max', async () => {
    const chunks = [new Uint8Array(MAX_BOOK_BYTES), new Uint8Array(1)];
    const { source } = setup([stream(chunks, { count: 0 })]);
    await expect(source.fetchText(1342)).rejects.toBeInstanceOf(BookTooLargeError);
  });

  it('reassembles a multi-chunk body byte-exactly', async () => {
    const enc = new TextEncoder().encode('“café” ünï');
    // split inside multi-byte characters
    const chunks = [enc.slice(0, 2), enc.slice(2, 3), enc.slice(3, 9), enc.slice(9)];
    const { source } = setup([stream(chunks, { count: 0 })]);
    expect(new Uint8Array((await source.fetchText(1342)) as ArrayBuffer)).toEqual(enc);
  });

  it('returns an empty buffer for a 200 with no body', async () => {
    const { source } = setup([new Response(null, { status: 200 })]);
    const bytes = await source.fetchText(1342);
    expect(bytes).not.toBeNull();
    expect(bytes?.byteLength).toBe(0);
  });

  it("passes redirect: 'manual' on every request", async () => {
    const { source, calls } = setup([status(404), ok('second')]);
    await source.fetchText(1342);
    expect(calls).toHaveLength(2);
    for (const call of calls) expect(call.init?.redirect).toBe('manual');
  });

  it('tries the second mirror when the first answers 301', async () => {
    const { source, calls } = setup([new Response(null, { status: 301, headers: { location: 'https://www.gutenberg.org/x' } }), ok('second')]);
    expect(decode(await source.fetchText(1342))).toBe('second');
    expect(calls).toHaveLength(2);
  });

  it('rejects, not null, when both mirrors answer 301', async () => {
    const redirect = () => new Response(null, { status: 301, headers: { location: 'https://www.gutenberg.org/x' } });
    const { source } = setup([redirect(), redirect()]);
    await expect(source.fetchText(1342)).rejects.toThrow();
  });

  it('cancels the body of a non-ok response', async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        c.enqueue(new Uint8Array(1));
      },
      cancel() {
        cancelled = true;
      },
    });
    const { source } = setup([new Response(body, { status: 500 }), ok('second')]);
    await source.fetchText(1342);
    expect(cancelled).toBe(true);
  });
});

describe('MIRRORS', () => {
  it('builds the two expected URLs for book 1342', () => {
    expect(MIRRORS.map((url) => url(1342))).toEqual([
      'https://mirror.cs.odu.edu/gutenberg-epub/1342/pg1342.txt',
      'https://gutenberg.pglaf.org/cache/epub/1342/pg1342.txt',
    ]);
  });
});
