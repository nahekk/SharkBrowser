'use strict';
const { EventEmitter } = require('node:events');
const { JsonStore } = require('./store');

const { DEFAULTS, ENUMS, PATTERNS, RANGES, PRIVATE_KEYS, SCHEMA_VERSION } = require('./settings-schema');

const store = new JsonStore('settings', DEFAULTS);
const events = new EventEmitter();

// One-time migrations of stored settings.
if ((store.data.schemaVersion || 0) < SCHEMA_VERSION) {
  const from = store.data.schemaVersion || 0;
  if (from < 2) store.data.bookmarksBar = 'always'; // 0.2: the bookmarks bar is shown on every page
  if (from < 3) {
    // 0.4.3: the "block third-party cookies" switch became containers / block / allow.
    if (store.data.shields.blockThirdPartyCookies === false) store.data.shields.cookies = 'allow';
    delete store.data.shields.blockThirdPartyCookies;
    if (store.data.claude.apiKeyEnc) store.data.claude.mode = 'api'; // keep working the way it was set up
  }
  if (from < 4) store.data.welcomeSeen = !store.isNew; // 0.5: the welcome window is for new users only
  store.data.schemaVersion = SCHEMA_VERSION;
  store.save();
}

function getPath(obj, keyPath) {
  return keyPath.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

function get(keyPath) {
  return keyPath ? getPath(store.data, keyPath) : store.data;
}

function enumFor(keyPath) {
  if (ENUMS[keyPath]) return ENUMS[keyPath];
  const wildcard = keyPath.replace(/\.[^.]+$/, '.*');
  return ENUMS[wildcard] || null;
}

function set(keyPath, value, { internal = false } = {}) {
  if (typeof keyPath !== 'string') throw new Error('Invalid setting key');
  if (!internal && PRIVATE_KEYS.has(keyPath)) throw new Error(`Setting ${keyPath} is not writable`);
  const def = getPath(DEFAULTS, keyPath);
  if (def === undefined || (def !== null && typeof def === 'object')) throw new Error(`Unknown setting ${keyPath}`);
  if (typeof value !== typeof def) throw new Error(`Invalid type for ${keyPath}`);
  const allowed = enumFor(keyPath);
  if (allowed && !allowed.includes(value)) throw new Error(`Invalid value for ${keyPath}`);
  if (PATTERNS[keyPath] && !PATTERNS[keyPath].test(value)) throw new Error(`Invalid value for ${keyPath}`);
  if (keyPath === 'search.engine' && !require('./search').isSelectable(value)) throw new Error('Unknown search engine');
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`Invalid number for ${keyPath}`);
    const range = RANGES[keyPath];
    if (range) value = Math.min(range[1], Math.max(range[0], value));
  }
  if (typeof value === 'string' && value.length > 4096) throw new Error(`Value too long for ${keyPath}`);

  const keys = keyPath.split('.');
  let node = store.data;
  for (const k of keys.slice(0, -1)) node = node[k];
  const last = keys[keys.length - 1];
  const old = node[last];
  if (old === value) return;
  node[last] = value;
  store.save();
  events.emit('changed', keyPath, value, old);
}

function getPublic() {
  const copy = structuredClone(store.data);
  copy.claude.hasKey = Boolean(copy.claude.apiKeyEnc);
  delete copy.claude.apiKeyEnc;
  delete copy.schemaVersion;
  copy.softwareRendering = require('./gpu').softwareRendering(); // not a setting: how Shark draws right now
  return copy;
}

module.exports = { get, set, getPublic, events, DEFAULTS, flush: () => store.flush() };
