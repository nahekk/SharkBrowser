// Helpers shared by the internal pages (settings, history, bookmarks, downloads).
import { loadLocale, applyI18n, t } from './i18n.js';
import { applyIcons, icon } from './icons.js';
import { esc } from './util.js';
import { applyAppearance } from './appearance.js';

export { applyAppearance };
export const api = window.shark;

/** Loads settings + locale, applies icons/translations. Returns settings. */
export async function initPage({ reloadOnLanguage = true } = {}) {
  const settings = await api.invoke('settings:get');
  applyAppearance(settings);
  await loadLocale(settings.language);
  applyIcons();
  applyI18n();
  api.on('settings:changed', (next, key) => {
    if (key === 'language' && reloadOnLanguage) location.reload();
    if (key?.startsWith('appearance.')) applyAppearance(next);
  });
  return settings;
}

export function revealPage() {
  requestAnimationFrame(() => document.body.classList.remove('loading'));
}

const LIBRARY = [
  { id: 'history', icon: 'history', href: 'shark://history/', label: 'nav.history' },
  { id: 'bookmarks', icon: 'bookmark', href: 'shark://bookmarks/', label: 'nav.bookmarks' },
  { id: 'downloads', icon: 'download', href: 'shark://downloads/', label: 'nav.downloads' },
  { id: 'passwords', icon: 'key', href: 'shark://passwords/', label: 'nav.passwords' },
  { id: 'extensions', icon: 'puzzle', href: 'shark://extensions/', label: 'nav.extensions' },
  { id: 'settings', icon: 'settings', href: 'shark://settings/', label: 'nav.settings' },
];

/** Sidebar for the library pages. */
export function renderLibrarySidebar(el, active) {
  el.innerHTML = `
    <a class="side-brand" href="shark://newtab/"><img src="/assets/logo.svg" alt=""><span>Shark</span></a>
    ${LIBRARY.map((n) => `<a class="nav-item${n.id === active ? ' active' : ''}" href="${n.href}">${icon(n.icon)}<span>${esc(t(n.label))}</span></a>`).join('')}
  `;
}

let toastHost;
export function toast(text, { action, onAction, duration = 4200 } = {}) {
  if (!toastHost) {
    toastHost = document.createElement('div');
    toastHost.id = 'toasts';
    document.body.append(toastHost);
  }
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = `<span>${esc(text)}</span>${action ? `<button>${esc(action)}</button>` : ''}`;
  const close = () => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 180);
  };
  el.querySelector('button')?.addEventListener('click', () => {
    onAction?.();
    close();
  });
  toastHost.append(el);
  setTimeout(close, duration);
  return close;
}

function openDialog(html, { onOpen } = {}) {
  return new Promise((resolve) => {
    const scrim = document.createElement('div');
    scrim.className = 'scrim';
    scrim.innerHTML = `<form class="dialog" novalidate>${html}</form>`;
    const form = scrim.firstElementChild;
    const done = (value) => {
      document.removeEventListener('keydown', onKey, true);
      scrim.remove();
      resolve(value);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        done(null);
      }
    };
    document.addEventListener('keydown', onKey, true);
    scrim.addEventListener('mousedown', (e) => {
      if (e.target === scrim) done(null);
    });
    form.querySelector('[data-cancel]')?.addEventListener('click', () => done(null));
    document.body.append(scrim);
    applyIcons(scrim);
    onOpen?.(form, done);
    setTimeout(() => (form.querySelector('[autofocus]') || form.querySelector('input, select, textarea, button[type="submit"]'))?.focus(), 40);
  });
}

/** Simple confirm dialog. Resolves true/false. */
export async function confirmDialog({ title, text = '', confirm = t('common.ok'), danger = false }) {
  const result = await openDialog(`
    <h2>${esc(title)}</h2>
    ${text ? `<p>${esc(text)}</p>` : ''}
    <div class="dialog-actions">
      <button type="button" class="btn" data-cancel>${esc(t('common.cancel'))}</button>
      <button type="submit" class="btn ${danger ? 'primary danger-fill' : 'primary'}">${esc(confirm)}</button>
    </div>`, {
    onOpen(form, done) {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        done(true);
      });
    },
  });
  return Boolean(result);
}

/**
 * Form dialog. fields: [{ name, label, value, placeholder, type: 'text'|'url'|'password'|'select', options: [[value,label]] }]
 * validate(values) may return an error string. Resolves with values or null.
 */
export function formDialog({ title, text = '', fields, submit = t('common.save'), validate }) {
  const fieldHtml = fields.map((f, i) => {
    const control = f.type === 'select'
      ? `<select class="input" name="${esc(f.name)}">${f.options.map(([v, l]) => `<option value="${esc(v)}"${v === f.value ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`
      : `<input class="input${f.mono ? ' mono' : ''}" name="${esc(f.name)}" type="${f.type === 'password' ? 'password' : 'text'}" value="${esc(f.value || '')}" placeholder="${esc(f.placeholder || '')}" spellcheck="false" autocomplete="off"${i === 0 ? ' autofocus' : ''}>`;
    return `<label class="field"><span>${esc(f.label)}</span>${control}</label>`;
  }).join('');
  return openDialog(`
    <h2>${esc(title)}</h2>
    ${text ? `<p>${text}</p>` : ''}
    ${fieldHtml}
    <div class="dialog-error" hidden></div>
    <div class="dialog-actions">
      <button type="button" class="btn" data-cancel>${esc(t('common.cancel'))}</button>
      <button type="submit" class="btn primary">${esc(submit)}</button>
    </div>`, {
    onOpen(form, done) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const values = Object.fromEntries(new FormData(form).entries());
        const error = validate ? await validate(values) : null;
        if (error) {
          const box = form.querySelector('.dialog-error');
          box.textContent = error;
          box.hidden = false;
          return;
        }
        done(values);
      });
    },
  });
}

/** Checkbox dialog. options: [{ name, label, hint, checked }]. Resolves with {name: bool} or null. */
export function checklistDialog({ title, text = '', options, extra = '', submit, danger = false }) {
  return openDialog(`
    <h2>${esc(title)}</h2>
    ${text ? `<p>${esc(text)}</p>` : ''}
    ${extra}
    ${options.map((o) => `<label class="check"><input type="checkbox" name="${esc(o.name)}"${o.checked ? ' checked' : ''}><span>${esc(o.label)}${o.hint ? `<small>${esc(o.hint)}</small>` : ''}</span></label>`).join('')}
    <div class="dialog-actions">
      <button type="button" class="btn" data-cancel>${esc(t('common.cancel'))}</button>
      <button type="submit" class="btn primary${danger ? ' danger-fill' : ''}">${esc(submit)}</button>
    </div>`, {
    onOpen(form, done) {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const out = {};
        for (const input of form.querySelectorAll('input[type="checkbox"]')) out[input.name] = input.checked;
        for (const sel of form.querySelectorAll('select')) out[sel.name] = sel.value;
        done(out);
      });
    },
  });
}

/** Favicon <img> or letter tile, given a map url -> dataURL. */
export function favHtml(url, icons, letterTile, hostOf) {
  const src = icons?.[url];
  return src ? `<img src="${esc(src)}" alt="">` : letterTile(hostOf(url) || '?');
}
