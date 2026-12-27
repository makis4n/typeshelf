import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';

/** Rows of the served catalogue: id, title, author, language. */
const CATALOGUE: [number, string, string, string][] = [
  [101, 'The Quiet Harbour', 'Jane Example', 'en'],
  [102, 'Le Phare', 'Anne Exemple', 'fr'],
  [103, 'The Missing Tide', 'Jane Example', 'en'],
  [104, 'The Lamp', 'Ada Quill', 'en'],
  [105, 'The Lamp', 'Ada Quill', 'en'],
  ...Array.from(
    { length: 25 },
    (_, i): [number, string, string, string] => [200 + i, `Almanac number ${i + 1}`, 'Ada Quill', 'en'],
  ),
];

/** Its header names differ from the catalogue's, to show which the library uses. */
const RAW = [
  'Title: Harbour, From The Header',
  '',
  'Author: Header Author',
  '',
  'Language: English',
  '',
  '*** START OF THE PROJECT GUTENBERG EBOOK HARBOUR ***',
  '',
  'CHAPTER I',
  '',
  'The boats came home before dark. Nobody spoke at all.',
  '',
  'CHAPTER II',
  '',
  'It left again at noon.',
  '',
  '*** END OF THE PROJECT GUTENBERG EBOOK HARBOUR ***',
  '',
].join('\n');

const BOOKS = 'https://typeshelf-books.makis4n.workers.dev/books/*';
const CORS = { 'access-control-allow-origin': '*' };

const serveCatalogue = (route: Route) => route.fulfill({ json: CATALOGUE });
const serveBook = (route: Route) => route.fulfill({ contentType: 'text/plain', headers: CORS, body: RAW });

/**
 * Stands in for both services, on the context so the search worker's request is
 * caught too. Returns the address of every book request made.
 */
async function serve(context: BrowserContext): Promise<string[]> {
  const requests: string[] = [];
  await context.route('**/catalogue.json', serveCatalogue);
  await context.route(BOOKS, (route) => {
    requests.push(route.request().url());
    return route.request().url().endsWith('/books/103')
      ? route.fulfill({ status: 404, headers: CORS, body: 'no text' })
      : serveBook(route);
  });
  return requests;
}

const searchBox = (page: Page) => page.getByPlaceholder('Search for e-books...');
const results = (page: Page) => page.getByRole('region', { name: 'Search results', exact: true });
const result = (page: Page, id: number) => results(page).locator(`li.shelf-row[data-book="gutenberg:${id}"]`);
const shelfRow = (page: Page, id: number) => page.locator(`li.shelf-row[data-book="gutenberg:${id}"]`);
const typed = (page: Page) => page.locator('.c.ok');
const letters = (text: string) => text.replace(/\s+/g, '').length;

async function openLibrary(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await expect(page.locator('main.shelf')).toBeVisible();
}

async function search(page: Page, query: string): Promise<void> {
  await page.goto('/');
  await openLibrary(page);
  await searchBox(page).fill(query);
}

/** Starts the harbour book from the results and waits until it is ready to type. */
async function startHarbour(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Start The Quiet Harbour', exact: true }).click();
  await expect(page.locator('.book h1')).toHaveText('The Quiet Harbour');
  await expect(page.locator('.ts')).toHaveClass(/ts-focused/);
}

interface Place {
  chapter: number;
  paragraph: number;
  char: number;
}

/** The place saved on this device for the first book that has one, read straight from IndexedDB. */
async function storedPlace(page: Page): Promise<Place | undefined> {
  return page.evaluate(
    () =>
      new Promise<Place | undefined>((resolve) => {
        const opening = indexedDB.open('typeshelf-user');
        opening.onerror = () => resolve(undefined);
        opening.onsuccess = () => {
          const db = opening.result;
          if (!db.objectStoreNames.contains('progress')) {
            db.close();
            resolve(undefined);
            return;
          }
          const request = db.transaction('progress').objectStore('progress').getAll();
          request.onerror = () => {
            db.close();
            resolve(undefined);
          };
          request.onsuccess = () => {
            db.close();
            resolve((request.result[0] as { position: Place } | undefined)?.position);
          };
        };
      }),
  );
}

test('results take the place of the shelf, and clearing the box brings it back', async ({ page, context }) => {
  await serve(context);
  await search(page, 'harbour');

  await expect(result(page, 101).locator('.shelf-title')).toHaveText('The Quiet Harbour');
  await expect(results(page).getByRole('status')).toHaveText('1 match');
  await expect(page.locator('li.shelf-row[data-book="sample"]')).toHaveCount(0);

  await searchBox(page).fill('');
  await expect(results(page)).toHaveCount(0);
  await expect(page.locator('li.shelf-row[data-book="sample"]')).toBeVisible();
});

test('a box of spaces leaves the shelf up', async ({ page, context }) => {
  await serve(context);
  await search(page, '   ');

  await expect(page.locator('li.shelf-row[data-book="sample"]')).toBeVisible();
  await expect(results(page)).toHaveCount(0);
});

test('a search that matches nothing says so', async ({ page, context }) => {
  await serve(context);
  await search(page, 'zeppelin');

  await expect(results(page).getByRole('status')).toHaveText('No e-books found.');
  await expect(results(page).locator('li')).toHaveCount(0);
});

test('more than 20 matches shows the first 20 and says so', async ({ page, context }) => {
  await serve(context);
  await search(page, 'almanac');

  await expect(results(page).getByRole('status')).toHaveText(
    'The first 20 matches. Add a word to narrow them down.',
  );
  await expect(results(page).locator('li.shelf-row')).toHaveCount(20);
});

test('a result names its language only when it is not English', async ({ page, context }) => {
  await serve(context);
  await search(page, 'phare');
  await expect(result(page, 102).locator('.shelf-about')).toHaveText('Anne Exemple · French');

  await searchBox(page).fill('harbour');
  await expect(result(page, 101).locator('.shelf-about')).toHaveText('Jane Example');
});

test('Start fetches the book, opens typing, and keeps it under its catalogue name', async ({ page, context }) => {
  const requests = await serve(context);
  await search(page, 'harbour');
  await startHarbour(page);

  await expect(page.locator('.ts-para').first()).toContainText('The');
  await page.keyboard.type('The boats ');
  await expect(typed(page)).toHaveCount(letters('The boats'));
  expect(requests).toEqual(['https://typeshelf-books.makis4n.workers.dev/books/101']);

  await openLibrary(page);
  await expect(shelfRow(page, 101).locator('.shelf-title')).toHaveText('The Quiet Harbour');
  await expect(shelfRow(page, 101).locator('.shelf-about')).toHaveText('Jane Example · Chapter 1 of 2');
});

test('a fetched book comes back at the same word after a reload, without being fetched again', async ({
  page,
  context,
}) => {
  const requests = await serve(context);
  await search(page, 'harbour');
  await startHarbour(page);

  await page.keyboard.type('The boats came ');
  await expect.poll(() => storedPlace(page)).toEqual({ chapter: 0, paragraph: 0, char: 'The boats came '.length });
  await page.reload();

  await expect(page.locator('.book h1')).toHaveText('The Quiet Harbour');
  await expect(typed(page)).toHaveCount(letters('The boats came'));
  await page.keyboard.type('home ');
  await expect(typed(page)).toHaveCount(letters('The boats came home'));
  expect(requests).toHaveLength(1);
});

test('a kept book offers Continue in the results and is not fetched again', async ({ page, context }) => {
  const requests = await serve(context);
  await search(page, 'harbour');
  await startHarbour(page);
  await page.keyboard.type('The boats ');
  await expect.poll(() => storedPlace(page)).toEqual({ chapter: 0, paragraph: 0, char: 'The boats '.length });

  await openLibrary(page);
  await searchBox(page).fill('harbour');
  await page.getByRole('button', { name: 'Continue The Quiet Harbour', exact: true }).click();

  await expect(page.locator('main.shelf')).toHaveCount(0);
  await expect(page.locator('.book h1')).toHaveText('The Quiet Harbour');
  await expect(typed(page)).toHaveCount(letters('The boats'));
  expect(requests).toHaveLength(1);
});

test('a book with no plain text shows an alert under it and leaves the reader in the library', async ({
  page,
  context,
}) => {
  await serve(context);
  await search(page, 'jane');
  await page.getByRole('button', { name: 'Start The Missing Tide', exact: true }).click();

  await expect(result(page, 103).getByRole('alert')).toContainText('no plain text of this book');
  await expect(results(page).getByRole('alert')).toHaveCount(1);
  await expect(page.locator('main.shelf')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start The Missing Tide', exact: true })).toBeVisible();
});

test('when the catalogue cannot be loaded, an alert offers to try again, which recovers', async ({
  page,
  context,
}) => {
  await serve(context);
  let down = true;
  // Registered later, so it is asked first.
  await context.route('**/catalogue.json', (route) =>
    down ? route.fulfill({ status: 500, body: 'down' }) : route.fallback(),
  );
  await search(page, 'harbour');

  const alert = results(page).getByRole('alert');
  await expect(alert).toContainText('The list of e-books could not be loaded.');
  await expect(results(page).locator('li')).toHaveCount(0);

  down = false;
  await alert.getByRole('button', { name: 'try again' }).click();
  await expect(result(page, 101)).toBeVisible();
  await expect(results(page).getByRole('alert')).toHaveCount(0);
});

test('a book still being fetched when the reader leaves the library does not open later', async ({
  page,
  context,
}) => {
  await serve(context);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let answered = false;
  await context.route(BOOKS, async (route) => {
    await held;
    // The page has given the request up by now, which fulfilling may report as an error.
    await serveBook(route).catch(() => {});
    answered = true;
  });
  await search(page, 'harbour');

  const asked = page.waitForRequest(BOOKS);
  await page.getByRole('button', { name: 'Start The Quiet Harbour', exact: true }).click();
  await asked;
  await expect(page.getByRole('button', { name: 'Getting The Quiet Harbour', exact: true })).toBeVisible();

  const cancelled = page.waitForEvent('requestfailed', (request) => request.url().endsWith('/books/101'));
  await page.locator('button.mark').click();
  await expect(page.locator('main.shelf')).toHaveCount(0);
  await cancelled;
  release();
  await expect.poll(() => answered).toBe(true);
  // Give a wrongly kept-alive fetch time to open the book.
  await page.waitForTimeout(500);

  await expect(page.locator('.book h1')).toHaveText('Pride and Prejudice');
  await openLibrary(page);
  await expect(page.locator('li.shelf-row[data-book="sample"]')).toBeVisible();
  await expect(shelfRow(page, 101)).toHaveCount(0);
});

test('two editions that look the same are told apart by their numbers', async ({ page, context }) => {
  await serve(context);
  await search(page, 'lamp');
  await expect(result(page, 104).locator('.shelf-about')).toHaveText('Ada Quill · No. 104');
  await expect(result(page, 105).locator('.shelf-about')).toHaveText('Ada Quill · No. 105');
});

test('changing the search calls off a book still being fetched', async ({ page, context }) => {
  await serve(context);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await context.route(BOOKS, async (route) => {
    await held;
    await serveBook(route).catch(() => {});
  });
  await search(page, 'harbour');
  const asked = page.waitForRequest(BOOKS);
  await page.getByRole('button', { name: 'Start The Quiet Harbour', exact: true }).click();
  await asked;

  const cancelled = page.waitForEvent('requestfailed', (request) => request.url().endsWith('/books/101'));
  await searchBox(page).fill('quiet harbour');
  await cancelled;
  release();
  await expect(page.getByRole('button', { name: 'Start The Quiet Harbour', exact: true })).toBeVisible();
  await expect(results(page).getByRole('alert')).toHaveCount(0);
});

test('a book called off while it is being cleaned can be started again at once', async ({ page, context }) => {
  await serve(context);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  // Holding the worker's script keeps the book in its cleaning step.
  await context.route(/\/src\/import\/worker\.ts/, async (route) => {
    await held;
    await route.continue().catch(() => {});
  });
  await search(page, 'harbour');
  const cleaning = page.waitForRequest(/\/src\/import\/worker\.ts/);
  const start = page.getByRole('button', { name: 'Start The Quiet Harbour', exact: true });
  await start.click();
  await cleaning;

  await searchBox(page).fill('quiet harbour');
  await expect(start).toBeVisible();
  await start.click();
  release();
  await expect(page.locator('.book h1')).toHaveText('The Quiet Harbour');
});

test('a book called off while it is being saved is on the shelf', async ({ page, context }) => {
  await serve(context);
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: [unknown, IDBValidKey?]) {
      const request = put.apply(this, args);
      const box = document.querySelector<HTMLInputElement>('.shelf-search input');
      if (this.name === 'books' && box) {
        box.value = '';
        box.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return request;
    };
  });
  await search(page, 'harbour');
  await page.getByRole('button', { name: 'Start The Quiet Harbour', exact: true }).click();
  await expect(results(page)).toHaveCount(0);
  await expect(shelfRow(page, 101).locator('.shelf-title')).toHaveText('The Quiet Harbour');
});
