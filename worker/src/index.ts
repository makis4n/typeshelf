import { handle, IsolateMemory, type BookCache } from './service';
import { mirrorSource } from './upstream';

// Just the slice of the KV API used here, so no @cloudflare/workers-types is needed.
interface KVNamespace {
  get(key: string, type: 'arrayBuffer'): Promise<ArrayBuffer | null>;
  put(key: string, value: ArrayBuffer, options?: { expirationTtl?: number }): Promise<void>;
}

interface Env {
  BOOKS: KVNamespace;
  /** Comma-separated list of origins allowed by CORS. */
  ALLOWED_ORIGINS?: string;
}

/**
 * Books leave KV 30 days after they were stored, so the Free plan's 1 GB is
 * never full for good. A book read again after that costs one mirror fetch.
 */
const KV_TTL_SECONDS = 30 * 24 * 60 * 60;

function kvCache(kv: KVNamespace): BookCache {
  return {
    get: (id) => kv.get(`gutenberg-txt:${id}`, 'arrayBuffer'),
    put: (id, bytes) => kv.put(`gutenberg-txt:${id}`, bytes, { expirationTtl: KV_TTL_SECONDS }),
  };
}

const source = mirrorSource();
// Module scope lives as long as the isolate, so this memory spans its requests.
const memory = new IsolateMemory();

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handle(request, {
      cache: kvCache(env.BOOKS),
      source,
      memory,
      allowedOrigins: (env.ALLOWED_ORIGINS ?? '')
        .split(',')
        .map((o) => o.trim())
        .filter((o) => o !== ''),
    });
  },
};
