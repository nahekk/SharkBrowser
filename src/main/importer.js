'use strict';
/*
 * Moves data over from other browsers.
 *
 * Read straight from the other browser's profile on this computer: bookmarks, history and the list of
 * extensions (which are then installed from the Chrome Web Store, without their data). Works for
 * Chromium browsers and, for bookmarks and history, Firefox.
 * Passwords and cookies are encrypted for the browser they belong to, and Shark doesn't try to get
 * around that: they come as a file the user exports there (see passwords.js and cookies.js).
 * Nothing in the other browser's profile is ever changed, and nothing leaves the computer.
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { bookmarks, history } = require('./data');

const HISTORY_LIMIT = 20000;
const NAMES = {
  brave: 'Brave', chrome: 'Google Chrome', edge: 'Microsoft Edge', opera: 'Opera', operagx: 'Opera GX', vivaldi: 'Vivaldi', chromium: 'Chromium', firefox: 'Firefox',
};

/** Where each browser keeps its profiles on this system. */
function profileRoots() {
  const home = os.homedir();
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const roaming = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return {
      brave: path.join(local, 'BraveSoftware', 'Brave-Browser', 'User Data'),
      chrome: path.join(local, 'Google', 'Chrome', 'User Data'),
      edge: path.join(local, 'Microsoft', 'Edge', 'User Data'),
      opera: path.join(roaming, 'Opera Software', 'Opera Stable'),
      operagx: path.join(roaming, 'Opera Software', 'Opera GX Stable'),
      vivaldi: path.join(local, 'Vivaldi', 'User Data'),
      chromium: path.join(local, 'Chromium', 'User Data'),
      firefox: path.join(roaming, 'Mozilla', 'Firefox'),
    };
  }
  if (process.platform === 'darwin') {
    const support = path.join(home, 'Library', 'Application Support');
    return {
      brave: path.join(support, 'BraveSoftware', 'Brave-Browser'),
      chrome: path.join(support, 'Google', 'Chrome'),
      edge: path.join(support, 'Microsoft Edge'),
      opera: path.join(support, 'com.operasoftware.Opera'),
      operagx: path.join(support, 'com.operasoftware.OperaGX'),
      vivaldi: path.join(support, 'Vivaldi'),
      chromium: path.join(support, 'Chromium'),
      firefox: path.join(support, 'Firefox'),
    };
  }
  const config = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  return {
    brave: path.join(config, 'BraveSoftware', 'Brave-Browser'),
    chrome: path.join(config, 'google-chrome'),
    edge: path.join(config, 'microsoft-edge'),
    opera: path.join(config, 'opera'),
    vivaldi: path.join(config, 'vivaldi'),
    chromium: path.join(config, 'chromium'),
    firefox: path.join(home, '.mozilla', 'firefox'),
  };
}

const readJson = (file) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
};
const exists = (...parts) => fs.existsSync(path.join(...parts));

/* ------------------------------------------------------------------ */
/* Profiles                                                           */
/* ------------------------------------------------------------------ */

function chromiumProfiles(browser, root) {
  const known = readJson(path.join(root, 'Local State'))?.profile?.info_cache || {};
  let dirs = [];
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && /^(Default|Profile \d+)$/.test(d.name) && exists(root, d.name, 'Preferences')).map((d) => d.name);
  } catch { /* not readable */ }
  if (!dirs.length && exists(root, 'Preferences')) dirs = ['']; // Opera's older layout: the folder is the profile
  return dirs.map((dir) => ({ id: `${browser}:${dir}`, browser, dir: path.join(root, dir), profile: dirs.length > 1 ? String(known[dir]?.name || dir) : '' }));
}

function firefoxProfiles(root) {
  let base;
  try { base = fs.readFileSync(path.join(root, 'profiles.ini'), 'utf8'); } catch { return []; }
  const out = [];
  for (const block of base.split(/\r?\n(?=\[)/)) {
    if (!/^\[Profile/.test(block.trim())) continue;
    const value = (key) => block.match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1].trim();
    const rel = value('Path');
    if (!rel) continue;
    const dir = value('IsRelative') === '0' ? rel : path.join(root, rel);
    if (exists(dir, 'places.sqlite')) out.push({ id: `firefox:${path.basename(dir)}`, browser: 'firefox', dir, profile: value('Name') || '' });
  }
  if (out.length === 1) out[0].profile = '';
  return out;
}

function profiles() {
  return Object.entries(profileRoots()).flatMap(([browser, root]) => (exists(root) ? (browser === 'firefox' ? firefoxProfiles(root) : chromiumProfiles(browser, root)) : []));
}

/** What can be moved from where. @returns {{id, browser, name, profile, bookmarks, history, extensions}[]} */
function sources() {
  return profiles().map((p) => ({
    id: p.id,
    browser: p.browser,
    name: NAMES[p.browser],
    profile: p.profile,
    bookmarks: p.browser === 'firefox' ? null : chromiumBookmarks(p.dir).length, // null: not counted yet
    history: p.browser === 'firefox' || exists(p.dir, 'History'),
    extensions: p.browser === 'firefox' ? [] : extensionsOf(p.dir),
  })).filter((s) => s.bookmarks || s.history || s.extensions.length);
}

/* ------------------------------------------------------------------ */
/* Databases (history; Firefox's bookmarks)                           */
/* ------------------------------------------------------------------ */

/** Reads from a copy, because a running browser keeps its own file locked. */
async function withDatabase(file, read) {
  const { DatabaseSync } = require('node:sqlite');
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'shark-import-'));
  try {
    const copy = path.join(dir, 'db');
    try {
      await fs.promises.copyFile(file, copy);
      if (fs.existsSync(`${file}-wal`)) await fs.promises.copyFile(`${file}-wal`, `${copy}-wal`);
    } catch (err) {
      throw new Error(err.code === 'EBUSY' || err.code === 'EPERM' ? 'BUSY' : 'READ');
    }
    const db = new DatabaseSync(copy);
    try {
      return read(db);
    } finally {
      db.close();
    }
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Pages the user opened, newest first, without redirects and frames. Times in milliseconds. */
function readHistory(p) {
  if (p.browser === 'firefox') {
    return withDatabase(path.join(p.dir, 'places.sqlite'), (db) => db.prepare(`
      SELECT p.url AS url, p.title AS title, CAST(v.visit_date / 1000 AS INTEGER) AS time
      FROM moz_historyvisits v JOIN moz_places p ON p.id = v.place_id
      WHERE p.hidden = 0 AND v.visit_type NOT IN (4, 5, 6, 7, 8) ORDER BY v.visit_date DESC LIMIT ${HISTORY_LIMIT}`).all());
  }
  // Chromium counts microseconds since 1601; 0x20000000 marks the page a chain of redirects ended on.
  return withDatabase(path.join(p.dir, 'History'), (db) => db.prepare(`
    SELECT u.url AS url, u.title AS title, CAST(v.visit_time / 1000 - 11644473600000 AS INTEGER) AS time
    FROM visits v JOIN urls u ON u.id = v.url
    WHERE u.hidden = 0 AND (v.transition & 0x20000000) != 0 ORDER BY v.visit_time DESC LIMIT ${HISTORY_LIMIT}`).all());
}

/* ------------------------------------------------------------------ */
/* Bookmarks                                                          */
/* ------------------------------------------------------------------ */

function flatten(node, folder, group, out) {
  if (!node) return;
  if (node.type === 'url' && node.url) {
    out.push({ url: node.url, title: node.name, folder, group });
    return;
  }
  for (const child of node.children || []) {
    if (child.type === 'folder') flatten(child, 'other', group ? `${group} / ${child.name}` : child.name, out);
    else flatten(child, folder, group, out);
  }
}

function chromiumBookmarks(dir) {
  const roots = readJson(path.join(dir, 'Bookmarks'))?.roots || {};
  const list = [];
  flatten(roots.bookmark_bar, 'bar', '', list);
  flatten(roots.other, 'other', '', list);
  flatten(roots.synced, 'other', '', list);
  return list.filter((b) => /^https?:/i.test(b.url));
}

function firefoxBookmarks(dir) {
  return withDatabase(path.join(dir, 'places.sqlite'), (db) => {
    const rows = db.prepare('SELECT b.id, b.type, b.parent, b.title, b.guid, p.url FROM moz_bookmarks b LEFT JOIN moz_places p ON p.id = b.fk ORDER BY b.parent, b.position').all();
    const byId = new Map(rows.map((r) => [r.id, r]));
    const list = [];
    for (const row of rows) {
      if (row.type !== 1 || !/^https?:/i.test(row.url || '')) continue;
      const names = [];
      let root = '';
      for (let up = byId.get(row.parent); up; up = byId.get(up.parent)) {
        if (/^(toolbar|menu|unfiled|mobile|tags|root)_+$/.test(up.guid)) {
          root = up.guid.replace(/_+$/, '');
          break;
        }
        names.unshift(up.title);
      }
      if (root === 'tags' || root === 'root') continue;
      list.push({ url: row.url, title: row.title, folder: root === 'toolbar' && !names.length ? 'bar' : 'other', group: names.join(' / ') });
    }
    return list;
  });
}

/* ------------------------------------------------------------------ */
/* Extensions                                                         */
/* ------------------------------------------------------------------ */

function newestVersion(dir) {
  try {
    return fs.readdirSync(dir).filter((v) => exists(dir, v, 'manifest.json')).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop();
  } catch {
    return null;
  }
}

/** Extensions the user got from the Chrome Web Store: only those can be installed again. */
function extensionsOf(dir) {
  const settings = {};
  for (const file of ['Preferences', 'Secure Preferences']) Object.assign(settings, readJson(path.join(dir, file))?.extensions?.settings);
  const pinned = new Set(readJson(path.join(dir, 'Preferences'))?.extensions?.pinned_extensions || []);
  const { describeFolder, list } = require('./extensions');
  const here = new Set(list().map((e) => e.id));
  const out = [];
  for (const [id, info] of Object.entries(settings)) {
    if (!/^[a-p]{32}$/.test(id) || info?.location !== 1 || info.was_installed_by_default) continue;
    const base = path.join(dir, 'Extensions', id);
    const version = newestVersion(base);
    const manifest = version && readJson(path.join(base, version, 'manifest.json'));
    if (!manifest || manifest.theme || manifest.app || !/google(apis)?\.com/i.test(manifest.update_url || '')) continue;
    const off = info.state === 0 || (Array.isArray(info.disable_reasons) ? info.disable_reasons.length > 0 : Boolean(info.disable_reasons));
    out.push({ id, ...describeFolder(path.join(base, version), manifest), off, pinned: pinned.has(id), installed: here.has(id) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/* ------------------------------------------------------------------ */
/* Import                                                             */
/* ------------------------------------------------------------------ */

/**
 * @param {string} sourceId from sources()
 * @param {{bookmarks?: boolean, history?: boolean, extensions?: string[]}} what
 * @param {(progress: {step: string, state: 'run'|'done'|'fail', count?: number, total?: number}) => void} report
 */
async function run(sourceId, what, report) {
  const p = profiles().find((x) => x.id === sourceId);
  if (!p) throw new Error('NOT_FOUND');
  const result = {};
  const step = async (name, work) => {
    report({ step: name, state: 'run' });
    try {
      result[name] = await work();
      report({ step: name, state: 'done', ...result[name] });
    } catch (err) {
      console.warn(`[import] ${name}:`, err.message);
      result[name] = { count: 0, error: err.message === 'BUSY' ? 'BUSY' : 'FAILED' };
      report({ step: name, state: 'fail', ...result[name] });
    }
  };
  if (what.bookmarks) await step('bookmarks', async () => ({ count: bookmarks.importMany(p.browser === 'firefox' ? await firefoxBookmarks(p.dir) : chromiumBookmarks(p.dir)) }));
  if (what.history) await step('history', async () => ({ count: history.importMany(await readHistory(p)) }));
  if (what.extensions?.length) {
    await step('extensions', async () => {
      const { installFromStore } = require('./extensions');
      const wanted = extensionsOf(p.dir).filter((e) => what.extensions.includes(e.id));
      const failed = [];
      let count = 0;
      for (const [i, ext] of wanted.entries()) {
        report({ step: 'extensions', state: 'run', count: i, total: wanted.length, name: ext.name });
        try {
          await installFromStore(ext.id, { pinned: ext.pinned });
          count++;
        } catch (err) {
          console.warn(`[import] extension ${ext.id}:`, err.message);
          failed.push(ext.name);
        }
      }
      return { count, total: wanted.length, failed };
    });
  }
  return result;
}

/* ------------------------------------------------------------------ */
/* Bookmark files (HTML)                                              */
/* ------------------------------------------------------------------ */

function decodeEntities(s) {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}

function fromHtml(html) {
  const list = [];
  const re = /<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html))) {
    list.push({ url: decodeEntities(m[1]), title: decodeEntities(m[2].replace(/<[^>]+>/g, '')).trim(), folder: 'other', group: '' });
  }
  return bookmarks.importMany(list);
}

function toHtml() {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const items = bookmarks.list();
  const section = (folder, title) => {
    const rows = items.filter((b) => b.folder === folder)
      .map((b) => `        <DT><A HREF="${esc(b.url)}" ADD_DATE="${Math.round(b.added / 1000)}">${esc(b.title)}</A>`)
      .join('\n');
    return `    <DT><H3>${title}</H3>\n    <DL><p>\n${rows}\n    </DL><p>`;
  };
  return `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
${section('bar', 'Bookmarks bar')}
${section('other', 'Other bookmarks')}
</DL><p>
`;
}

module.exports = { sources, run, fromHtml, toHtml };
