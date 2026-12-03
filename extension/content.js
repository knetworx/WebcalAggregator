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
  let renderedNavSignature = null;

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

  /** Selector for things that look like their own nav row, used to detect containers. */
  const NAV_ITEM_SELECTOR = 'a[href], [role="tab"], [role="link"], [role="treeitem"], [role="menuitem"], [role="option"]';
  const MAX_ITEM_DESCENDANTS = 40;

  /**
   * True when `candidate` is a single nav row rather than a section wrapping several.
   * Cloning a wrapper duplicates every row inside it — and because cloneNavItem() strips
   * href/jsaction from the copy, those duplicates render as dead calendars sitting on top
   * of the real ones. Reject anything containing nav rows unrelated to the matched label.
   */
  function isSingleNavItem(candidate, origin) {
    if (candidate.querySelectorAll('*').length > MAX_ITEM_DESCENDANTS) return false;
    for (const inner of candidate.querySelectorAll(NAV_ITEM_SELECTOR)) {
      if (inner !== origin && !inner.contains(origin)) return false;
    }
    return true;
  }

  function navItemFor(el) {
    let cur = el;
    for (let i = 0; i < 8 && cur && cur !== document.body; i++) {
      const role = cur.getAttribute && cur.getAttribute('role');
      if (cur.tagName === 'A' || (role && NAV_ROLES.has(role))) {
        // Fall back to the label element itself rather than clone a whole section.
        return isSingleNavItem(cur, el) ? cur : el;
      }
      cur = cur.parentElement;
    }
    return el.parentElement && isSingleNavItem(el.parentElement, el) ? el.parentElement : el;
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
    // Runs before the existing-node check so a node Google adopted is disowned and then
    // re-created in this same pass. Disowning only touches attributes, which is not a
    // childList mutation, so the observer would not otherwise wake us to rebuild.
    disownAdoptedNodes();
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
      if (create.dataset.waNav !== 'create' || (create.textContent || '').trim() !== LABELS.createItem) return;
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

  /** Identity of the nav we want on screen, so we can skip rebuilding an identical one. */
  function navSignature() {
    return JSON.stringify(aggregates.map((agg) => [agg.id, agg.name]));
  }

  /** The label we wrote into a given injected node, so we can tell if it still holds it. */
  function expectedLabelFor(node) {
    if (node.dataset.waNav === 'header') return LABELS.sectionHeader;
    if (node.dataset.waNav === 'create') return LABELS.createItem;
    const agg = aggregates.find((a) => a.id === node.dataset.waId);
    return agg ? agg.name : null;
  }

  /**
   * We insert clones into a list that Google's own renderer owns. When the settings SPA
   * re-renders that list it can adopt one of our nodes and patch a different calendar's
   * content into it — the node keeps our marker and our click handler while displaying
   * one of the user's calendars, so clicking that calendar opened our dialog.
   *
   * Detect adopted nodes by the label no longer matching what we wrote, and disown them:
   * strip our attributes and leave the node alone. It belongs to Google now, and deleting
   * it would remove a real calendar from the nav.
   */
  function disownAdoptedNodes() {
    let adopted = 0;
    for (const node of document.querySelectorAll('[data-wa-nav]')) {
      const expected = expectedLabelFor(node);
      if (expected !== null && (node.textContent || '').trim() === expected) continue;
      delete node.dataset.waNav;
      delete node.dataset.waId;
      node.classList.remove('wa-nav-item', 'wa-nav-active');
      adopted++;
    }
    return adopted;
  }

  function renderAggregateNav() {
    if (!isSettingsPage()) return;

    // Rebuilding unconditionally is what made this loop: every remove()/insert() below is
    // a childList mutation, the observer watches the whole subtree, and it schedules another
    // inject 250ms later — forever. Bail out when the rendered nav already matches, so a
    // steady state produces no mutations at all. If Google re-rendered its own nav and
    // dropped our nodes, the count check below fails and we rebuild as intended.
    disownAdoptedNodes();
    const signature = navSignature();
    const onPage = document.querySelectorAll('[data-wa-nav="agg"]').length;
    const headerOk = !aggregates.length || document.querySelector('[data-wa-nav="header"]');
    if (signature === renderedNavSignature && onPage === aggregates.length && headerOk) return;

    // Only ever remove nodes still holding the label we gave them; disowned ones are Google's.
    document.querySelectorAll('[data-wa-nav="agg"], [data-wa-nav="header"]').forEach((n) => n.remove());
    renderedNavSignature = null;
    if (!aggregates.length) {
      renderedNavSignature = signature;
      return;
    }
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
        // If Google's renderer repurposed this node, it is showing one of the user's own
        // calendars now. Let the click through untouched instead of opening our dialog.
        if (el.dataset.waNav !== 'agg' || (el.textContent || '').trim() !== agg.name) return;
        e.preventDefault();
        e.stopPropagation();
        el.classList.add('wa-nav-active');
        openDialog({ aggregate: agg });
      }, true);
      return el;
    });
    headerEl.before(header, ...items);
    renderedNavSignature = signature;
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
    renderedNavSignature = null; // Google rebuilds its nav across routes; force a re-render.
    if (isSettingsPage()) {
      scheduleInject();
      maybePrefill();
    } else {
      closeDialog();
      removeFab();
    }
  }

  /** Nodes this extension owns — mutations involving only these are our own echo. */
  function isOurNode(node) {
    if (node.nodeType !== 1) return false;
    return Boolean(
      node.closest('[data-wa-nav], .wa-backdrop, .wa-fab, .wa-toast') ||
        node.matches('[data-wa-nav], .wa-backdrop, .wa-fab, .wa-toast'),
    );
  }

  /** True when every node added or removed in this batch belongs to us. */
  function onlyOurMutations(records) {
    return records.every((rec) => {
      const nodes = [...rec.addedNodes, ...rec.removedNodes];
      return nodes.length > 0 && nodes.every(isOurNode);
    });
  }

  new MutationObserver((records) => {
    if (location.href !== lastHref) return onUrlChange();
    // Ignore the mutations we caused ourselves, so injecting can never schedule another inject.
    if (onlyOurMutations(records)) return;
    if (isSettingsPage()) scheduleInject();
  }).observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener('popstate', () => setTimeout(onUrlChange, 0));
  setInterval(() => { if (location.href !== lastHref) onUrlChange(); }, 750);

  // Aggregates are server state, so a tab that has been sitting in the background can be
  // showing a stale list — create one in another tab and this nav would not know about it
  // until a reload. Re-fetch whenever the tab becomes visible again, which is exactly when
  // the user has come back from doing something elsewhere.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && isSettingsPage()) loadAggregates();
  });

  onUrlChange();
})();
