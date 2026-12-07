import { handle, type BookCache } from './service';
import { mirrorSource } from './upstream';

// Just the slice of the KV API used here, so no @cloudflare/workers-types is needed.
interface KVNamespace {
  get(key: string, type: 'arrayBuffer'): Promise<ArrayBuffer | null>;
  put(key: string, value: ArrayBuffer): Promise<void>;
}

interface Env {
  BOOKS: KVNamespace;
  /** Comma-separated list of origins allowed by CORS. */
  ALLOWED_ORIGINS?: string;
}

function kvCache(kv: KVNamespace): BookCache {
  return {
    get: (id) => kv.get(`gutenberg-txt:${id}`, 'arrayBuffer'),
    put: (id, bytes) => kv.put(`gutenberg-txt:${id}`, bytes),
  };
}

const source = mirrorSource();

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handle(request, {
      cache: kvCache(env.BOOKS),
      source,
      allowedOrigins: (env.ALLOWED_ORIGINS ?? '')
        .split(',')
        .map((o) => o.trim())
        .filter((o) => o !== ''),
    });
  },
};
