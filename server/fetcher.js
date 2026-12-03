import { parseCalendar, countEvents } from './ical.js';

/**
 * Normalize a user-supplied subscription URL.
 * Accepts webcal://, webcals://, http:// and https:// and returns an https/http URL.
 * Throws with a human-readable message on anything else.
 */
export function normalizeSourceUrl(input, { allowPrivate = false } = {}) {
  let text = String(input || '').trim();
  if (!text) throw new Error('URL is required');
  text = text.replace(/^webcals:\/\//i, 'https://').replace(/^webcal:\/\//i, 'https://');
  if (!/^https?:\/\//i.test(text)) throw new Error('URL must start with webcal://, http:// or https://');
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error('URL is not valid');
  }
  if (!allowPrivate && isPrivateHost(url.hostname)) {
    throw new Error('URLs pointing at localhost or private networks are not allowed');
  }
  return url.toString();
}

export function isPrivateHost(hostname) {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h === '0.0.0.0') return true;
  if (h === '::1' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd')) return true;
  const m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/**
 * Fetches upstream feeds with a per-URL in-memory cache. On failure, a stale cached copy
 * is served so one flaky provider never blanks out the whole aggregate.
 */
export class FeedFetcher {
  constructor({ ttlMs = 15 * 60 * 1000, timeoutMs = 15000, maxBytes = 5 * 1024 * 1024, fetchImpl } = {}) {
    this.ttlMs = ttlMs;
    this.timeoutMs = timeoutMs;
    this.maxBytes = maxBytes;
    // Bound to globalThis: calling an unbound global fetch as `this.fetchImpl(...)` passes
    // the FeedFetcher as its `this`, which Node tolerates but workerd rejects with
    // "Illegal invocation". An injected fetchImpl is used as-is so tests can pass closures.
    this.fetchImpl = fetchImpl ?? globalThis.fetch.bind(globalThis);
    /** @type {Map<string, {calendar:object, fetchedAt:number, eventCount:number, error:string|null, errorAt:number|null, inflight:Promise|null}>} */
    this.cache = new Map();
  }

  invalidate(url) {
    if (url) this.cache.delete(url);
    else this.cache.clear();
  }

  status(url) {
    const entry = this.cache.get(url);
    if (!entry) return { fetched: false };
    return {
      fetched: entry.calendar !== null,
      fetchedAt: entry.fetchedAt ? new Date(entry.fetchedAt).toISOString() : null,
      eventCount: entry.eventCount,
      calendarName: entry.calendar ? entry.calendar.name : null,
      error: entry.error,
      errorAt: entry.errorAt ? new Date(entry.errorAt).toISOString() : null,
    };
  }

  /**
   * Returns { calendar, stale, error } where calendar may be null if nothing could be fetched.
   */
  async get(url, { force = false } = {}) {
    let entry = this.cache.get(url);
    if (!entry) {
      entry = { calendar: null, fetchedAt: 0, eventCount: 0, error: null, errorAt: null, inflight: null };
      this.cache.set(url, entry);
    }
    const fresh = entry.calendar && Date.now() - entry.fetchedAt < this.ttlMs;
    if (fresh && !force) return { calendar: entry.calendar, stale: false, error: null };
    if (!entry.inflight) {
      entry.inflight = this.#download(url)
        .then((text) => {
          const calendar = parseCalendar(text);
          entry.calendar = calendar;
          entry.eventCount = countEvents(calendar);
          entry.fetchedAt = Date.now();
          entry.error = null;
          entry.errorAt = null;
        })
        .catch((err) => {
          entry.error = err.message || String(err);
          entry.errorAt = Date.now();
        })
        .finally(() => {
          entry.inflight = null;
        });
    }
    await entry.inflight;
    return { calendar: entry.calendar, stale: Boolean(entry.error && entry.calendar), error: entry.error };
  }

  async #download(url) {
    const res = await this.fetchImpl(url, {
      signal: AbortSignal.timeout(this.timeoutMs),
      redirect: 'follow',
      headers: {
        'User-Agent': 'WebcalAggregator/0.1 (+https://github.com/knetworx/WebcalAggregator)',
        Accept: 'text/calendar, text/plain;q=0.8, */*;q=0.5',
      },
    });
    if (!res.ok) throw new Error(`Upstream responded ${res.status} ${res.statusText}`.trim());
    const length = Number(res.headers.get('content-length') || 0);
    if (length > this.maxBytes) throw new Error(`Feed too large (${length} bytes)`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > this.maxBytes) throw new Error(`Feed too large (${buf.length} bytes)`);
    const text = buf.toString('utf8');
    if (!/BEGIN:VCALENDAR/i.test(text)) throw new Error('Response is not an iCalendar feed');
    return text;
  }
}
