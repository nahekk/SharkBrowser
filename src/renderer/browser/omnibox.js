// The omnibox: address display, search, inline autocomplete and suggestions.
import { ctx, isNewTab, urlFromInput, searchURL, engineName, engineId, keywordSearch, resolveInput } from './ctx.js';
import { icon } from '/shared/icons.js';
import { t } from '/shared/i18n.js';
import { esc, hostOf, letterTile } from '/shared/util.js';

export class Omnibox {
  constructor() {
    this.box = document.getElementById('omnibox');
    this.input = document.getElementById('omni-input');
    this.display = document.getElementById('omni-display');
    this.security = document.getElementById('omni-security');
    this.star = document.getElementById('omni-star');
    this.zoomChip = document.getElementById('omni-zoom');
    this.dropdown = null;
    this.items = [];
    this.selected = 0;
    this.query = '';
    this.userText = '';
    this.seq = 0;
    this.suggestTimer = null;

    this.input.addEventListener('focus', () => this.onFocus());
    this.input.addEventListener('blur', () => this.onBlur());
    this.input.addEventListener('input', (e) => this.onInput(e));
    this.input.addEventListener('keydown', (e) => this.onKey(e));
    this.input.addEventListener('mouseup', (e) => {
      if (this.selectOnMouseUp) {
        e.preventDefault();
        this.input.select();
        this.selectOnMouseUp = false;
      }
    });
    this.input.addEventListener('mousedown', () => {
      this.selectOnMouseUp = document.activeElement !== this.input;
    });
    this.star.addEventListener('click', () => ctx.ui.toggleBookmark());
    this.zoomChip.addEventListener('click', () => ctx.ui.zoom(0));
    this.zoomChip.addEventListener('mouseenter', () => clearTimeout(this.zoomTimer));
    this.zoomChip.addEventListener('mouseleave', () => this.hideZoomSoon());
    this.security.addEventListener('click', () => ctx.ui.openShields());
    this.input.addEventListener('contextmenu', async (e) => {
      e.preventDefault();
      const hasSelection = this.input.selectionStart !== this.input.selectionEnd;
      const res = await ctx.api.invoke('ui:inputMenu', { omnibox: true, hasSelection }).catch(() => null);
      if (res?.action === 'pasteAndGo' && res.text) {
        const tab = ctx.tabs.active;
        this.input.value = res.text;
        this.go({ type: 'url', url: resolveInput(res.text) }, { newTab: !tab });
      }
    });
    this.engineIcons = {};
  }

  /* ---------- Display ---------- */
  /** In a window in the background the field stays the active element, but nobody is typing in it. */
  get editing() {
    return document.activeElement === this.input && this.box.classList.contains('focused');
  }

  update(tab) {
    if (!tab) return;
    const { editing } = this;
    if (!editing || tab.typed === null) {
      const text = tab.typed ?? this.urlText(tab.url);
      if (!editing) this.input.value = text;
    }
    this.renderDisplay(tab);
    this.renderSecurity(tab);
    this.renderStar(tab);
    this.renderZoom(tab);
  }

  urlText(url) {
    if (isNewTab(url)) return '';
    return url;
  }

  renderDisplay(tab) {
    const url = tab.url;
    this.display.innerHTML = '';
    this.input.classList.remove('has-display');
    if (isNewTab(url) || tab.typed) return;
    let u;
    try { u = new URL(url); } catch { return; }
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      const host = u.hostname;
      const rest = `${u.port ? `:${u.port}` : ''}${u.pathname === '/' ? '' : u.pathname}${u.search}${u.hash}`;
      this.display.innerHTML = `${u.protocol === 'http:' ? '<span class="scheme-warn">http://</span>' : ''}<span class="host">${esc(host)}</span>${esc(rest)}`;
      this.input.classList.add('has-display');
    } else if (u.protocol === 'shark:') {
      this.display.innerHTML = `<span class="host">shark://${esc(u.hostname)}</span>${esc(u.pathname === '/' ? '' : u.pathname)}`;
      this.input.classList.add('has-display');
    }
  }

  renderSecurity(tab) {
    const el = this.security;
    const url = tab.url;
    el.className = 'omni-chip';
    if (isNewTab(url) || this.editing) {
      el.classList.add('search');
      el.innerHTML = ctx.kind === 'tor' ? icon('onion') : icon('search');
      if (ctx.kind === 'tor') el.classList.add('tor');
      el.title = '';
      return;
    }
    if (url.startsWith('shark://')) {
      el.classList.add('internal');
      el.innerHTML = `<img src="/assets/logo.svg" alt="">Shark`;
      el.title = t('omnibox.internal');
    } else if (url.startsWith('https://')) {
      el.classList.add('secure');
      el.innerHTML = icon('lock');
      el.title = t('omnibox.secure');
    } else if (url.startsWith('http://')) {
      el.classList.add('insecure');
      el.innerHTML = `${icon('warning')}<span>${esc(t('omnibox.notSecure'))}</span>`;
      el.title = t('omnibox.notSecureLong');
    } else {
      el.innerHTML = icon('info');
      el.title = '';
    }
  }

  renderStar(tab) {
    const on = ctx.bookmarks.some((b) => b.url === tab.url);
    this.star.hidden = isNewTab(tab.url);
    this.star.classList.toggle('on', on);
    const label = t(on ? 'tooltip.bookmarkEdit' : 'tooltip.bookmark');
    this.star.title = label;
  }

  /** The zoom level only shows for a moment after it changes. */
  renderZoom(tab) {
    if (this.zoomChip.hidden || this.zoomTab !== tab) {
      this.zoomChip.hidden = true;
      return;
    }
    this.zoomChip.querySelector('.z-val').textContent = `${Math.round((tab.zoom || 1) * 100)}%`;
  }

  flashZoom(tab) {
    const pct = Math.round((tab.zoom || 1) * 100);
    this.zoomTab = tab;
    this.zoomChip.innerHTML = `${icon(pct < 100 ? 'zoomOut' : 'zoomIn')}<span class="z-val">${pct}%</span>`;
    this.zoomChip.title = t('tooltip.resetZoom');
    this.zoomChip.classList.remove('out');
    if (this.zoomChip.hidden) {
      this.zoomChip.hidden = false;
      this.zoomChip.classList.remove('in');
      void this.zoomChip.offsetWidth;
      this.zoomChip.classList.add('in');
    } else {
      this.zoomChip.classList.remove('tick');
      void this.zoomChip.offsetWidth;
      this.zoomChip.classList.add('tick');
    }
    this.hideZoomSoon();
  }

  hideZoomSoon() {
    clearTimeout(this.zoomTimer);
    this.zoomTimer = setTimeout(() => {
      this.zoomChip.classList.add('out');
      this.zoomTimer = setTimeout(() => {
        this.zoomChip.hidden = true;
        this.zoomChip.classList.remove('out', 'in');
      }, 220);
    }, 1500);
  }

  focus(prefill) {
    this.input.focus();
    if (prefill !== undefined) {
      this.input.value = prefill;
      this.onInput({ inputType: 'insertText' });
    } else {
      this.input.select();
    }
  }

  /* ---------- Editing ---------- */
  onFocus() {
    this.box.classList.add('focused');
    const tab = ctx.tabs.active;
    if (tab) this.renderSecurity(tab);
    requestAnimationFrame(() => {
      if (document.activeElement === this.input && !this.selectOnMouseUp) this.input.select();
    });
  }

  onBlur() {
    this.box.classList.remove('focused');
    setTimeout(() => {
      if (document.activeElement !== this.input) this.close();
    }, 120);
    const tab = ctx.tabs.active;
    if (tab) {
      if (!this.input.value.trim() || this.input.value === this.urlText(tab.url)) tab.typed = null;
      else tab.typed = this.input.value;
      this.update(tab);
    }
  }

  onInput(e) {
    const value = this.input.value;
    const tab = ctx.tabs.active;
    if (tab) tab.typed = value;
    const deleting = e && /^delete/.test(e.inputType || '');
    this.userText = this.input.selectionStart === value.length || deleting ? value.slice(0, this.input.selectionStart) : value;
    if (!this.userText.trim()) {
      this.close();
      return;
    }
    this.buildItems(this.userText, !deleting);
  }

  async buildItems(text, allowInline) {
    const seq = ++this.seq;
    const query = text.trim();
    this.query = query;
    // "@" -> list of search keywords
    const at = /^@([a-z0-9._-]*)$/i.exec(query);
    if (at) {
      const prefix = at[1].toLowerCase();
      this.items = Object.entries(ctx.engines)
        .filter(([, e]) => e.keyword && e.keyword.startsWith(prefix))
        .map(([id, e]) => ({ type: 'keyword', engine: id, keyword: e.keyword, text: e.name }));
      if (!this.items.length) this.items = [this.baseItem(query)];
      this.selected = 0;
      this.render();
      return;
    }
    const base = this.baseItem(query);
    this.items = [base];
    this.selected = 0;
    if (base.engine) {
      this.render();
      this.suggestFor(seq, base.query, base.engine);
      return;
    }
    this.items.push(...this.tabMatches(query));
    this.render();

    const matches = await ctx.api.invoke('omnibox:matches', query).catch(() => []);
    if (seq !== this.seq) return;
    const top = matches.find((m) => m.inline);
    if (allowInline && top && this.input.value === text && this.input.selectionStart === text.length) {
      const typed = text.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '');
      if (top.host.startsWith(typed) && top.host.length > typed.length) {
        const completion = top.host.slice(typed.length);
        this.input.value = text + completion;
        this.input.setSelectionRange(text.length, this.input.value.length);
        this.items[0] = { type: 'url', url: top.url, title: top.title, text: top.host, inline: true };
      }
    }
    const seen = new Set(this.items.map((i) => i.url));
    for (const m of matches) {
      if (seen.has(m.url)) continue;
      seen.add(m.url);
      this.items.push({ type: m.bookmark ? 'bookmark' : 'history', url: m.url, title: m.title });
      if (this.items.length >= 7) break;
    }
    this.render();
    this.suggestFor(seq, query);
  }

  suggestFor(seq, query, engine) {
    clearTimeout(this.suggestTimer);
    this.suggestTimer = setTimeout(async () => {
      const suggestions = await ctx.api.invoke('suggest:query', query, engine).catch(() => []);
      if (seq !== this.seq) return;
      const existing = new Set(this.items.filter((i) => i.type === 'search').map((i) => i.text.toLowerCase()));
      const extra = suggestions.filter((s) => !existing.has(s.toLowerCase()) && s.toLowerCase() !== query.toLowerCase()).slice(0, 5);
      this.items = this.items.concat(extra.map((s) => ({ type: 'search', text: s, url: searchURL(s, engine), engine })));
      this.render();
    }, 90);
  }

  /** Open tabs whose title or address matches: "Switch to tab". */
  tabMatches(query) {
    const q = query.toLowerCase();
    if (q.length < 2) return [];
    return ctx.tabs.allTabs()
      .filter((tb) => tb !== ctx.tabs.active && !isNewTab(tb.url) && (`${tb.title} ${tb.url}`.toLowerCase().includes(q)))
      .slice(0, 2)
      .map((tb) => ({ type: 'tab', tab: tb, url: tb.url, title: tb.displayTitle() }));
  }

  baseItem(query) {
    const kw = keywordSearch(query);
    if (kw && kw.query.trim()) return { type: 'search', text: kw.query.trim(), query: kw.query.trim(), url: searchURL(kw.query.trim(), kw.id), primary: true, engine: kw.id };
    const url = urlFromInput(query);
    if (url) return { type: 'url', url, text: query };
    return { type: 'search', text: query, url: searchURL(query), primary: true };
  }

  onKey(e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      let item = this.items[this.selected];
      const value = this.input.value.trim();
      if (!item || !this.dropdown) item = value ? this.baseItem(value) : null;
      if (item?.type === 'keyword') {
        this.useKeyword(item);
        return;
      }
      if (e.ctrlKey && value && !/[./:\s]/.test(value)) item = { type: 'url', url: `https://www.${value}.com/` };
      if (item) this.go(item, { newTab: e.altKey, background: e.shiftKey && e.altKey });
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      if (this.dropdown) {
        this.close();
        this.input.value = this.userText;
        return;
      }
      const tab = ctx.tabs.active;
      if (tab) {
        tab.typed = null;
        this.input.value = this.urlText(tab.url);
        this.input.select();
      }
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!this.dropdown) return;
      e.preventDefault();
      const n = this.items.length;
      this.selected = (this.selected + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
      const item = this.items[this.selected];
      if (item.type === 'keyword') this.input.value = `@${item.keyword}`;
      else if (item.type === 'search') this.input.value = item.engine && item.primary ? this.userText : item.text;
      else this.input.value = item.url;
      this.render();
      return;
    }
    if (e.key === 'Tab' && this.dropdown && this.items[this.selected]?.type === 'keyword') {
      e.preventDefault();
      this.useKeyword(this.items[this.selected]);
      return;
    }
    if (e.key === 'Tab' && this.dropdown && this.items[0]?.inline) {
      e.preventDefault();
      this.input.setSelectionRange(this.input.value.length, this.input.value.length);
    }
  }

  useKeyword(item) {
    this.input.value = `@${item.keyword} `;
    this.input.setSelectionRange(this.input.value.length, this.input.value.length);
    this.onInput({ inputType: 'insertText' });
  }

  go(item, { newTab = false, background = false } = {}) {
    if (item.type === 'keyword') {
      this.useKeyword(item);
      return;
    }
    this.close();
    const tab = ctx.tabs.active;
    if (item.type === 'tab' && item.tab && ctx.tabs.allTabs().includes(item.tab)) {
      if (tab) {
        tab.typed = null;
        this.input.value = this.urlText(tab.url);
      }
      this.input.blur();
      ctx.tabs.activate(item.tab);
      return;
    }
    const url = item.url;
    if (newTab || !tab) {
      if (tab) {
        tab.typed = null;
        this.input.value = this.urlText(tab.url);
      }
      ctx.tabs.create({ url }, { activate: !background });
    } else {
      tab.navigate(url);
      this.input.value = this.urlText(url);
      tab.webview?.focus();
    }
    this.input.blur();
  }

  /* ---------- Dropdown ---------- */
  render() {
    if (!this.items.length || document.activeElement !== this.input) {
      this.close();
      return;
    }
    if (!this.dropdown) {
      this.dropdown = document.createElement('div');
      this.dropdown.id = 'omni-dropdown';
      this.dropdown.className = 'opening';
      const dd = this.dropdown;
      setTimeout(() => dd.classList.remove('opening'), 400);
      this.dropdown.addEventListener('mousedown', (e) => e.preventDefault());
      document.getElementById('popup-layer').appendChild(this.dropdown);
      this.box.classList.add('open');
    }
    const rect = this.box.getBoundingClientRect();
    Object.assign(this.dropdown.style, { left: `${rect.left}px`, top: `${rect.bottom - 1}px`, width: `${rect.width}px` });
    const q = this.query.toLowerCase();
    const highlight = (text) => {
      const s = String(text);
      const i = q ? s.toLowerCase().indexOf(q) : -1;
      if (i < 0) return esc(s);
      return `${esc(s.slice(0, i))}<b>${esc(s.slice(i, i + q.length))}</b>${esc(s.slice(i + q.length))}`;
    };
    this.dropdown.innerHTML = `<div class="sep"></div>${this.items.map((item, i) => {
      let iconHtml;
      let body;
      if (item.type === 'keyword') {
        iconHtml = this.engineBadge(item.engine);
        body = `<span class="s-text">${esc(item.text)}</span><span class="s-key">@${esc(item.keyword)}</span><span class="s-hint">${esc(t('omnibox.tabToSearch'))}</span>`;
      } else if (item.type === 'tab') {
        iconHtml = item.tab.favicon ? `<img src="${esc(item.tab.favicon)}" alt="">` : icon('window');
        body = `<span class="s-text">${highlight(item.title)}</span><span class="s-dash">–</span><span class="s-switch">${icon('forward', 'icon icon-s')}${esc(t('omnibox.switchToTab'))}</span>`;
      } else if (item.type === 'search') {
        iconHtml = item.engine && item.primary ? this.engineBadge(item.engine) : icon('search');
        body = `<span class="s-text">${highlight(item.text)}</span>${item.primary ? `<span class="s-dash">·</span><span class="s-url">${esc(t('omnibox.searchWith', { engine: engineName(item.engine) }))}</span>` : ''}`;
      } else {
        iconHtml = icon(item.type === 'bookmark' ? 'star' : item.type === 'history' ? 'history' : 'globe');
        const title = item.title && item.title !== item.url ? `<span class="s-text">${highlight(item.title)}</span><span class="s-dash">–</span>` : '';
        body = `${title}<span class="s-url">${highlight(item.text && item.type === 'url' && !item.title ? item.text : item.url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''))}</span>`;
      }
      return `<div class="sugg${i === this.selected ? ' selected' : ''}${item.type === 'tab' ? ' tab' : ''}" data-i="${i}" style="--i:${i}"><span class="s-icon">${iconHtml}</span>${body}</div>`;
    }).join('')}${this.oneOffsHtml()}`;
    for (const b of this.dropdown.querySelectorAll('[data-engine]')) {
      b.addEventListener('click', (e) => {
        const q = this.items.find((i) => i.primary)?.text || this.userText.trim();
        if (q) this.go({ type: 'search', url: searchURL(q, b.dataset.engine) }, { newTab: e.ctrlKey || e.metaKey });
      });
    }
    for (const row of this.dropdown.querySelectorAll('.sugg')) {
      row.addEventListener('click', (e) => this.go(this.items[Number(row.dataset.i)], { newTab: e.ctrlKey || e.metaKey }));
      row.addEventListener('mousemove', () => {
        const i = Number(row.dataset.i);
        if (i === this.selected) return;
        this.selected = i;
        for (const r of this.dropdown.querySelectorAll('.sugg')) r.classList.toggle('selected', r === row);
      });
    }
  }

  /** Letter badge (or cached favicon) for a search engine. */
  engineBadge(id) {
    const e = ctx.engines[id];
    const src = e?.icon || this.engineIcons[id];
    if (src) return `<img src="${esc(src)}" alt="">`;
    return letterTile(hostOf(e?.home || e?.search || '') || e?.name || '?');
  }

  oneOffsHtml() {
    if (ctx.settings?.search?.oneOffs === false || ctx.kind === 'tor') return '';
    const first = this.items[0];
    if (!first || first.type === 'keyword' || !this.query || first.engine) return '';
    const current = engineId();
    const list = Object.entries(ctx.engines).filter(([id]) => id !== current).slice(0, 10);
    if (!this.iconsRequested) {
      this.iconsRequested = true;
      const homes = Object.entries(ctx.engines).filter(([, e]) => !e.icon).map(([id, e]) => [id, e.home || e.search || '']).filter(([, h]) => h);
      if (homes.length) ctx.api.invoke('favicons:get', homes.map(([, h]) => h)).then((icons) => {
        for (const [id, h] of homes) if (icons?.[h]) this.engineIcons[id] = icons[h];
      }).catch(() => {});
    }
    return `<div class="oneoffs"><span class="oo-label">${esc(t('omnibox.searchWithShort'))}</span>${list.map(([id, e]) => `<button class="oo" data-engine="${esc(id)}" title="${esc(`${e.name}${e.keyword ? `  ·  @${e.keyword}` : ''}`)}">${this.engineBadge(id)}</button>`).join('')}</div>`;
  }

  close() {
    this.seq++;
    clearTimeout(this.suggestTimer);
    if (this.dropdown) {
      this.dropdown.remove();
      this.dropdown = null;
    }
    this.box.classList.remove('open');
    this.items = [];
  }
}
