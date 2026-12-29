import { loadLocale, applyI18n, t, dateLocale, formatNumber, compactNumber } from '/shared/i18n.js';
import { applyAppearance } from '/shared/page.js';
import { applyIcons, icon } from '/shared/icons.js';
import { esc, hostOf, formatBytes, formatDuration, letterTile, countUp, debounce } from '/shared/util.js';
import { syncWhatsNew, VERSION } from './whatsnew.js';
import { Wallpapers } from './wallpapers.js';

const api = window.shark;
let settings;
let engines;
let kind = 'normal';
let welcome = null;

/** New users are greeted first; everybody else sees what an update brought. */
async function greet() {
  if (settings.welcomeSeen) {
    welcome?.hideWelcome();
    syncWhatsNew(settings.newTab.whatsNewSeen, (version) => api.invoke('settings:set', 'newTab.whatsNewSeen', version));
    return;
  }
  welcome ??= await import('./welcome.js');
  if (settings.welcomeSeen) return;
  welcome.showWelcome(async () => {
    await api.invoke('settings:set', 'newTab.whatsNewSeen', VERSION); // nothing is new to them
    await api.invoke('settings:set', 'welcomeSeen', true);
  });
}

const $ = (id) => document.getElementById(id);

/* ------------------------------------------------------------------ */
/* Search                                                             */
/* ------------------------------------------------------------------ */

/** Tor windows swap Google (which captchas Tor exits) for DuckDuckGo, like the address bar does. */
function currentEngineId() {
  const id = kind === 'tor' && settings.search.engine === 'google' ? 'duckduckgo' : settings.search.engine;
  return engines[id] && !engines[id].site ? id : 'google';
}

function currentEngine() {
  return engines[currentEngineId()];
}

let engineIcons = {};

function engineIcon(id) {
  const e = engines[id];
  const src = e?.icon || engineIcons[id];
  return src ? `<img src="${esc(src)}" alt="">` : letterTile(hostOf(e?.home || e?.search || '') || e?.name || '?');
}

/** The engine button inside the search box, and its menu. */
function renderEngine() {
  const e = currentEngine();
  const input = $('search-input');
  input.placeholder = t('ntp.searchPlaceholder', { engine: e.name });
  $('engine-btn').innerHTML = `${engineIcon(currentEngineId())}<span>${esc(e.name)}</span>${icon('chevronDown', 'icon chev')}`;
  $('engine-btn').title = t('ntp.changeEngine');
}

function setupEngineMenu() {
  const btn = $('engine-btn');
  const menu = $('engine-menu');
  const selectable = () => Object.entries(engines).filter(([, e]) => !e.site);
  // Custom engines have no bundled icon: use the site's cached favicon when there is one.
  const homes = Object.entries(engines).filter(([, e]) => !e.icon).map(([id, e]) => [id, e.home || e.search]).filter(([, h]) => h);
  if (homes.length) {
    api.invoke('favicons:get', homes.map(([, h]) => h)).then((icons) => {
      engineIcons = {};
      for (const [id, h] of homes) if (icons?.[h]) engineIcons[id] = icons[h];
      renderEngine();
    }).catch(() => {});
  }
  const close = () => {
    if (menu.hidden) return;
    menu.classList.add('closing');
    btn.classList.remove('open');
    setTimeout(() => {
      menu.hidden = true;
      menu.classList.remove('closing');
    }, 120);
  };
  const open = () => {
    const current = currentEngineId();
    menu.innerHTML = selectable().map(([id, e], i) => `
      <button type="button" class="engine-opt${id === current ? ' on' : ''}" data-id="${esc(id)}" role="option" style="--i:${i}">
        ${engineIcon(id)}<span>${esc(e.name)}</span>${e.keyword ? `<kbd>@${esc(e.keyword)}</kbd>` : ''}${id === current ? icon('check', 'icon tick') : ''}
      </button>`).join('') + `<a class="engine-more" href="shark://settings/#search">${icon('settings', 'icon icon-s')}${esc(t('ntp.manageEngines'))}</a>`;
    menu.hidden = false;
    btn.classList.add('open');
  };
  btn.addEventListener('mousedown', (e) => e.preventDefault());
  btn.addEventListener('click', () => (menu.hidden ? open() : close()));
  menu.addEventListener('mousedown', (e) => e.preventDefault());
  menu.addEventListener('click', async (e) => {
    const opt = e.target.closest('[data-id]');
    if (!opt) return;
    close();
    if (opt.dataset.id === settings.search.engine) return;
    await api.invoke('settings:set', 'search.engine', opt.dataset.id).catch(() => {});
    $('search-input').focus();
  });
  document.addEventListener('mousedown', (e) => {
    if (!menu.contains(e.target) && !btn.contains(e.target)) close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
  });
}

function searchURL(q) {
  return currentEngine().search.replace('%s', encodeURIComponent(q));
}

function asURL(text) {
  const v = text.trim();
  if (/^(https?|shark|file):/i.test(v)) return v;
  if (/\s/.test(v)) return null;
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/.*)?$/i.test(v)) return `http://${v}`;
  if (/^([a-z0-9-]+\.)+[a-z]{2,63}(:\d+)?([/?#].*)?$/i.test(v)) return `https://${v}`;
  return null;
}

function setupSearch() {
  const form = $('search');
  const input = $('search-input');
  const box = $('search-sugg');
  let items = [];
  let sel = -1;
  let seq = 0;
  renderEngine();
  setupEngineMenu();

  const close = () => {
    box.hidden = true;
    form.classList.remove('open');
    items = [];
    sel = -1;
  };
  const render = () => {
    if (!items.length) return close();
    box.innerHTML = items.map((s, i) => `<div class="sugg-row${i === sel ? ' sel' : ''}" data-i="${i}">${icon('search')}<span>${esc(s)}</span></div>`).join('');
    box.hidden = false;
    form.classList.add('open');
  };
  const go = (text) => {
    const value = text.trim();
    if (!value) return;
    location.href = asURL(value) || searchURL(value);
  };
  const fetchSugg = debounce(async (q) => {
    const my = ++seq;
    const list = await api.invoke('suggest:query', q, currentEngineId()).catch(() => []);
    if (my !== seq || input.value.trim() !== q) return;
    items = list.slice(0, 6);
    sel = -1;
    render();
  }, 120);

  input.addEventListener('input', () => {
    const q = input.value.trim();
    if (!q) {
      seq++;
      close();
      return;
    }
    fetchSugg(q);
  });
  input.addEventListener('keydown', (e) => {
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && items.length) {
      e.preventDefault();
      sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + items.length + 1) % (items.length + 1);
      if (sel === items.length) sel = -1;
      if (sel >= 0) input.value = items[sel];
      render();
    }
    if (e.key === 'Escape') close();
  });
  input.addEventListener('blur', () => setTimeout(close, 150));
  box.addEventListener('mousedown', (e) => {
    const row = e.target.closest('[data-i]');
    if (row) {
      e.preventDefault();
      go(items[Number(row.dataset.i)]);
    }
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    go(input.value);
  });
}

/* ------------------------------------------------------------------ */
/* Stats                                                              */
/* ------------------------------------------------------------------ */

let lastStats = null;

async function loadStats(first = false) {
  const s = await api.invoke('stats:get').catch(() => null);
  if (!s) return;
  countUp($('st-blocked'), s.blocked, { format: formatNumber, duration: first ? 1200 : 600 });
  $('st-bandwidth').textContent = formatBytes(s.bandwidthBytes);
  $('st-time').textContent = formatDuration(s.timeSavedMs);
  countUp($('st-https'), s.upgrades, { format: compactNumber, duration: first ? 1200 : 600 });
  lastStats = s;
}

/* ------------------------------------------------------------------ */
/* Clock + greeting                                                   */
/* ------------------------------------------------------------------ */

// 12- or 24-hour clock follows the system's regional setting, whatever the UI language.
const HOUR_CYCLE = new Intl.DateTimeFormat(navigator.language, { hour: 'numeric' }).resolvedOptions().hourCycle;

function tickClock() {
  const now = new Date();
  const locale = dateLocale();
  $('time').textContent = now.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit', hourCycle: HOUR_CYCLE });
  $('date').textContent = now.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' });
  const h = now.getHours();
  const key = h < 5 ? 'ntp.greetNight' : h < 12 ? 'ntp.greetMorning' : h < 18 ? 'ntp.greetAfternoon' : h < 22 ? 'ntp.greetEvening' : 'ntp.greetNight';
  renderGreeting(t(key));
}

/** Writes the greeting word by word, so each word can animate in; only when it changes. */
function renderGreeting(text) {
  const el = $('greeting');
  if (el.dataset.text === text) return;
  el.dataset.text = text;
  el.setAttribute('aria-label', text);
  el.innerHTML = text.split(/\s+/).map((w, i) => `<span class="w" style="--i:${i}" aria-hidden="true">${esc(w)}</span>`).join(' ');
}

/* ------------------------------------------------------------------ */
/* Tiles: favorites + most visited                                    */
/* ------------------------------------------------------------------ */

let pins = [];
let topSites = [];
let icons = {};

function tileHtml({ url, title }, type, index) {
  const host = hostOf(url);
  const img = icons[url] ? `<img src="${esc(icons[url])}" alt="">` : letterTile(host || title);
  const actions = type === 'pin'
    ? `<button data-act="edit" title="${esc(t('common.edit'))}">${icon('edit')}</button><button data-act="unpin" title="${esc(t('ntp.unpin'))}">${icon('close')}</button>`
    : `<button data-act="pin" title="${esc(t('ntp.pin'))}">${icon('pin')}</button><button data-act="hide" title="${esc(t('ntp.remove'))}">${icon('close')}</button>`;
  return `<a class="tile" href="${esc(url)}" data-type="${type}" data-index="${index}" ${type === 'pin' ? 'draggable="true"' : 'draggable="false"'} style="animation-delay:${index * 30}ms" title="${esc(`${title}\n${url}`)}">
    <div class="tile-icon">${img}</div>
    <div class="tile-title">${esc(title || host)}</div>
    <div class="tile-actions">${actions}</div>
  </a>`;
}

async function loadTiles() {
  if (kind !== 'normal') return;
  [pins, topSites] = await Promise.all([api.invoke('pins:list'), api.invoke('topsites:get')]);
  icons = await api.invoke('favicons:get', [...pins, ...topSites].map((x) => x.url)).catch(() => ({}));
  renderTiles();
}

const MAX_PINS = 12;
const TILE_W = { small: 88, medium: 104, large: 124 }; // keep in step with --tile-w in newtab.css
const TILE_GAP = 10;

/** How many tiles fit in one row of the centre column. */
function tilesPerRow() {
  const width = document.querySelector('.center')?.clientWidth || window.innerWidth;
  const tile = TILE_W[settings.newTab.tileSize] || TILE_W.medium;
  return Math.max(1, Math.floor((width + TILE_GAP) / (tile + TILE_GAP)));
}

function addTileHtml() {
  return `<a class="tile add" href="#" data-act="add" draggable="false"><div class="tile-icon">${icon('plus')}</div><div class="tile-title">${esc(t('ntp.addFavorite'))}</div></a>`;
}

/* Favorites and Most visited each take a single row. When favorites don't fit,
 * the last slot becomes a "+N" tile that opens a panel with all of them. */
function renderTiles() {
  const nt = settings.newTab;
  const fit = tilesPerRow();
  $('pins-section').hidden = !nt.showPinned;
  $('top-section').hidden = !nt.showTopSites || !topSites.length;
  const canAdd = pins.length < MAX_PINS;
  const slots = pins.length + (canAdd ? 1 : 0);
  if (slots <= fit) {
    $('pins').innerHTML = pins.map((p, i) => tileHtml(p, 'pin', i)).join('') + (canAdd ? addTileHtml() : '');
  } else {
    const shown = Math.max(0, fit - 1);
    const rest = pins.length - shown;
    $('pins').innerHTML = pins.slice(0, shown).map((p, i) => tileHtml(p, 'pin', i)).join('')
      + `<a class="tile more${$('pins-all-scrim').hidden ? '' : ' open'}" href="#" data-act="more" draggable="false" title="${esc(t('ntp.allFavorites'))}">
          <div class="tile-icon">+${rest}</div><div class="tile-title">${esc(t('ntp.moreFavorites'))}</div></a>`;
  }
  if (slots <= fit) closeAllPins();
  else if (!$('pins-all-scrim').hidden) renderAllPins();
  $('top').innerHTML = topSites.slice(0, fit).map((s, i) => tileHtml(s, 'top', i)).join('');
}

function renderAllPins() {
  $('pins-all-grid').innerHTML = pins.map((p, i) => tileHtml(p, 'pin', i)).join('') + (pins.length < MAX_PINS ? addTileHtml() : '');
}

function openAllPins() {
  renderAllPins();
  $('pins-all-scrim').hidden = false;
  $('pins').querySelector('.tile.more')?.classList.add('open');
}

function closeAllPins() {
  if ($('pins-all-scrim').hidden) return;
  $('pins-all-scrim').hidden = true;
  $('pins').querySelector('.tile.more')?.classList.remove('open');
}

function setupTiles() {
  const onClick = async (e) => {
    const tile = e.target.closest('.tile');
    if (!tile) return;
    const action = e.target.closest('[data-act]')?.dataset.act;
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    const idx = Number(tile.dataset.index);
    if (action === 'more') {
      if ($('pins-all-scrim').hidden) openAllPins(); else closeAllPins();
      return;
    }
    if (action === 'add') openPinDialog();
    if (action === 'edit') openPinDialog(pins[idx]);
    if (action === 'unpin') {
      pins = await api.invoke('pins:remove', pins[idx].id);
      topSites = await api.invoke('topsites:get');
      renderTiles();
    }
    if (action === 'pin') {
      try {
        pins = await api.invoke('pins:add', topSites[idx]);
        topSites = await api.invoke('topsites:get');
        renderTiles();
      } catch {
        flashError(t('ntp.pinLimit'));
      }
    }
    if (action === 'hide') {
      await api.invoke('topsites:hide', topSites[idx].url);
      topSites = await api.invoke('topsites:get');
      $('restore-hidden').hidden = false;
      renderTiles();
    }
  };
  $('pins').addEventListener('click', onClick);
  $('pins-all-grid').addEventListener('click', onClick);
  $('top').addEventListener('click', onClick);
  $('pins-all-close').addEventListener('click', closeAllPins);
  $('pins-all-scrim').addEventListener('mousedown', (e) => {
    if (e.target.id === 'pins-all-scrim') closeAllPins();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && $('dialog-scrim').hidden) closeAllPins();
  });
  let lastFit = tilesPerRow();
  window.addEventListener('resize', debounce(() => {
    const fit = tilesPerRow();
    if (fit !== lastFit) { lastFit = fit; renderTiles(); }
  }, 80));
  $('restore-hidden').addEventListener('click', async () => {
    await api.invoke('topsites:resetHidden');
    $('restore-hidden').hidden = true;
    loadTiles();
  });

  // Drag & drop to reorder favorites, in the row and in the all-favorites panel.
  enableReorder($('pins'));
  enableReorder($('pins-all-grid'));
}

let dragIndex = -1;

function enableReorder(grid) {
  grid.addEventListener('dragstart', (e) => {
    const tile = e.target.closest('.tile[data-type="pin"]');
    if (!tile) return;
    dragIndex = Number(tile.dataset.index);
    tile.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
  });
  grid.addEventListener('dragover', (e) => {
    const tile = e.target.closest('.tile[data-type="pin"]');
    if (dragIndex < 0 || !tile) return;
    e.preventDefault();
    for (const el of grid.querySelectorAll('.drop-target')) el.classList.remove('drop-target');
    tile.classList.add('drop-target');
  });
  grid.addEventListener('dragend', () => {
    dragIndex = -1;
    for (const el of grid.querySelectorAll('.dragging, .drop-target')) el.classList.remove('dragging', 'drop-target');
  });
  grid.addEventListener('drop', async (e) => {
    const tile = e.target.closest('.tile[data-type="pin"]');
    if (dragIndex < 0 || !tile) return;
    e.preventDefault();
    const to = Number(tile.dataset.index);
    const order = pins.map((p) => p.id);
    const [moved] = order.splice(dragIndex, 1);
    order.splice(to, 0, moved);
    pins = await api.invoke('pins:reorder', order);
    renderTiles();
  });
}

let editingPin = null;

function openPinDialog(pin = null) {
  editingPin = pin;
  const form = $('pin-dialog');
  $('pin-dialog-title').textContent = t(pin ? 'ntp.editFavorite' : 'ntp.addFavorite');
  form.title.value = pin?.title || '';
  form.url.value = pin?.url || '';
  $('pin-error').hidden = true;
  $('dialog-scrim').hidden = false;
  setTimeout(() => (pin ? form.title : form.url).focus(), 30);
}

function closePinDialog() {
  $('dialog-scrim').hidden = true;
}

function flashError(text) {
  const el = $('pin-error');
  el.textContent = text;
  el.hidden = false;
}

function setupDialog() {
  const form = $('pin-dialog');
  $('pin-cancel').addEventListener('click', closePinDialog);
  $('dialog-scrim').addEventListener('mousedown', (e) => {
    if (e.target.id === 'dialog-scrim') closePinDialog();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('dialog-scrim').hidden) closePinDialog();
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    let url = form.url.value.trim();
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
    try {
      new URL(url);
    } catch {
      flashError(t('ntp.invalidUrl'));
      return;
    }
    const title = form.title.value.trim() || hostOf(url);
    try {
      pins = editingPin
        ? await api.invoke('pins:update', editingPin.id, { url, title })
        : await api.invoke('pins:add', { url, title });
    } catch (err) {
      flashError(String(err.message).includes('PIN_LIMIT') ? t('ntp.pinLimit') : t('ntp.invalidUrl'));
      return;
    }
    closePinDialog();
    icons = await api.invoke('favicons:get', pins.map((p) => p.url)).catch(() => icons);
    renderTiles();
  });
}

/* ------------------------------------------------------------------ */
/* Customize drawer                                                   */
/* ------------------------------------------------------------------ */

function setupDrawer() {
  const drawer = $('drawer');
  $('customize-btn').addEventListener('click', () => { drawer.hidden = !drawer.hidden; });
  $('drawer-close').addEventListener('click', () => { drawer.hidden = true; });
  document.addEventListener('mousedown', (e) => {
    if (!drawer.hidden && !drawer.contains(e.target) && !e.target.closest('#customize-btn')) drawer.hidden = true;
  });
  for (const input of drawer.querySelectorAll('[data-setting]')) {
    input.addEventListener('change', () => api.invoke('settings:set', input.dataset.setting, input.checked));
  }
  $('swatches').addEventListener('click', (e) => {
    const sw = e.target.closest('[data-bg]');
    if (!sw) return;
    api.invoke('settings:set', 'newTab.background', sw.dataset.bg);
  });
  $('font-picks').addEventListener('click', (e) => {
    const b = e.target.closest('[data-font]');
    if (b) api.invoke('settings:set', 'newTab.font', b.dataset.font);
  });
  $('size-picks').addEventListener('click', (e) => {
    const b = e.target.closest('[data-size]');
    if (b) api.invoke('settings:set', 'newTab.tileSize', b.dataset.size);
  });
}

/* ------------------------------------------------------------------ */
/* Help & support card (the coffee cup next to Customize)             */
/* ------------------------------------------------------------------ */

const DISCORD = '@nah.og';

function setupSupport() {
  const panel = $('support');
  const btn = $('support-btn');
  const chip = $('support-discord');
  const sub = chip.querySelector('.sp-d-sub');
  const show = (open) => {
    if (open === !panel.hidden) return;
    if (open) {
      panel.hidden = false;
      panel.classList.remove('closing');
      btn.classList.add('on');
      return;
    }
    btn.classList.remove('on');
    panel.classList.add('closing');
    setTimeout(() => {
      if (panel.classList.contains('closing')) panel.hidden = true;
      panel.classList.remove('closing');
    }, 160);
  };
  btn.addEventListener('click', () => show(panel.hidden || panel.classList.contains('closing')));
  $('support-close').addEventListener('click', () => show(false));
  document.addEventListener('mousedown', (e) => {
    if (!panel.hidden && !panel.contains(e.target) && !e.target.closest('#support-btn')) show(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !panel.hidden) show(false);
  });
  chip.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(DISCORD);
    } catch {
      return;
    }
    chip.classList.remove('copied');
    void chip.offsetWidth;
    chip.classList.add('copied');
    sub.textContent = t('ntp.support.copied');
    clearTimeout(chip.timer);
    chip.timer = setTimeout(() => {
      chip.classList.remove('copied');
      sub.textContent = t('ntp.support.clickToCopy');
    }, 1800);
  });
}

let wallpapers = null; // the user's own images, see wallpapers.js

const BACKGROUNDS = ['ocean', 'aurora', 'sunset', 'forest', 'midnight', 'plain', 'custom'];

function applySettings() {
  const nt = settings.newTab;
  const body = document.body;
  let bg = kind === 'normal' ? nt.background : 'ocean';
  if (wallpapers?.editing) bg = 'custom';
  if (bg === 'custom' && !wallpapers?.ready) bg = 'ocean'; // until (or unless) the image loads
  body.classList.remove(...BACKGROUNDS.map((b) => `bg-${b}`));
  body.classList.add(`bg-${bg}`);
  body.dataset.tileFont = nt.font || 'outfit';
  body.dataset.tileSize = nt.tileSize || 'medium';
  for (const b of document.querySelectorAll('#font-picks [data-font]')) b.classList.toggle('on', b.dataset.font === body.dataset.tileFont);
  for (const b of document.querySelectorAll('#size-picks [data-size]')) b.classList.toggle('on', b.dataset.size === body.dataset.tileSize);
  for (const input of document.querySelectorAll('#drawer [data-setting]')) {
    const [a, b] = input.dataset.setting.split('.');
    input.checked = Boolean(settings[a][b]);
  }
  for (const sw of document.querySelectorAll('.sw')) sw.classList.toggle('on', sw.dataset.bg === nt.background);
  if (kind === 'normal') {
    wallpapers?.renderList();
    $('stats').hidden = !nt.showStats;
    $('clock').hidden = !nt.showClock;
    $('greeting').hidden = !nt.showGreeting;
    renderTiles();
  }
}

/* ------------------------------------------------------------------ */
/* Private / Tor variant                                              */
/* ------------------------------------------------------------------ */

function renderPrivate(torStatus) {
  const card = $('private-card');
  card.hidden = false;
  $('customize-btn').hidden = true;
  $('support-btn').hidden = true;
  $('clock').hidden = false;
  if (kind === 'private') {
    card.innerHTML = `
      <div class="pc-head"><div class="pc-icon">${icon('private')}</div><h2>${esc(t('ntp.privateTitle'))}</h2></div>
      <p>${esc(t('ntp.privateText'))}</p>
      <ul><li>${esc(t('ntp.privateItem1'))}</li><li>${esc(t('ntp.privateItem2'))}</li><li>${esc(t('ntp.privateItem3'))}</li></ul>
      <button class="btn" id="open-tor">${icon('onion', 'icon icon-s')}${esc(t('ntp.openTor'))}</button>`;
    $('open-tor').addEventListener('click', () => api.invoke('win:new', 'tor'));
    return;
  }
  const ready = torStatus?.state === 'ready';
  const status = torStatus?.state === 'error'
    ? t('tor.errorTitle')
    : ready ? t('tor.connected') : `${t('tor.connecting')} ${torStatus?.progress || 0}%`;
  card.innerHTML = `
    <div class="pc-head"><div class="pc-icon">${icon('onion')}</div><h2>${esc(t('ntp.torTitle'))}</h2></div>
    <div class="tor-status"><i class="${ready ? 'ok' : ''}"></i><span>${esc(status)}</span></div>
    <p>${esc(t('ntp.torText'))}</p>
    <div class="warn">${esc(t('ntp.torWarn'))}</div>
    <ul><li>${esc(t('ntp.torItem1'))}</li><li>${esc(t('ntp.torItem2'))}</li><li>${esc(t('ntp.torItem3'))}</li></ul>`;
}

/* ------------------------------------------------------------------ */

async function init() {
  api.on('settings:changed', (next) => { settings = next; }); // also while the page is still loading
  [settings, engines, { kind }] = await Promise.all([api.invoke('settings:get'), api.invoke('settings:engines'), api.invoke('page:context')]);
  applyAppearance(settings);
  await loadLocale(settings.language);
  applyIcons();
  applyI18n();
  document.body.classList.add(`kind-${kind}`);
  setupSearch();
  tickClock();
  setInterval(tickClock, 10e3);

  if (kind === 'normal') {
    setupTiles();
    setupDialog();
    setupDrawer();
    setupSupport();
    wallpapers = new Wallpapers({ onChange: applySettings });
    await wallpapers.init();
    applySettings();
    if (location.hash.startsWith('#wallpaper=')) wallpapers.edit(location.hash.slice('#wallpaper='.length)); // from Settings
    await Promise.all([loadTiles(), loadStats(true)]);
    setInterval(() => {
      if (document.visibilityState === 'visible') loadStats();
    }, 3000);
  } else {
    applySettings();
    $('pins-section').hidden = true;
    $('top-section').hidden = true;
    const status = kind === 'tor' ? await api.invoke('tor:status').catch(() => null) : null;
    renderPrivate(status);
    if (kind === 'tor') api.on('tor:status', renderPrivate);
  }

  let shown = { language: settings.language, engine: settings.search.engine };
  api.on('settings:changed', async (next) => {
    const reload = next.language !== shown.language;
    const engineChanged = next.search.engine !== shown.engine;
    shown = { language: next.language, engine: next.search.engine };
    if (reload) {
      location.reload();
      return;
    }
    applyAppearance(settings);
    if (kind === 'normal') greet();
    applySettings();
    if (engineChanged) {
      renderEngine();
      const btn = $('engine-btn');
      btn.classList.remove('swap');
      void btn.offsetWidth;
      btn.classList.add('swap');
    }
  });
  api.on('engines:changed', async () => {
    engines = await api.invoke('settings:engines').catch(() => engines);
    renderEngine();
  });
  document.body.classList.remove('loading');
  if (kind === 'normal') greet();
  if (!document.hasFocus()) $('search-input').blur();
}

init().catch((err) => {
  console.error(err);
  document.body.classList.remove('loading');
});
