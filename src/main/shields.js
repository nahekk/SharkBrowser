'use strict';
/*
 * Shark Shields: ad & tracker blocking (Ghostery engine with EasyList /
 * EasyPrivacy based lists), HTTPS upgrades, cookie containers (cookies.js) and
 * Global Privacy Control. Electron allows a single webRequest listener per
 * event, so everything runs through one pipeline here.
 */
const fs = require('node:fs');
const path = require('node:path');
const { app, net, ipcMain, webContents } = require('electron');
const { ElectronBlocker, Request } = require('@ghostery/adblocker-electron');
const { getDomain, getHostname } = require('tldts');
const cookies = require('./cookies');
const settings = require('./settings');
const { stats, sites } = require('./data');
const useragent = require('./useragent');

const COSMETIC_PRELOAD = require.resolve('@ghostery/adblocker-electron-preload');
const LIST_MAX_AGE = 3 * 86400e3;

/*
 * Exceptions added on top of the prebuilt lists. Netflix: EasyPrivacy blocks
 * its first-party logging endpoints (/log/, ichnaea, cadmium logblobs), which
 * its pages then retry over and over; Brave's standard mode, which leaves
 * first-party requests alone, lets them through as well. Only on Netflix's
 * own pages: elsewhere these hosts stay blocked.
 */
const NETFLIX_HOSTS = ['netflix.com', 'netflix.net', 'nflxvideo.net', 'nflxext.com', 'nflximg.net', 'nflximg.com', 'nflxso.net'];
const EXCEPTIONS = NETFLIX_HOSTS.map((host) => `@@||${host}^$domain=netflix.com`);

let engine = null;
let engineMode = null;
let loading = null;
let retryTimer = null;

const tabStats = new Map(); // webContentsId -> { blocked, hosts: Map<host, count> }
const notifyTimers = new Map();
const httpsExceptions = new Set();
const pendingUpgrades = new Map(); // host -> { original, time }

const hostOf = (url) => {
  try { return new URL(url).hostname; } catch { return ''; }
};

function topUrlOf(details) {
  const wc = details.webContents;
  if (!wc || wc.isDestroyed()) return '';
  try { return wc.getURL(); } catch { return ''; }
}

/* ------------------------------------------------------------------ */
/* Engine                                                             */
/* ------------------------------------------------------------------ */

async function loadEngine() {
  const mode = settings.get('shields.adblock');
  clearTimeout(retryTimer);
  if (mode === 'off') {
    engine = null;
    engineMode = mode;
    return;
  }
  const file = path.join(app.getPath('userData'), `adblock-${mode}.bin`);
  try {
    if (Date.now() - fs.statSync(file).mtimeMs > LIST_MAX_AGE) fs.unlinkSync(file);
  } catch { /* no cache yet */ }
  const caching = {
    path: file,
    read: (p) => fs.promises.readFile(p),
    write: (p, buf) => fs.promises.writeFile(p, buf),
  };
  const fetchImpl = (url, init) => net.fetch(url, init);
  try {
    const next = mode === 'aggressive'
      ? await ElectronBlocker.fromPrebuiltFull(fetchImpl, caching)
      : await ElectronBlocker.fromPrebuiltAdsAndTracking(fetchImpl, caching);
    next.updateFromDiff({ added: EXCEPTIONS });
    engine = next;
    engineMode = mode;
    console.log(`[shields] filter engine ready (${mode})`);
  } catch (err) {
    console.warn('[shields] could not load filter lists, retrying in 2 min:', err.message);
    retryTimer = setTimeout(reload, 2 * 60e3);
  }
}

function reload() {
  if (!loading) loading = loadEngine().finally(() => { loading = null; });
  return loading;
}

/* ------------------------------------------------------------------ */
/* Per-tab counters                                                   */
/* ------------------------------------------------------------------ */

function recordBlock(wcId, url) {
  stats.addBlocked(1);
  if (!wcId) return;
  let entry = tabStats.get(wcId);
  if (!entry) {
    entry = { blocked: 0, hosts: new Map() };
    tabStats.set(wcId, entry);
  }
  entry.blocked += 1;
  const host = hostOf(url);
  entry.hosts.set(host, (entry.hosts.get(host) || 0) + 1);
  scheduleNotify(wcId);
}

function scheduleNotify(wcId) {
  if (notifyTimers.has(wcId)) return;
  notifyTimers.set(wcId, setTimeout(() => {
    notifyTimers.delete(wcId);
    const wc = webContents.fromId(wcId);
    const host = wc && !wc.isDestroyed() ? wc.hostWebContents : null;
    if (host && !host.isDestroyed()) host.send('shields:count', wcId, tabStats.get(wcId)?.blocked || 0);
  }, 250));
}

function resetTab(wcId) {
  tabStats.delete(wcId);
  scheduleNotify(wcId);
}

function tabInfo(wcId) {
  const entry = tabStats.get(wcId);
  const hosts = entry ? [...entry.hosts.entries()].sort((a, b) => b[1] - a[1]).map(([host, count]) => ({ host, count })) : [];
  return { blocked: entry?.blocked || 0, hosts };
}

/* ------------------------------------------------------------------ */
/* HTTPS upgrades                                                     */
/* ------------------------------------------------------------------ */

function upgradeURL(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  const host = u.hostname;
  if (u.port) return null; // custom ports usually mean a dev server
  if (!host.includes('.') || host.endsWith('.local') || host.endsWith('.onion') || host.endsWith('.localhost')) return null;
  if (/^[\d.]+$/.test(host) || host.startsWith('[')) return null; // IP addresses
  if (httpsExceptions.has(host)) return null;
  u.protocol = 'https:';
  return u.href;
}

/** Called when a main-frame load fails; returns the http:// fallback if this was an upgrade. */
function upgradeFallback(failedUrl, errorCode) {
  const host = hostOf(failedUrl);
  const pending = pendingUpgrades.get(host);
  if (!pending || Date.now() - pending.time > 60e3) return null;
  // -105 NAME_NOT_RESOLVED / -106 INTERNET_DISCONNECTED would fail over http too.
  if (errorCode > -100 || errorCode <= -400 || errorCode === -105 || errorCode === -106) return null;
  pendingUpgrades.delete(host);
  httpsExceptions.add(host);
  return pending.original;
}

/** The upgraded page loaded fine: forget the pending fallback. */
function upgradeCommitted(url) {
  if (url.startsWith('https://')) pendingUpgrades.delete(hostOf(url));
}

/* ------------------------------------------------------------------ */
/* webRequest pipeline                                                */
/* ------------------------------------------------------------------ */

function makeRequest(details, topUrl) {
  return Request.fromRawDetails({
    _originalRequestDetails: details,
    requestId: String(details.id),
    sourceUrl: details.referrer || topUrl || '',
    tabId: details.webContentsId,
    type: details.resourceType || 'other',
    url: details.url,
  });
}

function shieldsActiveFor(topUrl) {
  if (!topUrl || !/^https?:/i.test(topUrl)) return false;
  return !sites.shieldsDown(hostOf(topUrl));
}

/** What happens to cookies of other sites on this page: 'container', 'block' or 'allow' (see cookies.js). */
function cookiePolicy(topUrl) {
  return shieldsActiveFor(topUrl) ? settings.get('shields.cookies') : 'allow';
}

function onBeforeRequest(details, callback) {
  const { url, resourceType } = details;

  if (resourceType === 'mainFrame') {
    if (url.startsWith('http://') && details.method === 'GET' && settings.get('shields.httpsOnly')) {
      const upgraded = upgradeURL(url);
      if (upgraded) {
        pendingUpgrades.set(hostOf(upgraded), { original: url, time: Date.now() });
        stats.addUpgrade();
        callback({ redirectURL: upgraded });
        return;
      }
    }
    callback({});
    return;
  }

  if (!engine || !/^(https?|wss?):/i.test(url)) {
    callback({});
    return;
  }
  const topUrl = topUrlOf(details);
  if (!shieldsActiveFor(topUrl)) {
    callback({});
    return;
  }
  try {
    const request = makeRequest(details, topUrl);
    if (request.type === 'other') request.guessTypeOfRequest();
    const { redirect, match } = engine.match(request);
    if (redirect) {
      recordBlock(details.webContentsId, url);
      callback({ redirectURL: redirect.dataUrl });
      return;
    }
    if (match) {
      recordBlock(details.webContentsId, url);
      callback({ cancel: true });
      return;
    }
  } catch (err) {
    console.warn('[shields] match failed:', err.message);
  }
  callback({});
}

function onBeforeSendHeaders(details, callback, ses) {
  const headers = details.requestHeaders;
  useragent.applyToHeaders(details, details.resourceType === 'mainFrame' ? details.url : topUrlOf(details), headers);
  if (settings.get('shields.sendGPC')) headers['Sec-GPC'] = '1';
  if (settings.get('privacy.doNotTrack')) headers.DNT = '1';
  const done = () => callback({ requestHeaders: headers });
  if (details.resourceType === 'mainFrame') {
    done();
    return;
  }
  const topUrl = topUrlOf(details);
  const lookup = cookies.onRequest(details, ses, topUrl, cookiePolicy(topUrl), headers);
  if (lookup) lookup.then(done);
  else done();
}

function onHeadersReceived(details, callback, ses) {
  const headers = details.responseHeaders || {};
  if (details.resourceType === 'mainFrame') {
    addPolicies(details, headers, false, callback);
    return;
  }
  const topUrl = topUrlOf(details);
  const changed = cookies.onResponse(details, ses, topUrl, cookiePolicy(topUrl), headers);
  if (changed instanceof Promise) changed.then((value) => addPolicies(details, headers, value, callback));
  else addPolicies(details, headers, changed, callback);
}

/** Adds the filter lists' content security policies to pages and frames, then answers the request. */
function addPolicies(details, headers, changed, callback) {
  const { resourceType } = details;

  if (engine && (resourceType === 'mainFrame' || resourceType === 'subFrame')) {
    const topUrl = resourceType === 'mainFrame' ? details.url : topUrlOf(details);
    if (shieldsActiveFor(topUrl)) {
      try {
        const csp = engine.getCSPDirectives(makeRequest(details, topUrl));
        if (csp) {
          const policies = csp.split(';').map((p) => p.trim()).filter(Boolean);
          for (const name of Object.keys(headers)) {
            if (name.toLowerCase() === 'content-security-policy') {
              policies.push(...headers[name]);
              delete headers[name];
            }
          }
          headers['content-security-policy'] = [policies.join(';')];
          changed = true;
        }
      } catch { /* ignore */ }
    }
  }

  callback(changed ? { responseHeaders: headers } : {});
}

/* ------------------------------------------------------------------ */
/* Setup                                                              */
/* ------------------------------------------------------------------ */

let ipcReady = false;

/*
 * ElectronBlocker.onInjectCosmeticFilters, except that each scriptlet runs in
 * a function scope of its own. Each one carries its own copy of uBO's helpers;
 * run as plain scripts, those become globals that the next scriptlet replaces,
 * and the Function.prototype.toString wrappers installed by the copies of
 * proxyApplyFn then call one another in a loop: any fn.toString() on the page
 * throws "Maximum call stack size exceeded" (Netflix stops with error
 * NSES-UHX). In its own scope each copy only refers to itself, and nothing
 * leaks into the page's globals. (One shared scope does not work: some
 * helpers are classes, which cannot be declared twice.)
 */
function injectCosmetics(event, url, msg) {
  const firstRun = msg === undefined; // later calls carry the classes/ids/hrefs found in the DOM
  const { active, styles, scripts } = engine.getCosmeticsFilters({
    domain: getDomain(url) || '',
    hostname: getHostname(url) || '',
    url,
    classes: msg?.classes,
    hrefs: msg?.hrefs,
    ids: msg?.ids,
    getBaseRules: firstRun,
    getInjectionRules: firstRun,
    getExtendedRules: false,
    getRulesFromHostname: firstRun,
    getRulesFromDOM: !firstRun,
    callerContext: { frameId: event.frameId, processId: event.processId, lifecycle: msg?.lifecycle },
  });
  if (active === false) return;
  const wc = event.sender;
  if (styles.length) wc.insertCSS(styles, { cssOrigin: 'user' }).catch(() => {});
  for (const script of scripts) {
    wc.executeJavaScript(`(function () {\n${script}\n})();`, true)
      .catch((err) => console.warn('[shields] scriptlet failed:', err.message));
  }
}

function initIpc() {
  if (ipcReady) return;
  ipcReady = true;
  // Channels used by Ghostery's cosmetic-filtering preload inside web pages.
  ipcMain.handle('@ghostery/adblocker/inject-cosmetic-filters', async (event, url, msg) => {
    if (!engine || typeof url !== 'string' || !/^https?:/i.test(url)) return undefined;
    let topUrl = '';
    try { topUrl = event.sender.getURL(); } catch { return undefined; }
    if (!shieldsActiveFor(topUrl)) return undefined;
    return injectCosmetics(event, url, msg);
  });
  ipcMain.handle('@ghostery/adblocker/is-mutation-observer-enabled', async () => Boolean(engine?.config?.enableMutationObserver));
}

function attach(ses) {
  initIpc();
  ses.registerPreloadScript({ type: 'frame', filePath: COSMETIC_PRELOAD });
  const filter = { urls: ['<all_urls>'] };
  ses.webRequest.onBeforeRequest(filter, onBeforeRequest);
  ses.webRequest.onBeforeSendHeaders(filter, (details, callback) => onBeforeSendHeaders(details, callback, ses));
  ses.webRequest.onHeadersReceived(filter, (details, callback) => onHeadersReceived(details, callback, ses));
}

function init() {
  reload();
  // Refresh lists once a day for long-running sessions.
  setInterval(reload, 24 * 3600e3).unref?.();
  settings.events.on('changed', (key) => {
    if (key === 'shields.adblock') reload();
  });
}

module.exports = {
  init,
  attach,
  reload,
  resetTab,
  tabInfo,
  upgradeFallback,
  upgradeCommitted,
  cookiePolicy,
  isReady: () => Boolean(engine),
  mode: () => engineMode,
};
