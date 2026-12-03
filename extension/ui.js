/**
 * Shared aggregate-calendar manager UI. Framework-free; rendered with plain DOM so the
 * same code runs inside Google Calendar (content script) and in the toolbar popup.
 *
 * Usage:  WebcalAggregatorUI.mount(rootElement, { api, addToGoogle(url), onClose(), initial })
 */
(function () {
  const api = () => window.WebcalAggregatorAPI;

  // ---- tiny DOM helper -------------------------------------------------------------
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'style') el.style.cssText = v;
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
        else if (k === 'value') el.value = v;
        else if (k === 'checked') el.checked = Boolean(v);
        else if (k === 'disabled') el.disabled = Boolean(v);
        else el.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const c of children.flat(Infinity)) {
      if (c === null || c === undefined || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  function icon(name) {
    const paths = {
      add: 'M11 11V5h2v6h6v2h-6v6h-2v-6H5v-2z',
      close: 'M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z',
      copy: 'M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z',
      back: 'M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z',
      refresh: 'M17.65 6.35A7.958 7.958 0 0 0 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0 1 12 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z',
      check: 'M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z',
      warn: 'M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z',
      layers: 'm11.99 18.54-7.37-5.73L3 14.07l9 7 9-7-1.63-1.27-7.38 5.74zM12 16l7.36-5.73L21 9l-9-7-9 7 1.63 1.27L12 16z',
      link: 'M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7c-2.76 0-5 2.24-5 5s2.24 5 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1zM8 13h8v-2H8v2zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4c2.76 0 5-2.24 5-5s-2.24-5-5-5z',
      delete: 'M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z',
      settings: 'M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.488.488 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.484.484 0 0 0-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z',
    };
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '20');
    svg.setAttribute('height', '20');
    svg.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', paths[name] || '');
    p.setAttribute('fill', 'currentColor');
    svg.append(p);
    return svg;
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = h('textarea', { style: 'position:fixed;opacity:0', value: text });
      document.body.append(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    }
  }

  // ---- component --------------------------------------------------------------------
  function mount(root, opts = {}) {
    const state = {
      view: 'loading',
      aggregates: [],
      editor: null,
      error: null,
      notice: null,
      busy: false,
    };
    let noticeTimer = null;

    function setNotice(text, kind = 'ok') {
      state.notice = text ? { text, kind } : null;
      clearTimeout(noticeTimer);
      if (text) noticeTimer = setTimeout(() => { state.notice = null; render(); }, 3500);
      render();
    }

    function fail(err) {
      if (err && err.notConfigured) {
        state.view = 'notConfigured';
      } else {
        state.error = (err && err.message) || String(err);
      }
      state.busy = false;
      render();
    }

    async function loadList() {
      state.error = null;
      try {
        const cfg = await api().getConfig();
        if (!cfg || !cfg.configured) {
          state.view = 'notConfigured';
          return render();
        }
        state.aggregates = await api().list();
        state.view = 'list';
        render();
      } catch (err) {
        fail(err);
      }
    }

    function openEditor(agg) {
      state.error = null;
      state.editor = agg
        ? {
            id: agg.id,
            name: agg.name,
            feedUrl: agg.feedUrl,
            webcalUrl: agg.webcalUrl,
            // prefixTitles is per subscription: deriving one flag with .some() used to turn
            // prefixing on for every source as soon as any one of them had a prefix.
            sources: agg.sources.map((s) => ({
              id: s.id, url: s.url, name: s.name || '', prefixTitles: Boolean(s.prefix), key: s.id,
            })),
            status: {},
          }
        : {
            id: null,
            name: '',
            sources: [
              { url: '', name: '', prefixTitles: false, key: 'n0' },
              { url: '', name: '', prefixTitles: false, key: 'n1' },
            ],
            status: {},
          };
      state.editor.nextKey = 100;
      state.view = 'editor';
      render();
      if (agg) refreshStatus(false);
    }

    async function refreshStatus(force) {
      const ed = state.editor;
      if (!ed || !ed.id) return;
      try {
        const res = await api().status(ed.id, force);
        if (state.editor !== ed) return;
        ed.status = Object.fromEntries(res.sources.map((s) => [s.id, s]));
        render();
      } catch (err) {
        if (state.editor === ed) { state.error = err.message; render(); }
      }
    }

    function buildPayload(ed) {
      const name = ed.name.trim();
      if (!name) throw new Error('Give the aggregate calendar a name.');
      const sources = ed.sources
        .filter((s) => s.url.trim())
        .map((s) => ({
          id: s.id,
          url: s.url.trim(),
          name: s.name.trim(),
          prefix: s.prefixTitles && s.name.trim() ? `${s.name.trim()}: ` : '',
        }));
      return { name, sources };
    }

    async function save() {
      const ed = state.editor;
      let payload;
      try {
        payload = buildPayload(ed);
      } catch (err) {
        state.error = err.message;
        return render();
      }
      state.busy = true;
      state.error = null;
      render();
      try {
        const agg = ed.id ? await api().update(ed.id, payload) : await api().create(payload);
        state.busy = false;
        state.aggregates = await api().list().catch(() => state.aggregates);
        if (ed.id) {
          openEditor(agg);
          setNotice('Saved. Subscribers will pick up the change on their next sync.');
        } else {
          state.created = agg;
          state.view = 'done';
          render();
        }
        opts.onChange && opts.onChange(state.aggregates);
      } catch (err) {
        fail(err);
      }
    }

    async function remove() {
      const ed = state.editor;
      if (!ed.id) return;
      if (!window.confirm(`Delete "${ed.name}"? Anyone subscribed to its link will stop receiving events.`)) return;
      state.busy = true;
      render();
      try {
        await api().remove(ed.id);
        state.busy = false;
        await loadList();
        opts.onChange && opts.onChange(state.aggregates);
        setNotice('Aggregate calendar deleted.');
      } catch (err) {
        fail(err);
      }
    }

    async function rotate() {
      const ed = state.editor;
      if (!window.confirm('Generate a new link? The old link will stop working and everyone will need to re-subscribe.')) return;
      state.busy = true;
      render();
      try {
        const agg = await api().rotateToken(ed.id);
        state.busy = false;
        state.aggregates = await api().list().catch(() => state.aggregates);
        openEditor(agg);
        setNotice('New link generated.');
      } catch (err) {
        fail(err);
      }
    }

    // ---- rendering ---------------------------------------------------------------
    function render() {
      root.replaceChildren(renderView());
    }

    function header(title, { back } = {}) {
      return h('div', { class: 'wa-header' },
        back ? h('button', { class: 'wa-iconbtn', title: 'Back', onClick: back }, icon('back')) : icon('layers'),
        h('h2', { class: 'wa-title' }, title),
        opts.onClose ? h('button', { class: 'wa-iconbtn', title: 'Close', onClick: opts.onClose }, icon('close')) : null,
      );
    }

    function banner() {
      const items = [];
      if (state.error) items.push(h('div', { class: 'wa-banner wa-banner-error' }, icon('warn'), h('span', null, state.error)));
      if (state.notice) items.push(h('div', { class: `wa-banner wa-banner-${state.notice.kind}` }, icon('check'), h('span', null, state.notice.text)));
      return items;
    }

    function renderView() {
      switch (state.view) {
        case 'loading':
          return h('div', { class: 'wa-root' }, header('Aggregate calendars'), h('div', { class: 'wa-body wa-muted' }, 'Loading…'));
        case 'notConfigured':
          return h('div', { class: 'wa-root' },
            header('Aggregate calendars'),
            h('div', { class: 'wa-body' },
              h('p', null, 'Connect the extension to your Webcal Aggregator server first.'),
              h('button', { class: 'wa-btn wa-btn-primary', onClick: () => api().openOptions() }, icon('settings'), 'Open extension settings'),
              h('p', { class: 'wa-muted wa-small' }, 'Then come back here and reload this page.'),
            ));
        case 'list':
          return renderList();
        case 'editor':
          return renderEditor();
        case 'done':
          return renderDone();
        default:
          return h('div', null);
      }
    }

    function linkRow(webcalUrl, { compact } = {}) {
      return h('div', { class: 'wa-linkrow' },
        h('input', { class: 'wa-input wa-link', value: webcalUrl, readonly: true, onFocus: (e) => e.target.select() }),
        h('button', {
          class: 'wa-btn', title: 'Copy link',
          onClick: async () => { (await copyText(webcalUrl)) ? setNotice('Link copied') : setNotice('Copy failed', 'error'); },
        }, icon('copy'), compact ? null : 'Copy'),
      );
    }

    function renderList() {
      const list = state.aggregates.length
        ? state.aggregates.map((agg) =>
            h('div', { class: 'wa-card wa-card-click', role: 'button', tabindex: '0', onClick: () => openEditor(agg), onKeydown: (e) => { if (e.key === 'Enter') openEditor(agg); } },
              h('div', { class: 'wa-card-main' },
                h('div', { class: 'wa-card-title' }, agg.name),
                h('div', { class: 'wa-muted wa-small' }, `${agg.sources.length} subscription${agg.sources.length === 1 ? '' : 's'}`),
              ),
              h('button', {
                class: 'wa-iconbtn', title: 'Copy webcal link',
                onClick: async (e) => { e.stopPropagation(); (await copyText(agg.webcalUrl)) && setNotice('Link copied'); },
              }, icon('copy')),
            ))
        : [h('p', { class: 'wa-muted' }, 'No aggregate calendars yet. Create one to combine several subscriptions into a single link.')];

      return h('div', { class: 'wa-root' },
        header('Aggregate calendars'),
        h('div', { class: 'wa-body' },
          banner(),
          h('button', { class: 'wa-btn wa-btn-primary', onClick: () => openEditor(null) }, icon('add'), 'Create aggregate calendar'),
          h('div', { class: 'wa-list' }, list),
        ));
    }

    function sourceRow(ed, src, index) {
      const st = src.id ? ed.status[src.id] : null;
      let statusEl = null;
      if (st) {
        if (st.error && !st.fetched) statusEl = h('span', { class: 'wa-chip wa-chip-error', title: st.error }, icon('warn'), 'Unavailable');
        else if (st.fetched) statusEl = h('span', { class: 'wa-chip wa-chip-ok', title: st.error ? `Serving cached copy: ${st.error}` : `Last fetched ${st.fetchedAt}` },
          icon('check'), `${st.eventCount} event${st.eventCount === 1 ? '' : 's'}`);
      }
      const prefixBox = h('input', {
        type: 'checkbox', checked: Boolean(src.prefixTitles), disabled: !src.name.trim(),
        'aria-label': `Prefix event titles for subscription ${index + 1}`,
        onChange: (e) => { src.prefixTitles = e.target.checked; },
      });
      const prefixLabel = h('label', { class: 'wa-checkbox wa-checkbox-inline' }, prefixBox, ' Prefix titles');

      const labelInput = h('input', {
        class: 'wa-input wa-input-label', type: 'text', placeholder: 'Label (optional)', value: src.name,
        'aria-label': `Label for subscription ${index + 1}`,
        // Deliberately no render() here: re-rendering replaces this very input on every
        // keystroke, which drops focus after one letter. Update the dependent control in place.
        onInput: (e) => { src.name = e.target.value; syncPrefixControl(); },
      });

      /** Keep the prefix toggle consistent with the label without rebuilding the row. */
      function syncPrefixControl() {
        const label = src.name.trim();
        prefixBox.disabled = !label;
        if (!label && src.prefixTitles) {
          src.prefixTitles = false;
          prefixBox.checked = false;
        }
        prefixLabel.title = label
          ? `Show events from this subscription as "${label}: Event title"`
          : 'Add a label first — it becomes the prefix';
      }
      syncPrefixControl();

      return h('div', { class: 'wa-source' },
        h('div', { class: 'wa-source-fields' },
          h('input', {
            class: 'wa-input', type: 'url', placeholder: 'webcal:// or https:// subscription URL', value: src.url, spellcheck: 'false',
            'aria-label': `Subscription URL ${index + 1}`,
            onInput: (e) => { src.url = e.target.value; },
            onBlur: () => {
              // auto-suggest a label from the calendar name when the user has not typed one
              const u = src.url.trim();
              if (!u || src.name || src.id) return;
              api().validateUrl(u).then((r) => {
                // Resolves while the user is probably already typing in the label field, so
                // write straight into the input instead of re-rendering and stealing focus.
                if (!r || !r.calendarName || src.name) return;
                src.name = r.calendarName;
                labelInput.value = r.calendarName;
                syncPrefixControl();
              }).catch(() => {});
            },
          }),
          labelInput,
          prefixLabel,
        ),
        statusEl,
        h('button', {
          class: 'wa-iconbtn', title: 'Remove this subscription',
          onClick: () => { ed.sources.splice(index, 1); if (!ed.sources.length) ed.sources.push({ url: '', name: '', prefixTitles: false, key: `n${ed.nextKey++}` }); render(); },
        }, icon('close')),
      );
    }

    function renderEditor() {
      const ed = state.editor;
      const isNew = !ed.id;
      return h('div', { class: 'wa-root' },
        header(isNew ? 'Create aggregate calendar' : ed.name, { back: () => loadList() }),
        h('div', { class: 'wa-body' },
          banner(),
          !isNew && h('div', { class: 'wa-section' },
            h('label', { class: 'wa-label' }, 'Shareable link'),
            linkRow(ed.webcalUrl),
            h('p', { class: 'wa-muted wa-small' }, 'Give this link to anyone (your work account, your partner). Adding or removing subscriptions below updates their calendar automatically; they never need a new link.'),
            h('div', { class: 'wa-actions' },
              opts.addToGoogle && h('button', { class: 'wa-btn', onClick: () => opts.addToGoogle(ed.feedUrl, ed.name) }, icon('link'), 'Add to this Google Calendar'),
              h('button', { class: 'wa-btn', onClick: () => refreshStatus(true) }, icon('refresh'), 'Re-check subscriptions'),
            ),
          ),
          h('div', { class: 'wa-section' },
            h('label', { class: 'wa-label', for: 'wa-name' }, 'Name'),
            h('input', { id: 'wa-name', class: 'wa-input', type: 'text', placeholder: 'e.g. Hockey, Health appointments', value: ed.name, onInput: (e) => { ed.name = e.target.value; } }),
          ),
          h('div', { class: 'wa-section' },
            h('label', { class: 'wa-label' }, 'Subscriptions'),
            h('div', { class: 'wa-sources' }, ed.sources.map((s, i) => sourceRow(ed, s, i))),
            h('button', { class: 'wa-btn wa-btn-text', onClick: () => { ed.sources.push({ url: '', name: '', prefixTitles: false, key: `n${ed.nextKey++}` }); render(); focusLastUrl(); } }, icon('add'), 'Add another subscription'),
            h('p', { class: 'wa-muted wa-small' }, 'Tick "Prefix titles" on a subscription whose event names don\'t say which team they belong to — "scrimmage" becomes "Warriors: scrimmage". Leave it off for feeds that already name themselves.'),
          ),
          h('div', { class: 'wa-footer' },
            !isNew && h('button', { class: 'wa-btn wa-btn-danger-text', disabled: state.busy, onClick: remove }, icon('delete'), 'Delete'),
            !isNew && h('button', { class: 'wa-btn wa-btn-text', disabled: state.busy, onClick: rotate, title: 'Invalidate the current link and issue a new one' }, 'New link'),
            h('span', { class: 'wa-spacer' }),
            h('button', { class: 'wa-btn', disabled: state.busy, onClick: () => loadList() }, 'Cancel'),
            h('button', { class: 'wa-btn wa-btn-primary', disabled: state.busy, onClick: save }, state.busy ? 'Saving…' : isNew ? 'Create calendar' : 'Save changes'),
          ),
        ));
    }

    function focusLastUrl() {
      const inputs = root.querySelectorAll('.wa-source input[type="url"]');
      if (inputs.length) inputs[inputs.length - 1].focus();
    }

    function renderDone() {
      const agg = state.created;
      return h('div', { class: 'wa-root' },
        header('Aggregate calendar created', { back: () => loadList() }),
        h('div', { class: 'wa-body' },
          banner(),
          h('p', null, h('strong', null, agg.name), ` combines ${agg.sources.length} subscription${agg.sources.length === 1 ? '' : 's'}. Share this link:`),
          linkRow(agg.webcalUrl),
          h('div', { class: 'wa-actions' },
            opts.addToGoogle && h('button', { class: 'wa-btn wa-btn-primary', onClick: () => opts.addToGoogle(agg.feedUrl, agg.name) }, icon('link'), 'Add to this Google Calendar'),
            h('button', { class: 'wa-btn', onClick: () => openEditor(agg) }, 'Edit subscriptions'),
          ),
          h('p', { class: 'wa-muted wa-small' },
            'Google Calendar refreshes subscribed links on its own schedule (typically every 12–24 hours). New events you add to this aggregate will appear for every subscriber after their next refresh.'),
        ));
    }

    render();
    // Both branches need .catch(fail): without it a rejected getConfig() (most often a
    // stale service worker after the extension is reloaded under an open Calendar tab)
    // leaves the dialog stuck on "Loading…" with nothing shown to the user.
    if (opts.initial && opts.initial.aggregate) {
      api().getConfig().then((cfg) => (cfg && cfg.configured ? openEditor(opts.initial.aggregate) : loadList()), fail);
    } else if (opts.initial && opts.initial.create) {
      api().getConfig().then((cfg) => (cfg && cfg.configured ? openEditor(null) : loadList()), fail);
    } else {
      loadList();
    }

    return { reload: loadList, openEditor, getState: () => state };
  }

  window.WebcalAggregatorUI = { mount, h, icon };
})();
