'use strict';
/* Search engines, keywords and search suggestions. Suggestions are fetched from
 * the UI's own session, so they never carry the user's browsing cookies. */
const { net } = require('electron');
const settings = require('./settings');
const { JsonStore } = require('./store');

// `site: true` engines are keyword-only site searches (not offered as the default).
const ENGINES = {
  google: {
    name: 'Google',
    keyword: 'g',
    search: 'https://www.google.com/search?q=%s',
    suggest: 'https://suggestqueries.google.com/complete/search?client=firefox&ie=utf-8&oe=utf-8&q=%s',
    home: 'https://www.google.com/',
  },
  duckduckgo: {
    name: 'DuckDuckGo',
    keyword: 'd',
    search: 'https://duckduckgo.com/?q=%s',
    suggest: 'https://duckduckgo.com/ac/?q=%s&type=list',
    home: 'https://duckduckgo.com/',
  },
  brave: {
    name: 'Brave Search',
    keyword: 'br',
    search: 'https://search.brave.com/search?q=%s',
    suggest: 'https://search.brave.com/api/suggest?q=%s',
    home: 'https://search.brave.com/',
  },
  bing: {
    name: 'Bing',
    keyword: 'b',
    search: 'https://www.bing.com/search?q=%s',
    suggest: 'https://api.bing.com/osjson.aspx?query=%s',
    home: 'https://www.bing.com/',
  },
  startpage: {
    name: 'Startpage',
    keyword: 'sp',
    search: 'https://www.startpage.com/sp/search?query=%s',
    suggest: null,
    home: 'https://www.startpage.com/',
  },
  ecosia: {
    name: 'Ecosia',
    keyword: 'e',
    search: 'https://www.ecosia.org/search?q=%s',
    suggest: 'https://ac.ecosia.org/autocomplete?q=%s&type=list',
    home: 'https://www.ecosia.org/',
  },
  youtube: {
    name: 'YouTube',
    keyword: 'yt',
    search: 'https://www.youtube.com/results?search_query=%s',
    suggest: null,
    home: 'https://www.youtube.com/',
    site: true,
  },
  wikipedia: {
    name: 'Wikipedia',
    keyword: 'w',
    search: 'https://wikipedia.org/w/index.php?search=%s',
    suggest: null,
    home: 'https://wikipedia.org/',
    site: true,
  },
  maps: {
    name: 'Google Maps',
    keyword: 'm',
    search: 'https://www.google.com/maps/search/%s',
    suggest: null,
    home: 'https://www.google.com/maps',
    site: true,
  },
};

const customStore = new JsonStore('engines', { custom: [] });

function customEngines() {
  return customStore.data.custom.filter((e) => e && typeof e.id === 'string' && typeof e.search === 'string');
}

function all() {
  const out = {};
  for (const [id, e] of Object.entries(ENGINES)) out[id] = e;
  for (const e of customEngines()) out[e.id] = { name: e.name, keyword: e.keyword, search: e.search, suggest: null, custom: true };
  return out;
}

function isSelectable(id) {
  const e = all()[id];
  return Boolean(e) && !e.site;
}

function engineById(id) {
  return all()[id] || ENGINES.google;
}

async function suggest(text, { kind = 'normal', engine: engineId } = {}) {
  const query = String(text || '').trim().slice(0, 200);
  if (!query || kind === 'tor' || !settings.get('search.suggestions')) return [];
  const engine = engineById(engineId && all()[engineId] ? engineId : settings.get('search.engine'));
  if (!engine.suggest) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const res = await net.fetch(engine.suggest.replace('%s', encodeURIComponent(query)), {
      signal: controller.signal,
      credentials: 'omit',
    });
    if (!res.ok) return [];
    const raw = await res.text();
    const data = JSON.parse(raw);
    const list = Array.isArray(data) && Array.isArray(data[1]) ? data[1] : [];
    return list.filter((s) => typeof s === 'string').slice(0, 6);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/** Engine id for a window kind. Tor windows swap Google (which captchas Tor exits) for DuckDuckGo. */
function engineFor(kind) {
  const id = settings.get('search.engine');
  const valid = isSelectable(id) ? id : 'google';
  return kind === 'tor' && valid === 'google' ? 'duckduckgo' : valid;
}

/** Engines for renderers: no suggest endpoints. Built-in engines carry a bundled
 * icon (served from shark://<any page>/assets/), so it shows before the site is ever visited. */
function engines() {
  return Object.fromEntries(Object.entries(all()).map(([id, e]) => [id, {
    name: e.name, search: e.search, keyword: e.keyword || '', custom: Boolean(e.custom), site: Boolean(e.site), home: e.home || '',
    icon: ENGINES[id] && !e.custom ? `/assets/engines/${id}.png` : '',
  }]));
}

function cleanKeyword(value) {
  return String(value || '').trim().replace(/^@/, '').toLowerCase().slice(0, 24);
}

function validate({ name, keyword, search }, ignoreId = null) {
  const n = String(name || '').trim().slice(0, 60);
  const k = cleanKeyword(keyword);
  const s = String(search || '').trim().slice(0, 2000);
  if (!n) throw new Error('NAME');
  if (!/^[a-z0-9._-]+$/.test(k)) throw new Error('KEYWORD');
  let u;
  try { u = new URL(s.replace('%s', 'x')); } catch { throw new Error('URL'); }
  if (!/^https?:$/.test(u.protocol) || !s.includes('%s')) throw new Error('URL');
  for (const [id, e] of Object.entries(all())) {
    if (id !== ignoreId && (e.keyword || '').toLowerCase() === k) throw new Error('KEYWORD_TAKEN');
  }
  return { name: n, keyword: k, search: s };
}

function addEngine(input) {
  const clean = validate(input);
  const id = `custom-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  customStore.data.custom.push({ id, ...clean });
  customStore.save();
  return engines();
}

function updateEngine(id, input) {
  const list = customStore.data.custom;
  const idx = list.findIndex((e) => e.id === id);
  if (idx < 0) throw new Error('NOT_FOUND');
  list[idx] = { id, ...validate(input, id) };
  customStore.save();
  return engines();
}

function removeEngine(id) {
  customStore.data.custom = customStore.data.custom.filter((e) => e.id !== id);
  customStore.save();
  if (settings.get('search.engine') === id) settings.set('search.engine', 'google', { internal: true });
  return engines();
}

module.exports = { ENGINES, suggest, engines, engineFor, isSelectable, addEngine, updateEngine, removeEngine, engineById };
