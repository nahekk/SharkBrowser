'use strict';
/*
 * Password manager and form autofill (passwords + addresses).
 *
 * Websites never see saved data. page-preload.js reports which form fields a
 * page has; when one is focused the suggestions are drawn by the browser UI,
 * outside the page; a login is filled only after the user picks it, and only
 * into the frame whose origin matches the login (checked here, against the
 * frame that asked). Saved data lives in the encrypted vault (vault.js).
 *
 * Tor windows neither fill nor offer to save anything.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { app, ipcMain, webContents, clipboard, dialog, BrowserWindow, net, powerMonitor } = require('electron');
const { getDomain } = require('tldts');
const vault = require('./vault');
const bus = require('./bus');
const sessions = require('./sessions');
const settings = require('./settings');

const CAPTURE_TTL_MS = 60e3;
const FAILED_LOGIN_GRACE_MS = 1500;
const CLIPBOARD_CLEAR_MS = 30e3;
const MAX_LOGINS = 20000;

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

function originOf(url) {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.origin : null;
  } catch {
    return null;
  }
}

function hostOfOrigin(origin) {
  try { return new URL(origin).hostname; } catch { return ''; }
}

function siteOf(origin) {
  const host = hostOfOrigin(origin);
  return getDomain(host, { allowPrivateDomains: true }) || host;
}

const id = () => crypto.randomBytes(9).toString('base64url');
const str = (v, max = 2000) => String(v ?? '').slice(0, max);

function guestKind(wc) {
  return wc && !wc.isDestroyed() && !bus.isUI(wc) ? sessions.kindOf(wc.session) : null;
}

/** Fill/save policy for a tab. */
function policyFor(wc) {
  const kind = guestKind(wc);
  const ok = Boolean(kind) && kind !== 'tor';
  return {
    fill: ok && settings.get('passwords.autofill') !== false,
    save: ok && settings.get('passwords.offerSave') !== false,
    addresses: ok && settings.get('passwords.addresses') !== false,
  };
}

let lastUse = Date.now();
function touch() { lastUse = Date.now(); }

function doc() {
  const d = vault.get();
  if (d) touch();
  return d;
}

function changed() {
  vault.save();
  bus.toPages('passwords:changed');
  bus.toUIs('passwords:changed');
}

/* Generator: 16 characters from all four classes, no look-alikes. */
const SETS = ['abcdefghijkmnpqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '-_.!@#$%*+?'];
function generate(length = 16) {
  const n = Math.max(8, Math.min(64, Number(length) || 16));
  const all = SETS.join('');
  for (;;) {
    let out = '';
    for (let i = 0; i < n; i++) out += all[crypto.randomInt(all.length)];
    if (SETS.every((set) => [...out].some((c) => set.includes(c)))) return out;
  }
}

/* Strength: a rough score, 0 (very weak) to 4 (strong). */
const COMMON = new Set(['123456', '123456789', '12345678', 'password', 'qwerty', 'qwerty123', '111111', '12345', '1234567890', '1234567', 'abc123', 'password1',
  '123123', 'iloveyou', 'admin', 'welcome', 'monkey', 'dragon', 'letmein', 'football', 'baseball', 'sunshine', 'princess', 'qwertyuiop', '000000', 'zaq12wsx',
  'haslo', 'haslo123', 'polska', 'zaq1@wsx', 'qazwsx', 'master', 'superman', 'shadow', 'michael', 'trustno1', 'passw0rd', 'starwars', '654321', '1q2w3e4r']);
function strength(pw) {
  const p = String(pw || '');
  if (p.length < 6 || COMMON.has(p.toLowerCase())) return 0;
  if (/^(.)\1+$/.test(p) || /^(0123456789|abcdefghij|qwertyuiop)/i.test(p)) return 0;
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(p)).length;
  let score = 0;
  if (p.length >= 8) score++;
  if (p.length >= 12) score++;
  if (p.length >= 16) score++;
  if (classes >= 3) score++;
  if (classes <= 1) score--;
  return Math.max(0, Math.min(4, score));
}

/* ------------------------------------------------------------------ */
/* Logins and addresses                                               */
/* ------------------------------------------------------------------ */

function publicLogin(l) {
  return {
    id: l.id, origin: l.origin, username: l.username, title: l.title || '', note: l.note || '',
    created: l.created, updated: l.updated, lastUsed: l.lastUsed || 0, timesUsed: l.timesUsed || 0,
    strength: strength(l.password),
  };
}

/** Saved logins usable on `origin`: the same origin first, then same-site HTTPS ones. */
function loginsFor(d, origin) {
  const site = siteOf(origin);
  const secure = origin.startsWith('https:');
  const exact = [];
  const related = [];
  for (const l of d.logins) {
    if (l.origin === origin) exact.push(l);
    else if (secure && l.origin.startsWith('https:') && siteOf(l.origin) === site) related.push(l);
  }
  const byUse = (a, b) => (b.lastUsed || 0) - (a.lastUsed || 0) || (b.timesUsed || 0) - (a.timesUsed || 0);
  return [...exact.sort(byUse), ...related.sort(byUse)];
}

function upsertLogin(d, { id: lid, origin, username, password, title, note }, { touchUse = false } = {}) {
  const now = Date.now();
  let login = lid ? d.logins.find((l) => l.id === lid) : null;
  if (!login) login = d.logins.find((l) => l.origin === origin && l.username === username) || null;
  if (login) {
    if (login.password !== password) login.passwordChanged = now;
    Object.assign(login, { origin, username, password, updated: now });
    if (title !== undefined) login.title = title;
    if (note !== undefined) login.note = note;
  } else {
    if (d.logins.length >= MAX_LOGINS) throw new Error('LIMIT');
    login = { id: id(), origin, username, password, title: title || '', note: note || '', created: now, updated: now, passwordChanged: now, lastUsed: 0, timesUsed: 0 };
    d.logins.push(login);
  }
  if (touchUse) {
    login.lastUsed = now;
    login.timesUsed = (login.timesUsed || 0) + 1;
  }
  return login;
}

function cleanLoginInput(input) {
  let url = str(input?.url || input?.origin, 2000).trim();
  if (url && !/^[a-z]+:\/\//i.test(url)) url = `https://${url}`;
  const origin = originOf(url);
  if (!origin) throw new Error('URL');
  const password = str(input?.password, 1000);
  if (!password) throw new Error('PASSWORD');
  return { id: input?.id ? str(input.id, 40) : null, origin, username: str(input?.username, 500), password, title: str(input?.title, 200), note: str(input?.note, 4000) };
}

const ADDRESS_FIELDS = ['name', 'organization', 'street', 'city', 'postal', 'region', 'country', 'phone', 'email'];
function cleanAddress(input) {
  const out = { id: input?.id ? str(input.id, 40) : null };
  for (const k of ADDRESS_FIELDS) out[k] = str(input?.[k], 300).trim();
  if (!ADDRESS_FIELDS.some((k) => out[k])) throw new Error('EMPTY');
  return out;
}

/* ------------------------------------------------------------------ */
/* CSV import / export                                                */
/* ------------------------------------------------------------------ */

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const s = String(text).replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

const csvCell = (v) => (/[",\n\r]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : String(v));

/** Chrome / Edge / Brave, Firefox, Bitwarden, 1Password and KeePassXC exports. */
function importRows(rows) {
  if (rows.length < 2) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (...names) => names.map((n) => head.indexOf(n)).find((i) => i >= 0) ?? -1;
  const iUrl = col('url', 'login_uri', 'website', 'web site', 'origin', 'uri');
  const iUser = col('username', 'login_username', 'login name', 'user name', 'email');
  const iPass = col('password', 'login_password');
  const iName = col('name', 'title');
  const iNote = col('note', 'notes', 'extra');
  if (iUrl < 0 || iPass < 0) throw new Error('FORMAT');
  const out = [];
  for (const r of rows.slice(1)) {
    const password = r[iPass] || '';
    let url = (r[iUrl] || '').trim();
    if (!password || !url) continue;
    if (!/^[a-z]+:\/\//i.test(url)) url = `https://${url}`;
    const origin = originOf(url);
    if (!origin) continue;
    out.push({ origin, username: iUser >= 0 ? r[iUser] || '' : '', password, title: iName >= 0 ? r[iName] || '' : '', note: iNote >= 0 ? r[iNote] || '' : '' });
  }
  return out;
}

function exportCsv(d) {
  const lines = ['name,url,username,password,note'];
  for (const l of d.logins) lines.push([l.title || hostOfOrigin(l.origin), `${l.origin}/`, l.username, l.password, l.note || ''].map(csvCell).join(','));
  return `${lines.join('\r\n')}\r\n`;
}

/* ------------------------------------------------------------------ */
/* Breach check (Have I Been Pwned, k-anonymity: only 5 hex chars of   */
/* each password's SHA-1 leave the machine)                           */
/* ------------------------------------------------------------------ */

async function pwnedCount(password) {
  const sha = crypto.createHash('sha1').update(password).digest('hex').toUpperCase();
  const res = await net.fetch(`https://api.pwnedpasswords.com/range/${sha.slice(0, 5)}`, { headers: { 'Add-Padding': 'true' }, credentials: 'omit' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const suffix = sha.slice(5);
  for (const line of (await res.text()).split('\n')) {
    const [hash, count] = line.trim().split(':');
    if (hash === suffix) return Number(count) || 0;
  }
  return 0;
}

/* ------------------------------------------------------------------ */
/* Save prompts                                                       */
/* ------------------------------------------------------------------ */

// Per tab: a captured login waiting for the login to succeed, then the prompt.
const captures = new Map(); // wcId -> capture

function dropCapture(wcId) {
  const c = captures.get(wcId);
  if (c) clearTimeout(c.timer);
  captures.delete(wcId);
}

function showPrompt(wc, c) {
  if (wc.isDestroyed() || c.shown) return;
  c.shown = true;
  clearTimeout(c.timer);
  c.timer = setTimeout(() => dropCapture(wc.id), 10 * 60e3);
  bus.toHostOf(wc, 'passwords:prompt', {
    tabId: wc.id, token: c.token, type: c.type, origin: c.origin, username: c.username, password: c.password,
    choices: c.type === 'update' && c.candidates.length > 1 ? c.candidates : null,
  });
}

function onCapture(wc, frameUrl, payload) {
  const policy = policyFor(wc);
  const d = doc();
  const origin = originOf(frameUrl);
  if (!policy.save || !d || !origin) return;
  if (d.never.includes(origin)) return;
  const username = str(payload?.username, 500).trim();
  const password = str(payload?.password, 1000);
  if (!password || password.length > 1000) return;
  const mine = d.logins.filter((l) => l.origin === origin);
  let type = 'save';
  let candidates = [];
  const same = mine.find((l) => l.username === username);
  if (same) {
    if (same.password === password) {
      upsertLogin(d, same, { touchUse: true });
      changed();
      return;
    }
    type = 'update';
    candidates = [same.username];
  } else if (!username && mine.length) {
    if (mine.some((l) => l.password === password)) return;
    type = 'update';
    candidates = mine.map((l) => l.username);
  }
  dropCapture(wc.id);
  const c = {
    token: crypto.randomBytes(12).toString('hex'), origin, username: username || candidates[0] || '', password, type, candidates,
    at: Date.now(), navigatedAt: 0, formSeenAt: 0, shown: false, timer: null,
  };
  c.timer = setTimeout(() => dropCapture(wc.id), CAPTURE_TTL_MS);
  captures.set(wc.id, c);
}

function watchGuest(wc) {
  // A new document after a capture: the login went through, unless the new
  // page asks for a password again (a failed login usually does).
  wc.on('did-navigate', () => {
    const c = captures.get(wc.id);
    if (c && !c.shown) c.navigatedAt = Date.now();
  });
  wc.on('did-finish-load', () => {
    const c = captures.get(wc.id);
    if (!c || c.shown || !c.navigatedAt) return;
    setTimeout(() => {
      if (captures.get(wc.id) !== c || c.shown) return;
      if (c.formSeenAt > c.navigatedAt) dropCapture(wc.id);
      else showPrompt(wc, c);
    }, FAILED_LOGIN_GRACE_MS);
  });
  wc.once('destroyed', () => {
    dropCapture(wc.id);
    queries.delete(wc.id);
  });
}

/* ------------------------------------------------------------------ */
/* Autofill                                                           */
/* ------------------------------------------------------------------ */

const queries = new Map(); // wcId -> { token, origin, items }

function sendToFrame(wc, channel, payload) {
  try {
    if (!wc.isDestroyed()) wc.mainFrame.send(channel, payload);
  } catch { /* frame gone */ }
}

function buildItems(wc, origin, field) {
  const policy = policyFor(wc);
  if (field === 'address') {
    if (!policy.addresses) return null;
    const d = doc();
    if (!d) return [{ type: 'unlock' }];
    const items = d.addresses.map((a) => ({ type: 'address', id: a.id, label: a.name || a.organization || a.email || a.street, sub: [a.street, a.city].filter(Boolean).join(', ') }));
    return items.length ? [...items, { type: 'manage', what: 'addresses' }] : null;
  }
  if (!policy.fill) return null;
  const d = doc();
  if (!d) return vault.state().mode === 'master' ? [{ type: 'unlock' }] : null;
  // A new-password field (sign-up, password change) gets only a fresh password:
  // an old one picked there would end up as the "new" password.
  if (field === 'new-password') return [{ type: 'generate', password: generate() }, { type: 'manage', what: 'passwords' }];
  const items = loginsFor(d, origin).slice(0, 12).map((l) => ({
    type: 'login', id: l.id, username: l.username, host: l.origin === origin ? '' : hostOfOrigin(l.origin),
  }));
  return items.length ? [...items, { type: 'manage', what: 'passwords' }] : null;
}

function onQuery(event, payload) {
  const wc = event.sender;
  if (!guestKind(wc) || event.senderFrame !== wc.mainFrame) return { shown: false };
  const origin = originOf(event.senderFrame.url);
  const field = ['username', 'password', 'new-password', 'address'].includes(payload?.field) ? payload.field : null;
  const r = payload?.rect || {};
  const rect = ['x', 'y', 'w', 'h'].every((k) => Number.isFinite(r[k])) ? { x: r.x, y: r.y, w: r.w, h: r.h } : null;
  if (!origin || !field || !rect) return { shown: false };
  const items = buildItems(wc, origin, field);
  if (!items) {
    bus.toHostOf(wc, 'autofill:hide', { tabId: wc.id });
    return { shown: false };
  }
  const token = crypto.randomBytes(12).toString('hex');
  queries.set(wc.id, { token, origin, items });
  // The UI gets usernames, never passwords (except a freshly generated one).
  bus.toHostOf(wc, 'autofill:show', { tabId: wc.id, token, rect, field, typed: str(payload?.typed, 200), items });
  return { shown: true };
}

function onPick(tabId, token, index) {
  const wc = webContents.fromId(Number(tabId));
  const q = wc && queries.get(wc.id);
  if (!q || q.token !== token) return false;
  // The page may have navigated since the suggestions were shown.
  if (originOf(wc.mainFrame.url) !== q.origin) return false;
  const item = q.items[Number(index)];
  if (!item) return false;
  const d = doc();
  if (item.type === 'login' && d) {
    const login = d.logins.find((l) => l.id === item.id);
    if (!login || siteOf(login.origin) !== siteOf(q.origin)) return false;
    sendToFrame(wc, 'autofill:fill', { kind: 'login', username: login.username, password: login.password });
    upsertLogin(d, login, { touchUse: true });
    changed();
    return true;
  }
  if (item.type === 'generate') {
    sendToFrame(wc, 'autofill:fill', { kind: 'generated', password: item.password });
    return true;
  }
  if (item.type === 'address' && d) {
    const a = d.addresses.find((x) => x.id === item.id);
    if (!a) return false;
    const fields = {};
    for (const k of ADDRESS_FIELDS) fields[k] = a[k] || '';
    sendToFrame(wc, 'autofill:fill', { kind: 'address', fields });
    return true;
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* IPC                                                                */
/* ------------------------------------------------------------------ */

// Pages that offer to import passwords from another browser, and all they may do with passwords.
const IMPORT_PAGES = new Set(['settings', 'newtab']);
const IMPORT_CHANNELS = new Set(['passwords:import', 'passwords:deleteImported']);

function fromPasswordsPage(event, channel) {
  if (bus.isUI(event.sender)) return true;
  const frame = event.senderFrame;
  if (!frame || frame.parent) return false;
  try {
    const u = new URL(frame.url);
    return u.protocol === 'shark:' && (u.hostname === 'passwords' || (IMPORT_CHANNELS.has(channel) && IMPORT_PAGES.has(u.hostname)));
  } catch {
    return false;
  }
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!fromPasswordsPage(event, channel)) throw new Error(`Forbidden: ${channel}`);
    await ready;
    return fn(event, ...args);
  });
}

function needDoc() {
  const d = doc();
  if (!d) throw new Error('LOCKED');
  return d;
}

let clipTimer = null;
function copySecret(text) {
  clipboard.writeText(text);
  clearTimeout(clipTimer);
  clipTimer = setTimeout(async () => {
    if (await clipboard.readText().catch(() => '') === text) clipboard.clear();
  }, CLIPBOARD_CLEAR_MS);
}

function stateOut() {
  const d = vault.get();
  return {
    ...vault.state(),
    count: d ? d.logins.length : null,
    addresses: d ? d.addresses.length : null,
    autoLockMinutes: settings.get('passwords.autoLockMinutes'),
  };
}

let ready = Promise.resolve();

function init() {
  ready = vault.load().catch((err) => console.error('[passwords] vault failed to load:', err));

  app.on('web-contents-created', (_event, wc) => {
    if (wc.getType() === 'webview') watchGuest(wc);
  });

  // Asked once per page by page-preload.js: what may this page do?
  ipcMain.on('page:policy', (event) => {
    const wc = event.sender;
    const drm = require('./widevine').allowedFor(wc);
    event.returnValue = { drm, ...policyFor(wc) };
  });

  ipcMain.handle('autofill:query', (event, payload) => onQuery(event, payload));
  ipcMain.on('autofill:hide', (event) => {
    if (guestKind(event.sender)) bus.toHostOf(event.sender, 'autofill:hide', { tabId: event.sender.id });
  });
  ipcMain.on('autofill:key', (event, key) => {
    if (guestKind(event.sender) && ['ArrowDown', 'ArrowUp', 'Enter', 'Escape', 'Tab', 'PageDown', 'PageUp'].includes(key)) {
      bus.toHostOf(event.sender, 'autofill:key', { tabId: event.sender.id, key });
    }
  });
  ipcMain.on('autofill:typed', (event, text) => {
    if (guestKind(event.sender)) bus.toHostOf(event.sender, 'autofill:typed', { tabId: event.sender.id, text: str(text, 200) });
  });
  ipcMain.on('passwords:capture', (event, payload) => {
    const wc = event.sender;
    if (!guestKind(wc) || event.senderFrame !== wc.mainFrame) return;
    onCapture(wc, event.senderFrame.url, payload);
  });
  ipcMain.on('passwords:gone', (event) => {
    const wc = event.sender;
    const c = guestKind(wc) && captures.get(wc.id);
    if (c && !c.shown && originOf(wc.mainFrame.url) === c.origin) showPrompt(wc, c);
  });
  ipcMain.on('passwords:formPresent', (event) => {
    const c = guestKind(event.sender) && captures.get(event.sender.id);
    if (c) c.formSeenAt = Date.now();
  });

  // From the browser UI
  ipcMain.handle('autofill:pick', (event, tabId, token, index) => (bus.isUI(event.sender) ? onPick(tabId, token, index) : false));
  ipcMain.handle('autofill:state', (event, tabId, state) => {
    if (!bus.isUI(event.sender)) return;
    const wc = webContents.fromId(Number(tabId));
    if (wc && guestKind(wc)) sendToFrame(wc, 'autofill:state', { open: Boolean(state?.open), selected: Boolean(state?.selected) });
  });
  ipcMain.handle('passwords:respond', (event, tabId, token, action, edit) => {
    if (!bus.isUI(event.sender)) return false;
    const wc = webContents.fromId(Number(tabId));
    const c = wc && captures.get(wc.id);
    if (!c || c.token !== token) return false;
    dropCapture(wc.id);
    const d = doc();
    if (!d) return false;
    if (action === 'never') {
      if (!d.never.includes(c.origin)) d.never.push(c.origin);
      changed();
      return true;
    }
    if (action !== 'save') return false;
    const username = edit && typeof edit.username === 'string' ? str(edit.username, 500) : c.username;
    const password = edit && typeof edit.password === 'string' && edit.password ? str(edit.password, 1000) : c.password;
    upsertLogin(d, { origin: c.origin, username, password }, { touchUse: true });
    changed();
    return true;
  });
  ipcMain.handle('passwords:siteCount', (event, url) => {
    if (!bus.isUI(event.sender)) return 0;
    const origin = originOf(url);
    const d = vault.get();
    return origin && d ? loginsFor(d, origin).length : 0;
  });

  // From shark://passwords (and the UI)
  handle('passwords:state', () => stateOut());
  handle('passwords:list', () => {
    const d = needDoc();
    return { logins: d.logins.map(publicLogin), addresses: d.addresses.map((a) => ({ ...a })), never: [...d.never] };
  });
  handle('passwords:reveal', (_e, lid) => needDoc().logins.find((l) => l.id === lid)?.password ?? null);
  handle('passwords:copy', (_e, lid, what) => {
    const login = needDoc().logins.find((l) => l.id === lid);
    if (!login) return false;
    if (what === 'password') copySecret(login.password);
    else clipboard.writeText(login.username);
    return true;
  });
  handle('passwords:save', (_e, input) => {
    const d = needDoc();
    const clean = cleanLoginInput(input);
    if (!clean.id && d.logins.some((l) => l.origin === clean.origin && l.username === clean.username)) throw new Error('EXISTS');
    const login = upsertLogin(d, clean);
    changed();
    return login.id;
  });
  handle('passwords:remove', (_e, ids) => {
    const d = needDoc();
    const set = new Set([].concat(ids));
    d.logins = d.logins.filter((l) => !set.has(l.id));
    changed();
    return true;
  });
  handle('passwords:addressSave', (_e, input) => {
    const d = needDoc();
    const clean = cleanAddress(input);
    const existing = clean.id && d.addresses.find((a) => a.id === clean.id);
    if (existing) Object.assign(existing, clean, { updated: Date.now() });
    else d.addresses.push({ ...clean, id: id(), created: Date.now(), updated: Date.now() });
    changed();
    return true;
  });
  handle('passwords:addressRemove', (_e, aid) => {
    const d = needDoc();
    d.addresses = d.addresses.filter((a) => a.id !== aid);
    changed();
    return true;
  });
  handle('passwords:neverRemove', (_e, origin) => {
    const d = needDoc();
    d.never = d.never.filter((o) => o !== origin);
    changed();
    return true;
  });
  handle('passwords:generate', (_e, length) => generate(length));
  handle('passwords:unlock', async (_e, password) => {
    const ok = await vault.unlock(str(password, 1000));
    if (ok) {
      touch();
      changed();
    }
    return ok;
  });
  handle('passwords:lock', () => {
    const ok = vault.lock();
    if (ok) changed();
    return ok;
  });
  handle('passwords:setMaster', async (_e, current, next) => {
    try {
      await vault.setMaster(str(current, 1000), str(next, 1000));
    } catch (err) {
      return { error: err.message };
    }
    touch();
    changed();
    return { ok: true };
  });
  handle('passwords:checkup', () => {
    const d = needDoc();
    const byPassword = new Map();
    for (const l of d.logins) byPassword.set(l.password, [...(byPassword.get(l.password) || []), l.id]);
    return {
      weak: d.logins.filter((l) => strength(l.password) < 2).map((l) => l.id),
      reused: [...byPassword.values()].filter((ids) => ids.length > 1).flat(),
    };
  });
  handle('passwords:breachCheck', async () => {
    const d = needDoc();
    const unique = [...new Set(d.logins.map((l) => l.password))];
    const counts = new Map();
    for (const pw of unique) counts.set(pw, await pwnedCount(pw));
    const out = {};
    for (const l of d.logins) if (counts.get(l.password) > 0) out[l.id] = counts.get(l.password);
    return out;
  });
  let imported = null; // path of the last imported file
  handle('passwords:import', async (event) => {
    const d = needDoc();
    const win = BrowserWindow.fromWebContents(event.sender.hostWebContents || event.sender);
    const res = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (res.canceled || !res.filePaths[0]) return null;
    const stat = fs.statSync(res.filePaths[0]);
    if (stat.size > 20 * 1024 * 1024) return { error: 'TOO_BIG' };
    let rows;
    try {
      rows = importRows(parseCsv(fs.readFileSync(res.filePaths[0], 'utf8')));
    } catch {
      return { error: 'FORMAT' };
    }
    let added = 0;
    let updated = 0;
    let same = 0;
    for (const r of rows) {
      const existing = d.logins.find((l) => l.origin === r.origin && l.username === r.username);
      if (existing && existing.password === r.password) { same++; continue; }
      upsertLogin(d, { ...r, id: existing?.id });
      if (existing) updated++; else added++;
    }
    changed();
    [imported] = res.filePaths;
    return { added, updated, same, file: path.basename(imported) };
  });
  // The exported file holds every password in plain text, so after the import Shark offers to delete it.
  handle('passwords:deleteImported', async () => {
    if (!imported) return false;
    await fs.promises.rm(imported, { force: true });
    imported = null;
    return true;
  });
  handle('passwords:export', async (event) => {
    const d = needDoc();
    const win = BrowserWindow.fromWebContents(event.sender.hostWebContents || event.sender);
    const res = await dialog.showSaveDialog(win, { defaultPath: 'Shark Passwords.csv', filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (res.canceled || !res.filePath) return false;
    fs.writeFileSync(res.filePath, exportCsv(d), { mode: 0o600 });
    return true;
  });

  // Auto-lock (master password only) after disuse, and when the computer locks or sleeps.
  setInterval(() => {
    const minutes = settings.get('passwords.autoLockMinutes');
    if (minutes > 0 && Date.now() - lastUse > minutes * 60e3 && vault.lock()) changed();
  }, 30e3).unref();
  const lockNow = () => { if (vault.lock()) changed(); };
  powerMonitor.on('lock-screen', lockNow);
  powerMonitor.on('suspend', lockNow);
  app.on('before-quit', () => vault.flush());
}

module.exports = { init, policyFor };
