// Autofill suggestions under a page's form field, and the "Save password?" prompt.
// Both are drawn here, above the page, so websites never see saved logins (see main/passwords.js).
import { ctx } from './ctx.js';
import { t } from '/shared/i18n.js';
import { icon } from '/shared/icons.js';
import { esc } from '/shared/util.js';

const $ = (id) => document.getElementById(id);

export class Autofill {
  constructor() {
    this.el = $('autofill');
    this.state = null; // { tabId, token, items, field, typed, rect, sel }
    this.el.addEventListener('mousedown', (e) => {
      // Picking on mousedown: the page field must not lose its focus first.
      e.preventDefault();
      const row = e.target.closest('[data-i]');
      if (row) this.pick(Number(row.dataset.i));
    });
    this.el.addEventListener('mousemove', (e) => {
      const row = e.target.closest('[data-i]');
      if (row && this.state) this.select(this.visible().indexOf(Number(row.dataset.i)));
    });
    document.addEventListener('mousedown', (e) => {
      if (this.state && !this.el.contains(e.target)) this.hide();
    }, true);
    window.addEventListener('resize', () => this.hide());
    window.addEventListener('blur', () => setTimeout(() => { if (!document.hasFocus() && !this.pageFocused()) this.hide(); }, 200));

    ctx.api.on('autofill:show', (p) => this.show(p));
    ctx.api.on('autofill:hide', ({ tabId }) => { if (this.state?.tabId === tabId) this.hide(false); });
    ctx.api.on('autofill:key', ({ tabId, key }) => { if (this.state?.tabId === tabId) this.key(key); });
    ctx.api.on('autofill:typed', ({ tabId, text }) => {
      if (this.state?.tabId !== tabId) return;
      this.state.typed = text;
      this.state.sel = -1;
      this.render();
    });
    ctx.api.on('passwords:prompt', (p) => this.onPrompt(p));
    $('omni-key').addEventListener('click', () => this.openPrompt(true));
  }

  pageFocused() {
    return document.activeElement?.tagName === 'WEBVIEW';
  }

  /* ---------------- Suggestions ---------------- */

  show({ tabId, token, rect, field, typed, items }) {
    const tab = ctx.tabs.byWebContents(tabId);
    if (!tab || tab !== ctx.tabs.active || !tab.webview || !Array.isArray(items) || !items.length) return;
    this.state = { tabId, token, items, field, typed: typed || '', rect, sel: -1 };
    this.render();
  }

  /** Indexes of the items to show: logins narrowed to what's typed in a username field. */
  visible() {
    const s = this.state;
    if (!s) return [];
    const q = s.field === 'username' ? s.typed.trim().toLowerCase() : '';
    const idx = s.items.map((it, i) => [it, i]).filter(([it]) => it.type !== 'login' || !q || it.username.toLowerCase().startsWith(q)).map(([, i]) => i);
    return idx.some((i) => s.items[i].type !== 'manage') ? idx : [];
  }

  row(it, i) {
    const s = this.state;
    const sel = this.visible()[s.sel] === i ? ' sel' : '';
    switch (it.type) {
      case 'login':
        return `<div class="af-row${sel}" data-i="${i}"><span class="af-ic">${icon('key')}</span><span class="af-text"><b>${esc(it.username || t('autofill.noUsername'))}</b><small>${it.host ? esc(t('autofill.fromSite', { site: it.host })) : '••••••••'}</small></span></div>`;
      case 'generate':
        return `<div class="af-row${sel}" data-i="${i}"><span class="af-ic accent">${icon('sparkles')}</span><span class="af-text"><b>${esc(t('autofill.useStrong'))}</b><small class="mono">${esc(it.password)}</small></span></div>`;
      case 'address':
        return `<div class="af-row${sel}" data-i="${i}"><span class="af-ic">${icon('location')}</span><span class="af-text"><b>${esc(it.label || '')}</b><small>${esc(it.sub || '')}</small></span></div>`;
      case 'unlock':
        return `<div class="af-row${sel}" data-i="${i}"><span class="af-ic">${icon('lock')}</span><span class="af-text"><b>${esc(t('autofill.unlock'))}</b><small>${esc(t('autofill.unlockSub'))}</small></span></div>`;
      case 'manage':
        return `<div class="af-sep"></div><div class="af-row af-manage${sel}" data-i="${i}"><span class="af-ic">${icon('settings')}</span><span class="af-text"><span>${esc(t(it.what === 'addresses' ? 'autofill.manageAddresses' : 'autofill.managePasswords'))}</span></span></div>`;
      default:
        return '';
    }
  }

  render() {
    const s = this.state;
    const tab = s && ctx.tabs.byWebContents(s.tabId);
    const list = this.visible();
    if (!s || !tab?.webview || !list.length) {
      this.hide();
      return;
    }
    this.el.innerHTML = list.map((i) => this.row(s.items[i], i)).join('');
    this.el.hidden = false;
    const wv = tab.webview.getBoundingClientRect();
    const zoom = tab.zoom || 1;
    const fieldLeft = wv.left + s.rect.x * zoom;
    const fieldTop = wv.top + s.rect.y * zoom;
    const fieldBottom = fieldTop + s.rect.h * zoom;
    const width = Math.max(260, Math.min(420, s.rect.w * zoom));
    this.el.style.width = `${width}px`;
    const h = this.el.offsetHeight;
    const below = fieldBottom + 4 + h <= Math.min(window.innerHeight, wv.bottom) - 4;
    const top = below ? fieldBottom + 4 : Math.max(wv.top + 4, fieldTop - 4 - h);
    this.el.style.left = `${Math.max(wv.left + 4, Math.min(fieldLeft, wv.right - width - 4))}px`;
    this.el.style.top = `${top}px`;
    this.el.classList.toggle('above', !below);
    this.syncState();
  }

  select(n) {
    const s = this.state;
    if (!s) return;
    const len = this.visible().length;
    s.sel = len ? Math.max(-1, Math.min(len - 1, n)) : -1;
    for (const row of this.el.querySelectorAll('[data-i]')) row.classList.toggle('sel', Number(row.dataset.i) === this.visible()[s.sel]);
    this.syncState();
  }

  syncState() {
    const s = this.state;
    if (s) ctx.api.invoke('autofill:state', s.tabId, { open: true, selected: s.sel >= 0 }).catch(() => {});
  }

  key(key) {
    const s = this.state;
    const len = this.visible().length;
    if (key === 'ArrowDown') this.select(s.sel + 1 >= len ? 0 : s.sel + 1);
    else if (key === 'ArrowUp') this.select(s.sel <= 0 ? len - 1 : s.sel - 1);
    else if (key === 'PageDown') this.select(len - 1);
    else if (key === 'PageUp') this.select(0);
    else if (key === 'Enter' && s.sel >= 0) this.pick(this.visible()[s.sel]);
    else if (key === 'Escape' || key === 'Tab') this.hide();
  }

  pick(i) {
    const s = this.state;
    const item = s?.items[i];
    if (!item) return;
    this.hide();
    if (item.type === 'manage' || item.type === 'unlock') {
      ctx.ui.openInternal(item.what === 'addresses' ? 'shark://passwords/#addresses' : 'shark://passwords/');
      return;
    }
    ctx.api.invoke('autofill:pick', s.tabId, s.token, i).catch(() => {});
  }

  hide(tell = true) {
    const s = this.state;
    this.state = null;
    this.el.hidden = true;
    this.el.innerHTML = '';
    if (s && tell) ctx.api.invoke('autofill:state', s.tabId, { open: false, selected: false }).catch(() => {});
  }

  /* ---------------- "Save password?" ---------------- */

  onPrompt(p) {
    const tab = ctx.tabs.byWebContents(p.tabId);
    if (!tab) return;
    tab.passwordPrompt = p;
    if (tab === ctx.tabs.active) {
      this.refreshKey(tab);
      this.openPrompt(false);
    }
  }

  /** The key icon in the address bar: shown while the tab has an unanswered prompt. */
  refreshKey(tab = ctx.tabs.active) {
    $('omni-key').hidden = !tab?.passwordPrompt;
  }

  openPrompt(toggle) {
    const tab = ctx.tabs.active;
    const p = tab?.passwordPrompt;
    if (!p) return;
    if (!toggle && ctx.ui.popup?.id === 'pw-popup') return;
    const host = p.origin.replace(/^https?:\/\//, '');
    const update = p.type === 'update';
    const userField = p.choices
      ? `<select class="input" name="username">${p.choices.map((u) => `<option value="${esc(u)}"${u === p.username ? ' selected' : ''}>${esc(u || t('autofill.noUsername'))}</option>`).join('')}</select>`
      : `<input class="input" name="username" value="${esc(p.username)}" spellcheck="false" autocomplete="off" placeholder="${esc(t('passwords.username'))}">`;
    const el = ctx.ui.openPopup('pw-popup', $('omni-key'), `
      <form class="pw-prompt">
        <div class="pw-head"><span class="pw-ic">${icon('key')}</span><div><b>${esc(t(update ? 'passwords.updateTitle' : 'passwords.saveTitle'))}</b><small>${esc(host)}</small></div></div>
        <label class="pw-field"><span>${esc(t('passwords.username'))}</span>${userField}</label>
        <label class="pw-field"><span>${esc(t('passwords.password'))}</span>
          <span class="pw-pass"><input class="input mono" name="password" type="password" value="${esc(p.password)}" spellcheck="false" autocomplete="off"><button type="button" class="icon-btn small" data-act="reveal" title="${esc(t('passwords.show'))}">${icon('eye')}</button></span>
        </label>
        <div class="pw-actions">
          ${update ? '' : `<button type="button" class="btn ghost" data-act="never">${esc(t('passwords.never'))}</button>`}
          <span class="grow"></span>
          <button type="button" class="btn" data-act="dismiss">${esc(t('passwords.notNow'))}</button>
          <button type="submit" class="btn primary">${esc(t(update ? 'passwords.update' : 'common.save'))}</button>
        </div>
      </form>`, { width: 340 });
    if (!el) return;
    const form = el.querySelector('form');
    form.querySelector('[data-act="reveal"]').addEventListener('click', (e) => {
      const input = form.password;
      input.type = input.type === 'password' ? 'text' : 'password';
      e.currentTarget.innerHTML = icon(input.type === 'password' ? 'eye' : 'eyeOff');
    });
    const respond = async (action) => {
      if (action === 'dismiss') {
        // "Not now" keeps the key icon, so the prompt can be reopened from the address bar.
        ctx.ui.closePopups();
        return;
      }
      tab.passwordPrompt = null;
      this.refreshKey();
      ctx.ui.closePopups();
      const ok = await ctx.api.invoke('passwords:respond', p.tabId, p.token, action, { username: form.username.value, password: form.password.value }).catch(() => false);
      if (ok && action === 'save') ctx.ui.toast(t(update ? 'passwords.updatedToast' : 'passwords.savedToast'), 'key', { label: t('passwords.manage'), run: () => ctx.ui.openInternal('shark://passwords/') });
    };
    form.addEventListener('submit', (e) => { e.preventDefault(); respond('save'); });
    form.querySelector('[data-act="dismiss"]').addEventListener('click', () => respond('dismiss'));
    form.querySelector('[data-act="never"]')?.addEventListener('click', () => respond('never'));
  }

  onActivated(tab) {
    this.hide();
    this.refreshKey(tab);
  }
}
