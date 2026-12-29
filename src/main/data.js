'use strict';
/*
 * User data that belongs to the normal (non-private) profile:
 * history, top sites, pinned favorites, bookmarks, site settings, stats and session.
 */
const crypto = require('node:crypto');
const { JsonStore } = require('./store');

const MAX_HISTORY = 30000;
const MAX_HOSTS = 4000;
const DAY = 86400e3;
// Cookie-consent and sign-in pages people only pass through: never a "most visited" tile.
const PASS_THROUGH_HOSTS = /^(consent\.(google|youtube)\.[a-z.]+|accounts\.google\.[a-z.]+|accounts\.youtube\.com|login\.microsoftonline\.com|login\.live\.com|appleid\.apple\.com)$/i;

const uid = () => crypto.randomBytes(8).toString('hex');

function safeURL(url) {
  try { return new URL(url); } catch { return null; }
}

function isWebURL(url) {
  return typeof url === 'string' && /^https?:\/\//i.test(url);
}

function cleanText(value, max = 500) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

/* ------------------------------------------------------------------ */
/* History + top sites                                                */
/* ------------------------------------------------------------------ */

const historyStore = new JsonStore('history', { entries: [], hosts: {} }, { mergeDefaults: false, delay: 1500 });
if (!Array.isArray(historyStore.data.entries)) historyStore.data = { entries: [], hosts: {} };

function recencyWeight(last) {
  const age = Date.now() - last;
  if (age < 4 * DAY) return 1;
  if (age < 14 * DAY) return 0.7;
  if (age < 31 * DAY) return 0.5;
  if (age < 90 * DAY) return 0.3;
  return 0.1;
}

function frecency(h) {
  return h.count * recencyWeight(h.last);
}

function trimHosts(hosts) {
  if (Object.keys(hosts).length <= MAX_HOSTS) return;
  const sorted = Object.entries(hosts).sort((a, b) => frecency(a[1]) - frecency(b[1]));
  for (const [k] of sorted.slice(0, sorted.length - MAX_HOSTS)) delete hosts[k];
}

const history = {
  addVisit(url, title) {
    if (!isWebURL(url)) return;
    const u = safeURL(url);
    if (!u) return;
    const now = Date.now();
    const entries = historyStore.data.entries;
    const last = entries[entries.length - 1];
    title = cleanText(title);
    if (last && last.url === url && now - last.time < 30 * 60e3) {
      last.time = now;
      if (title) last.title = title;
    } else {
      entries.push({ id: uid(), url, title, time: now });
      if (entries.length > MAX_HISTORY) entries.splice(0, entries.length - MAX_HISTORY);
    }
    const hosts = historyStore.data.hosts;
    const key = u.host;
    const h = hosts[key] || (hosts[key] = { count: 0, last: 0, title: '', url: `${u.origin}/` });
    h.count += 1;
    h.last = now;
    if (title && (u.pathname === '/' || !h.title)) h.title = title;
    trimHosts(hosts);
    historyStore.save();
  },

  updateTitle(url, title) {
    title = cleanText(title);
    if (!title || !isWebURL(url)) return;
    const entries = historyStore.data.entries;
    for (let i = entries.length - 1; i >= Math.max(0, entries.length - 15); i--) {
      if (entries[i].url === url) {
        entries[i].title = title;
        break;
      }
    }
    const u = safeURL(url);
    const h = u && historyStore.data.hosts[u.host];
    if (h && (u.pathname === '/' || !h.title)) h.title = title;
    historyStore.save();
  },

  /** Adds visits from another browser ({url, title, time}). Importing the same ones again changes nothing. */
  importMany(visits) {
    const { entries, hosts } = historyStore.data;
    const known = new Set(entries.map((e) => `${e.time}|${e.url}`));
    const now = Date.now();
    let added = 0;
    for (const v of visits) {
      const time = Math.round(Number(v?.time));
      if (!isWebURL(v?.url) || v.url.length > 4096 || !(time > 0 && time <= now) || known.has(`${time}|${v.url}`)) continue;
      const u = safeURL(v.url);
      if (!u) continue;
      known.add(`${time}|${v.url}`);
      const title = cleanText(v.title);
      entries.push({ id: uid(), url: v.url, title, time });
      const h = hosts[u.host] || (hosts[u.host] = { count: 0, last: 0, title: '', url: `${u.origin}/` });
      h.count += 1;
      h.last = Math.max(h.last, time);
      if (title && !h.title) h.title = title;
      added++;
    }
    if (!added) return 0;
    entries.sort((a, b) => a.time - b.time);
    if (entries.length > MAX_HISTORY) entries.splice(0, entries.length - MAX_HISTORY);
    trimHosts(hosts);
    historyStore.save();
    return added;
  },

  search({ query = '', before = Infinity, limit = 200 } = {}) {
    const q = cleanText(query).toLowerCase();
    const out = [];
    const entries = historyStore.data.entries;
    for (let i = entries.length - 1; i >= 0 && out.length < limit; i--) {
      const e = entries[i];
      if (e.time >= before) continue;
      if (q && !e.url.toLowerCase().includes(q) && !e.title.toLowerCase().includes(q)) continue;
      out.push(e);
    }
    return out;
  },

  remove(ids) {
    const set = new Set(ids);
    historyStore.data.entries = historyStore.data.entries.filter((e) => !set.has(e.id));
    historyStore.save();
  },

  clear(since = 0) {
    if (!since) {
      historyStore.data = { entries: [], hosts: {} };
    } else {
      historyStore.data.entries = historyStore.data.entries.filter((e) => e.time < since);
      for (const [k, h] of Object.entries(historyStore.data.hosts)) {
        if (h.last >= since) delete historyStore.data.hosts[k];
      }
    }
    historyStore.save();
  },

  /** Omnibox matches: most relevant hosts first, then individual pages. */
  matches(query, limit = 6) {
    const q = cleanText(query).toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '');
    if (!q) return [];
    const results = [];
    for (const [host, h] of Object.entries(historyStore.data.hosts)) {
      const bare = host.replace(/^www\./, '');
      let score = 0;
      if (bare.startsWith(q)) score = 3;
      else if (bare.includes(q)) score = 1.5;
      else if (h.title.toLowerCase().includes(q)) score = 1;
      if (score) results.push({ url: h.url, title: h.title || bare, score: score * (1 + frecency(h)), host: bare, inline: bare.startsWith(q) });
    }
    const seen = new Set(results.map((r) => r.url));
    const entries = historyStore.data.entries;
    for (let i = entries.length - 1, scanned = 0; i >= 0 && scanned < 6000; i--, scanned++) {
      const e = entries[i];
      if (seen.has(e.url)) continue;
      const hay = `${e.url} ${e.title}`.toLowerCase();
      if (hay.includes(q)) {
        seen.add(e.url);
        results.push({ url: e.url, title: e.title, score: 0.8 * recencyWeight(e.time), host: '' });
      }
    }
    return results.sort((a, b) => b.score - a.score).slice(0, limit);
  },

  topSites(limit = 8, exclude = []) {
    const skip = new Set(exclude.map((u) => safeURL(u)?.host).filter(Boolean));
    for (const hidden of pinsStore.data.hidden) skip.add(hidden);
    return Object.entries(historyStore.data.hosts)
      .filter(([host]) => !skip.has(host) && !PASS_THROUGH_HOSTS.test(host))
      .sort((a, b) => frecency(b[1]) - frecency(a[1]))
      .slice(0, limit)
      .map(([host, h]) => ({ host, url: h.url, title: h.title || host.replace(/^www\./, ''), count: h.count }));
  },

  countSince(since) {
    let pages = 0;
    const hosts = new Set();
    const entries = historyStore.data.entries;
    for (let i = entries.length - 1; i >= 0 && entries[i].time >= since; i--) {
      pages += 1;
      const u = safeURL(entries[i].url);
      if (u) hosts.add(u.host);
    }
    return { pages, sites: hosts.size };
  },
};

/* ------------------------------------------------------------------ */
/* Pinned favorites (new tab page)                                    */
/* ------------------------------------------------------------------ */

const pinsStore = new JsonStore('pins', { pins: [], hidden: [] });
const MAX_PINS = 12;

const pins = {
  list: () => pinsStore.data.pins,
  add({ url, title }) {
    if (!isWebURL(url)) throw new Error('Only http(s) addresses can be pinned');
    if (pinsStore.data.pins.some((p) => p.url === url)) return pinsStore.data.pins;
    if (pinsStore.data.pins.length >= MAX_PINS) throw new Error('PIN_LIMIT');
    pinsStore.data.pins.push({ id: uid(), url, title: cleanText(title, 80) || safeURL(url).hostname });
    pinsStore.save();
    return pinsStore.data.pins;
  },
  update(id, { url, title }) {
    const pin = pinsStore.data.pins.find((p) => p.id === id);
    if (!pin) return pinsStore.data.pins;
    if (url !== undefined) {
      if (!isWebURL(url)) throw new Error('Only http(s) addresses can be pinned');
      pin.url = url;
    }
    if (title !== undefined) pin.title = cleanText(title, 80);
    pinsStore.save();
    return pinsStore.data.pins;
  },
  remove(id) {
    pinsStore.data.pins = pinsStore.data.pins.filter((p) => p.id !== id);
    pinsStore.save();
    return pinsStore.data.pins;
  },
  reorder(ids) {
    const byId = new Map(pinsStore.data.pins.map((p) => [p.id, p]));
    const next = ids.map((id) => byId.get(id)).filter(Boolean);
    for (const p of pinsStore.data.pins) if (!next.includes(p)) next.push(p);
    pinsStore.data.pins = next;
    pinsStore.save();
    return next;
  },
  hideTopSite(url) {
    const host = safeURL(url)?.host;
    if (host && !pinsStore.data.hidden.includes(host)) {
      pinsStore.data.hidden.push(host);
      pinsStore.save();
    }
  },
  resetHidden() {
    pinsStore.data.hidden = [];
    pinsStore.save();
  },
};

/* ------------------------------------------------------------------ */
/* Bookmarks                                                          */
/* ------------------------------------------------------------------ */

const bookmarksStore = new JsonStore('bookmarks', { items: [] });

const bookmarks = {
  list: () => bookmarksStore.data.items,
  find: (url) => bookmarksStore.data.items.find((b) => b.url === url) || null,
  add({ url, title, folder = 'bar', group = '' }) {
    if (typeof url !== 'string' || !/^(https?|file|shark):/i.test(url)) throw new Error('Invalid bookmark address');
    const existing = bookmarks.find(url);
    if (existing) return existing;
    const item = {
      id: uid(),
      url,
      title: cleanText(title, 200) || url,
      folder: folder === 'other' ? 'other' : 'bar',
      group: cleanText(group, 120),
      added: Date.now(),
    };
    bookmarksStore.data.items.push(item);
    bookmarksStore.save();
    return item;
  },
  update(id, patch) {
    const item = bookmarksStore.data.items.find((b) => b.id === id);
    if (!item) return null;
    if (patch.title !== undefined) item.title = cleanText(patch.title, 200);
    if (patch.url !== undefined && /^(https?|file|shark):/i.test(patch.url)) item.url = patch.url;
    if (patch.folder === 'bar' || patch.folder === 'other') item.folder = patch.folder;
    bookmarksStore.save();
    return item;
  },
  remove(id) {
    bookmarksStore.data.items = bookmarksStore.data.items.filter((b) => b.id !== id);
    bookmarksStore.save();
  },
  removeByUrl(url) {
    bookmarksStore.data.items = bookmarksStore.data.items.filter((b) => b.url !== url);
    bookmarksStore.save();
  },
  move(id, toIndex) {
    const items = bookmarksStore.data.items;
    const from = items.findIndex((b) => b.id === id);
    if (from < 0) return;
    const [item] = items.splice(from, 1);
    items.splice(Math.max(0, Math.min(items.length, toIndex)), 0, item);
    bookmarksStore.save();
  },
  /** Bulk import; skips addresses that are already bookmarked. */
  importMany(list) {
    let added = 0;
    const known = new Set(bookmarksStore.data.items.map((b) => b.url));
    for (const b of list) {
      if (!b || typeof b.url !== 'string' || !/^https?:/i.test(b.url) || known.has(b.url)) continue;
      known.add(b.url);
      bookmarksStore.data.items.push({
        id: uid(),
        url: b.url,
        title: cleanText(b.title, 200) || b.url,
        folder: b.folder === 'bar' ? 'bar' : 'other',
        group: cleanText(b.group, 120),
        added: Date.now(),
      });
      added += 1;
    }
    bookmarksStore.save();
    return added;
  },
};

/* ------------------------------------------------------------------ */
/* Site settings: shields exceptions + permission decisions           */
/* ------------------------------------------------------------------ */

const sitesStore = new JsonStore('sites', { shieldsDown: {}, permissions: {} });

const sites = {
  shieldsDown: (host) => Boolean(host && sitesStore.data.shieldsDown[host]),
  setShields(host, up) {
    if (!host) return;
    if (up) delete sitesStore.data.shieldsDown[host];
    else sitesStore.data.shieldsDown[host] = true;
    sitesStore.save();
  },
  permission: (origin, perm) => sitesStore.data.permissions[origin]?.[perm] || null,
  setPermission(origin, perm, value) {
    const entry = sitesStore.data.permissions[origin] || (sitesStore.data.permissions[origin] = {});
    if (value) entry[perm] = value;
    else delete entry[perm];
    if (!Object.keys(entry).length) delete sitesStore.data.permissions[origin];
    sitesStore.save();
  },
  list: () => ({
    shieldsDown: Object.keys(sitesStore.data.shieldsDown),
    permissions: sitesStore.data.permissions,
  }),
  resetOrigin(origin) {
    delete sitesStore.data.permissions[origin];
    sitesStore.save();
  },
  clearAll() {
    sitesStore.data = { shieldsDown: {}, permissions: {} };
    sitesStore.save();
  },
};

/* ------------------------------------------------------------------ */
/* Shields statistics                                                 */
/* ------------------------------------------------------------------ */

const statsStore = new JsonStore('stats', { since: Date.now(), totals: { blocked: 0, upgrades: 0 }, days: {} }, { delay: 3000 });

// Rough per-request estimates, same spirit as other privacy browsers.
const AVG_BLOCKED_BYTES = 22 * 1024;
const AVG_BLOCKED_MS = 50;

function dayKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

const stats = {
  addBlocked(n = 1) {
    statsStore.data.totals.blocked += n;
    const key = dayKey();
    const day = statsStore.data.days[key] || (statsStore.data.days[key] = { blocked: 0, upgrades: 0 });
    day.blocked += n;
    statsStore.save();
  },
  addUpgrade() {
    statsStore.data.totals.upgrades += 1;
    const key = dayKey();
    const day = statsStore.data.days[key] || (statsStore.data.days[key] = { blocked: 0, upgrades: 0 });
    day.upgrades += 1;
    statsStore.save();
  },
  summary() {
    const { totals, days, since } = statsStore.data;
    // Drop day buckets older than ~2 months.
    const cutoff = dayKey(new Date(Date.now() - 62 * DAY));
    for (const key of Object.keys(days)) if (key < cutoff) delete days[key];
    const last7 = [];
    for (let i = 6; i >= 0; i--) {
      const date = new Date(Date.now() - i * DAY);
      const key = dayKey(date);
      last7.push({ date: key, blocked: days[key]?.blocked || 0, upgrades: days[key]?.upgrades || 0 });
    }
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const today = history.countSince(startOfToday.getTime());
    const week = history.countSince(Date.now() - 7 * DAY);
    return {
      since,
      blocked: totals.blocked,
      upgrades: totals.upgrades,
      bandwidthBytes: totals.blocked * AVG_BLOCKED_BYTES,
      timeSavedMs: totals.blocked * AVG_BLOCKED_MS,
      last7,
      pagesToday: today.pages,
      sitesThisWeek: week.sites,
    };
  },
  reset() {
    statsStore.data = { since: Date.now(), totals: { blocked: 0, upgrades: 0 }, days: {} };
    statsStore.save();
  },
};

/* ------------------------------------------------------------------ */
/* Session (open tabs) + window bounds                                */
/* ------------------------------------------------------------------ */

const sessionStore = new JsonStore('session', { windows: {}, bounds: null }, { delay: 1000 });

const session = {
  get: () => sessionStore.data,
  setWindow(id, state) {
    sessionStore.data.windows[id] = state;
    sessionStore.save();
  },
  removeWindow(id) {
    delete sessionStore.data.windows[id];
    sessionStore.save();
  },
  takeWindows() {
    const list = Object.values(sessionStore.data.windows).filter((w) => Array.isArray(w.tabs) && w.tabs.length);
    sessionStore.data.windows = {};
    sessionStore.save();
    return list;
  },
  /** "Close and keep my tabs": restore the session at the next start, whatever the startup setting says. */
  setRestoreOnce(value) {
    sessionStore.data.restoreOnce = Boolean(value);
    sessionStore.save();
  },
  takeRestoreOnce() {
    const value = Boolean(sessionStore.data.restoreOnce);
    if (value) {
      sessionStore.data.restoreOnce = false;
      sessionStore.save();
    }
    return value;
  },
  /** "Close all tabs": nothing is left to restore. */
  clearWindows() {
    sessionStore.data.windows = {};
    sessionStore.data.restoreOnce = false;
    sessionStore.save();
  },
  setBounds(bounds) {
    sessionStore.data.bounds = bounds;
    sessionStore.save();
  },
};

module.exports = { history, pins, bookmarks, sites, stats, session, uid, isWebURL, safeURL, cleanText };
