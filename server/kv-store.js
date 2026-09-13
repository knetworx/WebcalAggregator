import { BaseStore } from './base-store.js';

/**
 * Workers KV persistence. The entire aggregate list lives under a single key —
 * the dataset is a handful of objects, so splitting it per-aggregate would buy
 * nothing and cost an extra round trip per read.
 *
 * KV is eventually consistent: a write can take up to ~60s to propagate globally.
 * That is invisible in practice here because every mutating endpoint returns the
 * authoritative object in its own response, so the extension never has to re-read
 * to see what it just wrote.
 */
export class KvStore extends BaseStore {
  constructor(kv, key = 'aggregates') {
    super();
    this.kv = kv;
    this.key = key;
  }

  async _read() {
    return await this.kv.get(this.key, 'json');
  }

  async _write(data) {
    await this.kv.put(this.key, JSON.stringify(data));
  }
}
