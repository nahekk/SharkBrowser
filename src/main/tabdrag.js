'use strict';
/*
 * Dragging tabs between windows.
 *
 * Once a tab is pulled out of its strip, the source window's UI calls drag:start. From then on
 * the main process follows the cursor: a small "ghost" window (the tab and a thumbnail of the
 * page) floats under it, or, when the tab was the window's only one, the whole window moves
 * with it. Over another window's tab strip, that window previews where the tab would land
 * (drag:over / drag:leave). On release (drag:drop) the tab moves there, or into a new window
 * at the cursor, together with its back/forward history (see restore()).
 *
 * Websites are never involved: every call comes from a browser UI (see ipc.js).
 */
const crypto = require('node:crypto');
const { BrowserWindow, screen, webContents } = require('electron');
const windows = require('./windows');

const GHOST_W = 252;
const GHOST_H = 186;
// Native window buttons: at the right end of the title bar on Windows and Linux, the traffic lights on the left on macOS.
const CAPTION_LEFT = process.platform === 'darwin' ? 78 : 0;
const CAPTION_RIGHT = process.platform === 'darwin' ? 0 : 140;

let drag = null;
let ghost = null;
let ghostReady = null;
const pending = new Map(); // token -> { entries, index, url, expires }

function guestOf(id, ui) {
  const wc = webContents.fromId(Number(id));
  if (!wc || wc.isDestroyed() || wc.getType() !== 'webview') return null;
  if (ui && wc.hostWebContents !== ui) return null;
  return wc;
}

/* ---------------- Ghost window ---------------- */

const GHOST_HTML = `<!doctype html><meta charset="utf-8"><style>
  html, body { margin: 0; height: 100%; background: transparent; overflow: hidden; font: 12.5px "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif; }
  .card { position: absolute; left: 10px; top: 8px; right: 10px; bottom: 14px; border-radius: 12px; overflow: hidden;
    background: #1e2128; color: #e9edf4; box-shadow: 0 12px 30px rgba(0,0,0,0.45), 0 0 0 1px rgba(255,255,255,0.1);
    transform-origin: 24px 16px; animation: in 220ms cubic-bezier(0.16,1,0.3,1); transition: transform 220ms cubic-bezier(0.16,1,0.3,1), opacity 180ms; }
  body.light .card { background: #ffffff; color: #141821; box-shadow: 0 12px 30px rgba(20,30,60,0.22), 0 0 0 1px rgba(10,20,40,0.1); }
  .head { display: flex; align-items: center; gap: 8px; height: 32px; padding: 0 10px; font-weight: 600; white-space: nowrap; }
  .head img { width: 16px; height: 16px; flex: none; border-radius: 3px; }
  .head span { overflow: hidden; text-overflow: ellipsis; }
  .shot { position: absolute; left: 0; right: 0; top: 32px; bottom: 0; background: center top / cover no-repeat; opacity: 0.95; }
  body.docked .card { transform: scale(0.55) translateY(-8px); opacity: 0.55; }
  @keyframes in { from { transform: scale(0.8); opacity: 0; } }
</style><body><div class="card"><div class="head"><img id="fav" alt=""><span id="title"></span></div><div class="shot" id="shot"></div></div></body>`;

function ghostWindow() {
  if (ghost && !ghost.isDestroyed()) return ghost;
  ghost = new BrowserWindow({
    width: GHOST_W,
    height: GHOST_H,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    webPreferences: { partition: 'shark-ghost', sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: true, spellcheck: false },
  });
  ghost.setIgnoreMouseEvents(true);
  ghost.setAlwaysOnTop(true, 'pop-up-menu');
  ghost.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  ghost.webContents.on('will-navigate', (e) => e.preventDefault());
  ghostReady = ghost.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(GHOST_HTML)}`).catch(() => {});
  ghost.on('closed', () => { ghost = null; });
  return ghost;
}

async function showGhost(d, point) {
  const g = ghostWindow();
  await ghostReady;
  if (drag !== d || g.isDestroyed()) return;
  let shot = '';
  try {
    const image = await d.guest?.capturePage();
    if (image && !image.isEmpty()) shot = image.resize({ width: GHOST_W * 2 }).toDataURL();
  } catch { /* no thumbnail */ }
  if (drag !== d || g.isDestroyed()) return;
  const data = JSON.stringify({ title: d.title, favicon: /^(data:image\/|https?:)/.test(d.favicon) ? d.favicon : '', shot, light: d.light });
  await g.webContents.executeJavaScript(`(() => { const d = ${data};
    document.getElementById('title').textContent = d.title;
    const fav = document.getElementById('fav'); fav.hidden = !d.favicon; if (d.favicon) fav.src = d.favicon;
    document.getElementById('shot').style.backgroundImage = d.shot ? 'url(' + JSON.stringify(d.shot) + ')' : 'none';
    document.body.className = d.light ? 'light' : '';
    const card = document.querySelector('.card'); card.style.animation = 'none'; void card.offsetWidth; card.style.animation = '';
  })()`).catch(() => {});
  if (drag !== d || g.isDestroyed()) return;
  placeGhost(point);
  g.showInactive();
}

function placeGhost(point) {
  if (ghost && !ghost.isDestroyed()) ghost.setPosition(Math.round(point.x - 34), Math.round(point.y - 22));
}

function hideGhost() {
  if (ghost && !ghost.isDestroyed()) {
    ghost.hide();
    ghost.webContents.executeJavaScript("document.body.classList.remove('docked')").catch(() => {});
  }
}

function setDocked(on) {
  if (ghost && !ghost.isDestroyed() && ghost.isVisible()) {
    ghost.webContents.executeJavaScript(`document.body.classList.toggle('docked', ${on})`).catch(() => {});
  }
}

/* ---------------- Following the cursor ---------------- */

/** The browser window whose tab strip is under the screen point, if any (normal windows only). */
function stripAt(point, exclude) {
  const focused = BrowserWindow.getFocusedWindow();
  const list = windows.all().sort((a, b) => (b.win === focused) - (a.win === focused));
  for (const info of list) {
    const win = info.win;
    if (info.kind !== 'normal' || win === exclude || win.isDestroyed() || win.isMinimized() || !win.isVisible()) continue;
    const b = win.getContentBounds();
    if (windows.verticalTabs()) {
      // Vertical tabs: the sidebar, below the toolbar.
      const settings = require('./settings');
      const side = settings.get('appearance.sidebarCollapsed') ? 54 : settings.get('appearance.sidebarWidth');
      if (point.x >= b.x - 6 && point.x < b.x + side + 8 && point.y >= b.y + windows.titlebarHeight(win) && point.y < b.y + b.height) {
        return { win, x: point.x - b.x, y: point.y - b.y };
      }
      continue;
    }
    const band = windows.titlebarHeight(win) + 8;
    if (point.x >= b.x + CAPTION_LEFT && point.x < b.x + b.width - CAPTION_RIGHT && point.y >= b.y - 6 && point.y < b.y + band) {
      return { win, x: point.x - b.x, y: point.y - b.y };
    }
  }
  return null;
}

function tick() {
  const d = drag;
  if (!d) return;
  if (d.source.isDestroyed()) {
    end();
    return;
  }
  const p = screen.getCursorScreenPoint();
  if (p.x === d.last?.x && p.y === d.last?.y) return;
  d.last = p;
  if (d.single) d.source.setPosition(Math.round(p.x - d.grab.x), Math.round(p.y - d.grab.y));
  else placeGhost(p);

  const hit = stripAt(p, d.source);
  if (d.target && d.target.win !== hit?.win) {
    if (!d.target.win.isDestroyed()) d.target.win.webContents.send('drag:leave');
    d.target = null;
    setDocked(false);
    if (d.single) d.source.setOpacity(1);
  }
  if (hit) {
    if (!d.target) {
      setDocked(true);
      if (d.single) d.source.setOpacity(0.55);
    }
    d.target = hit;
    hit.win.webContents.send('drag:over', { x: hit.x, y: hit.y, title: d.title, favicon: d.favicon });
  }
}

/** Stops following the cursor. keepTarget: the window under it is about to receive the tab. */
function end(keepTarget = false) {
  const d = drag;
  if (!d) return;
  drag = null;
  clearInterval(d.timer);
  hideGhost();
  if (!keepTarget && d.target && !d.target.win.isDestroyed()) d.target.win.webContents.send('drag:leave');
  if (d.single && !d.source.isDestroyed()) d.source.setOpacity(1);
}

/* ---------------- History hand-over ---------------- */

/** Keeps a tab's back/forward history until the window that receives it asks for it. */
function stash(guest, url) {
  const token = crypto.randomUUID();
  let entries = [];
  let index = 0;
  try {
    entries = guest.navigationHistory.getAllEntries();
    index = guest.navigationHistory.getActiveIndex();
  } catch { /* the tab just loads its address */ }
  const now = Date.now();
  for (const [k, v] of pending) if (v.expires < now) pending.delete(k);
  pending.set(token, { entries, index, url, expires: now + 60e3 });
  return token;
}

/** Called by the receiving UI once the new tab's <webview> is attached and has not loaded anything yet. */
function restore(ui, wcId, token) {
  const item = pending.get(token);
  pending.delete(token);
  const wc = guestOf(wcId, ui);
  if (!item || !wc) return false;
  try {
    if (!item.entries.length) throw new Error('no history');
    // Resolves once the current entry has loaded; a failure there still leaves a usable tab.
    Promise.resolve(wc.navigationHistory.restore({ entries: item.entries, index: Math.max(0, Math.min(item.index, item.entries.length - 1)) }))
      .catch(() => { if (!wc.isDestroyed() && !wc.getURL()) wc.loadURL(item.url).catch(() => {}); });
    return true;
  } catch {
    return false; // the UI falls back to loading the address
  }
}

/* ---------------- IPC entry points (wired in ipc.js) ---------------- */

/**
 * @param {Electron.WebContents} ui the source window's UI
 * @param {{wcId:number, url:string, title:string, favicon:string, single:boolean, light:boolean}} info
 */
function start(ui, info) {
  end();
  const source = BrowserWindow.fromWebContents(ui);
  const kind = windows.infoFor(ui)?.kind;
  if (!source || kind !== 'normal') return false;
  const p = screen.getCursorScreenPoint();
  const d = {
    ui,
    source,
    guest: guestOf(info.wcId, ui),
    url: String(info.url || '').slice(0, 4096),
    title: String(info.title || '').slice(0, 300),
    favicon: String(info.favicon || '').slice(0, 200000),
    space: String(info.space || '').slice(0, 20), // a new window opens in the tab's space
    light: Boolean(info.light),
    single: Boolean(info.single),
    target: null,
    last: null,
  };
  if (d.single) {
    // The tab is the window's only one: the window itself follows the cursor.
    if (source.isMaximized() || source.isFullScreen()) {
      const normal = source.getNormalBounds();
      source.unmaximize();
      const grabX = Math.min(Math.max(120, normal.width * 0.25), p.x - source.getBounds().x);
      source.setBounds({ x: Math.round(p.x - grabX), y: Math.round(p.y - 18), width: normal.width, height: normal.height });
    }
    const b = source.getBounds();
    d.grab = { x: p.x - b.x, y: p.y - b.y };
  } else {
    showGhost(d, p);
  }
  drag = d;
  d.timer = setInterval(tick, 16);
  return true;
}

/** The tab came back into its own strip (or the drag was cancelled). */
function stop(ui) {
  if (drag?.ui === ui) end();
  return true;
}

/**
 * Released: move the tab into the window under the cursor or into a new one.
 * @returns {Promise<'moved'|'window'|false>} 'moved': the source should close its tab;
 *   'window': the source window was moved as a whole (single tab, no target); false: nothing happened.
 */
async function drop(ui) {
  const d = drag;
  if (!d || d.ui !== ui) return false;
  tick();
  const target = d.target && !d.target.win.isDestroyed() ? d.target : null;
  end(Boolean(target));
  const guest = d.guest && !d.guest.isDestroyed() ? d.guest : null;
  const token = guest ? stash(guest, d.url) : null;
  const tab = { url: d.url, title: d.title, favicon: d.favicon, restore: token };
  if (target) {
    target.win.webContents.send('drag:accept', { ...tab, x: target.x, y: target.y });
    if (target.win.isMinimized()) target.win.restore();
    target.win.focus();
    return 'moved';
  }
  if (d.single) return 'window';
  const p = screen.getCursorScreenPoint();
  const b = d.source.getNormalBounds();
  await windows.createWindow({
    kind: 'normal',
    tabs: [{ url: d.url, title: d.title, pinned: false, restore: token, space: d.space }],
    space: d.space,
    at: { x: Math.round(p.x - Math.min(160, b.width / 3)), y: Math.round(p.y - 18), width: b.width, height: b.height },
  });
  return 'moved';
}

/** Closes the hidden ghost window, so it never keeps the app running once the browser windows are gone. */
function dispose() {
  end();
  if (ghost && !ghost.isDestroyed()) ghost.destroy();
  ghost = null;
}

/** "Move tab to new window" from the tab menu: same hand-over, no dragging. */
function stashFor(ui, wcId, url) {
  const guest = guestOf(wcId, ui);
  return guest ? stash(guest, url) : null;
}

module.exports = { start, stop, drop, restore, stashFor, dispose };
