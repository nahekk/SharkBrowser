'use strict';
/*
 * All IPC between renderers and the main process. Every handler declares who
 * may call it: 'ui' (browser chrome only) or 'page' (internal shark:// pages
 * and the chrome). Websites can never reach these handlers.
 */
const fs = require('node:fs');
const { execFile } = require('node:child_process');
const { app, ipcMain, BrowserWindow, Menu, dialog, shell, webContents, nativeTheme, clipboard, ClipboardItem, nativeImage, systemPreferences } = require('electron');
const settings = require('./settings');
const bus = require('./bus');
const windows = require('./windows');
const sessions = require('./sessions');
const shields = require('./shields');
const permissions = require('./permissions');
const downloads = require('./downloads');
const favicons = require('./favicons');
const claude = require('./claude');
const claudePanel = require('./claude-panel');
const updater = require('./updater');
const tor = require('./tor');
const search = require('./search');
const importer = require('./importer');
const i18n = require('./i18n');
const guests = require('./guests');
const extensions = require('./extensions');
const print = require('./print');
const tabdrag = require('./tabdrag');
const volume = require('./volume');
const cookies = require('./cookies');
const spaces = require('./spaces');
const reader = require('./reader');
const wallpapers = require('./wallpapers');
const { PAGE_HOSTS } = require('./protocol');
const { history, pins, bookmarks, sites, stats, session: sessionData, isWebURL } = require('./data');

function isInternalPage(event) {
  const frame = event.senderFrame;
  if (!frame || frame.parent) return false;
  try {
    const u = new URL(frame.url);
    return u.protocol === 'shark:' && PAGE_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

function handle(channel, scope, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    const fromUI = bus.isUI(event.sender);
    if (!(fromUI || (scope === 'page' && isInternalPage(event)))) throw new Error(`Forbidden: ${channel}`);
    return fn(event, ...args);
  });
}

function senderWindow(event) {
  return BrowserWindow.fromWebContents(event.sender.hostWebContents || event.sender);
}

function senderKind(event) {
  if (bus.isUI(event.sender)) return windows.infoFor(event.sender)?.kind || 'normal';
  return sessions.kindOf(event.sender.session) || 'normal';
}

function guest(id) {
  const wc = webContents.fromId(Number(id));
  return wc && !wc.isDestroyed() && wc.getType() === 'webview' ? wc : null;
}

const MAX_COOKIE_TEXT = 12 * 1024 * 1024;

function str(value, max = 4096) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function init() {
  /* ---------------- UI ---------------- */
  handle('ui:init', 'ui', (event) => {
    const info = windows.infoFor(event.sender);
    const win = senderWindow(event);
    const init = info?.init || { urls: [], tabs: null };
    if (info) info.init = { urls: [], tabs: null }; // reloading the UI should not reopen them
    return {
      windowId: win?.id,
      kind: info?.kind || 'normal',
      platform: process.platform,
      settings: settings.getPublic(),
      init,
      fullscreen: win?.isFullScreen() || false,
      maximized: win?.isMaximized() || false,
      extensions: info?.kind === 'normal' ? extensions.list() : [],
      update: updater.status(),
      tor: info?.kind === 'tor' ? tor.status() : null,
      bookmarks: bookmarks.list(),
      downloads: downloads.visibleTo(info?.kind || 'normal').slice(0, 20),
      engines: search.engines(),
      spaces: info?.kind === 'normal' ? spaces.list() : [],
      spaceIcons: spaces.ICONS,
    };
  });

  handle('ui:ready', 'ui', (event) => windows.uiReady(senderWindow(event)));
  handle('ui:titlebar', 'ui', (event, { color, symbolColor }) => {
    const win = senderWindow(event);
    if (win && process.platform !== 'darwin' && /^#[0-9a-f]{6}$/i.test(color) && /^#[0-9a-f]{6}$/i.test(symbolColor)) {
      windows.setOverlayColors(win, { color, symbolColor });
    }
  });

  handle('win:new', 'page', (_event, kind = 'normal', urls = []) => {
    if (!['normal', 'private', 'tor'].includes(kind)) return;
    const list = Array.isArray(urls) ? urls.filter((u) => typeof u === 'string').slice(0, 20) : [];
    // The first normal window after the last one closed starts a new session (see openNormal).
    return (kind === 'normal' ? windows.openNormal({ urls: list }) : windows.createWindow({ kind, urls: list })).then(() => true);
  });
  handle('win:closeWindow', 'ui', (event) => senderWindow(event)?.close()); // asks first with 2+ tabs, like the X button
  handle('win:close', 'ui', (event) => windows.closeNow(senderWindow(event))); // the last tab was closed
  handle('win:tabCount', 'ui', (event, n) => windows.setTabCount(senderWindow(event), n));
  handle('win:closeChoice', 'ui', (event, answer) => windows.resolveClose(senderWindow(event), {
    choice: str(answer?.choice, 20),
    remember: answer?.remember === true,
    quit: answer?.quit === true,
  }));
  handle('win:fullscreen', 'ui', (event, value) => {
    const win = senderWindow(event);
    if (win) win.setFullScreen(typeof value === 'boolean' ? value : !win.isFullScreen());
  });
  handle('win:toggleMaximize', 'ui', (event) => {
    const win = senderWindow(event);
    if (!win) return;
    if (process.platform === 'darwin') {
      // Double-clicking the title bar does what System Settings > Desktop & Dock says.
      const action = systemPreferences.getUserDefault('AppleActionOnDoubleClick', 'string');
      if (action === 'None') return;
      if (action === 'Minimize') {
        win.minimize();
        return;
      }
    }
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  handle('app:quit', 'ui', (event) => windows.requestQuit(senderWindow(event)));

  handle('tab:contextMenu', 'ui', (event, tab) => new Promise((resolve) => {
    const t = i18n.t;
    let chosen = null;
    const pick = (action) => () => { chosen = action; };
    const groups = Array.isArray(tab?.groups) ? tab.groups.slice(0, 30) : [];
    const groupItems = groups
      .filter((g) => g && typeof g.id === 'string' && g.id !== tab?.group)
      .map((g) => ({ label: str(g.title, 60) || t('groups.unnamed'), click: pick(`addToGroup:${g.id}`) }));
    const spaceItems = (tab?.kind === 'normal' ? spaces.list() : [])
      .filter((s) => s.id !== tab?.space)
      .map((s) => ({ label: s.name || t('spaces.default'), click: pick(`toSpace:${s.id}`) }));
    const template = [
      { label: t('tabmenu.new'), click: pick('newTabRight') },
      { label: t('groups.addToNew'), click: pick('addToNewGroup') },
      ...(groupItems.length ? [{ label: t('groups.addTo'), submenu: groupItems }] : []),
      ...(tab?.group ? [{ label: t('groups.remove'), click: pick('removeFromGroup') }] : []),
      { type: 'separator' },
      { label: t('tabmenu.reload'), click: pick('reload') },
      { label: t('tabmenu.duplicate'), click: pick('duplicate') },
      { label: tab?.pinned ? t('tabmenu.unpin') : t('tabmenu.pin'), click: pick('togglePin') },
      { label: tab?.muted ? t('tabmenu.unmute') : t('tabmenu.mute'), click: pick('toggleMute') },
      { type: 'separator' },
      tab?.paired
        ? { label: t('split.close'), click: pick('unsplit') }
        : { label: tab?.active ? t('split.open') : t('split.withCurrent'), click: pick('split') },
      ...(tab?.kind === 'normal' ? [{ label: t('spaces.moveTo'), submenu: [...spaceItems, ...(spaceItems.length ? [{ type: 'separator' }] : []), { label: t('spaces.newDots'), click: pick('toNewSpace') }] }] : []),
      { label: t('tabmenu.moveToWindow'), click: pick('moveToWindow'), enabled: Boolean(tab?.count > 1) && tab?.kind === 'normal' },
      { label: t('tabmenu.bookmarkAll'), click: pick('bookmarkAll'), enabled: tab?.kind === 'normal' },
      { type: 'separator' },
      { label: t('tabmenu.close'), click: pick('close') },
      { label: t('tabmenu.closeOthers'), click: pick('closeOthers'), enabled: Boolean(tab?.count > 1) },
      { label: t('tabmenu.closeRight'), click: pick('closeRight'), enabled: Boolean(tab?.hasRight) },
      { type: 'separator' },
      { label: t('tabmenu.reopen'), click: pick('reopen'), enabled: Boolean(tab?.canReopen) },
    ];
    Menu.buildFromTemplate(template).popup({
      window: senderWindow(event),
      callback: () => setImmediate(() => resolve(chosen)),
    });
  }));

  handle('tab:groupMenu', 'ui', (event, group) => new Promise((resolve) => {
    const t = i18n.t;
    let chosen = null;
    const pick = (action) => () => { chosen = action; };
    Menu.buildFromTemplate([
      { label: t('groups.newTab'), click: pick('newTab') },
      { label: group?.collapsed ? t('groups.expand') : t('groups.collapse'), click: pick('toggle') },
      { label: t('groups.edit'), click: pick('edit') },
      { type: 'separator' },
      { label: t('groups.ungroup'), click: pick('ungroup') },
      { label: t('groups.close'), click: pick('close') },
    ]).popup({ window: senderWindow(event), callback: () => setImmediate(() => resolve(chosen)) });
  }));

  handle('tab:activated', 'ui', (_event, id) => {
    const wc = guest(id);
    if (wc) extensions.selectTab(wc);
  });

  handle('tab:moveToWindow', 'ui', async (event, tabs) => {
    const list = (Array.isArray(tabs) ? tabs : []).filter((t) => t && typeof t.url === 'string').slice(0, 50).map((t) => ({
      url: t.url.slice(0, 4096),
      title: str(t.title, 300),
      pinned: false,
      space: str(t.space, 20) || null,
      restore: t.wcId ? tabdrag.stashFor(event.sender, t.wcId, t.url) : null, // keeps back/forward history
    }));
    if (!list.length) return false;
    const kind = senderKind(event);
    await windows.createWindow({ kind, tabs: kind === 'normal' ? list : null, space: list[0].space, urls: kind === 'normal' ? [] : list.map((t) => t.url) });
    return true;
  });

  // Memory of the renderer process a tab runs in (shared by tabs of the same site), for the hover card.
  handle('tab:memory', 'ui', (_event, id) => {
    const wc = guest(id);
    if (!wc) return null;
    const pid = wc.getOSProcessId();
    const metric = app.getAppMetrics().find((m) => m.pid === pid);
    if (!metric?.memory) return null;
    const kb = metric.memory.privateBytes || metric.memory.workingSetSize || 0;
    const sharing = webContents.getAllWebContents().filter((w) => !w.isDestroyed() && w.getType() === 'webview' && w.getOSProcessId() === pid).length;
    return { bytes: kb * 1024, sharing };
  });

  // Dragging tabs between windows (see tabdrag.js).
  handle('drag:start', 'ui', (event, info) => tabdrag.start(event.sender, info && typeof info === 'object' ? info : {}));
  handle('drag:stop', 'ui', (event) => tabdrag.stop(event.sender));
  handle('drag:drop', 'ui', (event) => tabdrag.drop(event.sender));
  handle('tab:restoreHistory', 'ui', (event, wcId, token) => tabdrag.restore(event.sender, wcId, str(token, 64)));

  handle('tab:screenshot', 'ui', async (_event, id) => {
    const wc = guest(id);
    if (!wc) return null;
    const image = await wc.capturePage();
    if (image.isEmpty()) return null;
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([image.toPNG()], { type: 'image/png' }) })]);
    return image.toDataURL();
  });
  handle('ui:saveImage', 'ui', async (event, dataURL, name) => {
    if (typeof dataURL !== 'string' || !dataURL.startsWith('data:image/png;base64,')) return null;
    const safe = str(name, 120).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim() || 'screenshot';
    const { canceled, filePath } = await dialog.showSaveDialog(senderWindow(event) || undefined, {
      defaultPath: require('node:path').join(downloads.downloadsDir(), `${safe}.png`),
      filters: [{ name: 'PNG', extensions: ['png'] }],
    });
    if (canceled || !filePath) return null;
    fs.writeFileSync(filePath, nativeImage.createFromDataURL(dataURL).toPNG());
    shell.showItemInFolder(filePath);
    return true;
  });

  handle('ui:qr', 'ui', (_event, text) => {
    const value = str(text, 2000);
    if (!value) return null;
    const qrcode = require('qrcode-generator');
    const qr = qrcode(0, 'M');
    qr.addData(value, 'Byte');
    qr.make();
    return qr.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
  });

  handle('ui:inputMenu', 'ui', async (event, state = {}) => {
    const t = i18n.t;
    let chosen = null;
    const pick = (action) => () => { chosen = action; };
    const text = (await clipboard.readText().catch(() => '')).trim();
    const menu = Menu.buildFromTemplate([
      { label: t('ctx.undo'), role: 'undo' },
      { type: 'separator' },
      { label: t('ctx.cut'), role: 'cut', enabled: Boolean(state.hasSelection) },
      { label: t('ctx.copy'), role: 'copy', enabled: Boolean(state.hasSelection) },
      { label: t('ctx.paste'), role: 'paste', enabled: Boolean(text) },
      { label: t('omnibox.pasteAndGo'), click: pick('pasteAndGo'), enabled: Boolean(text) && state.omnibox === true },
      { label: t('ctx.selectAll'), role: 'selectAll' },
    ]);
    return new Promise((resolve) => {
      menu.popup({ window: senderWindow(event), callback: () => setImmediate(() => resolve(chosen ? { action: chosen, text: text.slice(0, 4096) } : null)) });
    });
  });

  // Volume booster: level is 0-5 (1 = 100%), or null to read the tab's current state.
  handle('tab:volume', 'ui', (_event, id, level) => volume.set(guest(id), typeof level === 'number' ? level : null));

  handle('tab:savePage', 'ui', (_event, id) => {
    const wc = guest(id);
    if (wc) guests.savePage(wc);
  });

  handle('session:update', 'ui', (event, state) => {
    const info = windows.infoFor(event.sender);
    if (!info || info.kind !== 'normal' || !state || !Array.isArray(state.tabs)) return;
    const tabs = state.tabs
      .filter((t) => t && typeof t.url === 'string' && /^(https?|shark|file):/i.test(t.url))
      .slice(0, 500)
      .map((t) => ({
        url: t.url.slice(0, 4096),
        title: str(t.title, 300),
        pinned: Boolean(t.pinned),
        group: typeof t.group === 'string' ? t.group.slice(0, 40) : null,
        space: spaces.has(t.space) ? t.space : spaces.DEFAULT_ID,
        ...(t.split && Number.isInteger(t.split.id) && ['l', 'r'].includes(t.split.side)
          ? { split: { id: t.split.id, side: t.split.side, ratio: Math.min(0.8, Math.max(0.2, Number(t.split.ratio) || 0.5)) } } : {}),
      }));
    const COLORS = new Set(['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange']);
    const groups = (Array.isArray(state.groups) ? state.groups : []).slice(0, 100)
      .filter((g) => g && typeof g.id === 'string')
      .map((g) => ({ id: g.id.slice(0, 40), title: str(g.title, 60), color: COLORS.has(g.color) ? g.color : 'grey', collapsed: Boolean(g.collapsed), space: spaces.has(g.space) ? g.space : spaces.DEFAULT_ID }));
    const actives = {}; // the tab last used in every space
    for (const s of spaces.list()) if (Number.isInteger(state.actives?.[s.id])) actives[s.id] = state.actives[s.id];
    const win = senderWindow(event);
    if (!win || windows.closing(win)) return; // answered "Close all tabs": nothing more to save
    sessionData.setWindow(win.id, { tabs, groups, active: Number(state.active) || 0, space: spaces.has(state.space) ? state.space : spaces.DEFAULT_ID, actives, maximized: win.isMaximized() });
  });

  handle('permission:respond', 'ui', (_event, { id, allow, remember }) => permissions.respond(Number(id), Boolean(allow), Boolean(remember)));

  /* ---------------- Omnibox & search ---------------- */
  handle('suggest:query', 'page', (event, text, engine) => search.suggest(str(text, 300), { kind: senderKind(event), engine: typeof engine === 'string' ? engine : undefined }));
  handle('omnibox:matches', 'ui', (event, text) => {
    const q = str(text, 300);
    if (senderKind(event) !== 'normal') {
      // Private windows only see bookmarks, never history.
      const lower = q.toLowerCase();
      return bookmarks.list().filter((b) => `${b.title} ${b.url}`.toLowerCase().includes(lower)).slice(0, 4).map((b) => ({ url: b.url, title: b.title, bookmark: true }));
    }
    const lower = q.toLowerCase();
    const marks = bookmarks.list().filter((b) => `${b.title} ${b.url}`.toLowerCase().includes(lower)).slice(0, 3).map((b) => ({ url: b.url, title: b.title, bookmark: true }));
    const seen = new Set(marks.map((m) => m.url));
    const hist = history.matches(q, 6).filter((h) => !seen.has(h.url));
    return [...marks, ...hist].slice(0, 6);
  });

  /* ---------------- Shields ---------------- */
  handle('shields:info', 'ui', (_event, id, url) => {
    let host = '';
    try { host = new URL(url).hostname; } catch { /* internal page */ }
    return { ...shields.tabInfo(Number(id)), host, up: !sites.shieldsDown(host), ready: shields.isReady(), mode: settings.get('shields.adblock') };
  });
  handle('shields:setSite', 'ui', (_event, host, up) => sites.setShields(str(host, 255), Boolean(up)));

  /* ---------------- Cookies (the toolbar's cookie editor) ---------------- */
  handle('cookies:list', 'ui', (_event, id) => cookies.list(guest(id)));
  handle('cookies:save', 'ui', (_event, id, original, next) => cookies.save(guest(id), original, next));
  handle('cookies:remove', 'ui', (_event, id, list) => cookies.remove(guest(id), list));
  handle('cookies:clear', 'ui', (_event, id, what) => cookies.clear(guest(id), what === 'container' ? 'container' : 'site'));
  handle('cookies:import', 'ui', (_event, id, text, target) => cookies.importText(guest(id), str(text, MAX_COOKIE_TEXT), ['original', 'here'].includes(target) ? target : undefined));
  handle('cookies:copy', 'ui', async (_event, id, format) => {
    const out = await cookies.exportText(guest(id), str(format, 20));
    if (out?.count) clipboard.writeText(out.text);
    return out ? out.count : null;
  });
  handle('cookies:saveFile', 'ui', async (event, id, format) => {
    const out = await cookies.exportText(guest(id), str(format, 20));
    if (!out?.count) return out ? 0 : null;
    const ext = format === 'json' ? 'json' : 'txt';
    const { canceled, filePath } = await dialog.showSaveDialog(senderWindow(event) || undefined, {
      defaultPath: require('node:path').join(downloads.downloadsDir(), `cookies-${out.host.replace(/[^\w.-]/g, '_')}.${ext}`),
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    });
    if (canceled || !filePath) return null;
    fs.writeFileSync(filePath, out.text, { mode: 0o600 }); // cookies can hold a login
    return out.count;
  });
  handle('cookies:openFile', 'ui', async (event) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(senderWindow(event) || undefined, {
      properties: ['openFile'],
      filters: [{ name: 'JSON, cookies.txt', extensions: ['json', 'txt'] }, { name: '*', extensions: ['*'] }],
    });
    if (canceled || !filePaths[0]) return null;
    if (fs.statSync(filePaths[0]).size > MAX_COOKIE_TEXT) return { error: 'FORMAT' };
    return { text: fs.readFileSync(filePaths[0], 'utf8') };
  });

  /* ---------------- Spaces ---------------- */
  handle('spaces:add', 'ui', (_event, s) => spaces.add({ name: str(s?.name, 60), color: s?.color, icon: s?.icon }));
  handle('spaces:update', 'ui', (_event, id, patch) => spaces.update(str(id, 20), patch && typeof patch === 'object' ? patch : {}));
  handle('spaces:remove', 'ui', (_event, id) => spaces.remove(str(id, 20)));

  /* ---------------- Reading mode ---------------- */
  handle('reader:check', 'ui', (_event, id) => reader.check(guest(id)));
  handle('reader:toggle', 'ui', (_event, id) => reader.toggle(guest(id)));
  handle('reader:refresh', 'ui', (_event, id) => reader.refresh(guest(id)));

  /* ---------------- Tor ---------------- */
  handle('tor:status', 'page', () => tor.status());
  handle('tor:newIdentity', 'ui', async () => {
    const ok = await tor.newIdentity();
    const ses = sessions.getSync('tor');
    if (ok && ses) {
      await ses.clearStorageData();
      ses.closeAllConnections?.();
    }
    return ok;
  });
  handle('tor:restart', 'ui', async () => {
    tor.stop();
    await tor.start();
  });
  tor.on('status', (status) => {
    for (const info of windows.all()) if (info.kind === 'tor' && !info.win.isDestroyed()) info.win.webContents.send('tor:status', status);
    bus.toPages('tor:status', status);
  });

  /* ---------------- Ask Claude ---------------- */
  handle('claude:ask', 'ui', (event, payload) => {
    if (senderKind(event) === 'tor') return false;
    claude.ask(event.sender, {
      requestId: str(payload?.requestId, 64),
      messages: payload?.messages,
      tabId: payload?.tabId,
      includePage: Boolean(payload?.includePage),
    });
    return true;
  });
  handle('claude:cancel', 'ui', (_event, requestId) => claude.cancel(str(requestId, 64)));
  handle('claude:insert', 'ui', async (event, panelId, { prompt, tabId } = {}) => {
    if (senderKind(event) === 'tor') return 'gone';
    return claudePanel.insert(panelId, { prompt: str(prompt, 20000), page: tabId ? await claude.readPage(tabId) : null });
  });
  handle('claude:setKey', 'page', (_event, key) => claude.setApiKey(str(key, 500)));

  /* ---------------- Settings ---------------- */
  handle('settings:get', 'page', () => settings.getPublic());
  handle('settings:set', 'page', (_event, key, value) => {
    settings.set(str(key, 100), value);
    return settings.getPublic();
  });
  handle('settings:chooseFolder', 'page', async (event) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(senderWindow(event) || undefined, { properties: ['openDirectory', 'createDirectory'] });
    if (canceled || !filePaths[0]) return null;
    settings.set('downloads.directory', filePaths[0]);
    return filePaths[0];
  });
  handle('settings:engines', 'page', () => search.engines());
  const enginesChanged = (list) => {
    bus.toAll('engines:changed', list);
    return list;
  };
  const engineError = (err) => ({ error: String(err?.message || 'ERROR') });
  handle('engines:add', 'page', (_event, e) => {
    try { return enginesChanged(search.addEngine(e || {})); } catch (err) { return engineError(err); }
  });
  handle('engines:update', 'page', (_event, id, e) => {
    try { return enginesChanged(search.updateEngine(str(id, 64), e || {})); } catch (err) { return engineError(err); }
  });
  handle('engines:remove', 'page', (_event, id) => enginesChanged(search.removeEngine(str(id, 64))));

  /* ---------------- App ---------------- */
  handle('app:info', 'page', async () => ({
    version: app.getVersion(),
    chrome: process.versions.chrome,
    electron: process.versions.electron,
    node: process.versions.node,
    v8: process.versions.v8,
    platform: `${process.platform} ${process.arch}`,
    userData: app.getPath('userData'),
    isDefault: await isDefaultBrowser(),
    packaged: app.isPackaged,
    // Linux AppImage on systems that block the sandbox's user namespaces (Ubuntu 24.04+) starts with --no-sandbox.
    sandbox: !app.commandLine.hasSwitch('no-sandbox'),
    widevine: require('./widevine').status(),
  }));
  handle('app:setDefault', 'page', async () => {
    // Linux: the whole browser role (web pages and http/https links) for Shark's .desktop entry.
    if (process.platform === 'linux' && (await xdgSettings(['set', 'default-web-browser', DESKTOP_FILE])) !== null) return isDefaultBrowser();
    app.setAsDefaultProtocolClient('http'); // macOS asks the user to confirm
    app.setAsDefaultProtocolClient('https');
    if (process.platform === 'win32') await shell.openExternal('ms-settings:defaultapps?registeredAppUser=Shark');
    return isDefaultBrowser();
  });
  handle('app:relaunch', 'page', () => {
    app.relaunch();
    app.quit();
  });
  handle('app:openStore', 'page', (event) => {
    if (senderKind(event) !== 'normal') return false;
    const win = windows.targetNormalWindow();
    if (win) win.webContents.send('tab:open', { url: extensions.STORE_URL, background: false, space: spaces.DEFAULT_ID });
    return true;
  });
  handle('app:openExternal', 'page', (_event, url) => {
    if (/^https:\/\/(github\.com|console\.anthropic\.com|platform\.claude\.com|www\.torproject\.org)\//.test(url)) return shell.openExternal(url);
    return false;
  });
  handle('page:context', 'page', (event) => ({ kind: senderKind(event) }));

  /* ---------------- Updates ---------------- */
  handle('update:status', 'page', () => updater.status());
  handle('update:check', 'page', () => updater.check());
  handle('update:download', 'page', () => updater.download());
  handle('update:install', 'page', () => updater.install());

  /* ---------------- New tab page ---------------- */
  handle('stats:get', 'page', () => stats.summary());
  handle('stats:reset', 'page', () => stats.reset());
  handle('topsites:get', 'page', (event) => {
    if (senderKind(event) !== 'normal') return [];
    return history.topSites(8, pins.list().map((p) => p.url));
  });
  handle('topsites:hide', 'page', (_event, url) => pins.hideTopSite(str(url)));
  handle('topsites:resetHidden', 'page', () => pins.resetHidden());
  handle('pins:list', 'page', () => pins.list());
  handle('pins:add', 'page', (_event, pin) => pins.add({ url: str(pin?.url), title: str(pin?.title, 200) }));
  handle('pins:update', 'page', (_event, id, patch) => pins.update(str(id, 64), { url: patch?.url !== undefined ? str(patch.url) : undefined, title: patch?.title !== undefined ? str(patch.title, 200) : undefined }));
  handle('pins:remove', 'page', (_event, id) => pins.remove(str(id, 64)));
  handle('pins:reorder', 'page', (_event, ids) => pins.reorder(Array.isArray(ids) ? ids.map((i) => str(i, 64)) : []));
  handle('favicons:get', 'page', (_event, urls) => favicons.lookup(Array.isArray(urls) ? urls.slice(0, 100).map((u) => str(u)) : []));

  // The user's own new tab backgrounds, see wallpapers.js.
  handle('ntp:wallpapers', 'page', () => wallpapers.state());
  handle('ntp:addWallpapers', 'page', async (event) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(senderWindow(event) || undefined, {
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: i18n.t('ntp.wp.images'), extensions: wallpapers.EXTENSIONS }],
    });
    return canceled || !filePaths.length ? null : wallpapers.add(filePaths);
  });
  handle('ntp:updateWallpaper', 'page', (_event, id, patch) => wallpapers.update(str(id, 64), patch));
  handle('ntp:selectWallpaper', 'page', (_event, id) => wallpapers.select(str(id, 64)));
  handle('ntp:rotateWallpapers', 'page', (_event, mode) => wallpapers.setRotate(str(mode, 16)));
  handle('ntp:removeWallpaper', 'page', (_event, id) => wallpapers.remove(str(id, 64)));
  handle('ntp:wallpaperThumb', 'page', (_event, id, bytes) => wallpapers.saveThumb(str(id, 64), bytes));

  /* ---------------- History ---------------- */
  handle('history:search', 'page', (_event, opts = {}) => history.search({
    query: str(opts.query, 300),
    before: Number(opts.before) || Infinity,
    limit: Math.min(500, Number(opts.limit) || 150),
  }));
  handle('history:remove', 'page', (_event, ids) => history.remove(Array.isArray(ids) ? ids.map((i) => str(i, 64)) : []));
  handle('history:clear', 'page', (_event, since) => history.clear(Number(since) || 0));

  /* ---------------- Bookmarks ---------------- */
  const bookmarksChanged = () => bus.toAll('bookmarks:changed', bookmarks.list());
  handle('bookmarks:list', 'page', () => bookmarks.list());
  handle('bookmarks:add', 'page', (_event, b) => {
    const item = bookmarks.add({ url: str(b?.url), title: str(b?.title, 300), folder: b?.folder });
    bookmarksChanged();
    return item;
  });
  handle('bookmarks:update', 'page', (_event, id, patch) => {
    const item = bookmarks.update(str(id, 64), { title: patch?.title !== undefined ? str(patch.title, 300) : undefined, url: patch?.url !== undefined ? str(patch.url) : undefined, folder: patch?.folder });
    bookmarksChanged();
    return item;
  });
  handle('bookmarks:addMany', 'page', (_event, list) => {
    const items = (Array.isArray(list) ? list : []).slice(0, 500).map((b) => ({ url: str(b?.url), title: str(b?.title, 300), folder: 'other', group: str(b?.group, 120) }));
    const added = bookmarks.importMany(items);
    bookmarksChanged();
    return added;
  });
  handle('bookmarks:remove', 'page', (_event, id) => {
    bookmarks.remove(str(id, 64));
    bookmarksChanged();
  });
  handle('bookmarks:removeUrl', 'page', (_event, url) => {
    bookmarks.removeByUrl(str(url));
    bookmarksChanged();
  });
  handle('bookmarks:move', 'page', (_event, id, index) => {
    bookmarks.move(str(id, 64), Number(index) || 0);
    bookmarksChanged();
  });
  handle('bookmarks:importFile', 'page', async (event) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(senderWindow(event) || undefined, {
      properties: ['openFile'],
      filters: [{ name: 'Bookmarks (HTML)', extensions: ['html', 'htm'] }],
    });
    if (canceled || !filePaths[0]) return null;
    const added = importer.fromHtml(fs.readFileSync(filePaths[0], 'utf8'));
    bookmarksChanged();
    return added;
  });
  handle('bookmarks:export', 'page', async (event) => {
    const { canceled, filePath } = await dialog.showSaveDialog(senderWindow(event) || undefined, {
      defaultPath: 'shark-bookmarks.html',
      filters: [{ name: 'HTML', extensions: ['html'] }],
    });
    if (canceled || !filePath) return false;
    fs.writeFileSync(filePath, importer.toHtml());
    return true;
  });

  /* ---------------- Import from other browsers (Settings and the welcome window) ---------------- */
  handle('import:sources', 'page', () => importer.sources());
  let importing = null;
  handle('import:run', 'page', async (event, source, what) => {
    if (importing) throw new Error('BUSY');
    const report = (progress) => { if (!event.sender.isDestroyed()) event.sender.send('import:progress', progress); };
    importing = importer.run(str(source, 200), {
      bookmarks: Boolean(what?.bookmarks),
      history: Boolean(what?.history),
      extensions: Array.isArray(what?.extensions) ? what.extensions.map((id) => str(id, 40)) : [],
    }, report);
    try {
      return await importing;
    } finally {
      importing = null;
      bookmarksChanged();
    }
  });
  handle('import:cookies', 'page', async (event, from) => {
    let text;
    if (from === 'file') {
      const { canceled, filePaths } = await dialog.showOpenDialog(senderWindow(event) || undefined, {
        properties: ['openFile'],
        filters: [{ name: 'JSON, cookies.txt', extensions: ['json', 'txt'] }, { name: '*', extensions: ['*'] }],
      });
      if (canceled || !filePaths[0]) return null;
      if (fs.statSync(filePaths[0]).size > MAX_COOKIE_TEXT) return { error: 'FORMAT' };
      text = fs.readFileSync(filePaths[0], 'utf8');
    } else text = (await clipboard.readText()).slice(0, MAX_COOKIE_TEXT);
    const result = await cookies.importAll(event.sender, text);
    if (from !== 'file' && result.added) clipboard.clear(); // whoever has the copied cookies is signed in as the user
    return result;
  });

  /* ---------------- Downloads ---------------- */
  handle('downloads:list', 'page', (event) => {
    return downloads.visibleTo(senderKind(event));
  });
  handle('downloads:open', 'page', (event, id) => downloads.open(str(id, 64), senderWindow(event)));
  handle('downloads:show', 'page', (_event, id) => downloads.show(str(id, 64)));
  handle('downloads:prepareDrag', 'page', (event, id) => downloads.prepareDrag(str(id, 64), senderKind(event)));
  handle('downloads:drag', 'page', (event, id) => downloads.drag(str(id, 64), senderKind(event), event.sender.hostWebContents || event.sender));
  handle('downloads:control', 'page', (_event, id, action) => downloads.control(str(id, 64), str(action, 10)));
  handle('downloads:remove', 'page', (_event, id) => downloads.remove(str(id, 64)));
  handle('downloads:clear', 'page', () => downloads.clear());
  handle('downloads:retry', 'page', async (event, url) => {
    if (!isWebURL(url)) return;
    const ses = await sessions.get(senderKind(event));
    ses.downloadURL(url);
  });
  handle('downloads:openFolder', 'page', () => shell.openPath(downloads.downloadsDir()));

  /* ---------------- Privacy ---------------- */
  handle('browsingData:clear', 'page', async (_event, opts = {}) => {
    const since = Number(opts.since) || 0;
    if (opts.history) history.clear(since);
    if (opts.downloads) downloads.clear();
    if (opts.cookies || opts.cache) await sessions.clearBrowsingData({ cookies: Boolean(opts.cookies), cache: Boolean(opts.cache) });
    if (opts.cookies) favicons.clear();
    if (opts.siteSettings) sites.clearAll();
    return true;
  });
  handle('sites:list', 'page', () => sites.list());
  handle('sites:reset', 'page', (_event, origin) => sites.resetOrigin(str(origin, 300)));
  handle('sites:setShields', 'page', (_event, host, up) => sites.setShields(str(host, 255), Boolean(up)));

  /* ---------------- Extensions ---------------- */
  handle('ext:list', 'page', (event) => (senderKind(event) === 'normal' ? extensions.list() : []));
  handle('ext:state', 'ui', (event) => (senderKind(event) === 'normal' ? extensions.actionState() : { activeTabId: -1, actions: [] }));
  handle('ext:activate', 'ui', (event, details) => {
    if (senderKind(event) === 'normal') extensions.activate(event.sender, details);
  });
  handle('ext:contextMenu', 'ui', (event, id) => extensions.contextMenu(event.sender, str(id, 64)));
  handle('ext:confirmRespond', 'ui', (_event, reqId, allow) => extensions.respondConfirm(Number(reqId), Boolean(allow)));
  handle('ext:pin', 'page', (_event, id, pinned) => extensions.setPinned(str(id, 64), Boolean(pinned)));
  handle('ext:reorder', 'ui', (_event, ids) => extensions.reorderPinned(Array.isArray(ids) ? ids.map((i) => str(i, 64)) : []));
  handle('ext:setEnabled', 'page', (_event, id, enabled) => extensions.setEnabled(str(id, 64), Boolean(enabled)));
  handle('ext:remove', 'page', async (event, id) => {
    const info = extensions.list().find((e) => e.id === id);
    if (!info) return false;
    const { response } = await dialog.showMessageBox(senderWindow(event) || undefined, {
      type: 'question',
      buttons: [i18n.t('ext.remove'), i18n.t('common.cancel')],
      defaultId: 0,
      cancelId: 1,
      message: i18n.t('ext.removeConfirm', { name: info.name }),
    });
    if (response !== 0) return false;
    await extensions.remove(info.id);
    return true;
  });
  handle('ext:checkUpdates', 'page', () => extensions.checkUpdates());
  handle('ext:settings', 'page', () => ({ autoUpdate: extensions.autoUpdate() }));
  handle('ext:setAutoUpdate', 'page', (_event, value) => extensions.setAutoUpdate(Boolean(value)));

  /* ---------------- Print ---------------- */
  handle('print:printers', 'ui', (_event, id) => {
    const wc = guest(id);
    return wc ? print.printers(wc) : [];
  });
  handle('print:preview', 'ui', async (_event, id, opts) => {
    const wc = guest(id);
    if (!wc) return null;
    try {
      const { data, pages } = await print.preview(wc, opts);
      return { data: new Uint8Array(data), pages };
    } catch (err) {
      return { error: err.message === 'RANGE' ? 'RANGE' : 'FAILED' };
    }
  });
  handle('print:run', 'ui', async (_event, id, opts) => {
    const wc = guest(id);
    if (!wc) return { ok: false };
    try { return await print.print(wc, opts); } catch (err) { return { ok: false, reason: err.message }; }
  });
  handle('print:savePdf', 'ui', async (event, id, opts) => {
    const wc = guest(id);
    if (!wc) return null;
    try { return await print.savePdf(wc, opts, senderWindow(event)); } catch { return { error: 'FAILED' }; }
  });
  handle('print:reveal', 'ui', () => print.revealLast());

  /* ---------------- Screen sharing ---------------- */
  handle('media:pickRespond', 'ui', (_event, id, sourceId, audio) => permissions.respondPick(Number(id), typeof sourceId === 'string' ? sourceId.slice(0, 200) : null, Boolean(audio)));

  /* ---------------- Settings side effects ---------------- */
  settings.events.on('changed', (key, value) => {
    if (key === 'theme') nativeTheme.themeSource = value;
    if (key === 'privacy.secureDns') sessions.applySecureDns();
    if (key === 'appearance.density' || key === 'appearance.tabLayout') {
      windows.refreshOverlays();
      windows.refreshTrafficLights();
    }
    bus.toAll('settings:changed', settings.getPublic(), key);
  });
}

/* ---------------- Default browser ---------------- */

const DESKTOP_FILE = 'shark.desktop'; // package.json "desktopName", installed by the .deb

/** Runs xdg-settings (Linux). Resolves to its output, or null when it fails or is missing. */
function xdgSettings(args) {
  return new Promise((resolve) => {
    execFile('xdg-settings', args, { timeout: 8000 }, (err, stdout) => resolve(err ? null : String(stdout).trim()));
  });
}

async function isDefaultBrowser() {
  if (process.platform === 'linux') {
    const answer = await xdgSettings(['check', 'default-web-browser', DESKTOP_FILE]);
    if (answer !== null) return answer === 'yes';
  }
  return app.isDefaultProtocolClient('https') && app.isDefaultProtocolClient('http');
}

module.exports = { init };
