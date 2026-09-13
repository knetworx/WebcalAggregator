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
 * Build the request handler as a plain Fetch-API function: (Request) => Promise<Response>.
 *
 * This is the runtime-agnostic core. Node runs it through the adapter in node-server.js;
 * Cloudflare Workers calls it directly from worker/index.js. Keeping it on Request/Response
 * means the routing and validation logic exists exactly once.
 */
export function createHandler({ config, store, fetcher, log = console }) {
  const publicBase = (request, url) => {
    if (config.publicBaseUrl) return config.publicBaseUrl;
    const proto = (request.headers.get('x-forwarded-proto') || url.protocol.replace(/:$/, '')).split(',')[0].trim();
    const host = (request.headers.get('x-forwarded-host') || request.headers.get('host') || url.host || 'localhost')
      .split(',')[0]
      .trim();
    return `${proto}://${host}`;
  };

  const feedUrls = (request, url, agg) => {
    const base = publicBase(request, url);
    const https = `${base}/cal/${agg.feedToken}/${slug(agg.name)}.ics`;
    return { feedUrl: https, webcalUrl: https.replace(/^https?:\/\//, 'webcal://') };
  };

  const present = (request, url, agg) => ({ ...agg, ...feedUrls(request, url, agg) });

  const requireAuth = (request) => {
    if (!config.apiKey) throw new HttpError(503, 'Server has no WEBCAL_API_KEY configured');
    const header = request.headers.get('authorization') || '';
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

  async function handleApi(request, url) {
    const parts = url.pathname.split('/').filter(Boolean); // ['api', 'aggregates', id, 'sources', sid]
    const method = request.method;

    if (parts[1] === 'health') return json(200, { ok: true, version: '0.1.0' });

    requireAuth(request);

    if (parts[1] === 'validate-url' && method === 'POST') {
      const body = await readJson(request);
      const source = validateSource({ url: body.url });
      const r = await fetcher.get(source.url);
      return json(200, { url: source.url, ...fetcher.status(source.url), ok: !r.error || Boolean(r.calendar) });
    }

    if (parts[1] !== 'aggregates') throw new HttpError(404, 'Not found');
    const id = parts[2];
    const sub = parts[3];
    const sid = parts[4];

    if (!id) {
      if (method === 'GET') return json(200, { aggregates: store.list().map((a) => present(request, url, a)) });
      if (method === 'POST') {
        const body = await readJson(request);
        const name = validateName(body.name);
        const sources = Array.isArray(body.sources) ? body.sources.map(validateSource) : [];
        const description = typeof body.description === 'string' ? body.description.slice(0, 1000) : '';
        const agg = await store.create({ name, description, sources });
        log.info?.(`created aggregate ${agg.id} "${agg.name}" with ${agg.sources.length} source(s)`);
        return json(201, present(request, url, agg));
      }
      throw new HttpError(405, 'Method not allowed');
    }

    if (!sub) {
      if (method === 'GET') return json(200, present(request, url, loadAggregate(id)));
      if (method === 'PATCH' || method === 'PUT') {
        loadAggregate(id);
        const body = await readJson(request);
        const patch = {};
        if (body.name !== undefined) patch.name = validateName(body.name);
        if (body.description !== undefined) patch.description = String(body.description).slice(0, 1000);
        if (Array.isArray(body.sources)) patch.sources = body.sources.map(validateSource);
        const agg = await store.update(id, patch);
        return json(200, present(request, url, agg));
      }
      if (method === 'DELETE') {
        loadAggregate(id);
        await store.remove(id);
        return json(200, { ok: true });
      }
      throw new HttpError(405, 'Method not allowed');
    }

    if (sub === 'status' && method === 'GET') {
      const agg = loadAggregate(id);
      await gather(agg, { force: url.searchParams.get('refresh') === '1' });
      return json(200, { id: agg.id, sources: sourceStatus(agg) });
    }

    if (sub === 'refresh' && method === 'POST') {
      const agg = loadAggregate(id);
      for (const s of agg.sources) fetcher.invalidate(s.url);
      await gather(agg, { force: true });
      return json(200, { id: agg.id, sources: sourceStatus(agg) });
    }

    if (sub === 'rotate-token' && method === 'POST') {
      loadAggregate(id);
      const agg = await store.rotateToken(id);
      return json(200, present(request, url, agg));
    }

    if (sub === 'sources') {
      if (!sid && method === 'POST') {
        loadAggregate(id);
        const body = await readJson(request);
        const source = validateSource(body);
        const agg = await store.addSource(id, source);
        return json(201, present(request, url, agg));
      }
      if (sid && (method === 'PATCH' || method === 'PUT')) {
        loadAggregate(id);
        const body = await readJson(request);
        const patch = {};
        if (body.url !== undefined) patch.url = validateSource({ url: body.url }).url;
        if (body.name !== undefined) patch.name = String(body.name).trim().slice(0, 200);
        if (body.prefix !== undefined) patch.prefix = String(body.prefix).slice(0, 50);
        const agg = await store.updateSource(id, sid, patch);
        if (!agg) throw new HttpError(404, 'Source not found');
        return json(200, present(request, url, agg));
      }
      if (sid && method === 'DELETE') {
        loadAggregate(id);
        const agg = await store.removeSource(id, sid);
        if (!agg) throw new HttpError(404, 'Source not found');
        return json(200, present(request, url, agg));
      }
      throw new HttpError(405, 'Method not allowed');
    }

    throw new HttpError(404, 'Not found');
  }

  async function handleFeed(request, url) {
    // /cal/<token>.ics  |  /cal/<token>/<anything>.ics  |  /cal/<token>
    const parts = url.pathname.split('/').filter(Boolean);
    const token = (parts[1] || '').replace(/\.ics$/i, '');
    const agg = token && store.getByToken(token);
    if (!agg) throw new HttpError(404, 'Calendar not found');
    if (request.method !== 'GET' && request.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');

    const results = await gather(agg);
    const failures = results.filter((r) => !r.calendar);
    for (const f of failures) log.warn?.(`aggregate ${agg.id}: source ${f.source.url} unavailable: ${f.error}`);

    const ics = mergeCalendars({
      name: agg.name,
      description: agg.description,
      sources: results.map((r) => ({ id: r.source.id, prefix: r.source.prefix, calendar: r.calendar })),
    });

    return new Response(request.method === 'HEAD' ? null : ics, {
      status: 200,
      headers: {
        'Content-Type': 'text/calendar; charset=utf-8',
        'Content-Disposition': `inline; filename="${slug(agg.name)}.ics"`,
        'Cache-Control': 'public, max-age=300',
        'X-Aggregate-Sources': String(agg.sources.length),
        'X-Aggregate-Failed': String(failures.length),
        ...CORS,
      },
    });
  }

  return async function handler(request) {
    const url = new URL(request.url);
    try {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
      if (url.pathname === '/' || url.pathname === '/api') {
        return json(200, { name: 'WebcalAggregator', feeds: '/cal/<token>.ics', api: '/api/aggregates' });
      }
      if (url.pathname.startsWith('/api/')) return await handleApi(request, url);
      if (url.pathname.startsWith('/cal/')) return await handleFeed(request, url);
      throw new HttpError(404, 'Not found');
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status >= 500) log.error?.(err);
      return json(status, { error: err.message || 'Internal error' });
    }
  };
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Max-Age': '86400',
};

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS },
  });
}

async function readJson(request) {
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > JSON_LIMIT) throw new HttpError(413, 'Request body too large');
  const text = await request.text();
  if (text.length > JSON_LIMIT) throw new HttpError(413, 'Request body too large');
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    throw new HttpError(400, 'Body must be valid JSON');
  }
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
