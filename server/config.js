/**
 * Runtime-neutral config loading. `source` is process.env under Node and the
 * Worker's `env` binding object on Cloudflare — both are plain string maps.
 *
 * dataFile is left as-written rather than resolved here so this module stays free
 * of node:path; server/index.js resolves it before handing it to the file store.
 */
export function loadConfig(overrides = {}, source = globalThis.process?.env ?? {}) {
  const env = (name, fallback) => {
    const v = source[name];
    return v === undefined || v === '' ? fallback : v;
  };

  return {
    port: Number(env('PORT', 8080)),
    apiKey: env('WEBCAL_API_KEY', ''),
    publicBaseUrl: env('PUBLIC_BASE_URL', '').replace(/\/+$/, ''),
    dataFile: env('DATA_FILE', './data/aggregates.json'),
    cacheTtlMs: Number(env('CACHE_TTL_SECONDS', 900)) * 1000,
    fetchTimeoutMs: Number(env('FETCH_TIMEOUT_MS', 15000)),
    maxFeedBytes: Number(env('MAX_FEED_BYTES', 5 * 1024 * 1024)),
    allowPrivateUrls: String(env('ALLOW_PRIVATE_URLS', 'false')) === 'true',
    ...overrides,
  };
}
