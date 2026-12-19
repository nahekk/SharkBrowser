// Downloads button, bubble and animations in the toolbar.
import { ctx } from './ctx.js';
import { icon } from '/shared/icons.js';
import { t, dateLocale } from '/shared/i18n.js';
import { esc, formatBytes, formatDuration } from '/shared/util.js';

const $ = (id) => document.getElementById(id);
const RING = 2 * Math.PI * 15.5;

const KINDS = [
  ['pdf', /^pdf$/],
  ['image', /^(png|jpe?g|gif|webp|avif|bmp|svg|heic|ico|tiff?)$/],
  ['video', /^(mp4|mkv|webm|mov|avi|wmv|m4v)$/],
  ['audio', /^(mp3|wav|flac|ogg|m4a|aac|opus)$/],
  ['archive', /^(zip|rar|7z|tar|gz|bz2|xz|tgz|zst)$/],
  ['app', /^(exe|msi|dmg|pkg|appimage|deb|rpm|apk|msix)$/],
  ['doc', /^(docx?|odt|rtf|txt|md|pages|xlsx?|ods|csv|pptx?|odp|key|epub)$/],
  ['code', /^(js|ts|json|py|html?|css|xml|ya?ml|sh|ps1|c|cpp|h|rs|go|java|kt|rb|php)$/],
];

export function fileKind(filename) {
  const ext = (String(filename).split('.').pop() || '').toLowerCase();
  for (const [kind, re] of KINDS) if (re.test(ext)) return kind;
  return 'file';
}

function fileTile(d, big = false) {
  const ext = (d.filename.includes('.') ? d.filename.split('.').pop() : '').slice(0, 4);
  return `<div class="dl-ext${big ? ' big' : ''}" data-kind="${fileKind(d.filename)}"><span>${esc(ext || '?')}</span></div>`;
}

export class DownloadsUI {
  constructor() {
    this.btn = $('btn-downloads');
    this.samples = new Map(); // id -> [{ t, bytes }]
    this.autoTimer = null;
    this.autoOpened = false;
    this.flashed = new Set();
    this.btn.insertAdjacentHTML('afterbegin', `<span class="dl-glyph">${icon('download')}</span>`);
    this.btn.addEventListener('click', () => this.open());
    this.render();
  }

  get list() {
    return ctx.downloads || [];
  }

  onUpdate(list) {
    ctx.downloads = list;
    const now = Date.now();
    for (const d of list) {
      if (d.state !== 'progressing') {
        this.samples.delete(d.id);
        continue;
      }
      const arr = this.samples.get(d.id) || [];
      if (!arr.length || arr[arr.length - 1].bytes !== d.receivedBytes) arr.push({ t: now, bytes: d.receivedBytes });
      while (arr.length > 2 && now - arr[0].t > 4000) arr.shift();
      this.samples.set(d.id, arr);
    }
    this.render();
    if (ctx.ui.popup?.id === 'downloads-popup') this.fill(ctx.ui.popup);
  }

  speed(d) {
    const arr = this.samples.get(d.id);
    if (!arr || arr.length < 2) return 0;
    const a = arr[0];
    const b = arr[arr.length - 1];
    const dt = (b.t - a.t) / 1000;
    return dt > 0.4 ? (b.bytes - a.bytes) / dt : 0;
  }

  render() {
    const btn = this.btn;
    btn.hidden = ctx.settings?.toolbar?.downloads === false;
    const active = this.list.filter((d) => d.state === 'progressing');
    btn.classList.toggle('downloading', active.length > 0);
    btn.classList.toggle('paused', active.length > 0 && active.every((d) => d.paused));
    const total = active.reduce((s, d) => s + (d.totalBytes || 0), 0);
    const done = active.reduce((s, d) => s + (d.receivedBytes || 0), 0);
    const pct = total ? done / total : 0.1;
    btn.querySelector('.ring .prog').style.strokeDashoffset = String(RING * (1 - Math.min(1, pct)));
    btn.classList.toggle('indeterminate', active.length > 0 && !total);
    const count = btn.querySelector('.dl-count');
    count.hidden = active.length < 2;
    count.textContent = String(active.length);
    btn.title = !active.length ? t('tooltip.downloads')
      : total ? t('downloads.activeTooltip', { pct: Math.round(pct * 100) }) : t('downloads.downloading');
  }

  /* ---------------- Animations ---------------- */

  /** A file tile flies from the page into the downloads button. */
  onStarted({ id, filename }) {
    ctx.ui.sessionDownloads.add(id);
    if (ctx.settings?.toolbar?.downloads === false) {
      ctx.ui.toast(t('downloads.startedToast', { name: filename }), 'download');
      return;
    }
    this.fly(filename);
    const btn = this.btn;
    btn.classList.remove('receive');
    void btn.offsetWidth;
    btn.classList.add('receive');
    setTimeout(() => btn.classList.remove('receive'), 700);
    // Peek at the new download, unless the user is busy with another popup.
    setTimeout(() => {
      if (!document.hasFocus() || ctx.ui.popup) return;
      this.open({ auto: true });
    }, 520);
  }

  fly(filename) {
    if (document.documentElement.dataset.motion === 'reduced') return;
    const content = $('content').getBoundingClientRect();
    const target = this.btn.getBoundingClientRect();
    const el = document.createElement('div');
    el.className = 'dl-fly';
    el.innerHTML = fileTile({ filename }, true);
    document.body.appendChild(el);
    const sx = content.left + content.width / 2 - 22;
    const sy = content.top + content.height * 0.42;
    const ex = target.left + target.width / 2 - 22;
    const ey = target.top + target.height / 2 - 26;
    const mx = (sx + ex) / 2 + 40;
    const my = Math.min(sy, ey) - 60;
    const anim = el.animate([
      { transform: `translate(${sx}px, ${sy + 30}px) scale(0.6)`, opacity: 0 },
      { transform: `translate(${sx}px, ${sy}px) scale(1.15)`, opacity: 1, offset: 0.22 },
      { transform: `translate(${mx}px, ${my}px) scale(0.85) rotate(-8deg)`, opacity: 1, offset: 0.62 },
      { transform: `translate(${ex}px, ${ey}px) scale(0.25) rotate(0deg)`, opacity: 0.2 },
    ], { duration: 820, easing: 'cubic-bezier(.45,.05,.3,1)' });
    anim.onfinish = () => el.remove();
    anim.oncancel = () => el.remove();
  }

  onDone({ id, filename }) {
    ctx.ui.sessionDownloads.add(id);
    const btn = this.btn;
    btn.classList.remove('done');
    void btn.offsetWidth;
    btn.classList.add('done');
    setTimeout(() => btn.classList.remove('done'), 1600);
    if (ctx.ui.popup?.id === 'downloads-popup') return;
    ctx.ui.toast(t('downloads.doneToast', { name: filename }), 'check', { label: t('downloads.open'), run: () => ctx.api.invoke('downloads:open', id) });
  }

  /* ---------------- Bubble ---------------- */

  open({ auto = false } = {}) {
    if (auto && ctx.ui.popup) return;
    const el = ctx.ui.openPopup('downloads-popup', this.btn, '', { width: 380 });
    if (!el) return;
    el.classList.add('opening');
    this.fill(el);
    setTimeout(() => el.classList.remove('opening'), 600);
    el.addEventListener('click', (e) => this.onClick(e));
    // Finished files can be dragged straight onto a page or into another app.
    el.addEventListener('pointerdown', (e) => {
      const row = e.target.closest('.dl-item[draggable="true"]');
      if (row && e.button === 0) ctx.api.invoke('downloads:prepareDrag', row.dataset.id);
    });
    el.addEventListener('dragstart', (e) => {
      const row = e.target.closest?.('.dl-item[draggable="true"]');
      e.preventDefault(); // the system takes over from here
      if (!row) return;
      row.classList.add('dragging');
      ctx.api.invoke('downloads:drag', row.dataset.id).then((res) => {
        row.classList.remove('dragging');
        if (res === 'missing') ctx.ui.toast(t('downloads.missing'), 'warning');
      }).catch(() => row.classList.remove('dragging'));
      // Get out of the way, so the page underneath can take the file.
      setTimeout(() => {
        if (ctx.ui.popup === el) ctx.ui.closePopups();
      }, 350);
    });
    clearTimeout(this.autoTimer);
    if (auto) {
      el.classList.add('peek');
      const arm = () => {
        clearTimeout(this.autoTimer);
        this.autoTimer = setTimeout(() => {
          if (ctx.ui.popup === el && !el.matches(':hover')) ctx.ui.closePopups();
        }, 4200);
      };
      el.addEventListener('mouseleave', arm);
      el.addEventListener('mouseenter', () => clearTimeout(this.autoTimer));
      arm();
    }
  }

  fill(el) {
    const items = this.list.slice(0, 8);
    const scroll = el.querySelector('.dl-list')?.scrollTop || 0;
    if (el.querySelector('.dl-item.dragging')) return; // keep the row that is being dragged
    el.innerHTML = `
      <div class="dl-head">
        <span class="dl-title">${esc(t('downloads.title'))}</span>
        <button class="icon-btn small" data-act="folder" title="${esc(t('downloads.openFolder'))}">${icon('folder')}</button>
        <button class="icon-btn small" data-act="all" title="${esc(t('downloads.showAll'))}">${icon('external')}</button>
      </div>
      ${items.length ? `<div class="dl-list">${items.map((d, i) => this.row(d, i)).join('')}</div>` : `
      <div class="dl-empty">
        <div class="dl-empty-art">${icon('download')}</div>
        <div class="dl-empty-title">${esc(t('downloads.empty'))}</div>
        <div class="dl-empty-text">${esc(t('downloads.emptyHint'))}</div>
      </div>`}
      ${items.some((d) => d.state === 'completed') ? `<div class="dl-hint">${icon('drag')}<span>${esc(t('downloads.dragHint'))}</span></div>` : ''}
      ${this.list.length > items.length ? `<button class="dl-more" data-act="all">${esc(t('downloads.showAllCount', { n: this.list.length }))}</button>` : ''}`;
    const list = el.querySelector('.dl-list');
    if (list) list.scrollTop = scroll;
  }

  row(d, i) {
    let meta;
    let actions = '';
    let bar = '';
    const pct = d.totalBytes ? Math.min(100, Math.round((d.receivedBytes / d.totalBytes) * 100)) : 0;
    if (d.state === 'progressing') {
      const speed = this.speed(d);
      const parts = [d.totalBytes ? t('downloads.progress', { got: formatBytes(d.receivedBytes), total: formatBytes(d.totalBytes) }) : formatBytes(d.receivedBytes)];
      if (d.paused) parts.unshift(t('downloads.paused'));
      else if (speed > 0) {
        parts.push(`${formatBytes(speed)}/s`);
        if (d.totalBytes) parts.push(t('downloads.left', { time: formatDuration(((d.totalBytes - d.receivedBytes) / speed) * 1000) }));
      } else parts.push(t('downloads.starting'));
      meta = parts.join(' · ');
      actions = `<button class="icon-btn small" data-act="${d.paused ? 'resume' : 'pause'}" title="${esc(t(d.paused ? 'downloads.resume' : 'downloads.pause'))}">${icon(d.paused ? 'play' : 'pause')}</button>
        <button class="icon-btn small" data-act="cancel" title="${esc(t('common.cancel'))}">${icon('close')}</button>`;
      // --t keeps the shimmer running smoothly although the row is re-rendered on every update.
      bar = `<div class="dl-bar${d.totalBytes ? '' : ' indeterminate'}${d.paused ? ' paused' : ''}" style="--t:${Date.now() % 1400}"><div style="width:${d.totalBytes ? pct : 30}%"></div></div>`;
    } else if (d.state === 'completed') {
      meta = `${formatBytes(d.totalBytes || d.receivedBytes)} · ${this.ago(d.endTime || d.startTime)}`;
      actions = `<button class="icon-btn small" data-act="show" title="${esc(t('downloads.showInFolder'))}">${icon('folder')}</button>`;
    } else {
      meta = t(d.state === 'cancelled' ? 'downloads.cancelled' : 'downloads.failed');
      actions = /^https?:/i.test(d.url || '') ? `<button class="icon-btn small" data-act="retry" title="${esc(t('common.retry'))}">${icon('reload')}</button>` : '';
    }
    const fresh = d.state === 'completed' && Date.now() - (d.endTime || 0) < 4000 && !this.flashed.has(d.id);
    if (fresh) setTimeout(() => this.flashed.add(d.id), 0);
    return `<div class="dl-item state-${esc(d.state)}${fresh ? ' fresh' : ''}" data-id="${esc(d.id)}" style="--i:${i}"${d.state === 'completed' ? ' draggable="true"' : ''}>
      <div class="dl-tile" ${d.state === 'completed' ? 'data-act="open"' : ''}>${fileTile(d)}${d.state === 'completed' ? `<span class="dl-check">${icon('check')}</span>` : ''}</div>
      <div class="dl-body" ${d.state === 'completed' ? `data-act="open" title="${esc(t('downloads.open'))}"` : ''}>
        <div class="dl-name">${esc(d.filename)}</div>
        <div class="dl-meta">${esc(meta)}</div>${bar}
      </div>
      <div class="dl-actions">${actions}</div>
    </div>`;
  }

  ago(time) {
    const diff = Date.now() - (time || Date.now());
    const rtf = new Intl.RelativeTimeFormat(dateLocale(), { numeric: 'auto' });
    if (diff < 60e3) return t('downloads.justNow');
    if (diff < 3600e3) return rtf.format(-Math.round(diff / 60e3), 'minute');
    if (diff < 86400e3) return rtf.format(-Math.round(diff / 3600e3), 'hour');
    return new Date(time).toLocaleDateString(dateLocale(), { day: 'numeric', month: 'short' });
  }

  onClick(e) {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    const row = btn.closest('[data-id]');
    const id = row?.dataset.id;
    const d = this.list.find((x) => x.id === id);
    if (act === 'all') {
      ctx.ui.closePopups();
      ctx.ui.openInternal('shark://downloads/');
      return;
    }
    if (act === 'folder') ctx.api.invoke('downloads:openFolder');
    if (act === 'open') {
      ctx.api.invoke('downloads:open', id).then((res) => {
        if (res === 'missing') ctx.ui.toast(t('downloads.missing'), 'warning');
      });
      ctx.ui.closePopups();
    }
    if (act === 'show') ctx.api.invoke('downloads:show', id);
    if (act === 'retry' && d) ctx.api.invoke('downloads:retry', d.url);
    if (act === 'pause' || act === 'resume' || act === 'cancel') ctx.api.invoke('downloads:control', id, act);
  }
}
