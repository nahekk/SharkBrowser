'use strict';
/*
 * The application menu (macOS) and the Dock menu.
 *
 * On macOS the menu bar is where people look for commands and their shortcuts, and its Edit menu
 * is what makes copy & paste work in text fields. Its shortcuts match shortcuts.js. While a Shark
 * window has focus, shortcuts.js handles the keys first (before-input-event), so a command never
 * runs twice. The menu itself steps in when no Shark window is in front: none is open (Shark keeps
 * running on macOS), or a sign-in popup or DevTools window has focus.
 *
 * Windows and Linux have no menu bar; Shark's own menu (the ≡ button) covers the same commands.
 */
const { app, Menu, BrowserWindow, shell } = require('electron');
const settings = require('./settings');
const { t } = require('./i18n');

const isMac = process.platform === 'darwin';
const REPO = 'https://github.com/nahekk/SharkBrowser';
const PAGES = {
  openHistory: 'shark://history/',
  openDownloads: 'shark://downloads/',
  openBookmarks: 'shark://bookmarks/',
  openSettings: 'shark://settings/',
  openExtensions: 'shark://extensions/',
  clearData: 'shark://settings/#privacy',
};

/** Runs a browser command in the Shark window in front, or without one. */
function run(action) {
  const windows = require('./windows');
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && windows.all().some((i) => i.win === focused)) {
    focused.webContents.send('shortcut', action);
    return;
  }
  switch (action) {
    case 'newWindow': windows.openNormal(); return;
    case 'newPrivateWindow': windows.createWindow({ kind: 'private' }); return;
    case 'newTorWindow': windows.createWindow({ kind: 'tor' }); return;
    case 'closeTab':
    case 'closeWindow':
      focused?.close(); // a popup or DevTools window
      return;
    case 'newTab': windows.openUrls(['shark://newtab/']); return;
    default: break;
  }
  if (PAGES[action]) {
    windows.openUrls([PAGES[action]]);
    return;
  }
  // Commands for a page (reload, zoom, find...) go to the last browser window used.
  const target = windows.targetNormalWindow() || windows.all()[0]?.win;
  if (!target) return;
  if (target.isMinimized()) target.restore();
  target.focus();
  target.webContents.send('shortcut', action);
}

function item(label, action, accelerator, extra = {}) {
  return { label, accelerator, click: () => run(action), ...extra };
}

function template() {
  const name = app.name;
  const bookmarksBar = settings.get('bookmarksBar') === 'always';
  return [
    {
      label: name,
      submenu: [
        { label: t('appmenu.about', { name }), role: 'about' },
        { type: 'separator' },
        item(t('appmenu.settings'), 'openSettings', 'Cmd+,'),
        item(t('appmenu.extensions'), 'openExtensions'),
        { type: 'separator' },
        { label: t('appmenu.services'), role: 'services' },
        { type: 'separator' },
        { label: t('appmenu.hide', { name }), role: 'hide' },
        { label: t('appmenu.hideOthers'), role: 'hideOthers' },
        { label: t('appmenu.showAll'), role: 'unhide' },
        { type: 'separator' },
        // Goes through the "Close Shark with N tabs?" question, like Menu > Exit on Windows.
        { label: t('appmenu.quit', { name }), accelerator: 'Cmd+Q', click: () => require('./windows').requestQuit(BrowserWindow.getFocusedWindow()) },
      ],
    },
    {
      label: t('appmenu.file'),
      submenu: [
        item(t('appmenu.newTab'), 'newTab', 'Cmd+T'),
        item(t('appmenu.newWindow'), 'newWindow', 'Cmd+N'),
        item(t('appmenu.newPrivate'), 'newPrivateWindow', 'Shift+Cmd+N'),
        item(t('appmenu.newTor'), 'newTorWindow', 'Alt+Shift+N'),
        item(t('appmenu.reopenTab'), 'reopenTab', 'Shift+Cmd+T'),
        item(t('appmenu.openLocation'), 'focusOmnibox', 'Cmd+L'),
        { type: 'separator' },
        item(t('appmenu.closeWindow'), 'closeWindow', 'Shift+Cmd+W'),
        item(t('appmenu.closeTab'), 'closeTab', 'Cmd+W'),
        item(t('appmenu.savePage'), 'savePage', 'Cmd+S'),
        { type: 'separator' },
        item(t('appmenu.print'), 'print', 'Cmd+P'),
      ],
    },
    {
      label: t('appmenu.edit'),
      submenu: [
        { label: t('appmenu.undo'), role: 'undo' },
        { label: t('appmenu.redo'), role: 'redo' },
        { type: 'separator' },
        { label: t('appmenu.cut'), role: 'cut' },
        { label: t('appmenu.copy'), role: 'copy' },
        { label: t('appmenu.paste'), role: 'paste' },
        { label: t('appmenu.pasteMatch'), role: 'pasteAndMatchStyle' },
        { label: t('appmenu.delete'), role: 'delete' },
        { label: t('appmenu.selectAll'), role: 'selectAll' },
        { type: 'separator' },
        item(t('appmenu.find'), 'find', 'Cmd+F'),
        item(t('appmenu.findNext'), 'findNext', 'Cmd+G'),
        { type: 'separator' },
        { label: t('appmenu.speech'), submenu: [{ label: t('appmenu.startSpeaking'), role: 'startSpeaking' }, { label: t('appmenu.stopSpeaking'), role: 'stopSpeaking' }] },
      ],
    },
    {
      label: t('appmenu.view'),
      submenu: [
        { label: t('appmenu.bookmarksBar'), type: 'checkbox', checked: bookmarksBar, accelerator: 'Shift+Cmd+B', click: () => run('toggleBookmarksBar') },
        { type: 'separator' },
        item(t('appmenu.reload'), 'reload', 'Cmd+R'),
        item(t('appmenu.hardReload'), 'hardReload', 'Shift+Cmd+R'),
        { type: 'separator' },
        item(t('appmenu.actualSize'), 'zoomReset', 'Cmd+0'),
        item(t('appmenu.zoomIn'), 'zoomIn', 'Cmd+='),
        item(t('appmenu.zoomOut'), 'zoomOut', 'Cmd+-'),
        { type: 'separator' },
        { label: t('appmenu.fullscreen'), role: 'togglefullscreen' },
        { type: 'separator' },
        item(t('appmenu.askClaude'), 'toggleClaude', 'Shift+Cmd+L'),
        item(t('appmenu.palette'), 'palette', 'Shift+Cmd+P'),
        item(t('appmenu.tabSearch'), 'tabSearch', 'Shift+Cmd+A'),
        item(t('appmenu.verticalTabs'), 'toggleVerticalTabs', 'Shift+Cmd+,'),
        item(t('appmenu.split'), 'split', 'Shift+Cmd+X'),
        item(t('appmenu.reader'), 'reader', 'Alt+Cmd+R'),
        item(t('appmenu.screenshot'), 'screenshot', 'Shift+Cmd+S'),
        { type: 'separator' },
        item(t('appmenu.viewSource'), 'viewSource', 'Alt+Cmd+U'),
        item(t('appmenu.devtools'), 'devtools', 'Alt+Cmd+I'),
      ],
    },
    {
      label: t('appmenu.history'),
      submenu: [
        item(t('appmenu.home'), 'home', 'Shift+Cmd+H'),
        item(t('appmenu.back'), 'back', 'Cmd+['),
        item(t('appmenu.forward'), 'forward', 'Cmd+]'),
        { type: 'separator' },
        item(t('appmenu.reopenTab'), 'reopenTab'),
        item(t('appmenu.showHistory'), 'openHistory', 'Cmd+Y'),
        item(t('appmenu.downloads'), 'openDownloads', 'Alt+Cmd+L'),
        { type: 'separator' },
        item(t('appmenu.clearData'), 'clearData', 'Shift+Cmd+Backspace'),
      ],
    },
    {
      label: t('appmenu.bookmarks'),
      submenu: [
        item(t('appmenu.bookmarkManager'), 'openBookmarks', 'Alt+Cmd+B'),
        item(t('appmenu.bookmarkPage'), 'bookmarkPage', 'Cmd+D'),
        item(t('appmenu.bookmarkAll'), 'bookmarkAll', 'Shift+Cmd+D'),
      ],
    },
    {
      label: t('appmenu.window'),
      role: 'window',
      submenu: [
        { label: t('appmenu.minimize'), role: 'minimize' },
        { label: t('appmenu.zoom'), role: 'zoom' },
        { type: 'separator' },
        item(t('appmenu.nextTab'), 'nextTab', 'Alt+Cmd+Right'),
        item(t('appmenu.prevTab'), 'prevTab', 'Alt+Cmd+Left'),
        { type: 'separator' },
        { label: t('appmenu.front'), role: 'front' },
      ],
    },
    {
      label: t('appmenu.help'),
      role: 'help',
      submenu: [
        { label: t('appmenu.reportIssue'), click: () => shell.openExternal(`${REPO}/issues`) },
        { label: t('appmenu.source'), click: () => shell.openExternal(REPO) },
      ],
    },
  ];
}

function dockMenu() {
  return Menu.buildFromTemplate([
    { label: t('appmenu.newWindow'), click: () => run('newWindow') },
    { label: t('appmenu.newPrivate'), click: () => require('./windows').createWindow({ kind: 'private' }) },
    { label: t('appmenu.newTor'), click: () => require('./windows').createWindow({ kind: 'tor' }) },
  ]);
}

function build() {
  if (!isMac) {
    Menu.setApplicationMenu(null);
    return;
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate(template()));
  app.dock?.setMenu(dockMenu());
}

function init() {
  if (isMac) {
    app.setAboutPanelOptions({
      applicationName: app.name,
      applicationVersion: app.getVersion(),
      version: `Chromium ${process.versions.chrome}`,
      copyright: '© 2026 nahekk · MIT License',
    });
  }
  build();
  settings.events.on('changed', (key) => {
    if (isMac && (key === 'language' || key === 'bookmarksBar')) build();
  });
}

module.exports = { init, run, REPO };
