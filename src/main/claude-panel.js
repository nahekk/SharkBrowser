'use strict';
/*
 * "Ask Claude" with your own Claude account: the sidebar shows the real claude.ai website, signed in
 * like in any tab. Shark never sees the password, reads no replies and sends nothing by itself: it
 * only puts text into the message field when you click one of the panel's buttons, and you press Send.
 */
const { clipboard, webContents } = require('electron');

const HOME = 'https://claude.ai/new';
const MARK = 'about:blank#shark-claude'; // how the window's UI asks for this kind of web view
const WORLD = 1998; // isolated from the page's own scripts
const MAX_PAGE_CHARS = 60000;

const panels = new WeakSet();
const waiting = new WeakSet(); // windows whose next attached web view is the panel

/** Called for every web view a window asks for. True when it is the Claude panel. */
function claim(host, params) {
  if (params.src !== MARK) return false;
  params.src = HOME;
  waiting.add(host);
  return true;
}

/** Called once it is attached. True when it is the panel, so it must not be treated as a tab. */
function onAttached(host, guest) {
  if (!waiting.delete(host)) return false;
  panels.add(guest);
  return true;
}

const isPanel = (wc) => panels.has(wc);

/** Puts the cursor at the end of claude.ai's message field. False when there is none (signed out, still loading). */
const FOCUS = `(() => {
  const seen = (el) => el.getClientRects().length && !el.closest('[aria-hidden="true"], [inert]');
  const fields = [...document.querySelectorAll('[contenteditable="true"], textarea')].filter(seen);
  const el = fields.find((f) => f.matches('.ProseMirror, [data-testid*="chat-input"]')) || fields.at(-1);
  if (!el) return false;
  el.focus();
  if (el.isContentEditable) {
    const sel = getSelection();
    sel.selectAllChildren(el);
    sel.collapseToEnd();
  } else el.setSelectionRange(el.value.length, el.value.length);
  return document.activeElement === el || el.contains(document.activeElement);
})()`;

/** Pastes like the user would, without touching the clipboard: claude.ai turns long texts into an attachment. */
const paste = (text) => `(() => {
  const data = new DataTransfer();
  data.setData('text/plain', ${JSON.stringify(text)});
  const event = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
  document.activeElement.dispatchEvent(event);
  return event.defaultPrevented;
})()`;

const run = (wc, code) => wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]).catch(() => false);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function composerReady(wc) {
  for (let i = 0; i < 40; i++) {
    if (wc.isDestroyed()) return false;
    const onClaude = /^https:\/\/claude\.ai\//.test(wc.getURL());
    if (onClaude && /^https:\/\/claude\.ai\/(login|logout|magic-link|onboarding)/.test(wc.getURL())) return false;
    if (onClaude && await run(wc, FOCUS)) return true;
    await sleep(300);
  }
  return false;
}

function pageText(page) {
  const body = page.text.slice(0, MAX_PAGE_CHARS);
  const cut = page.truncated || page.text.length > body.length;
  return {
    cut,
    text: [
      page.title, page.url, '',
      ...(page.selection ? ['Selected text:', page.selection, ''] : []),
      body,
      ...(cut ? ['', '[The page text was cut off here because it is very long.]'] : []),
    ].join('\n'),
  };
}

/**
 * Writes a prompt, and the text of a page when there is one, into claude.ai's message field.
 * @returns {Promise<'ok'|'cut'|'copied'|'empty'|'gone'>} 'copied': no field found, the text is on the clipboard instead
 */
async function insert(id, { prompt = '', page = null } = {}) {
  const wc = webContents.fromId(Number(id));
  if (!wc || wc.isDestroyed() || !isPanel(wc)) return 'gone';
  const context = page && (page.text || page.selection) ? pageText(page) : null;
  if (page && !context && !prompt) return 'empty';
  if (!(await composerReady(wc))) {
    clipboard.writeText([prompt, context?.text].filter(Boolean).join('\n\n'));
    return 'copied';
  }
  wc.focus();
  if (context) {
    if (!(await run(wc, paste(context.text)))) await wc.insertText(context.text);
    await sleep(120);
    await run(wc, FOCUS);
  }
  if (prompt) await wc.insertText(prompt);
  return context?.cut ? 'cut' : 'ok';
}

module.exports = { HOME, MARK, claim, onAttached, isPanel, insert };
