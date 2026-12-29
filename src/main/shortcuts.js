'use strict';
/*
 * Keyboard shortcuts. Web pages (webviews) swallow key events, so shortcuts
 * are matched in the main process for both the UI and every tab, then sent
 * to the window's UI as an action name.
 */
const isMac = process.platform === 'darwin';

function match(input) {
  if (input.type !== 'keyDown') return null;
  const mod = isMac ? input.meta : input.control;
  const { shift, alt, code, key } = input;

  // macOS: Control+Command+F is the system's full-screen shortcut (and must not count as Command+F).
  if (isMac && input.meta && input.control) return !alt && !shift && code === 'KeyF' ? 'fullscreen' : null;

  if (mod && !alt) {
    if (shift) {
      switch (code) {
        case 'KeyT': return 'reopenTab';
        case 'KeyN': return 'newPrivateWindow';
        case 'KeyB': return 'toggleBookmarksBar';
        case 'KeyO': return 'openBookmarks';
        case 'KeyI': return 'devtools';
        case 'KeyJ': return 'devtools';
        case 'KeyR': return 'hardReload';
        case 'KeyL': return 'toggleClaude';
        case 'Delete': return 'clearData';
        case 'Tab': return 'prevTab';
        case 'Equal': return 'zoomIn';
        case 'KeyA': return 'tabSearch';
        case 'KeyS': return 'screenshot';
        case 'KeyD': return 'bookmarkAll';
        case 'KeyE': return 'openExtensions';
        case 'KeyW': return 'closeWindow';
        case 'KeyP': return 'palette';
        case 'KeyX': return 'split';
        case 'Comma': return 'toggleVerticalTabs';
        case 'Backspace': return isMac ? 'clearData' : null; // ⇧⌘⌫: Mac keyboards have no Delete key
        case 'BracketLeft': return isMac ? 'prevTab' : null; // ⇧⌘[ / ⇧⌘], like Safari and Chrome
        case 'BracketRight': return isMac ? 'nextTab' : null;
        default: break;
      }
    } else {
      switch (code) {
        case 'KeyT': return 'newTab';
        case 'KeyN': return 'newWindow';
        case 'KeyW': return 'closeTab';
        case 'F4': return 'closeTab';
        case 'KeyL': return 'focusOmnibox';
        case 'KeyK': return 'focusSearch';
        case 'KeyE': return 'focusSearch';
        case 'KeyR': return 'reload';
        case 'KeyF': return 'find';
        case 'KeyG': return 'findNext';
        case 'KeyH': return isMac ? null : 'openHistory';
        case 'KeyY': return isMac ? 'openHistory' : null;
        case 'KeyJ': return 'openDownloads';
        case 'KeyD': return 'bookmarkPage';
        case 'KeyP': return 'print';
        case 'KeyS': return 'savePage';
        case 'KeyU': return 'viewSource';
        case 'Comma': return 'openSettings';
        case 'Equal':
        case 'NumpadAdd': return 'zoomIn';
        case 'Minus':
        case 'NumpadSubtract': return 'zoomOut';
        case 'Digit0':
        case 'Numpad0': return 'zoomReset';
        case 'Tab': return 'nextTab';
        case 'PageDown': return 'nextTab';
        case 'PageUp': return 'prevTab';
        case 'F5': return 'hardReload';
        case 'BracketLeft': return isMac ? 'back' : null;
        case 'BracketRight': return isMac ? 'forward' : null;
        default: break;
      }
      const digit = /^Digit([1-9])$/.exec(code);
      if (digit) return `selectTab${digit[1]}`;
    }
  }

  if (alt && shift && !mod && code === 'KeyN') return 'newTorWindow';
  // Spaces: Alt+1...9; on macOS, where Option types characters, Control+1...9.
  const space = /^Digit([1-9])$/.exec(code);
  if (space && !shift && (isMac ? input.control && !input.meta && !alt : alt && !input.control && !input.meta)) return `selectSpace${space[1]}`;
  if (alt && !shift && !mod && !isMac && (code === 'KeyF' || code === 'KeyE')) return 'openMenu';
  if (alt && !mod && !shift) {
    if (key === 'ArrowLeft') return 'back';
    if (key === 'ArrowRight') return 'forward';
    if (key === 'Home') return 'home';
    if (code === 'KeyD' && !isMac) return 'focusOmnibox';
  }
  if (isMac && input.meta && input.alt && code === 'KeyI') return 'devtools';
  if (isMac && input.meta && input.alt && code === 'KeyR') return 'reader';
  if (isMac && input.meta && input.alt && code === 'ArrowRight') return 'nextTab';
  if (isMac && input.meta && input.alt && code === 'ArrowLeft') return 'prevTab';

  if (!mod && !alt) {
    switch (key) {
      case 'F5': return shift ? 'hardReload' : 'reload';
      case 'F3': return shift ? 'findPrev' : 'findNext';
      case 'F6': return 'focusOmnibox';
      case 'F9': return 'reader';
      case 'F11': return 'fullscreen';
      case 'F12': return 'devtools';
      case 'BrowserBack': return 'back';
      case 'BrowserForward': return 'forward';
      case 'BrowserRefresh': return 'reload';
      default: break;
    }
  }
  return null;
}

module.exports = { match };
