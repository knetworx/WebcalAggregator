import { promises as fs } from 'node:fs';
import path from 'node:path';
import { BaseStore, newId } from './base-store.js';

export { newId };

/**
 * JSON-file persistence for aggregates, used when running under Node.
 * Writes are serialized by BaseStore and atomic here (write temp file, then
 * rename) so a crash mid-write never corrupts the store.
 *
 * Not imported by the Worker build — see kv-store.js for that.
 */
export class Store extends BaseStore {
  constructor(file) {
    super();
    this.file = file;
  }

  async _read() {
    try {
      return JSON.parse(await fs.readFile(this.file, 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }

  async _write(data) {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
    await fs.rename(tmp, this.file);
  }
}
