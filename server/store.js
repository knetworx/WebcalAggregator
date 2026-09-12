import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

/**
 * Tiny JSON-file persistence for aggregates. Writes are serialized and atomic
 * (write temp file, then rename) so a crash mid-write never corrupts the store.
 *
 * Shape on disk:
 * {
 *   "aggregates": [
 *     { id, name, description, feedToken, createdAt, updatedAt,
 *       sources: [ { id, url, name, prefix, addedAt } ] }
 *   ]
 * }
 */
export class Store {
  constructor(file) {
    this.file = file;
    this.data = { aggregates: [] };
    this.queue = Promise.resolve();
  }

  async load() {
    try {
      const text = await fs.readFile(this.file, 'utf8');
      const parsed = JSON.parse(text);
      if (parsed && Array.isArray(parsed.aggregates)) this.data = parsed;
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    return this;
  }

  /** Run a mutation exclusively and persist the result. */
  mutate(fn) {
    const run = async () => {
      const result = await fn(this.data);
      await this.#persist();
      return result;
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  async #persist() {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(this.data, null, 2) + '\n', 'utf8');
    await fs.rename(tmp, this.file);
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
