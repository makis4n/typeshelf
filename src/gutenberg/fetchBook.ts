/**
 * Gets a Project Gutenberg book onto this device: its raw text from the book
 * service (`worker/`), cleaned in the background, kept like an imported book.
 */

import type { Book } from '../book/types';
import { parseInBackground } from '../import/background';
import { ImportError } from '../import/errors';
import type { GutenbergText } from '../import/job';
import type { BookStore } from '../store/books';
import type { CatalogueEntry } from './catalogue';

const LIVE_SERVICE = 'https://typeshelf-books.makis4n.workers.dev';

/** The book service's address. `VITE_BOOKS_URL` points a build at another one, such as a local `wrangler dev`. */
export function bookServiceUrl(env: Record<string, unknown> = import.meta.env): string {
  const url = typeof env.VITE_BOOKS_URL === 'string' ? env.VITE_BOOKS_URL.trim() : '';
  return (url || LIVE_SERVICE).replace(/\/+$/, '');
}

/** The id a Gutenberg book has on every device. */
export const gutenbergId = (id: number): string => `gutenberg:${id}`;

/** The first request for a book waits for a mirror, which can be slow; past this it is not coming. */
export const FETCH_TIMEOUT_MS = 60_000;

export type FetchErrorCode =
  /** Gutenberg has no plain text for this book. */
  | 'missing'
  /** There is a text, but not one that can be typed. */
  | 'unusable'
  /** The service or the connection failed; trying again may work. */
  | 'unreachable';

export class BookFetchError extends Error {
  constructor(
    readonly code: FetchErrorCode,
    detail: string,
  ) {
    super(`${code}: ${detail}`);
    this.name = 'BookFetchError';
  }
}

const MESSAGES: Record<FetchErrorCode, string> = {
  missing: 'Project Gutenberg has no plain text of this book, so it cannot be typed. Try another edition.',
  unusable: 'The text of this book could not be read. Try another edition.',
  unreachable: 'This book could not be fetched. Check your connection and try again.',
};

/** For a failure that says nothing about the book: the background worker did not load, broke or took too long. */
const NOT_THE_BOOK = 'This book could not be prepared. Try again, or reload the page if that does not help.';

/** The sentence shown to the reader for anything thrown while getting a book. */
export function fetchErrorMessage(error: unknown): string {
  if (error instanceof BookFetchError) return MESSAGES[error.code];
  const unusable = error instanceof ImportError && error.code !== 'too-large';
  return unusable ? MESSAGES.unusable : NOT_THE_BOOK;
}

/** Downloads a book's raw text. Rejects with `BookFetchError`, or with the signal's reason once it is aborted. */
async function download(id: number, signal: AbortSignal, timeoutMs: number): Promise<Uint8Array> {
  signal.throwIfAborted();
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal.addEventListener('abort', stop);
  const timer = setTimeout(stop, timeoutMs);
  try {
    const response = await fetch(`${bookServiceUrl()}/books/${id}`, { signal: controller.signal });
    if (!response.ok) {
      const code = response.status === 404 ? 'missing' : response.status === 422 ? 'unusable' : 'unreachable';
      throw new BookFetchError(code, `status ${response.status}`);
    }
    return new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    signal.throwIfAborted();
    throw error instanceof BookFetchError ? error : new BookFetchError('unreachable', String(error));
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}

export interface Fetched {
  book: Book;
  /** False when the browser would not keep the book. It can still be typed until the page closes. */
  stored: boolean;
}

/**
 * Gets a book the reader picked in the search. One already on the device is
 * returned as it is, so its saved place keeps pointing at the same text.
 *
 * Aborting `signal` stops the work and rejects, unless the book is already
 * being saved: then it is kept, and the call resolves.
 */
export async function fetchBook(
  store: BookStore,
  entry: CatalogueEntry,
  {
    signal = new AbortController().signal,
    parse = parseInBackground,
    timeoutMs = FETCH_TIMEOUT_MS,
  }: { signal?: AbortSignal; parse?: (text: GutenbergText, options: { signal: AbortSignal }) => Promise<Book>; timeoutMs?: number } = {},
): Promise<Fetched> {
  const kept = await store.get(gutenbergId(entry.id)).catch(() => undefined);
  if (kept) return { book: kept, stored: true };

  const bytes = await download(entry.id, signal, timeoutMs);
  const cleaned = await parse({ gutenberg: entry.id, bytes }, { signal });
  signal.throwIfAborted();
  // The catalogue's names are what the reader picked, and it lists several authors properly.
  const title = entry.title || cleaned.title;
  const book: Book = {
    ...cleaned,
    title,
    author: entry.author || cleaned.author,
    // Text without a heading is named after the book, so it follows the book's name.
    chapters: cleaned.chapters.map((chapter) => (chapter.title === cleaned.title ? { ...chapter, title } : chapter)),
  };
  try {
    await store.save(book);
    return { book, stored: true };
  } catch {
    return { book, stored: false };
  }
}
