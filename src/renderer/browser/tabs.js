// Tabs: one <webview> per tab, a tab strip with smooth drag-to-reorder, tab
// groups, pinning, muting, sleeping (memory saver) and reopening closed tabs.
//
// Spaces: `tabs`, `groups` and `active` are those of the space the window shows. The tabs of the
// other spaces wait in `stash`; they stay loaded, but are not in the strip.
// Split view: two tabs of a space form a pair ({ l, r, ratio }) and are shown side by side.
import { ctx, NEWTAB, isNewTab, partitionFor } from './ctx.js';
import { icon } from '/shared/icons.js';
import { t, tn } from '/shared/i18n.js';
import { esc, hostOf, formatBytes } from '/shared/util.js';

let nextId = 1;
let nextGroup = 1;
const MAX_CLOSED = 25;
const DRAG_THRESHOLD = 5;
const DETACH_DISTANCE = 56; // how far below/above the strip a tab is pulled before it leaves it
export const GROUP_COLORS = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];

function safe(fn, fallback) {
  try { return fn(); } catch { return fallback; }
}

function originOf(url) {
  try { return new URL(url).origin; } catch { return ''; }
}

// The strip runs along the title bar, or down the sidebar with vertical tabs.
const HORIZONTAL = { start: 'left', size: 'width', offset: 'offsetWidth', client: 'clientX', cross: 'clientY', margins: ['marginLeft', 'marginRight'], scroll: 'scrollLeft', move: (v) => `translateX(${v}px)` };
const VERTICAL = { start: 'top', size: 'height', offset: 'offsetHeight', client: 'clientY', cross: 'clientX', margins: ['marginTop', 'marginBottom'], scroll: 'scrollTop', move: (v) => `translateY(${v}px)` };

const reducedMotion = () => document.documentElement.dataset.motion === 'reduced' || matchMedia('(prefers-reduced-motion: reduce)').matches;

export class Tab {
  constructor(mgr, { url = NEWTAB, title = '', pinned = false, sleeping = false, openerId = null, group = null, restore = null, space = 'default' }) {
    this.mgr = mgr;
    this.id = nextId++;
    this.url = url;
    this.title = title;
    this.favicon = null;
    this.pinned = pinned;
    this.group = pinned ? null : group;
    this.space = space;
    this.pair = null; // split view: { l, r, ratio }
    this.reader = false; // reading mode is open
    this.readable = false; // the page looks like an article
    this.loading = false;
    this.audible = false;
    this.muted = false;
    this.canGoBack = false;
    this.canGoForward = false;
    this.zoom = 1;
    this.volume = 1; // volume booster level, 1 = 100% (see main/volume.js)
    this.blocked = 0;
    this.error = null;
    this.crashed = false;
    this.htmlFullscreen = false;
    this.ready = false;
    this.wcId = null;
    this.webview = null;
    this.sleeping = sleeping;
    this.lastActive = Date.now();
    this.openerId = openerId;
    this.typed = null;
    this.findText = '';
    this.restoreToken = typeof restore === 'string' ? restore : null; // history handed over from another window
    this.el = this.buildEl();
    if (!sleeping) this.createWebview(url);
    this.render();
  }

  buildEl() {
    const el = document.createElement('div');
    el.className = 'tab entering';
    el.setAttribute('role', 'tab');
    el.addEventListener('animationend', (e) => {
      if (e.target === el) el.classList.remove('entering');
    });
    el.dataset.id = String(this.id);
    el.innerHTML = `
      <span class="tab-corner l"></span><span class="tab-corner r"></span><span class="tab-gline"></span>
      <div class="tab-icon"><span class="spinner"></span></div>
      <div class="tab-title"></div>
      <button class="tab-audio" tabindex="-1"></button>
      <button class="tab-close" tabindex="-1">${icon('close')}</button>`;
    el.querySelector('.tab-close').addEventListener('click', (e) => {
      e.stopPropagation();
      this.mgr.close(this, { fromMouse: true });
    });
    el.querySelector('.tab-audio').addEventListener('click', (e) => {
      e.stopPropagation();
      this.setMuted(!this.muted);
    });
    el.addEventListener('mousedown', (e) => {
      if (e.button === 1) e.preventDefault();
    });
    el.addEventListener('auxclick', (e) => {
      if (e.button === 1) this.mgr.close(this, { fromMouse: true });
    });
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      this.mgr.hoverCard.hide(true);
      this.mgr.showContextMenu(this);
    });
    el.addEventListener('mouseenter', () => this.mgr.hoverCard.schedule(this));
    el.addEventListener('mouseleave', () => this.mgr.hoverCard.hide());
    return el;
  }

  createWebview(url) {
    const wv = document.createElement('webview');
    wv.setAttribute('partition', partitionFor(this.space));
    wv.setAttribute('allowpopups', '');
    wv.setAttribute('plugins', '');
    const token = this.restoreToken;
    this.restoreToken = null;
    if (token) {
      // A tab moved from another window: start empty, then let the main process restore its
      // back/forward history (that loads the current entry). Plain load if that fails.
      wv.addEventListener('did-attach', async () => {
        const ok = await ctx.api.invoke('tab:restoreHistory', wv.getWebContentsId(), token).catch(() => false);
        if (!ok && this.webview === wv) wv.loadURL(url || NEWTAB).catch(() => {});
      }, { once: true });
      wv.setAttribute('src', 'about:blank#shark-restore'); // see guests.js: nothing is loaded
    } else {
      wv.setAttribute('src', url || NEWTAB);
    }
    this.webview = wv;
    this.ready = false;
    this.bind(wv);
    this.mgr.paintPane(this);
    ctx.webviewsEl.appendChild(wv);
  }

  bind(wv) {
    const on = (event, fn) => wv.addEventListener(event, fn);
    on('dom-ready', () => {
      if (!this.ready) {
        this.ready = true;
        this.wcId = wv.getWebContentsId();
        this.mgr.byWc.set(this.wcId, this);
        if (this.muted) wv.setAudioMuted(true);
        if (this.mgr.active === this) this.mgr.notifyActivated(this);
        if (Math.abs(this.zoom - 1) > 0.001) safe(() => wv.setZoomFactor(this.zoom));
        // A woken (or reloaded-after-crash) tab gets a new webContents: hand it the boost again.
        if (this.volume !== 1) ctx.api.invoke('tab:volume', this.wcId, this.volume).catch(() => {});
      }
      this.updateNav();
    });
    on('did-start-loading', () => {
      this.loading = true;
      this.error = null;
      this.crashed = false;
      this.render();
      this.mgr.emit(this, 'loading');
    });
    on('did-stop-loading', () => {
      this.loading = false;
      this.render();
      this.updateNav();
      this.mgr.emit(this, 'loading');
    });
    on('did-navigate', (e) => {
      this.reader = false;
      this.readable = false;
      this.setUrl(e.url);
      const zoom = safe(() => wv.getZoomFactor(), 1);
      if (Math.abs(zoom - this.zoom) > 0.001) {
        this.zoom = zoom;
        this.mgr.emit(this, 'zoom', { quiet: true });
      }
    });
    on('did-navigate-in-page', (e) => {
      if (e.isMainFrame) this.setUrl(e.url);
    });
    on('page-title-updated', (e) => {
      this.title = e.title;
      this.render();
      this.mgr.emit(this, 'title');
    });
    on('page-favicon-updated', (e) => {
      this.favicon = e.favicons?.find((f) => /^(https?|data):/i.test(f)) || null;
      this.render();
      this.mgr.emit(this, 'favicon');
    });
    on('did-fail-load', (e) => {
      if (!e.isMainFrame || e.errorCode === -3) return;
      this.error = { code: e.errorCode, desc: e.errorDescription, url: e.validatedURL };
      this.mgr.emit(this, 'error');
    });
    on('render-process-gone', () => {
      this.crashed = true;
      this.loading = false;
      this.setFullscreen(false);
      this.render();
      this.mgr.emit(this, 'error');
    });
    on('update-target-url', (e) => this.mgr.emit(this, 'hover', e.url));
    on('found-in-page', (e) => this.mgr.emit(this, 'found', e.result));
    on('media-started-playing', () => {
      this.audible = true;
      this.render();
    });
    on('media-paused', () => {
      setTimeout(() => {
        this.audible = safe(() => wv.isCurrentlyAudible(), false);
        this.render();
      }, 400);
    });
    on('enter-html-full-screen', () => this.setFullscreen(true));
    on('leave-html-full-screen', () => this.setFullscreen(false));
    on('focus', () => {
      ctx.ui?.closePopups();
      if (this.mgr.active !== this && this.mgr.isShown(this)) this.mgr.activate(this, { focus: false }); // the other half of a split view
    });
  }

  /** The page (a video, a game) fills the screen, see UI.setHtmlFullscreen. */
  setFullscreen(on) {
    if (this.htmlFullscreen === on) return;
    this.htmlFullscreen = on;
    this.mgr.emit(this, 'fullscreen', on);
  }

  leaveFullscreen() {
    if (this.htmlFullscreen) this.webview.executeJavaScript('document.fullscreenElement && document.exitFullscreen()').catch(() => {});
  }

  setUrl(url) {
    const originChanged = originOf(url) !== originOf(this.url);
    this.url = url;
    if (originChanged) {
      this.favicon = null;
      this.blocked = 0;
    }
    this.typed = null;
    this.render();
    this.updateNav();
    this.mgr.emit(this, 'url');
    this.mgr.persist();
  }

  updateNav() {
    if (!this.ready) return;
    this.canGoBack = safe(() => this.webview.canGoBack(), false);
    this.canGoForward = safe(() => this.webview.canGoForward(), false);
    this.mgr.emit(this, 'nav');
  }

  displayTitle() {
    if (this.title && !/^shark:\/\//.test(this.title)) return this.title;
    if (isNewTab(this.url)) return t('tab.newTab');
    try {
      const u = new URL(this.url);
      return u.hostname || this.url;
    } catch {
      return this.url;
    }
  }

  render() {
    const el = this.el;
    el.classList.toggle('loading', this.loading && !this.sleeping);
    el.classList.toggle('pinned', this.pinned);
    el.classList.toggle('audible', this.audible && !this.muted);
    el.classList.toggle('muted', this.muted);
    el.classList.toggle('sleeping', this.sleeping);
    el.classList.toggle('paired', Boolean(this.pair));
    const title = this.displayTitle();
    const titleEl = el.querySelector('.tab-title');
    if (titleEl.textContent !== title) titleEl.textContent = title;
    el.setAttribute('aria-label', title);
    el.title = ctx.settings?.appearance?.tabHoverCards ? '' : title;
    const iconBox = el.querySelector('.tab-icon');
    const key = this.favicon || (isNewTab(this.url) ? 'newtab' : this.url.startsWith('shark://') ? 'shark' : this.crashed ? 'crash' : 'globe');
    if (iconBox.dataset.key !== key) {
      iconBox.dataset.key = key;
      iconBox.querySelector('img, svg:not(.spinner)')?.remove();
      if (this.favicon) {
        const img = document.createElement('img');
        img.src = this.favicon;
        img.alt = '';
        img.onerror = () => {
          this.favicon = null;
          this.render();
        };
        iconBox.appendChild(img);
      } else if (key === 'newtab' || key === 'shark') {
        const img = document.createElement('img');
        img.src = '/assets/logo.svg';
        img.alt = '';
        iconBox.appendChild(img);
      } else {
        iconBox.insertAdjacentHTML('beforeend', icon(key === 'crash' ? 'frown' : 'globe'));
      }
    }
    const audioOn = this.audible || this.muted;
    if (audioOn) {
      clearTimeout(this.audioOutTimer);
      el.classList.remove('audio-out');
    } else if (this.audioShown) {
      // The icon plays its entrance backwards (.tab.audio-out), then hides. It keeps its glyph meanwhile.
      el.classList.add('audio-out');
      clearTimeout(this.audioOutTimer);
      this.audioOutTimer = setTimeout(() => el.classList.remove('audio-out'), 240);
    }
    this.audioShown = audioOn;
    const audioIcon = this.muted ? 'volumeOff' : 'volume';
    const audio = el.querySelector('.tab-audio');
    if (audioOn && audio.dataset.icon !== audioIcon) {
      audio.dataset.icon = audioIcon;
      audio.innerHTML = icon(audioIcon);
    }
    if (this.mgr.hoverCard.tab === this) this.mgr.hoverCard.fill(this);
  }

  /* ---- actions ---- */
  call(method, ...args) {
    if (!this.webview || !this.ready) return undefined;
    return safe(() => this.webview[method](...args), undefined);
  }

  navigate(url) {
    this.typed = null;
    this.error = null;
    if (this.sleeping) {
      this.url = url;
      this.wake();
      return;
    }
    if (this.ready) this.webview.loadURL(url).catch(() => {});
    else this.webview.setAttribute('src', url);
    this.url = url;
    this.render();
    this.mgr.emit(this, 'url');
  }

  reload(hard = false) {
    if (this.crashed || !this.ready) {
      this.navigate(this.url);
      return;
    }
    this.error = null;
    if (hard) this.call('reloadIgnoringCache');
    else this.call('reload');
  }

  setMuted(muted) {
    this.muted = muted;
    this.call('setAudioMuted', muted);
    this.render();
  }

  setZoom(factor) {
    this.zoom = Math.round(factor * 100) / 100;
    this.call('setZoomFactor', this.zoom);
    this.mgr.emit(this, 'zoom');
  }

  sleep() {
    if (this.sleeping || !this.webview) return;
    this.sleeping = true;
    this.mgr.byWc.delete(this.wcId);
    this.webview.remove();
    this.webview = null;
    this.ready = false;
    this.wcId = null;
    this.loading = false;
    this.audible = false;
    this.render();
  }

  wake() {
    if (!this.sleeping) return;
    this.sleeping = false;
    this.createWebview(this.url);
    this.render();
  }

  destroy() {
    if (this.webview) this.webview.remove();
    this.webview = null;
    this.mgr.byWc.delete(this.wcId);
  }
}

/* ------------------------------------------------------------------ */
/* Hover cards                                                        */
/* ------------------------------------------------------------------ */

class HoverCard {
  constructor(mgr) {
    this.mgr = mgr;
    this.tab = null;
    this.timer = null;
    this.hideTimer = null;
    this.warmUntil = 0;
    this.memory = new Map(); // tab id -> { bytes, sharing, at }
    this.el = document.createElement('div');
    this.el.id = 'tab-hovercard';
    this.el.hidden = true;
    document.getElementById('popup-layer').appendChild(this.el);
  }

  schedule(tab) {
    if (!ctx.settings?.appearance?.tabHoverCards || this.mgr.drag?.started) return;
    clearTimeout(this.timer);
    clearTimeout(this.hideTimer);
    const delay = Date.now() < this.warmUntil || !this.el.hidden ? 0 : 520;
    this.timer = setTimeout(() => this.show(tab), delay);
  }

  show(tab) {
    if (!tab.el.isConnected || this.mgr.drag?.started || ctx.ui?.popup) return;
    this.tab = tab;
    this.fill(tab);
    this.loadMemory(tab);
    const rect = tab.el.getBoundingClientRect();
    const wasHidden = this.el.hidden;
    this.el.hidden = false;
    const w = this.el.offsetWidth;
    const left = this.mgr.vertical ? rect.right + 10 : Math.max(8, Math.min(window.innerWidth - w - 8, rect.left));
    const top = this.mgr.vertical ? Math.max(8, Math.min(window.innerHeight - this.el.offsetHeight - 8, rect.top)) : rect.bottom + 6;
    this.el.style.transform = `translate(${left}px, ${top}px)`;
    if (wasHidden) {
      this.el.classList.remove('in');
      void this.el.offsetWidth;
      this.el.classList.add('in');
    }
  }

  fill(tab) {
    let host = '';
    if (isNewTab(tab.url)) host = 'Shark';
    else if (tab.url.startsWith('shark://')) host = tab.url.replace(/\/$/, '');
    else host = hostOf(tab.url) || tab.url;
    const notes = [];
    if (tab.sleeping) notes.push(`<span class="hc-note">${icon('moon', 'icon icon-s')}${esc(t('tab.sleeping'))}</span>`);
    if (tab.audible && !tab.muted) notes.push(`<span class="hc-note">${icon('volume', 'icon icon-s')}${esc(t('tab.playing'))}</span>`);
    if (tab.muted) notes.push(`<span class="hc-note">${icon('volumeOff', 'icon icon-s')}${esc(t('tab.muted'))}</span>`);
    const group = tab.group ? this.mgr.groups.get(tab.group) : null;
    this.el.innerHTML = `<div class="hc-title">${esc(tab.displayTitle())}</div>
      <div class="hc-host">${group ? `<i class="hc-dot" data-color="${esc(group.color)}"></i>` : ''}${esc(host)}</div>${notes.join('')}${this.memoryHtml(tab)}`;
  }

  /* Memory line at the bottom: the tab's renderer process, from app.getAppMetrics() in the main process. */
  memoryHtml(tab) {
    if (!ctx.settings?.appearance?.tabMemory) return '';
    if (tab.sleeping || !tab.wcId) {
      return `<div class="hc-mem freed">${icon('memory', 'icon icon-s')}<span class="hc-mem-text">${esc(t('tab.memoryFreed'))}</span></div>`;
    }
    const m = this.memory.get(tab.id);
    if (!m) return `<div class="hc-mem loading">${icon('memory', 'icon icon-s')}<span class="hc-mem-text">…</span><i class="hc-mem-bar"><b></b></i></div>`;
    // The bar fills up to 1 GB; past 300 MB it turns amber, past 700 MB red.
    const mb = m.bytes / 1048576;
    const level = mb > 700 ? 'high' : mb > 300 ? 'mid' : 'low';
    const text = t(m.sharing > 1 ? 'tab.memoryShared' : 'tab.memory', { size: formatBytes(m.bytes) });
    return `<div class="hc-mem ${level}" title="${esc(text)}">${icon('memory', 'icon icon-s')}<span class="hc-mem-text">${esc(text)}</span><i class="hc-mem-bar"><b style="--p:${Math.min(1, mb / 1024).toFixed(3)}"></b></i></div>`;
  }

  async loadMemory(tab) {
    if (!ctx.settings?.appearance?.tabMemory || tab.sleeping || !tab.wcId) return;
    const cached = this.memory.get(tab.id);
    if (cached && Date.now() - cached.at < 3000) return;
    const result = await ctx.api.invoke('tab:memory', tab.wcId).catch(() => null);
    if (!result) return;
    if (this.memory.size > 200) this.memory.clear();
    this.memory.set(tab.id, { ...result, at: Date.now() });
    if (this.tab !== tab || this.el.hidden) return;
    const old = this.el.querySelector('.hc-mem');
    if (!old) return;
    old.outerHTML = this.memoryHtml(tab);
    this.el.querySelector('.hc-mem')?.classList.add('arrive');
  }

  hide(immediate = false) {
    clearTimeout(this.timer);
    if (this.el.hidden) return;
    clearTimeout(this.hideTimer);
    const done = () => {
      this.el.hidden = true;
      this.tab = null;
    };
    this.warmUntil = Date.now() + 350;
    if (immediate) done();
    else this.hideTimer = setTimeout(done, 60);
  }
}

/* ------------------------------------------------------------------ */
/* Tab manager                                                        */
/* ------------------------------------------------------------------ */

export class TabManager {
  constructor() {
    this.tabs = [];
    this.groups = new Map(); // id -> { id, title, color, collapsed, chip }
    this.active = null;
    this.space = 'default';
    this.stash = new Map(); // space id -> { tabs, groups, active } of the spaces not shown
    this.vertical = false; // set by UI.applyLayout
    this.byWc = new Map();
    this.closed = [];
    this.mru = [];
    this.listeners = new Set();
    this.strip = document.getElementById('tabstrip');
    this.persistTimer = null;
    this.drag = null;
    this.hoverCard = new HoverCard(this);
    this.setupDrag();
    this.setupDropTarget();
    this.setupWidthFreeze();
    new ResizeObserver(() => this.layout()).observe(document.getElementById('titlebar'));
    setInterval(() => this.memorySaver(), 60e3);
  }

  on(fn) {
    this.listeners.add(fn);
  }

  off(fn) {
    this.listeners.delete(fn);
  }

  emit(tab, what, data) {
    for (const fn of this.listeners) fn(tab, what, data);
  }

  byWebContents(id) {
    return this.byWc.get(Number(id)) || null;
  }

  get axis() {
    return this.vertical ? VERTICAL : HORIZONTAL;
  }

  /** The tabs of every space, the shown one first. */
  allTabs() {
    return [...this.tabs, ...[...this.stash.values()].flatMap((s) => s.tabs)];
  }

  /* ---------------- Spaces ---------------- */

  tabsIn(space) {
    return space === this.space ? this.tabs : this.stash.get(space)?.tabs || [];
  }

  stashOf(space) {
    if (!this.stash.has(space)) this.stash.set(space, { tabs: [], groups: new Map(), active: null });
    return this.stash.get(space);
  }

  /** Shows another space. fill: open a new tab page in it when it has no tabs. */
  switchSpace(id, { fill = true } = {}) {
    if (id === this.space || !ctx.spaces.some((s) => s.id === id)) return false;
    if (this.drag) this.dragEnd({ pointerId: this.drag.pointerId }, true);
    this.hoverCard.hide(true);
    this.dropPreviewEnd(true);
    const order = ctx.spaces.map((s) => s.id);
    const forward = order.indexOf(id) > order.indexOf(this.space);
    if (this.tabs.length) this.stash.set(this.space, { tabs: this.tabs, groups: this.groups, active: this.active });
    const next = this.stash.get(id) || { tabs: [], groups: new Map(), active: null };
    this.stash.delete(id);
    this.previousSpace = this.space;
    this.space = id;
    this.tabs = next.tabs;
    this.groups = next.groups;
    this.active = null;
    this.strip.replaceChildren();
    this.renderStrip();
    this.layoutPanes();
    ctx.ui?.onSpaceChanged(forward);
    if (fill) {
      if (this.tabs.length) this.activate(this.tabs.includes(next.active) ? next.active : this.tabs[0]);
      else this.create({ url: NEWTAB });
    }
    this.layout();
    this.persist();
    return true;
  }

  /** A tab in a space that is not shown. It loads there, out of sight. */
  createInSpace(space, opts) {
    const st = this.stashOf(space);
    const opener = opts.openerId != null ? this.byWebContents(opts.openerId) : null;
    const at = opener ? st.tabs.indexOf(opener) : -1;
    const tab = new Tab(this, { ...opts, space, pinned: false, group: at >= 0 ? opener.group : null });
    st.tabs.splice(at >= 0 ? at + 1 : st.tabs.length, 0, tab);
    st.active ||= tab;
    this.persist();
    ctx.ui?.renderSpaces();
    return tab;
  }

  closeInSpace(tab) {
    const st = this.stash.get(tab.space);
    const idx = st ? st.tabs.indexOf(tab) : -1;
    if (idx < 0) return;
    tab.closing = true;
    this.unpair(tab);
    st.tabs.splice(idx, 1);
    if (st.active === tab) st.active = st.tabs[idx] || st.tabs[idx - 1] || null;
    if (tab.group && !st.tabs.some((x) => x.group === tab.group)) st.groups.delete(tab.group);
    if (!st.tabs.length) this.stash.delete(tab.space);
    this.mru = this.mru.filter((x) => x !== tab);
    tab.destroy();
    this.emit(tab, 'closed');
    this.persist();
    ctx.ui?.renderSpaces();
  }

  /** Moves a tab to another space. It loads again there, with that space's sign-ins. */
  moveToSpace(tab, space) {
    if (tab.space === space || tab.space !== this.space) return;
    const st = this.stashOf(space);
    const moved = this.createInSpace(space, { url: tab.url, title: tab.title, sleeping: true });
    moved.favicon = tab.favicon;
    moved.muted = tab.muted;
    moved.render();
    st.active = moved;
    this.close(tab, { moved: true });
  }

  /** The list of spaces changed. Tabs of a removed space are closed. */
  onSpaces(list) {
    ctx.spaces = list;
    const known = (id) => list.some((s) => s.id === id);
    let gone = [];
    if (!known(this.space)) {
      gone = this.tabs;
      this.tabs = [];
      this.groups = new Map();
      this.switchSpace('default');
    }
    for (const [id, st] of [...this.stash]) {
      if (known(id)) continue;
      gone = gone.concat(st.tabs);
      this.stash.delete(id);
    }
    for (const tab of gone) {
      tab.closing = true;
      tab.destroy();
      this.emit(tab, 'closed');
    }
    this.mru = this.mru.filter((tb) => !gone.includes(tb));
    this.closed = this.closed.filter((c) => known(c.space));
    if (gone.length) this.persist();
  }

  /* ---------------- Split view ---------------- */

  partner(tab) {
    if (!tab?.pair) return null;
    return tab.pair.l === tab ? tab.pair.r : tab.pair.l;
  }

  /** Is the tab's page on screen: the active tab, or the other half of its split view? */
  isShown(tab) {
    return Boolean(this.active) && (tab === this.active || (Boolean(tab.pair) && tab.pair === this.active.pair));
  }

  paintPane(tab) {
    const cls = tab.webview?.classList;
    if (!cls) return;
    const shown = this.isShown(tab);
    cls.toggle('active', shown);
    cls.toggle('current', tab === this.active);
    cls.toggle('side-l', shown && tab.pair?.l === tab);
    cls.toggle('side-r', shown && tab.pair?.r === tab);
  }

  /** Puts the visible pages where they belong and hides the others. */
  layoutPanes() {
    for (const tab of this.allTabs()) this.paintPane(tab);
    const pair = this.active?.pair || null;
    const content = document.getElementById('content');
    content.classList.toggle('split', Boolean(pair));
    content.classList.toggle('focus-l', pair?.l === this.active && Boolean(pair));
    content.classList.toggle('focus-r', pair?.r === this.active && Boolean(pair));
    if (pair) content.style.setProperty('--split', String(pair.ratio));
    for (const tab of this.tabs) tab.el.classList.toggle('beside', Boolean(pair) && tab !== this.active && tab.pair === pair);
  }

  pairUp(l, r, ratio = 0.5) {
    if (!l || !r || l === r || l.space !== r.space) return;
    this.unpair(l);
    this.unpair(r);
    const pair = { l, r, ratio };
    l.pair = pair;
    r.pair = pair;
    const list = this.tabsIn(l.space);
    if (l.pinned === r.pinned && l.space === this.space && Math.abs(list.indexOf(l) - list.indexOf(r)) !== 1) {
      this.flip(() => {
        this.tabs.splice(this.tabs.indexOf(r), 1);
        r.group = l.group;
        this.tabs.splice(this.tabs.indexOf(l) + 1, 0, r);
        for (const id of [...this.groups.keys()]) if (!this.tabs.some((tb) => tb.group === id)) this.groups.delete(id);
        this.renderStrip();
      });
    }
    l.render();
    r.render();
  }

  unpair(tab) {
    const pair = tab?.pair;
    if (!pair) return;
    for (const tb of [pair.l, pair.r]) {
      tb.pair = null;
      tb.render();
    }
    this.layoutPanes();
    this.persist();
  }

  swapPanes() {
    const pair = this.active?.pair;
    if (!pair) return;
    [pair.l, pair.r] = [pair.r, pair.l];
    pair.ratio = 1 - pair.ratio;
    this.layoutPanes();
    this.persist();
  }

  /** Shows a tab, an address or a new tab page next to the current page. */
  openSplit({ tab = null, url = null } = {}) {
    const base = this.active;
    if (!base || tab === base) return;
    const other = this.partner(base);
    if (other && url) { // a link from one half opens in the other
      other.navigate(url);
      this.activate(other);
      return;
    }
    const beside = tab || this.create({ url: url || NEWTAB, group: base.group }, { index: this.tabs.indexOf(base) + 1, activate: false });
    this.pairUp(base, beside);
    this.activate(beside);
    this.persist();
  }

  toggleSplit() {
    if (this.active?.pair) this.unpair(this.active);
    else this.openSplit();
  }

  /* ---------------- Creating, activating, closing ---------------- */

  insertIndex(openerId, pinned) {
    const pinnedCount = this.tabs.filter((t) => t.pinned).length;
    if (pinned) return pinnedCount;
    if (openerId != null) {
      const opener = this.byWebContents(openerId);
      const idx = opener ? this.tabs.indexOf(opener) : -1;
      if (idx >= 0) {
        let i = idx + 1;
        while (i < this.tabs.length && this.tabs[i].openerId === openerId) i++;
        return Math.max(i, pinnedCount);
      }
    }
    return this.tabs.length;
  }

  create(opts = {}, { activate = true, index } = {}) {
    const wanted = opts.space || (opts.openerId != null ? this.byWebContents(opts.openerId)?.space : null);
    if (wanted && wanted !== this.space && ctx.spaces.some((s) => s.id === wanted)) {
      if (!activate) return this.createInSpace(wanted, opts);
      this.switchSpace(wanted, { fill: false });
    }
    let group = opts.group ?? null;
    if (group == null && opts.openerId != null && !opts.pinned) {
      // Links opened from a grouped tab join its group, like Chrome.
      const opener = this.byWebContents(opts.openerId);
      if (opener?.group && index === undefined) group = opener.group;
    }
    if (group && !this.groups.has(group)) group = null;
    const tab = new Tab(this, { ...opts, group, space: this.space });
    let idx = Math.max(0, Math.min(this.tabs.length, index ?? this.insertIndex(opts.openerId, tab.pinned)));
    if (tab.group) idx = this.clampIntoGroup(tab.group, idx);
    else idx = this.clampOutOfGroups(idx, tab.pinned);
    this.tabs.splice(idx, 0, tab);
    if (tab.group && !this.restoring) this.setCollapsed(this.groups.get(tab.group), false, { silent: true });
    this.renderStrip();
    if (activate || !this.active) this.activate(tab);
    else tab.el.classList.remove('active');
    this.layout();
    this.persist();
    this.emit(tab, 'created');
    return tab;
  }

  /** Keeps a grouped tab's index inside (or at the end of) its group. */
  clampIntoGroup(groupId, idx) {
    const members = this.tabs.map((t, i) => (t.group === groupId ? i : -1)).filter((i) => i >= 0);
    if (!members.length) return idx;
    return Math.min(Math.max(idx, members[0]), members[members.length - 1] + 1);
  }

  /** Moves an index that would split a group to the group's end. */
  clampOutOfGroups(idx, pinned) {
    const pinnedCount = this.tabs.filter((t) => t.pinned).length;
    if (pinned) return Math.min(idx, pinnedCount);
    idx = Math.max(idx, pinnedCount);
    const before = this.tabs[idx - 1];
    const after = this.tabs[idx];
    if (before?.group && after?.group === before.group) {
      while (this.tabs[idx]?.group === before.group) idx++;
    }
    return idx;
  }

  /** focus: false when the click that chose the tab already put the focus in its page (split view). */
  activate(tab, { focus = true } = {}) {
    if (!tab || tab.closing) return;
    if (tab.space !== this.space) this.switchSpace(tab.space, { fill: false });
    const prev = this.active;
    if (prev === tab) return;
    this.active = tab;
    tab.lastActive = Date.now();
    this.mru = this.mru.filter((t) => t !== tab);
    this.mru.push(tab);
    if (tab.sleeping) tab.wake();
    const beside = this.partner(tab);
    if (beside) {
      beside.lastActive = tab.lastActive;
      if (beside.sleeping) beside.wake();
    }
    if (tab.group) {
      const g = this.groups.get(tab.group);
      if (g?.collapsed) this.setCollapsed(g, false);
    }
    for (const t of this.tabs) {
      t.el.classList.toggle('active', t === tab);
      t.el.setAttribute('aria-selected', String(t === tab));
    }
    this.layoutPanes();
    tab.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    this.notifyActivated(tab);
    this.keepFocus = !focus;
    this.emit(tab, 'activated', prev);
    this.keepFocus = false;
    this.persist();
  }

  notifyActivated(tab) {
    if (ctx.kind === 'normal' && tab.wcId) ctx.api.invoke('tab:activated', tab.wcId).catch(() => {});
  }

  close(tab, { fromMouse = false, moved = false } = {}) {
    if (!tab || tab.closing) return;
    if (tab.space !== this.space) {
      this.closeInSpace(tab);
      return;
    }
    const idx = this.tabs.indexOf(tab);
    if (idx < 0) return;
    if (fromMouse) this.freezeWidths();
    this.hoverCard.hide(true);
    tab.closing = true;
    if (!isNewTab(tab.url) && !moved) {
      this.closed.push({ url: tab.url, title: tab.title, pinned: tab.pinned, index: idx, group: tab.group, space: tab.space });
      if (this.closed.length > MAX_CLOSED) this.closed.shift();
    }
    const beside = this.partner(tab);
    this.unpair(tab);
    this.tabs.splice(idx, 1);
    this.mru = this.mru.filter((t) => t !== tab);
    tab.destroy();
    if (!this.tabs.length) {
      const others = [...this.stash].filter(([, st]) => st.tabs.length).map(([id]) => id);
      if (!others.length) {
        ctx.api.invoke('win:close');
        return;
      }
      // The other spaces still have tabs, so the window stays. Closing the new tab page as well leaves the space.
      this.active = null;
      tab.el.remove();
      this.groups.clear();
      this.renderStrip();
      this.emit(tab, 'closed');
      if (isNewTab(tab.url) && !moved) this.switchSpace(others.includes(this.previousSpace) ? this.previousSpace : others[0]);
      else this.create({ url: NEWTAB });
      return;
    }
    if (this.active === tab && beside) {
      this.active = null;
      this.activate(beside);
    }
    if (this.active === tab) {
      const opener = tab.openerId != null ? this.byWebContents(tab.openerId) : null;
      const recent = this.mru[this.mru.length - 1];
      const visible = (t) => t && !(t.group && this.groups.get(t.group)?.collapsed);
      let next = opener && opener === recent ? opener : this.tabs[idx] || this.tabs[idx - 1];
      if (!visible(next)) next = this.tabs.slice(idx).find(visible) || this.tabs.slice(0, idx).reverse().find(visible) || next;
      this.active = null;
      this.activate(next);
    }
    const groupId = tab.group;
    tab.el.classList.add('closing');
    setTimeout(() => {
      tab.el.remove();
      this.layout();
    }, 180);
    if (groupId && !this.tabs.some((t) => t.group === groupId)) this.deleteGroup(groupId);
    else this.renderGroupChips();
    this.emit(tab, 'closed');
    this.persist();
  }

  /** A tab opened for a link that turned out to be a download: close it, or show the new tab page if it is the only one. */
  releaseDownloadTab(wcId) {
    const tab = this.allTabs().find((t) => t.webview && safe(() => t.webview.getWebContentsId(), null) === wcId);
    if (!tab) return;
    if (this.tabs.length > 1 || tab.space !== this.space) this.close(tab, { moved: true }); // nothing to reopen
    else tab.navigate(NEWTAB);
  }

  closeOthers(keep) {
    for (const t of [...this.tabs]) if (t !== keep && !t.pinned) this.close(t);
  }

  closeRight(of) {
    const idx = this.tabs.indexOf(of);
    for (const t of this.tabs.slice(idx + 1)) this.close(t);
  }

  reopen() {
    const last = this.closed.pop();
    if (!last) return null;
    if (last.space && last.space !== this.space) this.switchSpace(last.space, { fill: false });
    const group = last.group && this.groups.has(last.group) ? last.group : null;
    return this.create({ url: last.url, title: last.title, pinned: last.pinned, group }, { index: Math.min(last.index, this.tabs.length) });
  }

  duplicate(tab) {
    return this.create({ url: tab.url, title: tab.title, group: tab.group }, { index: this.tabs.indexOf(tab) + 1 });
  }

  togglePin(tab) {
    this.flip(() => {
      tab.pinned = !tab.pinned;
      const oldGroup = tab.group;
      tab.group = null;
      const from = this.tabs.indexOf(tab);
      this.tabs.splice(from, 1);
      const pinnedCount = this.tabs.filter((t) => t.pinned).length;
      this.tabs.splice(pinnedCount, 0, tab);
      if (oldGroup && !this.tabs.some((t) => t.group === oldGroup)) this.groups.delete(oldGroup);
      tab.render();
      this.renderStrip();
    });
    this.layout();
    this.persist();
  }

  move(tab, toIndex) {
    const from = this.tabs.indexOf(tab);
    if (from < 0) return;
    this.flip(() => {
      this.tabs.splice(from, 1);
      this.tabs.splice(toIndex, 0, tab);
      this.renderStrip();
    });
    this.persist();
  }

  select(n) {
    const visible = this.tabs.filter((t) => !(t.group && this.groups.get(t.group)?.collapsed));
    const tab = n === 9 ? visible[visible.length - 1] : visible[n - 1];
    if (tab) this.activate(tab);
  }

  cycle(dir) {
    const visible = this.tabs.filter((t) => t === this.active || !(t.group && this.groups.get(t.group)?.collapsed));
    const idx = visible.indexOf(this.active);
    const next = visible[(idx + dir + visible.length) % visible.length];
    this.activate(next);
  }

  /** Moves a tab to a new window. */
  async moveToNewWindow(tab) {
    if (this.tabs.length < 2) return;
    const ok = await ctx.api.invoke('tab:moveToWindow', [{ url: tab.url, title: tab.title, wcId: tab.wcId, space: tab.space }]).catch(() => false);
    if (ok) this.close(tab, { moved: true });
  }

  /* ---------------- Tabs dropped in from other windows ---------------- */

  setupDropTarget() {
    ctx.api.on('drag:over', ({ x, y, title, favicon }) => this.dropPreview({ x, y }, title, favicon));
    ctx.api.on('drag:leave', () => this.dropPreviewEnd());
    ctx.api.on('drag:accept', (tab) => this.acceptDrop(tab));
  }

  /** Where a tab dropped at a client position would go: before the first unpinned tab whose middle is past it. */
  dropIndexAt(at) {
    const { start, size, offset } = this.axis;
    const x = this.vertical ? at.y : at.x;
    const pinned = this.tabs.filter((tb) => tb.pinned).length;
    for (let i = pinned; i < this.tabs.length; i++) {
      const tb = this.tabs[i];
      if (tb.closing || !tb.el[offset]) continue;
      const r = tb.el.getBoundingClientRect();
      if (x < r[start] + r[size] / 2) return i;
    }
    return this.tabs.length;
  }

  /** A placeholder tab that opens up where the dragged tab would land. */
  dropPreview(at, title, favicon) {
    if (ctx.kind !== 'normal') return;
    this.hoverCard.hide(true);
    if (!this.dropSlot) {
      const el = document.createElement('div');
      el.className = 'tab drop-slot entering';
      el.innerHTML = '<div class="tab-icon"></div><div class="tab-title"></div>';
      el.addEventListener('animationend', (e) => {
        if (e.target === el && e.animationName.startsWith('tab-in')) el.classList.remove('entering');
      });
      this.dropSlot = el;
    }
    const el = this.dropSlot;
    clearTimeout(this.dropSlotTimer);
    el.classList.remove('closing');
    if (el.dataset.title !== title) {
      el.dataset.title = title;
      el.querySelector('.tab-title').textContent = title;
      el.querySelector('.tab-icon').innerHTML = /^(https?|data):/i.test(favicon || '') ? `<img src="${esc(favicon)}" alt="">` : icon('globe');
    }
    const idx = this.dropIndexAt(at);
    if (el.isConnected && idx === this.dropSlotIndex) return;
    this.dropSlotIndex = idx;
    const before = this.tabs[idx]?.el;
    this.flip(() => this.strip.insertBefore(el, before && before.parentElement === this.strip ? before : null));
  }

  dropPreviewEnd(immediate = false) {
    const el = this.dropSlot;
    if (!el?.isConnected) return;
    this.dropSlotIndex = -1;
    if (immediate) {
      el.remove();
      return;
    }
    el.classList.add('closing');
    this.dropSlotTimer = setTimeout(() => el.remove(), 200);
  }

  acceptDrop({ url, title, restore, x, y }) {
    if (ctx.kind !== 'normal' || typeof url !== 'string') return;
    const index = this.dropSlot?.isConnected && this.dropSlotIndex >= 0 ? this.dropSlotIndex : this.dropIndexAt({ x, y });
    this.dropPreviewEnd(true);
    const tab = this.create({ url, title, restore }, { index, activate: true });
    tab.el.classList.add('arrived');
    setTimeout(() => tab.el.classList.remove('arrived'), 700);
  }

  async showContextMenu(tab) {
    const idx = this.tabs.indexOf(tab);
    const action = await ctx.api.invoke('tab:contextMenu', {
      pinned: tab.pinned,
      muted: tab.muted,
      count: this.tabs.length,
      hasRight: idx < this.tabs.length - 1,
      canReopen: this.closed.length > 0,
      kind: ctx.kind,
      group: tab.group,
      space: tab.space,
      paired: Boolean(tab.pair),
      active: tab === this.active,
      groups: tab.pinned ? [] : [...this.groups.values()].map((g) => ({ id: g.id, title: g.title || this.groupLabel(g) })),
    });
    if (!action) return;
    if (action.startsWith('addToGroup:')) {
      this.addToGroup(tab, action.slice('addToGroup:'.length));
      return;
    }
    if (action.startsWith('toSpace:')) {
      ctx.ui.moveTabToSpace(tab, action.slice('toSpace:'.length));
      return;
    }
    switch (action) {
      case 'split': this.openSplit(tab === this.active ? {} : { tab }); break;
      case 'unsplit': this.unpair(tab); break;
      case 'toNewSpace': ctx.ui.editSpace(null, { moveTab: tab }); break;
      case 'newTabRight': this.create({ url: NEWTAB, group: tab.group }, { index: idx + 1 }); break;
      case 'addToNewGroup': this.createGroup([tab]); break;
      case 'removeFromGroup': this.removeFromGroup(tab); break;
      case 'reload': tab.reload(); break;
      case 'duplicate': this.duplicate(tab); break;
      case 'togglePin': this.togglePin(tab); break;
      case 'toggleMute': tab.setMuted(!tab.muted); break;
      case 'moveToWindow': this.moveToNewWindow(tab); break;
      case 'bookmarkAll': ctx.ui.bookmarkAllTabs(); break;
      case 'close': this.close(tab); break;
      case 'closeOthers': this.closeOthers(tab); break;
      case 'closeRight': this.closeRight(tab); break;
      case 'reopen': this.reopen(); break;
      default: break;
    }
  }

  /* ---------------- Tab groups ---------------- */

  groupLabel(g) {
    const count = this.tabs.filter((t) => t.group === g.id).length;
    return g.title || tn('groups.tabs', count);
  }

  /** Brings back a saved window: its spaces, tab groups, split views and tabs. Only the shown tab loads. */
  restoreSession({ tabs = [], groups = [], active = 0, actives = null, space = null } = {}) {
    const known = (id) => (ctx.spaces.some((s) => s.id === id) ? id : 'default');
    for (const g of groups || []) {
      if (!g?.id) continue;
      const id = String(g.id);
      this.stashOf(known(g.space)).groups.set(id, { id, title: g.title || '', color: GROUP_COLORS.includes(g.color) ? g.color : 'grey', collapsed: Boolean(g.collapsed), chip: null });
      const n = Number(/^g(\d+)$/.exec(id)?.[1]);
      if (n >= nextGroup) nextGroup = n + 1;
    }
    const halves = new Map();
    const all = (tabs || []).map((tb) => {
      const st = this.stashOf(known(tb.space));
      const group = tb.group && st.groups.has(tb.group) ? tb.group : null;
      const tab = new Tab(this, { url: tb.url, title: tb.title, pinned: tb.pinned, group, space: known(tb.space), sleeping: true, restore: tb.restore || null });
      st.tabs.push(tab);
      if (tb.split) {
        const half = halves.get(tb.split.id) || {};
        half[tb.split.side] = tab;
        half.ratio = tb.split.ratio;
        halves.set(tb.split.id, half);
      }
      return tab;
    });
    for (const [id, st] of [...this.stash]) {
      if (!st.tabs.length) {
        this.stash.delete(id);
        continue;
      }
      for (const g of [...st.groups.keys()]) if (!st.tabs.some((tb) => tb.group === g)) st.groups.delete(g);
      const last = all[actives?.[id]];
      st.active = st.tabs.includes(last) ? last : st.tabs[0];
    }
    const chosen = all[Math.min(active || 0, all.length - 1)] || null;
    this.space = space && ctx.spaces.some((s) => s.id === space) ? space : chosen?.space || 'default';
    const shown = this.stash.get(this.space);
    this.stash.delete(this.space);
    if (shown) {
      this.tabs = shown.tabs;
      this.groups = shown.groups;
    }
    for (const { l, r, ratio } of halves.values()) if (l && r) this.pairUp(l, r, ratio);
    this.renderStrip();
    if (shown) this.activate(chosen?.space === this.space ? chosen : shown.active);
    this.layout();
  }

  createGroup(tabs, { edit = true } = {}) {
    const members = tabs.filter((t) => !t.pinned);
    if (!members.length) return null;
    const used = new Set([...this.groups.values()].map((g) => g.color));
    const color = GROUP_COLORS.find((c) => c !== 'grey' && !used.has(c)) || GROUP_COLORS[(nextGroup % (GROUP_COLORS.length - 1)) + 1];
    const id = `g${nextGroup++}`;
    const group = { id, title: '', color, collapsed: false, chip: null };
    this.groups.set(id, group);
    this.flip(() => {
      const anchor = Math.min(...members.map((t) => this.tabs.indexOf(t)));
      const oldGroups = new Set(members.map((t) => t.group).filter(Boolean));
      this.tabs = this.tabs.filter((t) => !members.includes(t));
      for (const t of members) t.group = id;
      let at = Math.min(anchor, this.tabs.length);
      at = this.clampOutOfGroups(at, false);
      this.tabs.splice(at, 0, ...members);
      for (const old of oldGroups) if (!this.tabs.some((t) => t.group === old)) this.groups.delete(old);
      this.renderStrip();
    });
    group.chip?.classList.add('born');
    this.persist();
    if (edit) setTimeout(() => this.editGroup(id, { focusName: true }), 60);
    return group;
  }

  addToGroup(tab, groupId) {
    if (!this.groups.has(groupId) || tab.pinned) return;
    this.flip(() => {
      const old = tab.group;
      this.tabs.splice(this.tabs.indexOf(tab), 1);
      tab.group = groupId;
      const members = this.tabs.map((t, i) => (t.group === groupId ? i : -1)).filter((i) => i >= 0);
      this.tabs.splice(members.length ? members[members.length - 1] + 1 : this.tabs.length, 0, tab);
      if (old && !this.tabs.some((t) => t.group === old)) this.groups.delete(old);
      this.setCollapsed(this.groups.get(groupId), false, { silent: true });
      this.renderStrip();
    });
    this.persist();
  }

  removeFromGroup(tab) {
    const groupId = tab.group;
    if (!groupId) return;
    this.flip(() => {
      this.tabs.splice(this.tabs.indexOf(tab), 1);
      tab.group = null;
      const members = this.tabs.map((t, i) => (t.group === groupId ? i : -1)).filter((i) => i >= 0);
      this.tabs.splice(members.length ? members[members.length - 1] + 1 : this.tabs.length, 0, tab);
      if (!members.length) this.groups.delete(groupId);
      this.renderStrip();
    });
    this.persist();
  }

  ungroup(groupId) {
    this.flip(() => {
      for (const t of this.tabs) if (t.group === groupId) t.group = null;
      this.groups.delete(groupId);
      this.renderStrip();
    });
    this.persist();
  }

  closeGroup(groupId) {
    const members = this.tabs.filter((t) => t.group === groupId);
    if (members.length === this.tabs.length) this.create({ url: NEWTAB }, { index: this.tabs.length });
    for (const t of members) this.close(t);
    this.deleteGroup(groupId);
  }

  deleteGroup(groupId) {
    const g = this.groups.get(groupId);
    if (!g) return;
    this.groups.delete(groupId);
    if (g.chip) {
      g.chip.classList.add('closing');
      setTimeout(() => g.chip.remove(), 180);
    }
    this.persist();
  }

  setCollapsed(group, collapsed, { silent = false } = {}) {
    if (!group || group.collapsed === collapsed) return;
    if (collapsed && this.active?.group === group.id) {
      const outside = this.tabs.filter((t) => t.group !== group.id && !(t.group && this.groups.get(t.group)?.collapsed));
      const idx = this.tabs.indexOf(this.active);
      const next = outside.find((t) => this.tabs.indexOf(t) > idx) || outside.reverse()[0];
      group.collapsed = true;
      if (next) this.activate(next);
      else this.create({ url: NEWTAB }, { index: this.tabs.length });
    }
    group.collapsed = collapsed;
    if (!silent) {
      this.renderGroupChips();
      this.layout();
      this.persist();
    }
  }

  toggleGroup(groupId) {
    const g = this.groups.get(groupId);
    if (g) this.setCollapsed(g, !g.collapsed);
  }

  buildChip(group) {
    const chip = document.createElement('div');
    chip.className = 'tab-group-chip entering';
    chip.addEventListener('animationend', (e) => {
      if (e.target === chip) chip.classList.remove('entering');
    });
    chip.dataset.group = group.id;
    chip.setAttribute('role', 'button');
    chip.innerHTML = '<span class="tg-label"></span><span class="tg-count"></span>';
    chip.addEventListener('click', () => {
      if (this.drag?.moved) return;
      this.toggleGroup(group.id);
    });
    chip.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      this.editGroup(group.id);
    });
    chip.addEventListener('dblclick', (e) => {
      e.preventDefault();
      this.editGroup(group.id, { focusName: true });
    });
    group.chip = chip;
    return chip;
  }

  renderGroupChips() {
    for (const g of this.groups.values()) {
      if (!g.chip) continue;
      const count = this.tabs.filter((t) => t.group === g.id).length;
      g.chip.dataset.color = g.color;
      g.chip.classList.toggle('collapsed', g.collapsed);
      g.chip.classList.toggle('untitled', !g.title);
      g.chip.querySelector('.tg-label').textContent = g.title;
      g.chip.querySelector('.tg-count').textContent = g.collapsed || !g.title ? String(count) : '';
      g.chip.title = `${this.groupLabel(g)}\n${t(g.collapsed ? 'groups.clickExpand' : 'groups.clickCollapse')}`;
    }
    for (const tab of this.tabs) {
      const g = tab.group ? this.groups.get(tab.group) : null;
      tab.el.classList.toggle('grouped', Boolean(g));
      tab.el.classList.toggle('group-collapsed', Boolean(g?.collapsed));
      if (g) tab.el.dataset.color = g.color;
      else delete tab.el.dataset.color;
      const next = this.tabs[this.tabs.indexOf(tab) + 1];
      tab.el.classList.toggle('group-end', Boolean(g) && next?.group !== tab.group);
    }
  }

  /** Puts the strip's DOM in model order, with a chip before each group. */
  renderStrip() {
    const wanted = [];
    const seen = new Set();
    for (const tab of this.tabs) {
      if (tab.group && !seen.has(tab.group)) {
        seen.add(tab.group);
        const g = this.groups.get(tab.group);
        if (g) wanted.push(g.chip || this.buildChip(g));
      }
      wanted.push(tab.el);
    }
    // Remove chips of groups that no longer exist (closing tabs are left alone).
    for (const chip of this.strip.querySelectorAll('.tab-group-chip')) {
      if (!wanted.includes(chip) && !chip.classList.contains('closing')) chip.remove();
    }
    let ref = this.strip.firstChild;
    for (const el of wanted) {
      while (ref && ref.classList?.contains('closing')) ref = ref.nextSibling;
      if (ref === el) {
        ref = ref.nextSibling;
        continue;
      }
      this.strip.insertBefore(el, ref);
    }
    this.renderGroupChips();
  }

  /** Group editor popup: name, color and actions. */
  editGroup(groupId, { focusName = false } = {}) {
    const g = this.groups.get(groupId);
    if (!g?.chip) return;
    this.hoverCard.hide(true);
    const html = `
      <div class="tg-edit">
        <input class="tg-name" maxlength="40" spellcheck="false" placeholder="${esc(t('groups.namePlaceholder'))}" value="${esc(g.title)}">
        <div class="tg-colors">${GROUP_COLORS.map((c) => `<button class="tg-color${c === g.color ? ' on' : ''}" data-color="${c}" title="${esc(t(`groups.color.${c}`))}"></button>`).join('')}</div>
      </div>
      <div class="menu-sep"></div>
      <button class="menu-item" data-act="newTab">${icon('plus')}<span class="label">${esc(t('groups.newTab'))}</span></button>
      <button class="menu-item" data-act="toggle">${icon(g.collapsed ? 'chevronDown' : 'chevronUp')}<span class="label">${esc(t(g.collapsed ? 'groups.expand' : 'groups.collapse'))}</span></button>
      <button class="menu-item" data-act="window">${icon('window')}<span class="label">${esc(t('groups.moveToWindow'))}</span></button>
      <div class="menu-sep"></div>
      <button class="menu-item" data-act="ungroup">${icon('grid')}<span class="label">${esc(t('groups.ungroup'))}</span></button>
      <button class="menu-item" data-act="close">${icon('close')}<span class="label">${esc(t('groups.close'))}</span></button>`;
    const el = ctx.ui.openPopup('group-editor', g.chip, html, { align: 'left', width: 260 });
    if (!el) return;
    const name = el.querySelector('.tg-name');
    const commitName = () => {
      const value = name.value.trim().slice(0, 40);
      if (value === g.title) return;
      g.title = value;
      this.renderGroupChips();
      this.layout();
      this.persist();
    };
    name.addEventListener('input', commitName);
    name.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        commitName();
        ctx.ui.closePopups();
      }
    });
    el.querySelector('.tg-colors').addEventListener('click', (e) => {
      const b = e.target.closest('[data-color]');
      if (!b) return;
      g.color = b.dataset.color;
      for (const x of el.querySelectorAll('.tg-color')) x.classList.toggle('on', x === b);
      this.renderGroupChips();
      this.persist();
    });
    el.addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (!act) return;
      ctx.ui.closePopups();
      if (act === 'newTab') {
        const members = this.tabs.filter((t) => t.group === groupId);
        this.create({ url: NEWTAB, group: groupId }, { index: this.tabs.indexOf(members[members.length - 1]) + 1 });
      }
      if (act === 'toggle') this.toggleGroup(groupId);
      if (act === 'ungroup') this.ungroup(groupId);
      if (act === 'close') this.closeGroup(groupId);
      if (act === 'window') this.moveGroupToWindow(groupId);
    });
    if (focusName) setTimeout(() => { name.focus(); name.select(); }, 30);
  }

  async moveGroupToWindow(groupId) {
    const members = this.tabs.filter((t) => t.group === groupId);
    if (!members.length || members.length === this.tabs.length) return;
    const ok = await ctx.api.invoke('tab:moveToWindow', members.map((t) => ({ url: t.url, title: t.title, space: t.space }))).catch(() => false);
    if (ok) {
      for (const t of members) this.close(t);
      this.deleteGroup(groupId);
    }
  }

  /* ---------------- Layout & animation helpers ---------------- */

  /** FLIP: runs a DOM change and animates every strip item from its old place. */
  flip(change) {
    const { start, move } = this.axis;
    const items = [...this.strip.children];
    const before = new Map(items.map((el) => [el, el.getBoundingClientRect()[start]]));
    for (const el of items) {
      el.style.transition = 'none';
      el.style.transform = '';
    }
    change();
    if (reducedMotion()) {
      for (const el of items) el.style.transition = '';
      return;
    }
    const moved = [];
    for (const el of this.strip.children) {
      const old = before.get(el);
      if (old === undefined) continue;
      const dx = old - el.getBoundingClientRect()[start];
      if (Math.abs(dx) < 0.5) continue;
      el.style.transform = move(dx);
      moved.push(el);
    }
    void this.strip.offsetWidth;
    for (const el of items) el.style.transition = '';
    for (const el of moved) {
      el.classList.add('flipping');
      el.style.transform = '';
      setTimeout(() => el.classList.remove('flipping'), 260);
    }
  }

  /** Narrow tabs hide their titles / close buttons. */
  layout() {
    if (this.vertical) {
      this.strip.classList.remove('compact', 'tiny');
      this.strip.style.maxWidth = '';
      return;
    }
    const wrap = this.strip.parentElement;
    const bar = wrap.parentElement;
    const reserved = [...bar.children].filter((c) => c !== wrap && !c.classList.contains('titlebar-fill')).reduce((sum, c) => sum + c.offsetWidth, 0);
    const style = getComputedStyle(bar);
    const available = bar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - reserved - 40 - 32;
    const hidden = (tb) => tb.group && this.groups.get(tb.group)?.collapsed;
    const visible = this.tabs.filter((tb) => !hidden(tb));
    const pinned = visible.filter((tb) => tb.pinned).length;
    const normal = visible.length - pinned;
    const chips = [...this.groups.values()].reduce((sum, g) => sum + (g.chip?.offsetWidth || 0) + 4, 0);
    const per = normal ? (available - pinned * 43 - chips) / normal : 999;
    this.strip.classList.toggle('compact', per < 110);
    this.strip.classList.toggle('tiny', per < 64);
    this.strip.style.maxWidth = `${Math.max(120, available)}px`;
  }

  /** While the mouse stays on the strip after closing a tab, tabs keep their width (the next close button stays under the cursor). */
  freezeWidths() {
    if (this.vertical) return;
    const sample = this.tabs.find((tb) => !tb.pinned && !tb.closing && tb.el.offsetWidth);
    if (!sample) return;
    this.strip.style.setProperty('--tab-max', `${sample.el.getBoundingClientRect().width}px`);
    this.strip.classList.add('frozen');
  }

  setupWidthFreeze() {
    this.strip.parentElement.addEventListener('mouseleave', () => {
      if (!this.strip.classList.contains('frozen')) return;
      this.strip.classList.remove('frozen');
      this.strip.style.removeProperty('--tab-max');
    });
  }

  /* ---------------- Drag to reorder ---------------- */

  setupDrag() {
    this.strip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('button')) return;
      const el = e.target.closest('.tab');
      if (!el) return;
      const tab = this.tabs.find((tb) => tb.el === el);
      if (!tab || tab.closing) return;
      this.activate(tab);
      this.drag = { tab, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, started: false, moved: false };
    });
    window.addEventListener('pointermove', (e) => this.dragMove(e));
    window.addEventListener('pointerup', (e) => this.dragEnd(e, false));
    window.addEventListener('pointercancel', (e) => this.dragEnd(e, true));
    // No cancel on window blur: clicking a tab activates it and moves focus into its webview,
    // which blurs this document. A button released elsewhere is caught in dragMove instead.
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.drag?.started) this.dragEnd({ pointerId: this.drag.pointerId }, true);
    });
  }

  dragStart(d, e) {
    d.started = true;
    d.moved = true;
    this.hoverCard.hide(true);
    ctx.ui?.closePopups();
    const axis = this.axis;
    d.axis = axis;
    d.startScroll = this.strip[axis.scroll];
    const items = [...this.strip.children].filter((el) => !el.classList.contains('closing') && el[axis.offset] > 0);
    d.items = items.map((el) => {
      const r = el.getBoundingClientRect();
      const tab = el.classList.contains('tab') ? this.tabs.find((tb) => tb.el === el) : null;
      return { el, tab, group: tab ? tab.group : el.dataset.group, chip: !tab, left: r[axis.start], width: r[axis.size] };
    });
    d.from = d.items.findIndex((it) => it.el === d.tab.el);
    const self = d.items[d.from];
    const style = getComputedStyle(d.tab.el);
    d.selfWidth = self.width;
    d.width = self.width + parseFloat(style[axis.margins[0]]) + parseFloat(style[axis.margins[1]]);
    d.others = d.items.filter((it) => it.el !== d.tab.el);
    d.pinnedCount = d.others.filter((it) => it.tab?.pinned).length;
    const zone = d.items.filter((it) => (it.tab ? it.tab.pinned : false) === d.tab.pinned);
    d.minLeft = Math.min(...zone.map((it) => it.left));
    d.maxRight = Math.max(...zone.map((it) => it.left + it.width));
    d.selfLeft = self.left;
    // Where the strip ends once the dragged tab is taken out (the last slot starts there).
    const last = d.items[d.items.length - 1];
    d.endLeft = last === self ? self.left : last.left + last.width + 1 - d.width;
    d.target = d.from;
    // The window's only tab drags the whole window (and can be dropped into another one).
    d.single = this.allTabs().length === 1 && !d.tab.pinned && ctx.kind === 'normal';
    d.tab.el.setPointerCapture?.(e.pointerId);
    this.strip.classList.add('dragging');
    d.tab.el.classList.add('dragging');
  }

  /** The tab leaves its strip: the main process takes over (a ghost follows the cursor, see tabdrag.js). */
  dragOut(d) {
    d.out = true;
    cancelAnimationFrame(d.scrollFrame);
    const { tab } = d;
    ctx.api.invoke('drag:start', {
      wcId: tab.wcId,
      url: tab.url,
      title: tab.displayTitle(),
      favicon: tab.favicon || '',
      space: tab.space,
      single: d.single,
      light: !matchMedia('(prefers-color-scheme: dark)').matches,
    }).catch(() => {});
    if (d.single) {
      tab.el.style.transform = '';
      return;
    }
    // Close the gap it leaves; the others slide back.
    for (const it of d.others) it.el.style.transform = '';
    tab.el.style.transform = '';
    tab.el.classList.add('drag-out');
  }

  /** Back over its own strip: drop the ghost and carry on reordering. */
  dragIn(d) {
    d.out = false;
    ctx.api.invoke('drag:stop').catch(() => {});
    d.tab.el.classList.remove('drag-out');
  }

  async dragDropOut(d, cancelled) {
    const { tab } = d;
    let result = false;
    if (cancelled) ctx.api.invoke('drag:stop').catch(() => {});
    else result = await ctx.api.invoke('drag:drop').catch(() => false);
    if (result === 'moved') {
      this.strip.classList.remove('dragging');
      this.close(tab, { moved: true });
      return;
    }
    tab.el.classList.remove('drag-out');
    this.resetDragStyles(d, true);
  }

  dragMove(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    if (e.pointerType === 'mouse' && e.buttons === 0) { // the button was released where we could not see it
      this.dragEnd(e, true);
      return;
    }
    if (!d.started) {
      if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < DRAG_THRESHOLD) return;
      this.dragStart(d, e);
    }
    // Along the strip and across it.
    const { axis } = d;
    const dx = (this.vertical ? e.clientY - d.startY : e.clientX - d.startX) + this.strip[axis.scroll] - d.startScroll;
    const dy = this.vertical ? e.clientX - d.startX : e.clientY - d.startY;
    if (d.single) {
      if (!d.out) this.dragOut(d);
      return;
    }
    // Pulled away from the strip (or out of the window): the tab leaves; coming back brings it in again.
    const canLeave = !d.tab.pinned && ctx.kind === 'normal' && this.tabs.length > 1;
    const edge = this.strip.getBoundingClientRect();
    const away = this.vertical
      ? e.clientX > edge.right + DETACH_DISTANCE || e.clientX < -24 || e.clientY < -24 || e.clientY > window.innerHeight + 24
      : Math.abs(dy) > DETACH_DISTANCE || e.clientX < -24 || e.clientX > window.innerWidth + 24;
    if (d.out) {
      const back = this.vertical
        ? e.clientX > -8 && e.clientX < edge.right + 12 && e.clientY > edge.top - 12 && e.clientY <= window.innerHeight
        : e.clientY > edge.top - 12 && e.clientY < edge.bottom + 16 && e.clientX >= 0 && e.clientX <= window.innerWidth;
      if (!back) return;
      this.dragIn(d);
    } else if (canLeave && away) {
      this.dragOut(d);
      return;
    }
    // Keep the tab inside its zone (pinned or not).
    const clamped = Math.max(d.minLeft - d.selfLeft, Math.min(d.maxRight - (d.selfLeft + d.width), dx));
    d.tab.el.style.transform = axis.move(clamped);
    const center = d.selfLeft + d.selfWidth / 2 + clamped;
    // Slot p is where the tab would sit if inserted before others[p], in the layout without it.
    // Moving from slot i to i+1 takes passing half of others[i], so a narrow group chip and a
    // wide tab both swap at their own midpoint.
    const shiftedLeft = (it) => it.left - (d.items.indexOf(it) > d.from ? d.width : 0);
    const slotCenter = (i) => (i < d.others.length ? shiftedLeft(d.others[i]) : d.endLeft) + d.selfWidth / 2;
    let p = 0;
    d.others.forEach((it, i) => {
      if (shiftedLeft(it) + d.selfWidth / 2 + it.width / 2 < center) p = i + 1;
    });
    if (d.tab.pinned) p = Math.min(p, d.pinnedCount);
    else p = Math.max(p, d.pinnedCount);
    d.target = p;
    // Which group the tab would land in: between two tabs of a group, right after a chip,
    // or right after a group's last tab while still leaning into it.
    const left = d.others[p - 1];
    const right = d.others[p];
    let group = null;
    if (!d.tab.pinned) {
      if (left?.chip) group = this.groups.get(left.group)?.collapsed ? null : left.group;
      else if (left?.tab?.group && right?.tab?.group === left.tab.group) group = left.tab.group;
      else if (left?.tab?.group) {
        // Its own group keeps it until it is pulled a quarter tab to the right.
        const lean = left.tab.group === d.tab.group ? d.selfWidth / 4 : 0;
        if (center < slotCenter(p) + lean) group = left.tab.group;
      }
    }
    if (group !== d.dropGroup) {
      d.dropGroup = group;
      const g = group ? this.groups.get(group) : null;
      d.tab.el.classList.toggle('grouped', Boolean(g));
      d.tab.el.classList.remove('group-end');
      if (g) d.tab.el.dataset.color = g.color;
      else delete d.tab.el.dataset.color;
    }
    d.others.forEach((it, i) => {
      const originalIndex = d.items.indexOf(it);
      let shift = 0;
      if (originalIndex < d.from && i >= p) shift = d.width;
      if (originalIndex > d.from && i < p) shift = -d.width;
      it.el.style.transform = shift ? axis.move(shift) : '';
    });
    this.autoScroll(d, e);
  }

  /** A long vertical strip scrolls while a tab is held near its end. */
  autoScroll(d, e) {
    cancelAnimationFrame(d.scrollFrame);
    if (!this.vertical) return;
    const r = this.strip.getBoundingClientRect();
    const speed = e.clientY < r.top + 26 ? -7 : e.clientY > r.bottom - 26 ? 7 : 0;
    if (!speed) return;
    const { pointerId, pointerType, buttons, clientX, clientY } = e;
    d.scrollFrame = requestAnimationFrame(() => {
      const before = this.strip.scrollTop;
      this.strip.scrollTop += speed;
      if (this.drag === d && this.strip.scrollTop !== before) this.dragMove({ pointerId, pointerType, buttons, clientX, clientY });
    });
  }

  dragEnd(e, cancelled) {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    this.drag = null;
    cancelAnimationFrame(d.scrollFrame);
    if (!d.started) return;
    setTimeout(() => { d.moved = false; }, 0);
    const { tab } = d;
    if (d.out) {
      this.dragDropOut(d, cancelled);
      return;
    }
    if (cancelled) {
      this.resetDragStyles(d, true);
      return;
    }
    // Commit: new order of tabs and the dragged tab's group (decided while moving).
    const group = d.dropGroup ?? null;
    const order = d.others.filter((it) => it.tab).map((it) => it.tab);
    const tabsBefore = d.others.slice(0, d.target).filter((it) => it.tab).length;
    order.splice(tabsBefore, 0, tab);
    // Tabs of collapsed groups are not in the drag list: keep them right after their group's other tabs.
    const missing = this.tabs.filter((tb) => !order.includes(tb));
    for (const tb of missing) {
      const lastOfGroup = order.map((x, i) => (x.group === tb.group ? i : -1)).filter((i) => i >= 0).pop();
      order.splice(lastOfGroup !== undefined ? lastOfGroup + 1 : order.length, 0, tb);
    }
    const oldGroup = tab.group;
    const changed = order.some((tb, i) => tb !== this.tabs[i]) || oldGroup !== group;
    this.flip(() => {
      this.strip.classList.remove('dragging');
      tab.el.classList.remove('dragging');
      this.tabs = order;
      tab.group = group;
      if (oldGroup && oldGroup !== group && !this.tabs.some((tb) => tb.group === oldGroup)) this.groups.delete(oldGroup);
      const g = group ? this.groups.get(group) : null;
      if (g?.collapsed) g.collapsed = false;
      this.renderStrip();
    });
    this.layout();
    if (changed) this.persist();
  }

  resetDragStyles(d, animate = false) {
    this.strip.classList.remove('dragging');
    if (animate) this.flip(() => {});
    for (const it of d.items) it.el.style.transform = '';
    d.tab.el.classList.remove('dragging');
    this.renderGroupChips(); // undo the group preview on the dragged tab
  }

  /* ---------------- Memory & session ---------------- */

  memorySaver() {
    const s = ctx.settings?.performance;
    if (!s?.memorySaver) return;
    const limit = s.memorySaverMinutes * 60e3;
    const now = Date.now();
    for (const tab of this.allTabs()) {
      if (this.isShown(tab) || tab.sleeping || tab.audible || tab.loading || tab.pinned) continue;
      if (!/^https?:/i.test(tab.url)) continue;
      if (now - tab.lastActive > limit) tab.sleep();
    }
  }

  persist() {
    // The main process asks before closing Shark with 2+ tabs, so it needs the count right away.
    const count = this.allTabs().length;
    if (count !== this.reportedCount) {
      this.reportedCount = count;
      ctx.api.invoke('win:tabCount', count).catch(() => {});
    }
    if (ctx.kind !== 'normal') return;
    clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => ctx.api.invoke('session:update', this.sessionState()).catch(() => {}), 800);
  }

  /** Saves the session now (before "Close and keep my tabs"). */
  persistNow() {
    if (ctx.kind !== 'normal') return Promise.resolve();
    clearTimeout(this.persistTimer);
    return ctx.api.invoke('session:update', this.sessionState());
  }

  sessionState() {
    const tabs = this.allTabs().filter((tb) => /^(https?|shark|file):/i.test(tb.url)); // what session:update keeps
    const pairs = [...new Set(tabs.map((tb) => tb.pair).filter(Boolean))];
    const spaces = [[this.space, this], ...this.stash];
    return {
      tabs: tabs.map((tb) => ({
        url: tb.url, title: tb.title, pinned: tb.pinned, group: tb.group, space: tb.space,
        split: tb.pair ? { id: pairs.indexOf(tb.pair), side: tb.pair.l === tb ? 'l' : 'r', ratio: tb.pair.ratio } : null,
      })),
      groups: spaces.flatMap(([space, st]) => [...st.groups.values()].map((g) => ({ id: g.id, title: g.title, color: g.color, collapsed: g.collapsed, space }))),
      active: Math.max(0, tabs.indexOf(this.active)),
      space: this.space,
      actives: Object.fromEntries(spaces.map(([space, st]) => [space, Math.max(0, tabs.indexOf(st.active))])),
    };
  }
}
