'use strict';
/*
 * Message bus between the main process and renderers.
 * "UI" = the browser chrome of each window. "Pages" = internal shark:// pages.
 */
const { webContents } = require('electron');

const uiContents = new Set();

function registerUI(wc) {
  uiContents.add(wc);
  wc.once('destroyed', () => uiContents.delete(wc));
}

function isUI(wc) {
  return Boolean(wc) && uiContents.has(wc);
}

function toUIs(channel, ...args) {
  for (const wc of uiContents) {
    if (!wc.isDestroyed()) wc.send(channel, ...args);
  }
}

function* pages() {
  for (const wc of webContents.getAllWebContents()) {
    if (wc.isDestroyed() || uiContents.has(wc)) continue;
    let url = '';
    try { url = wc.getURL(); } catch { continue; }
    if (url.startsWith('shark://')) yield wc;
  }
}

function toPages(channel, ...args) {
  for (const wc of pages()) wc.send(channel, ...args);
}

function toAll(channel, ...args) {
  toUIs(channel, ...args);
  toPages(channel, ...args);
}

/** Like toAll, but the payload is computed per recipient: payloadFor(wc, isUI). */
function toEach(channel, payloadFor) {
  for (const wc of uiContents) {
    if (!wc.isDestroyed()) wc.send(channel, payloadFor(wc, true));
  }
  for (const wc of pages()) wc.send(channel, payloadFor(wc, false));
}

/** Sends a message to the browser UI that hosts the given tab (webview) contents. */
function toHostOf(wc, channel, ...args) {
  if (!wc || wc.isDestroyed()) return false;
  const host = wc.hostWebContents;
  if (host && !host.isDestroyed() && uiContents.has(host)) {
    host.send(channel, ...args);
    return true;
  }
  return false;
}

module.exports = { registerUI, isUI, toUIs, toPages, toAll, toEach, toHostOf, uis: () => [...uiContents] };
