// shark://passwords: saved passwords and addresses, password checkup, vault settings.
import { t, dateLocale } from '/shared/i18n.js';
import { icon } from '/shared/icons.js';
import { esc, debounce, hostOf, letterTile } from '/shared/util.js';
import { api, initPage, revealPage, renderLibrarySidebar, toast, confirmDialog, formDialog } from '/shared/page.js';

const $ = (id) => document.getElementById(id);
let state = null; // vault state
let data = { logins: [], addresses: [], never: [] };
let icons = {};
let query = '';
let tab = 'logins';
let checkup = null;
let breaches = null;
const revealed = new Map(); // id -> { password, timer }

const siteName = (origin) => origin.replace(/^https:\/\//, '').replace(/^www\./, '');
/** What a login is called in the list (and sorted by): its title, else its site. */
const labelOf = (l) => (l.title && l.title !== hostOf(l.origin) ? l.title : siteName(l.origin));
const fmtDate = (ms) => (ms ? new Date(ms).toLocaleDateString(dateLocale(), { day: 'numeric', month: 'short', year: 'numeric' }) : '—');

/* ------------------------------------------------------------------ */
/* Loading                                                            */
/* ------------------------------------------------------------------ */

async function load() {
  state = await api.invoke('passwords:state');
  $('locked').hidden = !state.locked;
  $('content').hidden = state.locked;
  $('search-wrap').hidden = state.locked;
  if (state.locked) {
    setTimeout(() => $('unlock-input').focus(), 50);
    return;
  }
  data = await api.invoke('passwords:list');
  const urls = [...new Set(data.logins.map((l) => `${l.origin}/`))];
  if (urls.length) icons = { ...icons, ...(await api.invoke('favicons:get', urls.slice(0, 400)).catch(() => ({}))) };
  checkup = await api.invoke('passwords:checkup').catch(() => null);
  render();
}

function render() {
  $('count-logins').textContent = data.logins.length || '';
  $('count-addresses').textContent = data.addresses.length || '';
  for (const b of $('tabs').querySelectorAll('[data-tab]')) b.classList.toggle('on', b.dataset.tab === tab);
  for (const p of document.querySelectorAll('.tab-pane')) p.hidden = p.id !== `pane-${tab}`;
  $('add-btn').hidden = tab !== 'logins' && tab !== 'addresses';
  $('add-label').textContent = t(tab === 'addresses' ? 'passwords.addAddress' : 'passwords.add');
  $('search-wrap').hidden = tab !== 'logins';
  if (tab === 'logins') renderLogins();
  if (tab === 'addresses') renderAddresses();
  if (tab === 'checkup') renderCheckup();
  if (tab === 'settings') renderSettings();
}

/* ------------------------------------------------------------------ */
/* Passwords                                                          */
/* ------------------------------------------------------------------ */

function loginRow(l, { flags = true } = {}) {
  const shown = revealed.get(l.id);
  const fav = icons[`${l.origin}/`] ? `<img src="${esc(icons[`${l.origin}/`])}" alt="">` : letterTile(hostOf(l.origin) || '?');
  const badges = [];
  if (flags && checkup?.reused.includes(l.id)) badges.push(`<span class="pill warn">${esc(t('passwords.reusedBadge'))}</span>`);
  if (flags && breaches?.[l.id]) badges.push(`<span class="pill bad">${esc(t('passwords.leakedBadge'))}</span>`);
  return `<div class="login" data-id="${esc(l.id)}">
    <span class="fav">${fav}</span>
    <div class="who">
      <div class="site" title="${esc(l.origin)}">${esc(labelOf(l))}</div>
      <div class="user"><span class="name">${esc(l.username || t('autofill.noUsername'))}</span><span class="strength s${l.strength}" title="${esc(t(`passwords.strength${l.strength}`))}"><i></i><i></i><i></i><i></i></span></div>
      ${l.note ? `<div class="note">${esc(l.note)}</div>` : ''}
    </div>
    <div class="secret${shown ? ' shown' : ''}">${shown ? esc(shown.password) : '••••••••••'}</div>
    <div class="badges">${badges.join('')}</div>
    <div class="acts">
      <button class="icon-btn" data-act="reveal" title="${esc(t(shown ? 'passwords.hide' : 'passwords.show'))}">${icon(shown ? 'eyeOff' : 'eye')}</button>
      <button class="icon-btn" data-act="copyUser" title="${esc(t('passwords.copyUsername'))}">${icon('user')}</button>
      <button class="icon-btn" data-act="copyPass" title="${esc(t('passwords.copyPassword'))}">${icon('copy')}</button>
      <button class="icon-btn" data-act="open" title="${esc(t('passwords.openSite'))}">${icon('external')}</button>
      <button class="icon-btn" data-act="edit" title="${esc(t('common.edit'))}">${icon('edit')}</button>
      <button class="icon-btn danger" data-act="delete" title="${esc(t('common.remove'))}">${icon('trash')}</button>
    </div>
  </div>`;
}

function renderLogins() {
  const q = query.toLowerCase();
  const list = data.logins
    .filter((l) => !q || `${l.origin} ${l.username} ${l.title} ${l.note}`.toLowerCase().includes(q))
    .sort((a, b) => labelOf(a).localeCompare(labelOf(b), undefined, { sensitivity: 'base' }) || a.username.localeCompare(b.username));
  $('logins').innerHTML = list.map((l) => loginRow(l)).join('');
  $('logins-empty').hidden = list.length > 0;
  $('logins-empty-title').textContent = q ? t('passwords.noResults') : t('passwords.emptyTitle');
  $('logins-empty-text').textContent = q ? '' : t('passwords.emptyText');
}

async function loginAction(act, l) {
  if (act === 'reveal') {
    const cur = revealed.get(l.id);
    if (cur) {
      clearTimeout(cur.timer);
      revealed.delete(l.id);
    } else {
      const password = await api.invoke('passwords:reveal', l.id).catch(() => null);
      if (password == null) return;
      // Hidden again after 30 seconds.
      const timer = setTimeout(() => { revealed.delete(l.id); render(); }, 30e3);
      revealed.set(l.id, { password, timer });
    }
    render();
  }
  if (act === 'copyUser') {
    await api.invoke('passwords:copy', l.id, 'username');
    toast(t('passwords.usernameCopied'));
  }
  if (act === 'copyPass') {
    await api.invoke('passwords:copy', l.id, 'password');
    toast(t('passwords.passwordCopied'));
  }
  if (act === 'open') window.open(`${l.origin}/`, '_blank');
  if (act === 'edit') editLogin(l);
  if (act === 'delete') {
    const ok = await confirmDialog({ title: t('passwords.deleteTitle'), text: t('passwords.deleteText', { site: siteName(l.origin), user: l.username || t('autofill.noUsername') }), confirm: t('common.remove'), danger: true });
    if (!ok) return;
    await api.invoke('passwords:remove', l.id);
    toast(t('passwords.deleted'));
  }
}

async function editLogin(l = null) {
  const password = l ? await api.invoke('passwords:reveal', l.id).catch(() => '') : '';
  const fields = [
    { name: 'url', label: t('passwords.site'), value: l ? `${l.origin}/` : '', placeholder: 'https://example.com' },
    { name: 'username', label: t('passwords.username'), value: l?.username || '' },
    { name: 'password', label: t('passwords.password'), value: password || '', type: 'password', mono: true },
    { name: 'note', label: t('passwords.note'), value: l?.note || '' },
  ];
  const pending = formDialog({
    title: t(l ? 'passwords.editTitle' : 'passwords.addTitle'),
    fields,
    validate: (v) => {
      if (!v.url.trim()) return t('passwords.errUrl');
      if (!v.password) return t('passwords.errPassword');
      return null;
    },
  });
  addGenerator();
  const values = await pending;
  if (!values) return;
  try {
    await api.invoke('passwords:save', { id: l?.id, url: values.url, username: values.username, password: values.password, note: values.note, title: l?.title });
    toast(t(l ? 'passwords.updatedToast' : 'passwords.savedToast'));
  } catch (err) {
    const code = String(err.message);
    toast(code.includes('EXISTS') ? t('passwords.errExists') : code.includes('URL') ? t('passwords.errUrl') : t('passwords.errSave'));
  }
}

/** Adds "Show" and "Generate" under the password field of the open dialog. */
function addGenerator() {
  setTimeout(() => {
    const input = document.querySelector('.dialog input[name="password"]');
    if (!input) return;
    const row = document.createElement('div');
    row.className = 'gen-row';
    row.innerHTML = `<button type="button" class="btn ghost" data-g="show">${icon('eye', 'icon icon-s')}${esc(t('passwords.show'))}</button><button type="button" class="btn ghost" data-g="gen">${icon('sparkles', 'icon icon-s')}${esc(t('passwords.generate'))}</button>`;
    input.closest('label').after(row);
    row.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-g]');
      if (!b) return;
      if (b.dataset.g === 'show') input.type = input.type === 'password' ? 'text' : 'password';
      if (b.dataset.g === 'gen') {
        input.value = await api.invoke('passwords:generate', 18);
        input.type = 'text';
      }
    });
  }, 0);
}

/* ------------------------------------------------------------------ */
/* Addresses                                                          */
/* ------------------------------------------------------------------ */

const ADDRESS_FIELDS = ['name', 'organization', 'street', 'city', 'postal', 'region', 'country', 'phone', 'email'];

function renderAddresses() {
  $('addresses').innerHTML = data.addresses.map((a) => `
    <div class="addr" data-id="${esc(a.id)}">
      <b>${esc(a.name || a.organization || a.email || '—')}</b>
      <div>${[a.organization && a.name ? a.organization : '', a.street, [a.postal, a.city].filter(Boolean).join(' '), [a.region, a.country].filter(Boolean).join(', ')].filter(Boolean).map(esc).join('<br>')}</div>
      <div>${[a.phone, a.email].filter(Boolean).map(esc).join(' · ')}</div>
      <div class="acts"><button class="icon-btn" data-act="edit" title="${esc(t('common.edit'))}">${icon('edit')}</button><button class="icon-btn danger" data-act="delete" title="${esc(t('common.remove'))}">${icon('trash')}</button></div>
    </div>`).join('');
  $('addresses-empty').hidden = data.addresses.length > 0;
}

async function editAddress(a = null) {
  const values = await formDialog({
    title: t(a ? 'passwords.editAddress' : 'passwords.addAddress'),
    fields: ADDRESS_FIELDS.map((k) => ({ name: k, label: t(`address.${k}`), value: a?.[k] || '' })),
    validate: (v) => (ADDRESS_FIELDS.some((k) => v[k].trim()) ? null : t('passwords.errAddress')),
  });
  if (!values) return;
  await api.invoke('passwords:addressSave', { ...values, id: a?.id });
  toast(t('passwords.addressSaved'));
}

/* ------------------------------------------------------------------ */
/* Checkup                                                            */
/* ------------------------------------------------------------------ */

function renderCheckup() {
  const el = $('pane-checkup');
  const weak = data.logins.filter((l) => checkup?.weak.includes(l.id));
  const reused = data.logins.filter((l) => checkup?.reused.includes(l.id));
  const leaked = breaches ? data.logins.filter((l) => breaches[l.id]) : [];
  const card = (n, label, cls, extra = '') => `<div class="check-card ${n ? cls : 'ok'}"><div class="num">${n}</div><div class="lbl">${esc(label)}</div>${extra}</div>`;
  const list = (title, items) => (items.length ? `<div class="check-title">${esc(title)}</div><div class="card list">${items.map((l) => loginRow(l, { flags: false })).join('')}</div>` : '');
  el.innerHTML = `
    <div class="check-hero">
      ${card(weak.length, t('passwords.weak'), 'bad')}
      ${card(reused.length, t('passwords.reused'), 'warn')}
      ${breaches ? card(leaked.length, t('passwords.leaked'), 'bad') : `<div class="check-card"><div class="num">?</div><div class="lbl">${esc(t('passwords.leaked'))}</div><button class="btn" data-act="breach">${icon('shieldCheck', 'icon icon-s')}${esc(t('passwords.checkLeaks'))}</button></div>`}
    </div>
    <p class="check-note">${esc(t('passwords.leakNote'))}</p>
    ${!data.logins.length ? `<div class="empty"><div>${icon('shieldCheck')}</div><h3>${esc(t('passwords.emptyTitle'))}</h3></div>` : ''}
    ${!weak.length && !reused.length && (!breaches || !leaked.length) && data.logins.length ? `<div class="empty"><div>${icon('shieldCheck')}</div><h3>${esc(t('passwords.allGood'))}</h3></div>` : ''}
    ${list(t('passwords.leaked'), leaked)}
    ${list(t('passwords.weak'), weak)}
    ${list(t('passwords.reused'), reused)}`;
  el.querySelector('[data-act="breach"]')?.addEventListener('click', async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    b.innerHTML = `<span class="spinner"></span>${esc(t('passwords.checking'))}`;
    try {
      breaches = await api.invoke('passwords:breachCheck');
    } catch {
      toast(t('passwords.leakFailed'));
      b.disabled = false;
      b.textContent = t('passwords.checkLeaks');
      return;
    }
    renderCheckup();
  });
}

/* ------------------------------------------------------------------ */
/* Settings                                                           */
/* ------------------------------------------------------------------ */

function renderSettings() {
  const el = $('pane-settings');
  const master = state.mode === 'master';
  const protection = master ? t('passwords.protMaster') : state.mode === 'os' ? t('passwords.protOs') : t('passwords.protPlain');
  const lockOpts = [0, 1, 5, 15, 30, 60, 240].map((n) => `<option value="${n}"${n === state.autoLockMinutes ? ' selected' : ''}>${esc(n ? t('unit.minutes', { n }) : t('passwords.never'))}</option>`).join('');
  el.innerHTML = `
    <div class="card">
      <div class="row">
        <div class="row-text"><div class="row-title">${esc(t('passwords.masterTitle'))}</div><div class="row-desc">${esc(protection)}</div></div>
        <div class="row-actions">
          ${master ? `<button class="btn" data-act="changeMaster">${esc(t('passwords.changeMaster'))}</button><button class="btn ghost danger" data-act="removeMaster">${esc(t('common.remove'))}</button>` : `<button class="btn primary" data-act="setMaster">${esc(t('passwords.setMaster'))}</button>`}
        </div>
      </div>
      ${master ? `<div class="row">
        <div class="row-text"><div class="row-title">${esc(t('passwords.autoLock'))}</div><div class="row-desc">${esc(t('passwords.autoLockDesc'))}</div></div>
        <select class="input" data-act="autoLock">${lockOpts}</select>
      </div>
      <div class="row">
        <div class="row-text"><div class="row-title">${esc(t('passwords.lockNow'))}</div></div>
        <button class="btn" data-act="lock">${icon('lock', 'icon icon-s')}${esc(t('passwords.lockNow'))}</button>
      </div>` : ''}
    </div>
    <div class="card">
      <div class="row">
        <div class="row-text"><div class="row-title">${esc(t('passwords.import'))}</div><div class="row-desc">${esc(t('passwords.importDesc'))}</div></div>
        <button class="btn" data-act="import">${icon('import', 'icon icon-s')}${esc(t('passwords.importBtn'))}</button>
      </div>
      <div class="row">
        <div class="row-text"><div class="row-title">${esc(t('passwords.export'))}</div><div class="row-desc">${esc(t('passwords.exportDesc'))}</div></div>
        <button class="btn" data-act="export">${icon('download', 'icon icon-s')}${esc(t('passwords.exportBtn'))}</button>
      </div>
      <div class="row">
        <div class="row-text"><div class="row-title">${esc(t('passwords.autofillSettings'))}</div><div class="row-desc">${esc(t('passwords.autofillSettingsDesc'))}</div></div>
        <a class="btn" href="shark://settings/#passwords">${esc(t('passwords.openSettings'))}</a>
      </div>
    </div>
    <div class="card">
      <div class="row column">
        <div class="row-text"><div class="row-title">${esc(t('passwords.neverTitle'))}</div><div class="row-desc">${esc(t('passwords.neverDesc'))}</div></div>
        ${data.never.length ? `<div class="mini-list">${data.never.map((o) => `<div class="mini-item"><span class="grow">${esc(siteName(o))}</span><button class="icon-btn" data-never="${esc(o)}" title="${esc(t('common.remove'))}">${icon('close')}</button></div>`).join('')}</div>` : `<div class="row-desc">${esc(t('passwords.neverEmpty'))}</div>`}
      </div>
    </div>`;
}

async function settingsAction(act, target) {
  if (act === 'setMaster' || act === 'changeMaster') {
    const change = act === 'changeMaster';
    const values = await formDialog({
      title: t(change ? 'passwords.changeMaster' : 'passwords.setMaster'),
      text: esc(t('passwords.masterText')),
      fields: [
        ...(change ? [{ name: 'current', label: t('passwords.currentMaster'), type: 'password' }] : []),
        { name: 'next', label: t('passwords.newMaster'), type: 'password' },
        { name: 'confirm', label: t('passwords.confirmMaster'), type: 'password' },
      ],
      validate: (v) => {
        if (v.next.length < 8) return t('passwords.errShort');
        if (v.next !== v.confirm) return t('passwords.errMismatch');
        return null;
      },
    });
    if (!values) return;
    const res = await api.invoke('passwords:setMaster', values.current || '', values.next);
    toast(res.ok ? t('passwords.masterSet') : t(res.error === 'WRONG_PASSWORD' ? 'passwords.wrongPassword' : 'passwords.errSave'));
  }
  if (act === 'removeMaster') {
    const values = await formDialog({
      title: t('passwords.removeMaster'),
      text: esc(t('passwords.removeMasterText')),
      fields: [{ name: 'current', label: t('passwords.currentMaster'), type: 'password' }],
      submit: t('common.remove'),
    });
    if (!values) return;
    const res = await api.invoke('passwords:setMaster', values.current, '');
    toast(res.ok ? t('passwords.masterRemoved') : t('passwords.wrongPassword'));
  }
  if (act === 'lock') await api.invoke('passwords:lock');
  if (act === 'import') {
    const res = await api.invoke('passwords:import').catch(() => ({ error: 'FORMAT' }));
    if (!res) return;
    if (res.error) toast(t('passwords.importFailed'));
    else toast(t('passwords.imported', { added: res.added, updated: res.updated }));
  }
  if (act === 'export') {
    const ok = await confirmDialog({ title: t('passwords.exportTitle'), text: t('passwords.exportWarn'), confirm: t('passwords.exportBtn'), danger: true });
    if (ok && await api.invoke('passwords:export')) toast(t('passwords.exported'));
  }
  if (act === 'never') await api.invoke('passwords:neverRemove', target);
}

/* ------------------------------------------------------------------ */

function setup() {
  $('unlock-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('unlock-input');
    const ok = await api.invoke('passwords:unlock', input.value);
    $('unlock-error').hidden = ok;
    if (ok) input.value = '';
    else input.select();
  });
  $('tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    tab = b.dataset.tab;
    history.replaceState(null, '', tab === 'logins' ? location.pathname : `#${tab}`);
    render();
  });
  $('filter').addEventListener('input', debounce((e) => {
    query = e.target.value.trim();
    renderLogins();
  }, 80));
  $('add-btn').addEventListener('click', () => (tab === 'addresses' ? editAddress() : editLogin()));
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (b) {
      const row = b.closest('.login');
      if (row) {
        const l = data.logins.find((x) => x.id === row.dataset.id);
        if (l) loginAction(b.dataset.act, l);
        return;
      }
      const addr = b.closest('.addr');
      if (addr) {
        const a = data.addresses.find((x) => x.id === addr.dataset.id);
        if (!a) return;
        if (b.dataset.act === 'edit') editAddress(a);
        if (b.dataset.act === 'delete') {
          confirmDialog({ title: t('passwords.deleteAddress'), confirm: t('common.remove'), danger: true }).then((ok) => ok && api.invoke('passwords:addressRemove', a.id));
        }
        return;
      }
      if (b.closest('#pane-settings') && b.tagName === 'BUTTON') settingsAction(b.dataset.act);
    }
    const never = e.target.closest('[data-never]');
    if (never) settingsAction('never', never.dataset.never);
  });
  document.addEventListener('change', async (e) => {
    if (e.target.dataset.act === 'autoLock') {
      await api.invoke('settings:set', 'passwords.autoLockMinutes', Number(e.target.value));
      state = await api.invoke('passwords:state');
    }
  });
  api.on('passwords:changed', debounce(load, 60));
}

async function init() {
  await initPage();
  renderLibrarySidebar($('side'), 'passwords');
  const hash = location.hash.slice(1);
  if (['addresses', 'checkup', 'settings'].includes(hash)) tab = hash;
  setup();
  await load();
  revealPage();
}

init().catch((err) => {
  console.error(err);
  document.body.classList.remove('loading');
});
