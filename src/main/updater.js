'use strict';
/*
 * Auto updates via electron-updater + GitHub Releases. Every Shark release
 * ships the newest Electron, so updating Shark also updates Chromium.
 */
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { app, shell } = require('electron');
const settings = require('./settings');
const bus = require('./bus');

const RELEASES = 'https://github.com/nahekk/SharkBrowser/releases/latest';

let autoUpdater = null;
let state = { status: 'idle', version: null, percent: 0, error: null };
let timer = null;
let manual = false; // the update can't be installed in place: "Download" opens the release page instead

/**
 * macOS installs an update only when it is signed with the same Apple Developer ID as the running app.
 * Builds without one (ad-hoc signed) still learn about new versions and point to the download page.
 */
function macCanInstall() {
  try {
    const bundle = path.resolve(path.dirname(process.execPath), '..', '..'); // Shark.app
    const res = spawnSync('codesign', ['-dv', '--verbose=2', bundle], { encoding: 'utf8', timeout: 8000 });
    return /Authority=Developer ID Application/.test(res.stderr || '');
  } catch {
    return false;
  }
}

function setState(patch) {
  state = { ...state, ...patch };
  bus.toAll('update:status', state);
}

function init() {
  if (!app.isPackaged) {
    state.status = 'dev';
    return;
  }
  ({ autoUpdater } = require('electron-updater'));
  manual = process.platform === 'darwin' && !macCanInstall();
  autoUpdater.autoDownload = !manual && settings.get('updates.auto');
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = false;

  autoUpdater.on('checking-for-update', () => setState({ status: 'checking', error: null }));
  autoUpdater.on('update-available', (info) => setState({ status: autoUpdater.autoDownload ? 'downloading' : 'available', version: info.version, manual }));
  autoUpdater.on('update-not-available', () => setState({ status: 'latest' }));
  autoUpdater.on('download-progress', (p) => setState({ status: 'downloading', percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', (info) => setState({ status: 'ready', version: info.version, percent: 100 }));
  autoUpdater.on('error', (err) => setState({ status: 'error', error: String(err?.message || err).slice(0, 300) }));

  settings.events.on('changed', (key, value) => {
    if (key === 'updates.auto') autoUpdater.autoDownload = !manual && value;
  });

  setTimeout(check, 15000);
  timer = setInterval(check, 4 * 3600e3);
  timer.unref?.();
}

function check() {
  if (!autoUpdater) return state;
  autoUpdater.checkForUpdates().catch((err) => setState({ status: 'error', error: String(err?.message || err).slice(0, 300) }));
  return state;
}

function download() {
  if (manual && state.status === 'available') {
    shell.openExternal(RELEASES);
    return;
  }
  if (autoUpdater && state.status === 'available') {
    setState({ status: 'downloading', percent: 0 });
    autoUpdater.downloadUpdate().catch((err) => setState({ status: 'error', error: String(err?.message || err) }));
  }
}

function install() {
  if (autoUpdater && state.status === 'ready') {
    require('./windows').setQuitting(true); // no "close N tabs?" question in the way of an update
    setImmediate(() => autoUpdater.quitAndInstall(false, true));
  }
}

module.exports = { init, check, download, install, status: () => state };
