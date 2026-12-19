// "What's new": shown on the new tab page after the first start and after every update, until it is closed.
// For a release, change VERSION and ITEMS (npm run check compares VERSION with package.json).
import { t } from '/shared/i18n.js';
import { icon } from '/shared/icons.js';
import { esc } from '/shared/util.js';

export const VERSION = '0.4.3';

// icon, strings (key.title and key.text), colour, badge
const ITEMS = [
  ['spark', 'whatsnew.claude', '#e07a55'],
  ['shieldCheck', 'whatsnew.containers', '#2fbf8f'],
  ['cookie', 'whatsnew.cookies', '#e8a13c'],
  ['drag', 'whatsnew.drag', '#4c9bff'],
  ['lock', 'whatsnew.macDrm', '#a678f2', 'macOS'],
  ['fullscreen', 'whatsnew.macFullscreen', '#ef6f9f', 'macOS'],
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
          <div><h3>${esc(t(`${key}.title`))}${badge ? `<em>${badge}</em>` : ''}</h3><p>${esc(t(`${key}.text`))}</p></div>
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
