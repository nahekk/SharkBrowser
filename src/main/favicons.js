'use strict';
/*
 * Caches site icons as data: URLs so the new tab page never has to contact
 * websites just to draw a tile.
 */
const { JsonStore } = require('./store');

const MAX_ICONS = 600;
const MAX_BYTES = 96 * 1024;
const store = new JsonStore('favicons', { icons: {} }, { delay: 3000 });
const inFlight = new Set();

function hostOf(url) {
  try { return new URL(url).host; } catch { return ''; }
}

async function remember(ses, pageUrl, iconUrl) {
  const host = hostOf(pageUrl);
  if (!host || !/^https?:/i.test(pageUrl)) return;
  if (typeof iconUrl !== 'string') return;
  const existing = store.data.icons[host];
  if (existing && existing.src === iconUrl && Date.now() - existing.time < 7 * 86400e3) return;
  if (iconUrl.startsWith('data:image/')) {
    if (iconUrl.length < MAX_BYTES * 1.4) save(host, iconUrl, iconUrl);
    return;
  }
  if (!/^https?:/i.test(iconUrl) || inFlight.has(host)) return;
  inFlight.add(host);
  try {
    const res = await ses.fetch(iconUrl, { credentials: 'omit' });
    const type = (res.headers.get('content-type') || '').split(';')[0].trim();
    if (!res.ok || !type.startsWith('image/')) return;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > MAX_BYTES) return;
    save(host, iconUrl, `data:${type};base64,${buf.toString('base64')}`);
  } catch {
    /* offline or blocked: keep the letter tile */
  } finally {
    inFlight.delete(host);
  }
}

function save(host, src, dataUrl) {
  store.data.icons[host] = { src, data: dataUrl, time: Date.now() };
  const keys = Object.keys(store.data.icons);
  if (keys.length > MAX_ICONS) {
    keys.sort((a, b) => store.data.icons[a].time - store.data.icons[b].time);
    for (const k of keys.slice(0, keys.length - MAX_ICONS)) delete store.data.icons[k];
  }
  store.save();
}

function lookup(urls) {
  const out = {};
  for (const url of urls || []) {
    const host = hostOf(url);
    if (host && store.data.icons[host]) out[url] = store.data.icons[host].data;
  }
  return out;
}

function clear() {
  store.data.icons = {};
  store.save();
}

module.exports = { remember, lookup, clear };
