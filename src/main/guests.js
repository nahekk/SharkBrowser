'use strict';
/*
 * Wires up every tab (<webview> guest) and popup window: shortcuts, context
 * menu, new-window handling, navigation guards, history and favicons.
 */
const { app, Menu, MenuItem, clipboard, shell, dialog, BrowserWindow, webContents, ipcMain } = require('electron');
const path = require('node:path');
const shortcuts = require('./shortcuts');
const sessions = require('./sessions');
const spaces = require('./spaces');
const useragent = require('./useragent');
const shields = require('./shields');
const favicons = require('./favicons');
const settings = require('./settings');
const bus = require('./bus');
const i18n = require('./i18n');
const { history } = require('./data');
const { PAGE_PRELOAD, ICON } = require('./paths');
const { isInternalURL } = require('./protocol');
const claudePanel = require('./claude-panel');

const SAFE_SCHEMES = /^(https?|shark|about|data|blob|file|view-source|chrome-error|devtools|chrome-extension):/i;

function hostUI(wc) {
  const host = wc.hostWebContents;
  return host && !host.isDestroyed() && bus.isUI(host) ? host : null;
}

function sendToHost(wc, channel, ...args) {
  const host = hostUI(wc);
  if (host) host.send(channel, ...args);
  return Boolean(host);
}

async function confirmExternal(wc, url) {
  const scheme = url.split(':')[0];
  const win = BrowserWindow.fromWebContents(hostUI(wc) || wc) || undefined;
  const { response } = await dialog.showMessageBox(win, {
    type: 'question',
    buttons: [i18n.t('external.open'), i18n.t('common.cancel')],
    defaultId: 0,
    cancelId: 1,
    message: i18n.t('external.title', { scheme }),
    detail: url.length > 300 ? `${url.slice(0, 300)}…` : url,
  });
  if (response === 0) shell.openExternal(url).catch(() => {});
}

function searchURL(text, kind) {
  const { engineById, engineFor } = require('./search');
  return engineById(engineFor(kind)).search.replace('%s', encodeURIComponent(text));
}

/** Google Translate target language: Shark's UI language. */
function translateTarget() {
  return settings.get('language') === 'pl' ? 'pl' : 'en';
}

/** Plays the video under the cursor in a picture-in-picture window. */
function pictureInPicture(wc, x, y) {
  const script = `(() => {
    const el = document.elementFromPoint(${Number(x) || 0}, ${Number(y) || 0});
    const video = el && (el.tagName === 'VIDEO' ? el : el.closest('video')) || [...document.querySelectorAll('video')].find((v) => !v.paused) || document.querySelector('video');
    if (!video) return false;
    if (document.pictureInPictureElement === video) { document.exitPictureInPicture(); return true; }
    video.disablePictureInPicture = false;
    return video.requestPictureInPicture().then(() => true, () => false);
  })()`;
  wc.executeJavaScript(script, true).catch(() => {});
}

function buildContextMenu(wc, params) {
  const t = i18n.t;
  const kind = sessions.kindOf(wc.session) || 'normal';
  const items = [];
  const sep = () => { if (items.length && items[items.length - 1].type !== 'separator') items.push({ type: 'separator' }); };
  const openTab = (url, background = true) => sendToHost(wc, 'tab:open', { url, background, openerId: wc.id });

  if (params.misspelledWord) {
    for (const s of params.dictionarySuggestions.slice(0, 5)) items.push({ label: s, click: () => wc.replaceMisspelling(s) });
    if (!params.dictionarySuggestions.length) items.push({ label: t('ctx.noSuggestions'), enabled: false });
    items.push({ label: t('ctx.addToDictionary'), click: () => wc.session.addWordToSpellCheckerDictionary(params.misspelledWord) });
    sep();
  }

  if (params.linkURL) {
    const link = params.linkURL;
    items.push({ label: t('ctx.openLinkNewTab'), click: () => openTab(link, true) });
    if (!claudePanel.isPanel(wc) && hostUI(wc)) items.push({ label: t('ctx.openLinkSplit'), click: () => sendToHost(wc, 'tab:open', { url: link, split: true, openerId: wc.id }) });
    if (kind === 'normal') {
      const own = sessions.getSync('normal') === wc.session ? spaces.DEFAULT_ID : spaces.list().find((s) => s.id !== spaces.DEFAULT_ID && sessions.getSpace(s.id) === wc.session)?.id;
      const others = spaces.list().filter((s) => s.id !== own);
      if (others.length && hostUI(wc)) {
        items.push({ label: t('ctx.openLinkSpace'), submenu: others.map((s) => ({ label: s.name || t('spaces.default'), click: () => sendToHost(wc, 'tab:open', { url: link, space: s.id, background: false }) })) });
      }
      items.push({ label: t('ctx.openLinkPrivate'), click: () => require('./windows').createWindow({ kind: 'private', urls: [link] }) });
      items.push({ label: t('ctx.openLinkTor'), click: () => require('./windows').createWindow({ kind: 'tor', urls: [link] }) });
    }
    items.push({ label: t('ctx.copyLink'), click: () => clipboard.writeText(link) });
    if (params.linkText) items.push({ label: t('ctx.copyLinkText'), click: () => clipboard.writeText(params.linkText) });
    sep();
  }

  if (params.mediaType === 'image' && params.srcURL) {
    items.push({ label: t('ctx.openImageNewTab'), click: () => openTab(params.srcURL, true) });
    items.push({ label: t('ctx.saveImage'), click: () => wc.downloadURL(params.srcURL) });
    items.push({ label: t('ctx.copyImage'), click: () => wc.copyImageAt(params.x, params.y) });
    items.push({ label: t('ctx.copyImageAddress'), click: () => clipboard.writeText(params.srcURL) });
    if (kind !== 'tor' && /^https?:/i.test(params.srcURL)) {
      items.push({ label: t('ctx.searchImageLens'), click: () => openTab(`https://lens.google.com/uploadbyurl?url=${encodeURIComponent(params.srcURL)}`, false) });
    }
    sep();
  } else if (params.mediaType === 'video' || params.mediaType === 'audio') {
    if (params.mediaType === 'video') {
      items.push({ label: t('ctx.pictureInPicture'), click: () => pictureInPicture(wc, params.x, params.y) });
      items.push({ label: params.mediaFlags?.isLooping ? t('ctx.loopOff') : t('ctx.loop'), click: () => wc.executeJavaScript(`(() => { const v = document.elementFromPoint(${Number(params.x) || 0}, ${Number(params.y) || 0})?.closest('video'); if (v) v.loop = !v.loop; })()`, true).catch(() => {}) });
    }
    if (params.srcURL && !params.srcURL.startsWith('blob:')) {
      items.push({ label: t('ctx.openMediaNewTab'), click: () => openTab(params.srcURL, true) });
      items.push({ label: t('ctx.saveMedia'), click: () => wc.downloadURL(params.srcURL) });
    }
    sep();
  }

  const selection = params.selectionText?.trim();
  if (params.isEditable) {
    items.push({ label: t('ctx.undo'), role: 'undo', enabled: params.editFlags.canUndo });
    items.push({ label: t('ctx.redo'), role: 'redo', enabled: params.editFlags.canRedo });
    sep();
    items.push({ label: t('ctx.cut'), role: 'cut', enabled: params.editFlags.canCut });
    items.push({ label: t('ctx.copy'), role: 'copy', enabled: params.editFlags.canCopy });
    items.push({ label: t('ctx.paste'), role: 'paste', enabled: params.editFlags.canPaste });
    items.push({ label: t('ctx.pastePlain'), role: 'pasteAndMatchStyle', enabled: params.editFlags.canPaste });
    items.push({ label: t('ctx.selectAll'), role: 'selectAll' });
    sep();
  } else if (selection) {
    items.push({ label: t('ctx.copy'), role: 'copy' });
    const short = selection.length > 28 ? `${selection.slice(0, 28)}…` : selection;
    items.push({ label: t('ctx.searchFor', { text: short }), click: () => openTab(searchURL(selection, kind), false) });
    if (kind !== 'tor') {
      items.push({ label: t('ctx.translateSelection'), click: () => openTab(`https://translate.google.com/?sl=auto&tl=${translateTarget()}&op=translate&text=${encodeURIComponent(selection.slice(0, 4000))}`, false) });
    }
    if (kind !== 'tor' && settings.get('claude.enabled') && !claudePanel.isPanel(wc)) {
      items.push({ label: t('ctx.askClaude', { text: short }), click: () => sendToHost(wc, 'claude:prompt', { tabId: wc.id, text: selection }) });
    }
    sep();
  }

  if (!params.linkURL && !params.isEditable && !selection && params.mediaType === 'none') {
    items.push({ label: t('ctx.back'), enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() });
    items.push({ label: t('ctx.forward'), enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() });
    items.push({ label: t('ctx.reload'), click: () => wc.reload() });
    sep();
    items.push({ label: t('ctx.savePage'), click: () => savePage(wc) });
    items.push({ label: t('ctx.print'), click: () => openPrint(wc) });
    const web = /^https?:/.test(wc.getURL());
    const tab = !claudePanel.isPanel(wc);
    if (web && tab) {
      items.push({ label: t('ctx.qrCode'), click: () => sendToHost(wc, 'page:qr', { tabId: wc.id }) });
      items.push({ label: t('ctx.screenshot'), click: () => sendToHost(wc, 'shortcut', 'screenshot', wc.id) });
      items.push({ label: t('ctx.reader'), click: () => sendToHost(wc, 'shortcut', 'reader', wc.id) });
    }
    if (web && kind !== 'tor') {
      items.push({ label: t('ctx.translatePage'), click: () => openTab(`https://translate.google.com/translate?sl=auto&tl=${translateTarget()}&u=${encodeURIComponent(wc.getURL())}`, false) });
    }
    if (kind !== 'tor' && settings.get('claude.enabled') && web && tab) {
      items.push({ label: t('ctx.summarize'), click: () => sendToHost(wc, 'claude:prompt', { tabId: wc.id, action: 'summarize' }) });
    }
    sep();
    items.push({ label: t('ctx.viewSource'), enabled: /^https?:/.test(wc.getURL()), click: () => openTab(`view-source:${wc.getURL()}`, false) });
  }
  if (kind === 'normal') {
    const extItems = require('./extensions').contextMenuItems(wc, params);
    if (extItems.length) {
      sep();
      for (const item of extItems) items.push(item);
    }
  }
  sep();
  items.push({ label: t('ctx.inspect'), click: () => { wc.inspectElement(params.x, params.y); } });
  if (items[0]?.type === 'separator') items.shift();
  const menu = new Menu();
  for (const item of items) menu.append(item instanceof MenuItem ? item : new MenuItem(item));
  return menu;
}

/** Shark's print dialog prints tabs; popups and the Claude panel use the system's. */
function openPrint(wc) {
  if (claudePanel.isPanel(wc) || !sendToHost(wc, 'print:open', { tabId: wc.id })) wc.print();
}

async function savePage(wc) {
  const win = BrowserWindow.fromWebContents(hostUI(wc) || wc) || undefined;
  const title = (wc.getTitle() || 'page').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 120);
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: path.join(require('./downloads').downloadsDir(), `${title}.html`),
    filters: [{ name: 'Web page, complete', extensions: ['html', 'htm'] }],
  });
  if (!canceled && filePath) wc.savePage(filePath, 'HTMLComplete').catch(() => {});
}

function attachShortcuts(wc, getHost) {
  wc.on('before-input-event', (event, input) => {
    const action = shortcuts.match(input);
    if (!action) return;
    const host = getHost();
    if (!host) return;
    if (action.startsWith('selectSpace') && spaces.list().length < Number(action.slice(-1))) return; // the page may use the keys
    event.preventDefault();
    if (claudePanel.isPanel(wc) && (action === 'reload' || action === 'hardReload')) wc.reload(); // the panel, not the tab next to it
    else host.send('shortcut', action, wc.id);
  });
}

function setupGuest(wc) {
  const kind = sessions.kindOf(wc.session);

  attachShortcuts(wc, () => hostUI(wc));
  useragent.attach(wc);

  if (settings.get('shields.webrtcProtection') || kind === 'tor') {
    wc.setWebRTCIPHandlingPolicy(kind === 'tor' ? 'disable_non_proxied_udp' : 'default_public_interface_only');
  }

  wc.setWindowOpenHandler(({ url, disposition, features }) => {
    if (!SAFE_SCHEMES.test(url)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(url) && !/^javascript:/i.test(url)) confirmExternal(wc, url);
      return { action: 'deny' };
    }
    if (url.startsWith('shark:') && !isInternalURL(wc.getURL())) return { action: 'deny' };
    // Sized popups (e.g. "Sign in with ...") stay real windows so window.opener works.
    if (disposition === 'new-window' && features) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          icon: ICON,
          autoHideMenuBar: true,
          backgroundColor: '#ffffff',
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, preload: PAGE_PRELOAD },
        },
      };
    }
    const delivered = sendToHost(wc, 'tab:open', { url, background: disposition === 'background-tab', openerId: wc.id });
    return delivered ? { action: 'deny' } : { action: 'allow' };
  });

  wc.on('will-navigate', (event, url) => {
    if (url.startsWith('shark:') && !isInternalURL(wc.getURL())) {
      event.preventDefault();
      return;
    }
    if (!SAFE_SCHEMES.test(url)) {
      event.preventDefault();
      if (!/^javascript:/i.test(url)) confirmExternal(wc, url);
    }
  });
  wc.on('will-frame-navigate', (event) => {
    if (event.isMainFrame) return;
    if (/^shark:/i.test(event.url)) event.preventDefault();
  });

  // Ctrl + mouse wheel / pinch: the UI owns zoom levels, so forward the direction.
  wc.on('zoom-changed', (_event, direction) => {
    if (!claudePanel.isPanel(wc)) sendToHost(wc, 'shortcut', direction === 'in' ? 'zoomIn' : 'zoomOut', wc.id);
  });

  wc.on('context-menu', (_event, params) => {
    const menu = buildContextMenu(wc, params);
    const win = BrowserWindow.fromWebContents(hostUI(wc) || wc);
    menu.popup({ window: win || undefined });
  });

  wc.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) shields.resetTab(wc.id);
  });

  wc.on('did-fail-load', (_event, errorCode, _desc, validatedURL, isMainFrame) => {
    if (!isMainFrame) return;
    const fallback = shields.upgradeFallback(validatedURL, errorCode);
    if (fallback) {
      sendToHost(wc, 'tab:httpsFallback', { tabId: wc.id, url: fallback });
      wc.loadURL(fallback);
    }
  });

  if (kind === 'normal') {
    wc.on('did-navigate', (_event, url, code) => {
      if (code > 0) shields.upgradeCommitted(url);
      if (code > 0 && code < 400 && !claudePanel.isPanel(wc)) history.addVisit(url, wc.getTitle());
    });
    wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame && !claudePanel.isPanel(wc)) history.addVisit(url, wc.getTitle());
    });
    wc.on('page-title-updated', (_event, title) => history.updateTitle(wc.getURL(), title));
    wc.on('page-favicon-updated', (_event, icons) => {
      if (icons?.[0]) favicons.remember(wc.session, wc.getURL(), icons[0]);
    });
  } else {
    wc.on('did-navigate', (_event, url, code) => { if (code > 0) shields.upgradeCommitted(url); });
  }
}

function init() {
  // window.print() from a page opens Shark's print dialog (see page-preload.js).
  ipcMain.on('page:print', (event) => {
    const wc = event.sender;
    if (!wc || wc.isDestroyed() || bus.isUI(wc) || !sessions.kindOf(wc.session)) return;
    openPrint(wc);
  });

  app.on('web-contents-created', (_event, wc) => {
    const type = wc.getType();
    if (type === 'webview') {
      setupGuest(wc);
    } else if (type === 'window') {
      // Popup windows opened by websites (not our UI windows, which register themselves).
      setImmediate(() => {
        if (wc.isDestroyed() || bus.isUI(wc)) return;
        if (sessions.kindOf(wc.session)) setupGuest(wc);
      });
    }
  });

  // Lock down every <webview> the UI tries to create.
  app.on('web-contents-created', (_event, wc) => {
    wc.on('will-attach-webview', (event, webPreferences, params) => {
      if (!bus.isUI(wc)) {
        event.preventDefault();
        return;
      }
      const windows = require('./windows');
      const info = windows.infoFor(wc);
      const expected = info ? sessions.PARTITIONS[info.kind] : null;
      // Normal windows also show tabs of the other spaces, each with a partition of its own.
      const space = info?.kind === 'normal' && params.partition !== expected ? spaces.byPartition(params.partition) : null;
      if (!expected || (params.partition !== expected && !space)) {
        event.preventDefault();
        return;
      }
      if (space) sessions.getSpace(space); // user agent, Shields, permissions... before anything loads
      delete webPreferences.preloadURL;
      webPreferences.preload = PAGE_PRELOAD;
      webPreferences.nodeIntegration = false;
      webPreferences.nodeIntegrationInSubFrames = false;
      webPreferences.contextIsolation = true;
      webPreferences.sandbox = true;
      webPreferences.webSecurity = true;
      webPreferences.allowRunningInsecureContent = false;
      webPreferences.experimentalFeatures = false;
      webPreferences.enableBlinkFeatures = '';
      webPreferences.disableBlinkFeatures = '';
      webPreferences.navigateOnDragDrop = false;
      webPreferences.spellcheck = info.kind !== 'tor';
      webPreferences.plugins = true; // the built-in PDF viewer
      webPreferences.transparent = false; // pages that set no background get the usual white one
      // A tab moved from another window starts with nothing loaded, so tabdrag.restore() can
      // hand it its back/forward history (navigationHistory.restore needs a fresh webContents).
      if (params.src === 'about:blank#shark-restore') params.src = '';
      else if (claudePanel.claim(wc, params)) webPreferences.transparent = true; // blends in while it loads
      else if (!SAFE_SCHEMES.test(params.src || 'about:blank')) params.src = 'about:blank';
    });
  });
}

module.exports = { init, attachShortcuts, savePage, setupGuest };

// Helpful for debugging in dev tools: list tabs per window.
module.exports.debugTabs = () => webContents.getAllWebContents().filter((w) => w.getType() === 'webview').map((w) => w.getURL());
