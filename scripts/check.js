#!/usr/bin/env node
'use strict';
/*
 * Fast sanity checks, run in CI before every build:
 *  1. every JavaScript file parses (CommonJS for main/preload, ES modules for pages);
 *  2. en.json and pl.json have the same keys and the same {placeholders};
 *  3. every translation key used in the code exists in en.json;
 *  4. the "What's new" dialog is about the version in package.json.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'src');
let failed = 0;
const fail = (msg) => {
  failed++;
  console.error(`  ✗ ${msg}`);
};

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const files = walk(SRC);
const rel = (f) => path.relative(ROOT, f).replace(/\\/g, '/');

/* 1. Syntax */
console.log('Syntax');
for (const file of [...files.filter((f) => f.endsWith('.js')), ...walk(path.join(ROOT, 'scripts')).filter((f) => f.endsWith('.js'))]) {
  const isModule = rel(file).startsWith('src/renderer/');
  const args = isModule ? ['--input-type=module', '--check'] : ['--check', file];
  const res = spawnSync(process.execPath, args, { input: isModule ? fs.readFileSync(file) : undefined, encoding: 'utf8' });
  if (res.status !== 0) fail(`${rel(file)}\n${(res.stderr || '').split('\n').slice(0, 6).join('\n')}`);
}

/* 2. Locale parity */
console.log('Locales');
const LOCALES = path.join(SRC, 'renderer', 'locales');
const dicts = {};
for (const f of fs.readdirSync(LOCALES).filter((x) => x.endsWith('.json'))) {
  try {
    dicts[f.replace('.json', '')] = JSON.parse(fs.readFileSync(path.join(LOCALES, f), 'utf8'));
  } catch (err) {
    fail(`${f}: ${err.message}`);
  }
}
const en = dicts.en || {};
const placeholders = (s) => (String(s).match(/\{\w+\}/g) || []).sort().join(',');
const plural = /\.(zero|one|two|few|many|other)$/;
for (const [lang, dict] of Object.entries(dicts)) {
  if (lang === 'en') continue;
  for (const key of Object.keys(en)) {
    if (!(key in dict)) fail(`${lang}.json is missing "${key}"`);
    else if (placeholders(en[key]) !== placeholders(dict[key])) fail(`${lang}.json "${key}" uses ${placeholders(dict[key]) || 'no'} placeholders, en.json uses ${placeholders(en[key]) || 'none'}`);
  }
  for (const key of Object.keys(dict)) {
    if (!(key in en) && !(plural.test(key) && `${key.replace(plural, '')}.other` in en)) fail(`${lang}.json has "${key}", which en.json does not`);
  }
}

/* 3. Keys used in code */
console.log('Translation keys');
const NS = Object.keys(en).map((k) => k.split('.')[0]).filter((v, i, a) => a.indexOf(v) === i);
const settingsKeys = new Set();
(function flat(obj, prefix) {
  for (const [k, v] of Object.entries(obj)) {
    const kp = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object') flat(v, kp);
    else settingsKeys.add(kp);
  }
})(require(path.join(SRC, 'main', 'settings-schema.js')).DEFAULTS, '');
const literal = new RegExp(`['"\`]((?:${NS.join('|')})\\.[A-Za-z0-9_.]*[A-Za-z0-9])['"\`]`, 'g');
const attr = /data-i18n(?:-ph|-title)?="([A-Za-z0-9_.]+)"/g;
const prefixes = new Set();
for (const file of files.filter((f) => /\.(js|html)$/.test(f))) {
  const text = fs.readFileSync(file, 'utf8');
  for (const re of [literal, attr]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      const key = m[1];
      if (settingsKeys.has(key) || /\.(js|json|exe|html|css|png|svg)$/.test(key)) continue;
      if (key in en || `${key}.other` in en) continue;
      // Prefixes handed to helpers that append ".value" (e.g. opt('settings.dns', [...]))
      if (Object.keys(en).some((k) => k.startsWith(`${key}.`))) {
        prefixes.add(key);
        continue;
      }
      fail(`${rel(file)} uses "${key}", which is not in en.json`);
    }
  }
}

/* 4. What's new */
const { version } = require(path.join(ROOT, 'package.json'));
const news = fs.readFileSync(path.join(SRC, 'renderer', 'pages', 'newtab', 'whatsnew.js'), 'utf8').match(/VERSION = '([^']+)'/)?.[1];
if (news !== version) fail(`whatsnew.js describes ${news}, package.json is ${version}`);

if (failed) {
  console.error(`\n${failed} problem(s) found.`);
  process.exit(1);
}
console.log(`\nAll checks passed (${files.length} files, ${Object.keys(en).length} strings, ${Object.keys(dicts).length} languages).`);
