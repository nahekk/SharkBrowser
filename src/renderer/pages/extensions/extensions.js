// shark://extensions: installed extensions, from the Chrome Web Store.
import { t, tn } from '/shared/i18n.js';
import { icon } from '/shared/icons.js';
import { esc, debounce } from '/shared/util.js';
import { api, initPage, revealPage, renderLibrarySidebar, toast } from '/shared/page.js';

const $ = (id) => document.getElementById(id);
let items = [];
let query = '';
let firstRender = true;

function card(e, i) {
  const img = e.icon ? `<img src="${esc(e.icon)}" alt="">` : icon('puzzle');
  return `<article class="ext${e.enabled ? '' : ' off'}" data-id="${esc(e.id)}" style="--i:${firstRender ? Math.min(i, 12) : 0}">
    <div class="ext-top">
      <div class="ext-icon">${img}</div>
      <div class="ext-text">
        <div class="ext-name">${esc(e.name)}<span class="ext-ver">${esc(e.version || '')}</span></div>
        <div class="ext-desc">${esc(e.description || '')}</div>
      </div>
      <span class="switch" title="${esc(t(e.enabled ? 'extpage.disable' : 'extpage.enable'))}"><input type="checkbox" data-act="toggle"${e.enabled ? ' checked' : ''}></span>
    </div>
    <div class="ext-foot">
      <button class="btn ghost" data-act="details">${esc(t('extpage.details'))}</button>
      ${e.optionsUrl ? `<button class="btn ghost" data-act="options"${e.enabled ? '' : ' disabled'}>${esc(t('ext.options'))}</button>` : ''}
      <span class="grow"></span>
      ${e.hasAction ? `<button class="icon-btn pin${e.pinned ? ' on' : ''}" data-act="pin" title="${esc(t(e.pinned ? 'ext.unpin' : 'ext.pin'))}"${e.enabled ? '' : ' disabled'}>${icon('pin')}</button>` : ''}
      <button class="btn ghost danger" data-act="remove">${esc(t('common.remove'))}</button>
    </div>
  </article>`;
}

function render() {
  const q = query.toLowerCase();
  const list = q ? items.filter((e) => `${e.name} ${e.description}`.toLowerCase().includes(q)) : items;
  $('count').textContent = items.length ? tn('extpage.count', items.length) : '';
  if (!list.length) {
    $('list').innerHTML = '';
    $('empty').hidden = false;
    $('empty-title').textContent = q ? t('extpage.noResults') : t('ext.emptyTitle');
    $('empty-text').textContent = q ? '' : t('ext.emptyText');
    return;
  }
  $('empty').hidden = true;
  $('list').innerHTML = list.map(card).join('');
  firstRender = false;
}

function setup() {
  $('filter').addEventListener('input', debounce((e) => {
    query = e.target.value.trim();
    render();
  }, 100));
  $('open-store').addEventListener('click', () => api.invoke('app:openStore'));
  $('check-updates').addEventListener('click', async () => {
    const btn = $('check-updates');
    btn.disabled = true;
    btn.classList.add('spin');
    const ok = await api.invoke('ext:checkUpdates').catch(() => false);
    btn.disabled = false;
    btn.classList.remove('spin');
    toast(t(ok ? 'extpage.updatesChecked' : 'extpage.updatesFailed'));
  });
  $('auto-update').addEventListener('change', (e) => api.invoke('ext:setAutoUpdate', e.target.checked));
  $('list').addEventListener('change', async (e) => {
    if (e.target.dataset.act !== 'toggle') return;
    const el = e.target.closest('[data-id]');
    el.classList.toggle('off', !e.target.checked);
    await api.invoke('ext:setEnabled', el.dataset.id, e.target.checked);
  });
  $('list').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || b.dataset.act === 'toggle') return;
    const el = b.closest('[data-id]');
    const ext = items.find((x) => x.id === el.dataset.id);
    if (!ext) return;
    if (b.dataset.act === 'details') location.href = ext.homepage;
    if (b.dataset.act === 'options' && ext.optionsUrl) location.href = ext.optionsUrl;
    if (b.dataset.act === 'pin') api.invoke('ext:pin', ext.id, !ext.pinned);
    if (b.dataset.act === 'remove') {
      const removed = await api.invoke('ext:remove', ext.id).catch(() => false);
      if (removed) {
        el.classList.add('removing');
        toast(t('extpage.removed', { name: ext.name }));
      }
    }
  });
  api.on('ext:changed', (list) => {
    items = list;
    render();
  });
}

async function init() {
  await initPage();
  renderLibrarySidebar($('side'), 'extensions');
  setup();
  const [list, prefs] = await Promise.all([api.invoke('ext:list'), api.invoke('ext:settings').catch(() => ({ autoUpdate: true }))]);
  items = list;
  $('auto-update').checked = prefs.autoUpdate !== false;
  render();
  revealPage();
}

init().catch((err) => {
  console.error(err);
  document.body.classList.remove('loading');
});
