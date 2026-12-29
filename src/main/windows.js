'use strict';
const { app, BrowserWindow, nativeTheme, screen } = require('electron');
const sessions = require('./sessions');
const tor = require('./tor');
const bus = require('./bus');
const guests = require('./guests');
const claudePanel = require('./claude-panel');
const { session: sessionData } = require('./data');
const { UI_PRELOAD, ICON } = require('./paths');

const isMac = process.platform === 'darwin';
const windows = new Map(); // BrowserWindow.id -> info
let lastFocusedNormal = null;
let quitting = false;
let introPlayed = false; // the startup animation plays in the first window only

const TITLEBAR_HEIGHT = 40;
const overlayColors = new Map(); // window id -> { color, symbolColor }

const verticalTabs = () => require('./settings').get('appearance.tabLayout') === 'vertical';

/** Title bar height: smaller in compact density, and when maximized the tabs touch the screen edge (not on macOS). */
function titlebarHeight(win) {
  if (verticalTabs()) return require('./settings').get('appearance.density') === 'compact' ? 37 : 43; // the toolbar is the top row
  const base = require('./settings').get('appearance.density') === 'compact' ? 36 : TITLEBAR_HEIGHT;
  return !isMac && win && !win.isDestroyed() && win.isMaximized() && !win.isFullScreen() ? base - 6 : base;
}

/**
 * macOS: the traffic lights sit level with the tabs' icons and titles. The tabs hug the bottom of the
 * title bar (comfortable: 34 px tabs in 40 px, centre at 23 px; compact: 30 in 36, centre at 21 px)
 * and the buttons are about 13 px tall.
 */
function trafficLights() {
  if (verticalTabs()) return require('./settings').get('appearance.density') === 'compact' ? { x: 13, y: 12 } : { x: 14, y: 15 };
  return require('./settings').get('appearance.density') === 'compact' ? { x: 13, y: 14 } : { x: 14, y: 16 };
}

function refreshTrafficLights() {
  if (!isMac) return;
  for (const { win } of windows.values()) {
    if (!win.isDestroyed()) win.setWindowButtonPosition(trafficLights());
  }
}

function applyOverlay(win) {
  if (isMac || !win || win.isDestroyed()) return;
  const colors = overlayColors.get(win.id) || {};
  try {
    win.setTitleBarOverlay({ ...colors, height: titlebarHeight(win) });
  } catch { /* unsupported */ }
}

function setOverlayColors(win, colors) {
  overlayColors.set(win.id, colors);
  applyOverlay(win);
}

function refreshOverlays() {
  for (const info of windows.values()) applyOverlay(info.win);
}

function backgroundFor(kind) {
  if (kind === 'private') return '#1b1530';
  if (kind === 'tor') return '#170f2b';
  return nativeTheme.shouldUseDarkColors ? '#16181d' : '#eef1f6';
}

/** Windows open maximized (Settings > Get started), except a tab dragged out, which opens where it was dropped. */
function shouldMaximize(opts) {
  if (opts.at) return false;
  return Boolean(opts.maximized) || require('./settings').get('startMaximized') !== false;
}

function boundsFor(saved) {
  const area = screen.getPrimaryDisplay().workArea;
  const width = Math.min(Math.round(area.width * 0.82), 1440);
  const height = Math.min(Math.round(area.height * 0.86), 960);
  const fallback = { width, height, x: area.x + Math.round((area.width - width) / 2), y: area.y + Math.round((area.height - height) / 2) };
  if (!saved) return fallback;
  const visible = screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return saved.x < a.x + a.width - 80 && saved.x + saved.width > a.x + 80 && saved.y < a.y + a.height - 40 && saved.y + saved.height > a.y;
  });
  return visible ? saved : fallback;
}

/**
 * Opens a browser window.
 * @param {{kind?: 'normal'|'private'|'tor', urls?: string[], tabs?: object[], active?: number, bounds?: object}} opts
 */
async function createWindow(opts = {}) {
  const kind = opts.kind || 'normal';
  await sessions.get(kind);
  if (kind === 'tor') tor.start();

  const saved = opts.bounds || (kind === 'normal' ? sessionData.get().bounds : null);
  // opts.at: exact bounds, e.g. a tab dropped outside any window opens right under the cursor.
  const bounds = opts.at ? boundsFor(opts.at) : boundsFor(saved && windows.size === 0 ? saved : saved ? { ...saved, x: saved.x + 28, y: saved.y + 28 } : null);

  const win = new BrowserWindow({
    ...bounds,
    minWidth: 520,
    minHeight: 380,
    show: false,
    title: 'Shark',
    icon: ICON,
    backgroundColor: backgroundFor(kind),
    titleBarStyle: 'hidden',
    ...(isMac
      ? { trafficLightPosition: trafficLights() }
      : { titleBarOverlay: { color: backgroundFor(kind), symbolColor: '#c9d1e0', height: titlebarHeight(null) } }),
    webPreferences: {
      preload: UI_PRELOAD,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: true,
      plugins: true, // PDF viewer for the print preview
      spellcheck: false,
      backgroundThrottling: false,
    },
  });

  const info = {
    win,
    kind,
    init: { urls: opts.urls || [], tabs: opts.tabs || null, groups: opts.groups || [], active: opts.active || 0, space: opts.space || null, actives: opts.actives || null, intro: !introPlayed && kind === 'normal' },
    tabCount: 0, // reported by the UI (win:tabCount)
    allowClose: false, // set once the close dialog has been answered
    unresponsive: false,
    ready: false, // the UI listens for tab:open (ui:ready)
    queued: [], // URLs that arrived before that
  };
  introPlayed = true;
  windows.set(win.id, info);
  bus.registerUI(win.webContents);
  guests.attachShortcuts(win.webContents, () => win.webContents);

  if (shouldMaximize(opts)) win.maximize(); // also shows the window
  win.once('ready-to-show', () => win.show());
  win.on('unresponsive', () => { info.unresponsive = true; });
  win.on('responsive', () => { info.unresponsive = false; });
  // Closing the last window with 2+ tabs asks first (see confirmClose / the UI's close dialog).
  win.on('close', (event) => {
    if (info.allowClose || quitting || windows.size > 1 || !confirmNeeded([info])) return;
    event.preventDefault();
    askToClose(info, { quit: false, count: info.tabCount });
  });
  // Never hold up a Windows shutdown or logoff with the dialog.
  win.on('query-session-end', () => { quitting = true; });
  win.on('session-end', () => { quitting = true; });
  win.on('focus', () => {
    if (kind === 'normal') lastFocusedNormal = win;
  });
  let sentState = '';
  const sendState = (force) => {
    if (win.isDestroyed()) return;
    const state = { fullscreen: win.isFullScreen(), maximized: win.isMaximized() };
    const key = JSON.stringify(state);
    if (!force && key === sentState) return;
    sentState = key;
    applyOverlay(win);
    win.webContents.send('win:state', state);
  };
  for (const ev of ['enter-full-screen', 'leave-full-screen', 'maximize', 'unmaximize']) win.on(ev, () => sendState(true));
  // win:state can say so while macOS still animates the window; this is the end of it (see UI.releaseFullscreen).
  win.on('leave-full-screen', () => {
    if (!win.isDestroyed()) win.webContents.send('win:leftFullscreen');
  });
  // Full screen on macOS ends with an animation: check once more when the window has its final size.
  let stateTimer = null;
  win.on('resize', () => {
    clearTimeout(stateTimer);
    stateTimer = setTimeout(() => sendState(false), 300);
  });
  // Mouse back/forward buttons (Windows / Linux).
  win.on('app-command', (_event, command) => {
    if (command === 'browser-backward') win.webContents.send('shortcut', 'back');
    if (command === 'browser-forward') win.webContents.send('shortcut', 'forward');
  });
  if (kind === 'normal') {
    win.webContents.on('did-attach-webview', (_event, guest) => {
      if (!claudePanel.onAttached(win.webContents, guest)) require('./extensions').onTabAttached(win, guest);
    });
  } else {
    win.webContents.on('did-attach-webview', (_event, guest) => claudePanel.onAttached(win.webContents, guest));
  }

  let boundsTimer = null;
  const saveBounds = () => {
    clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => {
      if (!win.isDestroyed() && kind === 'normal' && !win.isMinimized() && !win.isFullScreen()) {
        sessionData.setBounds({ ...win.getNormalBounds() });
      }
    }, 500);
  };
  win.on('resize', saveBounds);
  win.on('move', saveBounds);

  if (!app.isPackaged) {
    win.webContents.on('console-message', (event) => {
      console.log('[ui]', event.message);
    });
  }
  // Only a (re)load of the UI itself: did-start-loading also fires for every tab that is added, and
  // links from other apps then waited forever for a ui:ready that never came.
  win.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) info.ready = false;
  });
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  win.on('closed', () => {
    windows.delete(win.id);
    if (!windows.size) require('./tabdrag').dispose(); // the drag ghost must not keep the app alive
    overlayColors.delete(win.id);
    if (lastFocusedNormal === win) lastFocusedNormal = null;
    if (kind === 'normal' && !quitting) {
      const remainingNormal = [...windows.values()].some((w) => w.kind === 'normal');
      // Keep the last normal window's tabs so "Continue where you left off" works.
      if (remainingNormal) sessionData.removeWindow(win.id);
    }
    if (kind !== 'normal' && ![...windows.values()].some((w) => w.kind === kind)) {
      sessions.wipe(kind).catch(() => {});
      if (kind === 'tor') tor.stop();
    }
  });

  win.loadURL('shark://browser/index.html');
  return win;
}

function infoFor(wc) {
  const win = BrowserWindow.fromWebContents(wc);
  return win ? windows.get(win.id) || null : null;
}

function targetNormalWindow() {
  if (lastFocusedNormal && !lastFocusedNormal.isDestroyed()) return lastFocusedNormal;
  for (const info of windows.values()) if (info.kind === 'normal') return info.win;
  return null;
}

/**
 * Opens a normal window. With no normal window open (Shark just started, or on macOS after the last
 * one was closed) this starts a new session: the saved tabs come back when Settings > On startup says
 * so, or once after "Close and keep my tabs". Otherwise they are dropped, so they can't pile up.
 */
async function openNormal({ urls = [] } = {}) {
  if (count('normal')) return createWindow({ kind: 'normal', urls });
  const settings = require('./settings');
  const startup = settings.get('startup');
  const restoreOnce = sessionData.takeRestoreOnce();
  const saved = sessionData.takeWindows();
  const restored = startup === 'restore' || restoreOnce ? saved : [];
  if (!restored.length) {
    const first = urls.length ? urls : startup === 'home' ? [settings.get('homePage')] : [];
    return createWindow({ kind: 'normal', urls: first });
  }
  let last = null;
  for (const [i, w] of restored.entries()) {
    // New URLs open in the last window, after its restored tabs (a window that is still loading can't take tab:open yet).
    const extra = i === restored.length - 1 ? urls : [];
    last = await createWindow({ kind: 'normal', tabs: w.tabs, groups: w.groups, active: w.active, space: w.space, actives: w.actives, maximized: w.maximized, urls: extra });
  }
  return last;
}

/** Opens URLs (e.g. from the OS) in the most recent normal window. */
async function openUrls(urls) {
  const win = targetNormalWindow();
  if (!win) {
    await openNormal({ urls });
    return;
  }
  if (win.isMinimized()) win.restore();
  win.focus();
  const info = windows.get(win.id);
  if (info && !info.ready) {
    info.queued.push(...urls); // the UI is still starting
    return;
  }
  for (const url of urls) win.webContents.send('tab:open', { url, background: false });
}

/** The window's UI has started and listens for tab:open: hand over URLs that came in meanwhile. */
function uiReady(win) {
  const info = win && windows.get(win.id);
  if (!info) return;
  info.ready = true;
  for (const url of info.queued.splice(0)) win.webContents.send('tab:open', { url, background: false });
}

function focusAny() {
  const win = targetNormalWindow() || [...windows.values()][0]?.win;
  if (!win) return false;
  if (win.isMinimized()) win.restore();
  win.focus();
  return true;
}

function count(kind) {
  return [...windows.values()].filter((w) => !kind || w.kind === kind).length;
}

function all() {
  return [...windows.values()];
}

function setQuitting(value) {
  quitting = value;
}

/* ---------------- Close confirmation ---------------- */

function setTabCount(win, n) {
  const info = win && windows.get(win.id);
  if (info) info.tabCount = Math.max(0, Math.min(10000, Number(n) || 0));
}

/** True when closing these windows should ask first: the setting is on, 2+ tabs, and every UI can show the dialog. */
function confirmNeeded(list) {
  if (!require('./settings').get('confirmClose')) return false;
  if (list.reduce((n, i) => n + (i.tabCount || 0), 0) < 2) return false;
  return list.every((i) => !i.win.isDestroyed() && !i.unresponsive && !i.win.webContents.isCrashed());
}

function askToClose(info, { quit, count }) {
  const canRestore = quit ? all().some((i) => i.kind === 'normal') : info.kind === 'normal';
  if (info.win.isMinimized()) info.win.restore();
  info.win.focus();
  // On macOS, closing the last window leaves Shark running, so the dialog talks about the window.
  info.win.webContents.send('win:confirmClose', { count, quit, canRestore, closesApp: quit || !isMac });
}

/** Menu > Exit: ask in the window it came from when Shark still has 2+ tabs open. */
function requestQuit(win) {
  const list = all();
  if (!list.length || !confirmNeeded(list)) {
    app.quit();
    return;
  }
  const info = (win && windows.get(win.id)) || list[0];
  askToClose(info, { quit: true, count: list.reduce((n, i) => n + (i.tabCount || 0), 0) });
}

/**
 * The close dialog's answer.
 * choice: 'cancel' | 'restore' (close, reopen the tabs next time) | 'close' (close, start fresh next time)
 */
function resolveClose(win, { choice, remember = false, quit = false } = {}) {
  const info = win && windows.get(win.id);
  if (!info || !['restore', 'close'].includes(choice)) return false;
  const settings = require('./settings');
  const touchesSession = quit || info.kind === 'normal'; // closing a private window leaves the saved tabs alone
  if (remember) {
    settings.set('confirmClose', false);
    if (touchesSession && choice === 'restore') settings.set('startup', 'restore');
    else if (touchesSession && settings.get('startup') === 'restore') settings.set('startup', 'newtab');
  }
  if (touchesSession) {
    if (choice === 'restore') sessionData.setRestoreOnce(true);
    else sessionData.clearWindows();
  }
  if (quit) {
    for (const i of windows.values()) i.allowClose = true;
    app.quit();
  } else {
    info.allowClose = true;
    win.close();
  }
  return true;
}

/** Closes without asking (the UI closed its last tab). */
function closeNow(win) {
  const info = win && windows.get(win.id);
  if (info) info.allowClose = true;
  win?.close();
}

function closing(win) {
  return Boolean(win && windows.get(win.id)?.allowClose);
}

module.exports = {
  createWindow, openNormal, infoFor, openUrls, uiReady, focusAny, count, all, setQuitting, targetNormalWindow, setOverlayColors, refreshOverlays, refreshTrafficLights, titlebarHeight, verticalTabs, TITLEBAR_HEIGHT,
  setTabCount, requestQuit, resolveClose, closeNow, closing,
};
