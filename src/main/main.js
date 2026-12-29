'use strict';
/*
 * Shark Browser: main process entry point.
 */
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { app, protocol, nativeTheme } = require('electron');

protocol.registerSchemesAsPrivileged([
  { scheme: 'shark', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } },
  // Extension action icons (electron-chrome-extensions); registered here because it may only be called once.
  { scheme: 'crx', privileges: { bypassCSP: true } },
]);

if (process.platform === 'win32') app.setAppUserModelId('com.sharkbrowser.shark');
// Separate profile folder: `shark --user-data-dir=<folder>` (like Chrome),
// or SHARK_USER_DATA=<folder> npm start during development.
{
  const flag = process.argv.find((a) => a.startsWith('--user-data-dir='));
  const dir = flag ? flag.slice('--user-data-dir='.length) : !app.isPackaged && process.env.SHARK_USER_DATA;
  if (dir) app.setPath('userData', path.resolve(dir));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
  return;
}

const settings = require('./settings');

// ---- Things that must happen before "ready" ----
if (!settings.get('performance.hardwareAcceleration')) app.disableHardwareAcceleration();
require('./gpu').init(settings.get('performance.hardwareAcceleration'));
app.commandLine.appendSwitch('enable-features', ['ParallelDownloading', ...require('./cookies').engineFeatures()].join(','));
app.commandLine.appendSwitch('no-pings'); // no hyperlink auditing
app.commandLine.appendSwitch('disable-features', 'MediaRouter,DialMediaRouteProvider');

/** Extracts URLs and files passed on the command line (e.g. when Shark is the default browser). */
function windowKindFromArgv(argv) {
  if (argv.includes('--tor')) return 'tor';
  if (argv.includes('--private') || argv.includes('--incognito')) return 'private';
  return 'normal';
}

function urlsFromArgv(argv) {
  const args = argv.slice(app.isPackaged ? 1 : 2);
  const out = [];
  for (const arg of args) {
    if (!arg || arg.startsWith('-')) continue;
    if (/^(https?|shark):/i.test(arg)) out.push(arg);
    else if (/^file:/i.test(arg)) out.push(arg);
    else if (/\.(html?|xhtml|pdf|svg|txt|json|png|jpe?g|gif|webp)$/i.test(arg) && fs.existsSync(arg)) out.push(pathToFileURL(path.resolve(arg)).href);
  }
  return out;
}

// macOS sends links (Shark as the default browser) and files as events, also while Shark starts.
// Until the first window is open they wait here, so they can't start a second session.
const pendingUrls = [];
let started = false;
function openFromOS(url) {
  if (started) require('./windows').openUrls([url]);
  else pendingUrls.push(url);
}
app.on('open-url', (event, url) => {
  event.preventDefault();
  openFromOS(url);
});
app.on('open-file', (event, file) => {
  event.preventDefault();
  openFromOS(pathToFileURL(file).href);
});

app.whenReady().then(async () => {
  nativeTheme.themeSource = settings.get('theme');
  require('./menu').init(); // macOS menu bar and Dock menu; none on Windows and Linux

  const sessions = require('./sessions');
  const shields = require('./shields');
  const guests = require('./guests');
  const ipc = require('./ipc');
  const updater = require('./updater');
  const windows = require('./windows');
  const { session: sessionData } = require('./data');

  require('./spaces').sweep();
  require('./wallpapers').migrate();
  sessions.initDefault();
  sessions.applySecureDns();
  shields.init();
  guests.init();
  require('./widevine').init();
  require('./passwords').init();
  ipc.init();
  updater.init();
  // Chrome extensions live in the normal profile; load them before the first window.
  try {
    await require('./extensions').init(await sessions.get('normal'));
  } catch (err) {
    console.error('[extensions] disabled:', err);
  }

  app.on('second-instance', (_event, argv) => {
    const urls = urlsFromArgv(argv);
    const kind = windowKindFromArgv(argv);
    if (kind !== 'normal') windows.createWindow({ kind, urls });
    else if (urls.length) windows.openUrls(urls);
    else if (!windows.focusAny()) windows.openNormal();
  });

  const urls = [...urlsFromArgv(process.argv), ...pendingUrls.splice(0)];
  const startKind = windowKindFromArgv(process.argv);
  if (startKind !== 'normal') {
    // `shark --private` / `shark --tor`: open only that window, like Chrome's --incognito.
    // Tabs kept with "Close and keep my tabs" wait for the next normal start.
    if (!sessionData.get().restoreOnce) sessionData.takeWindows();
    await windows.createWindow({ kind: startKind, urls });
  } else {
    // Restores the saved tabs when Settings > On startup (or "Close and keep my tabs") says so.
    await windows.openNormal({ urls });
  }
  started = true;
  if (pendingUrls.length) windows.openUrls(pendingUrls.splice(0));

  // macOS: clicking the Dock icon with no window open starts a new session, like starting Shark again.
  app.on('activate', () => {
    if (!windows.count()) windows.openNormal();
  });
  devScreenshot();
});

/** Development helper: SHARK_SCREENSHOT=out.png npm start  -> saves screenshots and quits. */
function devScreenshot() {
  if (app.isPackaged || !process.env.SHARK_SCREENSHOT) return;
  const { BrowserWindow, webContents } = require('electron');
  const delay = Number(process.env.SHARK_SCREENSHOT_DELAY || 7000);
  // SHARK_SCREENSHOT_ACTIONS=toggleClaude,find  -> UI actions to run shortly before the capture
  const actions = (process.env.SHARK_SCREENSHOT_ACTIONS || '').split(',').map((a) => a.trim()).filter(Boolean);
  if (actions.length) {
    setTimeout(() => {
      const win = BrowserWindow.getAllWindows()[0];
      for (const action of actions) win?.webContents.send('shortcut', action);
    }, Math.max(0, delay - 1800));
  }
  setTimeout(async () => {
    const out = process.env.SHARK_SCREENSHOT;
    const win = BrowserWindow.getAllWindows()[0];
    if (win) fs.writeFileSync(out, (await win.webContents.capturePage()).toPNG());
    // The window capture may not include tab contents, so save each tab separately.
    const guests = webContents.getAllWebContents().filter((wc) => wc.getType() === 'webview' && !wc.isDestroyed());
    for (const [i, wc] of guests.entries()) {
      try {
        fs.writeFileSync(out.replace(/\.png$/i, `-tab${i}.png`), (await wc.capturePage()).toPNG());
      } catch { /* tab not painted */ }
    }
    app.quit();
  }, delay);
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

let cleanedUp = false;
app.on('before-quit', (event) => {
  require('./windows').setQuitting(true);
  if (cleanedUp) return;
  if (settings.get('privacy.clearOnExit')) {
    event.preventDefault();
    cleanedUp = true;
    const sessions = require('./sessions');
    const { history } = require('./data');
    history.clear(0);
    sessions.clearBrowsingData({ cookies: true, cache: true })
      .catch(() => {})
      .finally(() => app.quit());
  }
});

app.on('will-quit', () => {
  try { require('./tor').stop(); } catch { /* not started */ }
  require('./store').flushAll();
});
