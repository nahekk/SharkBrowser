'use strict';
/*
 * Spaces: separate sets of tabs with their own sign-ins (Work, School...).
 *
 * Every space has a cookie jar and site storage of its own (an Electron partition), so the same
 * website can be signed in to a different account in each. The first space, "default", is the
 * profile Shark always had (persist:shark); it can be renamed but not removed. History, bookmarks,
 * passwords and settings are shared. Which tabs belong to which space is kept with the session
 * (see session:update in ipc.js).
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { app } = require('electron');
const { JsonStore } = require('./store');
const bus = require('./bus');

const DEFAULT_ID = 'default';
const DEFAULT_PARTITION = 'persist:shark';
const PREFIX = 'persist:shark-space-';
const MAX_SPACES = 12;
const COLORS = ['blue', 'green', 'purple', 'orange', 'pink', 'cyan', 'red', 'yellow', 'grey'];
const ICONS = ['home', 'user', 'briefcase', 'cap', 'heart', 'game', 'cart', 'plane', 'music', 'code', 'coffee', 'star'];

const store = new JsonStore('spaces', { items: [{ id: DEFAULT_ID, name: '', color: 'blue', icon: 'home' }], removed: [] });
if (!store.data.items.some((s) => s.id === DEFAULT_ID)) store.data.items.unshift({ id: DEFAULT_ID, name: '', color: 'blue', icon: 'home' });

const cleanName = (value) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 30);

function list() {
  return store.data.items.map((s) => ({ ...s }));
}

function has(id) {
  return store.data.items.some((s) => s.id === id);
}

function partitionOf(id) {
  return id === DEFAULT_ID ? DEFAULT_PARTITION : `${PREFIX}${id}`;
}

/** The space a partition name belongs to, or null when there is no such space. */
function byPartition(partition) {
  return store.data.items.find((s) => partitionOf(s.id) === partition)?.id || null;
}

function changed() {
  store.save();
  bus.toAll('spaces:changed', list());
}

function add({ name, color, icon } = {}) {
  if (store.data.items.length >= MAX_SPACES) return { error: 'LIMIT' };
  const used = new Set(store.data.items.map((s) => s.color));
  const space = {
    id: crypto.randomBytes(5).toString('hex'),
    name: cleanName(name),
    color: COLORS.includes(color) ? color : COLORS.find((c) => !used.has(c)) || 'blue',
    icon: ICONS.includes(icon) ? icon : 'star',
  };
  if (!space.name) return { error: 'NAME' };
  store.data.items.push(space);
  changed();
  return { ...space };
}

function update(id, patch = {}) {
  const space = store.data.items.find((s) => s.id === id);
  if (!space) return null;
  if (patch.name !== undefined && (cleanName(patch.name) || id === DEFAULT_ID)) space.name = cleanName(patch.name);
  if (COLORS.includes(patch.color)) space.color = patch.color;
  if (ICONS.includes(patch.icon)) space.icon = patch.icon;
  changed();
  return { ...space };
}

/** Removes a space: the windows close its tabs, then its cookies and site data are deleted. */
async function remove(id) {
  if (id === DEFAULT_ID || !has(id)) return false;
  store.data.items = store.data.items.filter((s) => s.id !== id);
  store.data.removed.push(id); // the emptied folder goes at the next start, when nothing holds it open
  changed();
  await new Promise((resolve) => { setTimeout(resolve, 700); });
  await require('./sessions').forgetSpace(id);
  return true;
}

/** Deletes the folders of removed spaces. Called at startup, before any of them could be in use. */
function sweep() {
  const left = [];
  for (const id of store.data.removed) {
    if (!/^[0-9a-f]{10}$/.test(id) || has(id)) continue;
    try {
      fs.rmSync(path.join(app.getPath('userData'), 'Partitions', `shark-space-${id}`), { recursive: true, force: true });
    } catch {
      left.push(id);
    }
  }
  if (store.data.removed.length !== left.length) {
    store.data.removed = left;
    store.save();
  }
}

module.exports = { DEFAULT_ID, COLORS, ICONS, list, has, partitionOf, byPartition, add, update, remove, sweep };
