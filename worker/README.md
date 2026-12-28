# Book service

A Cloudflare Worker that fetches a Project Gutenberg book's plain text once,
caches it in KV, and serves the cached copy afterwards.

Routes: `GET /books/:id` (the raw UTF-8 text) and `GET /health`.

- **Where books come from.** Gutenberg's mirrors, never www.gutenberg.org:
  Gutenberg's robot-access rules say the main site is for people only and
  automated downloads must use a mirror (`src/upstream.ts` lists the two
  used). Each request names the service and links to the repo in its
  user agent.
- **Why it serves raw text.** On the Workers Free plan a request gets 10 ms
  of CPU, and cleaning a novel takes 12–65 ms. The browser cleans the text
  with `src/gutenberg/clean.ts`, the same code it uses for imports. The text
  must have Gutenberg's start marker and be at most 16 MiB, or it is refused
  and not stored in KV.
- **What it keeps.** Books stay in KV for 30 days, so the Free plan's 1 GB
  never fills for good. Each isolate also keeps the last 32 MB of books it
  served, and remembers a missing book for an hour and a refused one for a
  day. That memory spares KV's daily limits (100,000 reads, 1,000 writes)
  and the mirrors, and it keeps popular books served when those limits run
  out. KV failures are logged as JSON lines (`kv_read_failed`,
  `kv_write_failed`) to Workers Logs.
- **Polite to the mirrors.** Redirects are not followed (one could lead to
  www.gutenberg.org), and a download stops as soon as it passes 16 MiB.
- **Search is not here.** The browser searches `public/catalogue.json`, built
  by `pnpm catalogue` from Gutenberg's weekly machine-readable catalogue.

`src/service.ts` has no Cloudflare imports and is tested by the root `pnpm test`.

Live at https://typeshelf-books.makis4n.workers.dev. To run locally:
`cd worker && pnpm dlx wrangler dev`. A push to `main` deploys it
(`.github/workflows/deploy.yml`). To deploy by hand, set `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` first, then run `pnpm dlx wrangler deploy` in `worker/`.
`ALLOWED_ORIGINS` in `wrangler.jsonc` lists the site
(https://typeshelf.makis4n.workers.dev) and the local dev server. Any other
address must be added there, or browsers cannot read the books from it.
