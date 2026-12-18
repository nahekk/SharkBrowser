'use strict';
/*
 * Widevine, from the castLabs build of Electron (ECS). The CDM is a Chromium
 * component that ECS downloads and keeps up to date; stock Electron has none.
 *
 * Pages report their EME (Encrypted Media Extensions) calls from page-preload.js.
 * When protected playback starts, the tab's window shows "Shark using Widevine.";
 * when Widevine fails, it shows "Shark cannot use Widevine".
 *
 * Widevine is never offered in Tor windows (like Tor Browser), nor when the user
 * turns off "Protected content" in settings.
 */
const electron = require('electron');
const { ipcMain } = electron;
const bus = require('./bus');
const sessions = require('./sessions');
const settings = require('./settings');

const components = electron.components || null; // only in castLabs builds
const WIDEVINE_ID = components?.WIDEVINE_CDM_ID || 'oimompecagnajdejgnnjijobebaeigek';
// A license request the page never answers within this time means the license server
// refused us (typically a missing VMP signature), which players don't report to us.
const LICENSE_TIMEOUT_MS = 15e3;
// First launch downloads the CDM (~20 MB): pages that ask for Widevine meanwhile are reloaded when it lands.
const INSTALL_WAIT_MS = 90e3;

let state = components ? 'pending' : 'unsupported'; // pending | ready | failed | unsupported
let ready = Promise.resolve(false);

function cdmStatus() {
  try {
    return components?.status()?.[WIDEVINE_ID] || null;
  } catch {
    return null;
  }
}

function start() {
  if (!components) {
    console.warn('[widevine] not available: this is not a castLabs (ECS) build of Electron');
    return;
  }
  ready = components.whenReady([WIDEVINE_ID]).then(() => {
    state = 'ready';
    const s = cdmStatus();
    console.log(`[widevine] ready: ${s?.title || 'Widevine CDM'} ${s?.version || ''} (${s?.status || '?'})`);
    return true;
  }, (err) => {
    state = 'failed';
    const details = (err?.errors || []).map((e) => e?.detail || e?.message || String(e)).join('; ');
    console.error('[widevine] CDM install failed:', err?.message || err, details);
    return false;
  });
}

/** Widevine allowed in this tab? Tor windows never; elsewhere the "Protected content" setting. */
function allowedFor(wc) {
  if (!wc || wc.isDestroyed() || bus.isUI(wc)) return false;
  const kind = sessions.kindOf(wc.session);
  if (!kind || kind === 'tor') return false;
  return settings.get('privacy.protectedContent') !== false;
}

/* Per page (main-frame document) state, reset on every cross-document navigation. */
const pages = new WeakMap();

function pageOf(wc) {
  let page = pages.get(wc);
  if (!page) {
    page = { shown: new Set(), timer: null, waiting: false };
    pages.set(wc, page);
    wc.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      const p = pages.get(wc);
      if (!p) return;
      clearTimeout(p.timer);
      pages.set(wc, { shown: new Set(), timer: null, waiting: false });
    });
    wc.once('destroyed', () => clearTimeout(pages.get(wc)?.timer));
  }
  return page;
}

/** One notice of each kind per page; an error replaces a pending "using". */
function notify(wc, type) {
  if (wc.isDestroyed()) return;
  const page = pageOf(wc);
  if (page.shown.has(type) || (type === 'using' && page.shown.has('error'))) return;
  clearTimeout(page.timer);
  page.shown.add(type);
  bus.toHostOf(wc, 'drm:notice', { tabId: wc.id, type });
}

async function onAccessFailed(wc) {
  // With a working CDM a failed request is the site probing configurations
  // (robustness levels, codecs) it then drops; only an unusable CDM is our failure.
  if (state === 'ready') return;
  const page = pageOf(wc);
  if (state === 'pending') {
    if (page.waiting) return;
    page.waiting = true;
    const ok = await Promise.race([ready, new Promise((r) => setTimeout(() => r(false), INSTALL_WAIT_MS))]);
    if (wc.isDestroyed() || pages.get(wc) !== page) return; // navigated away meanwhile
    if (ok) {
      wc.reload();
      return;
    }
  }
  notify(wc, 'error');
}

function init() {
  start();

  // page-preload.js asks whether a page may use Widevine through 'page:policy' (passwords.js).

  ipcMain.on('page:drm', (event, what) => {
    const wc = event.sender;
    if (!wc || wc.isDestroyed() || bus.isUI(wc) || event.senderFrame !== wc.mainFrame) return;
    if (!allowedFor(wc) || typeof what !== 'string') return;
    const page = pageOf(wc);
    switch (what) {
      case 'session': // the CDM made a license request
        if (!page.timer && !page.shown.size) page.timer = setTimeout(() => notify(wc, 'error'), LICENSE_TIMEOUT_MS);
        break;
      case 'licensed': // a license was loaded: protected playback is on
        notify(wc, 'using');
        break;
      case 'keys-failed':
      case 'session-failed':
      case 'license-failed':
        notify(wc, 'error');
        break;
      case 'access-failed':
        onAccessFailed(wc);
        break;
      default:
        break;
    }
  });
}

function status() {
  const s = cdmStatus();
  return { state, version: s?.version || null, status: s?.status || null };
}

module.exports = { init, status, allowedFor };
