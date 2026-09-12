/* global chrome */
(function () {
  if (matchMedia('(prefers-color-scheme: dark)').matches) document.documentElement.classList.add('wa-dark');

  const $ = (id) => document.getElementById(id);
  const result = $('result');

  function show(text, ok) {
    result.textContent = text;
    result.className = ok ? 'ok' : 'err';
  }

  chrome.storage.sync.get({ serverUrl: '', apiKey: '' }).then((cfg) => {
    $('serverUrl').value = cfg.serverUrl;
    $('apiKey').value = cfg.apiKey;
  });

  $('save').addEventListener('click', async () => {
    const serverUrl = $('serverUrl').value.trim().replace(/\/+$/, '');
    const apiKey = $('apiKey').value.trim();
    let origin;
    try {
      const u = new URL(serverUrl);
      if (!/^https?:$/.test(u.protocol)) throw new Error();
      origin = `${u.origin}/*`;
    } catch {
      return show('Enter a valid http(s) server URL.', false);
    }
    if (!apiKey) return show('Enter the API key.', false);

    // Ask for host permission for exactly this server so requests work even if the
    // server is behind a proxy that strips CORS headers. Must run inside the click handler.
    try {
      await chrome.permissions.request({ origins: [origin] });
    } catch (err) {
      console.warn('permission request failed', err);
    }

    await chrome.storage.sync.set({ serverUrl, apiKey });
    show('Saved. Testing connection…', true);

    chrome.runtime.sendMessage({ type: 'api', method: 'GET', path: '/api/aggregates' }, (res) => {
      if (chrome.runtime.lastError) return show(chrome.runtime.lastError.message, false);
      if (!res || !res.ok) return show(`Connection failed: ${(res && res.error) || 'unknown error'}`, false);
      const n = res.data.aggregates.length;
      show(`Connected. ${n} aggregate calendar${n === 1 ? '' : 's'} on the server.`, true);
    });
  });
})();
