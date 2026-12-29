// The window that greets new users: it offers to bring things over from their old browser.
// Shown once, before any "What's new" (loaded only then, see newtab.js).
import { t } from '/shared/i18n.js';
import { esc } from '/shared/util.js';
import { ImportPanel } from '/shared/import.js';

let el = null;

/** onClose() has to store that it was seen. */
export function showWelcome(onClose) {
  if (el) return;
  el = document.createElement('div');
  el.id = 'welcome';
  el.className = 'wn-scrim';
  el.innerHTML = `
    <section class="wn-box" role="dialog" aria-modal="true" aria-labelledby="wc-title">
      <header class="wn-head">
        <img src="/assets/logo.svg" alt="">
        <div><h2 id="wc-title">${esc(t('welcome.title'))}</h2><p>${esc(t('welcome.text'))}</p></div>
      </header>
      <div class="wc-body"></div>
      <footer class="wn-foot"><p>${esc(t('welcome.later'))}</p><button type="button" class="btn" data-close>${esc(t('welcome.skip'))}</button></footer>
    </section>`;
  const button = el.querySelector('[data-close]');
  button.addEventListener('click', onClose);
  document.body.append(el);
  new ImportPanel(el.querySelector('.wc-body'), {
    onDone: () => {
      button.textContent = t('welcome.done');
      button.classList.add('primary');
    },
  });
}

export function hideWelcome() {
  if (!el) return;
  const closing = el;
  el = null;
  closing.classList.add('closing');
  setTimeout(() => closing.remove(), 220);
}
