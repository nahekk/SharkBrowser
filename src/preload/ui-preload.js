'use strict';
/* Bridge for the browser chrome (tabs, toolbar, panels). */
const { contextBridge, ipcRenderer } = require('electron');

const INVOKE = /^(ui|win|app|tab|session|permission|suggest|omnibox|shields|tor|claude|settings|update|stats|topsites|pins|favicons|history|bookmarks|downloads|browsingData|sites|page|ext|print|media|engines|autofill|passwords|drag|cookies|spaces|reader|import):[A-Za-z]+$/;
const EVENTS = new Set([
  'shortcut',
  'drag:over',
  'drag:leave',
  'drag:accept',
  'tab:open',
  'tab:download',
  'tab:httpsFallback',
  'tab:select',
  'tab:close',
  'ext:changed',
  'ext:actions',
  'ext:installed',
  'ext:confirm',
  'print:open',
  'drm:notice',
  'autofill:show',
  'autofill:hide',
  'autofill:key',
  'autofill:typed',
  'passwords:prompt',
  'passwords:changed',
  'page:qr',
  'media:pick',
  'engines:changed',
  'win:state',
  'win:leftFullscreen',
  'win:confirmClose',
  'spaces:changed',
  'reader:closed',
  'settings:changed',
  'bookmarks:changed',
  'downloads:update',
  'downloads:started',
  'downloads:done',
  'update:status',
  'shields:count',
  'permission:request',
  'tor:status',
  'claude:delta',
  'claude:thinking',
  'claude:done',
  'claude:error',
  'claude:page',
  'claude:prompt',
]);

contextBridge.exposeInMainWorld('shark', {
  platform: process.platform,
  invoke(channel, ...args) {
    if (!INVOKE.test(channel)) return Promise.reject(new Error(`Blocked channel: ${channel}`));
    return ipcRenderer.invoke(channel, ...args);
  },
  on(channel, callback) {
    if (!EVENTS.has(channel)) return () => {};
    const listener = (_event, ...args) => callback(...args);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
});
