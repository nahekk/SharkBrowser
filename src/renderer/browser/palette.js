// Command palette (Ctrl+Shift+P): every command, open tab, space, bookmark and visited page in one box.
import { ctx, NEWTAB, isNewTab, searchURL, urlFromInput, engineName } from './ctx.js';
import { icon } from '/shared/icons.js';
import { t } from '/shared/i18n.js';
import { esc, hostOf, letterTile } from '/shared/util.js';
import { score, highlight } from './tools.js';
import { spaceName } from './spaces.js';

const isMac = ctx.platform === 'darwin';
const keys = (win, mac) => (isMac ? mac : win);

/* Settings that can be opened directly: [hash, icon, label key] */
const SETTINGS = [
  ['appearance', 'palette', 'settings.section.appearance'],
  ['newtab', 'layout', 'settings.section.newtab'],
  ['search', 'search', 'settings.section.search'],
  ['shields', 'shield', 'settings.section.shields'],
  ['privacy', 'lock', 'settings.section.privacy'],
  ['passwords', 'key', 'settings.section.passwords'],
  ['permissions', 'bell', 'settings.section.permissions'],
  ['downloads', 'download', 'settings.section.downloads'],
  ['system', 'monitor', 'settings.section.system'],
  ['about', 'info', 'settings.section.about'],
];

export class Palette {
  commands() {
    const ui = ctx.ui;
    const tab = ctx.tabs.active;
    const normal = ctx.kind === 'normal';
    const web = /^https?:/i.test(tab?.url || '');
    const vertical = ctx.tabs.vertical;
    const theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'light' : 'dark';
    const set = (key, value) => ctx.api.invoke('settings:set', key, value).catch(() => {});
    // [icon, label, shortcut, run, extra search words]
    const list = [
      ['plus', t('menu.newTab'), keys('Ctrl+T', '⌘T'), () => ui.runAction('newTab')],
      ['window', t('menu.newWindow'), keys('Ctrl+N', '⌘N'), () => ui.runAction('newWindow')],
      ['private', t('menu.newPrivate'), keys('Ctrl+Shift+N', '⇧⌘N'), () => ui.runAction('newPrivate'), 'incognito'],
      ['onion', t('menu.newTor'), keys('Alt+Shift+N', '⌥⇧N'), () => ui.runAction('newTor')],
      ['columns', t(tab?.pair ? 'split.close' : 'split.open'), keys('Ctrl+Shift+X', '⇧⌘X'), () => ctx.tabs.toggleSplit(), 'split view'],
      tab?.pair && ['swap', t('split.swap'), '', () => ctx.tabs.swapPanes()],
      ['sidebar', t(vertical ? 'palette.horizontalTabs' : 'palette.verticalTabs'), keys('Ctrl+Shift+,', '⇧⌘,'), () => ui.toggleVertical(), 'sidebar vertical tabs'],
      web && ['book', t(tab.reader ? 'reader.exit' : 'reader.open'), keys('F9', '⌥⌘R'), () => ctx.reader.toggle(tab), 'reader'],
      normal && ['layers', t('spaces.new'), '', () => ui.editSpace(null), 'space profile'],
      normal && ['edit', t('palette.editSpace', { name: spaceName(ctx.spacesUI.current) }), '', () => ui.editSpace(ctx.spacesUI.current)],
      ['reload', t('tabmenu.reload'), keys('Ctrl+R', '⌘R'), () => tab?.reload(), 'refresh'],
      ctx.tabs.closed.length && ['history', t('tabmenu.reopen'), keys('Ctrl+Shift+T', '⇧⌘T'), () => ctx.tabs.reopen()],
      ['copy', t('tabmenu.duplicate'), '', () => ctx.tabs.duplicate(tab)],
      ['pin', t(tab?.pinned ? 'tabmenu.unpin' : 'tabmenu.pin'), '', () => ctx.tabs.togglePin(tab)],
      [tab?.muted ? 'volume' : 'volumeOff', t(tab?.muted ? 'tabmenu.unmute' : 'tabmenu.mute'), '', () => tab?.setMuted(!tab.muted)],
      ['group', t('groups.addToNew'), '', () => ctx.tabs.createGroup([tab])],
      ['close', t('tabmenu.closeOthers'), '', () => ctx.tabs.closeOthers(tab)],
      ['star', t('bookmarks.addThisPage'), keys('Ctrl+D', '⌘D'), () => ui.toggleBookmark()],
      ['bookmark', t('tabmenu.bookmarkAll'), keys('Ctrl+Shift+D', '⇧⌘D'), () => ui.bookmarkAllTabs()],
      ['bookmark', t('palette.toggleBar'), keys('Ctrl+Shift+B', '⇧⌘B'), () => ui.shortcut('toggleBookmarksBar')],
      ['search', t('menu.find'), keys('Ctrl+F', '⌘F'), () => ui.showFind()],
      web && ['link', t('palette.copyUrl'), '', () => navigator.clipboard.writeText(tab.url).then(() => ui.toast(t('common.copied'), 'link')).catch(() => {}), 'url address'],
      ['screenshot', t('menu.screenshot'), keys('Ctrl+Shift+S', '⇧⌘S'), () => ctx.tools.screenshot()],
      web && ['qr', t('menu.qr'), '', () => ctx.tools.qr()],
      ['print', t('menu.print'), keys('Ctrl+P', '⌘P'), () => ui.print()],
      ['download', t('menu.savePage'), keys('Ctrl+S', '⌘S'), () => ui.runAction('savePage')],
      ['volumeBoost', t('volume.title'), '', () => ui.openVolume()],
      ['shield', t('shields.title'), '', () => ui.openShields()],
      ctx.kind !== 'tor' && ctx.settings.claude.enabled && ['spark', t('menu.askClaude'), keys('Ctrl+Shift+L', '⇧⌘L'), () => ctx.claude.toggle()],
      ['fullscreen', t('menu.fullscreen'), keys('F11', '⌃⌘F'), () => ui.runAction('fullscreen')],
      [theme === 'dark' ? 'moon' : 'sun', t(`palette.theme.${theme}`), '', () => set('theme', theme), 'dark light mode'],
      ['history', t('menu.history'), keys('Ctrl+H', '⌘Y'), () => ui.runAction('history')],
      ['download', t('menu.downloads'), keys('Ctrl+J', '⌘J'), () => ui.runAction('downloads')],
      ['bookmark', t('menu.bookmarks'), keys('Ctrl+Shift+O', '⇧⌘O'), () => ui.runAction('bookmarks')],
      ctx.kind !== 'tor' && ['key', t('menu.passwords'), '', () => ui.runAction('passwords')],
      normal && ['puzzle', t('menu.extensions'), '', () => ui.runAction('extensions')],
      normal && ['import', t('import.title'), '', () => ui.openInternal('shark://settings/#import'), 'import chrome brave edge firefox'],
      ['settings', t('menu.settings'), keys('', '⌘,'), () => ui.runAction('settings')],
      ['trash', t('menu.clearData'), keys('Ctrl+Shift+Del', '⇧⌘⌫'), () => ui.runAction('clearData')],
      ['code', t('menu.devtools'), keys('F12', '⌥⌘I'), () => ui.toggleDevtools()],
    ].filter(Boolean);
    return list.map(([ic, label, accel, run, words = '']) => ({ type: 'command', ic, label, accel, run, words }));
  }

  open() {
    if (this.el) {
      this.close();
      return;
    }
    ctx.ui.closePopups();
    ctx.omnibox.close();
    const el = document.createElement('div');
    el.id = 'palette';
    el.innerHTML = `
      <div class="pl-box" role="dialog" aria-modal="true" aria-label="${esc(t('menu.palette'))}">
        <div class="pl-field">${icon('command')}<input type="text" spellcheck="false" autocomplete="off" placeholder="${esc(t('palette.placeholder'))}"><kbd>Esc</kbd></div>
        <div class="pl-results" role="listbox"></div>
      </div>`;
    ctx.ui.app.append(el);
    this.el = el;
    this.sel = 0;
    this.all = this.commands();
    const input = el.querySelector('input');
    input.addEventListener('input', () => this.search(input.value));
    el.addEventListener('mousedown', (e) => {
      if (e.target === el) this.close();
      else if (e.target !== input) e.preventDefault(); // the field keeps the focus
    });
    el.addEventListener('click', (e) => {
      const row = e.target.closest('[data-i]');
      if (row) this.choose(Number(row.dataset.i));
    });
    el.addEventListener('mousemove', (e) => {
      const i = Number(e.target.closest('[data-i]')?.dataset.i);
      if (Number.isInteger(i) && i !== this.sel) this.select(i, false);
    });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.close();
      else if (e.key === 'Enter') this.choose(this.sel);
      else if (e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)) this.select(this.sel + 1);
      else if (e.key === 'ArrowUp' || e.key === 'Tab') this.select(this.sel - 1);
      else if (e.key === 'PageDown') this.select(Math.min(this.items.length - 1, this.sel + 8));
      else if (e.key === 'PageUp') this.select(Math.max(0, this.sel - 8));
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
    window.addEventListener('blur', this.onBlur = () => this.close(false));
    this.search('');
    input.focus();
  }

  close(focusPage = true) {
    const { el } = this;
    if (!el) return;
    this.el = null;
    this.seq = (this.seq || 0) + 1;
    window.removeEventListener('blur', this.onBlur);
    el.classList.add('out');
    setTimeout(() => el.remove(), 160);
    const tab = ctx.tabs.active;
    if (focusPage && tab && !isNewTab(tab.url)) tab.webview?.focus();
  }

  async search(text) {
    const q = text.trim();
    const seq = this.seq = (this.seq || 0) + 1;
    const rank = (list, textOf, max, boost = 0) => list
      .map((x) => ({ x, s: score(textOf(x), q) + boost }))
      .filter((r) => r.s > boost)
      .sort((a, b) => b.s - a.s)
      .slice(0, max)
      .map((r) => r.x);
    const tabs = rank(ctx.tabs.allTabs().filter((tb) => tb !== ctx.tabs.active), (tb) => `${tb.displayTitle()} ${tb.url}`, q ? 6 : 4)
      .map((tab) => ({ type: 'tab', tab, run: () => ctx.tabs.activate(tab) }));
    const spaces = ctx.kind === 'normal' && ctx.spaces.length > 1
      ? rank(ctx.spaces.filter((s) => s.id !== ctx.tabs.space), (s) => `${t('spaces.goTo', { name: spaceName(s) })} space`, 5)
        .map((s) => ({ type: 'command', ic: s.icon, color: s.color, label: t('spaces.goTo', { name: spaceName(s) }), accel: '', run: () => ctx.tabs.switchSpace(s.id) })) : [];
    const commands = rank(this.all, (c) => `${c.label} ${c.words}`, q ? 12 : 40);
    const settings = q ? rank(SETTINGS, ([, , key]) => `${t('menu.settings')} ${t(key)}`, 4)
      .map(([hash, ic, key]) => ({ type: 'command', ic, label: `${t('menu.settings')}: ${t(key)}`, accel: '', run: () => ctx.ui.openInternal(`shark://settings/#${hash}`) })) : [];
    const base = [
      { title: t('palette.commands'), items: [...spaces, ...commands, ...settings] },
      { title: t('palette.tabs'), items: tabs },
    ];
    const web = q ? [{ title: t('palette.web'), items: [this.webItem(q)] }] : [];
    this.show(q, [...base, ...web]);
    if (!q) return;
    const pages = await ctx.api.invoke('omnibox:matches', q).catch(() => []);
    if (seq !== this.seq || !this.el) return;
    const open = new Set(tabs.map((x) => x.tab.url));
    const items = pages.filter((p) => !open.has(p.url)).slice(0, 5)
      .map((p) => ({ type: 'page', ic: p.bookmark ? 'star' : 'history', label: p.title || p.url, url: p.url, run: () => ctx.tabs.create({ url: p.url }) }));
    this.show(q, [...base, { title: t('palette.pages'), items }, ...web], true);
  }

  webItem(q) {
    const url = urlFromInput(q);
    const label = url ? t('palette.go', { url: q }) : t('palette.searchFor', { text: q, engine: engineName() });
    return { type: 'command', ic: url ? 'globe' : 'search', label, accel: '', run: () => ctx.tabs.create({ url: url || searchURL(q) || NEWTAB }) };
  }

  show(q, sections, keep = false) {
    const box = this.el?.querySelector('.pl-results');
    if (!box) return;
    const selected = keep ? this.items[this.sel] : null;
    this.items = sections.flatMap((s) => s.items);
    this.sel = selected ? Math.max(0, this.items.indexOf(selected)) : 0;
    let i = 0;
    const row = (item) => {
      const n = i++;
      let lead;
      let body;
      if (item.type === 'tab') {
        const { tab } = item;
        const space = tab.space !== ctx.tabs.space ? ctx.spaces.find((s) => s.id === tab.space) : null;
        lead = tab.favicon ? `<img src="${esc(tab.favicon)}" alt="">` : letterTile(hostOf(tab.url) || tab.displayTitle());
        body = `<span class="pl-label">${highlight(tab.displayTitle(), q)}</span><span class="pl-sub">${esc(hostOf(tab.url))}</span>${space ? `<span class="ts-group" data-color="${esc(space.color)}">${esc(spaceName(space))}</span>` : ''}`;
      } else {
        lead = icon(item.ic);
        body = `<span class="pl-label">${highlight(item.label, q)}</span>${item.url ? `<span class="pl-sub">${esc(hostOf(item.url))}</span>` : ''}${item.accel ? `<kbd>${esc(item.accel)}</kbd>` : ''}`;
      }
      return `<div class="pl-row${n === this.sel ? ' sel' : ''}" role="option" data-i="${n}"${item.color ? ` data-color="${esc(item.color)}"` : ''} style="--i:${Math.min(n, 10)}"><span class="pl-ic">${lead}</span>${body}</div>`;
    };
    box.innerHTML = sections.filter((s) => s.items.length).map((s) => `<div class="pl-title">${esc(s.title)}</div>${s.items.map(row).join('')}`).join('');
    if (!keep) box.scrollTop = 0;
  }

  select(i, scroll = true) {
    const n = this.items.length;
    if (!n) return;
    this.sel = (i + n) % n;
    for (const row of this.el.querySelectorAll('.pl-row')) {
      const on = Number(row.dataset.i) === this.sel;
      row.classList.toggle('sel', on);
      if (on && scroll) row.scrollIntoView({ block: 'nearest' });
    }
  }

  choose(i) {
    const item = this.items[i];
    if (!item) return;
    this.close();
    item.run();
  }
}
