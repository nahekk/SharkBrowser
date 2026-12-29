// Reading mode button in the address bar. The article itself is shown by main/reader.js.
import { ctx } from './ctx.js';
import { icon } from '/shared/icons.js';
import { t } from '/shared/i18n.js';
import { esc } from '/shared/util.js';

const $ = (id) => document.getElementById(id);
const isWeb = (url) => /^(https?|file):/i.test(url || '');

export class Reader {
  constructor() {
    this.btn = $('omni-reader');
    this.btn.addEventListener('click', () => {
      const tab = ctx.tabs.active;
      if (tab?.reader) this.open(tab);
      else this.toggle(tab);
    });
  }

  render(tab) {
    if (tab !== ctx.tabs.active) return;
    this.btn.hidden = !isWeb(tab.url) || !(tab.readable || tab.reader);
    this.btn.classList.toggle('active', tab.reader);
    this.btn.title = t(tab.reader ? 'reader.options' : 'reader.open');
  }

  /** Asks once per address whether the page looks like an article. */
  async update(tab) {
    this.render(tab);
    if (!isWeb(tab.url) || tab.loading || !tab.wcId || tab.readChecked === tab.url) return;
    const { url } = tab;
    tab.readChecked = url;
    const readable = await ctx.api.invoke('reader:check', tab.wcId).catch(() => false);
    if (tab.url !== url) return;
    tab.readable = readable;
    this.render(tab);
  }

  async toggle(tab) {
    if (!tab?.wcId || !isWeb(tab.url)) {
      ctx.ui.toast(t('reader.none'), 'book');
      return;
    }
    const result = await ctx.api.invoke('reader:toggle', tab.wcId).catch(() => 'none');
    tab.reader = result === 'on';
    if (result === 'none') ctx.ui.toast(t('reader.none'), 'book');
    if (ctx.ui.popup?.id === 'reader-menu') ctx.ui.closePopups();
    this.render(tab);
    if (result === 'on') tab.webview?.focus();
  }

  onClosed(tab) {
    if (!tab) return;
    tab.reader = false;
    if (tab === ctx.tabs.active && ctx.ui.popup?.id === 'reader-menu') ctx.ui.closePopups();
    this.render(tab);
  }

  /** Text size, font, width and colours. They apply at once and are kept for every article. */
  open(tab) {
    const el = ctx.ui.openPopup('reader-menu', this.btn, '', { width: 268 });
    if (!el) return;
    const seg = (key, options) => `<div class="seg" data-key="${key}">${options.map(([v, label, style = '']) => `<button type="button" data-v="${v}" style="${style}">${label}</button>`).join('')}</div>`;
    el.innerHTML = `
      <div class="rd-size"><button type="button" class="btn" data-step="-1" style="font-size:12px">A</button><span></span><button type="button" class="btn" data-step="1" style="font-size:18px">A</button></div>
      ${seg('font', [['serif', esc(t('reader.serif')), 'font-family:Georgia,serif'], ['sans', esc(t('reader.sans'))]])}
      ${seg('width', ['narrow', 'medium', 'wide'].map((w) => [w, esc(t(`reader.width.${w}`))]))}
      <div class="rd-themes" data-key="theme">${['auto', 'light', 'sepia', 'dark'].map((v) => `<button type="button" data-v="${v}" title="${esc(t(`reader.theme.${v}`))}">Aa</button>`).join('')}</div>
      <div class="menu-sep"></div>
      <button class="menu-item" data-act="exit">${icon('close')}<span class="label">${esc(t('reader.exit'))}</span><span class="accel">${ctx.platform === 'darwin' ? '⌥⌘R' : 'F9'}</span></button>`;
    const paint = () => {
      const r = ctx.settings.reader;
      el.querySelector('.rd-size span').textContent = `${r.size} px`;
      for (const group of el.querySelectorAll('[data-key]')) {
        for (const b of group.querySelectorAll('[data-v]')) b.classList.toggle('on', r[group.dataset.key] === b.dataset.v);
      }
    };
    const set = async (key, value) => {
      const next = await ctx.api.invoke('settings:set', `reader.${key}`, value).catch(() => null);
      if (next) ctx.settings = next;
      paint();
      ctx.api.invoke('reader:refresh', tab.wcId).catch(() => {});
    };
    el.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.step) set('size', ctx.settings.reader.size + Number(b.dataset.step));
      else if (b.dataset.v) set(b.closest('[data-key]').dataset.key, b.dataset.v);
      else this.toggle(tab);
    });
    paint();
  }
}
