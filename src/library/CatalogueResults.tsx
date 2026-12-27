import { createEffect, createSignal, For, on, onCleanup, Show } from 'solid-js';
import type { Book } from '../book/types';
import type { CatalogueEntry } from '../gutenberg/catalogue';
import { fetchBook, fetchErrorMessage, gutenbergId } from '../gutenberg/fetchBook';
import { searchCatalogue } from '../gutenberg/search';
import { NOT_SAVED_NOTICE } from '../import/errors';
import { bookStore } from '../store/shared';

const SHOWN = 20;
/** Long enough to skip the searches between the letters of a word, short enough not to be noticed. */
const PAUSE_MS = 120;

const languages = new Intl.DisplayNames(['en'], { type: 'language' });

/** "French", or "English, French" for "en; fr". A code nobody knows is shown as it is. */
function languageNames(codes: string): string {
  return codes
    .split(';')
    .map((code) => code.trim())
    .filter((code) => code !== '')
    .map((code) => {
      try {
        return languages.of(code) ?? code;
      } catch {
        return code;
      }
    })
    .join(', ');
}

/**
 * What the library shows while there is something in its search box: books
 * from Project Gutenberg's catalogue. Starting one gets it onto this device
 * first. Leaving the library, changing the search or starting another book
 * calls that off.
 */
export function CatalogueResults(props: {
  query: string;
  /** What the button of a book already on this device says, or undefined for a book that is not. */
  actionFor: (bookId: string) => string | undefined;
  /** Carry on with a book already on this device. */
  onKept: (bookId: string) => void;
  /** A book was put on this device without being opened. */
  onStored: () => void;
  /** Type a book that has just been fetched. */
  onType: (book: Book) => void;
}) {
  const [found, setFound] = createSignal<CatalogueEntry[] | null>(null);
  const [failed, setFailed] = createSignal(false);
  const [fetching, setFetching] = createSignal<number | null>(null);
  /** What went wrong with one book, shown under it. */
  const [problem, setProblem] = createSignal<{ id: number; text: string } | null>(null);
  /** A book the browser would not keep. Its button types this copy. */
  let unsaved: Book | undefined;

  let turn = 0;
  const search = async (query: string) => {
    const mine = ++turn;
    try {
      const entries = await searchCatalogue(query, SHOWN + 1);
      if (mine !== turn) return;
      setFound(entries);
      setFailed(false);
    } catch (error) {
      if (mine !== turn) return;
      console.error(error);
      setFailed(true);
    }
  };
  let current: AbortController | undefined;
  createEffect(
    on(
      () => props.query,
      (query) => {
        // A book must not open over a search that has moved on.
        current?.abort();
        setFetching(null);
        const timer = setTimeout(() => void search(query), PAUSE_MS);
        onCleanup(() => clearTimeout(timer));
      },
    ),
  );

  onCleanup(() => {
    turn++;
    current?.abort();
  });

  const start = async (entry: CatalogueEntry) => {
    const id = gutenbergId(entry.id);
    if (unsaved?.id === id) return props.onType(unsaved);
    if (props.actionFor(id) !== undefined) return props.onKept(id);

    current?.abort();
    const mine = (current = new AbortController());
    setFetching(entry.id);
    setProblem(null);
    try {
      const { book, stored } = await fetchBook(bookStore(), entry, { signal: mine.signal });
      if (mine.signal.aborted) {
        // Called off too late: it is on the device now, so the shelf should list it.
        if (stored) props.onStored();
        return;
      }
      if (stored) return props.onType(book);
      // Said before the book opens, as the library is gone after that.
      unsaved = book;
      setProblem({ id: entry.id, text: NOT_SAVED_NOTICE });
    } catch (error) {
      if (mine.signal.aborted) return;
      console.error(error);
      setProblem({ id: entry.id, text: fetchErrorMessage(error) });
    } finally {
      if (current === mine) setFetching(null);
    }
  };

  const shown = () => (found() ?? []).slice(0, SHOWN);
  /** Gutenberg has several editions of some books. Where two look the same here, their numbers tell them apart. */
  const hasTwin = (entry: CatalogueEntry) =>
    shown().some(
      (other) =>
        other.id !== entry.id &&
        other.title === entry.title &&
        other.author === entry.author &&
        other.language === entry.language,
    );
  const status = () => {
    const entries = found();
    if (failed()) return '';
    if (entries === null) return 'Searching…';
    if (entries.length === 0) return 'No e-books found.';
    if (entries.length > SHOWN) return `The first ${SHOWN} matches. Add a word to narrow them down.`;
    return entries.length === 1 ? '1 match' : `${entries.length} matches`;
  };

  return (
    <section aria-label="Search results">
      <h2 class="shelf-heading">Project Gutenberg</h2>
      <p class="shelf-about" role="status">
        {status()}
      </p>
      <Show
        when={!failed()}
        fallback={
          <p class="shelf-problem" role="alert">
            The list of e-books could not be loaded. Check your connection and{' '}
            <button type="button" onClick={() => void search(props.query)}>
              try again
            </button>
          </p>
        }
      >
        <ul class="shelf-list">
          <For each={shown()}>
            {(entry) => {
              const action = () => props.actionFor(gutenbergId(entry.id)) ?? 'Start';
              const busy = () => fetching() === entry.id;
              const about = () =>
                [
                  entry.author,
                  entry.language === 'en' ? '' : languageNames(entry.language),
                  hasTwin(entry) ? `No. ${entry.id}` : '',
                ]
                  .filter(Boolean)
                  .join(' · ');
              return (
                <li class="shelf-row" data-book={gutenbergId(entry.id)}>
                  <div class="shelf-book">
                    <span class="shelf-title">{entry.title || 'Untitled'}</span>
                    <span class="shelf-about">{about()}</span>
                    <Show when={problem()?.id === entry.id}>
                      <span class="shelf-problem" role="alert">
                        {problem()?.text}
                      </span>
                    </Show>
                  </div>
                  <button
                    type="button"
                    aria-label={busy() ? `Getting ${entry.title}` : `${action()} ${entry.title}`}
                    aria-disabled={busy()}
                    onClick={() => {
                      if (!busy()) void start(entry);
                    }}
                  >
                    {busy() ? 'Getting…' : action()}
                  </button>
                </li>
              );
            }}
          </For>
        </ul>
      </Show>
    </section>
  );
}
