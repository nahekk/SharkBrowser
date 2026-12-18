'use strict';
/*
 * Runs in extension pages and extension service workers, after the
 * electron-chrome-extensions preload.
 *
 * Chromium has a native `browser` namespace in extension contexts, but it is a
 * separate object from `chrome` and lacks the APIs that electron-chrome-extensions
 * adds to `chrome` (tabs, windows, commands, action, contextMenus...). Extensions
 * that prefer `browser` (the webextension-polyfill style `browser || chrome`)
 * would then crash, so point `browser` at the completed `chrome` object.
 */
const { contextBridge } = require('electron');

const isExtensionContext = process.type === 'service-worker'
  || (typeof location !== 'undefined' && location.protocol === 'chrome-extension:');

if (isExtensionContext && typeof contextBridge.executeInMainWorld === 'function') {
  try {
    contextBridge.executeInMainWorld({
      func: () => {
        const api = globalThis.chrome;
        if (!api || globalThis.browser === api) return;
        try {
          Object.defineProperty(globalThis, 'browser', { value: api, writable: true, configurable: true, enumerable: false });
        } catch { /* keep the native namespace */ }
      },
    });
  } catch { /* keep the native namespace */ }
}
