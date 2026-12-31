# typeshelf

Type whole books, from the first word to the last. typeshelf puts a book on the page, you type it, and it keeps your place for next time.

**Try it: https://typeshelf.makis4n.workers.dev**

![Typing the opening of Pride and Prejudice, with one mistake marked in red](docs/typing.png)

## What it does

- **Finds books.** Search about 78,000 texts from [Project Gutenberg](https://www.gutenberg.org) and start one with a click. The licence text, footnotes and most of the front matter are taken out, and the book is split into chapters.
- **Takes your own.** Import an EPUB, plain text or Markdown file. It stays in your browser and is never uploaded. Copy-protected files and PDFs do not work.
- **Keeps your place.** Close the tab in the middle of a chapter and come back to the same word. You can skip a preface, and undo the skip.
- **Shows how you are doing.** Speed, accuracy, time and progress update as you type.
- **Adapts to you.** Choose what happens on a mistake, how the text and caret move, British or American spelling, and a light or dark theme.

Books, places and settings are kept in your browser. Accounts that sync your place between devices are built, but not switched on for the live site yet.

## Run it yourself

You need [Node](https://nodejs.org) 24 and [pnpm](https://pnpm.io) 11.

```bash
pnpm install
pnpm catalogue   # downloads Gutenberg's book list (about 21 MB) for the search
pnpm dev
```

Then open http://localhost:5173. The live book service only answers that address and the live site, so on another port searching works but fetching a book does not. To use another port, run the [book service](worker/README.md) yourself, add your address to its `ALLOWED_ORIGINS`, and set `VITE_BOOKS_URL` (see [.env.example](.env.example)).

### Tests

```bash
pnpm typecheck
pnpm test        # unit tests
pnpm test:e2e    # browser tests, in the Chrome on your computer
```

The account and database tests need Docker and a local Supabase stack. Without it, the account browser tests are skipped.

```bash
pnpm db:start
pnpm test:db
pnpm test:e2e
pnpm db:stop
```

## How it is built

A static site in [SolidJS](https://www.solidjs.com) and TypeScript, with one small [Cloudflare Worker](worker/README.md) that fetches book texts.

| Folder | What is in it |
| --- | --- |
| `src/engine` | The typing rules and statistics, with no page or framework in them |
| `src/view` | Draws the text and the caret |
| `src/gutenberg` | Searching the catalogue, and cleaning Gutenberg's texts into chapters |
| `src/import` | Reading EPUB, text and Markdown files in a background worker |
| `src/book`, `src/store` | The shape of a book, saved places, and storage in the browser |
| `src/library` | The library and chapter screens |
| `src/auth`, `src/sync`, `supabase` | Accounts and syncing |
| `worker` | The book service: fetches a text from a Gutenberg mirror once, then serves its own copy |

Every pull request is tested on GitHub. A push to `main` that passes is deployed ([workflow](.github/workflows/deploy.yml)).

## Thanks

The books come from [Project Gutenberg](https://www.gutenberg.org), through its mirrors. typeshelf is not affiliated with Project Gutenberg. Most of its books are free of copyright in the United States; if you are elsewhere, check the law where you live.

The text is set in [Literata](https://github.com/googlefonts/literata), and the icons are from [Lucide](https://lucide.dev).
