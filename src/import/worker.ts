/**
 * The background side of importing: reads one file, or cleans one Gutenberg
 * book, off the page's thread, so that nothing in it can freeze the page. `background.ts` is the
 * page's side.
 */

import { ImportError } from './errors';
import { runJob, type ParseJob } from './job';
import type { ParseReply } from './background';

addEventListener('message', (event: MessageEvent<ParseJob>) => {
  const reply = (message: ParseReply) => postMessage(message);
  runJob(event.data).then(
    (book) => reply({ ok: true, book }),
    (error: unknown) =>
      reply({ ok: false, code: error instanceof ImportError ? error.code : undefined, detail: String(error) }),
  );
});
