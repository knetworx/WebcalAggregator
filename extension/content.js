/* global chrome */
/**
 * Content script for calendar.google.com.
 *
 *  - On the Settings page, adds an "Aggregate calendar" entry under "Add calendar" and an
 *    "Aggregate calendars" section listing your existing aggregates. Both open a dialog
 *    rendered by ui.js. Nav entries are cloned from Google's own nodes so they inherit
 *    Google's styling; if the nav can't be found (non-English UI, redesign) a floating
 *    button is shown instead and the toolbar popup always works.
 *  - On the "From URL" page, pre-fills the URL field when you clicked
 *    "Add to this Google Calendar" in the dialog.
 */
(function () {
  const UI = window.WebcalAggregatorUI;
  const API = window.WebcalAggregatorAPI;
  if (!UI || !API) return;

  // English labels of Google's settings nav. Add translations here if you use another UI language.
  const LABELS = {
    fromUrl: ['From URL'],
    otherCalendarsHeader: ['Settings for other calendars'],
    createItem: 'Aggregate calendar',
    sectionHeader: 'Aggregate calendars',
  };
  const NAV_ROLES = new Set(['tab', 'link', 'button', 'treeitem', 'menuitem', 'option', 'heading']);
  const GOOGLE_ATTRS = ['jsaction', 'jsname', 'jscontroller', 'jsmodel', 'jslog', 'data-ved', 'data-idom-class'];

  let aggregates = [];
  let aggregatesLoaded = false;
  let dialog = null;
  let lastHref = '';
  let fabTimer = null;

  // ---- helpers ---------------------------------------------------------------------
  const isSettingsPage = () => /\/calendar\/(u\/\d+\/)?r\/settings/.test(location.pathname);
  const isAddByUrlPage = () => /\/r\/settings\/addbyurl/.test(location.pathname);
  const userPrefix = () => (location.pathname.match(/^\/calendar\/u\/\d+/) || ['/calendar'])[0];
  const addByUrlHref = () => `https://calendar.google.com${userPrefix()}/r/settings/addbyurl`;

  function isDarkTheme() {
    const parse = (c) => (c.match(/\d+(\.\d+)?/g) || []).map(Number);
    const lum = ([r, g, b]) => 0.299 * r + 0.587 * g + 0.114 * b;
    const cs = getComputedStyle(document.body);
    const bg = parse(cs.backgroundColor);
    if (bg.length >= 3 && (bg.length < 4 || bg[3] > 0)) return lum(bg) < 128;
    const fg = parse(cs.color);
    if (fg.length >= 3) return lum(fg) > 128;
    return matchMedia('(prefers-color-scheme: dark)').matches;
  }

  function findElementByText(labels) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const t = node.nodeValue.trim();
      if (!t || !labels.includes(t)) continue;
      const el = node.parentElement;
      if (el && !el.closest('[data-wa-nav]') && !el.closest('.wa-backdrop')) return el;
    }
    return null;
  }

  function navItemFor(el) {
    let cur = el;
    for (let i = 0; i < 8 && cur && cur !== document.body; i++) {
      const role = cur.getAttribute && cur.getAttribute('role');
      if (cur.tagName === 'A' || (role && NAV_ROLES.has(role))) return cur;
      cur = cur.parentElement;
    }
    return el.parentElement || el;
  }

  function cloneNavItem(item, originalLabel, newLabel, key) {
    const clone = item.cloneNode(true);
    const all = [clone, ...clone.querySelectorAll('*')];
    for (const n of all) {
      n.removeAttribute('id');
      n.removeAttribute('href');
      for (const a of GOOGLE_ATTRS) n.removeAttribute(a);
      if (n.getAttribute('aria-selected') === 'true') n.setAttribute('aria-selected', 'false');
      if (n.getAttribute('aria-current')) n.removeAttribute('aria-current');
    }
    const walker = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT);
    let node;
    let replaced = false;
    while ((node = walker.nextNode())) {
      if (node.nodeValue.trim() === originalLabel) {
        node.nodeValue = newLabel;
        replaced = true;
        break;
      }
    }
    if (!replaced) clone.textContent = newLabel;
    clone.dataset.waNav = key;
    clone.classList.add('wa-nav-item');
    clone.setAttribute('title', newLabel);
    return clone;
  }

  function toast(text, ms = 6000) {
    document.querySelectorAll('.wa-toast').forEach((t) => t.remove());
    const el = UI.h('div', { class: 'wa-toast' }, text);
    document.body.append(el);
    setTimeout(() => el.remove(), ms);
  }

  // ---- dialog ----------------------------------------------------------------------
  function closeDialog() {
    if (dialog) dialog.remove();
    dialog = null;
    document.removeEventListener('keydown', onKey, true);
    document.querySelectorAll('.wa-nav-active').forEach((n) => n.classList.remove('wa-nav-active'));
  }

  function onKey(e) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      closeDialog();
    }
  }

  function openDialog(initial) {
    closeDialog();
    const box = UI.h('div', { class: 'wa-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': LABELS.sectionHeader });
    dialog = UI.h('div', { class: `wa-backdrop${isDarkTheme() ? ' wa-dark' : ''}`, onClick: (e) => { if (e.target === dialog) closeDialog(); } }, box);
    document.body.append(dialog);
    document.addEventListener('keydown', onKey, true);
    UI.mount(box, {
      initial,
      onClose: closeDialog,
      addToGoogle,
      onChange: (list) => {
        aggregates = list;
        renderAggregateNav();
      },
    });
    const first = box.querySelector('input, button');
    if (first) first.focus();
  }

  async function addToGoogle(feedUrl, name) {
    await chrome.storage.local.set({ waPending: { url: feedUrl, name, ts: Date.now() } });
    closeDialog();
    location.assign(addByUrlHref());
  }

  // ---- nav injection ---------------------------------------------------------------
  async function loadAggregates() {
    try {
      const cfg = await API.getConfig();
      if (!cfg || !cfg.configured) return;
      aggregates = await API.list();
      aggregatesLoaded = true;
      renderAggregateNav();
    } catch (err) {
      console.warn('[WebcalAggregator] could not load aggregates:', err.message);
    }
  }

  function injectNav() {
    if (!isSettingsPage()) return false;
    const existing = document.querySelector('[data-wa-nav="create"]');
    if (existing && document.contains(existing)) {
      renderAggregateNav();
      return true;
    }
    const fromUrlText = findElementByText(LABELS.fromUrl);
    if (!fromUrlText) return false;
    const item = navItemFor(fromUrlText);
    const create = cloneNavItem(item, fromUrlText.textContent.trim(), LABELS.createItem, 'create');
    create.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      create.classList.add('wa-nav-active');
      openDialog({ create: true });
    }, true);
    item.after(create);
    removeFab();
    renderAggregateNav();
    return true;
  }

  function renderAggregateNav() {
    if (!isSettingsPage()) return;
    document.querySelectorAll('[data-wa-nav="agg"], [data-wa-nav="header"]').forEach((n) => n.remove());
    if (!aggregates.length) return;
    const templateText = findElementByText(LABELS.fromUrl);
    const headerText = findElementByText(LABELS.otherCalendarsHeader);
    if (!templateText || !headerText) return;
    const template = navItemFor(templateText);
    const headerEl = navItemFor(headerText);
    const header = cloneNavItem(headerEl, headerText.textContent.trim(), LABELS.sectionHeader, 'header');
    const items = aggregates.map((agg) => {
      const el = cloneNavItem(template, templateText.textContent.trim(), agg.name, 'agg');
      el.dataset.waId = agg.id;
      el.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        el.classList.add('wa-nav-active');
        openDialog({ aggregate: agg });
      }, true);
      return el;
    });
    headerEl.before(header, ...items);
  }

  function ensureFab() {
    if (!isSettingsPage() || document.querySelector('[data-wa-nav="create"]') || document.querySelector('.wa-fab')) return;
    const fab = UI.h('button', { class: 'wa-fab', title: 'Manage aggregate calendars', onClick: () => openDialog(null) }, UI.icon('layers'), LABELS.sectionHeader);
    document.body.append(fab);
  }

  function removeFab() {
    document.querySelectorAll('.wa-fab').forEach((n) => n.remove());
    clearTimeout(fabTimer);
    fabTimer = null;
  }

  // ---- "From URL" pre-fill ---------------------------------------------------------
  function visible(el) {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function findUrlInput() {
    const inputs = [...document.querySelectorAll('input[type="text"], input[type="url"], input:not([type])')].filter(
      (i) => visible(i) && !i.closest('[role="navigation"]') && !i.closest('.wa-backdrop'),
    );
    const byLabel = inputs.find((i) => /url/i.test(`${i.getAttribute('aria-label') || ''} ${i.placeholder || ''}`));
    return byLabel || inputs[0] || null;
  }

  function setNativeValue(input, value) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function waitFor(fn, ms) {
    return new Promise((resolve) => {
      const start = Date.now();
      const tick = () => {
        const v = fn();
        if (v) return resolve(v);
        if (Date.now() - start > ms) return resolve(null);
        setTimeout(tick, 200);
      };
      tick();
    });
  }

  async function maybePrefill() {
    if (!isAddByUrlPage()) return;
    const { waPending } = await chrome.storage.local.get('waPending');
    if (!waPending || Date.now() - waPending.ts > 10 * 60 * 1000) return;
    await chrome.storage.local.remove('waPending');
    const input = await waitFor(findUrlInput, 8000);
    if (!input) {
      toast(`Paste this link into the URL field: ${waPending.url}`, 15000);
      return;
    }
    setNativeValue(input, waPending.url);
    input.focus();
    toast(`"${waPending.name}" link filled in. Click "Add calendar" to finish.`, 8000);
  }

  // ---- lifecycle -------------------------------------------------------------------
  let debounce = null;
  function scheduleInject() {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      if (!isSettingsPage()) return;
      if (!aggregatesLoaded) loadAggregates();
      if (!injectNav() && !fabTimer) fabTimer = setTimeout(ensureFab, 4000);
    }, 250);
  }

  function onUrlChange() {
    lastHref = location.href;
    if (isSettingsPage()) {
      scheduleInject();
      maybePrefill();
    } else {
      closeDialog();
      removeFab();
    }
  }

  new MutationObserver(() => {
    if (location.href !== lastHref) onUrlChange();
    else if (isSettingsPage()) scheduleInject();
  }).observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener('popstate', () => setTimeout(onUrlChange, 0));
  setInterval(() => { if (location.href !== lastHref) onUrlChange(); }, 750);

  onUrlChange();
})();
