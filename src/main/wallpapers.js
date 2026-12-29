'use strict';
/*
 * The user's own new tab backgrounds.
 *
 * Every image is kept as it was picked (no scaling, no recompression, so it stays sharp) in
 * <profile>/wallpapers, next to a small preview drawn by the page. Position, zoom, brightness and so
 * on belong to each image and are only applied when it is shown, so they can always be undone.
 * Pages load the files from shark://newtab/wallpaper/<id> (see protocol.js).
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { app } = require('electron');
const { JsonStore } = require('./store');
const settings = require('./settings');
const bus = require('./bus');

const MAX_ITEMS = 40;
const MAX_BYTES = 80 * 1024 * 1024;
const EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif', 'bmp'];
const ID = /^[0-9a-f]{16}$/;

/* What can be adjusted: [default, lowest, highest]. x and y say which part of the image is in view. */
const LOOK = {
  x: [50, 0, 100],
  y: [50, 0, 100],
  zoom: [100, 100, 400],
  brightness: [100, 20, 160],
  contrast: [100, 50, 160],
  saturation: [100, 0, 200],
  blur: [0, 0, 40],
  shade: [45, 0, 95],
};
const FITS = ['cover', 'contain', 'actual'];
const ROTATE = ['off', 'newtab', 'hour', 'day'];
const defaults = () => ({ fit: 'cover', ...Object.fromEntries(Object.entries(LOOK).map(([k, [d]]) => [k, d])) });

const store = new JsonStore('wallpapers', { items: [], current: '', rotate: 'off' });
const dir = () => path.join(app.getPath('userData'), 'wallpapers');

function state() {
  const { items, current, rotate } = store.data;
  return { items: items.map((w) => ({ ...w })), current, rotate, defaults: defaults(), ranges: LOOK, max: MAX_ITEMS };
}

function changed() {
  store.save();
  bus.toPages('wallpapers:changed', state());
  return state();
}

/** The image type, from the first bytes: a file's extension proves nothing. */
function typeOf(head) {
  const text = (from, to) => head.toString('latin1', from, to);
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpg';
  if (text(1, 4) === 'PNG') return 'png';
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'webp';
  if (text(0, 4) === 'GIF8') return 'gif';
  if (text(4, 8) === 'ftyp' && /avi[fs]/.test(text(8, 32))) return 'avif';
  if (text(0, 2) === 'BM') return 'bmp';
  return null;
}

async function headOf(file) {
  const handle = await fs.promises.open(file, 'r');
  try {
    const head = Buffer.alloc(32);
    await handle.read(head, 0, 32, 0);
    return head;
  } finally {
    await handle.close();
  }
}

/** Copies the picked files into the profile. @returns {Promise<{added: string[], failed: number, full: boolean}>} */
async function add(files) {
  const added = [];
  let failed = 0;
  let full = false;
  await fs.promises.mkdir(dir(), { recursive: true });
  for (const file of files) {
    if (store.data.items.length >= MAX_ITEMS) {
      full = true;
      break;
    }
    try {
      const { size } = await fs.promises.stat(file);
      const ext = typeOf(await headOf(file));
      if (!ext || size > MAX_BYTES) throw new Error('unsupported');
      const id = crypto.randomBytes(8).toString('hex');
      await fs.promises.copyFile(file, path.join(dir(), `${id}.${ext}`));
      store.data.items.push({ id, ext, name: path.basename(file).slice(0, 120), ...defaults() });
      added.push(id);
    } catch (err) {
      console.warn('[wallpapers] not added:', err.message);
      failed++;
    }
  }
  if (added.length) {
    store.data.current = added[0];
    settings.set('newTab.background', 'custom');
    changed();
  }
  return { added, failed, full };
}

function update(id, patch = {}) {
  const item = store.data.items.find((w) => w.id === id);
  if (!item || !patch || typeof patch !== 'object') return state();
  for (const [key, [, min, max]] of Object.entries(LOOK)) {
    const value = Number(patch[key]);
    if (patch[key] !== undefined && Number.isFinite(value)) item[key] = Math.min(max, Math.max(min, Math.round(value * 100) / 100));
  }
  if (FITS.includes(patch.fit)) item.fit = patch.fit;
  return changed();
}

function select(id) {
  if (!store.data.items.some((w) => w.id === id)) return state();
  store.data.current = id;
  if (settings.get('newTab.background') !== 'custom') settings.set('newTab.background', 'custom');
  return changed();
}

function setRotate(mode) {
  if (ROTATE.includes(mode)) store.data.rotate = mode;
  return changed();
}

async function remove(id) {
  const index = store.data.items.findIndex((w) => w.id === id);
  if (index < 0) return state();
  const [item] = store.data.items.splice(index, 1);
  if (store.data.current === id) store.data.current = (store.data.items[index] || store.data.items[index - 1])?.id || '';
  if (!store.data.items.length && settings.get('newTab.background') === 'custom') settings.set('newTab.background', 'ocean');
  const next = changed();
  for (const name of [`${id}.${item.ext}`, `${id}.thumb.jpg`]) await fs.promises.rm(path.join(dir(), name), { force: true }).catch(() => {});
  return next;
}

/** Keeps the preview a page drew, so that lists of images don't load the originals every time. */
async function saveThumb(id, bytes) {
  const item = store.data.items.find((w) => w.id === id);
  const data = item && bytes instanceof Uint8Array ? Buffer.from(bytes) : null;
  if (!data || data.length > 300 * 1024 || typeOf(data) !== 'jpg') return false;
  await fs.promises.writeFile(path.join(dir(), `${id}.thumb.jpg`), data);
  item.thumb = true;
  changed();
  return true;
}

/** The file behind shark://newtab/wallpaper/<id> or .../<id>.thumb, or null. */
function fileFor(name) {
  const [id, kind] = String(name).split('.');
  const item = ID.test(id) ? store.data.items.find((w) => w.id === id) : null;
  if (!item) return null;
  return path.join(dir(), kind === 'thumb' && item.thumb ? `${id}.thumb.jpg` : `${id}.${item.ext}`);
}

/** Up to 0.4 there was a single image: it becomes the first of the list. */
function migrate() {
  const old = path.join(app.getPath('userData'), 'ntp-background.jpg');
  if (!fs.existsSync(old)) return;
  try {
    const id = crypto.randomBytes(8).toString('hex');
    fs.mkdirSync(dir(), { recursive: true });
    fs.renameSync(old, path.join(dir(), `${id}.jpg`));
    store.data.items.unshift({ id, ext: 'jpg', name: '', ...defaults() });
    store.data.current = id;
    store.save();
  } catch (err) {
    console.warn('[wallpapers] could not move the old image:', err.message);
  }
}

module.exports = { EXTENSIONS, state, add, update, select, setRotate, remove, saveThumb, fileFor, migrate };
