/**
 * Service worker: the only place that talks to the aggregator server.
 * Content scripts and the popup send {type:'api', ...} messages here so the
 * request runs with the extension's host permissions rather than the page's CSP.
 */

const DEFAULTS = { serverUrl: '', apiKey: '' };

async function getConfig() {
  const stored = await chrome.storage.sync.get(DEFAULTS);
  return { serverUrl: String(stored.serverUrl || '').replace(/\/+$/, ''), apiKey: String(stored.apiKey || '') };
}

async function apiRequest({ method = 'GET', path, body }) {
  const { serverUrl, apiKey } = await getConfig();
  if (!serverUrl || !apiKey) return { ok: false, status: 0, error: 'not_configured' };
  if (!path.startsWith('/api/')) return { ok: false, status: 0, error: 'Invalid API path' };
  let res;
  try {
    res = await fetch(serverUrl + path, {
      method,
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    });
  } catch (err) {
    return { ok: false, status: 0, error: `Could not reach ${serverUrl}: ${err.message || err}` };
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text.slice(0, 200) };
  }
  if (!res.ok) return { ok: false, status: res.status, error: (data && data.error) || `HTTP ${res.status}`, data };
  return { ok: true, status: res.status, data };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    switch (msg && msg.type) {
      case 'api':
        return apiRequest(msg);
      case 'getConfig': {
        const cfg = await getConfig();
        return { configured: Boolean(cfg.serverUrl && cfg.apiKey), serverUrl: cfg.serverUrl };
      }
      case 'openOptions':
        await chrome.runtime.openOptionsPage();
        return { ok: true };
      case 'openTab':
        await chrome.tabs.create({ url: msg.url });
        return { ok: true };
      default:
        return { ok: false, error: 'Unknown message' };
    }
  })().then(sendResponse, (err) => sendResponse({ ok: false, error: String(err && err.message ? err.message : err) }));
  return true; // keep the channel open for the async response
});

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason !== 'install') return;
  const cfg = await getConfig();
  if (!cfg.serverUrl) chrome.runtime.openOptionsPage();
});
