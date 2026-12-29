'use strict';
/*
 * Tiny JSON-file store with throttled, atomic writes.
 * Every piece of Shark's persistent state (settings, history, bookmarks...)
 * lives in its own file inside the userData folder.
 */
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');

const stores = new Set();

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function deepMerge(base, over) {
  if (!isPlainObject(base) || !isPlainObject(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const [key, value] of Object.entries(over)) {
    out[key] = isPlainObject(base[key]) && isPlainObject(value) ? deepMerge(base[key], value) : value;
  }
  return out;
}

class JsonStore {
  constructor(name, defaults, { mergeDefaults = true, delay = 600 } = {}) {
    this.file = path.join(app.getPath('userData'), `${name}.json`);
    this.delay = delay;
    this.timer = null;
    const fresh = structuredClone(defaults);
    let loaded;
    try {
      loaded = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') {
        // Keep the broken file around instead of silently losing it.
        try { fs.renameSync(this.file, `${this.file}.corrupt-${Date.now()}`); } catch { /* ignore */ }
      }
    }
    this.isNew = loaded === undefined; // no file yet: the first start
    if (loaded === undefined) this.data = fresh;
    else this.data = mergeDefaults ? deepMerge(fresh, loaded) : loaded;
    stores.add(this);
  }

  save() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.writeNow();
    }, this.delay);
  }

  writeNow() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error('[store] write failed:', this.file, err.message);
    }
  }

  flush() {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = null;
    this.writeNow();
  }
}

function flushAll() {
  for (const store of stores) store.flush();
}

module.exports = { JsonStore, flushAll, deepMerge };
