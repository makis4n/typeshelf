import { MAX_BOOK_BYTES, type BookSource } from './service';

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
 * Fetches from each mirror in turn until one has the book.
 *
 * Resolves to `null` only when every mirror answers 404, since a mirror can be
 * a day behind on new books. Rejects when no mirror has it and at least one
 * failed, so the request can be retried later instead of saying "not found".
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
            signal: AbortSignal.timeout(TIMEOUT_MS),
          });
          if (response.status === 404) continue;
          if (!response.ok) {
            failed = true;
            continue;
          }
          const length = Number(response.headers.get('content-length'));
          if (length > MAX_BOOK_BYTES) {
            await response.body?.cancel();
            throw new Error(`book ${id} is ${length} bytes`);
          }
          return await response.arrayBuffer();
        } catch {
          failed = true;
        }
      }
      if (failed) throw new Error(`no mirror returned book ${id}`);
      return null;
    },
  };
}
