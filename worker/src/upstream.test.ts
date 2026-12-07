import { describe, expect, it } from 'vitest';
import { MAX_BOOK_BYTES } from './service';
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

  it('skips a mirror whose content-length is over the max and tries the next', async () => {
    const { source, calls } = setup([ok('huge', { 'content-length': String(MAX_BOOK_BYTES + 1) }), ok('second')]);
    expect(decode(await source.fetchText(1342))).toBe('second');
    expect(calls).toHaveLength(2);
  });

  it('rejects when the only mirror that answered is over the max', async () => {
    const { source } = setup([ok('huge', { 'content-length': String(MAX_BOOK_BYTES + 1) }), status(404)]);
    await expect(source.fetchText(1342)).rejects.toThrow();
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

describe('MIRRORS', () => {
  it('builds the two expected URLs for book 1342', () => {
    expect(MIRRORS.map((url) => url(1342))).toEqual([
      'https://mirror.cs.odu.edu/gutenberg-epub/1342/pg1342.txt',
      'https://gutenberg.pglaf.org/cache/epub/1342/pg1342.txt',
    ]);
  });
});
