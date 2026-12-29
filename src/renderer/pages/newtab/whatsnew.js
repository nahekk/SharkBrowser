// "What's new": shown on the new tab page after the first start and after every update, until it is closed.
// For a release, change VERSION and ITEMS (npm run check compares VERSION with package.json).
import { t } from '/shared/i18n.js';
import { icon } from '/shared/icons.js';
import { esc } from '/shared/util.js';

export const VERSION = '0.5.0';

// icon, strings (key.title and key.text), colour, badge
const ITEMS = [
  ['import', 'whatsnew.import', '#2fbf8f'],
  ['layers', 'whatsnew.spaces', '#8b6cff'],
  ['sidebar', 'whatsnew.vertical', '#4c9bff'],
  ['columns', 'whatsnew.split', '#ef6f9f'],
  ['command', 'whatsnew.palette', '#f0a030'],
  ['book', 'whatsnew.reader', '#e07a55'],
  ['image', 'whatsnew.wallpapers', '#22b5c9'],
  ['spark', 'whatsnew.glass', '#a06bff'],
];

let el = null;

/** Shows or hides the dialog to match the stored version. onSeen(version) has to store it. */
export function syncWhatsNew(seen, onSeen) {
  if (seen === VERSION) hide();
  else if (!el) show(onSeen);
}

function hide() {
  if (!el) return;
  const closing = el;
  el = null;
  document.removeEventListener('keydown', onKey, true);
  closing.classList.add('closing');
  setTimeout(() => closing.remove(), 220);
}

function onKey(e) {
  if (e.key !== 'Escape') return;
  e.stopPropagation();
  el.querySelector('[data-close]').click();
}

function show(onSeen) {
  el = document.createElement('div');
  el.id = 'whatsnew';
  el.className = 'wn-scrim';
  el.innerHTML = `
    <section class="wn-box" role="dialog" aria-modal="true" aria-labelledby="wn-title">
      <header class="wn-head">
        <img src="/assets/logo.svg" alt="">
        <h2 id="wn-title">${esc(t('whatsnew.title'))}</h2>
        <span class="wn-ver">v${VERSION}</span>
        <button type="button" class="icon-btn wn-x" data-close title="${esc(t('common.close'))}" aria-label="${esc(t('common.close'))}">${icon('close')}</button>
      </header>
      <div class="wn-grid">${ITEMS.map(([ic, key, color, badge]) => `
        <article style="--c:${color}">
          <span class="wn-ic">${icon(ic)}</span>
          <div><h3>${esc(t(`${key}.title`))}${badge ? `<em>${badge}</em>` : ''}</h3><p>${esc(t(`${key}.text`, { key: window.shark.platform === 'darwin' ? '⇧⌘P' : 'Ctrl+Shift+P' }))}</p></div>
        </article>`).join('')}
      </div>
      <footer class="wn-foot">
        <p>${esc(t('whatsnew.also'))}</p>
        <button type="button" class="btn primary" data-close>${esc(t('whatsnew.ok'))}</button>
      </footer>
    </section>`;
  el.addEventListener('click', (e) => {
    if (!e.target.closest('[data-close]')) return;
    hide();
    onSeen(VERSION);
  });
  document.addEventListener('keydown', onKey, true);
  document.body.append(el);
}
