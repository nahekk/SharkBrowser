'use strict';
const path = require('node:path');

const SRC = path.join(__dirname, '..');

module.exports = {
  SRC,
  RENDERER: path.join(SRC, 'renderer'),
  UI_PRELOAD: path.join(SRC, 'preload', 'ui-preload.js'),
  PAGE_PRELOAD: path.join(SRC, 'preload', 'page-preload.js'),
  CRX_ALIAS_PRELOAD: path.join(SRC, 'preload', 'crx-browser-alias.js'),
  ICON: path.join(SRC, 'renderer', 'assets', 'icon.png'),
  LOCALES: path.join(SRC, 'renderer', 'locales'),
};
