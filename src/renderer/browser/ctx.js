// Shared state for the browser UI modules.
export const NEWTAB = 'shark://newtab/';

export const ctx = {
  api: window.shark,
  kind: 'normal',
  partition: 'persist:shark',
  platform: window.shark?.platform || 'win32',
  settings: null,
  engines: {},
  bookmarks: [],
  spaces: [], // see main/spaces.js; the first one is 'default'
  downloads: [],
  tabs: null,
  omnibox: null,
  claude: null,
  ui: null,
};

export const PARTITIONS = { normal: 'persist:shark', private: 'shark-private', tor: 'shark-tor' };

/** The partition (cookies, site storage) that the tabs of a space use. */
export function partitionFor(space) {
  return ctx.kind === 'normal' && space && space !== 'default' ? `persist:shark-space-${space}` : ctx.partition;
}

export function isNewTab(url) {
  return !url || url === NEWTAB || url === 'shark://newtab' || url === 'about:blank';
}

export function isInternal(url) {
  return typeof url === 'string' && url.startsWith('shark://');
}

/** Engine id for this window. Tor windows swap Google (which captchas Tor exits) for DuckDuckGo. */
export function engineId() {
  const id = ctx.settings?.search?.engine || 'google';
  const valid = ctx.engines[id] && !ctx.engines[id].site ? id : 'google';
  return ctx.kind === 'tor' && valid === 'google' ? 'duckduckgo' : valid;
}

export function engineById(id) {
  return ctx.engines[id || engineId()] || ctx.engines.google || { name: 'Google', search: 'https://www.google.com/search?q=%s' };
}

export function searchURL(query, id) {
  return engineById(id).search.replace('%s', encodeURIComponent(query));
}

export function engineName(id) {
  return engineById(id).name;
}

/** "@yt cats" or "yt cats" with a known keyword -> { id, query }. */
export function keywordSearch(text) {
  const m = /^@?([a-z0-9._-]{1,24})\s+(.*)$/i.exec(text);
  if (!m) return null;
  const kw = m[1].toLowerCase();
  const hit = Object.entries(ctx.engines).find(([, e]) => e.keyword && e.keyword.toLowerCase() === kw);
  // Without "@" only custom keywords count ("w polsce" must stay a normal search).
  if (!hit || (!text.startsWith('@') && !hit[1].custom)) return null;
  return { id: hit[0], query: m[2] };
}

const SCHEME = /^(https?|file|shark|view-source|about|data|blob|chrome-extension):/i;

/** Turns omnibox text into a URL, or returns null when it should be searched. */
export function urlFromInput(text) {
  const value = text.trim();
  if (!value) return null;
  if (SCHEME.test(value)) {
    if (/^javascript:/i.test(value)) return null;
    return value;
  }
  if (/\s/.test(value)) return null;
  if (/^(localhost|127\.0\.0\.1|\[[0-9a-f:]+\])(:\d+)?(\/.*)?$/i.test(value)) return `http://${value}`;
  if (/^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/.*)?$/.test(value)) return `http://${value}`;
  if (/^[^\s/?#]+\.(onion)(:\d+)?([/?#].*)?$/i.test(value)) return `http://${value}`;
  if (/^([a-z0-9-]+\.)+([a-z]{2,63}|xn--[a-z0-9-]+)(:\d+)?([/?#].*)?$/i.test(value)) return `https://${value}`;
  return null;
}

export function resolveInput(text) {
  return urlFromInput(text) || searchURL(text.trim());
}
