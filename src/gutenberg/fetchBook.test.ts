import { IDBFactory } from 'fake-indexeddb';
import { strToU8 } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '../book/types';
import { ImportError } from '../import/errors';
import { runJob, type GutenbergText } from '../import/job';
import { openBookStore, type BookStore } from '../store/books';
import type { CatalogueEntry } from './catalogue';
import { BookFetchError, bookServiceUrl, fetchBook, fetchErrorMessage, gutenbergId } from './fetchBook';

const LIVE = 'https://typeshelf-books.makis4n.workers.dev';

const RAW = [
  'Title: Header Title',
  '',
  'Author: Header Author',
  '',
  'Language: English',
  '',
  '*** START OF THE PROJECT GUTENBERG EBOOK HEADER TITLE ***',
  '',
  'CHAPTER I',
  '',
  'The boats came home before dark.',
  '',
  'CHAPTER II',
  '',
  'Nobody saw them leave again.',
  '',
  '*** END OF THE PROJECT GUTENBERG EBOOK HEADER TITLE ***',
  '',
].join('\n');

const ENTRY: CatalogueEntry = { id: 42, title: 'Catalogue Title', author: 'Ann One & Bo Two', language: 'en' };

const parse = (text: GutenbergText): Promise<Book> => runJob(text);

const answer = (status = 200, body = RAW) => vi.fn<typeof fetch>(async () => new Response(body, { status }));

/** A fetch that never answers, and fails the way a real one does once its signal aborts. */
const hanging = () =>
  vi.fn<typeof fetch>(
    (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      }),
  );

let store: BookStore;

beforeEach(() => {
  store = openBookStore(new IDBFactory());
  vi.stubEnv('VITE_BOOKS_URL', '');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('bookServiceUrl', () => {
  it('is the live service when nothing is set', () => {
    expect(bookServiceUrl({})).toBe(LIVE);
  });

  it('takes VITE_BOOKS_URL when set', () => {
    expect(bookServiceUrl({ VITE_BOOKS_URL: 'http://localhost:8787' })).toBe('http://localhost:8787');
  });

  it('drops trailing slashes and surrounding spaces', () => {
    expect(bookServiceUrl({ VITE_BOOKS_URL: '  http://localhost:8787//  ' })).toBe('http://localhost:8787');
  });

  it('falls back to the live service for a blank value', () => {
    expect(bookServiceUrl({ VITE_BOOKS_URL: '   ' })).toBe(LIVE);
  });
});

describe('fetchBook', () => {
  it('requests the book from the service by its number', async () => {
    const fetched = answer();
    vi.stubGlobal('fetch', fetched);
    await fetchBook(store, ENTRY, { parse });
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(fetched.mock.calls[0]![0]).toBe(`${LIVE}/books/42`);
  });

  it('saves the book under its Gutenberg id with the catalogue names', async () => {
    vi.stubGlobal('fetch', answer());
    const { book, stored } = await fetchBook(store, ENTRY, { parse });
    expect(stored).toBe(true);
    expect(book).toMatchObject({ id: 'gutenberg:42', title: 'Catalogue Title', author: 'Ann One & Bo Two' });
    expect(book.chapters.map((chapter) => chapter.paragraphs)).toEqual([
      ['The boats came home before dark.'],
      ['Nobody saw them leave again.'],
    ]);
    expect(await store.get(gutenbergId(42))).toEqual(book);
  });

  it("uses the text header's names when the catalogue's are empty", async () => {
    vi.stubGlobal('fetch', answer());
    const { book } = await fetchBook(store, { ...ENTRY, title: '', author: '' }, { parse });
    expect(book).toMatchObject({ title: 'Header Title', author: 'Header Author' });
  });

  it('returns a book already on the device without fetching', async () => {
    vi.stubGlobal('fetch', answer());
    const first = await fetchBook(store, ENTRY, { parse });
    const again = answer();
    vi.stubGlobal('fetch', again);
    const second = await fetchBook(store, { ...ENTRY, title: 'Renamed' }, { parse });
    expect(second).toEqual({ book: first.book, stored: true });
    expect(again).not.toHaveBeenCalled();
  });

  it.each([
    [404, 'missing'],
    [422, 'unusable'],
    [502, 'unreachable'],
  ] as const)('rejects status %i as %s and stores nothing', async (status, code) => {
    vi.stubGlobal('fetch', answer(status, 'no'));
    const failure = fetchBook(store, ENTRY, { parse });
    await expect(failure).rejects.toBeInstanceOf(BookFetchError);
    await expect(failure).rejects.toMatchObject({ code });
    expect(await store.list()).toEqual([]);
  });

  it('rejects a network failure as unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    await expect(fetchBook(store, ENTRY, { parse })).rejects.toMatchObject({ code: 'unreachable' });
  });

  it('gives up after the time limit as unreachable', async () => {
    vi.stubGlobal('fetch', hanging());
    await expect(fetchBook(store, ENTRY, { parse, timeoutMs: 10 })).rejects.toMatchObject({ code: 'unreachable' });
    expect(await store.list()).toEqual([]);
  });

  it('does not fetch when already aborted', async () => {
    const fetched = answer();
    vi.stubGlobal('fetch', fetched);
    const signal = AbortSignal.abort();
    await expect(fetchBook(store, ENTRY, { parse, signal })).rejects.toBe(signal.reason);
    expect(fetched).not.toHaveBeenCalled();
    expect(await store.list()).toEqual([]);
  });

  it("rejects with the signal's reason when aborted during the download", async () => {
    const fetched = hanging();
    vi.stubGlobal('fetch', fetched);
    const controller = new AbortController();
    const failure = fetchBook(store, ENTRY, { parse, signal: controller.signal });
    await vi.waitFor(() => expect(fetched).toHaveBeenCalled());
    controller.abort();
    await expect(failure).rejects.toBe(controller.signal.reason);
    expect(await store.list()).toEqual([]);
  });

  it('stores nothing when aborted during the parse', async () => {
    vi.stubGlobal('fetch', answer());
    const controller = new AbortController();
    const failure = fetchBook(store, ENTRY, {
      signal: controller.signal,
      parse: async (text) => {
        const book = await runJob(text);
        controller.abort();
        return book;
      },
    });
    const error = await failure.catch((thrown: unknown) => thrown);
    expect(controller.signal.aborted).toBe(true);
    expect(error).toBe(controller.signal.reason);
    expect(await store.list()).toEqual([]);
  });

  it('passes on the error of a text that cannot be cleaned and stores nothing', async () => {
    vi.stubGlobal('fetch', answer(200, '<html>not a book</html>'));
    await expect(fetchBook(store, ENTRY, { parse })).rejects.toBeInstanceOf(ImportError);
    expect(await store.list()).toEqual([]);
  });

  it('still returns the book, marked not stored, when saving fails', async () => {
    vi.stubGlobal('fetch', answer());
    const full: BookStore = { ...store, save: () => Promise.reject(new DOMException('full', 'QuotaExceededError')) };
    const { book, stored } = await fetchBook(full, ENTRY, { parse });
    expect(stored).toBe(false);
    expect(book).toMatchObject({ id: 'gutenberg:42', title: 'Catalogue Title' });
  });

  it('fetches when the device cannot be read', async () => {
    const fetched = answer();
    vi.stubGlobal('fetch', fetched);
    const unreadable: BookStore = { ...store, get: () => Promise.reject(new Error('refused')) };
    const { book } = await fetchBook(unreadable, ENTRY, { parse });
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(book.id).toBe('gutenberg:42');
  });

  it('names text without a heading after the catalogue title, and leaves real chapter names alone', async () => {
    const plain = RAW.replace('CHAPTER I\n', '').replace('CHAPTER II\n', '');
    vi.stubGlobal('fetch', answer(200, plain));
    const { book } = await fetchBook(store, ENTRY, { parse });
    expect(book.chapters.map((chapter) => chapter.title)).toEqual(['Catalogue Title']);

    vi.stubGlobal('fetch', answer());
    const { book: headed } = await fetchBook(store, { ...ENTRY, id: 43 }, { parse });
    expect(headed.chapters).toHaveLength(2);
    for (const chapter of headed.chapters) expect(chapter.title).toMatch(/^Chapter/i);
  });

  it('keeps a book called off while it is being saved, and says so', async () => {
    vi.stubGlobal('fetch', answer());
    const controller = new AbortController();
    const saving: BookStore = {
      ...store,
      save: (book) => {
        controller.abort();
        return store.save(book);
      },
    };
    expect(await fetchBook(saving, ENTRY, { parse, signal: controller.signal })).toMatchObject({ stored: true });
    expect(await store.list()).toHaveLength(1);
  });

  it('parses the downloaded bytes with the ebook number', async () => {
    vi.stubGlobal('fetch', answer());
    let job: GutenbergText | undefined;
    await fetchBook(store, ENTRY, { parse: (text) => runJob((job = text)) });
    expect(job).toEqual({ gutenberg: 42, bytes: strToU8(RAW) });
  });
});

describe('fetchErrorMessage', () => {
  it.each([
    ['missing', /no plain text/],
    ['unusable', /could not be read/],
    ['unreachable', /Check your connection/],
  ] as const)('explains a %s book', (code, message) => {
    expect(fetchErrorMessage(new BookFetchError(code, 'x'))).toMatch(message);
  });

  it('calls a text the cleaner refuses unreadable', () => {
    expect(fetchErrorMessage(new ImportError('empty'))).toMatch(/could not be read/);
    expect(fetchErrorMessage(new ImportError('unreadable'))).toMatch(/could not be read/);
  });

  it('does not blame the book when the background worker fails or runs out of time', () => {
    for (const error of [new Error('the import worker failed'), new ImportError('too-large')]) {
      expect(fetchErrorMessage(error)).toMatch(/Try again/);
      expect(fetchErrorMessage(error)).not.toMatch(/another edition/);
    }
  });
});
