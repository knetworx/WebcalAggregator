/* global chrome */
/**
 * Thin client used by the content script and the popup. Every call is proxied
 * through the service worker (see background.js).
 */
(function () {
  function send(msg) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          const err = chrome.runtime.lastError;
          if (err) reject(new Error(err.message));
          else resolve(res);
        });
      } catch (err) {
        reject(err);
      }
    });
  }

  async function call(method, path, body) {
    const res = await send({ type: 'api', method, path, body });
    if (!res) throw new Error('No response from extension background');
    if (!res.ok) {
      const e = new Error(res.error || 'Request failed');
      e.status = res.status;
      e.notConfigured = res.error === 'not_configured';
      throw e;
    }
    return res.data;
  }

  const api = {
    getConfig: () => send({ type: 'getConfig' }),
    openOptions: () => send({ type: 'openOptions' }),
    openTab: (url) => send({ type: 'openTab', url }),
    list: async () => (await call('GET', '/api/aggregates')).aggregates,
    get: (id) => call('GET', `/api/aggregates/${encodeURIComponent(id)}`),
    create: (payload) => call('POST', '/api/aggregates', payload),
    update: (id, patch) => call('PATCH', `/api/aggregates/${encodeURIComponent(id)}`, patch),
    remove: (id) => call('DELETE', `/api/aggregates/${encodeURIComponent(id)}`),
    status: (id, refresh) => call('GET', `/api/aggregates/${encodeURIComponent(id)}/status${refresh ? '?refresh=1' : ''}`),
    rotateToken: (id) => call('POST', `/api/aggregates/${encodeURIComponent(id)}/rotate-token`),
    validateUrl: (url) => call('POST', '/api/validate-url', { url }),
  };

  window.WebcalAggregatorAPI = api;
})();
