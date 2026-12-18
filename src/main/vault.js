'use strict';
/*
 * Shark's encrypted vault: saved passwords, addresses and the "never save" list.
 *
 * The data is one JSON document encrypted with AES-256-GCM under a random
 * 256-bit vault key. That key is wrapped either
 *   - by the OS keychain (safeStorage: DPAPI on Windows, Keychain on macOS,
 *     libsecret/kwallet on Linux): the vault opens by itself for this user; or
 *   - by a key derived from a master password (scrypt): the vault stays locked
 *     until the password is entered, and locks again after a period of disuse.
 * Without a usable keychain and master password the key is stored unwrapped
 * ("plain"); the passwords page then recommends setting a master password.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { app, safeStorage } = require('electron');

const FILE_VERSION = 1;
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 96 * 1024 * 1024 };

const file = () => path.join(app.getPath('userData'), 'vault.json');
const empty = () => ({ logins: [], addresses: [], never: [] });

let meta = null; // the file's wrapping info, without the encrypted data
let key = null; // Buffer: the vault key, while unlocked
let data = null; // decrypted document, while unlocked
let saveTimer = null;
const listeners = new Set();

function seal(k, plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', k, iv);
  const enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: enc.toString('base64') };
}

function open(k, box) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(box.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(box.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(box.data, 'base64')), decipher.final()]);
}

function derive(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(String(password).normalize('NFKC'), salt, 32, SCRYPT, (err, out) => (err ? reject(err) : resolve(out)));
  });
}

let keychain = false; // set by load()

async function keychainUsable() {
  try {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) return false;
    // On Linux without a keyring safeStorage falls back to a hard-coded key: not worth calling protection.
    if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend?.() === 'basic_text') return false;
    return true;
  } catch {
    return false;
  }
}

function readFile() {
  try {
    const parsed = JSON.parse(fs.readFileSync(file(), 'utf8'));
    return parsed && parsed.v === FILE_VERSION ? parsed : null;
  } catch (err) {
    if (err.code !== 'ENOENT') {
      try { fs.renameSync(file(), `${file()}.corrupt-${Date.now()}`); } catch { /* ignore */ }
    }
    return null;
  }
}

function writeNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  if (!meta || !key || !data) return;
  const out = { ...meta, box: seal(key, Buffer.from(JSON.stringify(data))) };
  try {
    const tmp = `${file()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(out), { mode: 0o600 });
    fs.renameSync(tmp, file());
  } catch (err) {
    console.error('[vault] write failed:', err.message);
  }
}

function save() {
  if (!saveTimer) saveTimer = setTimeout(writeNow, 300);
  for (const fn of listeners) fn();
}

/** The vault key, wrapped by the OS keychain when there is one. */
async function keyWrap(k) {
  if (keychain) {
    try {
      return { mode: 'os', key: (await safeStorage.encryptStringAsync(k.toString('base64'))).toString('base64') };
    } catch (err) {
      console.error('[vault] keychain encryption failed:', err.message);
    }
  }
  return { mode: 'plain', key: k.toString('base64') };
}

async function fresh() {
  key = crypto.randomBytes(32);
  data = empty();
  meta = { v: FILE_VERSION, ...(await keyWrap(key)) };
}

/** Opens the vault at startup if it needs no password; creates it on first use. */
async function load() {
  keychain = await keychainUsable();
  const stored = readFile();
  if (!stored) {
    await fresh();
    return;
  }
  meta = { ...stored };
  delete meta.box;
  if (stored.mode === 'master') return; // locked until unlock()
  try {
    let raw = stored.key;
    let rewrap = false;
    if (stored.mode === 'os') {
      const out = await safeStorage.decryptStringAsync(Buffer.from(stored.key, 'base64'));
      raw = out.result;
      rewrap = out.shouldReEncrypt;
    }
    key = Buffer.from(raw, 'base64');
    data = normalize(JSON.parse(open(key, stored.box).toString('utf8')));
    // A keychain appeared (or rotated its key) since the vault was written: wrap the key again.
    if (rewrap || (stored.mode === 'plain' && keychain)) {
      meta = { v: FILE_VERSION, ...(await keyWrap(key)) };
      writeNow();
    }
  } catch (err) {
    // The keychain entry is gone (other user/machine): keep the file, start a new vault beside it.
    console.error('[vault] could not open the vault:', err.message);
    try { fs.copyFileSync(file(), `${file()}.unreadable-${Date.now()}`); } catch { /* ignore */ }
    await fresh();
    writeNow();
  }
}

function normalize(doc) {
  const out = empty();
  if (doc && Array.isArray(doc.logins)) out.logins = doc.logins.filter((l) => l && typeof l.id === 'string');
  if (doc && Array.isArray(doc.addresses)) out.addresses = doc.addresses.filter((a) => a && typeof a.id === 'string');
  if (doc && Array.isArray(doc.never)) out.never = doc.never.filter((o) => typeof o === 'string');
  return out;
}

async function unlock(password) {
  if (!meta || meta.mode !== 'master') return true;
  if (data) return true;
  const stored = readFile();
  if (!stored || stored.mode !== 'master') return false;
  try {
    const kek = await derive(password, Buffer.from(stored.kdf.salt, 'base64'));
    const k = open(kek, stored.wrap);
    data = normalize(JSON.parse(open(k, stored.box).toString('utf8')));
    key = k;
    for (const fn of listeners) fn();
    return true;
  } catch {
    return false; // wrong password (GCM tag mismatch)
  }
}

function lock() {
  if (!meta || meta.mode !== 'master' || !data) return false;
  writeNow();
  key = null;
  data = null;
  for (const fn of listeners) fn();
  return true;
}

/** Sets, changes (current + next) or removes (next = '') the master password. */
async function setMaster(current, next) {
  if (meta.mode === 'master') {
    if (!data && !(await unlock(current))) throw new Error('WRONG_PASSWORD');
    const stored = readFile();
    const kek = await derive(current, Buffer.from(stored.kdf.salt, 'base64'));
    try { open(kek, stored.wrap); } catch { throw new Error('WRONG_PASSWORD'); }
  }
  if (next) {
    if (String(next).length < 8) throw new Error('TOO_SHORT');
    const salt = crypto.randomBytes(16);
    const kek = await derive(next, salt);
    meta = { v: FILE_VERSION, mode: 'master', kdf: { name: 'scrypt', salt: salt.toString('base64'), N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p }, wrap: seal(kek, key) };
  } else {
    meta = { v: FILE_VERSION, ...(await keyWrap(key)) };
  }
  writeNow();
  for (const fn of listeners) fn();
}

function state() {
  return {
    mode: meta?.mode || 'plain',
    locked: !data,
    keychain,
  };
}

/** The decrypted document, or null while locked. Callers mutate it, then call save(). */
function get() {
  return data;
}

function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function flush() {
  if (saveTimer) writeNow();
}

module.exports = { load, unlock, lock, setMaster, state, get, save, onChange, flush };
