import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { mergeCalendars } from './ical.js';
import { normalizeSourceUrl } from './fetcher.js';

const JSON_LIMIT = 256 * 1024;

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * Build the request handler. Everything is plain node:http to keep the server
 * dependency-free; the routing surface is small enough that a framework isn't worth it.
 */
export function createApp({ config, store, fetcher, log = console }) {
  const publicBase = (req) => {
    if (config.publicBaseUrl) return config.publicBaseUrl;
    const proto = (req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
    const host = (req.headers['x-forwarded-host'] || req.headers.host || 'localhost').split(',')[0].trim();
    return `${proto}://${host}`;
  };

  const feedUrls = (req, agg) => {
    const base = publicBase(req);
    const https = `${base}/cal/${agg.feedToken}/${slug(agg.name)}.ics`;
    return { feedUrl: https, webcalUrl: https.replace(/^https?:\/\//, 'webcal://') };
  };

  const present = (req, agg) => ({ ...agg, ...feedUrls(req, agg) });

  const requireAuth = (req) => {
    if (!config.apiKey) throw new HttpError(503, 'Server has no WEBCAL_API_KEY configured');
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!token || !safeEqual(token, config.apiKey)) throw new HttpError(401, 'Invalid or missing API key');
  };

  const validateSource = (s) => {
    if (!s || typeof s !== 'object') throw new HttpError(400, 'Source must be an object');
    let url;
    try {
      url = normalizeSourceUrl(s.url, { allowPrivate: config.allowPrivateUrls });
    } catch (err) {
      throw new HttpError(400, err.message);
    }
    return {
      id: typeof s.id === 'string' ? s.id : undefined,
      url,
      name: typeof s.name === 'string' ? s.name.trim().slice(0, 200) : '',
      prefix: typeof s.prefix === 'string' ? s.prefix.slice(0, 50) : '',
    };
  };

  const validateName = (name) => {
    if (typeof name !== 'string' || !name.trim()) throw new HttpError(400, 'Name is required');
    return name.trim().slice(0, 200);
  };

  const loadAggregate = (id) => {
    const agg = store.get(id);
    if (!agg) throw new HttpError(404, 'Aggregate not found');
    return agg;
  };

  /** Fetch every source (cached) and return per-source status plus calendars. */
  const gather = async (agg, { force = false } = {}) => {
    const results = await Promise.all(
      agg.sources.map(async (src) => {
        const r = await fetcher.get(src.url, { force });
        return { source: src, calendar: r.calendar, error: r.error, stale: r.stale };
      }),
    );
    return results;
  };

  const sourceStatus = (agg) =>
    agg.sources.map((src) => ({ id: src.id, url: src.url, name: src.name, prefix: src.prefix, ...fetcher.status(src.url) }));

  async function handleApi(req, res, url) {
    const parts = url.pathname.split('/').filter(Boolean); // ['api', 'aggregates', id, 'sources', sid]
    const method = req.method;

    if (parts[1] === 'health') return json(res, 200, { ok: true, version: '0.1.0' });

    requireAuth(req);

    if (parts[1] === 'validate-url' && method === 'POST') {
      const body = await readJson(req);
      const source = validateSource({ url: body.url });
      const r = await fetcher.get(source.url);
      return json(res, 200, { url: source.url, ...fetcher.status(source.url), ok: !r.error || Boolean(r.calendar) });
    }

    if (parts[1] !== 'aggregates') throw new HttpError(404, 'Not found');
    const id = parts[2];
    const sub = parts[3];
    const sid = parts[4];

    if (!id) {
      if (method === 'GET') return json(res, 200, { aggregates: store.list().map((a) => present(req, a)) });
      if (method === 'POST') {
        const body = await readJson(req);
        const name = validateName(body.name);
        const sources = Array.isArray(body.sources) ? body.sources.map(validateSource) : [];
        const description = typeof body.description === 'string' ? body.description.slice(0, 1000) : '';
        const agg = await store.create({ name, description, sources });
        log.info?.(`created aggregate ${agg.id} "${agg.name}" with ${agg.sources.length} source(s)`);
        return json(res, 201, present(req, agg));
      }
      throw new HttpError(405, 'Method not allowed');
    }

    if (!sub) {
      if (method === 'GET') return json(res, 200, present(req, loadAggregate(id)));
      if (method === 'PATCH' || method === 'PUT') {
        loadAggregate(id);
        const body = await readJson(req);
        const patch = {};
        if (body.name !== undefined) patch.name = validateName(body.name);
        if (body.description !== undefined) patch.description = String(body.description).slice(0, 1000);
        if (Array.isArray(body.sources)) patch.sources = body.sources.map(validateSource);
        const agg = await store.update(id, patch);
        return json(res, 200, present(req, agg));
      }
      if (method === 'DELETE') {
        loadAggregate(id);
        await store.remove(id);
        return json(res, 200, { ok: true });
      }
      throw new HttpError(405, 'Method not allowed');
    }

    if (sub === 'status' && method === 'GET') {
      const agg = loadAggregate(id);
      await gather(agg, { force: url.searchParams.get('refresh') === '1' });
      return json(res, 200, { id: agg.id, sources: sourceStatus(agg) });
    }

    if (sub === 'refresh' && method === 'POST') {
      const agg = loadAggregate(id);
      for (const s of agg.sources) fetcher.invalidate(s.url);
      await gather(agg, { force: true });
      return json(res, 200, { id: agg.id, sources: sourceStatus(agg) });
    }

    if (sub === 'rotate-token' && method === 'POST') {
      loadAggregate(id);
      const agg = await store.rotateToken(id);
      return json(res, 200, present(req, agg));
    }

    if (sub === 'sources') {
      if (!sid && method === 'POST') {
        loadAggregate(id);
        const body = await readJson(req);
        const source = validateSource(body);
        const agg = await store.addSource(id, source);
        return json(res, 201, present(req, agg));
      }
      if (sid && (method === 'PATCH' || method === 'PUT')) {
        loadAggregate(id);
        const body = await readJson(req);
        const patch = {};
        if (body.url !== undefined) patch.url = validateSource({ url: body.url }).url;
        if (body.name !== undefined) patch.name = String(body.name).trim().slice(0, 200);
        if (body.prefix !== undefined) patch.prefix = String(body.prefix).slice(0, 50);
        const agg = await store.updateSource(id, sid, patch);
        if (!agg) throw new HttpError(404, 'Source not found');
        return json(res, 200, present(req, agg));
      }
      if (sid && method === 'DELETE') {
        loadAggregate(id);
        const agg = await store.removeSource(id, sid);
        if (!agg) throw new HttpError(404, 'Source not found');
        return json(res, 200, present(req, agg));
      }
      throw new HttpError(405, 'Method not allowed');
    }

    throw new HttpError(404, 'Not found');
  }

  async function handleFeed(req, res, url) {
    // /cal/<token>.ics  |  /cal/<token>/<anything>.ics  |  /cal/<token>
    const parts = url.pathname.split('/').filter(Boolean);
    const token = (parts[1] || '').replace(/\.ics$/i, '');
    const agg = token && store.getByToken(token);
    if (!agg) throw new HttpError(404, 'Calendar not found');
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');

    const results = await gather(agg);
    const failures = results.filter((r) => !r.calendar);
    for (const f of failures) log.warn?.(`aggregate ${agg.id}: source ${f.source.url} unavailable: ${f.error}`);

    const ics = mergeCalendars({
      name: agg.name,
      description: agg.description,
      sources: results.map((r) => ({ id: r.source.id, prefix: r.source.prefix, calendar: r.calendar })),
    });
    res.writeHead(200, {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `inline; filename="${slug(agg.name)}.ics"`,
      'Cache-Control': 'public, max-age=300',
      'X-Aggregate-Sources': String(agg.sources.length),
      'X-Aggregate-Failed': String(failures.length),
    });
    res.end(req.method === 'HEAD' ? undefined : ics);
  }

  return async function handler(req, res) {
    const url = new URL(req.url, 'http://localhost');
    cors(res);
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        return res.end();
      }
      if (url.pathname === '/' || url.pathname === '/api') {
        return json(res, 200, { name: 'WebcalAggregator', feeds: '/cal/<token>.ics', api: '/api/aggregates' });
      }
      if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
      if (url.pathname.startsWith('/cal/')) return await handleFeed(req, res, url);
      throw new HttpError(404, 'Not found');
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status >= 500) log.error?.(err);
      if (!res.headersSent) json(res, status, { error: err.message || 'Internal error' });
      else res.end();
    }
  };
}

export function createServer(deps) {
  return http.createServer(createApp(deps));
}

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function json(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(text);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > JSON_LIMIT) {
        reject(new HttpError(413, 'Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) return resolve({});
      try {
        const parsed = JSON.parse(text);
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        reject(new HttpError(400, 'Body must be valid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function safeEqual(a, b) {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

export function slug(name) {
  const s = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return s || 'calendar';
}
