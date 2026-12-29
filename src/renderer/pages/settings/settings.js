import { t, tn } from '/shared/i18n.js';
import { icon, applyIcons } from '/shared/icons.js';
import { esc, debounce, hostOf, letterTile } from '/shared/util.js';
import { api, initPage, revealPage, toast, confirmDialog, formDialog, checklistDialog } from '/shared/page.js';
import { ImportPanel } from '/shared/import.js';
import { thumbURL, makeThumbs } from '/shared/wallpaper.js';

let settings;
let engines = {};
const $ = (id) => document.getElementById(id);
const get = (key) => key.split('.').reduce((o, k) => o?.[k], settings);

async function set(key, value) {
  try {
    settings = await api.invoke('settings:set', key, value);
  } catch {
    toast(t('settings.saveError'));
  }
  refresh();
}

const opt = (prefix, values) => values.map((v) => [v, `${prefix}.${v}`]);
const raw = (pairs) => pairs.map(([v, label]) => [v, label, true]);

/* ------------------------------------------------------------------ */
/* Schema                                                             */
/* ------------------------------------------------------------------ */

const SECTIONS = [
  {
    id: 'start', color: '#ff9500', icon: 'zap', title: 'settings.section.start',
    rows: [
      { type: 'custom', render: renderDefaultBrowser },
      { type: 'select', key: 'startup', title: 'settings.startup', desc: 'settings.startupDesc', options: opt('settings.startup', ['newtab', 'restore', 'home']) },
      { type: 'switch', key: 'confirmClose', title: 'settings.confirmClose', desc: 'settings.confirmCloseDesc' },
      { type: 'switch', key: 'startMaximized', title: 'settings.startMaximized', desc: 'settings.startMaximizedDesc' },
    ],
  },
  {
    id: 'import', color: '#0fa3a3', icon: 'import', title: 'settings.section.import', sub: 'settings.importSub',
    panel: (el) => { new ImportPanel(el); },
  },
  {
    id: 'appearance', color: '#af52de', gap: true, icon: 'palette', title: 'settings.section.appearance',
    rows: [
      { type: 'seg', key: 'theme', title: 'settings.theme', desc: 'settings.themeDesc', options: [['system', 'settings.theme.system', 'grid'], ['light', 'settings.theme.light', 'sun'], ['dark', 'settings.theme.dark', 'moon']] },
      { type: 'select', key: 'language', title: 'settings.language', desc: 'settings.languageDesc', icon: 'language', options: raw([['en', 'English'], ['pl', 'Polski']]) },
      { group: 'settings.group.look' },
      { type: 'custom', render: renderAccent },
      { type: 'switch', key: 'appearance.tint', title: 'settings.tint', desc: 'settings.tintDesc' },
      { type: 'custom', render: (el) => renderFontPicker(el, 'appearance.font', ['system', 'outfit', 'grotesk', 'rounded'], 'settings.font', 'settings.fontDesc') },
      { type: 'seg', key: 'appearance.corners', title: 'settings.corners', desc: 'settings.cornersDesc', options: opt('settings.corners', ['sharp', 'standard', 'round']) },
      { group: 'settings.group.tabs' },
      { type: 'seg', key: 'appearance.tabLayout', title: 'settings.tabLayout', desc: 'settings.tabLayoutDesc', options: [['horizontal', 'settings.tabLayout.horizontal', 'tabs'], ['vertical', 'settings.tabLayout.vertical', 'sidebar']] },
      { type: 'seg', key: 'appearance.tabStyle', title: 'settings.tabStyle', desc: 'settings.tabStyleDesc', options: [['classic', 'settings.tabStyle.classic', 'tabs'], ['pills', 'settings.tabStyle.pills', 'layout']] },
      { type: 'seg', key: 'appearance.density', title: 'settings.density', desc: 'settings.densityDesc', options: [['comfortable', 'settings.density.comfortable', 'layout'], ['compact', 'settings.density.compact', 'menu']] },
      { type: 'switch', key: 'appearance.tabHoverCards', title: 'settings.hoverCards', desc: 'settings.hoverCardsDesc' },
      { type: 'switch', key: 'appearance.tabMemory', title: 'settings.tabMemory', desc: 'settings.tabMemoryDesc', when: () => settings.appearance.tabHoverCards },
      { group: 'settings.group.bars' },
      { type: 'select', key: 'bookmarksBar', title: 'settings.bookmarksBar', options: opt('settings.bookmarksBar', ['always', 'ntp', 'never']) },
      { type: 'switch', key: 'showHomeButton', title: 'settings.showHome', desc: 'settings.showHomeDesc' },
      { type: 'custom', render: renderHomePage, when: () => settings.showHomeButton || settings.startup === 'home' },
      { type: 'custom', render: renderToolbarButtons },
      { group: 'settings.group.motion' },
      { type: 'seg', key: 'appearance.motion', title: 'settings.motion', desc: 'settings.motionDesc', options: [['full', 'settings.motion.full', 'sparkles'], ['reduced', 'settings.motion.reduced', 'minus']] },
      { type: 'switch', key: 'appearance.startupAnimation', title: 'settings.startupAnimation', desc: 'settings.startupAnimationDesc', when: () => settings.appearance.motion !== 'reduced' },
    ],
  },
  {
    id: 'newtab', color: '#5e5ce6', icon: 'grid', title: 'settings.section.newtab',
    rows: [
      { type: 'custom', render: renderNtpBackground },
      { type: 'custom', render: renderWallpapers },
      { group: 'settings.group.tiles' },
      { type: 'custom', render: (el) => renderFontPicker(el, 'newTab.font', ['outfit', 'grotesk', 'rounded', 'system'], 'ntp.tileFont', 'settings.tileFontDesc') },
      { type: 'seg', key: 'newTab.tileSize', title: 'ntp.tileSize', options: opt('ntp.size', ['small', 'medium', 'large']) },
      { group: 'ntp.show' },
      { type: 'switch', key: 'newTab.showStats', title: 'ntp.showStats' },
      { type: 'switch', key: 'newTab.showPinned', title: 'ntp.showPinned' },
      { type: 'switch', key: 'newTab.showTopSites', title: 'ntp.showTopSites' },
      { type: 'switch', key: 'newTab.showClock', title: 'ntp.showClock' },
      { type: 'switch', key: 'newTab.showGreeting', title: 'ntp.showGreeting' },
    ],
  },
  {
    id: 'search', color: '#0a84ff', icon: 'search', title: 'settings.section.search',
    rows: [
      { type: 'custom', render: renderEngineSelect },
      { type: 'switch', key: 'search.suggestions', title: 'settings.suggestions', desc: 'settings.suggestionsDesc' },
      { type: 'switch', key: 'search.oneOffs', title: 'settings.oneOffs', desc: 'settings.oneOffsDesc' },
      { type: 'custom', render: renderEngines },
    ],
  },
  {
    id: 'extensions', color: '#00a7c4', icon: 'puzzle', title: 'settings.section.extensions',
    rows: [
      { type: 'custom', render: renderExtensionsRow },
    ],
  },
  {
    id: 'shields', color: '#28b557', gap: true, icon: 'shield', title: 'settings.section.shields', sub: 'settings.shieldsSub',
    rows: [
      { type: 'seg', key: 'shields.adblock', title: 'settings.adblock', desc: 'settings.adblockDesc', options: opt('settings.adblock', ['aggressive', 'standard', 'off']) },
      { type: 'switch', key: 'shields.httpsOnly', title: 'settings.httpsOnly', desc: 'settings.httpsOnlyDesc' },
      { type: 'select', key: 'shields.cookies', title: 'settings.cookies', desc: 'settings.cookiesDesc', options: opt('settings.cookies', ['container', 'block', 'allow']), restartFor: (a, b) => (a === 'allow') !== (b === 'allow') },
      { type: 'switch', key: 'shields.sendGPC', title: 'settings.gpc', desc: 'settings.gpcDesc' },
      { type: 'switch', key: 'shields.webrtcProtection', title: 'settings.webrtc', desc: 'settings.webrtcDesc' },
      { type: 'custom', render: renderShieldsDown },
      { type: 'custom', render: renderStatsReset },
    ],
  },
  {
    id: 'privacy', color: '#6b7689', icon: 'lock', title: 'settings.section.privacy',
    rows: [
      { type: 'custom', render: renderClearData },
      { type: 'switch', key: 'privacy.clearOnExit', title: 'settings.clearOnExit', desc: 'settings.clearOnExitDesc' },
      { type: 'select', key: 'privacy.secureDns', title: 'settings.secureDns', desc: 'settings.secureDnsDesc', options: opt('settings.dns', ['automatic', 'cloudflare', 'google', 'quad9', 'off']) },
      { type: 'switch', key: 'privacy.doNotTrack', title: 'settings.dnt', desc: 'settings.dntDesc' },
      { type: 'switch', key: 'privacy.protectedContent', title: 'settings.protectedContent', desc: 'settings.protectedContentDesc' },
    ],
  },
  {
    id: 'passwords', color: '#e0a100', icon: 'key', title: 'settings.section.passwords', sub: 'settings.passwordsSub',
    rows: [
      { type: 'custom', render: renderPasswordsRow },
      { type: 'switch', key: 'passwords.offerSave', title: 'settings.offerSave', desc: 'settings.offerSaveDesc' },
      { type: 'switch', key: 'passwords.autofill', title: 'settings.autofillPasswords', desc: 'settings.autofillPasswordsDesc' },
      { type: 'switch', key: 'passwords.addresses', title: 'settings.autofillAddresses', desc: 'settings.autofillAddressesDesc' },
    ],
  },
  {
    id: 'permissions', color: '#f0476f', icon: 'sliders', title: 'settings.section.permissions', sub: 'settings.permissionsSub',
    rows: [
      ...[['camera', 'camera'], ['microphone', 'mic'], ['geolocation', 'location'], ['notifications', 'bell']].map(([p, ic]) => ({
        type: 'select', key: `permissions.${p}`, title: `permission.${p}`, icon: ic, options: opt('settings.perm', ['ask', 'allow', 'block']),
      })),
      { type: 'custom', render: renderSiteExceptions },
    ],
  },
  {
    id: 'tor', color: '#7d4cdb', icon: 'onion', title: 'settings.section.tor', sub: 'settings.torSub',
    rows: [
      { type: 'custom', render: renderTorStatus },
      { type: 'custom', render: renderTorPath },
    ],
  },
  {
    id: 'claude', color: '#d97757', gap: true, icon: 'sparkles', title: 'settings.section.claude', sub: 'settings.claudeSub',
    rows: [
      { type: 'switch', key: 'claude.enabled', title: 'settings.claudeEnabled', desc: 'settings.claudeEnabledDesc' },
      { type: 'seg', key: 'claude.mode', title: 'settings.claudeMode', desc: 'settings.claudeModeDesc', options: [['account', 'claude.mode.account', 'user'], ['api', 'claude.mode.api', 'key']] },
      { type: 'custom', render: renderClaudeKey, when: () => settings.claude.mode === 'api' },
      { type: 'select', key: 'claude.model', title: 'settings.claudeModel', desc: 'settings.claudeModelDesc', when: () => settings.claude.mode === 'api', options: raw([['claude-opus-5-6', 'Claude Opus 5.6'], ['claude-opus-5-5', 'Claude Opus 5.5'], ['claude-fable-5-2', 'Claude Fable 5.2'], ['claude-sonnet-5-6', 'Claude Sonnet 5.6'], ['claude-sonnet-5-5', 'Claude Sonnet 5.5'], ['claude-haiku-5-5', 'Claude Haiku 5.5']]) },
      { type: 'select', key: 'claude.effort', title: 'settings.claudeEffort', desc: 'settings.claudeEffortDesc', when: () => settings.claude.mode === 'api', options: opt('settings.effort', ['low', 'medium', 'high', 'xhigh', 'max']) },
      { type: 'switch', key: 'claude.includePage', title: 'settings.claudePage', desc: 'settings.claudePageDesc', when: () => settings.claude.mode === 'api' },
    ],
  },
  {
    id: 'downloads', color: '#1f9d8f', icon: 'download', title: 'settings.section.downloads',
    rows: [
      { type: 'custom', render: renderDownloadDir },
      { type: 'switch', key: 'downloads.askWhereToSave', title: 'settings.askWhere', desc: 'settings.askWhereDesc' },
    ],
  },
  {
    id: 'system', color: '#78828f', icon: 'power', title: 'settings.section.system',
    rows: [
      { type: 'switch', key: 'performance.memorySaver', title: 'settings.memorySaver', desc: 'settings.memorySaverDesc' },
      { type: 'select', key: 'performance.memorySaverMinutes', numeric: true, title: 'settings.memorySaverAfter', when: () => settings.performance.memorySaver, options: () => raw([5, 15, 30, 60, 120, 240].map((n) => [n, t('unit.minutes', { n })])) },
      { type: 'switch', key: 'performance.hardwareAcceleration', title: 'settings.hwAccel', desc: 'settings.hwAccelDesc', restart: true },
    ],
  },
  {
    id: 'about', color: '#2b6cff', icon: 'info', title: 'settings.section.about',
    rows: [
      { type: 'custom', render: renderAbout, bare: true },
      { type: 'switch', key: 'updates.auto', title: 'settings.autoUpdate', desc: 'settings.autoUpdateDesc' },
    ],
  },
];

/* ------------------------------------------------------------------ */
/* Generic rendering                                                  */
/* ------------------------------------------------------------------ */

const updaters = [];

function rowShell(row, controlHtml) {
  const iconHtml = row.icon ? `<div class="row-icon">${icon(row.icon)}</div>` : '';
  return `${iconHtml}<div class="row-text"><div class="row-title">${esc(t(row.title))}</div>${row.desc ? `<div class="row-desc">${esc(t(row.desc))}</div>` : ''}</div>${controlHtml}`;
}

function optionsOf(row) {
  const list = typeof row.options === 'function' ? row.options() : row.options;
  return list.map(([value, label, isRaw, ic]) => ({ value, label: isRaw === true ? label : t(label), icon: typeof isRaw === 'string' ? isRaw : ic }));
}

const restartToast = () => toast(t('settings.restartNeeded'), { action: t('settings.restart'), onAction: () => api.invoke('app:relaunch'), duration: 8000 });

function buildRow(row) {
  const el = document.createElement('div');
  el.className = 'row';
  if (row.type === 'switch') {
    el.innerHTML = rowShell(row, `<span class="switch"><input type="checkbox" aria-label="${esc(t(row.title))}"></span>`);
    el.classList.add('clickable');
    const input = el.querySelector('input');
    el.addEventListener('click', (e) => {
      if (e.target !== input) input.click();
    });
    input.addEventListener('change', async () => {
      await set(row.key, input.checked);
      if (row.restart) restartToast();
    });
    return { el, update: () => { input.checked = Boolean(get(row.key)); } };
  }
  if (row.type === 'select') {
    const options = optionsOf(row);
    el.innerHTML = rowShell(row, `<select class="input">${options.map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('')}</select>`);
    const select = el.querySelector('select');
    select.addEventListener('change', async () => {
      const before = get(row.key);
      await set(row.key, row.numeric ? Number(select.value) : select.value);
      if (row.restartFor?.(before, get(row.key))) restartToast();
    });
    return { el, update: () => { select.value = String(get(row.key)); } };
  }
  if (row.type === 'seg') {
    const options = row.options.map(([value, label, ic]) => ({ value, label: t(label), icon: ic }));
    el.innerHTML = rowShell(row, `<div class="seg" role="radiogroup">${options.map((o) => `<button type="button" role="radio" data-v="${esc(o.value)}">${o.icon ? icon(o.icon) : ''}${esc(o.label)}</button>`).join('')}</div>`);
    el.querySelector('.seg').addEventListener('click', (e) => {
      const b = e.target.closest('[data-v]');
      if (b) set(row.key, b.dataset.v);
    });
    return {
      el,
      update: () => {
        for (const b of el.querySelectorAll('[data-v]')) {
          const on = b.dataset.v === get(row.key);
          b.classList.toggle('on', on);
          b.setAttribute('aria-checked', String(on));
        }
      },
    };
  }
  // custom
  const update = row.render(el);
  return { el, update: update || (() => {}) };
}

const tile = (section) => `<span class="nav-tile" style="--c:${section.color}">${icon(section.icon)}</span>`;

function buildSections() {
  const host = $('sections');
  const nav = $('side-sections');
  for (const section of SECTIONS) {
    const sec = document.createElement('section');
    sec.className = 'section';
    sec.id = section.id;
    sec.hidden = true;
    sec.innerHTML = `<header class="section-head">${tile(section)}<div><h2 class="section-title">${esc(t(section.title))}</h2>${section.sub ? `<p>${esc(t(section.sub))}</p>` : ''}</div></header>`;
    const addCard = () => {
      const card = document.createElement('div');
      card.className = 'card';
      sec.append(card);
      return card;
    };
    let card = addCard();
    if (section.panel) {
      card.classList.add('plain');
      section.built = false; // made when it is opened: it looks for other browsers
    }
    for (const row of section.rows || []) {
      if (row.group) {
        const label = document.createElement('h3');
        label.className = 'group-label';
        label.textContent = t(row.group);
        sec.append(label);
        card = addCard();
        continue;
      }
      const { el, update } = buildRow(row);
      card.append(el);
      updaters.push(() => {
        if (row.when) el.hidden = !row.when();
        update();
      });
    }
    host.append(sec);
    nav.insertAdjacentHTML('beforeend', `<a class="nav-item${section.gap ? ' gap' : ''}" href="#${section.id}" data-sec="${section.id}">${tile(section)}<span>${esc(t(section.title))}</span></a>`);
  }
}

/* One section is shown at a time; the search box shows matching rows of all of them. */
let current = '';

function openSection(id, { keepScroll = false } = {}) {
  const section = SECTIONS.find((s) => s.id === id) || SECTIONS[0];
  current = section.id;
  for (const sec of document.querySelectorAll('#sections .section')) sec.hidden = sec.id !== section.id;
  for (const a of document.querySelectorAll('[data-sec]')) {
    a.classList.toggle('active', a.dataset.sec === section.id);
    if (a.dataset.sec === section.id) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  if (section.panel && !section.built) {
    section.built = true;
    section.panel($(section.id).querySelector('.card'));
  }
  if (!keepScroll) scrollTo({ top: 0, behavior: 'instant' });
}

function refresh() {
  for (const fn of updaters) fn();
}

/* ------------------------------------------------------------------ */
/* Custom rows                                                        */
/* ------------------------------------------------------------------ */

const ACCENTS = ['ocean', 'violet', 'teal', 'green', 'amber', 'rose', 'graphite'];

function renderAccent(el) {
  el.innerHTML = rowShell({ title: 'settings.accent', desc: 'settings.accentDesc' },
    `<div class="accents" role="radiogroup">${ACCENTS.map((a) => `<button type="button" class="accent-sw" data-accent="${a}" role="radio" title="${esc(t(`settings.accent.${a}`))}"></button>`).join('')}
      <label class="accent-sw custom" data-accent="custom" role="radio" title="${esc(t('settings.accent.custom'))}">${icon('brush', 'icon icon-s')}<input type="color" tabindex="-1"></label></div>`);
  const custom = el.querySelector('.accent-sw.custom');
  const picker = custom.querySelector('input');
  const pop = (b) => {
    b.classList.remove('pop');
    void b.offsetWidth;
    b.classList.add('pop');
  };
  el.querySelector('.accents').addEventListener('click', (e) => {
    const b = e.target.closest('[data-accent]');
    if (!b || b === custom || b.classList.contains('on')) return;
    pop(b);
    set('appearance.accent', b.dataset.accent);
  });
  // The color input opens the system picker; every change previews live, the last one sticks.
  const save = debounce(async (value) => {
    await set('appearance.accentColor', value);
    if (settings.appearance.accent !== 'custom') set('appearance.accent', 'custom');
  }, 160);
  picker.addEventListener('input', () => {
    custom.style.setProperty('--sw', picker.value);
    save(picker.value);
  });
  picker.addEventListener('click', () => pop(custom));
  return () => {
    for (const b of el.querySelectorAll('[data-accent]')) {
      const on = b.dataset.accent === settings.appearance.accent;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    }
    if (document.activeElement !== picker) picker.value = settings.appearance.accentColor;
    custom.style.setProperty('--sw', settings.appearance.accentColor);
  };
}

/** A row of "Aa" cards, each set in its own font. */
function renderFontPicker(el, key, fonts, title, desc) {
  el.innerHTML = rowShell({ title, desc },
    `<div class="font-cards" role="radiogroup">${fonts.map((f) => `<button type="button" class="font-card" role="radio" data-font="${f}"><b>Aa</b><span>${esc(t(`settings.font.${f}`))}</span></button>`).join('')}</div>`);
  el.querySelector('.font-cards').addEventListener('click', (e) => {
    const b = e.target.closest('[data-font]');
    if (b) set(key, b.dataset.font);
  });
  return () => {
    for (const b of el.querySelectorAll('[data-font]')) {
      const on = b.dataset.font === get(key);
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    }
  };
}

const NTP_BACKGROUNDS = ['ocean', 'aurora', 'sunset', 'forest', 'midnight', 'plain'];

/** New tab background: the ones that come with Shark. */
function renderNtpBackground(el) {
  el.classList.add('column');
  el.innerHTML = `
    <div class="row-text"><div class="row-title">${esc(t('ntp.background'))}</div><div class="row-desc">${esc(t('settings.ntpBackgroundDesc'))}</div></div>
    <div class="bg-swatches" role="radiogroup">${NTP_BACKGROUNDS.map((b) => `<button type="button" class="bg-sw" role="radio" data-bg="${b}"><span>${esc(t(`ntp.bg.${b}`))}</span></button>`).join('')}</div>`;
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-bg]');
    if (b) set('newTab.background', b.dataset.bg);
  });
  return () => {
    for (const b of el.querySelectorAll('[data-bg]')) {
      const on = b.dataset.bg === settings.newTab.background;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    }
  };
}

/** New tab background: the user's own images. They are placed and adjusted on the new tab page itself. */
function renderWallpapers(el) {
  el.classList.add('column');
  let state = { items: [], current: '', rotate: 'off' };
  const draw = () => {
    const using = settings.newTab.background === 'custom' && state.rotate === 'off';
    el.innerHTML = `
      <div class="row-head"><div class="row-text"><div class="row-title">${esc(t('ntp.wp.title'))}</div><div class="row-desc">${esc(t('settings.wallpapersDesc'))}</div></div>
        ${state.items.length > 1 ? `<label class="row-desc">${esc(t('ntp.wp.rotate'))} <select class="input">${['off', 'newtab', 'hour', 'day'].map((r) => `<option value="${r}"${r === state.rotate ? ' selected' : ''}>${esc(t(`ntp.wp.rotate.${r}`))}</option>`).join('')}</select></label>` : ''}</div>
      <div class="wp-grid">${state.items.map((w) => `
        <div class="wp-card${using && w.id === state.current ? ' on' : ''}" data-id="${esc(w.id)}"><button type="button" data-act="select" title="${esc(w.name || t('ntp.bg.custom'))}" style="background-image:url('${thumbURL(w)}')"></button>
          <span><a href="shark://newtab/#wallpaper=${esc(w.id)}" title="${esc(t('ntp.wp.adjust'))}">${icon('sliders')}</a><button type="button" data-act="remove" title="${esc(t('common.remove'))}">${icon('trash')}</button></span></div>`).join('')}
        <button type="button" class="wp-card add" data-act="add">${icon('plus')}${esc(t('ntp.wp.add'))}</button></div>`;
  };
  const show = (next) => {
    const grew = next.items.length > state.items.length;
    state = next;
    draw();
    if (grew) makeThumbs(api, state.items);
  };
  el.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    const id = e.target.closest('[data-id]')?.dataset.id;
    if (act === 'select') api.invoke('ntp:selectWallpaper', id);
    if (act === 'remove') api.invoke('ntp:removeWallpaper', id);
    if (act === 'add') {
      const res = await api.invoke('ntp:addWallpapers').catch(() => ({ failed: 1 }));
      if (res?.full) toast(t('ntp.wp.full', { n: state.max }));
      else if (res?.failed) toast(t('ntp.wp.failed'));
    }
  });
  el.addEventListener('change', (e) => api.invoke('ntp:rotateWallpapers', e.target.value));
  api.on('wallpapers:changed', show);
  api.invoke('ntp:wallpapers').then(show).catch(() => {});
  return draw;
}

function renderToolbarButtons(el) {
  el.classList.add('column');
  const items = [['shields', 'shieldCheck', 'settings.toolbar.shields'], ['volume', 'volumeBoost', 'settings.toolbar.volume'], ['cookies', 'cookie', 'settings.toolbar.cookies'], ['extensions', 'puzzle', 'settings.toolbar.extensions'], ['downloads', 'download', 'settings.toolbar.downloads']];
  el.innerHTML = `
    <div class="row-text"><div class="row-title">${esc(t('settings.toolbar'))}</div><div class="row-desc">${esc(t('settings.toolbarDesc'))}</div></div>
    <div class="chips">${items.map(([key, ic, label]) => `<button type="button" class="chip-toggle" data-key="toolbar.${key}">${icon(ic, 'icon icon-s')}<span>${esc(t(label))}</span>${icon('check', 'icon icon-s tick')}</button>`).join('')}</div>`;
  el.querySelector('.chips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-key]');
    if (b) set(b.dataset.key, !get(b.dataset.key));
  });
  return () => {
    for (const b of el.querySelectorAll('[data-key]')) b.classList.toggle('on', get(b.dataset.key) !== false);
  };
}

const selectableEngines = () => Object.entries(engines).filter(([, e]) => !e.site);

function renderEngineSelect(el) {
  el.innerHTML = rowShell({ title: 'settings.engine', desc: 'settings.engineDesc' }, '<select class="input"></select>');
  const select = el.querySelector('select');
  select.addEventListener('change', () => set('search.engine', select.value));
  let key = '';
  return () => {
    const list = selectableEngines();
    const next = JSON.stringify(list.map(([id, e]) => [id, e.name]));
    if (next !== key) {
      key = next;
      select.innerHTML = list.map(([id, e]) => `<option value="${esc(id)}">${esc(e.name)}</option>`).join('');
    }
    select.value = settings.search.engine;
  };
}

const ENGINE_ERRORS = { NAME: 'settings.engineErrName', KEYWORD: 'settings.engineErrKeyword', KEYWORD_TAKEN: 'settings.engineErrTaken', URL: 'settings.engineErrUrl' };

async function engineDialog(id = null) {
  const e = id ? engines[id] : null;
  let saved = null;
  const result = await formDialog({
    title: t(e ? 'settings.engineEdit' : 'settings.engineAdd'),
    text: esc(t('settings.engineDialogText')),
    fields: [
      { name: 'name', label: t('settings.engineName'), value: e?.name || '', placeholder: 'Wikipedia (EN)' },
      { name: 'keyword', label: t('settings.engineKeyword'), value: e?.keyword || '', placeholder: 'wen' },
      { name: 'search', label: t('settings.engineUrl'), value: e?.search || '', placeholder: 'https://example.com/search?q=%s', mono: true },
    ],
    submit: t(e ? 'common.save' : 'settings.engineAddBtn'),
    validate: async (values) => {
      const res = id ? await api.invoke('engines:update', id, values) : await api.invoke('engines:add', values);
      if (res?.error) return t(ENGINE_ERRORS[res.error] || 'settings.saveError');
      saved = res;
      return null;
    },
  });
  if (result && saved) {
    engines = saved;
    refresh();
    toast(t(e ? 'settings.engineSaved' : 'settings.engineAdded', { name: result.name.trim() }));
  }
}

function renderEngines(el) {
  el.classList.add('column');
  const draw = () => {
    const list = Object.entries(engines);
    el.innerHTML = `
      <div class="row-head">
        <div class="row-text"><div class="row-title">${esc(t('settings.engines'))}</div><div class="row-desc">${esc(t('settings.enginesDesc'))}</div></div>
        <button class="btn" data-act="add">${icon('plus', 'icon icon-s')}${esc(t('settings.engineAdd'))}</button>
      </div>
      <div class="mini-list engines">${list.map(([id, e]) => `
        <div class="mini-item engine-item${id === settings.search.engine ? ' current' : ''}">
          ${e.icon ? `<span class="engine-fav"><img src="${esc(e.icon)}" alt=""></span>` : `<span class="engine-fav" data-home="${esc(e.home || e.search)}"></span>`}
          <span class="grow"><b>${esc(e.name)}</b>${id === settings.search.engine ? `<span class="pill">${esc(t('settings.engineDefault'))}</span>` : ''}${e.custom ? `<small class="mono">${esc(e.search)}</small>` : ''}</span>
          ${e.keyword ? `<kbd>@${esc(e.keyword)}</kbd>` : ''}
          <span class="engine-acts">${!e.site && id !== settings.search.engine ? `<button class="btn ghost small" data-default="${esc(id)}">${esc(t('settings.engineMakeDefault'))}</button>` : ''}${e.custom ? `<button class="icon-btn" data-edit="${esc(id)}" title="${esc(t('common.edit'))}">${icon('edit')}</button><button class="icon-btn danger" data-remove="${esc(id)}" title="${esc(t('common.remove'))}">${icon('trash')}</button>` : ''}</span>
        </div>`).join('')}
      </div>`;
    const favs = [...el.querySelectorAll('[data-home]')];
    if (favs.length) api.invoke('favicons:get', favs.map((f) => f.dataset.home)).then((icons) => {
      for (const f of favs) {
        const src = icons?.[f.dataset.home];
        f.innerHTML = src ? `<img src="${esc(src)}" alt="">` : letterTile(hostOf(f.dataset.home) || '?');
      }
    }).catch(() => {});
  };
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.act === 'add') engineDialog();
    if (b.dataset.edit) engineDialog(b.dataset.edit);
    if (b.dataset.default) set('search.engine', b.dataset.default);
    if (b.dataset.remove) {
      const name = engines[b.dataset.remove]?.name || '';
      const ok = await confirmDialog({ title: t('settings.engineRemoveTitle', { name }), confirm: t('common.remove'), danger: true });
      if (!ok) return;
      engines = await api.invoke('engines:remove', b.dataset.remove);
      refresh();
    }
  });
  let key = '';
  return () => {
    const next = JSON.stringify([engines, settings.search.engine, settings.language]);
    if (next === key) return;
    key = next;
    draw();
  };
}

function renderPasswordsRow(el) {
  el.innerHTML = rowShell({ icon: 'key', title: 'settings.passwordsManage', desc: 'settings.passwordsManageDesc' },
    `<div class="row-actions"><a class="btn primary" href="shark://passwords/">${esc(t('settings.passwordsOpen'))}</a></div>`);
}

function renderExtensionsRow(el) {
  el.innerHTML = rowShell({ icon: 'puzzle', title: 'settings.extensions', desc: 'settings.extensionsDesc' },
    `<div class="row-actions"><button class="btn" data-act="store">${icon('store', 'icon icon-s')}${esc(t('settings.extensionsStore'))}</button><a class="btn primary" href="shark://extensions/">${esc(t('settings.extensionsManage'))}</a></div>`);
  el.querySelector('[data-act="store"]').addEventListener('click', () => api.invoke('app:openStore'));
  const desc = el.querySelector('.row-desc');
  const count = async () => {
    const list = await api.invoke('ext:list').catch(() => []);
    desc.textContent = list.length ? tn('settings.extensionsCount', list.length) : t('settings.extensionsDesc');
  };
  count();
  api.on('ext:changed', count);
}

function renderDefaultBrowser(el) {
  let isDefault = false;
  const draw = () => {
    el.innerHTML = rowShell({ icon: 'globe', title: 'settings.defaultBrowser', desc: isDefault ? 'settings.defaultYes' : 'settings.defaultNo' },
      isDefault ? `<span class="pill ok">${icon('check', 'icon icon-s')}${esc(t('settings.isDefault'))}</span>` : `<button class="btn primary">${esc(t('settings.makeDefault'))}</button>`);
    el.querySelector('button')?.addEventListener('click', async () => {
      isDefault = await api.invoke('app:setDefault').catch(() => false);
      draw();
    });
  };
  api.invoke('app:info').then((info) => {
    isDefault = info.isDefault;
    draw();
  });
  draw();
}

function renderHomePage(el) {
  el.innerHTML = rowShell({ title: 'settings.homePage', desc: 'settings.homePageDesc' }, `<input class="input" style="width:280px" spellcheck="false">`);
  const input = el.querySelector('input');
  input.addEventListener('change', () => {
    let v = input.value.trim();
    if (!v) v = 'shark://newtab/';
    else if (!/^(https?|shark):/i.test(v)) v = `https://${v}`;
    try {
      new URL(v);
      set('homePage', v);
    } catch {
      toast(t('ntp.invalidUrl'));
    }
  });
  return () => {
    if (document.activeElement !== input) input.value = settings.homePage;
  };
}

function renderShieldsDown(el) {
  el.classList.add('column');
  const draw = async () => {
    const { shieldsDown } = await api.invoke('sites:list');
    el.innerHTML = `
      <div class="row-text"><div class="row-title">${esc(t('settings.shieldsDown'))}</div><div class="row-desc">${esc(t('settings.shieldsDownDesc'))}</div></div>
      ${shieldsDown.length ? `<div class="mini-list">${shieldsDown.map((h) => `<div class="mini-item">${icon('shieldOff', 'icon icon-s')}<span class="grow">${esc(h)}</span><button class="icon-btn danger" data-host="${esc(h)}" title="${esc(t('common.remove'))}">${icon('close')}</button></div>`).join('')}</div>` : `<div class="row-desc faint">${esc(t('settings.none'))}</div>`}`;
    for (const b of el.querySelectorAll('[data-host]')) {
      b.addEventListener('click', async () => {
        await api.invoke('sites:setShields', b.dataset.host, true);
        draw();
      });
    }
  };
  draw();
}

function renderStatsReset(el) {
  el.innerHTML = rowShell({ title: 'settings.resetStats', desc: 'settings.resetStatsDesc' }, `<button class="btn">${esc(t('settings.reset'))}</button>`);
  el.querySelector('button').addEventListener('click', async () => {
    if (await confirmDialog({ title: t('settings.resetStats'), text: t('settings.resetStatsConfirm'), confirm: t('settings.reset'), danger: true })) {
      await api.invoke('stats:reset');
      toast(t('settings.statsResetDone'));
    }
  });
}

function renderClearData(el) {
  el.classList.add('clickable');
  el.innerHTML = rowShell({ icon: 'trash', title: 'settings.clearData', desc: 'settings.clearDataDesc' }, icon('forward', 'icon chev'));
  el.addEventListener('click', () => clearDataDialog());
}

async function clearDataDialog() {
  const ranges = [['hour', t('settings.range.hour')], ['day', t('settings.range.day')], ['week', t('settings.range.week')], ['month', t('settings.range.month')], ['all', t('settings.range.all')]];
  const result = await checklistDialog({
    title: t('settings.clearData'),
    extra: `<label class="field" style="display:flex;flex-direction:column;gap:6px;margin-bottom:8px;font-weight:550;font-size:12.5px;color:var(--text-2)"><span>${esc(t('settings.range'))}</span><select class="input" name="range">${ranges.map(([v, l]) => `<option value="${v}"${v === 'all' ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`,
    options: [
      { name: 'history', label: t('settings.clear.history'), hint: t('settings.clear.historyHint'), checked: true },
      { name: 'cookies', label: t('settings.clear.cookies'), hint: t('settings.clear.cookiesHint'), checked: true },
      { name: 'cache', label: t('settings.clear.cache'), hint: t('settings.clear.cacheHint'), checked: true },
      { name: 'downloads', label: t('settings.clear.downloads'), checked: false },
      { name: 'siteSettings', label: t('settings.clear.siteSettings'), hint: t('settings.clear.siteSettingsHint'), checked: false },
    ],
    submit: t('settings.clearNow'),
    danger: true,
  });
  if (!result) return;
  const span = { hour: 3600e3, day: 86400e3, week: 7 * 86400e3, month: 30 * 86400e3, all: 0 }[result.range] || 0;
  await api.invoke('browsingData:clear', { ...result, since: span ? Date.now() - span : 0 });
  toast(t('settings.cleared'));
}

function renderSiteExceptions(el) {
  el.classList.add('column');
  const label = (v) => t(`settings.perm.${v}`);
  const draw = async () => {
    const { permissions } = await api.invoke('sites:list');
    const origins = Object.entries(permissions);
    el.innerHTML = `
      <div class="row-text"><div class="row-title">${esc(t('settings.siteExceptions'))}</div><div class="row-desc">${esc(t('settings.siteExceptionsDesc'))}</div></div>
      ${origins.length ? `<div class="mini-list">${origins.map(([origin, perms]) => `
        <div class="mini-item"><span class="grow">${esc(origin.replace(/^https:\/\//, ''))}</span>
          <span class="perms">${Object.entries(perms).map(([p, v]) => `<span class="pill ${v === 'allow' ? 'ok' : 'bad'}">${esc(t(`permission.${p}`))}: ${esc(label(v))}</span>`).join('')}</span>
          <button class="icon-btn danger" data-origin="${esc(origin)}" title="${esc(t('common.reset'))}">${icon('trash')}</button></div>`).join('')}</div>` : `<div class="row-desc faint">${esc(t('settings.none'))}</div>`}`;
    for (const b of el.querySelectorAll('[data-origin]')) {
      b.addEventListener('click', async () => {
        await api.invoke('sites:reset', b.dataset.origin);
        draw();
      });
    }
  };
  draw();
}

function renderTorStatus(el) {
  let status = null;
  const draw = () => {
    const state = status?.state || 'stopped';
    const text = state === 'ready' ? t('tor.connected')
      : state === 'starting' ? `${t('tor.connecting')} ${status.progress || 0}%`
        : state === 'error' ? (status.error === 'TOR_NOT_FOUND' ? t('tor.notFound') : t('tor.errorTitle'))
          : status?.binary ? t('settings.torIdle') : t('tor.notFound');
    el.innerHTML = `<div class="row-icon">${icon('onion')}</div>
      <div class="row-text"><div class="row-title" style="display:flex;align-items:center;gap:8px"><i class="tor-dot ${esc(state)}"></i>${esc(text)}</div>
      <div class="row-desc">${esc(status?.binary ? t('settings.torBundled') : t('settings.torMissing'))}</div></div>
      <button class="btn primary">${icon('onion', 'icon icon-s')}${esc(t('menu.newTorWindow'))}</button>`;
    el.querySelector('button').addEventListener('click', () => api.invoke('win:new', 'tor'));
  };
  api.invoke('tor:status').then((s) => { status = s; draw(); }).catch(draw);
  api.on('tor:status', (s) => { status = s; draw(); });
  draw();
}

function renderTorPath(el) {
  el.innerHTML = rowShell({ title: 'settings.torPath', desc: 'settings.torPathDesc' }, `<input class="input mono" style="width:280px" spellcheck="false" placeholder="${esc(t('settings.torPathAuto'))}">`);
  const input = el.querySelector('input');
  input.addEventListener('change', () => set('tor.binaryPath', input.value.trim()));
  return () => {
    if (document.activeElement !== input) input.value = settings.tor.binaryPath;
  };
}

function renderClaudeKey(el) {
  const update = () => {
    const has = settings.claude.hasKey;
    el.innerHTML = `<div class="row-icon">${icon('key')}</div>
      <div class="row-text"><div class="row-title">${esc(t('settings.claudeKey'))}</div>
        <div class="row-desc">${esc(t('settings.claudeKeyDesc'))} <a data-link="https://platform.claude.com/settings/keys">${esc(t('settings.claudeGetKey'))}</a></div>
        <div class="key-status">${has ? `<span class="pill ok">${icon('lock', 'icon icon-s')}${esc(t('settings.claudeKeySaved'))}</span>` : `<span class="pill">${esc(t('settings.claudeKeyNone'))}</span>`}</div>
      </div>
      <div class="row-actions">${has ? `<button class="btn" data-act="remove">${esc(t('common.remove'))}</button>` : ''}<button class="btn primary" data-act="set">${esc(has ? t('settings.claudeChangeKey') : t('settings.claudeAddKey'))}</button></div>`;
    el.querySelector('[data-link]').addEventListener('click', (e) => api.invoke('app:openExternal', e.currentTarget.dataset.link));
    el.querySelector('[data-act="set"]').addEventListener('click', async () => {
      const result = await formDialog({
        title: t('settings.claudeKey'),
        text: `${esc(t('settings.claudeKeyDialog'))}`,
        fields: [{ name: 'key', label: t('settings.claudeKey'), type: 'password', placeholder: 'sk-ant-…', mono: true }],
        validate: ({ key }) => (!key.trim() || /\s/.test(key.trim()) || key.trim().length < 20 ? t('settings.claudeKeyInvalid') : null),
      });
      if (!result) return;
      try {
        await api.invoke('claude:setKey', result.key);
        settings = await api.invoke('settings:get');
        toast(t('settings.claudeKeyStored'));
        refresh();
      } catch {
        toast(t('settings.claudeKeyInvalid'));
      }
    });
    el.querySelector('[data-act="remove"]')?.addEventListener('click', async () => {
      if (!await confirmDialog({ title: t('settings.claudeRemoveKey'), text: t('settings.claudeRemoveKeyText'), confirm: t('common.remove'), danger: true })) return;
      await api.invoke('claude:setKey', '');
      settings = await api.invoke('settings:get');
      refresh();
    });
  };
  return update;
}

function renderDownloadDir(el) {
  el.innerHTML = rowShell({ icon: 'folder', title: 'settings.downloadDir' }, `<button class="btn">${esc(t('settings.change'))}</button>`);
  const desc = document.createElement('div');
  desc.className = 'row-desc path';
  el.querySelector('.row-text').append(desc);
  el.querySelector('button').addEventListener('click', async () => {
    const dir = await api.invoke('settings:chooseFolder');
    if (dir) settings = await api.invoke('settings:get');
    refresh();
  });
  return () => {
    const custom = settings.downloads.directory;
    desc.textContent = custom || t('settings.downloadDirDefault');
    desc.classList.toggle('path', Boolean(custom));
  };
}

function widevineText(w) {
  if (!w) return '';
  if (w.state === 'ready' && w.version) return w.version;
  return t(`settings.widevine.${w.state}`);
}

function renderAbout(el) {
  el.className = '';
  let info = null;
  let update = { status: 'idle' };
  const draw = () => {
    const u = update;
    let line;
    switch (u.status) {
      case 'dev': line = `<span class="pill">${esc(t('settings.update.dev'))}</span>`; break;
      case 'checking': line = `<span class="spinner"></span><span>${esc(t('settings.update.checking'))}</span>`; break;
      case 'available': line = `<span class="pill accent">${esc(t('settings.update.available', { v: u.version }))}</span><button class="btn primary" data-act="download">${esc(t(u.manual ? 'settings.update.downloadPage' : 'settings.update.download'))}</button>`; break;
      case 'downloading': line = `<span class="spinner"></span><span>${esc(t('settings.update.downloading', { p: u.percent || 0 }))}</span>`; break;
      case 'ready': line = `<span class="pill ok">${esc(t('settings.update.ready', { v: u.version }))}</span><button class="btn primary" data-act="install">${esc(t('update.restart'))}</button>`; break;
      case 'latest': line = `<span class="pill ok">${icon('check', 'icon icon-s')}${esc(t('settings.update.latest'))}</span><button class="btn ghost" data-act="check">${esc(t('settings.update.check'))}</button>`; break;
      case 'error': line = `<span class="pill bad" title="${esc(u.error || '')}">${esc(t('settings.update.error'))}</span><button class="btn" data-act="check">${esc(t('settings.update.retry'))}</button>`; break;
      default: line = `<button class="btn" data-act="check">${esc(t('settings.update.check'))}</button>`;
    }
    el.innerHTML = `
      <div class="about">
        <img src="/assets/logo.svg" alt="">
        <div class="grow">
          <div class="name">Shark</div>
          <div class="ver">${esc(t('settings.version', { v: info?.version || '…' }))} · Chromium ${esc(info?.chrome || '…')}</div>
          <div class="update-line" style="margin-top:10px">${line}</div>
        </div>
        <button class="btn ghost" data-act="news">${icon('spark', 'icon icon-s')}${esc(t('whatsnew.title'))}</button>
        <button class="btn ghost" data-link="https://github.com/nahekk/SharkBrowser">${icon('github', 'icon icon-s')}GitHub</button>
      </div>
      <div class="kv">
        <b>Chromium</b><span>${esc(info?.chrome || '')}</span>
        <b>Electron</b><span>${esc(info?.electron || '')}</span>
        <b>V8</b><span>${esc(info?.v8 || '')}</span>
        <b>Widevine</b><span>${esc(widevineText(info?.widevine))}</span>
        <b>${esc(t('settings.platform'))}</b><span>${esc(info?.platform || '')}</span>
        ${info && !info.sandbox ? `<b>${esc(t('settings.sandbox'))}</b><span class="warn-text">${esc(t('settings.sandboxOff'))}</span>` : ''}
        <b>${esc(t('settings.profilePath'))}</b><span>${esc(info?.userData || '')}</span>
        <b>${esc(t('settings.license'))}</b><span>MIT</span>
      </div>`;
    el.querySelector('[data-link]').addEventListener('click', (e) => api.invoke('app:openExternal', `${e.currentTarget.dataset.link}`));
    el.querySelector('[data-act="news"]').addEventListener('click', async () => {
      await api.invoke('settings:set', 'newTab.whatsNewSeen', '');
      window.open('shark://newtab/', '_blank');
    });
    el.querySelector('[data-act="check"]')?.addEventListener('click', async () => { update = await api.invoke('update:check'); draw(); });
    el.querySelector('[data-act="download"]')?.addEventListener('click', () => api.invoke('update:download'));
    el.querySelector('[data-act="install"]')?.addEventListener('click', () => api.invoke('update:install'));
  };
  Promise.all([api.invoke('app:info'), api.invoke('update:status')]).then(([i, u]) => {
    info = i;
    update = u;
    draw();
    renderSideFoot(i);
  });
  api.on('update:status', (u) => { update = u; draw(); });
  draw();
}

const DISCORD = '@nah.og';
const SITE = 'sha.best';

/** Bottom of the sidebar: versions, contact, what Shark is built on, the website. */
function renderSideFoot(info) {
  const foot = $('side-foot');
  foot.innerHTML = `
    <div class="sf-line">Shark ${esc(info.version)} · Chromium ${esc(info.chrome.split('.')[0])}</div>
    <div class="sf-line">${esc(t('settings.foot.contact', { handle: '\u0000' })).replace('\u0000', `<button type="button" class="sf-handle" title="${esc(t('common.copy'))}">${esc(DISCORD)}</button>`)}</div>
    <div class="sf-line">${esc(t('settings.foot.using'))}</div>
    <a class="sf-site" href="https://${SITE}/" target="_blank" rel="noopener">${esc(SITE)}</a>`;
  foot.querySelector('.sf-handle').addEventListener('click', async (e) => {
    const b = e.currentTarget;
    try {
      await navigator.clipboard.writeText(DISCORD);
      toast(t('settings.foot.copied', { handle: DISCORD }));
      b.classList.remove('copied');
      void b.offsetWidth;
      b.classList.add('copied');
    } catch { /* no clipboard access */ }
  });
}

/* ------------------------------------------------------------------ */
/* Search filter + scroll spy                                         */
/* ------------------------------------------------------------------ */

function setupFilter() {
  const input = $('filter');
  const apply = () => {
    const q = input.value.trim().toLowerCase();
    document.body.classList.toggle('filtering', Boolean(q));
    if (!q) {
      for (const el of document.querySelectorAll('.filtered-out')) el.classList.remove('filtered-out');
      $('no-results').hidden = true;
      openSection(current, { keepScroll: true });
      return;
    }
    let any = false;
    for (const sec of document.querySelectorAll('#sections .section')) {
      const section = SECTIONS.find((s) => s.id === sec.id);
      const titleHit = sec.querySelector('.section-title').textContent.toLowerCase().includes(q);
      let visible = 0;
      for (const card of sec.querySelectorAll('.card')) {
        let hits = 0;
        for (const row of card.querySelectorAll(':scope > .row')) {
          const hit = titleHit || row.textContent.toLowerCase().includes(q);
          row.classList.toggle('filtered-out', !hit);
          if (hit && !row.hidden) hits++;
        }
        if (section.panel && (titleHit || t(section.sub).toLowerCase().includes(q))) hits = 1;
        card.classList.toggle('filtered-out', !hits);
        const label = card.previousElementSibling;
        if (label?.classList.contains('group-label')) label.classList.toggle('filtered-out', !hits);
        visible += hits;
      }
      if (visible && section.panel && !section.built) {
        section.built = true;
        section.panel(sec.querySelector('.card'));
      }
      sec.hidden = !visible;
      if (visible) any = true;
    }
    $('no-results').hidden = any;
  };
  input.addEventListener('input', debounce(apply, 80));
  return () => {
    if (!input.value) return;
    input.value = '';
    apply();
  };
}

function setupNavigation(clearFilter) {
  const go = () => openSection(location.hash.slice(1));
  addEventListener('hashchange', go);
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href^="#"]');
    if (!a) return;
    e.preventDefault();
    clearFilter();
    if (a.hash === location.hash) go();
    else {
      history.replaceState(null, '', a.hash);
      go();
    }
  });
  go();
}

async function init() {
  settings = await initPage();
  engines = await api.invoke('settings:engines');
  buildSections();
  applyIcons();
  refresh();
  setupNavigation(setupFilter());
  api.on('settings:changed', (next) => {
    settings = next;
    refresh();
  });
  api.on('engines:changed', (list) => {
    engines = list;
    refresh();
  });
  revealPage();
}

init().catch((err) => {
  console.error(err);
  document.body.classList.remove('loading');
});
