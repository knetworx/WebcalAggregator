/* global chrome */
/**
 * Thin client used by the content script and the popup. Every call is proxied
 * through the service worker (see background.js).
 */
(function () {
  /**
   * Reloading the extension orphans the content script already running in an open
   * Calendar tab: every sendMessage from it then fails with a message Chrome writes
   * for developers, not users. Rewrite those into the one action that fixes it.
   */
  function friendly(err) {
    const message = (err && err.message) || String(err);
    if (/context invalidated|receiving end does not exist|message port closed/i.test(message)) {
      return new Error('Extension was reloaded. Refresh this Google Calendar tab to reconnect.');
    }
    return err instanceof Error ? err : new Error(message);
  }

  function send(msg) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          const err = chrome.runtime.lastError;
          if (err) reject(friendly(err));
          else resolve(res);
        });
      } catch (err) {
        reject(friendly(err));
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
