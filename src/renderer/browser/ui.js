// Browser chrome controller: toolbar, menus, popups, overlays and shortcuts.
import { ctx, NEWTAB, isNewTab } from './ctx.js';
import { icon } from '/shared/icons.js';
import { t, tn, formatNumber } from '/shared/i18n.js';
import { esc, hostOf, letterTile } from '/shared/util.js';
import { applyAppearance as applyRootAppearance, resolveColor } from '/shared/appearance.js';

const $ = (id) => document.getElementById(id);
const isMac = ctx.platform === 'darwin';
const MOD = isMac ? '⌘' : 'Ctrl+';
const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
const VOLUME_MAX = 500; // %
const VOLUME_PRESETS = [50, 100, 150, 200, 300, 500];
const isWebPage = (url) => /^(https?|file):/i.test(url || '');

export class UI {
  constructor() {
    this.app = $('app');
    this.popup = null;
    this.popupAnchor = null;
    this.permissionQueue = [];
    this.update = { status: 'idle' };
    this.torStatus = null;
    this.findTimer = null;
    this.hoverTimer = null;
    this.errorTimer = null;
    this.sessionDownloads = new Set();
  }

  init(boot) {
    this.update = boot.update || this.update;
    this.torStatus = boot.tor;
    this.bindToolbar();
    this.bindFind();
    this.bindGlobal();
    this.bindBookmarksBar();
    this.bindSide();
    this.bindSplit();
    this.applyAppearance();
    this.renderWindowBadge();
    this.renderBookmarksBar();
    this.renderMenuDot();
    this.renderTor();
    this.onWinState({ fullscreen: boot.fullscreen, maximized: boot.maximized });
    this.syncTitlebar();
    this.bindRipples();
    ctx.tabs.on((tab, what, data) => this.onTabEvent(tab, what, data));
  }

  /** A soft ring that grows from where a toolbar button was pressed (see .icon-btn.ripple in browser.css). */
  bindRipples() {
    document.addEventListener('pointerdown', (e) => {
      const b = e.button === 0 && e.target.closest?.('.icon-btn');
      if (!b || b.disabled) return;
      const r = b.getBoundingClientRect();
      b.style.setProperty('--rx', `${e.clientX - r.left}px`);
      b.style.setProperty('--ry', `${e.clientY - r.top}px`);
      b.classList.remove('ripple');
      void b.offsetWidth;
      b.classList.add('ripple');
      clearTimeout(b.rippleTimer);
      b.rippleTimer = setTimeout(() => b.classList.remove('ripple'), 500);
    }, true);
  }

  /* ================================================================ */
  /* Tab events                                                        */
  /* ================================================================ */

  onTabEvent(tab, what, data) {
    const active = tab === ctx.tabs.active;
    switch (what) {
      case 'activated':
        this.onActivated(tab, data);
        break;
      case 'loading':
      case 'nav':
      case 'url':
      case 'title':
      case 'favicon':
        if (active) this.refresh(tab, what);
        break;
      case 'zoom':
        if (active) {
          this.refresh(tab, what);
          if (!data?.quiet) ctx.omnibox.flashZoom(tab);
        }
        break;
      case 'error':
        if (active) this.scheduleOverlay(tab);
        break;
      case 'hover':
        if (active) this.showStatus(data);
        break;
      case 'found':
        if (active) this.onFound(data);
        break;
      case 'fullscreen':
        if (active) this.setHtmlFullscreen(data);
        break;
      case 'closed':
        if (tab.htmlFullscreen) this.setHtmlFullscreen(false);
        this.permissionQueue = this.permissionQueue.filter((p) => {
          if (p.tabId !== tab.wcId) return true;
          ctx.api.invoke('permission:respond', { id: p.id, allow: false }).catch(() => {});
          return false;
        });
        break;
      default:
        break;
    }
  }

  onActivated(tab) {
    this.closePopups();
    this.setHtmlFullscreen(Boolean(tab.htmlFullscreen)); // a tab opened over a full screen video
    this.hideFind(false);
    this.showStatus('');
    this.refresh(tab, 'all');
    this.renderOverlay(tab);
    this.renderPermission();
    this.renderDrmNotice(tab);
    ctx.autofill?.onActivated(tab);
    this.renderBookmarksBar();
    ctx.claude?.updateContext();
    ctx.reader?.update(tab);
    if (ctx.tabs.keepFocus) return; // a click in the other half of a split view: the focus is where it belongs
    if (isNewTab(tab.url) && !tab.typed) ctx.omnibox.focus();
    else if (tab.typed) ctx.omnibox.input.focus();
    else setTimeout(() => tab.webview?.focus(), 0);
  }

  refresh(tab, what = 'all') {
    ctx.omnibox.update(tab);
    $('btn-back').disabled = !tab.canGoBack;
    $('btn-forward').disabled = !tab.canGoForward;
    const reload = $('btn-reload');
    const stopMode = tab.loading;
    if (reload.dataset.mode !== String(stopMode)) {
      reload.dataset.mode = String(stopMode);
      reload.innerHTML = icon(stopMode ? 'close' : 'reload');
      reload.title = t(stopMode ? 'tooltip.stop' : 'tooltip.reload');
    }
    this.renderProgress(tab);
    this.renderShieldsButton(tab);
    this.renderVolumeButton(tab);
    if (what === 'url' || what === 'all') {
      this.renderOverlay(tab);
      if (ctx.settings.bookmarksBar === 'ntp') this.renderBookmarksBar();
      ctx.claude?.updateContext();
    }
    if (what === 'url' || what === 'loading' || what === 'all') ctx.reader?.update(tab);
    document.title = `${tab.displayTitle()} - Shark`;
  }

  /* ================================================================ */
  /* Toolbar                                                           */
  /* ================================================================ */

  bindToolbar() {
    $('btn-newtab').addEventListener('click', () => ctx.tabs.create({ url: NEWTAB }));
    $('btn-back').addEventListener('click', (e) => this.navAction('goBack', e));
    $('btn-forward').addEventListener('click', (e) => this.navAction('goForward', e));
    $('btn-reload').addEventListener('click', (e) => {
      const tab = ctx.tabs.active;
      if (!tab) return;
      if (tab.loading) tab.call('stop');
      else tab.reload(e.shiftKey || e.ctrlKey);
    });
    $('btn-home').addEventListener('click', () => this.goHome());
    $('btn-shields').addEventListener('click', () => this.openShields());
    $('btn-volume').addEventListener('click', () => this.openVolume());
    // Scrolling over the button changes the volume in 10% steps.
    $('btn-volume').addEventListener('wheel', (e) => {
      const tab = ctx.tabs.active;
      if (!tab || !isWebPage(tab.url) || !e.deltaY) return;
      e.preventDefault();
      const pct = Math.round(tab.volume * 100);
      const next = Math.min(VOLUME_MAX, Math.max(0, (Math.round(pct / 10) * 10) + (e.deltaY < 0 ? 10 : -10)));
      this.setTabVolume(tab, next / 100);
      this.volumePaint?.(next);
    }, { passive: false });
    $('btn-claude').addEventListener('click', () => ctx.claude.toggle());
    $('btn-menu').addEventListener('click', () => this.openMenu());
    $('titlebar').addEventListener('dblclick', (e) => {
      if (isMac && (e.target.id === 'titlebar' || e.target.classList.contains('titlebar-fill'))) ctx.api.invoke('win:toggleMaximize');
    });
    $('tabstrip').addEventListener('dblclick', (e) => {
      if (e.target.id === 'tabstrip') ctx.tabs.create({ url: NEWTAB });
    });
    $('btn-home').hidden = !ctx.settings.showHomeButton;
    if (ctx.kind === 'tor') $('btn-claude').hidden = true;
    if (!ctx.settings.claude.enabled) $('btn-claude').hidden = true;
  }

  navAction(method, e) {
    const tab = ctx.tabs.active;
    if (!tab) return;
    if (e && (e.ctrlKey || e.button === 1)) {
      // Open the previous/next entry in a new tab is not supported by webview; just navigate.
    }
    tab.call(method);
  }

  goHome() {
    const tab = ctx.tabs.active;
    const home = ctx.settings.homePage || NEWTAB;
    if (tab) tab.navigate(home);
  }

  renderProgress(tab) {
    const prog = $('progress');
    const bar = prog.querySelector('.bar');
    clearInterval(this.progressTimer);
    if (tab.loading) {
      if (!prog.classList.contains('loading')) {
        prog.classList.add('loading');
        bar.style.transition = 'none';
        bar.style.width = '0%';
        void bar.offsetWidth;
        bar.style.transition = '';
        this.progressValue = 12;
        bar.style.width = '12%';
      }
      this.progressTimer = setInterval(() => {
        this.progressValue += (88 - this.progressValue) * 0.08;
        bar.style.width = `${this.progressValue}%`;
      }, 160);
    } else if (prog.classList.contains('loading')) {
      bar.style.width = '100%';
      setTimeout(() => {
        prog.classList.remove('loading');
        setTimeout(() => {
          if (!prog.classList.contains('loading')) bar.style.width = '0%';
        }, 320);
      }, 180);
    }
  }

  renderShieldsButton(tab) {
    const btn = $('btn-shields');
    const web = /^https?:/i.test(tab.url);
    const down = web && ctx.shieldsDown?.has(hostOf(tab.url));
    btn.classList.toggle('off', Boolean(down) || ctx.settings.shields.adblock === 'off');
    const name = down ? 'shieldOff' : 'shieldCheck';
    if (btn.dataset.icon !== name) {
      btn.dataset.icon = name;
      btn.querySelector('svg')?.remove();
      btn.insertAdjacentHTML('afterbegin', icon(name));
    }
    const count = web ? tab.blocked : 0;
    btn.classList.toggle('blocking', count > 0 && !btn.classList.contains('off'));
    btn.title = count ? `${t('tooltip.shields')} · ${formatNumber(count)} ${tn('shields.blockedOnPage', count)}` : t('tooltip.shields');
  }

  /* ---------- Widevine notices (see main/widevine.js) ---------- */
  onDrmNotice({ tabId, type }) {
    const tab = ctx.tabs.byWebContents(tabId);
    if (!tab || (type !== 'using' && type !== 'error')) return;
    tab.drmNotice = { type, at: Date.now() };
    if (tab === ctx.tabs.active) this.renderDrmNotice(tab);
  }

  /** Shows the tab's pending notice once (a background tab's waits until it is opened). */
  renderDrmNotice(tab) {
    const el = $('drm-notice');
    const notice = tab?.drmNotice;
    clearTimeout(this.drmTimer);
    if (!notice || Date.now() - notice.at > 60e3) {
      el.hidden = true;
      return;
    }
    tab.drmNotice = null;
    const error = notice.type === 'error';
    el.className = error ? 'error' : '';
    el.innerHTML = `
      <span class="dn-icon">${icon(error ? 'warning' : 'play')}</span>
      <div class="dn-text"><b>${esc(t(error ? 'drm.errorTitle' : 'drm.usingTitle'))}</b><span>${esc(t(error ? 'drm.errorDesc' : 'drm.usingDesc'))}</span></div>
      <button class="icon-btn small" data-close title="${esc(t('common.close'))}">${icon('close')}</button>`;
    el.hidden = false;
    el.querySelector('[data-close]').addEventListener('click', () => this.hideDrmNotice());
    this.drmTimer = setTimeout(() => this.hideDrmNotice(), error ? 12000 : 6000);
  }

  hideDrmNotice() {
    const el = $('drm-notice');
    clearTimeout(this.drmTimer);
    if (el.hidden || el.classList.contains('out')) return;
    el.classList.add('out');
    setTimeout(() => {
      el.hidden = true;
      el.classList.remove('out');
    }, 180);
  }

  onShieldsCount(wcId, count) {
    const tab = ctx.tabs.byWebContents(wcId);
    if (!tab) return;
    const first = count > 0 && !tab.blocked;
    tab.blocked = count;
    if (tab === ctx.tabs.active) {
      this.renderShieldsButton(tab);
      if (first) {
        const btn = $('btn-shields');
        btn.classList.remove('bump');
        void btn.offsetWidth;
        btn.classList.add('bump');
      }
      if (this.popup?.id === 'shields-popup') this.fillShields(tab);
    }
  }

  /* ================================================================ */
  /* Popups                                                            */
  /* ================================================================ */

  openPopup(id, anchor, html, { align = 'right', width } = {}) {
    if (this.popup?.id === id) {
      this.closePopups();
      return null;
    }
    this.closePopups();
    const el = document.createElement('div');
    el.className = 'popup';
    el.id = id;
    if (width) el.style.width = `${width}px`;
    el.innerHTML = html;
    $('popup-layer').appendChild(el);
    const rect = anchor.getBoundingClientRect();
    const w = el.offsetWidth;
    let left = align === 'right' ? rect.right - w : rect.left;
    left = Math.max(8, Math.min(window.innerWidth - w - 8, left));
    el.style.left = `${left}px`;
    // Anchors low in the sidebar (vertical tabs): open upwards when there is more room above.
    const below = window.innerHeight - rect.bottom - 18;
    const up = below < Math.min(el.offsetHeight, 420) && rect.top > below;
    if (up) el.style.bottom = `${window.innerHeight - rect.top + 6}px`;
    else el.style.top = `${rect.bottom + 6}px`;
    el.style.maxHeight = `${up ? rect.top - 18 : below}px`;
    el.style.overflowY = 'auto';
    el.style.transformOrigin = `${up ? 'bottom' : 'top'} ${align === 'right' ? 'right' : 'left'}`;
    el.classList.add('opening'); // lets the items cascade in (browser.css)
    setTimeout(() => el.classList.remove('opening'), 600);
    this.popup = el;
    this.popupAnchor = anchor;
    anchor.classList.add('active');
    return el;
  }

  closePopups() {
    if (!this.popup) return;
    const el = this.popup;
    this.popupAnchor?.classList.remove('active');
    if (this.popupAnchor?.id === 'btn-claude' && ctx.claude?.isOpen) this.popupAnchor.classList.add('active');
    this.popup = null;
    this.popupAnchor = null;
    this.volumePaint = null;
    el.classList.add('closing');
    setTimeout(() => el.remove(), 120);
  }

  /* ---------- Main menu ---------- */
  openMenu() {
    const tab = ctx.tabs.active;
    const zoom = Math.round((tab?.zoom || 1) * 100);
    const item = (act, ic, label, accel = '', extra = '') => `<button class="menu-item ${extra}" data-act="${act}">${icon(ic)}<span class="label">${esc(label)}</span><span class="accel">${esc(accel)}</span></button>`;
    const sep = '<div class="menu-sep"></div>';
    const updateItem = this.update.status === 'ready'
      ? item('installUpdate', 'reload', t('menu.restartToUpdate', { version: this.update.version || '' }), '', 'highlight') + sep
      : '';
    const torItems = ctx.kind === 'tor' ? item('newIdentity', 'onion', t('menu.newTorIdentity')) + sep : '';
    const html = `
      ${updateItem}${torItems}
      ${item('newTab', 'plus', t('menu.newTab'), `${MOD}T`)}
      ${item('newWindow', 'window', t('menu.newWindow'), `${MOD}N`)}
      ${item('newPrivate', 'private', t('menu.newPrivate'), `${MOD}${isMac ? '⇧N' : 'Shift+N'}`)}
      ${item('newTor', 'onion', t('menu.newTor'), isMac ? '⌥⇧N' : 'Alt+Shift+N')}
      ${sep}
      ${item('history', 'history', t('menu.history'), isMac ? '⌘Y' : 'Ctrl+H')}
      ${item('downloads', 'download', t('menu.downloads'), `${MOD}J`)}
      ${item('bookmarks', 'bookmark', t('menu.bookmarks'), `${MOD}${isMac ? '⇧O' : 'Shift+O'}`)}
      ${ctx.kind !== 'tor' ? item('passwords', 'key', t('menu.passwords')) : ''}
      ${ctx.kind === 'normal' ? item('extensions', 'puzzle', t('menu.extensions')) : ''}
      ${sep}
      <div class="menu-zoom">${icon('search')}<span class="label" style="margin-left:12px">${esc(t('menu.zoom'))}</span>
        <button class="icon-btn small" data-act="zoomOut">${icon('minus')}</button>
        <span class="value">${zoom}%</span>
        <button class="icon-btn small" data-act="zoomIn">${icon('plus')}</button>
        <button class="icon-btn small" data-act="fullscreen" title="${esc(t('menu.fullscreen'))}">${icon('fullscreen')}</button>
      </div>
      ${sep}
      ${ctx.kind !== 'tor' && ctx.settings.claude.enabled ? item('claude', 'spark', t('menu.askClaude'), `${MOD}${isMac ? '⇧L' : 'Shift+L'}`) : ''}
      ${item('find', 'search', t('menu.find'), `${MOD}F`)}
      ${item('tabSearch', 'tabs', t('menu.tabSearch'), `${MOD}${isMac ? '⇧A' : 'Shift+A'}`)}
      ${item('palette', 'command', t('menu.palette'), `${MOD}${isMac ? '⇧P' : 'Shift+P'}`)}
      ${item('split', 'columns', t(ctx.tabs.active?.pair ? 'split.close' : 'split.open'), `${MOD}${isMac ? '⇧X' : 'Shift+X'}`)}
      ${ctx.kind === 'normal' ? item('spaces', 'layers', t('menu.spaces')) : ''}
      ${item('print', 'print', t('menu.print'), `${MOD}P`)}
      <div class="menu-tools">
        <button class="menu-tool" data-act="screenshot" title="${esc(`${t('menu.screenshot')} (${MOD}${isMac ? '⇧S' : 'Shift+S'})`)}">${icon('screenshot')}<span>${esc(t('menu.screenshotShort'))}</span></button>
        <button class="menu-tool" data-act="qr" title="${esc(t('menu.qr'))}">${icon('qr')}<span>${esc(t('menu.qrShort'))}</span></button>
        <button class="menu-tool" data-act="savePage" title="${esc(`${t('menu.savePage')} (${MOD}S)`)}">${icon('download')}<span>${esc(t('menu.saveShort'))}</span></button>
        <button class="menu-tool" data-act="devtools" title="${esc(`${t('menu.devtools')} (${isMac ? '⌥⌘I' : 'F12'})`)}">${icon('code')}<span>${esc(t('menu.devtoolsShort'))}</span></button>
      </div>
      ${sep}
      ${item('settings', 'settings', t('menu.settings'), isMac ? '⌘,' : '')}
      ${item('clearData', 'trash', t('menu.clearData'), `${MOD}${isMac ? '⇧⌫' : 'Shift+Del'}`)}
      ${item('about', 'info', t('menu.about'))}
      ${isMac ? '' : sep + item('quit', 'power', t('menu.exit'))}`;
    const el = this.openPopup('main-menu', $('btn-menu'), html);
    if (!el) return;
    el.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;
      if (act === 'zoomIn' || act === 'zoomOut') {
        this.zoom(act === 'zoomIn' ? 1 : -1);
        el.querySelector('.menu-zoom .value').textContent = `${Math.round((ctx.tabs.active?.zoom || 1) * 100)}%`;
        return;
      }
      this.closePopups();
      this.runAction(act);
    });
  }

  runAction(act) {
    const tab = ctx.tabs.active;
    switch (act) {
      case 'newTab': ctx.tabs.create({ url: NEWTAB }); break;
      case 'newWindow': ctx.api.invoke('win:new', 'normal'); break;
      case 'newPrivate': ctx.api.invoke('win:new', 'private'); break;
      case 'newTor': ctx.api.invoke('win:new', 'tor'); break;
      case 'history': this.openInternal('shark://history/'); break;
      case 'downloads': this.openInternal('shark://downloads/'); break;
      case 'bookmarks': this.openInternal('shark://bookmarks/'); break;
      case 'passwords': this.openInternal('shark://passwords/'); break;
      case 'settings': this.openInternal('shark://settings/'); break;
      case 'clearData': this.openInternal('shark://settings/#privacy'); break;
      case 'about': this.openInternal('shark://settings/#about'); break;
      case 'fullscreen': ctx.api.invoke('win:fullscreen'); break;
      case 'claude': ctx.claude.toggle(); break;
      case 'find': this.showFind(); break;
      case 'print': this.print(tab); break;
      case 'savePage': if (tab?.wcId) ctx.api.invoke('tab:savePage', tab.wcId); break;
      case 'devtools': this.toggleDevtools(); break;
      case 'extensions': this.openInternal('shark://extensions/'); break;
      case 'tabSearch': ctx.tools.tabSearch(); break;
      case 'palette': ctx.palette.open(); break;
      case 'split': ctx.tabs.toggleSplit(); break;
      case 'spaces': this.openSpaces($('btn-menu')); break;
      case 'screenshot': ctx.tools.screenshot(); break;
      case 'qr': ctx.tools.qr(); break;
      case 'quit': ctx.api.invoke('app:quit'); break;
      case 'installUpdate': ctx.api.invoke('update:install'); break;
      case 'newIdentity': this.newTorIdentity(); break;
      default: break;
    }
  }

  openInternal(url) {
    // Reuse an existing tab with the same internal page.
    const base = url.split('#')[0];
    const existing = ctx.tabs.tabs.find((t) => t.url.split('#')[0] === base);
    if (existing) {
      ctx.tabs.activate(existing);
      if (url.includes('#')) existing.navigate(url);
      return;
    }
    const tab = ctx.tabs.active;
    if (tab && isNewTab(tab.url)) tab.navigate(url);
    else ctx.tabs.create({ url });
  }

  print(tab = ctx.tabs.active) {
    if (!tab) return;
    if (!/^(https?|file|shark):/i.test(tab.url) || isNewTab(tab.url)) {
      this.toast(t('print.notReady'), 'print');
      return;
    }
    ctx.print.open(tab);
  }

  toggleDevtools() {
    const tab = ctx.tabs.active;
    if (!tab?.ready) return;
    if (tab.call('isDevToolsOpened')) tab.call('closeDevTools');
    else tab.call('openDevTools');
  }

  async newTorIdentity() {
    const ok = await ctx.api.invoke('tor:newIdentity').catch(() => false);
    this.toast(t(ok ? 'tor.newIdentityDone' : 'tor.newIdentityFailed'), 'onion');
    if (ok) for (const tab of ctx.tabs.tabs) if (/^https?:/.test(tab.url)) tab.reload();
  }

  zoom(dir) {
    const tab = ctx.tabs.active;
    if (!tab) return;
    if (dir === 0) {
      tab.setZoom(1);
    } else {
      const current = tab.zoom || 1;
      const idx = ZOOM_STEPS.findIndex((z) => z >= current - 0.001);
      const base = idx < 0 ? ZOOM_STEPS.length - 1 : idx;
      const next = dir > 0
        ? ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, ZOOM_STEPS[base] > current + 0.001 ? base : base + 1)]
        : ZOOM_STEPS[Math.max(0, base - 1)];
      tab.setZoom(next);
    }
  }

  /* ---------- Shields ---------- */
  openShields() {
    const tab = ctx.tabs.active;
    if (!tab) return;
    const el = this.openPopup('shields-popup', $('btn-shields'), '<div class="sh-head"></div>', { width: 330 });
    if (el) this.fillShields(tab);
  }

  async fillShields(tab) {
    const el = this.popup;
    if (!el || el.id !== 'shields-popup') return;
    const web = /^https?:/i.test(tab.url);
    if (!web) {
      el.innerHTML = `<div class="sh-head"><div class="sh-host">${icon('shieldCheck')}${esc(t('shields.title'))}</div></div><div class="sh-note">${esc(t('shields.internalPage'))}</div><div class="sh-foot"><button class="menu-item" data-act="settings">${icon('settings')}<span class="label">${esc(t('shields.settings'))}</span></button></div>`;
      el.querySelector('[data-act="settings"]').addEventListener('click', () => { this.closePopups(); this.openInternal('shark://settings/#shields'); });
      return;
    }
    const info = await ctx.api.invoke('shields:info', tab.wcId, tab.url).catch(() => null);
    if (!info || this.popup !== el) return;
    const s = ctx.settings.shields;
    const fav = tab.favicon ? `<img src="${esc(tab.favicon)}" alt="">` : icon('globe');
    const row = (on, label) => `<div class="sh-row${on ? '' : ' off'}">${icon(on ? 'check' : 'minus')}<span>${esc(label)}</span></div>`;
    el.innerHTML = `
      <div class="sh-head">
        <div class="sh-host">${fav}<span>${esc(info.host)}</span></div>
        <div class="sh-toggle-row">
          <div class="sh-state">${t(info.up ? 'shields.up' : 'shields.down').replace(/\*(.+?)\*/g, '<b>$1</b>')}</div>
          <label class="switch"><input type="checkbox" id="sh-toggle" ${info.up ? 'checked' : ''}></label>
        </div>
      </div>
      ${info.up ? `
      <div class="sh-count"><span class="num">${formatNumber(info.blocked)}</span><span class="lbl">${esc(tn('shields.blockedOnPage', info.blocked))}</span></div>
      ${info.hosts.length ? `<div class="sh-list">${info.hosts.slice(0, 30).map((h) => `<div><span>${esc(h.host)}</span><span>${h.count}</span></div>`).join('')}</div>` : ''}
      <div class="sh-rows">
        ${row(s.adblock !== 'off' && info.ready, s.adblock === 'aggressive' ? t('shields.rowAggressive') : t('shields.rowTrackers'))}
        ${row(s.httpsOnly, t('shields.rowHttps'))}
        ${row(s.cookies !== 'allow', t(s.cookies === 'block' ? 'shields.rowCookiesBlock' : 'shields.rowCookies'))}
        ${row(s.sendGPC, t('shields.rowGpc'))}
      </div>` : `<div class="sh-note">${esc(t('shields.downNote'))}</div>`}
      <div class="sh-foot"><button class="menu-item" data-act="settings">${icon('settings')}<span class="label">${esc(t('shields.settings'))}</span></button></div>`;
    el.querySelector('#sh-toggle').addEventListener('change', async (e) => {
      const up = e.target.checked;
      await ctx.api.invoke('shields:setSite', info.host, up);
      if (up) ctx.shieldsDown.delete(info.host);
      else ctx.shieldsDown.add(info.host);
      tab.reload();
      setTimeout(() => this.fillShields(tab), 250);
      this.renderShieldsButton(tab);
    });
    el.querySelector('[data-act="settings"]').addEventListener('click', () => { this.closePopups(); this.openInternal('shark://settings/#shields'); });
  }

  /* ---------- Volume booster (main/volume.js does the audio) ---------- */
  renderVolumeButton(tab) {
    const btn = $('btn-volume');
    const level = tab?.volume ?? 1;
    const name = level === 0 ? 'volumeOff' : level > 1 ? 'volumeBoost' : level < 1 ? 'volumeLow' : 'volume';
    if (btn.dataset.icon !== name) {
      btn.dataset.icon = name;
      btn.querySelector('svg')?.remove();
      btn.insertAdjacentHTML('afterbegin', icon(name));
    }
    const pct = Math.round(level * 100);
    const badge = btn.querySelector('.vol-badge');
    if (badge.hidden !== (pct === 100)) badge.hidden = pct === 100;
    if (badge.textContent !== String(pct)) badge.textContent = String(pct);
    btn.classList.toggle('boosted', level > 1);
    btn.classList.toggle('lowered', level < 1);
    btn.title = pct === 100 ? t('tooltip.volume') : `${t('tooltip.volume')} · ${pct}%`;
  }

  /** Sets a tab's level (1 = 100%). Requests go out one at a time; the newest value wins. */
  setTabVolume(tab, level) {
    if (!tab) return;
    const value = Math.round(Math.min(VOLUME_MAX / 100, Math.max(0, level)) * 100) / 100;
    const changed = value !== tab.volume;
    tab.volume = value;
    if (tab === ctx.tabs.active) {
      this.renderVolumeButton(tab);
      if (changed) {
        const btn = $('btn-volume');
        btn.classList.remove('bump');
        void btn.offsetWidth;
        btn.classList.add('bump');
      }
    }
    if (!tab.wcId || !isWebPage(tab.url)) return;
    tab.volumePending = value;
    if (tab.volumeBusy) return;
    tab.volumeBusy = true;
    (async () => {
      while (tab.volumePending != null) {
        const v = tab.volumePending;
        tab.volumePending = null;
        const status = await ctx.api.invoke('tab:volume', tab.wcId, v).catch(() => null);
        if (tab === ctx.tabs.active) this.renderVolumeStatus(tab, status);
      }
      tab.volumeBusy = false;
    })();
  }

  openVolume() {
    const tab = ctx.tabs.active;
    if (!tab) return;
    const el = this.openPopup('volume-popup', $('btn-volume'), '', { width: 316 });
    if (!el) return;
    const web = isWebPage(tab.url) && tab.wcId;
    const pct = Math.round(tab.volume * 100);
    const fav = tab.favicon ? `<img src="${esc(tab.favicon)}" alt="">` : icon('globe');
    el.innerHTML = `
      <div class="vb-head">
        <span class="vb-icon">${icon('volumeBoost')}</span>
        <div class="vb-titles"><b>${esc(t('volume.title'))}</b><span>${esc(t('volume.thisTab'))}</span></div>
        ${web ? `<div class="vb-site" title="${esc(tab.url)}">${fav}<span>${esc(hostOf(tab.url) || tab.url)}</span></div>` : ''}
      </div>
      <div class="vb-body">
        <div class="vb-value"><span class="num">${pct}</span><span class="pct">%</span></div>
        <div class="vb-slider">
          <input type="range" min="0" max="${VOLUME_MAX}" step="5" value="${pct}" aria-label="${esc(t('volume.title'))}" ${web ? '' : 'disabled'}>
          <i class="vb-tick" aria-hidden="true"></i>
        </div>
        <div class="vb-scale" aria-hidden="true"><span>0%</span><span class="mid">100%</span><span>${VOLUME_MAX}%</span></div>
        <div class="vb-presets">${VOLUME_PRESETS.map((p) => `<button type="button" data-v="${p}" ${web ? '' : 'disabled'}>${p}%</button>`).join('')}</div>
      </div>
      <div class="vb-status" role="status"></div>
      <div class="vb-foot"><button class="menu-item" data-act="reset" ${web ? '' : 'disabled'}>${icon('reload')}<span class="label">${esc(t('volume.reset'))}</span></button></div>`;
    const input = el.querySelector('input[type="range"]');
    const num = el.querySelector('.vb-value .num');
    const paint = (v, pop = false) => {
      input.value = String(v);
      el.style.setProperty('--p', `${(v / VOLUME_MAX) * 100}%`);
      el.classList.toggle('boost', v > 100);
      el.classList.toggle('cut', v < 100);
      if (num.textContent !== String(v)) num.textContent = String(v);
      if (pop) {
        num.classList.remove('pop');
        void num.offsetWidth;
        num.classList.add('pop');
      }
      for (const b of el.querySelectorAll('.vb-presets [data-v]')) b.classList.toggle('on', Number(b.dataset.v) === v);
    };
    this.volumePaint = (v) => paint(v, true);
    paint(pct);
    input.addEventListener('input', () => {
      const v = Number(input.value);
      paint(v);
      this.setTabVolume(tab, v / 100);
    });
    el.querySelector('.vb-presets').addEventListener('click', (e) => {
      const b = e.target.closest('[data-v]');
      if (!b) return;
      paint(Number(b.dataset.v), true);
      this.setTabVolume(tab, Number(b.dataset.v) / 100);
    });
    el.querySelector('[data-act="reset"]').addEventListener('click', () => {
      paint(100, true);
      this.setTabVolume(tab, 1);
    });
    this.renderVolumeStatus(tab, null);
    if (web) {
      ctx.api.invoke('tab:volume', tab.wcId, null).then((s) => this.renderVolumeStatus(tab, s)).catch(() => {});
      setTimeout(() => input.focus(), 30);
    }
  }

  renderVolumeStatus(tab, s) {
    const el = this.popup;
    if (!el || el.id !== 'volume-popup' || tab !== ctx.tabs.active) return;
    let kind = '';
    let ic = 'info';
    let text;
    if (!isWebPage(tab.url) || !tab.wcId) text = t('volume.webOnly');
    else if (!s) text = t('volume.hint');
    else if (s.skipped && !s.boosted && s.skipped >= s.media) { // nothing on the page can be routed
      kind = 'warn';
      ic = 'warning';
      text = t('volume.blocked');
    } else if (s.level !== 1 && s.boosted) {
      kind = 'ok';
      ic = 'check';
      text = t('volume.active');
    } else if (!s.media) text = t('volume.noMedia');
    else text = t('volume.hint');
    const box = el.querySelector('.vb-status');
    const key = `${kind}|${text}`;
    if (box.dataset.key === key) return;
    box.dataset.key = key;
    box.className = `vb-status ${kind}`;
    box.innerHTML = `${icon(ic)}<span>${esc(text)}</span>`;
  }

  /* ---------- Close confirmation (asked by main/windows.js) ---------- */
  confirmClose({ count = 0, quit = false, canRestore = true, closesApp = true } = {}) {
    const existing = $('close-dialog');
    if (existing) {
      const box = existing.querySelector('.cd-box');
      box.classList.remove('nudge');
      void box.offsetWidth;
      box.classList.add('nudge');
      existing.querySelector('.cd-option')?.focus();
      return;
    }
    this.closePopups();
    ctx.omnibox?.close?.();
    const scrim = document.createElement('div');
    scrim.id = 'close-dialog';
    const option = (choice, ic, title, desc, primary) => `
      <button type="button" class="cd-option${primary ? ' primary' : ''}" data-choice="${choice}">
        <span class="cd-ic">${icon(ic)}</span>
        <span class="cd-text"><b>${esc(title)}</b><span>${esc(desc)}</span></span>
        ${icon('chevronRight', 'icon cd-go')}
      </button>`;
    scrim.innerHTML = `
      <div class="cd-box" role="alertdialog" aria-modal="true" aria-labelledby="cd-title" aria-describedby="cd-sub">
        <div class="cd-art" aria-hidden="true"><i></i><i></i><i></i><span class="cd-count">${count > 99 ? '99+' : count}</span></div>
        <h2 id="cd-title">${esc(t(closesApp ? 'closeDialog.title' : 'closeDialog.titleWindow', { n: count }))}</h2>
        <p id="cd-sub">${esc(t(canRestore ? 'closeDialog.sub' : 'closeDialog.subPrivate'))}</p>
        <div class="cd-options">
          ${canRestore ? option('restore', 'history', t('closeDialog.restore'), t(closesApp ? 'closeDialog.restoreDesc' : 'closeDialog.restoreDescWindow'), true) : ''}
          ${option('close', 'close', t('closeDialog.close'), t(canRestore ? 'closeDialog.closeDesc' : 'closeDialog.closeDescPrivate'), !canRestore)}
        </div>
        <div class="cd-foot">
          <label class="cd-remember"><span class="check"><input type="checkbox" id="cd-remember"><i>${icon('check')}</i></span><span>${esc(t('closeDialog.remember'))}</span></label>
          <button type="button" class="btn" data-choice="cancel">${esc(t('common.cancel'))}</button>
        </div>
      </div>`;
    this.app.appendChild(scrim);
    const focusables = () => [...scrim.querySelectorAll('button, input')];
    let done = false;
    const finish = async (choice) => {
      if (done) return;
      done = true;
      const remember = scrim.querySelector('#cd-remember').checked;
      scrim.classList.add('out');
      setTimeout(() => scrim.remove(), 200);
      if (choice === 'cancel') {
        setTimeout(() => ctx.tabs.active?.webview?.focus(), 0);
        return;
      }
      if (choice === 'restore') await ctx.tabs.persistNow().catch(() => {});
      ctx.api.invoke('win:closeChoice', { choice, remember, quit }).catch(() => {});
    };
    scrim.addEventListener('click', (e) => {
      const b = e.target.closest('[data-choice]');
      if (b) finish(b.dataset.choice);
      else if (e.target === scrim) finish('cancel');
    });
    scrim.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish('cancel');
      } else if (e.key === 'Tab') {
        const list = focusables();
        const i = list.indexOf(document.activeElement);
        const next = e.shiftKey ? (i <= 0 ? list.length - 1 : i - 1) : (i + 1) % list.length;
        e.preventDefault();
        list[next].focus();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const opts = [...scrim.querySelectorAll('.cd-option')];
        const i = opts.indexOf(document.activeElement);
        if (i < 0) return;
        e.preventDefault();
        opts[(i + (e.key === 'ArrowDown' ? 1 : opts.length - 1)) % opts.length].focus();
      }
    });
    scrim.querySelector('.cd-option')?.focus();
  }

  /* ---------- Downloads ---------- */
  onDownloads(list) {
    ctx.downloadsUI.onUpdate(list);
  }

  openDownloads() {
    ctx.downloadsUI.open();
  }

  /* ---------- Bookmarks ---------- */
  async toggleBookmark() {
    const tab = ctx.tabs.active;
    if (!tab || isNewTab(tab.url)) return;
    const existing = ctx.bookmarks.find((b) => b.url === tab.url);
    if (existing) {
      await ctx.api.invoke('bookmarks:remove', existing.id);
      this.toast(t('bookmarks.removed'), 'bookmark');
    } else {
      const item = await ctx.api.invoke('bookmarks:add', { url: tab.url, title: tab.displayTitle(), folder: 'bar' });
      this.toast(t('bookmarks.added'), 'star', {
        label: t('common.undo'),
        run: () => ctx.api.invoke('bookmarks:remove', item.id),
      });
    }
  }

  onBookmarks(list) {
    ctx.bookmarks = list;
    const tab = ctx.tabs.active;
    if (tab) ctx.omnibox.renderStar(tab);
    this.renderBookmarksBar();
  }

  async bookmarkAllTabs() {
    const tabs = ctx.tabs.tabs.filter((tb) => /^https?:/i.test(tb.url));
    if (!tabs.length) return;
    const stamp = new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    const label = t('bookmarks.allTabsGroup', { date: stamp });
    const added = await ctx.api.invoke('bookmarks:addMany', tabs.map((tb) => ({
      url: tb.url,
      title: tb.displayTitle(),
      group: tb.group ? ctx.tabs.groupLabel(ctx.tabs.groups.get(tb.group)) : label,
    }))).catch(() => 0);
    this.toast(tn('bookmarks.addedMany', added), 'star', { label: t('bookmarks.open'), run: () => this.openInternal('shark://bookmarks/') });
  }

  openBookmark(url, e = {}) {
    if (!url) return;
    if (e.ctrlKey || e.metaKey || e.button === 1) ctx.tabs.create({ url }, { activate: Boolean(e.shiftKey) });
    else if (e.shiftKey) ctx.api.invoke('win:new', ctx.kind, [url]);
    else if (ctx.tabs.active) ctx.tabs.active.navigate(url);
    else ctx.tabs.create({ url });
  }

  bindBookmarksBar() {
    const bar = $('bookmarks-bar');
    bar.addEventListener('click', (e) => {
      const item = e.target.closest('.bm-item');
      if (!item) return;
      item.classList.remove('press');
      void item.offsetWidth;
      item.classList.add('press');
      this.openBookmark(item.dataset.url, e);
    });
    bar.addEventListener('mousedown', (e) => {
      if (e.button === 1) e.preventDefault();
    });
    bar.addEventListener('auxclick', (e) => {
      if (e.button !== 1) return;
      const item = e.target.closest('.bm-item');
      if (item) this.openBookmark(item.dataset.url, e);
    });
    bar.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const item = e.target.closest('.bm-item');
      this.bookmarkMenu(item, item ? ctx.bookmarks.find((b) => b.id === item.dataset.id) : null);
    });
    // Drag a bookmark to reorder the bar.
    bar.addEventListener('dragstart', (e) => {
      const item = e.target.closest('.bm-item');
      if (!item) return;
      this.bmDrag = item.dataset.id;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/uri-list', item.dataset.url);
      e.dataTransfer.setData('text/plain', item.dataset.url);
      requestAnimationFrame(() => item.classList.add('dragging'));
    });
    bar.addEventListener('dragend', () => {
      this.bmDrag = null;
      for (const el of bar.querySelectorAll('.dragging, .drop-before, .drop-after')) el.classList.remove('dragging', 'drop-before', 'drop-after');
    });
    bar.addEventListener('dragover', (e) => {
      if (!this.bmDrag) return;
      e.preventDefault();
      for (const el of bar.querySelectorAll('.drop-before, .drop-after')) el.classList.remove('drop-before', 'drop-after');
      const item = e.target.closest('.bm-item');
      if (!item || item.dataset.id === this.bmDrag) return;
      const r = item.getBoundingClientRect();
      item.classList.add(e.clientX < r.left + r.width / 2 ? 'drop-before' : 'drop-after');
    });
    bar.addEventListener('drop', (e) => {
      if (!this.bmDrag) return;
      e.preventDefault();
      const item = e.target.closest('.bm-item');
      if (!item || item.dataset.id === this.bmDrag) return;
      const all = ctx.bookmarks;
      const after = item.classList.contains('drop-after');
      const from = all.findIndex((b) => b.id === this.bmDrag);
      let to = all.findIndex((b) => b.id === item.dataset.id) + (after ? 1 : 0);
      if (from < to) to -= 1;
      ctx.api.invoke('bookmarks:move', this.bmDrag, to);
    });
  }

  bookmarkMenu(itemEl, b) {
    const it = (act, ic, label, extra = '') => `<button class="menu-item ${extra}" data-act="${act}">${icon(ic)}<span class="label">${esc(label)}</span></button>`;
    const sep = '<div class="menu-sep"></div>';
    const tab = ctx.tabs.active;
    const canAdd = tab && /^https?:/i.test(tab.url) && !ctx.bookmarks.some((x) => x.url === tab.url);
    const html = b ? `
      ${it('open', 'globe', t('bookmarks.openHere'))}
      ${it('newTab', 'plus', t('ctx.openLinkNewTab'))}
      ${it('newWindow', 'window', t('ctx.openLinkWindow'))}
      ${ctx.kind !== 'tor' ? it('private', 'private', t('ctx.openLinkPrivate')) : ''}
      ${sep}
      ${it('edit', 'edit', t('common.edit'))}
      ${it('copy', 'link', t('ctx.copyLink'))}
      ${it('delete', 'trash', t('common.remove'))}
      ${sep}
      ${canAdd ? it('add', 'star', t('bookmarks.addThisPage')) : ''}
      ${it('hide', 'close', t('bookmarks.hideBar'))}
      ${it('manage', 'bookmark', t('menu.bookmarks'))}` : `
      ${canAdd ? it('add', 'star', t('bookmarks.addThisPage')) : ''}
      ${it('hide', 'close', t('bookmarks.hideBar'))}
      ${it('manage', 'bookmark', t('menu.bookmarks'))}`;
    const anchor = itemEl || $('bookmarks-bar');
    const el = this.openPopup('bm-menu', anchor, html, { align: 'left', width: 250 });
    if (!el) return;
    el.addEventListener('click', async (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (!act) return;
      if (act === 'edit') {
        this.editBookmark(anchor, b);
        return;
      }
      this.closePopups();
      if (act === 'open') this.openBookmark(b.url);
      if (act === 'newTab') ctx.tabs.create({ url: b.url });
      if (act === 'newWindow') ctx.api.invoke('win:new', ctx.kind === 'tor' ? 'tor' : 'normal', [b.url]);
      if (act === 'private') ctx.api.invoke('win:new', 'private', [b.url]);
      if (act === 'copy') navigator.clipboard.writeText(b.url).then(() => this.toast(t('common.copied'), 'link')).catch(() => {});
      if (act === 'delete') {
        await ctx.api.invoke('bookmarks:remove', b.id);
        this.toast(t('bookmarks.removed'), 'bookmark', { label: t('common.undo'), run: () => ctx.api.invoke('bookmarks:add', { url: b.url, title: b.title, folder: b.folder }) });
      }
      if (act === 'add') this.toggleBookmark();
      if (act === 'hide') ctx.api.invoke('settings:set', 'bookmarksBar', 'never');
      if (act === 'manage') this.openInternal('shark://bookmarks/');
    });
  }

  editBookmark(anchor, b) {
    this.closePopups();
    const el = this.openPopup('bm-edit', anchor, `
      <form class="bm-edit">
        <div class="bm-edit-title">${icon('edit', 'icon icon-s')}${esc(t('bookmarks.editTitle'))}</div>
        <label><span>${esc(t('bookmarks.name'))}</span><input name="title" maxlength="200" spellcheck="false" value="${esc(b.title)}"></label>
        <label><span>${esc(t('bookmarks.url'))}</span><input name="url" spellcheck="false" value="${esc(b.url)}"></label>
        <div class="bm-edit-actions"><button type="button" class="btn" data-act="cancel">${esc(t('common.cancel'))}</button><button class="btn primary">${esc(t('common.save'))}</button></div>
      </form>`, { align: 'left', width: 300 });
    if (!el) return;
    const form = el.querySelector('form');
    const title = form.elements.title;
    setTimeout(() => { title.focus(); title.select(); }, 30);
    form.querySelector('[data-act="cancel"]').addEventListener('click', () => this.closePopups());
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const url = form.elements.url.value.trim();
      if (!/^(https?|file|shark):/i.test(url)) {
        form.elements.url.classList.add('invalid');
        form.elements.url.focus();
        return;
      }
      await ctx.api.invoke('bookmarks:update', b.id, { title: title.value.trim() || url, url });
      this.closePopups();
    });
  }

  async renderBookmarksBar() {
    const bar = $('bookmarks-bar');
    const mode = ctx.settings.bookmarksBar;
    const tab = ctx.tabs?.active;
    const show = mode === 'always' || (mode === 'ntp' && tab && isNewTab(tab.url));
    if (bar.hidden !== !show) {
      bar.hidden = !show;
      ctx.tabs?.layout();
    }
    if (!show) return;
    const items = ctx.bookmarks.filter((b) => b.folder === 'bar');
    // The language is part of the key: the empty-bar hint and tooltips are translated.
    const key = JSON.stringify([ctx.settings.language, items.map((b) => [b.id, b.title, b.url])]);
    if (bar.dataset.key === key) return;
    const first = !bar.dataset.key;
    bar.dataset.key = key;
    if (!items.length) {
      bar.innerHTML = `<span class="bm-empty">${icon('star', 'icon icon-s')}${esc(t('bookmarks.barEmpty'))}</span>`;
      return;
    }
    const icons = await ctx.api.invoke('favicons:get', items.map((b) => b.url)).catch(() => ({}));
    if (bar.dataset.key !== key) return;
    this.bmIcons = icons;
    bar.classList.toggle('animate', first);
    bar.innerHTML = items.map((b, i) => {
      const img = icons[b.url] ? `<img src="${esc(icons[b.url])}" alt="" draggable="false">` : letterTile(hostOf(b.url) || b.title);
      return `<button class="bm-item" draggable="true" data-id="${esc(b.id)}" data-url="${esc(b.url)}" title="${esc(`${b.title}\n${b.url}`)}" style="--i:${Math.min(i, 16)}">${img}<span>${esc(b.title)}</span></button>`;
    }).join('') + `<button class="icon-btn small bm-overflow" hidden title="${esc(t('bookmarks.more'))}">${icon('chevronDown')}</button>`;
    this.layoutBookmarks();
  }

  layoutBookmarks() {
    const bar = $('bookmarks-bar');
    const overflowBtn = bar.querySelector('.bm-overflow');
    if (!overflowBtn) return;
    const limit = bar.clientWidth - 44;
    const hidden = [];
    for (const item of bar.querySelectorAll('.bm-item')) {
      item.hidden = false;
      if (item.offsetLeft + item.offsetWidth > limit) {
        item.hidden = true;
        hidden.push(item.dataset.id);
      }
    }
    overflowBtn.hidden = !hidden.length;
    overflowBtn.onclick = () => {
      const html = hidden.map((id) => {
        const b = ctx.bookmarks.find((x) => x.id === id);
        if (!b) return '';
        const img = this.bmIcons?.[b.url] ? `<img class="icon" src="${esc(this.bmIcons[b.url])}" alt="">` : icon('globe');
        return `<button class="menu-item" data-url="${esc(b.url)}" title="${esc(b.url)}">${img}<span class="label">${esc(b.title)}</span></button>`;
      }).join('');
      const el = this.openPopup('bm-overflow', overflowBtn, html, { width: 280 });
      if (el) {
        el.addEventListener('click', (e) => {
          const btn = e.target.closest('[data-url]');
          if (!btn) return;
          this.closePopups();
          this.openBookmark(btn.dataset.url, e);
        });
        el.addEventListener('auxclick', (e) => {
          const btn = e.target.closest('[data-url]');
          if (btn && e.button === 1) this.openBookmark(btn.dataset.url, e);
        });
      }
    };
  }

  /* ================================================================ */
  /* Overlays, status, find, permissions                               */
  /* ================================================================ */

  scheduleOverlay(tab) {
    clearTimeout(this.errorTimer);
    this.errorTimer = setTimeout(() => {
      if (tab === ctx.tabs.active) this.renderOverlay(tab);
    }, 160);
  }

  renderOverlay(tab) {
    const el = $('page-overlay');
    if (!tab.error && !tab.crashed) {
      el.hidden = true;
      el.innerHTML = '';
      return;
    }
    let ic = 'warning';
    let title = t('error.generic');
    let text = t('error.genericText');
    const code = tab.error?.code;
    if (tab.crashed) {
      ic = 'frown';
      title = t('error.crashed');
      text = t('error.crashedText');
    } else if (code === -106) {
      ic = 'wifiOff';
      title = t('error.offline');
      text = t('error.offlineText');
    } else if (ctx.kind === 'tor' && (code === -130 || code === -15 || code === -102) && this.torStatus?.state !== 'ready') {
      ic = 'onion';
      title = t('error.torNotReady');
      text = t('error.torNotReadyText');
    } else if (code === -105 || code === -137) {
      ic = 'globe';
      title = t('error.unreachable');
      text = t('error.dnsText', { host: hostOf(tab.error.url) });
    } else if ((code <= -200 && code > -300) || code === -501) {
      ic = 'lock';
      title = t('error.cert');
      text = t('error.certText', { host: hostOf(tab.error.url) });
    } else if ([-100, -101, -102, -104, -109, -118, -324].includes(code)) {
      ic = 'globe';
      title = t('error.unreachable');
      text = t('error.refusedText', { host: hostOf(tab.error.url) });
    } else if (code === -310) {
      title = t('error.redirects');
      text = t('error.redirectsText');
    } else if (code === -20 || code === -27) {
      ic = 'shield';
      title = t('error.blocked');
      text = t('error.blockedText');
    }
    const detail = tab.error ? `${esc(tab.error.url || '')}<br>${esc(tab.error.desc || '')} (${code})` : '';
    el.innerHTML = `<div class="overlay-card">
      <div class="big-icon">${icon(ic)}</div>
      <h1>${esc(title)}</h1>
      <p>${esc(text)}</p>
      ${detail ? `<div class="code">${detail}</div>` : ''}
      <div class="actions"><button class="btn primary" data-act="retry">${icon('reload', 'icon icon-s')}${esc(t('common.retry'))}</button></div>
    </div>`;
    el.hidden = false;
    el.querySelector('[data-act="retry"]').addEventListener('click', () => {
      const url = tab.error?.url || tab.url;
      tab.error = null;
      tab.crashed && (tab.crashed = false);
      el.hidden = true;
      tab.navigate(url);
    });
  }

  showStatus(url) {
    const el = $('status-bubble');
    clearTimeout(this.hoverTimer);
    if (!url) {
      this.hoverTimer = setTimeout(() => el.classList.remove('show'), 150);
      return;
    }
    let text = url;
    try {
      const u = new URL(url);
      if (u.protocol === 'https:') text = url.slice(8);
    } catch { /* keep raw */ }
    el.textContent = decodeURI(text).slice(0, 300);
    el.classList.add('show');
  }

  bindFind() {
    const input = $('find-input');
    input.addEventListener('input', () => {
      clearTimeout(this.findTimer);
      this.findTimer = setTimeout(() => this.find(true), 60);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.find(false, !e.shiftKey);
      }
      if (e.key === 'Escape') this.hideFind();
    });
    $('find-next').addEventListener('click', () => this.find(false, true));
    $('find-prev').addEventListener('click', () => this.find(false, false));
    $('find-close').addEventListener('click', () => this.hideFind());
  }

  showFind() {
    const bar = $('findbar');
    const tab = ctx.tabs.active;
    bar.hidden = false;
    const input = $('find-input');
    if (tab?.findText) input.value = tab.findText;
    input.focus();
    input.select();
    if (input.value) this.find(true);
  }

  hideFind(focusPage = true) {
    const bar = $('findbar');
    if (bar.hidden) return;
    bar.hidden = true;
    const tab = ctx.tabs.active;
    tab?.call('stopFindInPage', 'keepSelection');
    if (focusPage) tab?.webview?.focus();
  }

  find(isNew, forward = true) {
    const tab = ctx.tabs.active;
    const text = $('find-input').value;
    if (!tab) return;
    tab.findText = text;
    if (!text) {
      tab.call('stopFindInPage', 'clearSelection');
      $('find-count').textContent = '';
      $('findbar').classList.remove('nomatch');
      return;
    }
    tab.call('findInPage', text, { forward, findNext: isNew });
  }

  onFound(result) {
    if (!result || $('findbar').hidden) return;
    const { activeMatchOrdinal = 0, matches = 0 } = result;
    $('find-count').textContent = `${matches ? activeMatchOrdinal : 0}/${matches}`;
    $('findbar').classList.toggle('nomatch', matches === 0);
  }

  onPermissionRequest(req) {
    this.permissionQueue.push(req);
    this.renderPermission();
  }

  renderPermission() {
    const bar = $('permission-bar');
    const tab = ctx.tabs.active;
    const panel = ctx.claude?.isOpen ? ctx.claude.panelId : null; // claude.ai can ask too, e.g. for the microphone
    const req = this.permissionQueue.find((p) => (tab && p.tabId === tab.wcId) || (panel && p.tabId === panel));
    if (!req) {
      bar.hidden = true;
      return;
    }
    const iconsFor = { camera: 'camera', microphone: 'mic', geolocation: 'location', notifications: 'bell' };
    const what = req.perms.map((p) => t(`permission.${p}`)).join(', ');
    bar.innerHTML = `
      <div class="title"><span class="perm-icons">${req.perms.map((p) => icon(iconsFor[p] || 'info')).join('')}</span>
        <span>${t('permission.wantsHtml', { origin: `<b>${esc(req.origin.replace(/^https:\/\//, ''))}</b>`, what: esc(what) })}</span></div>
      <div class="row">
        <label><input type="checkbox" id="perm-remember" ${ctx.kind === 'normal' ? 'checked' : ''}>${esc(t('permission.remember'))}</label>
        <button class="btn" data-allow="0">${esc(t('permission.block'))}</button>
        <button class="btn primary" data-allow="1">${esc(t('permission.allow'))}</button>
      </div>`;
    bar.hidden = false;
    bar.querySelectorAll('[data-allow]').forEach((btn) => btn.addEventListener('click', () => {
      const allow = btn.dataset.allow === '1';
      const remember = bar.querySelector('#perm-remember').checked;
      ctx.api.invoke('permission:respond', { id: req.id, allow, remember }).catch(() => {});
      this.permissionQueue = this.permissionQueue.filter((p) => p !== req);
      this.renderPermission();
    }));
  }

  /* ================================================================ */
  /* Window kind, Tor, title bar, fullscreen                           */
  /* ================================================================ */

  renderWindowBadge() {
    const badge = $('window-badge');
    if (ctx.kind === 'normal') {
      badge.hidden = true;
      return;
    }
    badge.hidden = false;
    if (ctx.kind === 'private') {
      badge.innerHTML = `${icon('private')}<span>${esc(t('window.private'))}</span>`;
    } else {
      const ready = this.torStatus?.state === 'ready';
      badge.innerHTML = `${icon('onion')}<span>Tor</span><span class="tor-dot${ready ? ' ready' : ''}"></span>`;
      badge.title = t(ready ? 'tor.connected' : 'tor.connecting');
    }
  }

  onTorStatus(status) {
    this.torStatus = status;
    this.renderWindowBadge();
    this.renderTor();
  }

  renderTor() {
    const el = $('tor-banner');
    if (ctx.kind !== 'tor' || !this.torStatus) {
      el.hidden = true;
      return;
    }
    const s = this.torStatus;
    el.hidden = false;
    el.classList.toggle('ready', s.state === 'ready');
    if (s.state === 'error') {
      const notFound = s.error === 'TOR_NOT_FOUND';
      el.innerHTML = `<div class="row">${icon('warning')}<span>${esc(t('tor.errorTitle'))}</span></div>
        <div class="detail">${esc(notFound ? t('tor.notFound') : `${t('tor.errorText')} ${s.error || ''}`)}</div>
        <div class="actions"><button class="btn" data-act="retry">${esc(t('common.retry'))}</button><button class="btn ghost" data-act="settings">${esc(t('menu.settings'))}</button></div>`;
      el.querySelector('[data-act="retry"]').onclick = () => ctx.api.invoke('tor:restart');
      el.querySelector('[data-act="settings"]').onclick = () => this.openInternal('shark://settings/#tor');
      return;
    }
    const ready = s.state === 'ready';
    el.innerHTML = `<div class="row">${icon(ready ? 'check' : 'onion')}<span>${esc(t(ready ? 'tor.connected' : 'tor.connecting'))}</span></div>
      <div class="detail">${esc(ready ? t('tor.connectedText') : `${s.progress || 0}% · ${s.summary || t('tor.starting')}`)}</div>
      <div class="track"><div style="width:${ready ? 100 : Math.max(4, s.progress || 0)}%"></div></div>`;
  }

  syncTitlebar() {
    if (ctx.platform === 'darwin') return;
    // Resolved inside #app, so private/Tor palettes and the accent tint (color-mix) come out as plain hex.
    const color = resolveColor(ctx.tabs?.vertical ? 'var(--bg-elev)' : 'var(--bg)', '#15171c', this.app);
    const symbolColor = resolveColor('var(--text-2)', '#a9b2c2', this.app);
    ctx.api.invoke('ui:titlebar', { color, symbolColor }).catch(() => {});
  }

  /**
   * A page (say, a video) went into or out of full screen: hide or show everything around it.
   * Electron resizes the window itself, and puts a window that already was in full screen back into
   * it. Don't ask for it here as well: macOS animates the change and queues requests made meanwhile,
   * and a doubled request left the window in full screen after the video was closed.
   */
  setHtmlFullscreen(on) {
    if (this.app.classList.contains('html-fullscreen') === on) return;
    clearTimeout(this.fullscreenTimer);
    if (on) this.fullscreenBefore = this.app.classList.contains('fullscreen');
    if (on && isMac) this.windowFullscreen = true; // the window follows, even if the page leaves before it says so
    this.app.classList.toggle('html-fullscreen', on);
    ctx.tabs?.layout();
    this.releaseFullscreen();
    if (on || !isMac || this.fullscreenBefore) return;
    // Should the window still be in full screen once the animation is over, take it out.
    this.fullscreenTimer = setTimeout(() => {
      if (this.app.classList.contains('fullscreen')) ctx.api.invoke('win:fullscreen', false).catch(() => {});
    }, 1800);
  }

  /**
   * Chromium puts the <webview> into full screen in this document too, and on macOS leaves it there when
   * the page is done: the page then stays on top of everything and covers the tabs and the address bar.
   * Take it out, but only once the window itself is completely back: during the change exitFullscreen()
   * never finishes, and neither does any call after it.
   */
  releaseFullscreen() {
    if (this.windowFullscreen || !document.fullscreenElement || this.app.classList.contains('html-fullscreen')) return;
    document.exitFullscreen().catch(() => {});
  }

  /** The window has finished leaving full screen. */
  onLeftFullscreen() {
    this.windowFullscreen = false;
    this.releaseFullscreen();
  }

  onWinState({ fullscreen = false, maximized = false } = {}) {
    if (fullscreen) this.windowFullscreen = true; // until onLeftFullscreen
    const left = !fullscreen && this.app.classList.contains('fullscreen');
    this.app.classList.toggle('fullscreen', Boolean(fullscreen));
    // Maximized: tabs reach the very top edge of the screen, so they stay clickable there.
    this.app.classList.toggle('maximized', Boolean(maximized) && !fullscreen && !isMac);
    if (left && this.app.classList.contains('html-fullscreen')) {
      // The window left full screen by itself (F11, the green button on macOS): tell the page too.
      this.setHtmlFullscreen(false);
      ctx.tabs?.active?.leaveFullscreen();
    }
    ctx.tabs?.layout();
    this.layoutBookmarks?.();
  }

  renderMenuDot() {
    $('btn-menu').querySelector('.dot').hidden = this.update.status !== 'ready';
  }

  onUpdate(status) {
    const wasReady = this.update.status === 'ready';
    this.update = status;
    this.renderMenuDot();
    // macOS builds without an Apple Developer ID can't update in place: offer the download page.
    if (status.status === 'available' && status.manual && this.lastAnnounced !== status.version) {
      this.lastAnnounced = status.version;
      this.toast(t('update.availableToast', { version: status.version || '' }), 'sparkles', { label: t('settings.update.downloadPage'), run: () => ctx.api.invoke('update:download') }, 9000);
    }
    if (status.status === 'ready' && !wasReady) {
      this.toast(t('update.readyToast', { version: status.version || '' }), 'sparkles', { label: t('update.restart'), run: () => ctx.api.invoke('update:install') });
    }
  }

  /* ================================================================ */
  /* Vertical tabs                                                     */
  /* ================================================================ */

  /** Moves the tab strip between the title bar and the sidebar (Settings > Appearance > Tab position). */
  applyLayout() {
    const a = ctx.settings.appearance;
    const vertical = a.tabLayout === 'vertical';
    this.app.style.setProperty('--side-w', `${a.sidebarWidth}px`);
    this.app.classList.toggle('side-collapsed', vertical && a.sidebarCollapsed);
    $('btn-side').title = t(a.sidebarCollapsed ? 'side.expand' : 'side.collapse');
    if (ctx.tabs.vertical === vertical) return;
    ctx.tabs.vertical = vertical;
    this.app.classList.toggle('vertical', vertical);
    $('side').hidden = !vertical;
    $('side-resizer').hidden = !vertical;
    const wrap = $('tabstrip-wrap');
    if (vertical) {
      $('side-head').prepend($('window-badge'), $('btn-space'), $('btn-tabsearch'));
      $('side-tabs').append(wrap);
    } else {
      $('titlebar').prepend($('window-badge'), $('btn-space'), wrap);
      $('titlebar').append($('btn-tabsearch'));
    }
    ctx.tabs.hoverCard.hide(true);
    this.renderSpaces();
    ctx.tabs.layout();
    ctx.tabs.active?.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    setTimeout(() => {
      this.syncTitlebar();
      this.layoutBookmarks();
      ctx.tabs.layout();
    }, 60);
  }

  toggleVertical() {
    const next = ctx.settings.appearance.tabLayout === 'vertical' ? 'horizontal' : 'vertical';
    ctx.api.invoke('settings:set', 'appearance.tabLayout', next).catch(() => {});
  }

  bindSide() {
    $('btn-side').addEventListener('click', () => ctx.api.invoke('settings:set', 'appearance.sidebarCollapsed', !ctx.settings.appearance.sidebarCollapsed).catch(() => {}));
    this.dragBar($('side-resizer'), {
      move: (e) => {
        this.sideWidth = Math.round(Math.min(420, Math.max(180, e.clientX)));
        this.app.style.setProperty('--side-w', `${this.sideWidth}px`);
      },
      end: () => {
        if (this.sideWidth) ctx.api.invoke('settings:set', 'appearance.sidebarWidth', this.sideWidth).catch(() => {});
      },
    });
  }

  /** Dragging a bar between two areas. Pages must not swallow the pointer meanwhile (#app.resizing). */
  dragBar(el, { move, end }) {
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('button')) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      el.classList.add('dragging');
      this.app.classList.add('resizing');
    });
    el.addEventListener('pointermove', (e) => {
      if (el.classList.contains('dragging')) move(e);
    });
    const stop = () => {
      if (!el.classList.contains('dragging')) return;
      el.classList.remove('dragging');
      this.app.classList.remove('resizing');
      end();
    };
    el.addEventListener('pointerup', stop);
    el.addEventListener('pointercancel', stop);
  }

  /* ================================================================ */
  /* Split view                                                        */
  /* ================================================================ */

  bindSplit() {
    const divider = $('split-divider');
    const setRatio = (ratio) => {
      const pair = ctx.tabs.active?.pair;
      if (!pair) return;
      pair.ratio = Math.min(0.8, Math.max(0.2, Math.abs(ratio - 0.5) < 0.012 ? 0.5 : ratio));
      $('content').style.setProperty('--split', String(pair.ratio));
    };
    this.dragBar(divider, {
      move: (e) => {
        const r = $('content').getBoundingClientRect();
        setRatio((e.clientX - r.left) / r.width);
      },
      end: () => ctx.tabs.persist(),
    });
    divider.addEventListener('dblclick', (e) => {
      if (!e.target.closest('button')) setRatio(0.5);
    });
    divider.addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'swap') ctx.tabs.swapPanes();
      if (act === 'even') setRatio(0.5);
      if (act === 'close') ctx.tabs.unpair(ctx.tabs.active);
      if (act) ctx.tabs.persist();
    });
  }

  /* ================================================================ */
  /* Spaces (see spaces.js)                                            */
  /* ================================================================ */

  renderSpaces() { ctx.spacesUI?.render(); }

  onSpaceChanged(forward) { ctx.spacesUI?.onChanged(forward); }

  openSpaces(anchor) { ctx.spacesUI.open(anchor); }

  editSpace(space, opts) { ctx.spacesUI.edit(space, opts); }

  moveTabToSpace(tab, id) { ctx.spacesUI.moveTab(tab, id); }

  /* ================================================================ */
  /* Toasts                                                            */
  /* ================================================================ */

  toast(text, ic = 'info', action = null, ms = 3800) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.innerHTML = `${icon(ic)}<span>${esc(text)}</span>${action ? `<button>${esc(action.label)}</button>` : ''}`;
    if (action) el.querySelector('button').addEventListener('click', () => { action.run(); dismiss(); });
    $('toasts').appendChild(el);
    const dismiss = () => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 200);
    };
    setTimeout(dismiss, ms);
    return dismiss;
  }

  /* ================================================================ */
  /* Global events & shortcuts                                         */
  /* ================================================================ */

  bindGlobal() {
    document.addEventListener('mousedown', (e) => {
      if (!this.popup) return;
      if (this.popup.contains(e.target) || this.popupAnchor?.contains(e.target)) return;
      this.closePopups();
    }, true);
    window.addEventListener('blur', () => this.closePopups());
    window.addEventListener('resize', () => {
      this.closePopups();
      ctx.omnibox.close();
      this.layoutBookmarks();
      ctx.tabs.layout();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.popup) {
        this.closePopups();
        e.preventDefault();
      }
    });
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => setTimeout(() => this.syncTitlebar(), 50));
  }

  shortcut(action) {
    const tab = ctx.tabs.active;
    const sel = /^selectTab(\d)$/.exec(action);
    if (sel) {
      ctx.tabs.select(Number(sel[1]));
      return;
    }
    const space = /^selectSpace(\d)$/.exec(action);
    if (space) {
      const target = ctx.spaces[Number(space[1]) - 1];
      if (target) ctx.tabs.switchSpace(target.id);
      return;
    }
    switch (action) {
      case 'newTab': ctx.tabs.create({ url: NEWTAB }); break;
      case 'closeTab': if (tab) ctx.tabs.close(tab); break;
      case 'closeWindow': ctx.api.invoke('win:closeWindow'); break;
      case 'reopenTab': ctx.tabs.reopen(); break;
      case 'newWindow': ctx.api.invoke('win:new', 'normal'); break;
      case 'newPrivateWindow': ctx.api.invoke('win:new', 'private'); break;
      case 'newTorWindow': ctx.api.invoke('win:new', 'tor'); break;
      case 'focusOmnibox': ctx.omnibox.focus(); break;
      case 'focusSearch': ctx.omnibox.focus(''); break;
      case 'reload': tab?.reload(); break;
      case 'hardReload': tab?.reload(true); break;
      case 'back': tab?.call('goBack'); break;
      case 'forward': tab?.call('goForward'); break;
      case 'home': this.goHome(); break;
      case 'find': this.showFind(); break;
      case 'findNext': if ($('findbar').hidden) this.showFind(); else this.find(false, true); break;
      case 'findPrev': if (!$('findbar').hidden) this.find(false, false); break;
      case 'openHistory': this.openInternal('shark://history/'); break;
      case 'openDownloads': this.openInternal('shark://downloads/'); break;
      case 'openBookmarks': this.openInternal('shark://bookmarks/'); break;
      case 'openSettings': this.openInternal('shark://settings/'); break;
      case 'clearData': this.openInternal('shark://settings/#privacy'); break;
      case 'bookmarkPage': this.toggleBookmark(); break;
      case 'toggleBookmarksBar': {
        const next = ctx.settings.bookmarksBar === 'always' ? 'never' : 'always';
        ctx.api.invoke('settings:set', 'bookmarksBar', next);
        break;
      }
      case 'zoomIn': this.zoom(1); break;
      case 'zoomOut': this.zoom(-1); break;
      case 'zoomReset': this.zoom(0); break;
      case 'fullscreen': ctx.api.invoke('win:fullscreen'); break;
      case 'devtools': this.toggleDevtools(); break;
      case 'print': this.print(tab); break;
      case 'savePage': if (tab?.wcId) ctx.api.invoke('tab:savePage', tab.wcId); break;
      case 'tabSearch': ctx.tools.tabSearch(); break;
      case 'palette': ctx.palette.open(); break;
      case 'split': ctx.tabs.toggleSplit(); break;
      case 'reader': ctx.reader.toggle(tab); break;
      case 'toggleVerticalTabs': this.toggleVertical(); break;
      case 'screenshot': ctx.tools.screenshot(); break;
      case 'bookmarkAll': this.bookmarkAllTabs(); break;
      case 'openExtensions': if (ctx.kind === 'normal') this.openInternal('shark://extensions/'); break;
      case 'viewSource': if (tab && /^https?:/.test(tab.url)) ctx.tabs.create({ url: `view-source:${tab.url}` }); break;
      case 'nextTab': ctx.tabs.cycle(1); break;
      case 'prevTab': ctx.tabs.cycle(-1); break;
      case 'toggleClaude': ctx.claude.toggle(); break;
      case 'openMenu': this.openMenu(); break;
      case 'openShields': this.openShields(); break;
      default: break;
    }
  }

  /** Accent color, density, motion and which buttons the toolbar shows. */
  applyAppearance() {
    const a = ctx.settings.appearance || {};
    const root = document.documentElement;
    applyRootAppearance(ctx.settings, root);
    root.dataset.density = a.density || 'comfortable';
    root.dataset.tabStyle = a.tabStyle || 'classic';
    const tb = ctx.settings.toolbar || {};
    $('btn-shields').hidden = tb.shields === false;
    $('btn-volume').hidden = tb.volume === false;
    ctx.cookiesUI?.render();
    ctx.downloadsUI?.render();
    ctx.ext?.applyVisibility();
    if (!a.tabHoverCards) ctx.tabs?.hoverCard.hide(true);
    this.applyLayout();
  }

  applySettings(settings, key) {
    ctx.settings = settings;
    this.applyAppearance();
    if (key === 'appearance.density' || key === 'appearance.font' || key === 'appearance.tabStyle') {
      setTimeout(() => {
        this.syncTitlebar();
        ctx.tabs.layout();
        this.layoutBookmarks();
      }, 80);
    }
    $('btn-home').hidden = !settings.showHomeButton;
    $('btn-claude').hidden = ctx.kind === 'tor' || !settings.claude.enabled;
    if (!settings.claude.enabled && ctx.claude?.isOpen) ctx.claude.toggle(false);
    if (key === 'bookmarksBar') {
      $('bookmarks-bar').dataset.key = '';
      this.renderBookmarksBar();
    }
    if (key === 'theme' || key === 'appearance.tint' || key?.startsWith('appearance.accent')) setTimeout(() => this.syncTitlebar(), 80);
    const tab = ctx.tabs.active;
    if (tab) this.refresh(tab, 'all');
    if (ctx.claude) {
      ctx.claude.render();
    }
  }
}
