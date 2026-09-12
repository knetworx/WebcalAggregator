import path from 'node:path';

function env(name, fallback) {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
}

export function loadConfig(overrides = {}) {
  const cfg = {
    port: Number(env('PORT', 8080)),
    apiKey: env('WEBCAL_API_KEY', ''),
    publicBaseUrl: env('PUBLIC_BASE_URL', '').replace(/\/+$/, ''),
    dataFile: path.resolve(env('DATA_FILE', './data/aggregates.json')),
    cacheTtlMs: Number(env('CACHE_TTL_SECONDS', 900)) * 1000,
    fetchTimeoutMs: Number(env('FETCH_TIMEOUT_MS', 15000)),
    maxFeedBytes: Number(env('MAX_FEED_BYTES', 5 * 1024 * 1024)),
    allowPrivateUrls: env('ALLOW_PRIVATE_URLS', 'false') === 'true',
    ...overrides,
  };
  return cfg;
}
