'use strict';
/*
 * Cookies: a container per website, and the cookie editor in the toolbar.
 *
 * Containers. Cookies of other companies embedded in a page (ads, like buttons, players) are kept in
 * a jar that belongs to the website in the address bar. The ad network you meet in a shop gets one
 * cookie there and a different one on a news site, so it can't tell that you are the same person.
 * Chromium does the enforcing, for requests and for scripts in frames alike:
 *   - its third-party cookie blocking is switched on (engineFeatures), so a site's regular cookies
 *     never leave for a page of another site;
 *   - cookies that third parties set are stored as partitioned (CHIPS): Shark adds the attribute,
 *     and Chromium then keeps them under the website they were set on.
 *
 * That switch belongs to the whole browser and is read at startup. Where containers must not apply
 * (Shields down for a site, requests made by extensions), Shark adds the regular cookies itself.
 */
const { webContents } = require('electron');
const { getDomain, getHostname } = require('tldts');
const settings = require('./settings');

// Read once: the engine can't change its mind while it runs.
const enforced = settings.get('shields.cookies') !== 'allow';

/** Chromium features to switch on before the app is ready. */
function engineFeatures() {
  return enforced ? ['ForceThirdPartyCookieBlockingEnabled'] : [];
}

// Like Chromium, treat alice.github.io and bob.github.io as different sites.
const PRIVATE = { allowPrivateDomains: true };
function siteOf(urlOrHost) {
  const bare = String(urlOrHost || '').replace(/^\./, '');
  return getDomain(bare, PRIVATE) || getHostname(bare) || '';
}

const isWeb = (url) => /^https?:/i.test(url || '');

/* ------------------------------------------------------------------ */
/* Cookie store access (DevTools protocol: it also knows the containers) */
/* ------------------------------------------------------------------ */

const idle = new Map(); // webContents id -> detach timer

async function devtools(wc, method, params) {
  if (!wc || wc.isDestroyed()) throw new Error('GONE');
  const { id } = wc;
  if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
  clearTimeout(idle.get(id));
  try {
    return await wc.debugger.sendCommand(method, params);
  } finally {
    clearTimeout(idle.get(id));
    const timer = setTimeout(() => {
      idle.delete(id);
      try { if (!wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach(); } catch { /* closed meanwhile */ }
    }, 8000);
    timer.unref?.();
    idle.set(id, timer);
  }
}

/** The request's own tab, or any other page of the same profile (requests of extension workers have none). */
function contentsFor(details, ses) {
  const own = details.webContents;
  if (own && !own.isDestroyed()) return own;
  const pages = webContents.getAllWebContents().filter((wc) => !wc.isDestroyed() && wc.session === ses);
  return pages.find((wc) => isWeb(wc.getURL())) || pages[0] || null;
}

const asHttp = (url) => url.replace(/^ws/i, 'http'); // wss: -> https:

/** A site's regular cookies (in no container) that may be sent with a cross-site request to `url`. */
async function regularCookies(details, ses, { anySameSite = false } = {}) {
  const wc = contentsFor(details, ses);
  if (!wc) return [];
  const { cookies } = await devtools(wc, 'Network.getCookies', { urls: [asHttp(details.url)] });
  return cookies.filter((c) => !c.partitionKey && (anySameSite || (c.sameSite === 'None' && c.secure)));
}

/* ------------------------------------------------------------------ */
/* Containers                                                         */
/* ------------------------------------------------------------------ */

/** True when a frame of another site sits between this request and the page (shop > bank > shop). */
function insideForeignFrame(details, site) {
  try {
    let frame = details.frame;
    if (frame && details.resourceType === 'subFrame') frame = frame.parent;
    for (let depth = 0; frame?.parent && depth < 12; depth++, frame = frame.parent) {
      if (isWeb(frame.url) && siteOf(frame.url) !== site) return true;
    }
  } catch { /* the frame is gone */ }
  return false;
}

const extensionRequests = new Set(); // request ids, so that the response is treated like the request

/**
 * What to do with the cookies of a request that isn't a page itself.
 *   'keep'    leave them to the engine
 *   'contain' store what the response sets in the page's container
 *   'strip'   remove them
 *   'regular' use the site's regular cookies although the engine wouldn't
 * @param {'container'|'block'|'allow'} policy the Shields setting on this page
 */
function treatment(details, topUrl, policy) {
  if (extensionRequests.has(details.id) || /^chrome-extension:/i.test(topUrl)) return enforced ? 'regular' : 'keep';
  if (!isWeb(topUrl)) return 'keep';
  const site = siteOf(topUrl);
  if (siteOf(asHttp(details.url)) === site) {
    return enforced && insideForeignFrame(details, site) ? 'regular' : 'keep';
  }
  if (policy === 'block') return 'strip';
  if (policy === 'allow') return enforced ? 'regular' : 'keep';
  // Turned on just now: until the next start the engine doesn't keep the containers apart yet.
  return enforced ? 'contain' : 'strip';
}

const headerName = (headers, name) => Object.keys(headers).find((h) => h.toLowerCase() === name);

/** Prepares the Cookie header. Returns a promise only when it has to look something up. */
function onRequest(details, ses, topUrl, policy, headers) {
  // Requests of extension workers have no page. An extension with access to a site counts as that site.
  if (!details.webContents && headers[headerName(headers, 'sec-fetch-site')] === 'none') {
    if (extensionRequests.size > 500) extensionRequests.clear();
    extensionRequests.add(details.id);
  }
  const how = treatment(details, topUrl, policy);
  const key = headerName(headers, 'cookie');
  if (how === 'strip' && key) delete headers[key];
  if (how !== 'regular') return null;
  return regularCookies(details, ses, { anySameSite: extensionRequests.has(details.id) }).then((regular) => {
    if (!regular.length) return;
    const names = new Set(regular.map((c) => c.name));
    const kept = key ? headers[key].split(/;\s*/).filter((pair) => pair && !names.has(pair.split('=')[0])) : [];
    headers[key || 'Cookie'] = [...regular.map((c) => `${c.name}=${c.value}`), ...kept].join('; ');
  }).catch(() => {});
}

/** Handles Set-Cookie. Changes `headers` in place and returns true, false, or a promise of either. */
function onResponse(details, ses, topUrl, policy, headers) {
  const key = headerName(headers, 'set-cookie');
  if (!key) {
    extensionRequests.delete(details.id);
    return false;
  }
  const how = treatment(details, topUrl, policy);
  extensionRequests.delete(details.id);
  if (how === 'strip') {
    delete headers[key];
    return true;
  }
  if (how === 'contain') {
    const next = headers[key].map(partitioned);
    const changed = next.some((line, i) => line !== headers[key][i]);
    headers[key] = next;
    return changed;
  }
  if (how === 'regular') return Promise.all(headers[key].map((line) => storeRegular(ses, details.url, line))).then(() => false);
  return false;
}

/** Adds "Partitioned" to a cookie meant for cross-site use. The engine refuses the others here anyway. */
function partitioned(line) {
  const attrs = line.split(';').slice(1).map((a) => a.trim().toLowerCase());
  if (!attrs.includes('samesite=none') || !attrs.includes('secure') || attrs.includes('partitioned')) return line;
  return `${line}; Partitioned`;
}

async function storeRegular(ses, url, line) {
  const c = parseSetCookie(line);
  if (!c.secure || c.sameSite !== 'None' || c.partitioned) return;
  await ses.cookies.set({
    url: asHttp(url),
    name: c.name,
    value: c.value,
    path: c.path,
    secure: true,
    httpOnly: c.httpOnly,
    sameSite: 'no_restriction',
    ...(c.domain ? { domain: c.domain } : {}),
    ...(c.expires != null ? { expirationDate: c.expires } : {}),
  }).catch(() => {});
}

function parseSetCookie(line) {
  const [pair, ...attrs] = String(line).split(';');
  const eq = pair.indexOf('=');
  const c = {
    name: (eq < 0 ? '' : pair.slice(0, eq)).trim(), value: pair.slice(eq + 1).trim(), domain: '', path: undefined, expires: null, secure: false, httpOnly: false, sameSite: '', partitioned: false,
  };
  let maxAge = null;
  for (const raw of attrs) {
    const i = raw.indexOf('=');
    const name = (i < 0 ? raw : raw.slice(0, i)).trim().toLowerCase();
    const value = i < 0 ? '' : raw.slice(i + 1).trim();
    if (name === 'domain') c.domain = value.replace(/^\./, '');
    else if (name === 'path' && value.startsWith('/')) c.path = value;
    else if (name === 'max-age' && /^-?\d+$/.test(value)) maxAge = Number(value);
    else if (name === 'expires') {
      const time = Date.parse(value);
      if (!Number.isNaN(time)) c.expires = time / 1000;
    } else if (name === 'secure') c.secure = true;
    else if (name === 'httponly') c.httpOnly = true;
    else if (name === 'partitioned') c.partitioned = true;
    else if (name === 'samesite') c.sameSite = { none: 'None', lax: 'Lax', strict: 'Strict' }[value.toLowerCase()] || '';
  }
  if (maxAge !== null) c.expires = maxAge > 0 ? Date.now() / 1000 + maxAge : 1;
  return c;
}

/* ------------------------------------------------------------------ */
/* Cookie editor                                                      */
/* ------------------------------------------------------------------ */

const SAME_SITE = new Set(['None', 'Lax', 'Strict']);
const MAX_COOKIES = 6000;

function pageOf(wc) {
  const url = wc && !wc.isDestroyed() ? wc.getURL() : '';
  return isWeb(url) ? { url, host: new URL(url).hostname, site: siteOf(url), secure: url.startsWith('https:') } : null;
}

const simple = (c) => ({
  name: c.name,
  value: c.value,
  domain: c.domain,
  path: c.path,
  secure: c.secure,
  httpOnly: c.httpOnly,
  sameSite: c.sameSite || '',
  expires: c.session || !(c.expires > 0) ? null : c.expires,
});

async function read(wc, page) {
  const { cookies } = await devtools(wc, 'Network.getAllCookies');
  return {
    own: cookies.filter((c) => !c.partitionKey && siteOf(c.domain) === page.site),
    contained: cookies.filter((c) => c.partitionKey && siteOf(c.partitionKey.topLevelSite) === page.site),
  };
}

/** The site's cookies, and how many cookies of which other sites are locked in its container. */
async function list(wc) {
  const page = pageOf(wc);
  if (!page) return null;
  const { own, contained } = await read(wc, page);
  const others = new Map();
  for (const c of contained) others.set(siteOf(c.domain), (others.get(siteOf(c.domain)) || 0) + 1);
  return {
    host: page.host,
    site: page.site,
    secure: page.secure,
    enforced,
    cookies: own.map(simple).sort((a, b) => a.name.localeCompare(b.name) || a.domain.localeCompare(b.domain)),
    contained: [...others].map(([domain, count]) => ({ domain, count })).sort((a, b) => b.count - a.count || a.domain.localeCompare(b.domain)),
  };
}

/** Checks and tidies a cookie that came from the editor or an imported file. Throws an error code. */
function clean(c) {
  const name = String(c?.name ?? '').trim();
  const value = String(c?.value ?? '');
  if (!name || /[;=\s\u0000-\u001f\u007f]/.test(name)) throw new Error('NAME');
  if (/[;\r\n\u0000]/.test(value)) throw new Error('VALUE');
  if (name.length + value.length > 4096) throw new Error('TOO_LONG');
  const domain = String(c?.domain ?? '').trim().toLowerCase();
  if (!/^\.?[a-z0-9_\-.[\]:]{1,253}$/.test(domain)) throw new Error('DOMAIN');
  const path = String(c?.path || '/').trim();
  if (!path.startsWith('/') || /[;\u0000-\u001f]/.test(path)) throw new Error('PATH');
  const sameSite = SAME_SITE.has(c?.sameSite) ? c.sameSite : '';
  return {
    name,
    value,
    domain,
    path,
    secure: Boolean(c?.secure) || sameSite === 'None' || /^__(Secure|Host)-/.test(name), // Chromium refuses these without it
    httpOnly: Boolean(c?.httpOnly),
    sameSite,
    expires: Number(c?.expires) > 0 ? Number(c.expires) : null,
  };
}

async function write(wc, c) {
  const res = await devtools(wc, 'Network.setCookie', {
    name: c.name,
    value: c.value,
    domain: c.domain,
    path: c.path,
    secure: c.secure,
    httpOnly: c.httpOnly,
    ...(c.sameSite ? { sameSite: c.sameSite } : {}),
    ...(c.expires ? { expires: c.expires } : {}),
  }).catch(() => null);
  return Boolean(res?.success);
}

const erase = (wc, c, partitionKey) => devtools(wc, 'Network.deleteCookies', { name: c.name, domain: c.domain, path: c.path, ...(partitionKey ? { partitionKey } : {}) });
const keyOf = (c) => `${c.domain}|${c.path}|${c.name}`;

/** Adds a cookie, or changes `original` into it. Returns { ok } or { error }. */
async function save(wc, original, next) {
  const page = pageOf(wc);
  if (!page) return { error: 'PAGE' };
  let c;
  try {
    c = clean(next);
  } catch (err) {
    return { error: err.message };
  }
  if (siteOf(c.domain) !== page.site) return { error: 'DOMAIN' };
  if (!(await write(wc, c))) return { error: 'REJECTED' };
  if (typeof original?.name === 'string' && siteOf(original.domain) === page.site && keyOf(original) !== keyOf(c)) await erase(wc, original).catch(() => {});
  return { ok: true };
}

async function remove(wc, cookies) {
  const page = pageOf(wc);
  if (!page || !Array.isArray(cookies)) return false;
  for (const c of cookies.slice(0, MAX_COOKIES)) {
    if (typeof c?.name === 'string' && siteOf(c.domain) === page.site) await erase(wc, { name: c.name, domain: String(c.domain), path: String(c.path || '/') });
  }
  return true;
}

/** Deletes the site's own cookies ('site') or everything in its container ('container'). */
async function clear(wc, what) {
  const page = pageOf(wc);
  if (!page) return 0;
  const { own, contained } = await read(wc, page);
  const doomed = what === 'container' ? contained : own;
  for (const c of doomed) await erase(wc, c, c.partitionKey);
  return doomed.length;
}

/* ---------- Export ---------- */

const toJson = (cookies) => JSON.stringify(cookies.map((c) => ({
  domain: c.domain,
  ...(c.expires ? { expirationDate: c.expires } : {}),
  hostOnly: !c.domain.startsWith('.'),
  httpOnly: c.httpOnly,
  name: c.name,
  path: c.path,
  sameSite: { None: 'no_restriction', Lax: 'lax', Strict: 'strict' }[c.sameSite] || 'unspecified',
  secure: c.secure,
  session: !c.expires,
  value: c.value,
})), null, 2);

const toNetscape = (cookies) => `# Netscape HTTP Cookie File\n\n${cookies.map((c) => [
  `${c.httpOnly ? '#HttpOnly_' : ''}${c.domain}`, c.domain.startsWith('.') ? 'TRUE' : 'FALSE', c.path, c.secure ? 'TRUE' : 'FALSE', Math.round(c.expires || 0), c.name, c.value,
].join('\t')).join('\n')}\n`;

const toHeader = (cookies) => cookies.map((c) => `${c.name}=${c.value}`).join('; ');

const FORMATS = { json: toJson, netscape: toNetscape, header: toHeader };

/** The site's cookies as text: 'json' (as in cookie editor extensions), 'netscape' (cookies.txt) or 'header'. */
async function exportText(wc, format) {
  const page = pageOf(wc);
  if (!page || !Object.hasOwn(FORMATS, format)) return null;
  const { own } = await read(wc, page);
  return { text: FORMATS[format](own.map(simple)), count: own.length, host: page.host };
}

/* ---------- Import ---------- */

const importedSameSite = (v) => ({ no_restriction: 'None', none: 'None', lax: 'Lax', strict: 'Strict' })[String(v ?? '').toLowerCase()] || '';

function fromJson(text, host) {
  const data = JSON.parse(text);
  const listed = Array.isArray(data) ? data : Array.isArray(data?.cookies) ? data.cookies : null;
  if (!listed) {
    // { "name": "value", ... }
    if (data && typeof data === 'object' && Object.values(data).every((v) => typeof v === 'string')) {
      return Object.entries(data).map(([name, value]) => ({ name, value, domain: host, path: '/', expires: null }));
    }
    throw new Error('FORMAT');
  }
  // Cookies that other companies set inside a website stay behind: here they would follow you everywhere.
  const embedded = (c) => Boolean(c.partitionKey?.topLevelSite) && siteOf(c.partitionKey.topLevelSite) !== siteOf(c.domain);
  return listed.filter((c) => c && typeof c === 'object' && !embedded(c)).map((c) => {
    let domain = String(c.domain || c.host || host);
    if (c.hostOnly === true) domain = domain.replace(/^\./, '');
    else if (c.hostOnly === false && !domain.startsWith('.')) domain = `.${domain}`;
    const expires = c.session === true ? null : Number(c.expirationDate ?? c.expires ?? c.expiry) || null;
    return {
      name: c.name,
      value: c.value,
      domain,
      path: c.path || '/',
      secure: c.secure === true,
      httpOnly: c.httpOnly === true,
      sameSite: importedSameSite(c.sameSite),
      expires: expires && expires > 1e11 ? expires / 1000 : expires, // some tools write milliseconds
    };
  });
}

function fromNetscape(text) {
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const httpOnly = raw.startsWith('#HttpOnly_');
    const line = httpOnly ? raw.slice(10) : raw;
    if (!line.trim() || line.startsWith('#')) continue;
    const f = line.split('\t');
    if (f.length < 6) continue;
    const domain = f[1].toUpperCase() === 'TRUE' && !f[0].startsWith('.') ? `.${f[0]}` : f[0];
    out.push({ name: f[5], value: f.slice(6).join('\t'), domain, path: f[2], secure: f[3].toUpperCase() === 'TRUE', httpOnly, sameSite: '', expires: Number(f[4]) || null });
  }
  return out;
}

function fromHeader(text, page) {
  return text.replace(/^\s*cookie:\s*/i, '').split(/;\s*/).map((pair) => pair.trim()).filter((pair) => pair.includes('=')).map((pair) => {
    const eq = pair.indexOf('=');
    return { name: pair.slice(0, eq).trim(), value: pair.slice(eq + 1).trim(), domain: page.host, path: '/', secure: page.secure, httpOnly: false, sameSite: '', expires: null };
  });
}

function parse(text, page) {
  const body = String(text || '').replace(/^\uFEFF/, '').trim();
  if (!body) throw new Error('EMPTY');
  if (/^[[{]/.test(body)) {
    try {
      return fromJson(body, page.host);
    } catch {
      throw new Error('FORMAT');
    }
  }
  const lines = fromNetscape(body);
  if (lines.length) return lines;
  if (!/[\r\n]/.test(body) && body.includes('=')) return fromHeader(body, page);
  throw new Error('FORMAT');
}

/** Moves a cookie of another website to the one that is open. */
function moveTo(page, c) {
  const wide = c.domain.startsWith('.') && page.site.includes('.') && /[a-z]/i.test(page.site); // not for localhost and IP addresses
  return { ...c, domain: wide ? `.${page.site}` : page.host };
}

/**
 * Imports cookies from text (JSON, cookies.txt or "a=1; b=2").
 * Cookies of another website need a decision first: without `target` the answer is { choose: [sites] }.
 * @param {'original'|'here'} [target] keep their own addresses, or move them to the open site
 */
async function importText(wc, text, target) {
  const page = pageOf(wc);
  if (!page) return { error: 'PAGE' };
  let found;
  try {
    found = parse(text, page).slice(0, MAX_COOKIES);
  } catch (err) {
    return { error: err.message };
  }
  const cookies = [];
  let failed = 0;
  for (const raw of found) {
    try { cookies.push(clean(raw)); } catch { failed++; }
  }
  if (!cookies.length) return { error: 'FORMAT' };
  const foreign = [...new Set(cookies.map((c) => siteOf(c.domain)).filter((s) => s !== page.site))];
  if (foreign.length && !target) return { choose: foreign, total: cookies.length, site: page.site };
  return store(wc, target === 'here' ? cookies.map((c) => moveTo(page, c)) : cookies, failed);
}

async function store(wc, cookies, failed) {
  const now = Date.now() / 1000;
  let added = 0;
  let expired = 0;
  for (const c of cookies) {
    if (c.expires && c.expires < now) expired++;
    else if (await write(wc, c)) added++;
    else failed++;
  }
  return { added, expired, failed };
}

/**
 * Imports the cookies of all websites at once, e.g. exported from another browser with the Cookie-Editor
 * extension (Settings > Import). They go to the profile, or space, that `wc` belongs to.
 */
async function importAll(wc, text) {
  let found;
  try {
    found = parse(text, { host: '', site: '', secure: true });
  } catch (err) {
    return { error: err.message };
  }
  const cookies = [];
  let failed = 0;
  for (const raw of found.slice(0, MAX_COOKIES)) {
    try { cookies.push(clean(raw)); } catch { failed++; }
  }
  if (!cookies.length) return { error: 'FORMAT' };
  return { ...await store(wc, cookies, failed), sites: new Set(cookies.map((c) => siteOf(c.domain))).size };
}

module.exports = {
  engineFeatures,
  enforced,
  siteOf,
  onRequest,
  onResponse,
  list,
  save,
  remove,
  clear,
  exportText,
  importText,
  importAll,
  parseSetCookie,
  partitioned,
};
