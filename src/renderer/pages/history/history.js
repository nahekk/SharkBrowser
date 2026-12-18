import { t, dateLocale } from '/shared/i18n.js';
import { icon } from '/shared/icons.js';
import { esc, hostOf, letterTile, debounce, dayLabel } from '/shared/util.js';
import { api, initPage, revealPage, renderLibrarySidebar, toast, checklistDialog } from '/shared/page.js';

const $ = (id) => document.getElementById(id);
const PAGE = 150;
let entries = [];
let icons = {};
let query = '';
let done = false;
let loading = false;
const selected = new Set();

const locale = () => dateLocale();

async function load(reset = false) {
  if (loading) return;
  loading = true;
  if (reset) {
    entries = [];
    done = false;
  }
  const before = entries.length ? entries[entries.length - 1].time : Infinity;
  const batch = await api.invoke('history:search', { query, before, limit: PAGE });
  done = batch.length < PAGE;
  entries.push(...batch);
  const missing = [...new Set(batch.map((e) => e.url))].filter((u) => !(u in icons));
  if (missing.length) Object.assign(icons, await api.invoke('favicons:get', missing.slice(0, 100)).catch(() => ({})));
  loading = false;
  render();
}

function render() {
  const list = $('list');
  if (!entries.length) {
    list.innerHTML = '';
    $('empty').hidden = false;
    $('empty-title').textContent = query ? t('history.noResults') : t('history.empty');
    $('empty-text').textContent = query ? '' : t('history.emptyText');
    $('more').hidden = true;
    return;
  }
  $('empty').hidden = true;
  let html = '';
  let currentDay = '';
  let open = false;
  for (const e of entries) {
    const d = new Date(e.time);
    const day = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    if (day !== currentDay) {
      if (open) html += '</div>';
      html += `<div class="group-title">${esc(dayLabel(e.time, locale()))}</div><div class="card">`;
      open = true;
      currentDay = day;
    }
    const host = hostOf(e.url);
    const fav = icons[e.url] ? `<img src="${esc(icons[e.url])}" alt="">` : letterTile(host);
    html += `<a class="item${selected.has(e.id) ? ' selected' : ''}" href="${esc(e.url)}" data-id="${esc(e.id)}" title="${esc(e.url)}">
      <input type="checkbox" ${selected.has(e.id) ? 'checked' : ''} aria-label="${esc(t('history.select'))}">
      <span class="time">${esc(d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }))}</span>
      <span class="fav">${fav}</span>
      <span class="main-text"><span class="title">${esc(e.title || e.url)}</span><span class="host">${esc(host)}</span></span>
      <span class="actions">
        <button class="icon-btn" data-act="more-site" title="${esc(t('history.moreFromSite'))}">${icon('search')}</button>
        <button class="icon-btn danger" data-act="remove" title="${esc(t('common.remove'))}">${icon('trash')}</button>
      </span>
    </a>`;
  }
  if (open) html += '</div>';
  list.innerHTML = html;
  $('more').hidden = done;
  updateSelectionUI();
}

function updateSelectionUI() {
  const n = selected.size;
  $('selection-info').hidden = !n;
  $('delete-selected').hidden = !n;
  $('cancel-selection').hidden = !n;
  $('selection-info').textContent = t('history.selected', { n });
}

async function removeIds(ids) {
  await api.invoke('history:remove', ids);
  const set = new Set(ids);
  entries = entries.filter((e) => !set.has(e.id));
  for (const id of ids) selected.delete(id);
  render();
}

function setup() {
  $('list').addEventListener('click', (e) => {
    const item = e.target.closest('.item');
    if (!item) return;
    const id = item.dataset.id;
    const entry = entries.find((x) => x.id === id);
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (e.target.matches('input[type="checkbox"]')) {
      e.preventDefault();
      setTimeout(() => {
        if (selected.has(id)) selected.delete(id);
        else selected.add(id);
        item.classList.toggle('selected', selected.has(id));
        item.querySelector('input').checked = selected.has(id);
        updateSelectionUI();
      });
      return;
    }
    if (act === 'remove') {
      e.preventDefault();
      removeIds([id]);
    } else if (act === 'more-site') {
      e.preventDefault();
      $('filter').value = hostOf(entry.url);
      query = $('filter').value;
      load(true);
    } else if (selected.size) {
      e.preventDefault();
      item.querySelector('input').click();
    }
  });
  $('filter').addEventListener('input', debounce(() => {
    query = $('filter').value.trim();
    load(true);
  }, 160));
  $('more').querySelector('button').addEventListener('click', () => load());
  $('delete-selected').addEventListener('click', () => removeIds([...selected]));
  $('cancel-selection').addEventListener('click', () => {
    selected.clear();
    render();
  });
  $('clear-btn').addEventListener('click', async () => {
    const ranges = [['hour', t('settings.range.hour')], ['day', t('settings.range.day')], ['week', t('settings.range.week')], ['month', t('settings.range.month')], ['all', t('settings.range.all')]];
    const result = await checklistDialog({
      title: t('settings.clearData'),
      extra: `<label class="field"><span>${esc(t('settings.range'))}</span><select class="input" name="range">${ranges.map(([v, l]) => `<option value="${v}"${v === 'hour' ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`,
      options: [
        { name: 'history', label: t('settings.clear.history'), checked: true },
        { name: 'cookies', label: t('settings.clear.cookies'), hint: t('settings.clear.cookiesHint'), checked: false },
        { name: 'cache', label: t('settings.clear.cache'), checked: false },
      ],
      submit: t('settings.clearNow'),
      danger: true,
    });
    if (!result) return;
    const span = { hour: 3600e3, day: 86400e3, week: 7 * 86400e3, month: 30 * 86400e3, all: 0 }[result.range] || 0;
    await api.invoke('browsingData:clear', { ...result, since: span ? Date.now() - span : 0 });
    toast(t('settings.cleared'));
    load(true);
  });
  // Infinite scroll
  window.addEventListener('scroll', debounce(() => {
    if (!done && !loading && window.innerHeight + window.scrollY > document.body.scrollHeight - 600) load();
  }, 100));
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      $('filter').focus();
    }
    if (e.key === 'Delete' && selected.size && document.activeElement !== $('filter')) removeIds([...selected]);
  });
}

async function init() {
  await initPage();
  renderLibrarySidebar($('side'), 'history');
  setup();
  await load(true);
  revealPage();
}

init().catch((err) => {
  console.error(err);
  document.body.classList.remove('loading');
});
