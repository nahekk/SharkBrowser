// Extensions in the toolbar: the puzzle menu, pinned extension buttons and the
// install confirmation for the Chrome Web Store.
import { ctx } from './ctx.js';
import { icon } from '/shared/icons.js';
import { t } from '/shared/i18n.js';
import { esc, letterTile } from '/shared/util.js';

const $ = (id) => document.getElementById(id);
const STORE = 'https://chromewebstore.google.com/';

export class ExtensionsUI {
  constructor() {
    this.list = [];
    this.state = { activeTabId: -1, actions: [] };
    this.wrap = $('ext-pinned');
    this.btn = $('btn-extensions');
    this.refreshTimer = null;
    this.key = '';
  }

  get enabled() {
    return ctx.kind === 'normal';
  }

  init(list) {
    if (!this.enabled) {
      this.btn.hidden = true;
      this.wrap.hidden = true;
      return;
    }
    this.list = list || [];
    this.btn.addEventListener('click', () => this.openMenu());
    this.wrap.addEventListener('click', (e) => {
      const b = e.target.closest('[data-id]');
      if (b) this.activate(b.dataset.id, b);
    });
    this.wrap.addEventListener('contextmenu', (e) => {
      const b = e.target.closest('[data-id]');
      if (!b) return;
      e.preventDefault();
      this.contextMenu(b.dataset.id);
    });
    ctx.api.on('ext:changed', (next) => {
      this.list = next;
      this.refresh();
    });
    ctx.api.on('ext:actions', () => this.refresh());
    ctx.api.on('ext:installed', ({ name }) => {
      if (!document.hasFocus()) return;
      ctx.ui.toast(t('ext.installedToast', { name }), 'puzzle', { label: t('ext.manage'), run: () => ctx.ui.openInternal('shark://extensions/') }, 5000);
      this.btn.classList.remove('wiggle');
      void this.btn.offsetWidth;
      this.btn.classList.add('wiggle');
    });
    ctx.api.on('ext:confirm', (req) => this.confirm(req));
    ctx.tabs.on((_tab, what) => {
      if (what === 'activated') this.refresh();
    });
    this.applyVisibility();
    this.refresh();
  }

  applyVisibility() {
    if (!this.enabled) return;
    this.btn.hidden = ctx.settings?.toolbar?.extensions === false && !this.list.length ? true : ctx.settings?.toolbar?.extensions === false;
  }

  refresh() {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(async () => {
      this.state = await ctx.api.invoke('ext:state').catch(() => this.state);
      this.renderPinned();
      if (ctx.ui.popup?.id === 'ext-menu') this.fillMenu(ctx.ui.popup);
    }, 40);
  }

  action(id) {
    return this.state.actions?.find((a) => a.id === id) || null;
  }

  /** Per-tab action details (badge, title) fall back to the extension-wide ones. */
  details(id) {
    const a = this.action(id) || {};
    const tabId = ctx.tabs.active?.wcId ?? this.state.activeTabId;
    const tab = a.tabs?.[tabId] || {};
    return { title: tab.title ?? a.title, text: tab.text ?? a.text, color: tab.color ?? a.color, iconModified: tab.iconModified ?? a.iconModified ?? 0, tabId };
  }

  iconHtml(ext) {
    if (!ext.hasAction) return ext.icon ? `<img src="${esc(ext.icon)}" alt="">` : letterTile(ext.name);
    const d = this.details(ext.id);
    const src = `crx://extension-icon/${ext.id}/32/2?tabId=${d.tabId ?? -1}&partition=${encodeURIComponent('persist:shark')}&t=${d.iconModified}`;
    return `<img src="${esc(src)}" alt="" data-fallback>`;
  }

  /** Inline handlers are blocked by the UI's CSP, so broken icons are swapped here. */
  watchIcons(root) {
    for (const img of root.querySelectorAll('img[data-fallback]')) {
      img.removeAttribute('data-fallback');
      img.addEventListener('error', () => {
        const ext = this.list.find((e) => e.id === img.closest('[data-id],[data-run]')?.dataset.id || img.closest('[data-run]')?.dataset.run);
        const span = document.createElement('span');
        span.className = 'ext-fallback';
        if (ext?.icon) {
          const alt = document.createElement('img');
          alt.src = ext.icon;
          alt.alt = '';
          img.replaceWith(alt);
        } else img.replaceWith(span);
      }, { once: true });
    }
  }

  badgeHtml(id) {
    const d = this.details(id);
    if (!d.text) return '';
    const color = Array.isArray(d.color) ? `rgba(${d.color.slice(0, 3).join(',')},${(d.color[3] ?? 255) / 255})` : typeof d.color === 'string' ? d.color : '';
    return `<span class="ext-badge"${color ? ` style="background:${esc(color)}"` : ''}>${esc(String(d.text).slice(0, 4))}</span>`;
  }

  renderPinned() {
    const pinned = this.list.filter((e) => e.pinned && e.enabled);
    const key = JSON.stringify(pinned.map((e) => [e.id, this.details(e.id)]));
    if (key === this.key) return;
    this.key = key;
    this.wrap.hidden = !pinned.length;
    this.wrap.innerHTML = pinned.map((e) => {
      const d = this.details(e.id);
      return `<button class="icon-btn ext-btn" data-id="${esc(e.id)}" title="${esc(d.title || e.name)}">${this.iconHtml(e)}${this.badgeHtml(e.id)}</button>`;
    }).join('');
    this.watchIcons(this.wrap);
  }

  activate(id, anchor) {
    const ext = this.list.find((e) => e.id === id);
    if (!ext) return;
    ctx.ui.closePopups();
    if (!ext.hasAction) {
      if (ext.optionsUrl) ctx.ui.openInternal(ext.optionsUrl);
      return;
    }
    const r = anchor.getBoundingClientRect();
    anchor.classList.add('pressed');
    setTimeout(() => anchor.classList.remove('pressed'), 180);
    ctx.api.invoke('ext:activate', {
      id,
      eventType: 'click',
      tabId: ctx.tabs.active?.wcId ?? -1,
      anchorRect: { x: r.left, y: r.top, width: r.width, height: r.height },
    }).catch(() => {});
  }

  async contextMenu(id) {
    const action = await ctx.api.invoke('ext:contextMenu', id).catch(() => null);
    const ext = this.list.find((e) => e.id === id);
    if (!action || !ext) return;
    if (action === 'homepage') ctx.tabs.create({ url: ext.homepage });
    if (action === 'options' && ext.optionsUrl) ctx.tabs.create({ url: ext.optionsUrl });
    if (action === 'pin' || action === 'unpin') ctx.api.invoke('ext:pin', id, action === 'pin');
    if (action === 'remove') ctx.api.invoke('ext:remove', id);
    if (action === 'manage') ctx.ui.openInternal('shark://extensions/');
  }

  openMenu() {
    if (ctx.tabs.space !== 'default') {
      ctx.ui.toast(t('spaces.extensions'), 'puzzle');
      return;
    }
    const el = ctx.ui.openPopup('ext-menu', this.btn, '', { width: 320 });
    if (!el) return;
    el.classList.add('opening');
    setTimeout(() => el.classList.remove('opening'), 500);
    this.fillMenu(el);
    el.addEventListener('click', (e) => {
      const pin = e.target.closest('[data-pin]');
      if (pin) {
        e.stopPropagation();
        const id = pin.dataset.pin;
        const ext = this.list.find((x) => x.id === id);
        if (ext) {
          ext.pinned = !ext.pinned;
          pin.classList.toggle('on', ext.pinned);
          pin.classList.add('pop');
          ctx.api.invoke('ext:pin', id, ext.pinned);
        }
        return;
      }
      const more = e.target.closest('[data-more]');
      if (more) {
        e.stopPropagation();
        this.contextMenu(more.dataset.more);
        return;
      }
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'manage') {
        ctx.ui.closePopups();
        ctx.ui.openInternal('shark://extensions/');
        return;
      }
      if (act === 'store') {
        ctx.ui.closePopups();
        ctx.ui.openInternal(STORE);
        return;
      }
      const row = e.target.closest('[data-run]');
      if (row) this.activate(row.dataset.run, this.btn);
    });
  }

  fillMenu(el) {
    const enabled = this.list.filter((e) => e.enabled);
    el.innerHTML = `
      <div class="ext-head"><span>${esc(t('ext.title'))}</span></div>
      ${enabled.length ? `<div class="ext-list">${enabled.map((e, i) => `
        <div class="ext-row" data-run="${esc(e.id)}" style="--i:${i}" title="${esc(e.description || e.name)}">
          <span class="ext-icon">${this.iconHtml(e)}${this.badgeHtml(e.id)}</span>
          <span class="ext-name">${esc(e.name)}</span>
          <button class="icon-btn small ext-pin${e.pinned ? ' on' : ''}" data-pin="${esc(e.id)}" title="${esc(t(e.pinned ? 'ext.unpin' : 'ext.pin'))}">${icon('pin')}</button>
          <button class="icon-btn small" data-more="${esc(e.id)}" title="${esc(t('ext.moreActions'))}">${icon('more')}</button>
        </div>`).join('')}</div>` : `
        <div class="ext-empty">
          <div class="ext-empty-art">${icon('puzzle')}</div>
          <div class="ext-empty-title">${esc(t('ext.emptyTitle'))}</div>
          <div class="ext-empty-text">${esc(t('ext.emptyText'))}</div>
        </div>`}
      <div class="menu-sep"></div>
      <button class="menu-item" data-act="store">${icon('store')}<span class="label">${esc(t('ext.getMore'))}</span>${icon('external', 'icon icon-s faint')}</button>
      <button class="menu-item" data-act="manage">${icon('settings')}<span class="label">${esc(t('ext.manage'))}</span></button>`;
    this.watchIcons(el);
  }

  /** Install confirmation for an extension from the Chrome Web Store. */
  confirm(req) {
    const warnings = (req.warnings || []).map((w) => {
      if (w.key === 'ext.perm.someSites') return t(w.more ? 'ext.perm.someSitesMore' : 'ext.perm.someSites', { sites: w.sites, n: w.more });
      return t(w.key);
    });
    const scrim = document.createElement('div');
    scrim.className = 'modal-scrim';
    scrim.innerHTML = `
      <div class="modal ext-confirm" role="dialog" aria-modal="true">
        <div class="ec-head">
          <div class="ec-icon">${req.icon ? `<img src="${esc(req.icon)}" alt="">` : icon('puzzle')}</div>
          <div><h2>${esc(t('ext.confirmTitle', { name: req.name }))}</h2><div class="ec-sub">${esc(t('ext.confirmSub'))}</div></div>
        </div>
        ${warnings.length ? `<div class="ec-perms"><div class="ec-label">${esc(t('ext.canDo'))}</div><ul>${warnings.map((w) => `<li>${icon('check', 'icon icon-s')}${esc(w)}</li>`).join('')}</ul></div>` : `<div class="ec-perms none">${esc(t('ext.noPermissions'))}</div>`}
        <div class="ec-note">${icon('info', 'icon icon-s')}${esc(t('ext.privateNote'))}</div>
        <div class="modal-actions">
          <button class="btn" data-allow="0">${esc(t('common.cancel'))}</button>
          <button class="btn primary" data-allow="1">${icon('plus', 'icon icon-s')}${esc(t('ext.add'))}</button>
        </div>
      </div>`;
    document.getElementById('app').appendChild(scrim);
    requestAnimationFrame(() => scrim.classList.add('in'));
    let done = false;
    const finish = (allow) => {
      if (done) return;
      done = true;
      document.removeEventListener('keydown', onKey, true);
      ctx.api.invoke('ext:confirmRespond', req.reqId, allow).catch(() => {});
      scrim.classList.remove('in');
      scrim.classList.add('out');
      setTimeout(() => scrim.remove(), 200);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        finish(false);
      }
    };
    document.addEventListener('keydown', onKey, true);
    scrim.addEventListener('mousedown', (e) => {
      if (e.target === scrim) finish(false);
    });
    for (const b of scrim.querySelectorAll('[data-allow]')) b.addEventListener('click', () => finish(b.dataset.allow === '1'));
    setTimeout(() => scrim.querySelector('[data-allow="1"]')?.focus(), 60);
  }
}
