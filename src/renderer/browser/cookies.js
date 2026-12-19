// Cookie button in the toolbar: look at, edit, export and import the cookies of the open site.
// The cookies themselves are handled by main/cookies.js.
import { ctx } from './ctx.js';
import { icon } from '/shared/icons.js';
import { t, tn, dateLocale } from '/shared/i18n.js';
import { esc } from '/shared/util.js';

const ID = 'cookies-popup';
const FORMATS = ['json', 'netscape', 'header'];
const isWeb = (url) => /^https?:/i.test(url || '');
const keyOf = (c) => `${c.domain}|${c.path}|${c.name}`;
const bare = (domain) => domain.replace(/^\./, '');

/** Seconds since 1970 <-> the value of a datetime-local field (local time). */
function toField(seconds) {
  if (!seconds) return '';
  const d = new Date(seconds * 1000);
  if (Number.isNaN(d.getTime())) return '';
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function fromField(value) {
  const time = value ? new Date(value).getTime() : NaN;
  return Number.isNaN(time) ? null : time / 1000;
}

export class CookiesUI {
  constructor() {
    this.btn = document.getElementById('btn-cookies');
    this.btn.addEventListener('click', () => this.open());
    this.reset();
  }

  reset() {
    this.view = 'list'; // list | import | export
    this.data = null;
    this.query = '';
    this.editing = null; // key of the open cookie, or '+' for a new one
    this.text = ''; // pasted or read from a file
    this.choose = null; // the import needs to know where cookies of another site go
    this.format = 'json';
    this.showContained = false;
    this.error = '';
    this.confirming = false;
  }

  get el() {
    return ctx.ui.popup?.id === ID ? ctx.ui.popup : null;
  }

  render() {
    this.btn.hidden = ctx.settings?.toolbar?.cookies === false;
  }

  /* ---------------- Popup ---------------- */

  async open(state = {}) {
    const el = ctx.ui.openPopup(ID, this.btn, '', { width: 396 });
    if (!el) return;
    this.reset();
    Object.assign(this, state);
    this.tab = ctx.tabs.active;
    el.addEventListener('click', (e) => this.onClick(e));
    el.addEventListener('submit', (e) => {
      e.preventDefault();
      this.save(e.target);
    });
    el.addEventListener('input', (e) => this.onInput(e));
    el.addEventListener('change', (e) => this.onInput(e));
    this.paint();
    await this.load();
  }

  async load() {
    if (!this.tab?.wcId || !isWeb(this.tab.url)) return;
    const data = await ctx.api.invoke('cookies:list', this.tab.wcId).catch(() => null);
    if (!this.el) return;
    this.data = data || { host: '', site: '', cookies: [], contained: [], failed: true };
    this.paint();
  }

  paint() {
    const { el, tab } = this;
    if (!el) return;
    const web = tab?.wcId && isWeb(tab.url);
    const scroll = el.querySelector('.ck-list')?.scrollTop || 0;
    const fav = tab?.favicon ? `<img src="${esc(tab.favicon)}" alt="">` : icon('globe');
    const back = this.view !== 'list';
    const title = { list: 'cookies.title', import: 'cookies.importTitle', export: 'cookies.exportTitle' }[this.view];
    const n = this.data?.cookies.length || 0;
    const sub = this.view !== 'list' ? t(this.view === 'import' ? 'cookies.importSub' : 'cookies.exportSub') : this.data ? tn('cookies.count', n) : t('cookies.thisSite');
    el.innerHTML = `
      <div class="vb-head ck-head">
        ${back ? `<button type="button" class="icon-btn small" data-act="back" title="${esc(t('tooltip.back'))}">${icon('back')}</button>` : `<span class="vb-icon ck-icon">${icon('cookie')}</span>`}
        <div class="vb-titles"><b>${esc(t(title))}</b><span>${esc(web ? sub : t('cookies.thisSite'))}</span></div>
        ${web ? `<div class="vb-site" title="${esc(tab.url)}">${fav}<span>${esc(this.data?.host || new URL(tab.url).hostname)}</span></div>` : ''}
      </div>
      ${!web ? `<div class="vb-status">${icon('info')}<span>${esc(t('cookies.webOnly'))}</span></div>` : this.view === 'import' ? this.importView() : this.view === 'export' ? this.exportView() : this.listView()}`;
    const list = el.querySelector('.ck-list');
    if (list) list.scrollTop = scroll;
    if (this.focusSelector) {
      el.querySelector(this.focusSelector)?.focus();
      this.focusSelector = null;
    }
  }

  visible() {
    const q = this.query.trim().toLowerCase();
    const all = this.data?.cookies || [];
    return q ? all.filter((c) => `${c.name} ${c.value} ${c.domain}`.toLowerCase().includes(q)) : all;
  }

  listView() {
    const n = this.data?.cookies.length || 0;
    return `
      <div class="ck-bar">
        <label class="ck-search">${icon('search')}<input type="text" class="ck-query" spellcheck="false" placeholder="${esc(t('cookies.search'))}" value="${esc(this.query)}" ${n ? '' : 'disabled'}></label>
        <button type="button" class="btn ck-small" data-act="add">${icon('plus')}${esc(t('cookies.add'))}</button>
      </div>
      <div class="ck-list">${this.rows()}</div>
      ${this.containerBox()}
      <div class="ck-foot">
        <button type="button" class="menu-item" data-act="import">${icon('import')}<span class="label">${esc(t('cookies.import'))}</span></button>
        <button type="button" class="menu-item" data-act="export" ${n ? '' : 'disabled'}>${icon('share')}<span class="label">${esc(t('cookies.export'))}</span></button>
        <button type="button" class="menu-item ck-danger${this.confirming ? ' sure' : ''}" data-act="clear" ${n ? '' : 'disabled'}>${icon('trash')}<span class="label">${esc(t(this.confirming ? 'cookies.clearSure' : 'cookies.clear'))}</span></button>
      </div>`;
  }

  rows() {
    if (!this.data) return '<div class="ck-skeleton"><i></i><i></i><i></i></div>';
    const list = this.visible();
    const head = this.editing === '+' ? `<div class="ck-item open">${this.form({ name: '', value: '', domain: this.data.host, path: '/', secure: this.data.secure, httpOnly: false, sameSite: 'Lax', expires: Date.now() / 1000 + 30 * 86400 })}</div>` : '';
    if (!list.length && !head) {
      return `<div class="ck-empty">${icon('cookie')}<b>${esc(t(this.query ? 'cookies.noMatch' : 'cookies.empty'))}</b>${this.query ? '' : `<span>${esc(t('cookies.emptyText'))}</span>`}</div>`;
    }
    return head + list.map((c, i) => {
      const key = keyOf(c);
      const open = this.editing === key;
      const other = bare(c.domain) !== this.data.host ? `<span class="ck-dom">${esc(bare(c.domain))}</span>` : '';
      return `<div class="ck-item${open ? ' open' : ''}" data-key="${esc(key)}" style="--i:${Math.min(i, 12)}">
        <div class="ck-row">
          <button type="button" class="ck-open" data-act="edit" aria-expanded="${open}" title="${esc(t('common.edit'))}">
            <span class="ck-name"><b>${esc(c.name)}</b>${c.httpOnly ? `<i title="HttpOnly">${icon('lock')}</i>` : ''}${other}</span>
            <span class="ck-value">${esc(c.value.slice(0, 200)) || `<em>${esc(t('cookies.noValue'))}</em>`}</span>
          </button>
          <span class="ck-exp">${esc(this.expiry(c))}</span>
          <button type="button" class="icon-btn small" data-act="delete" title="${esc(t('common.remove'))}">${icon('trash')}</button>
        </div>
        ${open ? this.form(c) : ''}
      </div>`;
    }).join('');
  }

  expiry(c) {
    if (!c.expires) return t('cookies.session');
    const days = (c.expires * 1000 - Date.now()) / 86400e3;
    const rtf = new Intl.RelativeTimeFormat(dateLocale(), { numeric: 'always', style: 'short' });
    if (days < 1) return rtf.format(Math.max(1, Math.round(days * 24)), 'hour');
    if (days < 60) return rtf.format(Math.round(days), 'day');
    if (days < 700) return rtf.format(Math.round(days / 30.4), 'month');
    return rtf.format(Math.round(days / 365), 'year');
  }

  form(c) {
    const check = (name, on, label) => `<label class="ck-check"><input type="checkbox" name="${name}" ${on ? 'checked' : ''}><span>${esc(label)}</span></label>`;
    const sites = [['', 'cookies.sameSite.unset'], ['Lax', 'cookies.sameSite.lax'], ['Strict', 'cookies.sameSite.strict'], ['None', 'cookies.sameSite.none']];
    return `<form class="ck-form" novalidate>
      <label><span>${esc(t('cookies.name'))}</span><input class="input" name="name" spellcheck="false" autocomplete="off" value="${esc(c.name)}"></label>
      <label><span>${esc(t('cookies.value'))}</span><textarea class="input" name="value" rows="2" spellcheck="false">${esc(c.value)}</textarea></label>
      <div class="ck-two">
        <label><span>${esc(t('cookies.domain'))}</span><input class="input" name="domain" spellcheck="false" value="${esc(c.domain)}"></label>
        <label><span>${esc(t('cookies.path'))}</span><input class="input" name="path" spellcheck="false" value="${esc(c.path)}"></label>
      </div>
      <div class="ck-two">
        <label><span>${esc(t('cookies.expires'))}</span><input class="input" name="expires" type="datetime-local" value="${toField(c.expires)}" ${c.expires ? '' : 'disabled'}></label>
        <label><span>${esc(t('cookies.sameSite'))}</span><select class="input" name="sameSite">${sites.map(([v, label]) => `<option value="${v}" ${v === c.sameSite ? 'selected' : ''}>${esc(t(label))}</option>`).join('')}</select></label>
      </div>
      <div class="ck-checks">${check('session', !c.expires, t('cookies.sessionLong'))}${check('secure', c.secure, t('cookies.secure'))}${check('httpOnly', c.httpOnly, t('cookies.httpOnly'))}</div>
      <div class="ck-error" role="alert">${esc(this.error)}</div>
      <div class="ck-actions"><button type="button" class="btn ghost ck-small" data-act="cancelEdit">${esc(t('common.cancel'))}</button><button type="submit" class="btn primary ck-small">${esc(t('common.save'))}</button></div>
    </form>`;
  }

  /** Other companies' cookies, locked up on this site (Shields > cookie containers). */
  containerBox() {
    const list = this.data?.contained || [];
    if (!list.length) return '';
    const n = list.reduce((sum, d) => sum + d.count, 0);
    return `<div class="ck-jar${this.showContained ? ' open' : ''}">
      <button type="button" class="ck-jar-head" data-act="contained" aria-expanded="${this.showContained}">
        ${icon('shieldCheck')}<span><b>${esc(tn('cookies.contained', n))}</b><small>${esc(t('cookies.containedText', { site: this.data.site }))}</small></span>${icon('chevronDown')}
      </button>
      ${this.showContained ? `<div class="ck-jar-list">${list.slice(0, 60).map((d) => `<div><span>${esc(d.domain)}</span><span>${d.count}</span></div>`).join('')}</div>
      <button type="button" class="btn ck-small" data-act="emptyJar">${icon('trash')}${esc(t('cookies.emptyContainer'))}</button>` : ''}
    </div>`;
  }

  importView() {
    if (this.choose) {
      const sites = this.choose.sites.slice(0, 3).join(', ') + (this.choose.sites.length > 3 ? '…' : '');
      const option = (target, ic, title, text) => `<button type="button" class="cd-option" data-act="target" data-target="${target}"><span class="cd-ic">${icon(ic)}</span><span class="cd-text"><b>${esc(title)}</b><span>${esc(text)}</span></span></button>`;
      return `<div class="ck-body">
        <p class="ck-text">${esc(t('cookies.chooseText', { sites, site: this.data?.site || this.choose.site }))}</p>
        <div class="ck-options">
          ${option('here', 'cookie', t('cookies.chooseHere', { site: this.choose.site }), t('cookies.chooseHereText'))}
          ${option('original', 'globe', t('cookies.chooseOriginal'), t('cookies.chooseOriginalText'))}
        </div>
      </div>`;
    }
    return `<div class="ck-body">
      <textarea class="input ck-paste" spellcheck="false" placeholder="${esc(t('cookies.pastePlaceholder'))}">${esc(this.text)}</textarea>
      <div class="ck-error" role="alert">${esc(this.error)}</div>
      <p class="ck-text small">${esc(t('cookies.importFormats'))}</p>
      <div class="ck-actions"><button type="button" class="btn ck-small" data-act="file">${icon('folder')}${esc(t('cookies.chooseFile'))}</button><span class="grow"></span><button type="button" class="btn primary ck-small" data-act="runImport" ${this.text.trim() ? '' : 'disabled'}>${icon('import')}${esc(t('cookies.importNow'))}</button></div>
    </div>`;
  }

  exportView() {
    return `<div class="ck-body">
      <div class="ck-formats">${FORMATS.map((f) => `<button type="button" class="${f === this.format ? 'on' : ''}" data-act="format" data-format="${f}"><b>${esc(t(`cookies.format.${f}`))}</b><span>${esc(t(`cookies.formatText.${f}`))}</span></button>`).join('')}</div>
      <div class="vb-status warn">${icon('warning')}<span>${esc(t('cookies.exportWarning'))}</span></div>
      <div class="ck-actions"><button type="button" class="btn ck-small" data-act="saveFile">${icon('download')}${esc(t('cookies.saveFile'))}</button><span class="grow"></span><button type="button" class="btn primary ck-small" data-act="copy">${icon('copy')}${esc(t('common.copy'))}</button></div>
    </div>`;
  }

  /* ---------------- Events ---------------- */

  onInput(e) {
    const { target } = e;
    if (target.classList.contains('ck-query')) {
      this.query = target.value;
      if (this.editing !== '+') this.editing = null;
      this.el.querySelector('.ck-list').innerHTML = this.rows();
    } else if (target.classList.contains('ck-paste')) {
      this.text = target.value;
      this.el.querySelector('[data-act="runImport"]').disabled = !this.text.trim();
    } else if (target.name === 'session') {
      const field = target.form.elements.expires;
      field.disabled = target.checked;
      if (!target.checked && !field.value) field.value = toField(Date.now() / 1000 + 30 * 86400);
    } else if (target.name === 'sameSite' && target.value === 'None') {
      target.form.elements.secure.checked = true; // browsers refuse SameSite=None without it
    }
  }

  async onClick(e) {
    const btn = e.target.closest('[data-act]');
    if (!btn || btn.disabled) return;
    const { act } = btn.dataset;
    const { api } = ctx;
    const id = this.tab?.wcId;
    const cookie = () => this.data?.cookies.find((c) => keyOf(c) === btn.closest('[data-key]')?.dataset.key);
    if (act !== 'clear') this.confirming = false;
    switch (act) {
      case 'back':
        this.error = '';
        if (this.choose) this.choose = null;
        else this.view = 'list';
        return this.paint();
      case 'import':
      case 'export':
        Object.assign(this, { view: act, editing: null, error: '', focusSelector: act === 'import' ? '.ck-paste' : null });
        return this.paint();
      case 'add':
        Object.assign(this, { editing: this.editing === '+' ? null : '+', error: '', focusSelector: '.ck-form [name="name"]' });
        this.paint();
        this.el.querySelector('.ck-list').scrollTop = 0;
        return undefined;
      case 'edit': {
        const { key } = btn.closest('[data-key]').dataset;
        Object.assign(this, { editing: this.editing === key ? null : key, error: '' });
        this.paint();
        this.el.querySelector('.ck-item.open')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        return undefined;
      }
      case 'cancelEdit':
        Object.assign(this, { editing: null, error: '' });
        return this.paint();
      case 'contained':
        this.showContained = !this.showContained;
        return this.paint();
      case 'format':
        this.format = btn.dataset.format;
        return this.paint();
      case 'delete': {
        const c = cookie();
        if (!c) return undefined;
        btn.closest('.ck-item').classList.add('leaving');
        await api.invoke('cookies:remove', id, [c]).catch(() => {});
        if (this.editing === keyOf(c)) this.editing = null;
        await this.load();
        return this.changed(t('cookies.removed', { name: c.name }));
      }
      case 'clear': {
        if (!this.confirming) {
          this.confirming = true;
          return this.paint();
        }
        this.confirming = false;
        const n = await api.invoke('cookies:clear', id, 'site').catch(() => 0);
        await this.load();
        return this.changed(tn('cookies.cleared', n));
      }
      case 'emptyJar': {
        const n = await api.invoke('cookies:clear', id, 'container').catch(() => 0);
        this.showContained = false;
        await this.load();
        return this.changed(tn('cookies.cleared', n));
      }
      case 'copy': {
        const n = await api.invoke('cookies:copy', id, this.format).catch(() => 0);
        ctx.ui.closePopups();
        return ctx.ui.toast(n ? tn('cookies.copied', n) : t('cookies.empty'), n ? 'copy' : 'info');
      }
      case 'saveFile': {
        ctx.ui.closePopups();
        const n = await api.invoke('cookies:saveFile', id, this.format).catch(() => -1);
        if (n === -1) return ctx.ui.toast(t('cookies.saveFailed'), 'warning');
        return n ? ctx.ui.toast(tn('cookies.saved', n), 'check') : undefined;
      }
      case 'file': {
        // The file dialog takes the focus, which closes the popup: open it again with the text.
        const { tab } = this;
        ctx.ui.closePopups();
        const res = await api.invoke('cookies:openFile').catch(() => ({ error: 'FORMAT' }));
        if (!res || ctx.tabs.active !== tab) return undefined;
        const state = { view: 'import', text: res.text || '', error: res.error ? t('cookies.err.FORMAT') : '' };
        setTimeout(async () => {
          await this.open(state);
          if (res.text) this.runImport();
        }, 150);
        return undefined;
      }
      case 'runImport': return this.runImport();
      case 'target': return this.runImport(btn.dataset.target);
      default: return undefined;
    }
  }

  async save(form) {
    const f = form.elements;
    const original = this.editing === '+' ? null : this.data.cookies.find((c) => keyOf(c) === this.editing);
    const next = {
      name: f.name.value,
      value: f.value.value.replace(/[\r\n]+/g, ''),
      domain: f.domain.value,
      path: f.path.value,
      expires: f.session.checked ? null : fromField(f.expires.value),
      sameSite: f.sameSite.value,
      secure: f.secure.checked,
      httpOnly: f.httpOnly.checked,
    };
    // Keep the seconds when the date was not touched.
    if (original?.expires && f.expires.value === toField(original.expires) && !f.session.checked) next.expires = original.expires;
    const res = await ctx.api.invoke('cookies:save', this.tab.wcId, original, next).catch(() => ({ error: 'REJECTED' }));
    if (!this.el) return;
    if (res.error) {
      form.querySelector('.ck-error').textContent = t(`cookies.err.${res.error}`);
      return;
    }
    Object.assign(this, { editing: null, error: '' });
    await this.load();
    this.changed(t('cookies.savedOne', { name: next.name.trim() }));
  }

  async runImport(target) {
    const { tab } = this;
    const res = await ctx.api.invoke('cookies:import', tab.wcId, this.text, target).catch(() => ({ error: 'FORMAT' }));
    if (res.choose) {
      this.choose = { sites: res.choose, site: res.site };
      return this.paint();
    }
    if (res.error) {
      Object.assign(this, { choose: null, error: t(`cookies.err.${res.error}`) });
      return this.paint();
    }
    ctx.ui.closePopups();
    const skipped = res.failed + res.expired;
    const text = [res.added ? tn('cookies.imported', res.added) : t('cookies.importedNone'), skipped ? tn('cookies.skipped', skipped) : ''].filter(Boolean).join(' · ');
    return this.changed(text, res.added ? 'check' : 'warning', tab);
  }

  /** Pages read their cookies when they load, so every change offers to reload. */
  changed(text, ic = 'check', tab = this.tab) {
    this.dismissToast?.(); // one at a time while editing
    this.dismissToast = ctx.ui.toast(text, ic, { label: t('tooltip.reload'), run: () => tab?.reload() }, 5000);
  }
}
