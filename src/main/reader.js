'use strict';
/*
 * Reading mode: the article of a page on its own, without menus, ads and sidebars.
 *
 * Mozilla's Readability (the library behind Firefox's reader view) finds the article. Everything runs
 * in an isolated world of the page, so the page's scripts can't see or call any of it, and the text is
 * shown in the page itself, in a dialog with a closed shadow root. That keeps the page's address, its
 * history and its images, and leaves the page untouched once the dialog is closed.
 * The controls (text size, colours...) live in the toolbar, see openReader in the UI.
 */
const fs = require('node:fs');
const settings = require('./settings');
const i18n = require('./i18n');
const bus = require('./bus');

const WORLD = 1998;
const isReadable = (url) => /^(https?|file):/i.test(url || '');

const sources = new Map();
/** The library's source, wrapped so that it stays out of the world's globals. */
function library(file) {
  if (!sources.has(file)) {
    const code = fs.readFileSync(require.resolve(`@mozilla/readability/${file}.js`), 'utf8');
    sources.set(file, `(function () { const module = { exports: {} };\n${code}\nreturn module.exports; })()`);
  }
  return sources.get(file);
}

function run(wc, code) {
  return wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]);
}

function prefs() {
  const r = settings.get('reader');
  return { theme: r.theme, font: r.font, size: r.size, width: r.width };
}

const CSS = `
  :host { all: initial; }
  dialog {
    --bg: #fbfbfd; --fg: #1d2026; --soft: #626a78; --line: rgba(20,28,45,0.12); --link: #1f6fe0; --mark: rgba(31,111,224,0.18); --card: rgba(20,28,45,0.05);
    position: fixed; inset: 0; width: 100vw; height: 100vh; max-width: none; max-height: none; margin: 0; padding: 0; border: 0; box-sizing: border-box;
    overflow: auto; overscroll-behavior: contain; background: var(--bg); color: var(--fg); outline: 0; color-scheme: light;
    font: 400 var(--size, 19px)/1.72 Georgia, "Iowan Old Style", "Times New Roman", serif; animation: sr-in 260ms cubic-bezier(0.2, 0.8, 0.2, 1);
  }
  dialog::backdrop { background: transparent; }
  @keyframes sr-in { from { opacity: 0; transform: translateY(10px); } }
  dialog[data-font="sans"] { font-family: "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, "Helvetica Neue", sans-serif; line-height: 1.66; }
  dialog[data-theme="sepia"] { --bg: #f6eedd; --fg: #3f3323; --soft: #87755a; --line: rgba(90,66,30,0.18); --link: #9a5a12; --mark: rgba(154,90,18,0.2); --card: rgba(90,66,30,0.07); }
  dialog[data-theme="dark"] { --bg: #14161b; --fg: #d9dde6; --soft: #8b93a3; --line: rgba(255,255,255,0.12); --link: #7db4ff; --mark: rgba(125,180,255,0.24); --card: rgba(255,255,255,0.06); color-scheme: dark; }
  @media (prefers-color-scheme: dark) {
    dialog[data-theme="auto"] { --bg: #14161b; --fg: #d9dde6; --soft: #8b93a3; --line: rgba(255,255,255,0.12); --link: #7db4ff; --mark: rgba(125,180,255,0.24); --card: rgba(255,255,255,0.06); color-scheme: dark; }
  }
  .bar { position: sticky; top: 0; height: 3px; margin-bottom: -3px; background: var(--link); transform-origin: left; transform: scaleX(0); z-index: 2; }
  main { box-sizing: border-box; width: 100%; max-width: 44em; margin: 0 auto; padding: 72px 28px 30vh; overflow-wrap: break-word; }
  dialog[data-width="narrow"] main { max-width: 35em; }
  dialog[data-width="wide"] main { max-width: 56em; }
  header { margin-bottom: 2.2em; padding-bottom: 1.4em; border-bottom: 1px solid var(--line); }
  .site { margin: 0 0 0.9em; color: var(--link); font: 650 13px/1.4 "Segoe UI", system-ui, sans-serif; }
  h1 { margin: 0; font-size: 1.95em; line-height: 1.2; letter-spacing: -0.012em; text-wrap: balance; }
  .meta { margin-top: 1em; color: var(--soft); font: 400 14px/1.5 "Segoe UI", system-ui, sans-serif; }
  article h1 { font-size: 1.5em; } article h2 { font-size: 1.36em; } article h3 { font-size: 1.16em; } article h4, article h5, article h6 { font-size: 1em; }
  article :is(h1, h2, h3, h4, h5, h6) { margin: 1.9em 0 0.6em; line-height: 1.3; }
  article p { margin: 0 0 1.15em; }
  a { color: var(--link); text-decoration-thickness: 1px; text-underline-offset: 0.18em; }
  ::selection { background: var(--mark); }
  img, video, svg, picture { max-width: 100%; height: auto; border-radius: 10px; }
  article img, article video { display: block; margin: 1.6em auto; }
  article a > img:only-child { margin: 1.6em auto; }
  iframe { width: 100%; aspect-ratio: 16 / 9; height: auto; border: 0; border-radius: 10px; }
  figure { margin: 1.8em 0; } figure img { margin: 0 auto; }
  figcaption { margin-top: 0.7em; color: var(--soft); font-size: 0.8em; line-height: 1.5; text-align: center; }
  blockquote { margin: 1.6em 0; padding: 0.1em 0 0.1em 1.2em; border-left: 3px solid var(--link); color: var(--soft); }
  pre, code { font-family: "Cascadia Code", Consolas, Menlo, monospace; font-size: 0.84em; }
  code { padding: 0.12em 0.36em; border-radius: 5px; background: var(--card); }
  pre { padding: 1em 1.2em; border-radius: 10px; background: var(--card); overflow-x: auto; line-height: 1.55; } pre code { padding: 0; background: none; }
  table { width: 100%; margin: 1.6em 0; border-collapse: collapse; font-size: 0.88em; } th, td { padding: 0.5em 0.7em; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; }
  hr { height: 1px; margin: 2.4em 0; border: 0; background: var(--line); }
  li { margin: 0.35em 0; } :focus-visible { outline: 2px solid var(--link); outline-offset: 3px; border-radius: 3px; }
  @media (prefers-reduced-motion: reduce) { dialog { animation: none; } }
  @media print { dialog { position: static; height: auto; overflow: visible; } .bar { display: none; } }
`;

/* Runs in the page (isolated world). Readability is passed in as a constructor. */
function openInPage(Readability, css, prefs, labels) {
  globalThis.__sharkReader?.close();
  const article = new Readability(document.cloneNode(true), { serializer: (el) => el, charThreshold: 250 }).parse();
  if (!article?.content || (article.length || 0) < 200) return false;

  const host = document.createElement('shark-reader');
  const root = host.attachShadow({ mode: 'closed' });
  const sheet = new CSSStyleSheet(); // unlike <style>, not subject to the page's content security policy
  sheet.replaceSync(css);
  root.adoptedStyleSheets = [sheet];
  const make = (tag, cls, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text) el.textContent = text;
    return el;
  };
  const dialog = make('dialog');
  dialog.tabIndex = -1;
  const bar = make('div', 'bar');
  const main = make('main');
  if (article.lang) main.lang = article.lang;
  if (article.dir) main.dir = article.dir;
  const header = make('header');
  header.append(make('p', 'site', article.siteName || location.hostname.replace(/^www\./, '')), make('h1', '', article.title || document.title));
  const minutes = Math.max(1, Math.round(article.textContent.trim().split(/\s+/).length / 220));
  header.append(make('div', 'meta', [article.byline, labels.minutes.replace('{n}', minutes)].filter(Boolean).join(' · ')));
  const body = make('article');
  for (const el of article.content.querySelectorAll('style, link, script, [style]')) {
    if (el.matches('style, link, script')) el.remove();
    else el.removeAttribute('style');
  }
  body.append(...article.content.childNodes);
  main.append(header, body);
  root.append(dialog);

  const apply = (p) => {
    dialog.dataset.theme = p.theme;
    dialog.dataset.font = p.font;
    dialog.dataset.width = p.width;
    dialog.style.setProperty('--size', `${p.size}px`);
  };
  apply(prefs);
  dialog.addEventListener('scroll', () => {
    const max = dialog.scrollHeight - dialog.clientHeight;
    bar.style.transform = `scaleX(${max > 0 ? Math.min(1, dialog.scrollTop / max) : 0})`;
  }, { passive: true });
  // Links to a place in the article scroll the article, not the page behind it.
  root.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href]');
    if (!a) return;
    const u = new URL(a.href, location.href);
    if (!u.hash || u.href.split('#')[0] !== location.href.split('#')[0]) return;
    const id = decodeURIComponent(u.hash.slice(1));
    e.preventDefault();
    (root.getElementById(id) || root.querySelector(`a[name="${CSS.escape(id)}"]`))?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  });
  // Keys typed while reading must not reach the page's own shortcuts.
  for (const type of ['keydown', 'keypress', 'keyup']) host.addEventListener(type, (e) => e.stopPropagation());

  const { overflow } = document.documentElement.style;
  let done;
  const closed = new Promise((resolve) => { done = resolve; });
  const close = () => {
    if (globalThis.__sharkReader?.host !== host) return;
    globalThis.__sharkReader = null;
    host.remove();
    document.documentElement.style.overflow = overflow;
    done(true);
  };
  dialog.addEventListener('close', close);
  document.documentElement.append(host);
  document.documentElement.style.overflow = 'hidden';
  dialog.showModal();
  dialog.focus();
  dialog.append(bar, main); // after showModal(), which would focus the first link and scroll down to it
  globalThis.__sharkReader = { host, apply, close, closed };
  return true;
}

/** Does the page look like an article? */
async function check(wc) {
  if (!wc || wc.isDestroyed() || !isReadable(wc.getURL())) return false;
  try {
    return Boolean(await run(wc, `${library('Readability-readerable')}(document)`));
  } catch {
    return false;
  }
}

/** @returns {Promise<'on'|'off'|'none'>} 'none': no article was found on the page */
async function toggle(wc) {
  if (!wc || wc.isDestroyed() || !isReadable(wc.getURL())) return 'none';
  try {
    if (await run(wc, 'Boolean(globalThis.__sharkReader)')) {
      await run(wc, 'globalThis.__sharkReader?.close()');
      return 'off';
    }
    const labels = { minutes: i18n.t('reader.minutes') };
    const ok = await run(wc, `(${openInPage})(${library('Readability')}, ${JSON.stringify(CSS)}, ${JSON.stringify(prefs())}, ${JSON.stringify(labels)})`);
    if (!ok) return 'none';
  } catch (err) {
    console.warn('[reader]', err.message);
    return 'none';
  }
  // Closed with Esc: tell the toolbar. (Leaving the page drops the promise; the UI notices that itself.)
  run(wc, 'globalThis.__sharkReader?.closed').then(() => {
    if (!wc.isDestroyed()) bus.toHostOf(wc, 'reader:closed', { tabId: wc.id });
  }, () => {});
  return 'on';
}

/** Applies changed text settings to the open article. */
function refresh(wc) {
  if (wc && !wc.isDestroyed()) run(wc, `globalThis.__sharkReader?.apply(${JSON.stringify(prefs())})`).catch(() => {});
}

module.exports = { check, toggle, refresh };
