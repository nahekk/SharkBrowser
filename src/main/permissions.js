'use strict';
/*
 * Site permissions (camera, microphone, location, notifications, ...).
 * Requests are shown as a bar in the browser UI; decisions can be remembered.
 * Private and Tor windows only remember decisions in memory.
 */
const { dialog, desktopCapturer, BrowserWindow, webContents } = require('electron');
const settings = require('./settings');
const { sites } = require('./data');
const i18n = require('./i18n');

const STORAGE_ACCESS = new Set(['storage-access', 'top-level-storage-access']);
const AUTO_ALLOW = new Set(['fullscreen', 'pointerLock', 'keyboardLock', 'clipboard-sanitized-write', 'speaker-selection', 'fileSystem']);
const DEFAULT_SETTING = new Set(['camera', 'microphone', 'geolocation', 'notifications']);

const pending = new Map();
const pendingPicks = new Map(); // screen-share picker requests
const memoryDecisions = new Map(); // `${kind}|${origin}|${perm}` -> allow|block
let seq = 0;

function originOf(url) {
  try { return new URL(url).origin; } catch { return ''; }
}

function logicalPermissions(permission, details = {}) {
  switch (permission) {
    case 'media': {
      const types = details.mediaTypes || (details.mediaType ? [details.mediaType] : []);
      const out = [];
      if (types.includes('video')) out.push('camera');
      if (types.includes('audio')) out.push('microphone');
      return out.length ? out : ['camera', 'microphone'];
    }
    case 'geolocation': return ['geolocation'];
    case 'notifications': return ['notifications'];
    case 'midi':
    case 'midiSysex': return ['midi'];
    case 'clipboard-read': return ['clipboard'];
    case 'idle-detection': return ['idle'];
    case 'window-management': return ['windows'];
    case 'storage-access':
    case 'top-level-storage-access': return ['storageAccess'];
    default: return null;
  }
}

/*
 * Storage Access API (reCAPTCHA, embedded sign-ins and comments) is answered at
 * once, never with a prompt. The frame waits for the answer, and sign-ins time
 * out meanwhile: Netflix's reCAPTCHA gives up after 2.5 s and the sign-in fails
 * with "Something went wrong". Shark keeps third-party cookies off the network
 * (shields.js), where a grant here would change nothing, so the answer follows
 * that: allowed only where those cookies flow anyway.
 */
function storageAccess(kind, wc) {
  if (kind === 'tor') return false;
  let top = '';
  try { top = wc && !wc.isDestroyed() ? wc.getURL() : ''; } catch { /* gone */ }
  if (!/^https?:/i.test(top)) return false;
  return !require('./shields').blocksThirdPartyCookies(top);
}

function decisionFor(kind, origin, perm) {
  const remembered = kind === 'normal' ? sites.permission(origin, perm) : memoryDecisions.get(`${kind}|${origin}|${perm}`);
  if (remembered) return remembered;
  if (kind === 'tor' && perm === 'geolocation') return 'block';
  if (DEFAULT_SETTING.has(perm)) {
    const value = settings.get(`permissions.${perm}`);
    if (value === 'allow' || value === 'block') return value;
  }
  return 'ask';
}

function remember(kind, origin, perm, value) {
  if (kind === 'normal') sites.setPermission(origin, perm, value);
  else memoryDecisions.set(`${kind}|${origin}|${perm}`, value);
}

async function askWithDialog(wc, origin, perms) {
  const win = BrowserWindow.fromWebContents(wc) || undefined;
  const list = perms.map((p) => i18n.t(`permission.${p}`)).join(', ');
  const { response } = await dialog.showMessageBox(win, {
    type: 'question',
    buttons: [i18n.t('permission.allow'), i18n.t('permission.block')],
    defaultId: 1,
    cancelId: 1,
    message: i18n.t('permission.wants', { origin, what: list }),
  });
  return response === 0;
}

function attach(ses, kind) {
  ses.setPermissionRequestHandler((wc, permission, callback, details = {}) => {
    const url = details.requestingUrl || (wc && !wc.isDestroyed() ? wc.getURL() : '');
    if (url.startsWith('shark://')) {
      callback(permission === 'clipboard-sanitized-write' || permission === 'fullscreen');
      return;
    }
    if (AUTO_ALLOW.has(permission)) {
      callback(true);
      return;
    }
    if (STORAGE_ACCESS.has(permission)) {
      callback(storageAccess(kind, wc));
      return;
    }
    if (permission === 'openExternal') {
      callback(false); // external protocols go through our own confirmation
      return;
    }
    const perms = logicalPermissions(permission, details);
    const origin = originOf(url);
    if (!perms || !origin) {
      callback(false);
      return;
    }
    const decisions = perms.map((p) => decisionFor(kind, origin, p));
    if (decisions.includes('block')) {
      callback(false);
      return;
    }
    if (decisions.every((d) => d === 'allow')) {
      callback(true);
      return;
    }
    const id = ++seq;
    let settled = false;
    const settle = (allow) => {
      if (settled) return;
      settled = true;
      pending.delete(id);
      callback(Boolean(allow));
    };
    pending.set(id, { settle, origin, perms, kind });
    if (wc && !wc.isDestroyed()) wc.once('destroyed', () => settle(false));

    const host = wc && !wc.isDestroyed() ? wc.hostWebContents : null;
    if (host && !host.isDestroyed()) {
      host.send('permission:request', { id, tabId: wc.id, origin, perms });
    } else {
      askWithDialog(wc, origin, perms).then(settle, () => settle(false));
    }
  });

  ses.setPermissionCheckHandler((wc, permission, requestingOrigin, details = {}) => {
    if (AUTO_ALLOW.has(permission)) return true;
    if (String(requestingOrigin).startsWith('shark://')) return permission === 'clipboard-sanitized-write';
    if (STORAGE_ACCESS.has(permission)) return storageAccess(kind, wc);
    const perms = logicalPermissions(permission, details);
    const origin = originOf(requestingOrigin);
    if (!perms || !origin) return false;
    return perms.every((p) => decisionFor(kind, origin, p) === 'allow');
  });

  // Screen sharing (Meet, Zoom, Teams...): a screen/window picker in the browser UI.
  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    let finished = false;
    const finish = (streams) => {
      if (finished) return;
      finished = true;
      callback(streams);
    };
    try {
      let frameUrl = '';
      try { frameUrl = request.frame?.url || ''; } catch { /* frame gone */ }
      const origin = originOf(request.securityOrigin || frameUrl);
      let guest = null;
      try { guest = request.frame ? webContents.fromFrame(request.frame) : null; } catch { /* frame gone */ }
      const host = guest && !guest.isDestroyed() ? guest.hostWebContents : null;
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 200 }, fetchWindowIcons: true });
      if (!host || host.isDestroyed()) {
        const win = BrowserWindow.getFocusedWindow() || undefined;
        const { response } = await dialog.showMessageBox(win, {
          type: 'question',
          buttons: [i18n.t('permission.shareScreen'), i18n.t('permission.block')],
          defaultId: 0,
          cancelId: 1,
          message: i18n.t('permission.wants', { origin, what: i18n.t('permission.screen') }),
        });
        const screen = sources.find((s) => s.id.startsWith('screen'));
        finish(response === 0 && screen ? { video: screen } : {});
        return;
      }
      const id = ++seq;
      pendingPicks.set(id, { sources, finish, audio: Boolean(request.audioRequested) });
      guest.once('destroyed', () => respondPick(id, null));
      host.send('media:pick', {
        id,
        tabId: guest.id,
        origin,
        audio: Boolean(request.audioRequested) && process.platform === 'win32',
        sources: sources.map((s) => ({
          id: s.id,
          name: s.name,
          type: s.id.startsWith('screen') ? 'screen' : 'window',
          thumb: s.thumbnail && !s.thumbnail.isEmpty() ? s.thumbnail.toDataURL() : null,
          icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null,
        })),
      });
    } catch {
      finish({});
    }
  }, { useSystemPicker: process.platform === 'darwin' });
}

function respond(id, allow, rememberChoice) {
  const req = pending.get(id);
  if (!req) return;
  if (rememberChoice) for (const p of req.perms) remember(req.kind, req.origin, p, allow ? 'allow' : 'block');
  req.settle(allow);
}

/** Answer from the screen-share picker: a source id, or null to cancel. */
function respondPick(id, sourceId, withAudio = false) {
  const req = pendingPicks.get(id);
  if (!req) return;
  pendingPicks.delete(id);
  const source = sourceId ? req.sources.find((s) => s.id === sourceId) : null;
  if (!source) {
    req.finish({});
    return;
  }
  req.finish({ video: source, ...(withAudio && req.audio && process.platform === 'win32' ? { audio: 'loopback' } : {}) });
}

function forgetKind(kind) {
  for (const key of [...memoryDecisions.keys()]) if (key.startsWith(`${kind}|`)) memoryDecisions.delete(key);
}

module.exports = { attach, respond, respondPick, forgetKind };
