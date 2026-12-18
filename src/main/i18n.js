'use strict';
/* Translations for strings shown by the main process (native menus, dialogs). */
const fs = require('node:fs');
const path = require('node:path');
const { LOCALES } = require('./paths');

const cache = new Map();

function load(lang) {
  if (!cache.has(lang)) {
    try {
      cache.set(lang, JSON.parse(fs.readFileSync(path.join(LOCALES, `${lang}.json`), 'utf8')));
    } catch {
      cache.set(lang, {});
    }
  }
  return cache.get(lang);
}

function t(key, vars) {
  const lang = require('./settings').get('language') || 'en';
  let text = load(lang)[key] ?? load('en')[key] ?? key;
  if (vars) text = text.replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : `{${k}}`));
  return text;
}

module.exports = { t };
