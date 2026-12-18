'use strict';
/*
 * Print preview and printing for tabs.
 * The browser UI shows Shark's own print dialog: the preview is the PDF that
 * Chromium would print (printToPDF with the same options), and printing goes
 * to the chosen printer silently, or to a PDF file.
 */
const fs = require('node:fs');
const path = require('node:path');
const { dialog, shell, BrowserWindow } = require('electron');

const PAPER = new Set(['A3', 'A4', 'A5', 'Legal', 'Letter', 'Tabloid']);
const MARGIN_INCHES = { default: 0.4, none: 0, minimum: 0.2 };
let lastSaved = null;

function clampInt(v, min, max, fallback) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

/** "1-3, 5" -> [{from:0,to:2},{from:4,to:4}] (0-based), or null for all pages. */
function parseRanges(text) {
  const value = String(text || '').trim();
  if (!value) return null;
  const out = [];
  for (const part of value.split(',')) {
    const m = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(part);
    if (!m) throw new Error('RANGE');
    const from = Number(m[1]);
    const to = m[2] ? Number(m[2]) : from;
    if (from < 1 || to < from || to > 9999) throw new Error('RANGE');
    out.push({ from: from - 1, to: to - 1 });
  }
  return out.length ? out : null;
}

function normalize(opts = {}) {
  return {
    landscape: Boolean(opts.landscape),
    color: opts.color !== false,
    copies: clampInt(opts.copies, 1, 99, 1),
    paper: PAPER.has(opts.paper) ? opts.paper : 'A4',
    margins: Object.hasOwn(MARGIN_INCHES, opts.margins) ? opts.margins : 'default',
    scale: clampInt(opts.scale, 10, 200, 100),
    background: Boolean(opts.background),
    headers: Boolean(opts.headers),
    ranges: parseRanges(opts.pages),
    pagesText: String(opts.pages || '').slice(0, 200),
    duplex: ['simplex', 'longEdge', 'shortEdge'].includes(opts.duplex) ? opts.duplex : 'simplex',
    deviceName: typeof opts.deviceName === 'string' ? opts.deviceName.slice(0, 300) : '',
  };
}

function pdfOptions(o) {
  const m = MARGIN_INCHES[o.margins];
  return {
    landscape: o.landscape,
    printBackground: o.background,
    displayHeaderFooter: o.headers,
    scale: o.scale / 100,
    pageSize: o.paper,
    margins: { top: m, bottom: m, left: m, right: m },
    pageRanges: o.ranges ? o.ranges.map((r) => (r.from === r.to ? `${r.from + 1}` : `${r.from + 1}-${r.to + 1}`)).join(',') : '',
    generateDocumentOutline: true,
  };
}

function countPages(buffer) {
  const text = buffer.toString('latin1');
  const matches = text.match(/\/Type\s*\/Page(?![s\w])/g);
  return matches ? matches.length : 0;
}

async function printers(wc) {
  const list = await wc.getPrintersAsync().catch(() => []);
  return list.map((p) => ({
    name: p.name,
    displayName: p.displayName || p.name,
    isDefault: Boolean(p.isDefault ?? p.options?.['printer-is-default']),
  }));
}

async function preview(wc, opts) {
  const o = normalize(opts);
  const data = await wc.printToPDF(pdfOptions(o));
  return { data, pages: countPages(data) };
}

function print(wc, opts) {
  const o = normalize(opts);
  const m = { default: 'default', none: 'none', minimum: 'printableArea' }[o.margins];
  return new Promise((resolve) => {
    wc.print({
      silent: true,
      deviceName: o.deviceName || undefined,
      copies: o.copies,
      collate: true,
      color: o.color,
      landscape: o.landscape,
      printBackground: o.background,
      margins: { marginType: m },
      scaleFactor: o.scale,
      pageSize: o.paper,
      duplexMode: o.duplex,
      ...(o.ranges ? { pageRanges: o.ranges } : {}),
      ...(o.headers ? { header: wc.getTitle().slice(0, 200), footer: wc.getURL().slice(0, 300) } : {}),
    }, (success, reason) => resolve({ ok: success, reason: success ? null : String(reason || 'failed') }));
  });
}

async function savePdf(wc, opts, win) {
  const o = normalize(opts);
  const title = (wc.getTitle() || 'page').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim().slice(0, 120) || 'page';
  const { canceled, filePath } = await dialog.showSaveDialog(win || BrowserWindow.fromWebContents(wc) || undefined, {
    defaultPath: path.join(require('./downloads').downloadsDir(), `${title}.pdf`),
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  if (canceled || !filePath) return null;
  const data = await wc.printToPDF(pdfOptions(o));
  await fs.promises.writeFile(filePath, data);
  lastSaved = filePath;
  return { path: filePath, name: path.basename(filePath) };
}

function revealLast() {
  if (lastSaved && fs.existsSync(lastSaved)) shell.showItemInFolder(lastSaved);
}

module.exports = { printers, preview, print, savePdf, revealLast, parseRanges };
