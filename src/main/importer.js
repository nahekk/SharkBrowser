'use strict';
/* Imports bookmarks from Chromium-based browsers (Brave, Chrome, Edge,
 * Vivaldi, Opera) and from standard bookmark HTML exports. */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { bookmarks } = require('./data');

function profileRoots() {
  const home = os.homedir();
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const roaming = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return {
      brave: path.join(local, 'BraveSoftware', 'Brave-Browser', 'User Data'),
      chrome: path.join(local, 'Google', 'Chrome', 'User Data'),
      edge: path.join(local, 'Microsoft', 'Edge', 'User Data'),
      vivaldi: path.join(local, 'Vivaldi', 'User Data'),
      opera: path.join(roaming, 'Opera Software', 'Opera Stable'),
    };
  }
  if (process.platform === 'darwin') {
    const support = path.join(home, 'Library', 'Application Support');
    return {
      brave: path.join(support, 'BraveSoftware', 'Brave-Browser'),
      chrome: path.join(support, 'Google', 'Chrome'),
      edge: path.join(support, 'Microsoft Edge'),
      vivaldi: path.join(support, 'Vivaldi'),
      opera: path.join(support, 'com.operasoftware.Opera'),
    };
  }
  const config = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  return {
    brave: path.join(config, 'BraveSoftware', 'Brave-Browser'),
    chrome: path.join(config, 'google-chrome'),
    edge: path.join(config, 'microsoft-edge'),
    vivaldi: path.join(config, 'vivaldi'),
    opera: path.join(config, 'opera'),
  };
}

function bookmarkFile(browser) {
  const root = profileRoots()[browser];
  if (!root) return null;
  for (const candidate of [path.join(root, 'Default', 'Bookmarks'), path.join(root, 'Bookmarks')]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function available() {
  return Object.keys(profileRoots()).filter((b) => bookmarkFile(b));
}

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

function fromBrowser(browser) {
  const file = bookmarkFile(browser);
  if (!file) throw new Error('NOT_FOUND');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  const roots = json.roots || {};
  const list = [];
  flatten(roots.bookmark_bar, 'bar', '', list);
  flatten(roots.other, 'other', '', list);
  flatten(roots.synced, 'other', '', list);
  return bookmarks.importMany(list);
}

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

module.exports = { available, fromBrowser, fromHtml, toHtml };
