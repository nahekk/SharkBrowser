// Browser window bootstrap.
import { ctx, NEWTAB, PARTITIONS } from './ctx.js';
import { loadLocale, applyI18n } from '/shared/i18n.js';
import { applyIcons } from '/shared/icons.js';
import { TabManager } from './tabs.js';
import { Omnibox } from './omnibox.js';
import { ClaudePanel } from './claude.js';
import { UI } from './ui.js';
import { DownloadsUI } from './downloads.js';
import { CookiesUI } from './cookies.js';
import { PrintDialog } from './print.js';
import { ExtensionsUI } from './extensions.js';
import { Tools } from './tools.js';
import { Autofill } from './autofill.js';

async function boot() {
  const api = ctx.api;
  const data = await api.invoke('ui:init');
  ctx.kind = data.kind;
  ctx.partition = PARTITIONS[data.kind];
  ctx.settings = data.settings;
  ctx.engines = data.engines;
  ctx.bookmarks = data.bookmarks;
  ctx.downloads = data.downloads;
  ctx.webviewsEl = document.getElementById('webviews');
  const sites = await api.invoke('sites:list').catch(() => ({ shieldsDown: [] }));
  ctx.shieldsDown = new Set(sites.shieldsDown);

  const app = document.getElementById('app');
  app.classList.add(`kind-${data.kind}`, `platform-${data.platform}`);
  if (data.fullscreen) app.classList.add('fullscreen');

  await loadLocale(ctx.settings.language);
  applyIcons();
  applyI18n();

  ctx.tabs = new TabManager();
  ctx.tabs.restoreGroups(data.init?.groups);
  ctx.omnibox = new Omnibox();
  ctx.ui = new UI();
  ctx.downloadsUI = new DownloadsUI();
  ctx.cookiesUI = new CookiesUI();
  ctx.print = new PrintDialog();
  ctx.tools = new Tools();
  ctx.ext = new ExtensionsUI();
  ctx.autofill = new Autofill();
  ctx.ui.init(data);
  ctx.ext.init(data.extensions);
  ctx.claude = new ClaudePanel();

  // Events from the main process
  api.on('shortcut', (action) => ctx.ui.shortcut(action));
  api.on('tab:open', ({ url, background, openerId }) => {
    ctx.tabs.create({ url, openerId: openerId ?? null }, { activate: !background });
  });
  api.on('tab:select', ({ tabId }) => {
    const tab = ctx.tabs.byWebContents(tabId);
    if (tab) ctx.tabs.activate(tab);
  });
  api.on('tab:close', ({ tabId }) => {
    const tab = ctx.tabs.byWebContents(tabId);
    if (tab) ctx.tabs.close(tab);
  });
  api.on('tab:download', ({ tabId }) => ctx.tabs.releaseDownloadTab(tabId));
  api.on('print:open', ({ tabId }) => {
    const tab = ctx.tabs.byWebContents(tabId) || ctx.tabs.active;
    if (!tab) return;
    if (tab !== ctx.tabs.active) ctx.tabs.activate(tab);
    ctx.ui.print(tab);
  });
  api.on('drm:notice', (notice) => ctx.ui.onDrmNotice(notice));
  api.on('page:qr', ({ tabId }) => ctx.tools.qr(ctx.tabs.byWebContents(tabId) || ctx.tabs.active));
  api.on('media:pick', (req) => ctx.tools.mediaPick(req));
  api.on('engines:changed', (list) => {
    ctx.engines = list;
    ctx.omnibox.close();
  });
  api.on('tab:httpsFallback', ({ tabId }) => {
    const tab = ctx.tabs.byWebContents(tabId);
    if (tab) tab.error = null;
  });
  api.on('win:state', (state) => ctx.ui.onWinState(state));
  api.on('win:leftFullscreen', () => ctx.ui.onLeftFullscreen());
  api.on('win:confirmClose', (info) => ctx.ui.confirmClose(info));
  api.on('shields:count', (wcId, count) => ctx.ui.onShieldsCount(wcId, count));
  api.on('permission:request', (req) => ctx.ui.onPermissionRequest(req));
  api.on('bookmarks:changed', (list) => ctx.ui.onBookmarks(list));
  api.on('downloads:update', (list) => ctx.ui.onDownloads(list));
  api.on('downloads:started', (info) => ctx.downloadsUI.onStarted(info));
  api.on('downloads:done', (info) => ctx.downloadsUI.onDone(info));
  api.on('update:status', (status) => ctx.ui.onUpdate(status));
  api.on('tor:status', (status) => ctx.ui.onTorStatus(status));
  api.on('settings:changed', async (settings, key) => {
    const langChanged = settings.language !== ctx.settings.language;
    if (key && key.startsWith('shields.')) ctx.shieldsDown = new Set((await api.invoke('sites:list').catch(() => ({ shieldsDown: [] }))).shieldsDown);
    if (langChanged) {
      await loadLocale(settings.language);
      applyI18n();
      ctx.settings = settings;
      ctx.claude.build();
      ctx.tabs.renderGroupChips();
      ctx.downloadsUI.render();
      ctx.ui.renderBookmarksBar();
    }
    ctx.ui.applySettings(settings, key);
    for (const tab of ctx.tabs.tabs) tab.render();
  });

  // Initial tabs: restored session, URLs from the OS, or a new tab.
  const init = data.init || {};
  if (Array.isArray(init.tabs) && init.tabs.length) {
    ctx.tabs.restoring = true;
    const activeIndex = Math.min(init.active || 0, init.tabs.length - 1);
    init.tabs.forEach((t, i) => {
      ctx.tabs.create({ url: t.url, title: t.title, pinned: t.pinned, group: t.group || null, sleeping: i !== activeIndex, restore: t.restore || null }, { activate: i === activeIndex });
    });
  }
  ctx.tabs.finishRestore();
  for (const url of init.urls || []) ctx.tabs.create({ url });
  if (!ctx.tabs.tabs.length) ctx.tabs.create({ url: NEWTAB });
  api.invoke('ui:ready').catch(() => {}); // URLs the OS sent while this window was starting

  requestAnimationFrame(() => app.classList.remove('booting'));
  playIntro(app, Boolean(data.init?.intro));
}

/**
 * Startup animation, about a second long: the logo lands with a ripple, the name rises, then the
 * whole thing zooms away while the window chrome slides in. Skipped with reduced motion, when turned
 * off in Settings, and in every window after the first. A click or key press skips it.
 */
function playIntro(app, wanted) {
  const splash = document.getElementById('splash');
  if (!splash) return;
  const a = ctx.settings.appearance || {};
  const reduced = a.motion === 'reduced' || matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!wanted || reduced || a.startupAnimation === false) {
    splash.remove();
    return;
  }
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    splash.classList.add('out');
    app.classList.add('intro');
    setTimeout(() => app.classList.remove('intro'), 700);
    setTimeout(() => splash.remove(), 380);
  };
  splash.classList.add('play');
  setTimeout(finish, 720);
  splash.addEventListener('pointerdown', finish, { once: true });
  window.addEventListener('keydown', finish, { once: true, capture: true });
}

boot().catch((err) => {
  console.error('Shark UI failed to start', err);
  document.body.innerHTML = `<pre style="color:#f88;padding:24px;font:13px monospace;white-space:pre-wrap">Shark could not start its interface.\n\n${String(err?.stack || err)}</pre>`;
});
