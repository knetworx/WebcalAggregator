import path from 'node:path';
import { loadConfig } from './config.js';
import { Store } from './store.js';
import { FeedFetcher } from './fetcher.js';
import { createServer } from './node-server.js';

const config = loadConfig();
config.dataFile = path.resolve(config.dataFile);

if (!config.apiKey) {
  console.warn('WARNING: WEBCAL_API_KEY is not set; the management API will refuse every request.');
}

const store = await new Store(config.dataFile).load();
const fetcher = new FeedFetcher({
  ttlMs: config.cacheTtlMs,
  timeoutMs: config.fetchTimeoutMs,
  maxBytes: config.maxFeedBytes,
});

const server = createServer({ config, store, fetcher, log: console });
server.listen(config.port, () => {
  console.log(`WebcalAggregator listening on :${config.port}`);
  console.log(`  data file : ${config.dataFile}`);
  console.log(`  public url: ${config.publicBaseUrl || '(derived from request Host header)'}`);
  console.log(`  aggregates: ${store.list().length}`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    console.log(`received ${sig}, shutting down`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
