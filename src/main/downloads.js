'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { app, shell, dialog, nativeImage, BrowserWindow } = require('electron');
const { JsonStore } = require('./store');
const settings = require('./settings');
const bus = require('./bus');
const i18n = require('./i18n');
const { uid } = require('./data');

const store = new JsonStore('downloads', { items: [] }, { delay: 1500 });
const live = new Map(); // id -> { item, record }
const privateRecords = []; // shown while the private/Tor window lives, never saved
let broadcastTimer = null;

const DANGEROUS = new Set(['.exe', '.msi', '.bat', '.cmd', '.com', '.scr', '.ps1', '.vbs', '.js', '.jse', '.wsf', '.hta', '.jar', '.lnk', '.reg', '.dmg', '.pkg', '.app', '.sh', '.appimage', '.deb', '.rpm']);

function downloadsDir() {
  const custom = settings.get('downloads.directory');
  if (custom && fs.existsSync(custom)) return custom;
  return app.getPath('downloads');
}

function uniquePath(dir, filename) {
  const safe = filename.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 200) || 'download';
  const ext = path.extname(safe);
  const stem = safe.slice(0, safe.length - ext.length);
  let candidate = path.join(dir, safe);
  for (let i = 1; fs.existsSync(candidate) && i < 1000; i++) {
    candidate = path.join(dir, `${stem} (${i})${ext}`);
  }
  return candidate;
}

function allRecords() {
  return [...privateRecords, ...store.data.items].sort((a, b) => b.startTime - a.startTime);
}

/** Window kind (normal/private/tor) of a UI or internal-page webContents. */
function recipientKind(wc, isUI) {
  if (isUI) return require('./windows').infoFor(wc)?.kind || 'normal';
  return require('./sessions').kindOf(wc.session) || 'normal';
}

/** Records a window of the given kind may see: private/Tor downloads stay in their own windows. */
function visibleTo(kind) {
  return allRecords().filter((r) => !r.private || r.kind === kind).slice(0, 100);
}

/** Sends a toast-style event only to browser windows of the same kind. */
function notifyUIs(kind, channel, payload) {
  for (const wc of bus.uis()) {
    if (!wc.isDestroyed() && recipientKind(wc, true) === kind) wc.send(channel, payload);
  }
}

function broadcast(immediate = false) {
  const send = () => {
    broadcastTimer = null;
    const cache = new Map();
    bus.toEach('downloads:update', (wc, isUI) => {
      const kind = recipientKind(wc, isUI);
      if (!cache.has(kind)) cache.set(kind, visibleTo(kind));
      return cache.get(kind);
    });
  };
  if (immediate) {
    clearTimeout(broadcastTimer);
    send();
  } else if (!broadcastTimer) {
    broadcastTimer = setTimeout(send, 200);
  }
}

/**
 * A link to a file, opened from another app or in a new tab, leaves that tab with no page in it.
 * Tell the window, so it doesn't keep an empty tab.
 */
function releaseEmptyTab(wc) {
  if (!wc || wc.isDestroyed() || wc.getType() !== 'webview') return;
  if (!['', 'about:blank'].includes(wc.mainFrame.url)) return;
  bus.toHostOf(wc, 'tab:download', { tabId: wc.id });
}

function attach(ses, kind) {
  ses.on('will-download', (_event, item, wc) => {
    const id = uid();
    const isPrivate = kind !== 'normal';
    if (!settings.get('downloads.askWhereToSave')) {
      item.setSavePath(uniquePath(downloadsDir(), item.getFilename()));
    } else {
      item.setSaveDialogOptions({ defaultPath: path.join(downloadsDir(), item.getFilename()) });
    }
    const record = {
      id,
      url: item.getURL(),
      filename: item.getFilename(),
      savePath: item.getSavePath(),
      mime: item.getMimeType(),
      totalBytes: item.getTotalBytes(),
      receivedBytes: 0,
      state: 'progressing',
      paused: false,
      startTime: Date.now(),
      private: isPrivate,
      kind,
    };
    live.set(id, { item, record });
    if (isPrivate) privateRecords.unshift(record);
    else {
      store.data.items.unshift(record);
      if (store.data.items.length > 300) store.data.items.length = 300;
      store.save();
    }
    notifyUIs(kind, 'downloads:started', { id, filename: record.filename });
    // The "where to save" dialog belongs to the tab's window: let it open first.
    if (settings.get('downloads.askWhereToSave')) {
      item.once('updated', () => releaseEmptyTab(wc));
      item.once('done', () => releaseEmptyTab(wc));
    } else setImmediate(() => releaseEmptyTab(wc));

    item.on('updated', (_e, state) => {
      record.state = state === 'interrupted' ? 'interrupted' : 'progressing';
      record.receivedBytes = item.getReceivedBytes();
      record.totalBytes = item.getTotalBytes();
      record.paused = item.isPaused();
      record.savePath = item.getSavePath() || record.savePath;
      record.filename = path.basename(record.savePath || record.filename);
      broadcast();
    });

    item.once('done', (_e, state) => {
      record.state = state; // completed | cancelled | interrupted
      record.receivedBytes = item.getReceivedBytes();
      record.savePath = item.getSavePath() || record.savePath;
      record.filename = path.basename(record.savePath || record.filename);
      record.endTime = Date.now();
      live.delete(id);
      if (!isPrivate) store.save();
      broadcast(true);
      if (state === 'completed') {
        notifyUIs(kind, 'downloads:done', { id, filename: record.filename });
        const win = wc && !wc.isDestroyed() ? BrowserWindow.fromWebContents(wc.hostWebContents || wc) : null;
        if (win && !win.isFocused()) win.flashFrame(true);
        if (process.platform === 'darwin' && record.savePath) app.dock?.downloadFinished(record.savePath);
      }
    });
    broadcast(true);
  });
}

function find(id) {
  return allRecords().find((r) => r.id === id) || null;
}

async function open(id, senderWindow) {
  const record = find(id);
  if (!record || record.state !== 'completed' || !record.savePath) return false;
  if (!fs.existsSync(record.savePath)) return 'missing';
  const ext = path.extname(record.savePath).toLowerCase();
  if (DANGEROUS.has(ext)) {
    const { response } = await dialog.showMessageBox(senderWindow || undefined, {
      type: 'warning',
      buttons: [i18n.t('downloads.openAnyway'), i18n.t('common.cancel')],
      defaultId: 1,
      cancelId: 1,
      message: i18n.t('downloads.dangerTitle', { name: record.filename }),
      detail: i18n.t('downloads.dangerDetail'),
    });
    if (response !== 0) return false;
  }
  const err = await shell.openPath(record.savePath);
  return !err;
}

function show(id) {
  const record = find(id);
  if (record?.savePath && fs.existsSync(record.savePath)) shell.showItemInFolder(record.savePath);
  else shell.openPath(downloadsDir());
}

/* ---------- Dragging a file out to a page or another app ---------- */
const dragIcons = new Map(); // path -> image, so the drag can start the moment the mouse moves
const PREVIEW = /\.(png|jpe?g|gif|webp|bmp|avif|heic)$/i;

/** What follows the cursor: a small preview for pictures, the system's file icon for the rest. */
async function dragIcon(file) {
  if (dragIcons.has(file)) return dragIcons.get(file);
  let image = null;
  if (PREVIEW.test(file)) {
    try {
      image = process.platform === 'linux' ? nativeImage.createFromPath(file) : await nativeImage.createThumbnailFromPath(file, { width: 96, height: 96 });
      const { width, height } = image.getSize();
      if (Math.max(width, height) > 96) image = image.resize(width >= height ? { width: 96 } : { height: 96 });
    } catch {
      image = null; // no preview for this one
    }
  }
  if (!image || image.isEmpty()) image = await app.getFileIcon(file, { size: 'normal' }).catch(() => null);
  if (!image || image.isEmpty()) image = nativeImage.createFromPath(require('./paths').ICON).resize({ width: 48 });
  if (dragIcons.size > 40) dragIcons.clear();
  dragIcons.set(file, image);
  return image;
}

/** The finished download behind an id, but only one the window of this kind may see. */
function draggable(id, kind) {
  const record = visibleTo(kind).find((r) => r.id === id);
  return record && record.state === 'completed' && record.savePath ? record : null;
}

function prepareDrag(id, kind) {
  const record = draggable(id, kind);
  if (record && fs.existsSync(record.savePath)) dragIcon(record.savePath).catch(() => {});
}

/** Hands the file to the system's drag and drop. `contents` is the window's own web contents. */
async function drag(id, kind, contents) {
  const record = draggable(id, kind);
  if (!record) return false;
  if (!fs.existsSync(record.savePath)) return 'missing';
  const icon = await dragIcon(record.savePath);
  if (contents.isDestroyed()) return false;
  contents.startDrag({ file: record.savePath, icon });
  return true;
}

function control(id, action) {
  const entry = live.get(id);
  if (!entry) return;
  if (action === 'pause') entry.item.pause();
  if (action === 'resume' && entry.item.canResume()) entry.item.resume();
  if (action === 'cancel') entry.item.cancel();
  entry.record.paused = entry.item.isPaused();
  broadcast(true);
}

function remove(id) {
  if (live.has(id)) control(id, 'cancel');
  store.data.items = store.data.items.filter((r) => r.id !== id);
  const idx = privateRecords.findIndex((r) => r.id === id);
  if (idx >= 0) privateRecords.splice(idx, 1);
  store.save();
  broadcast(true);
}

function clear() {
  store.data.items = store.data.items.filter((r) => live.has(r.id));
  for (let i = privateRecords.length - 1; i >= 0; i--) if (!live.has(privateRecords[i].id)) privateRecords.splice(i, 1);
  store.save();
  broadcast(true);
}

function forgetPrivate(kind) {
  for (let i = privateRecords.length - 1; i >= 0; i--) {
    const r = privateRecords[i];
    if (r.kind !== kind) continue;
    if (live.has(r.id)) control(r.id, 'cancel');
    privateRecords.splice(i, 1);
  }
  broadcast(true);
}

module.exports = { attach, list: allRecords, visibleTo, open, show, prepareDrag, drag, control, remove, clear, forgetPrivate, downloadsDir };
