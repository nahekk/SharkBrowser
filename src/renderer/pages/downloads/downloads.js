import { t, dateLocale } from '/shared/i18n.js';
import { icon } from '/shared/icons.js';
import { esc, hostOf, formatBytes, debounce, dayLabel } from '/shared/util.js';
import { api, initPage, revealPage, renderLibrarySidebar, toast } from '/shared/page.js';

const $ = (id) => document.getElementById(id);
let items = [];
let query = '';
const speeds = new Map(); // id -> { bytes, time, rate }

function extOf(name) {
  const m = /\.([a-z0-9]{1,6})$/i.exec(name || '');
  return m ? m[1] : '';
}

function trackSpeed(d) {
  const now = performance.now();
  const prev = speeds.get(d.id);
  if (!prev) {
    speeds.set(d.id, { bytes: d.receivedBytes, time: now, rate: 0 });
    return 0;
  }
  const dt = (now - prev.time) / 1000;
  if (dt >= 0.5) {
    const inst = Math.max(0, (d.receivedBytes - prev.bytes) / dt);
    prev.rate = prev.rate ? prev.rate * 0.6 + inst * 0.4 : inst;
    prev.bytes = d.receivedBytes;
    prev.time = now;
  }
  return prev.rate;
}

/** HTML-safe status line for a download. */
function metaFor(d) {
  if (d.state === 'progressing') {
    const rate = trackSpeed(d);
    const total = d.totalBytes > 0 ? ` / ${formatBytes(d.totalBytes)}` : '';
    if (d.paused) return esc(`${t('downloads.paused')} · ${formatBytes(d.receivedBytes)}${total}`);
    const left = rate > 0 && d.totalBytes > 0 ? ` · ${t('downloads.left', { time: fmtLeft((d.totalBytes - d.receivedBytes) / rate) })}` : '';
    return esc(`${formatBytes(d.receivedBytes)}${total}${rate > 0 ? ` · ${formatBytes(rate)}/s` : ''}${left}`);
  }
  if (d.state === 'completed') return esc(`${formatBytes(d.totalBytes || d.receivedBytes)} · ${hostOf(d.url)}`);
  if (d.state === 'cancelled') return esc(t('downloads.cancelled'));
  return `<span class="err">${esc(t('downloads.failed'))}</span> · ${esc(hostOf(d.url))}`;
}

function fmtLeft(seconds) {
  if (!Number.isFinite(seconds)) return '…';
  if (seconds < 60) return t('unit.seconds', { n: Math.max(1, Math.round(seconds)) });
  if (seconds < 3600) return t('unit.minutes', { n: Math.round(seconds / 60) });
  return t('unit.hours', { n: (seconds / 3600).toFixed(1) });
}

function render() {
  const q = query.toLowerCase();
  const list = q ? items.filter((d) => `${d.filename} ${d.url}`.toLowerCase().includes(q)) : items;
  if (!list.length) {
    $('list').innerHTML = '';
    $('empty').hidden = false;
    $('empty-title').textContent = q ? t('downloads.noResults') : t('downloads.empty');
    $('empty-text').textContent = q ? '' : t('downloads.emptyText');
    return;
  }
  $('empty').hidden = true;
  const locale = dateLocale();
  let html = '';
  let day = '';
  let open = false;
  for (const d of list) {
    const d0 = new Date(d.startTime);
    const key = `${d0.getFullYear()}-${d0.getMonth()}-${d0.getDate()}`;
    if (key !== day) {
      if (open) html += '</div>';
      html += `<div class="group-title">${esc(dayLabel(d.startTime, locale))}</div><div class="card">`;
      open = true;
      day = key;
    }
    const cls = d.state === 'completed' ? 'done' : d.state === 'progressing' ? 'active' : d.state === 'cancelled' ? 'cancelled' : 'failed';
    const pct = d.totalBytes > 0 ? Math.min(100, (d.receivedBytes / d.totalBytes) * 100) : 0;
    const ext = extOf(d.filename);
    let ctl = '';
    if (d.state === 'progressing') {
      ctl = `<button class="icon-btn" data-act="${d.paused ? 'resume' : 'pause'}" title="${esc(t(d.paused ? 'downloads.resume' : 'downloads.pause'))}">${icon(d.paused ? 'play' : 'pause')}</button>
             <button class="icon-btn danger" data-act="cancel" title="${esc(t('downloads.cancel'))}">${icon('close')}</button>`;
    } else if (d.state === 'completed') {
      ctl = `<button class="icon-btn" data-act="show" title="${esc(t('downloads.showInFolder'))}">${icon('folder')}</button>
             <button class="icon-btn" data-act="copy" title="${esc(t('downloads.copyLink'))}">${icon('copy')}</button>
             <button class="icon-btn danger" data-act="remove" title="${esc(t('downloads.removeFromList'))}">${icon('close')}</button>`;
    } else {
      ctl = `<button class="btn" data-act="retry">${icon('reload', 'icon icon-s')}${esc(t('downloads.retry'))}</button>
             <button class="icon-btn danger" data-act="remove" title="${esc(t('downloads.removeFromList'))}">${icon('close')}</button>`;
    }
    html += `<div class="dl ${cls}" data-id="${esc(d.id)}"${d.state === 'completed' ? ` draggable="true" title="${esc(t('downloads.dragHint'))}"` : ''}>
      <div class="ficon">${icon(d.state === 'completed' ? 'check' : d.state === 'progressing' ? 'download' : 'warning')}${ext ? `<span class="ext">${esc(ext)}</span>` : ''}</div>
      <div class="body">
        ${d.state === 'completed' ? `<a class="name" href="#" data-act="open" title="${esc(d.savePath || d.filename)}">${esc(d.filename)}</a>` : `<span class="name" title="${esc(d.filename)}">${esc(d.filename)}</span>`}
        ${d.state === 'progressing' ? `<div class="progress${d.totalBytes > 0 ? '' : ' indeterminate'}"><i style="width:${pct.toFixed(1)}%"></i></div>` : ''}
        <div class="meta">${metaFor(d)}</div>
      </div>
      <div class="ctl">${ctl}</div>
    </div>`;
  }
  if (open) html += '</div>';
  $('list').innerHTML = html;
}

function setup() {
  $('list').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    e.preventDefault();
    const id = btn.closest('.dl').dataset.id;
    const d = items.find((x) => x.id === id);
    if (!d) return;
    switch (btn.dataset.act) {
      case 'open': {
        const res = await api.invoke('downloads:open', id);
        if (res === 'missing') toast(t('downloads.missing'));
        break;
      }
      case 'show': api.invoke('downloads:show', id); break;
      case 'copy':
        await navigator.clipboard.writeText(d.url).catch(() => {});
        toast(t('downloads.linkCopied'));
        break;
      case 'pause':
      case 'resume':
      case 'cancel': api.invoke('downloads:control', id, btn.dataset.act); break;
      case 'remove': api.invoke('downloads:remove', id); break;
      case 'retry':
        await api.invoke('downloads:remove', id);
        api.invoke('downloads:retry', d.url);
        break;
      default:
    }
  });
  $('list').addEventListener('pointerdown', (e) => {
    const row = e.target.closest('.dl[draggable="true"]');
    if (row && e.button === 0) api.invoke('downloads:prepareDrag', row.dataset.id);
  });
  $('list').addEventListener('dragstart', async (e) => {
    const row = e.target.closest?.('.dl');
    e.preventDefault(); // the system drags the file itself, not the link
    if (!row || row.getAttribute('draggable') !== 'true') return;
    const res = await api.invoke('downloads:drag', row.dataset.id);
    if (res === 'missing') toast(t('downloads.missing'));
  });
  $('filter').addEventListener('input', debounce(() => {
    query = $('filter').value.trim();
    render();
  }, 120));
  $('open-folder').addEventListener('click', () => api.invoke('downloads:openFolder'));
  $('clear-all').addEventListener('click', () => api.invoke('downloads:clear'));
  api.on('downloads:update', (list) => {
    items = list;
    render();
  });
}

async function init() {
  await initPage();
  renderLibrarySidebar($('side'), 'downloads');
  setup();
  items = await api.invoke('downloads:list');
  render();
  revealPage();
}

init().catch((err) => {
  console.error(err);
  document.body.classList.remove('loading');
});
