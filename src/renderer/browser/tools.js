// Small everyday tools: tab search, QR code for the page, screenshots and the
// screen-share picker.
import { ctx, isNewTab } from './ctx.js';
import { icon } from '/shared/icons.js';
import { t, tn } from '/shared/i18n.js';
import { esc, hostOf, letterTile } from '/shared/util.js';

const $ = (id) => document.getElementById(id);

export function score(text, query) {
  const hay = text.toLowerCase();
  if (!query) return 1;
  let total = 0;
  for (const word of query.toLowerCase().split(/\s+/).filter(Boolean)) {
    const idx = hay.indexOf(word);
    if (idx < 0) return 0;
    total += idx === 0 || /[\s/.\-_]/.test(hay[idx - 1]) ? 3 : 1;
  }
  return total;
}

export function highlight(text, query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return esc(text);
  const lower = text.toLowerCase();
  const marks = new Array(text.length).fill(false);
  for (const w of words) {
    let i = lower.indexOf(w);
    while (i >= 0) {
      for (let k = i; k < i + w.length; k++) marks[k] = true;
      i = lower.indexOf(w, i + w.length);
    }
  }
  let out = '';
  let open = false;
  for (let i = 0; i < text.length; i++) {
    if (marks[i] && !open) { out += '<mark>'; open = true; }
    if (!marks[i] && open) { out += '</mark>'; open = false; }
    out += esc(text[i]);
  }
  return open ? `${out}</mark>` : out;
}

export class Tools {
  constructor() {
    this.searchSel = 0;
    $('btn-tabsearch')?.addEventListener('click', () => this.tabSearch());
  }

  /* ---------------- Tab search ---------------- */

  tabSearch() {
    const anchor = $('btn-tabsearch');
    const el = ctx.ui.openPopup('tab-search', anchor, `
      <div class="ts-field">${icon('search')}<input type="text" spellcheck="false" placeholder="${esc(t('tabsearch.placeholder'))}"></div>
      <div class="ts-results"></div>`, { width: 380 });
    if (!el) return;
    el.classList.add('opening');
    setTimeout(() => el.classList.remove('opening'), 450);
    const input = el.querySelector('input');
    const results = el.querySelector('.ts-results');
    const render = () => {
      const q = input.value.trim();
      const order = new Map(ctx.tabs.mru.slice().reverse().map((tab, i) => [tab, i]));
      const open = ctx.tabs.allTabs()
        .map((tab) => ({ tab, s: score(`${tab.displayTitle()} ${tab.url}`, q) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => (q ? b.s - a.s : 0) || (order.get(a.tab) ?? 1e9) - (order.get(b.tab) ?? 1e9));
      const closed = ctx.tabs.closed.slice().reverse()
        .map((c, i) => ({ c, i, s: score(`${c.title} ${c.url}`, q) }))
        .filter((x) => x.s > 0 && !isNewTab(x.c.url))
        .slice(0, 5);
      this.searchItems = [...open.map((x) => ({ type: 'tab', tab: x.tab })), ...closed.map((x) => ({ type: 'closed', closed: x.c }))];
      this.searchSel = Math.min(this.searchSel, Math.max(0, this.searchItems.length - 1));
      const row = (item, i) => {
        if (item.type === 'tab') {
          const tab = item.tab;
          const g = tab.group ? ctx.tabs.groups.get(tab.group) : null; // undefined for tabs of other spaces
          const space = tab.space !== ctx.tabs.space ? ctx.spaces.find((s) => s.id === tab.space) : null;
          const fav = tab.favicon ? `<img src="${esc(tab.favicon)}" alt="">` : letterTile(hostOf(tab.url) || tab.displayTitle());
          return `<div class="ts-row${i === this.searchSel ? ' sel' : ''}${tab === ctx.tabs.active ? ' current' : ''}" data-i="${i}" style="--i:${Math.min(i, 12)}">
            <span class="ts-fav">${fav}</span>
            <span class="ts-text"><span class="ts-title">${highlight(tab.displayTitle(), q)}</span><span class="ts-url">${g ? `<span class="ts-group" data-color="${g.color}">${esc(ctx.tabs.groupLabel(g))}</span>` : ''}${space ? `<span class="ts-group" data-color="${space.color}">${esc(space.name || t('spaces.default'))}</span>` : ''}<span class="ts-host">${highlight(isNewTab(tab.url) ? t('tab.newTab') : hostOf(tab.url) || tab.url, q)}</span></span></span>
            ${tab.audible && !tab.muted ? `<span class="ts-audio">${icon('volume', 'icon icon-s')}</span>` : ''}
            <button class="icon-btn small ts-close" data-close="${i}" title="${esc(t('tabmenu.close'))}">${icon('close')}</button>
          </div>`;
        }
        const c = item.closed;
        return `<div class="ts-row closed${i === this.searchSel ? ' sel' : ''}" data-i="${i}" style="--i:${Math.min(i, 12)}">
          <span class="ts-fav">${letterTile(hostOf(c.url) || c.title)}</span>
          <span class="ts-text"><span class="ts-title">${highlight(c.title || c.url, q)}</span><span class="ts-url"><span class="ts-host">${highlight(hostOf(c.url) || c.url, q)}</span></span></span>
          <span class="ts-hint">${icon('history', 'icon icon-s')}</span>
        </div>`;
      };
      const openCount = open.length;
      results.innerHTML = this.searchItems.length ? `
        ${openCount ? `<div class="ts-section">${esc(tn('tabsearch.openTabs', openCount))}</div>` : ''}
        ${this.searchItems.slice(0, openCount).map(row).join('')}
        ${closed.length ? `<div class="ts-section">${esc(t('tabsearch.recentlyClosed'))}</div>${this.searchItems.slice(openCount).map((item, k) => row(item, openCount + k)).join('')}` : ''}`
        : `<div class="ts-empty">${esc(t('tabsearch.noResults'))}</div>`;
      results.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
    };
    const choose = (i) => {
      const item = this.searchItems[i];
      if (!item) return;
      ctx.ui.closePopups();
      if (item.type === 'tab') ctx.tabs.activate(item.tab);
      else {
        const idx = ctx.tabs.closed.indexOf(item.closed);
        if (idx >= 0) ctx.tabs.closed.splice(idx, 1);
        ctx.tabs.create({ url: item.closed.url, title: item.closed.title });
      }
    };
    input.addEventListener('input', () => {
      this.searchSel = 0;
      render();
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = this.searchItems.length;
        if (!n) return;
        this.searchSel = (this.searchSel + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
        render();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        choose(this.searchSel);
      } else if (e.key === 'Delete' && e.shiftKey) {
        const item = this.searchItems[this.searchSel];
        if (item?.type === 'tab') {
          e.preventDefault();
          ctx.tabs.close(item.tab);
          setTimeout(render, 10);
        }
      }
    });
    results.addEventListener('click', (e) => {
      const close = e.target.closest('[data-close]');
      if (close) {
        e.stopPropagation();
        const item = this.searchItems[Number(close.dataset.close)];
        if (item?.type === 'tab') {
          const rowEl = close.closest('.ts-row');
          rowEl.classList.add('removing');
          setTimeout(() => {
            ctx.tabs.close(item.tab);
            if (ctx.ui.popup === el) render();
          }, 140);
        }
        return;
      }
      const row = e.target.closest('[data-i]');
      if (row) choose(Number(row.dataset.i));
    });
    results.addEventListener('mousemove', (e) => {
      const row = e.target.closest('[data-i]');
      if (!row) return;
      const i = Number(row.dataset.i);
      if (i === this.searchSel) return;
      this.searchSel = i;
      results.querySelector('.sel')?.classList.remove('sel');
      row.classList.add('sel');
    });
    this.searchSel = 0;
    render();
    // The active tab is first in MRU order; start on the previous one, like Alt+Tab.
    if (!input.value && this.searchItems.length > 1 && this.searchItems[0].tab === ctx.tabs.active) {
      this.searchSel = 1;
      render();
    }
    setTimeout(() => input.focus(), 0);
  }

  /* ---------------- QR code ---------------- */

  async qr(tab = ctx.tabs.active) {
    if (!tab || !/^https?:/i.test(tab.url)) {
      ctx.ui.toast(t('qr.unavailable'), 'qr');
      return;
    }
    const svg = await ctx.api.invoke('ui:qr', tab.url).catch(() => null);
    if (!svg) return;
    const anchor = $('omni-star');
    const el = ctx.ui.openPopup('qr-popup', anchor, `
      <div class="qr-head">${icon('qr')}<span>${esc(t('qr.title'))}</span></div>
      <div class="qr-code">${svg}</div>
      <input class="qr-url" readonly value="${esc(tab.url)}">
      <div class="qr-actions">
        <button class="btn" data-act="copy">${icon('link', 'icon icon-s')}${esc(t('qr.copyLink'))}</button>
        <button class="btn primary" data-act="save">${icon('download', 'icon icon-s')}${esc(t('qr.download'))}</button>
      </div>`, { width: 280 });
    if (!el) return;
    el.querySelector('.qr-url').addEventListener('focus', (e) => e.target.select());
    el.addEventListener('click', async (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'copy') {
        await navigator.clipboard.writeText(tab.url).catch(() => {});
        const btn = e.target.closest('[data-act]');
        btn.classList.add('copied');
        btn.innerHTML = `${icon('check', 'icon icon-s')}${esc(t('common.copied'))}`;
      }
      if (act === 'save') {
        const data = await this.svgToPng(svg, 512);
        if (data) ctx.api.invoke('ui:saveImage', data, `qr-${hostOf(tab.url) || 'link'}`);
      }
    });
  }

  svgToPng(svg, size) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const c = canvas.getContext('2d');
        c.fillStyle = '#fff';
        c.fillRect(0, 0, size, size);
        c.drawImage(img, 0, 0, size, size);
        resolve(canvas.toDataURL('image/png'));
      };
      img.onerror = () => resolve(null);
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    });
  }

  /* ---------------- Screenshot ---------------- */

  async screenshot(tab = ctx.tabs.active) {
    if (!tab?.ready || !tab.wcId) return;
    const data = await ctx.api.invoke('tab:screenshot', tab.wcId).catch(() => null);
    if (!data) {
      ctx.ui.toast(t('screenshot.failed'), 'warning');
      return;
    }
    const flash = document.createElement('div');
    flash.className = 'shot-flash';
    $('content').appendChild(flash);
    setTimeout(() => flash.remove(), 600);
    document.querySelector('.shot-card')?.remove();
    const card = document.createElement('div');
    card.className = 'shot-card';
    card.innerHTML = `
      <img src="${data}" alt="">
      <div class="shot-body">
        <div class="shot-title">${icon('check', 'icon icon-s')}${esc(t('screenshot.copied'))}</div>
        <div class="shot-actions">
          <button class="btn" data-act="save">${icon('download', 'icon icon-s')}${esc(t('common.save'))}</button>
          <button class="icon-btn small" data-act="close" title="${esc(t('common.close'))}">${icon('close')}</button>
        </div>
      </div>`;
    $('toasts').appendChild(card);
    let timer = null;
    const dismiss = () => {
      clearTimeout(timer);
      card.classList.add('out');
      setTimeout(() => card.remove(), 220);
    };
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(dismiss, 6000);
    };
    card.addEventListener('mouseenter', () => clearTimeout(timer));
    card.addEventListener('mouseleave', arm);
    card.addEventListener('click', async (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'close') dismiss();
      if (act === 'save') {
        const name = `${(tab.displayTitle() || 'screenshot').slice(0, 60)} ${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}`;
        const ok = await ctx.api.invoke('ui:saveImage', data, name).catch(() => null);
        if (ok) dismiss();
      }
    });
    arm();
  }

  /* ---------------- Screen share picker ---------------- */

  mediaPick(req) {
    const screens = req.sources.filter((s) => s.type === 'screen');
    const windows = req.sources.filter((s) => s.type === 'window');
    let mode = screens.length ? 'screen' : 'window';
    let selected = null;
    const scrim = document.createElement('div');
    scrim.className = 'modal-scrim';
    scrim.innerHTML = `
      <div class="modal picker" role="dialog" aria-modal="true">
        <h2>${esc(t('picker.title'))}</h2>
        <div class="picker-sub">${t('picker.subHtml', { origin: `<b>${esc(String(req.origin || '').replace(/^https?:\/\//, ''))}</b>` })}</div>
        <div class="seg picker-tabs">
          <button type="button" data-mode="screen"${screens.length ? '' : ' disabled'}>${icon('monitor', 'icon icon-s')}${esc(t('picker.screen'))}</button>
          <button type="button" data-mode="window"${windows.length ? '' : ' disabled'}>${icon('window', 'icon icon-s')}${esc(t('picker.window'))}</button>
        </div>
        <div class="picker-grid"></div>
        <div class="modal-actions">
          ${req.audio ? `<label class="check-row picker-audio"><input type="checkbox" checked><span>${esc(t('picker.audio'))}</span></label>` : ''}
          <button class="btn" data-act="cancel">${esc(t('common.cancel'))}</button>
          <button class="btn primary" data-act="share" disabled>${esc(t('picker.share'))}</button>
        </div>
      </div>`;
    $('app').appendChild(scrim);
    requestAnimationFrame(() => scrim.classList.add('in'));
    const grid = scrim.querySelector('.picker-grid');
    const shareBtn = scrim.querySelector('[data-act="share"]');
    const render = () => {
      for (const b of scrim.querySelectorAll('[data-mode]')) b.classList.toggle('on', b.dataset.mode === mode);
      const list = mode === 'screen' ? screens : windows;
      grid.innerHTML = list.map((s, i) => `
        <button type="button" class="picker-item${selected === s.id ? ' sel' : ''}" data-id="${esc(s.id)}" style="--i:${Math.min(i, 12)}">
          <span class="picker-thumb">${s.thumb ? `<img src="${esc(s.thumb)}" alt="">` : icon(mode === 'screen' ? 'monitor' : 'window')}</span>
          <span class="picker-name">${s.icon ? `<img src="${esc(s.icon)}" alt="">` : ''}<span>${esc(s.name)}</span></span>
        </button>`).join('');
      shareBtn.disabled = !selected;
    };
    let done = false;
    let stop = null;
    const finish = (sourceId) => {
      if (done) return;
      done = true;
      document.removeEventListener('keydown', onKey, true);
      if (stop) ctx.tabs.off(stop);
      const audio = Boolean(scrim.querySelector('.picker-audio input')?.checked);
      ctx.api.invoke('media:pickRespond', req.id, sourceId, audio && sourceId?.startsWith('screen')).catch(() => {});
      scrim.classList.remove('in');
      scrim.classList.add('out');
      setTimeout(() => scrim.remove(), 200);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        finish(null);
      }
      if (e.key === 'Enter' && selected) {
        e.preventDefault();
        finish(selected);
      }
    };
    document.addEventListener('keydown', onKey, true);
    scrim.addEventListener('click', (e) => {
      const m = e.target.closest('[data-mode]');
      if (m && !m.disabled) {
        mode = m.dataset.mode;
        selected = null;
        render();
        return;
      }
      const item = e.target.closest('.picker-item');
      if (item) {
        selected = item.dataset.id;
        for (const x of grid.querySelectorAll('.picker-item')) x.classList.toggle('sel', x === item);
        shareBtn.disabled = false;
        return;
      }
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'cancel') finish(null);
      if (act === 'share' && selected) finish(selected);
    });
    scrim.addEventListener('dblclick', (e) => {
      const item = e.target.closest('.picker-item');
      if (item) finish(item.dataset.id);
    });
    scrim.addEventListener('mousedown', (e) => {
      if (e.target === scrim) finish(null);
    });
    // Close the picker when its tab goes away.
    const tab = ctx.tabs.byWebContents(req.tabId);
    if (tab) {
      stop = (closed, what) => {
        if (closed === tab && what === 'closed') finish(null);
      };
      ctx.tabs.on(stop);
    }
    render();
  }
}

