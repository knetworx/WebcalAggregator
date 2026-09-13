import { loadConfig } from '../server/config.js';
import { KvStore } from '../server/kv-store.js';
import { FeedFetcher } from '../server/fetcher.js';
import { createHandler } from '../server/app.js';

/**
 * Cloudflare Workers entry point.
 *
 * The upstream feed cache lives at module scope so it survives across requests
 * handled by the same isolate. Isolates are recycled freely, so treat this as a
 * best-effort cache, not a guarantee — a cold isolate simply re-fetches, which is
 * exactly what the Node build does on restart.
 *
 * The aggregate store is reloaded from KV on every request instead, because a
 * write from another isolate must be visible here.
 */
let fetcher = null;

export default {
  async fetch(request, env, ctx) {
    const config = loadConfig({}, env);

    if (!env.AGGREGATES) {
      return json(500, { error: 'KV binding AGGREGATES is not configured' });
    }

    if (!fetcher) {
      fetcher = new FeedFetcher({
        ttlMs: config.cacheTtlMs,
        timeoutMs: config.fetchTimeoutMs,
        maxBytes: config.maxFeedBytes,
      });
    }

    const store = await new KvStore(env.AGGREGATES).load();
    const handler = createHandler({ config, store, fetcher, log: console });
    return handler(request);
  },
};

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}
