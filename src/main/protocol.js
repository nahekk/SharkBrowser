'use strict';
/*
 * shark:// protocol: serves the browser UI (shark://browser, UI session only)
 * and the internal pages (newtab, settings, history, bookmarks, downloads).
 */
const fs = require('node:fs');
const path = require('node:path');
const { RENDERER } = require('./paths');
const wallpapers = require('./wallpapers');

const PAGE_HOSTS = new Set(['newtab', 'settings', 'history', 'bookmarks', 'downloads', 'extensions', 'passwords']);
const SHARED_DIRS = new Set(['shared', 'locales', 'assets']);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.woff2': 'font/woff2',
};

const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https: http:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'none'",
].join('; ');

// The UI hosts <webview> elements, so it must not restrict frames.
const UI_CSP = [
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "object-src 'none'",
  "base-uri 'none'",
].join('; ');

function resolveFile(url, allowUI) {
  const host = url.hostname;
  let base;
  if (host === 'browser') {
    if (!allowUI) return null;
    base = path.join(RENDERER, 'browser');
  } else if (PAGE_HOSTS.has(host)) {
    base = path.join(RENDERER, 'pages', host);
  } else {
    return null;
  }
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch { return null; }
  if (!rel || rel === '/') rel = '/index.html';
  const first = rel.split('/')[1];
  if (first === 'wallpaper') return host === 'newtab' || host === 'settings' ? wallpapers.fileFor(rel.slice('/wallpaper/'.length)) : null;
  if (SHARED_DIRS.has(first)) base = RENDERER;
  const file = path.normalize(path.join(base, rel));
  if (!file.startsWith(base + path.sep)) return null;
  return file;
}

function notFound(host) {
  const body = `<!doctype html><meta charset="utf-8"><title>Not found</title>
<body style="font:15px system-ui;background:#111318;color:#cfd6e4;display:grid;place-items:center;height:100vh;margin:0">
<div style="text-align:center"><h1 style="font-weight:600">shark://${String(host).replace(/[^a-z0-9.-]/gi, '')}</h1><p>This page does not exist.</p></div></body>`;
  return new Response(body, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': PAGE_CSP } });
}

function makeHandler({ allowUI }) {
  return async (request) => {
    let url;
    try { url = new URL(request.url); } catch { return new Response('Bad request', { status: 400 }); }
    const file = resolveFile(url, allowUI);
    if (!file) return notFound(url.hostname);
    try {
      const data = await fs.promises.readFile(file);
      const ext = path.extname(file).toLowerCase();
      return new Response(data, {
        headers: {
          'content-type': MIME[ext] || 'application/octet-stream',
          'content-security-policy': url.hostname === 'browser' ? UI_CSP : PAGE_CSP,
          'x-content-type-options': 'nosniff',
          'cache-control': url.pathname.startsWith('/wallpaper/') ? 'max-age=31536000, immutable' : 'no-cache',
        },
      });
    } catch {
      return notFound(url.hostname);
    }
  };
}

function isInternalURL(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'shark:' && PAGE_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

module.exports = { makeHandler, PAGE_HOSTS, isInternalURL };
