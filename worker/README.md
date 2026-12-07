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
  and not cached.
- **Search is not here.** The browser searches `public/catalogue.json`, built
  by `pnpm catalogue` from Gutenberg's weekly machine-readable catalogue.

`src/service.ts` has no Cloudflare imports and is tested by the root `pnpm test`.

Still to do before the first deploy: replace the KV namespace id in
`wrangler.jsonc` with a real one. To run locally: `cd worker && pnpm dlx wrangler dev`.
