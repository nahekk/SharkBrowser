'use strict';
/*
 * Chrome extensions for normal windows.
 *
 *  - electron-chrome-web-store lets the Chrome Web Store install, update and
 *    remove extensions (it talks to chromewebstore.google.com directly);
 *  - electron-chrome-extensions provides the chrome.tabs / windows / action /
 *    contextMenus APIs and the extension popups.
 *
 * Extensions only run in the normal profile (persist:shark). Private and Tor
 * windows never load them, like Chrome's default for incognito.
 * Both libraries are required lazily, after app "ready", so they do not
 * register their own privileged schemes (main.js registers "crx").
 */
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, Menu, dialog, nativeImage, webContents } = require('electron');
const { JsonStore } = require('./store');
const bus = require('./bus');
const i18n = require('./i18n');

const STORE_URL = 'https://chromewebstore.google.com/';
const store = new JsonStore('extensions', { pinned: [], disabled: [], autoUpdate: true });

let crx = null; // ElectronChromeExtensions instance
let ses = null;
let ready = false;
const extensionsPath = () => path.join(app.getPath('userData'), 'Extensions');
const pendingInstalls = new Set();
const pendingConfirms = new Map(); // reqId -> resolve
let confirmSeq = 0;
const attachWaiters = new Map(); // host wc id -> [resolve]

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

function loaded() {
  if (!ses) return [];
  return (ses.extensions || ses).getAllExtensions();
}

function windowsMod() {
  return require('./windows');
}

function compareVersions(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

/** Newest installed version folder of an extension, or null. */
function installedPath(id) {
  const dir = path.join(extensionsPath(), id);
  let best = null;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const full = path.join(dir, entry.name);
      const manifest = readManifest(full);
      if (!manifest) continue;
      if (!best || compareVersions(manifest.version, best.manifest.version) > 0) best = { path: full, manifest };
    }
  } catch { /* not installed */ }
  return best;
}

function readManifest(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  } catch {
    return null;
  }
}

function installedIds() {
  try {
    return fs.readdirSync(extensionsPath(), { withFileTypes: true }).filter((e) => e.isDirectory() && /^[a-p]{32}$/.test(e.name)).map((e) => e.name);
  } catch {
    return [];
  }
}

/** Resolves __MSG_name__ placeholders from the extension's default locale. */
function localized(dir, manifest, value) {
  const m = /^__MSG_(\w+)__$/.exec(value || '');
  if (!m) return value || '';
  const key = m[1].toLowerCase();
  const lang = require('./settings').get('language');
  const locales = [lang === 'pl' ? 'pl' : null, manifest.default_locale, 'en', 'en_US'].filter(Boolean);
  for (const loc of locales) {
    try {
      const messages = JSON.parse(fs.readFileSync(path.join(dir, '_locales', loc, 'messages.json'), 'utf8'));
      const hit = Object.entries(messages).find(([k]) => k.toLowerCase() === key);
      if (hit) return hit[1].message;
    } catch { /* try next */ }
  }
  return value;
}

function iconDataURL(dir, manifest, size = 32) {
  const icons = manifest.icons || manifest.action?.default_icon || manifest.browser_action?.default_icon;
  let file = null;
  if (typeof icons === 'string') file = icons;
  else if (icons && typeof icons === 'object') {
    const sizes = Object.keys(icons).map(Number).filter(Boolean).sort((a, b) => a - b);
    const pick = sizes.find((s) => s >= size * 2) || sizes[sizes.length - 1];
    file = pick ? icons[pick] : null;
  }
  if (!file) return null;
  try {
    const img = nativeImage.createFromPath(path.join(dir, file.replace(/^\//, '')));
    if (img.isEmpty()) return null;
    return img.resize({ width: size * 2, height: size * 2, quality: 'best' }).toDataURL();
  } catch {
    return null;
  }
}

function describe(dir, manifest, id, enabled) {
  const action = manifest.action || manifest.browser_action;
  const options = manifest.options_ui?.page || manifest.options_page;
  return {
    id,
    name: localized(dir, manifest, manifest.name),
    description: localized(dir, manifest, manifest.description).slice(0, 300),
    version: manifest.version,
    enabled,
    pinned: store.data.pinned.includes(id),
    hasAction: Boolean(action),
    optionsUrl: options ? `chrome-extension://${id}/${options.replace(/^\//, '')}` : null,
    homepage: manifest.homepage_url || `${STORE_URL}detail/${id}`,
    icon: iconDataURL(dir, manifest),
  };
}

/** Name and icon of an extension folder in another browser's profile (see importer.js). */
function describeFolder(dir, manifest) {
  return { name: localized(dir, manifest, manifest.name), icon: iconDataURL(dir, manifest), };
}

/** Every installed extension, enabled or not, sorted by name. */
function list() {
  const out = [];
  const seen = new Set();
  for (const ext of loaded()) {
    seen.add(ext.id);
    out.push(describe(ext.path, ext.manifest, ext.id, true));
  }
  for (const id of installedIds()) {
    if (seen.has(id)) continue;
    const found = installedPath(id);
    if (found) out.push(describe(found.path, found.manifest, id, false));
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function changed() {
  const payload = list();
  for (const info of windowsMod().all()) {
    if (info.kind === 'normal' && !info.win.isDestroyed()) info.win.webContents.send('ext:changed', payload);
  }
  bus.toPages('ext:changed', payload);
}

/* ------------------------------------------------------------------ */
/* Loading                                                            */
/* ------------------------------------------------------------------ */

async function loadOne(dir) {
  const exts = ses.extensions || ses;
  const ext = await exts.loadExtension(dir, { allowFileAccess: false });
  if (ext.manifest.manifest_version === 3 && ext.manifest.background?.service_worker) {
    await ses.serviceWorkers.startWorkerForScope(`chrome-extension://${ext.id}`).catch(() => {});
  }
  return ext;
}

async function loadInstalled() {
  for (const id of installedIds()) {
    if (store.data.disabled.includes(id)) continue;
    const found = installedPath(id);
    if (!found) continue;
    try {
      await loadOne(found.path);
    } catch (err) {
      console.warn(`[extensions] could not load ${id}:`, err.message);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Install confirmation (shown in the window that asked)              */
/* ------------------------------------------------------------------ */

const PERMISSION_KEYS = {
  tabs: 'ext.perm.tabs',
  history: 'ext.perm.history',
  bookmarks: 'ext.perm.bookmarks',
  downloads: 'ext.perm.downloads',
  clipboardRead: 'ext.perm.clipboard',
  clipboardWrite: 'ext.perm.clipboard',
  notifications: 'ext.perm.notifications',
  nativeMessaging: 'ext.perm.nativeMessaging',
  privacy: 'ext.perm.privacy',
  proxy: 'ext.perm.privacy',
  management: 'ext.perm.management',
  cookies: 'ext.perm.cookies',
  webRequest: 'ext.perm.webRequest',
  declarativeNetRequest: 'ext.perm.blockContent',
  geolocation: 'ext.perm.location',
};

function permissionWarnings(manifest) {
  const perms = [...(manifest.permissions || []), ...(manifest.optional_permissions || [])].filter((p) => typeof p === 'string');
  const hosts = [...(manifest.host_permissions || []), ...perms.filter((p) => p.includes('://') || p === '<all_urls>'), ...((manifest.content_scripts || []).flatMap((c) => c.matches || []))];
  const out = [];
  const all = hosts.some((h) => h === '<all_urls>' || /^(\*|https?):\/\/\*\/\*$/.test(h));
  if (all) out.push({ key: 'ext.perm.allSites' });
  else {
    const named = [...new Set(hosts.map((h) => h.replace(/^[^:]+:\/\/(\*\.)?/, '').replace(/\/.*$/, '')).filter(Boolean))];
    if (named.length) out.push({ key: 'ext.perm.someSites', sites: named.slice(0, 4).join(', '), more: Math.max(0, named.length - 4) });
  }
  const seen = new Set();
  for (const p of perms) {
    const key = PERMISSION_KEYS[p];
    if (key && !seen.has(key)) {
      seen.add(key);
      out.push({ key });
    }
  }
  return out;
}

function uiForFrame(frame, browserWindow) {
  try {
    const wc = frame && webContents.fromFrame(frame);
    const host = wc?.hostWebContents;
    if (host && bus.isUI(host)) return host;
  } catch { /* frame gone */ }
  const win = browserWindow || windowsMod().targetNormalWindow();
  return win && !win.isDestroyed() && bus.isUI(win.webContents) ? win.webContents : null;
}

async function beforeInstall({ id, localizedName, manifest, icon, frame, browserWindow }) {
  const ui = uiForFrame(frame, browserWindow);
  const details = {
    id,
    name: localizedName || manifest.name,
    icon: icon && !icon.isEmpty() ? icon.resize({ width: 64, height: 64, quality: 'best' }).toDataURL() : null,
    warnings: permissionWarnings(manifest),
  };
  let allow;
  if (ui) {
    const reqId = ++confirmSeq;
    allow = await new Promise((resolve) => {
      pendingConfirms.set(reqId, resolve);
      ui.send('ext:confirm', { reqId, ...details });
      ui.once('destroyed', () => {
        if (pendingConfirms.delete(reqId)) resolve(false);
      });
    });
  } else {
    const { response } = await dialog.showMessageBox({
      type: 'question',
      buttons: [i18n.t('ext.add'), i18n.t('common.cancel')],
      defaultId: 0,
      cancelId: 1,
      message: i18n.t('ext.confirmTitle', { name: details.name }),
    });
    allow = response === 0;
  }
  if (allow) {
    pendingInstalls.add(id);
    // The Web Store skips loading when the id was disabled before; forget that.
    store.data.disabled = store.data.disabled.filter((x) => x !== id);
    store.save();
  }
  return { action: allow ? 'allow' : 'deny' };
}

function respondConfirm(reqId, allow) {
  const resolve = pendingConfirms.get(reqId);
  if (!resolve) return;
  pendingConfirms.delete(reqId);
  resolve(Boolean(allow));
}

/* ------------------------------------------------------------------ */
/* Tabs and windows for the chrome.* APIs                             */
/* ------------------------------------------------------------------ */

/** Opens a tab in a Shark window and waits for its webContents. */
function openTabIn(win, url, active) {
  return new Promise((resolve, reject) => {
    const host = win.webContents;
    const list = attachWaiters.get(host.id) || [];
    const timer = setTimeout(() => reject(new Error('Tab did not open')), 6000);
    list.push((wc) => {
      clearTimeout(timer);
      resolve(wc);
    });
    attachWaiters.set(host.id, list);
    host.send('tab:open', { url, background: !active, space: 'default' }); // extensions run in the default space
  });
}

/** Called by windows.js when a normal window attaches a tab. */
function onTabAttached(win, guest) {
  if (!crx || guest.session !== ses) return;
  try {
    crx.addTab(guest, win);
  } catch (err) {
    console.warn('[extensions] addTab failed:', err.message);
  }
  const list = attachWaiters.get(win.webContents.id);
  const resolve = list?.shift();
  if (resolve) resolve(guest);
}

function selectTab(wc) {
  if (!crx || !wc || wc.isDestroyed() || wc.session !== ses) return;
  try { crx.selectTab(wc); } catch { /* not tracked yet */ }
}

function contextMenuItems(wc, params) {
  if (!crx || wc.session !== ses) return [];
  try {
    return crx.getContextMenuItems(wc, params);
  } catch {
    return [];
  }
}

// The library also calls removeTab from the tab's 'destroyed' event, when the tab is already gone.
function hostOf(wc) {
  if (!wc || wc.isDestroyed()) return null;
  const host = wc.hostWebContents;
  return host && !host.isDestroyed() ? host : null;
}

/* ------------------------------------------------------------------ */
/* Init                                                               */
/* ------------------------------------------------------------------ */

async function init(session) {
  ses = session;
  const { ElectronChromeExtensions } = require('electron-chrome-extensions');
  const { installChromeWebStore } = require('electron-chrome-web-store');
  const windows = windowsMod();

  crx = new ElectronChromeExtensions({
    session: ses,
    async createTab(details) {
      let win = details.windowId ? BrowserWindow.fromId(details.windowId) : null;
      if (!win || win.isDestroyed() || windows.infoFor(win.webContents)?.kind !== 'normal') win = windows.targetNormalWindow();
      if (!win) win = await windows.createWindow({ kind: 'normal', urls: [] });
      const wc = await openTabIn(win, details.url || 'shark://newtab/', details.active !== false);
      if (details.active !== false) {
        if (win.isMinimized()) win.restore();
        win.focus();
      }
      return [wc, win];
    },
    selectTab(tab) {
      const host = hostOf(tab);
      if (host) host.send('tab:select', { tabId: tab.id });
    },
    removeTab(tab) {
      const host = hostOf(tab);
      if (host) host.send('tab:close', { tabId: tab.id });
    },
    async createWindow(details) {
      const urls = (Array.isArray(details.url) ? details.url : [details.url]).filter((u) => typeof u === 'string' && u);
      if (details.type === 'popup' || details.type === 'panel') {
        const popup = new BrowserWindow({
          width: Math.max(200, Math.min(1200, details.width || 420)),
          height: Math.max(200, Math.min(1000, details.height || 600)),
          ...(Number.isFinite(details.left) && Number.isFinite(details.top) ? { x: details.left, y: details.top } : {}),
          autoHideMenuBar: true,
          icon: require('./paths').ICON,
          webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false },
        });
        popup.setMenu(null);
        if (urls[0]) popup.loadURL(urls[0]);
        if (details.focused !== false) popup.focus();
        return popup;
      }
      return windows.createWindow({ kind: 'normal', urls });
    },
    removeWindow(win) {
      if (!win.isDestroyed()) win.close();
    },
    assignTabDetails(details, tab) {
      details.incognito = false;
      const host = hostOf(tab);
      if (host) details.windowId = BrowserWindow.fromWebContents(host)?.id ?? details.windowId;
    },
    async requestPermissions() {
      return true;
    },
  });
  ElectronChromeExtensions.handleCRXProtocol(require('electron').session.defaultSession);
  // Registered after the library's own preloads, so it sees the completed `chrome` object.
  const { CRX_ALIAS_PRELOAD } = require('./paths');
  ses.registerPreloadScript({ id: 'shark-crx-browser-alias', type: 'frame', filePath: CRX_ALIAS_PRELOAD });
  ses.registerPreloadScript({ id: 'shark-crx-browser-alias-sw', type: 'service-worker', filePath: CRX_ALIAS_PRELOAD });

  // Toolbar buttons follow the extensions' action state.
  const actionApi = crx.api?.browserAction;
  if (actionApi?.observers instanceof Set) {
    let timer = null;
    actionApi.observers.add({
      isDestroyed: () => false,
      send: () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          for (const info of windows.all()) if (info.kind === 'normal' && !info.win.isDestroyed()) info.win.webContents.send('ext:actions');
        }, 30);
      },
    });
  }

  await installChromeWebStore({
    session: ses,
    extensionsPath: extensionsPath(),
    loadExtensions: false,
    allowUnpackedExtensions: false,
    autoUpdate: store.data.autoUpdate,
    minimumManifestVersion: 3,
    beforeInstall,
  });

  const exts = ses.extensions || ses;
  exts.on('extension-loaded', (_event, ext) => {
    if (pendingInstalls.delete(ext.id)) {
      if (!store.data.pinned.includes(ext.id) && (ext.manifest.action || ext.manifest.browser_action)) {
        store.data.pinned.push(ext.id);
        store.save();
      }
      const info = describe(ext.path, ext.manifest, ext.id, true);
      for (const w of windows.all()) if (w.kind === 'normal' && !w.win.isDestroyed()) w.win.webContents.send('ext:installed', { id: info.id, name: info.name });
    }
    if (ready) changed();
  });
  exts.on('extension-unloaded', () => {
    if (ready) changed();
  });

  await loadInstalled();
  ready = true;
  changed();
}

/* ------------------------------------------------------------------ */
/* Actions from the UI and shark://extensions                         */
/* ------------------------------------------------------------------ */

function actionState() {
  if (!crx) return { activeTabId: -1, actions: [] };
  try {
    return crx.api.browserAction.getState();
  } catch {
    return { activeTabId: -1, actions: [] };
  }
}

function activate(sender, details) {
  if (!crx) return;
  const rect = details?.anchorRect || {};
  crx.api.browserAction.activate({ type: 'frame', sender }, {
    eventType: details?.eventType === 'contextmenu' ? 'contextmenu' : 'click',
    extensionId: String(details?.id || ''),
    tabId: Number.isInteger(details?.tabId) ? details.tabId : -1,
    alignment: 'bottom left',
    anchorRect: { x: Number(rect.x) || 0, y: Number(rect.y) || 0, width: Number(rect.width) || 0, height: Number(rect.height) || 0 },
  });
}

function setPinned(id, pinned) {
  const set = new Set(store.data.pinned);
  if (pinned) set.add(id);
  else set.delete(id);
  store.data.pinned = [...set];
  store.save();
  changed();
}

function reorderPinned(ids) {
  const valid = ids.filter((id) => store.data.pinned.includes(id));
  store.data.pinned = [...new Set([...valid, ...store.data.pinned])];
  store.save();
  changed();
}

async function setEnabled(id, enabled) {
  const exts = ses.extensions || ses;
  if (enabled) {
    store.data.disabled = store.data.disabled.filter((x) => x !== id);
    store.save();
    const found = installedPath(id);
    if (found && !exts.getExtension(id)) await loadOne(found.path).catch(() => {});
  } else {
    if (!store.data.disabled.includes(id)) store.data.disabled.push(id);
    store.save();
    if (exts.getExtension(id)) exts.removeExtension(id);
  }
  changed();
}

async function remove(id) {
  const { uninstallExtension } = require('electron-chrome-web-store');
  await uninstallExtension(id, { session: ses, extensionsPath: extensionsPath() });
  store.data.pinned = store.data.pinned.filter((x) => x !== id);
  store.data.disabled = store.data.disabled.filter((x) => x !== id);
  store.save();
  changed();
}

/** Installs an extension the user had in another browser. Nothing happens when it is here already. */
async function installFromStore(id, { pinned = false } = {}) {
  if (!ready) throw new Error('NOT_READY');
  if (!installedPath(id)) {
    const { installExtension } = require('electron-chrome-web-store');
    const ext = await installExtension(id, { session: ses, extensionsPath: extensionsPath(), loadExtensionOptions: { allowFileAccess: false } });
    if (ext?.manifest.manifest_version === 3 && ext.manifest.background?.service_worker) {
      await ses.serviceWorkers.startWorkerForScope(`chrome-extension://${id}`).catch(() => {});
    }
  }
  store.data.disabled = store.data.disabled.filter((x) => x !== id);
  if (pinned && !store.data.pinned.includes(id)) store.data.pinned.push(id);
  store.save();
  changed();
}

async function checkUpdates() {
  const { updateExtensions } = require('electron-chrome-web-store');
  await updateExtensions(ses);
  changed();
  return true;
}

function setAutoUpdate(value) {
  store.data.autoUpdate = Boolean(value);
  store.save();
}

/** Native menu for a toolbar extension button. Resolves the chosen action. */
function contextMenu(sender, id) {
  const info = list().find((e) => e.id === id);
  if (!info) return Promise.resolve(null);
  const t = i18n.t;
  return new Promise((resolve) => {
    let chosen = null;
    const pick = (a) => () => { chosen = a; };
    Menu.buildFromTemplate([
      { label: info.name, click: pick('homepage') },
      { type: 'separator' },
      { label: t('ext.options'), enabled: Boolean(info.optionsUrl), click: pick('options') },
      { label: info.pinned ? t('ext.unpin') : t('ext.pin'), click: pick(info.pinned ? 'unpin' : 'pin') },
      { label: t('ext.remove'), click: pick('remove') },
      { type: 'separator' },
      { label: t('ext.manage'), click: pick('manage') },
    ]).popup({
      window: BrowserWindow.fromWebContents(sender),
      callback: () => setImmediate(() => resolve(chosen)),
    });
  });
}

module.exports = {
  init,
  list,
  describeFolder,
  installFromStore,
  actionState,
  activate,
  setPinned,
  reorderPinned,
  setEnabled,
  remove,
  checkUpdates,
  setAutoUpdate,
  autoUpdate: () => store.data.autoUpdate,
  respondConfirm,
  onTabAttached,
  selectTab,
  contextMenuItems,
  contextMenu,
  STORE_URL,
  isReady: () => ready,
};
