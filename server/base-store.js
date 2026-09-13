import { randomBytes } from 'node:crypto';

/**
 * Shared aggregate bookkeeping. Subclasses supply persistence by implementing
 * _read() and _write(); everything above that is identical whether the backing
 * store is a JSON file (Node) or a KV namespace (Workers).
 *
 * The whole dataset is held in memory between load() and the next mutation, which
 * keeps the read accessors (list/get/getByToken) synchronous and lets app.js stay
 * unaware of which backend it is talking to.
 *
 * Shape:
 * {
 *   "aggregates": [
 *     { id, name, description, feedToken, createdAt, updatedAt,
 *       sources: [ { id, url, name, prefix, addedAt } ] }
 *   ]
 * }
 */
export class BaseStore {
  constructor() {
    this.data = { aggregates: [] };
    this.queue = Promise.resolve();
  }

  /** @returns {Promise<object|null>} parsed contents, or null if nothing is stored yet */
  async _read() {
    throw new Error('_read() not implemented');
  }

  /** @param {object} _data */
  async _write(_data) {
    throw new Error('_write() not implemented');
  }

  async load() {
    const parsed = await this._read();
    if (parsed && Array.isArray(parsed.aggregates)) this.data = parsed;
    return this;
  }

  /** Run a mutation exclusively and persist the result. */
  mutate(fn) {
    const run = async () => {
      const result = await fn(this.data);
      await this._write(this.data);
      return result;
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  list() {
    return this.data.aggregates;
  }

  get(id) {
    return this.data.aggregates.find((a) => a.id === id) || null;
  }

  getByToken(token) {
    return this.data.aggregates.find((a) => a.feedToken === token) || null;
  }

  create({ name, description = '', sources = [] }) {
    const now = new Date().toISOString();
    const agg = {
      id: newId(6),
      name,
      description,
      feedToken: newId(24),
      createdAt: now,
      updatedAt: now,
      sources: sources.map((s) => makeSource(s, now)),
    };
    return this.mutate((data) => {
      data.aggregates.push(agg);
      return agg;
    });
  }

  update(id, patch) {
    return this.mutate((data) => {
      const agg = data.aggregates.find((a) => a.id === id);
      if (!agg) return null;
      if (patch.name !== undefined) agg.name = patch.name;
      if (patch.description !== undefined) agg.description = patch.description;
      if (Array.isArray(patch.sources)) {
        const now = new Date().toISOString();
        agg.sources = patch.sources.map((s) => {
          const existing = s.id && agg.sources.find((e) => e.id === s.id);
          return existing ? { ...existing, ...cleanSource(s) } : makeSource(s, now);
        });
      }
      agg.updatedAt = new Date().toISOString();
      return agg;
    });
  }

  remove(id) {
    return this.mutate((data) => {
      const idx = data.aggregates.findIndex((a) => a.id === id);
      if (idx === -1) return false;
      data.aggregates.splice(idx, 1);
      return true;
    });
  }

  rotateToken(id) {
    return this.mutate((data) => {
      const agg = data.aggregates.find((a) => a.id === id);
      if (!agg) return null;
      agg.feedToken = newId(24);
      agg.updatedAt = new Date().toISOString();
      return agg;
    });
  }

  addSource(id, source) {
    return this.mutate((data) => {
      const agg = data.aggregates.find((a) => a.id === id);
      if (!agg) return null;
      const src = makeSource(source, new Date().toISOString());
      agg.sources.push(src);
      agg.updatedAt = src.addedAt;
      return agg;
    });
  }

  updateSource(id, sourceId, patch) {
    return this.mutate((data) => {
      const agg = data.aggregates.find((a) => a.id === id);
      if (!agg) return null;
      const src = agg.sources.find((s) => s.id === sourceId);
      if (!src) return null;
      Object.assign(src, cleanSource(patch));
      agg.updatedAt = new Date().toISOString();
      return agg;
    });
  }

  removeSource(id, sourceId) {
    return this.mutate((data) => {
      const agg = data.aggregates.find((a) => a.id === id);
      if (!agg) return null;
      const idx = agg.sources.findIndex((s) => s.id === sourceId);
      if (idx === -1) return null;
      agg.sources.splice(idx, 1);
      agg.updatedAt = new Date().toISOString();
      return agg;
    });
  }
}

export function newId(bytes) {
  return randomBytes(bytes).toString('hex');
}

function cleanSource(s) {
  const out = {};
  if (s.url !== undefined) out.url = s.url;
  if (s.name !== undefined) out.name = s.name || '';
  if (s.prefix !== undefined) out.prefix = s.prefix || '';
  return out;
}

function makeSource(s, now) {
  return { id: newId(4), url: s.url, name: s.name || '', prefix: s.prefix || '', addedAt: now };
}
