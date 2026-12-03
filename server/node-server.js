import http from 'node:http';
import { createHandler } from './app.js';

/**
 * Adapts the Fetch-API handler in app.js to a node:http server, so `npm start`
 * and the test suite keep working while Cloudflare Workers calls the same handler
 * directly. This file is the only place node:http appears.
 */
export function createServer(deps) {
  const handler = createHandler(deps);

  return http.createServer(async (req, res) => {
    try {
      const request = await toRequest(req);
      const response = await handler(request);
      await writeResponse(res, response, req.method === 'HEAD');
    } catch (err) {
      deps.log?.error?.(err);
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Internal error' }));
    }
  });
}

async function toRequest(req) {
  const host = req.headers.host || 'localhost';
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    for (const v of Array.isArray(value) ? value : [value]) headers.append(key, v);
  }

  // Request rejects a body on GET/HEAD, so only collect one when a body is possible.
  let body;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (chunks.length) body = Buffer.concat(chunks);
  }

  return new Request(`http://${host}${req.url}`, { method: req.method, headers, body });
}

async function writeResponse(res, response, isHead) {
  const headers = {};
  for (const [key, value] of response.headers) headers[key] = value;
  res.writeHead(response.status, headers);
  if (isHead || !response.body) return res.end();
  res.end(Buffer.from(await response.arrayBuffer()));
}
