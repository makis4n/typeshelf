import { BookTooLargeError, MAX_BOOK_BYTES, type BookSource } from './service';

/**
 * Project Gutenberg asks automated tools to use its mirrors, never
 * www.gutenberg.org (gutenberg.org/policy/robot_access.html and
 * /policy/terms_of_use.html, read 7 Dec 2026). These two carry the generated
 * collection, where every book's UTF-8 text is at `<id>/pg<id>.txt`.
 * The first is fast; the second is Project Gutenberg's own mirror.
 */
export const MIRRORS: readonly ((id: number) => string)[] = [
  (id) => `https://mirror.cs.odu.edu/gutenberg-epub/${id}/pg${id}.txt`,
  (id) => `https://gutenberg.pglaf.org/cache/epub/${id}/pg${id}.txt`,
];

/** Gutenberg asks automated clients to name themselves with a contact address. */
export const USER_AGENT = 'typeshelf-books/1 (+https://github.com/makis4n/typeshelf)';
const TIMEOUT_MS = 20_000;

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Reads a response body, but stops as soon as it passes `MAX_BOOK_BYTES`: a
 * body sent in chunks has no content-length to check first.
 *
 * @throws BookTooLargeError When the declared or the actual length is over the limit.
 */
async function readCapped(response: Response, id: number): Promise<ArrayBuffer> {
  if (Number(response.headers.get('content-length')) > MAX_BOOK_BYTES) {
    await response.body?.cancel();
    throw new BookTooLargeError(id);
  }
  if (response.body === null) return new ArrayBuffer(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BOOK_BYTES) {
      await reader.cancel();
      throw new BookTooLargeError(id);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes.buffer;
}

/**
 * Fetches from each mirror in turn until one has the book.
 *
 * Resolves to `null` only when every mirror answers 404, since a mirror can be
 * a day behind on new books. Rejects when no mirror has it and at least one
 * failed, so the request can be retried later instead of saying "not found",
 * and with `BookTooLargeError` as soon as a mirror's copy is too large.
 * Redirects are not followed: one could lead to www.gutenberg.org, which
 * automated tools must not use. A redirect counts as a failed mirror.
 *
 * @param fetchFn The fetch to use; the global one by default.
 * @param mirrors URL builders, tried in order.
 */
export function mirrorSource(fetchFn: Fetch = fetch, mirrors = MIRRORS): BookSource {
  return {
    async fetchText(id) {
      let failed = false;
      for (const url of mirrors) {
        try {
          const response = await fetchFn(url(id), {
            headers: { 'user-agent': USER_AGENT },
            redirect: 'manual',
            signal: AbortSignal.timeout(TIMEOUT_MS),
          });
          if (response.status === 404) continue;
          if (!response.ok) {
            await response.body?.cancel();
            failed = true;
            continue;
          }
          return await readCapped(response, id);
        } catch (error) {
          if (error instanceof BookTooLargeError) throw error;
          failed = true;
        }
      }
      if (failed) throw new Error(`no mirror returned book ${id}`);
      return null;
    },
  };
}
