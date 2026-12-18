import { t } from '/shared/i18n.js';
import { icon } from '/shared/icons.js';
import { esc, hostOf, letterTile, debounce } from '/shared/util.js';
import { api, initPage, revealPage, renderLibrarySidebar, toast, formDialog } from '/shared/page.js';

const $ = (id) => document.getElementById(id);
let items = [];
let icons = {};
let folder = 'bar';
let query = '';

async function load() {
  items = await api.invoke('bookmarks:list');
  const missing = items.map((b) => b.url).filter((u) => !(u in icons));
  if (missing.length) Object.assign(icons, await api.invoke('favicons:get', missing.slice(0, 100)).catch(() => ({})));
  render();
}

function visible() {
  const q = query.toLowerCase();
  if (q) return items.filter((b) => `${b.title} ${b.url} ${b.group || ''}`.toLowerCase().includes(q));
  return items.filter((b) => b.folder === folder);
}

function render() {
  $('n-bar').textContent = items.filter((b) => b.folder === 'bar').length;
  $('n-other').textContent = items.filter((b) => b.folder === 'other').length;
  $('folders').style.opacity = query ? '0.5' : '';
  const list = visible();
  if (!list.length) {
    $('list').innerHTML = '';
    $('empty').hidden = false;
    $('empty-title').textContent = query ? t('bookmarks.noResults') : t('bookmarks.empty');
    $('empty-text').textContent = query ? '' : t('bookmarks.emptyText');
    return;
  }
  $('empty').hidden = true;
  let html = '';
  let group = null;
  let open = false;
  for (const b of list) {
    const g = query ? '' : (b.group || '');
    if (g !== group) {
      if (open) html += '</div>';
      html += `${g ? `<div class="group-title">${icon('folder', 'icon icon-s')} ${esc(g)}</div>` : (open ? '<div style="height:14px"></div>' : '')}<div class="card">`;
      open = true;
      group = g;
    }
    const host = hostOf(b.url);
    const fav = icons[b.url] ? `<img src="${esc(icons[b.url])}" alt="">` : letterTile(host || b.title);
    html += `<a class="item" href="${esc(b.url)}" data-id="${esc(b.id)}" draggable="${query ? 'false' : 'true'}" title="${esc(b.url)}">
      <span class="grip">${icon('menu', 'icon icon-s')}</span>
      <span class="fav">${fav}</span>
      <span class="main-text"><span class="title">${esc(b.title || b.url)}</span><span class="url">${esc(host || b.url)}</span></span>
      <span class="actions">
        <button class="icon-btn" data-act="edit" title="${esc(t('common.edit'))}">${icon('edit')}</button>
        <button class="icon-btn" data-act="move" title="${esc(b.folder === 'bar' ? t('bookmarks.moveOther') : t('bookmarks.moveBar'))}">${icon(b.folder === 'bar' ? 'folder' : 'star')}</button>
        <button class="icon-btn danger" data-act="remove" title="${esc(t('common.remove'))}">${icon('trash')}</button>
      </span>
    </a>`;
  }
  if (open) html += '</div>';
  $('list').innerHTML = html;
}

function normalizeUrl(value) {
  let url = value.trim();
  if (!url) return null;
  if (!/^(https?|file|shark):/i.test(url)) url = `https://${url}`;
  try {
    new URL(url);
    return url;
  } catch {
    return null;
  }
}

async function editDialog(b = null) {
  const result = await formDialog({
    title: b ? t('bookmarks.edit') : t('bookmarks.addTitle'),
    fields: [
      { name: 'title', label: t('ntp.pinName'), value: b?.title || '' },
      { name: 'url', label: t('ntp.pinUrl'), value: b?.url || '', placeholder: 'https://' },
      { name: 'folder', label: t('bookmarks.folder'), type: 'select', value: b?.folder || folder, options: [['bar', t('bookmarks.bar')], ['other', t('bookmarks.other')]] },
    ],
    validate: ({ url }) => (normalizeUrl(url) ? null : t('ntp.invalidUrl')),
  });
  if (!result) return;
  const url = normalizeUrl(result.url);
  const title = result.title.trim() || hostOf(url) || url;
  if (b) await api.invoke('bookmarks:update', b.id, { title, url, folder: result.folder });
  else await api.invoke('bookmarks:add', { title, url, folder: result.folder });
  await load();
}

function setup() {
  $('folders').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-folder]');
    if (!btn) return;
    folder = btn.dataset.folder;
    if (query) {
      query = '';
      $('filter').value = '';
    }
    for (const b of $('folders').querySelectorAll('[data-folder]')) b.classList.toggle('on', b === btn);
    render();
  });
  $('filter').addEventListener('input', debounce(() => {
    query = $('filter').value.trim();
    render();
  }, 120));

  $('list').addEventListener('click', async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    e.preventDefault();
    const id = e.target.closest('.item').dataset.id;
    const index = items.findIndex((b) => b.id === id);
    const b = items[index];
    if (act === 'edit') editDialog(b);
    if (act === 'move') {
      await api.invoke('bookmarks:update', id, { folder: b.folder === 'bar' ? 'other' : 'bar' });
      await load();
    }
    if (act === 'remove') {
      await api.invoke('bookmarks:remove', id);
      await load();
      toast(t('bookmarks.removed'), {
        action: t('common.undo'),
        onAction: async () => {
          const restored = await api.invoke('bookmarks:add', { url: b.url, title: b.title, folder: b.folder });
          if (restored?.id) await api.invoke('bookmarks:move', restored.id, index);
          await load();
        },
      });
    }
  });

  // Drag to reorder
  let dragId = null;
  const list = $('list');
  const clear = () => {
    for (const el of list.querySelectorAll('.drop-before, .drop-after, .dragging')) el.classList.remove('drop-before', 'drop-after', 'dragging');
  };
  list.addEventListener('dragstart', (e) => {
    const item = e.target.closest('.item');
    if (!item) return;
    dragId = item.dataset.id;
    item.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/uri-list', item.href);
  });
  list.addEventListener('dragover', (e) => {
    const item = e.target.closest('.item');
    if (!dragId || !item || item.dataset.id === dragId) return;
    e.preventDefault();
    const from = items.findIndex((b) => b.id === dragId);
    const to = items.findIndex((b) => b.id === item.dataset.id);
    for (const el of list.querySelectorAll('.drop-before, .drop-after')) el.classList.remove('drop-before', 'drop-after');
    item.classList.add(from < to ? 'drop-after' : 'drop-before');
  });
  list.addEventListener('dragend', () => {
    dragId = null;
    clear();
  });
  list.addEventListener('drop', async (e) => {
    const item = e.target.closest('.item');
    if (!dragId || !item) return;
    e.preventDefault();
    const target = items.find((b) => b.id === item.dataset.id);
    const to = items.indexOf(target);
    const moving = dragId;
    dragId = null;
    clear();
    if (target && target.id !== moving) {
      await api.invoke('bookmarks:move', moving, to);
      await load();
    }
  });

  $('add-btn').addEventListener('click', () => editDialog());
  $('import-btn').addEventListener('click', importFlow);
  $('export-btn').addEventListener('click', async () => {
    if (await api.invoke('bookmarks:export')) toast(t('bookmarks.exported'));
  });
  api.on('bookmarks:changed', () => load());
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      $('filter').focus();
    }
  });
}

async function importFlow() {
  const sources = await api.invoke('bookmarks:importSources').catch(() => []);
  const names = { brave: 'Brave', chrome: 'Google Chrome', edge: 'Microsoft Edge', vivaldi: 'Vivaldi', opera: 'Opera' };
  const options = [...sources.map((s) => [s, names[s] || s]), ['html', t('settings.importHtml')]];
  const result = await formDialog({
    title: t('settings.import'),
    text: esc(t('settings.importDialog')),
    fields: [{ name: 'source', label: t('settings.importFrom'), type: 'select', options, value: options[0][0] }],
    submit: t('settings.importBtn'),
  });
  if (!result) return;
  const added = result.source === 'html'
    ? await api.invoke('bookmarks:importFile')
    : await api.invoke('bookmarks:importBrowser', result.source);
  if (added === null || added === undefined) return;
  toast(t('settings.imported', { n: added }));
  await load();
}

async function init() {
  await initPage();
  renderLibrarySidebar($('side'), 'bookmarks');
  setup();
  await load();
  revealPage();
}

init().catch((err) => {
  console.error(err);
  document.body.classList.remove('loading');
});
