// Moving to Shark from another browser: used by Settings > Import and by the welcome window.
import { icon } from './icons.js';
import { t, tn, formatNumber } from './i18n.js';
import { esc, letterTile } from './util.js';
import { Film, filmWindow } from './film.js';

const api = window.shark;

/* Per browser (logo: /assets/browsers): where to export the passwords, where to get Cookie-Editor. */
const STORE = 'https://chromewebstore.google.com/detail/cookie-editor/hlkenndednhfkekhgcdicdfddnkalmdm';
const BROWSERS = {
  brave: { name: 'Brave', short: 'Brave', passwords: 'brave://password-manager/settings' },
  chrome: { name: 'Google Chrome', short: 'Chrome', passwords: 'chrome://password-manager/settings' },
  edge: { name: 'Microsoft Edge', short: 'Edge', passwords: 'edge://settings/passwords', store: 'https://microsoftedge.microsoft.com/addons/detail/cookieeditor/neaplmfkghagebokkhpjpoebhdledlfi' },
  opera: { name: 'Opera', short: 'Opera', passwords: 'chrome://password-manager/settings', store: 'https://addons.opera.com/en/extensions/details/cookie-editor-2/' },
  operagx: { name: 'Opera GX', short: 'Opera GX', passwords: 'chrome://password-manager/settings', store: 'https://addons.opera.com/en/extensions/details/cookie-editor-2/' },
  vivaldi: { name: 'Vivaldi', short: 'Vivaldi', passwords: 'chrome://password-manager/settings' },
  chromium: { name: 'Chromium', short: 'Chromium', passwords: 'chrome://password-manager/settings' },
  firefox: { name: 'Firefox', short: 'Firefox', passwords: 'about:logins', store: 'https://addons.mozilla.org/firefox/addon/cookie-editor/' },
};
const KINDS = { bookmarks: 'star', history: 'history', extensions: 'puzzle' };
const SHARK = '<img src="/assets/logo.svg" alt="">';
const badge = (b) => `<img src="/assets/browsers/${b}.svg" alt="">`;

/* ------------------------------------------------------------------ */
/* Films                                                              */
/* ------------------------------------------------------------------ */

/** Things leaving the old browser and arriving in Shark. */
function transferScenes(b, kinds) {
  const row = (k) => `<div class="fm-row" data-k="${k}">${icon(KINDS[k])}<span>${esc(t(`import.${k}`))}</span>${icon('check', 'icon fm-tick')}</div>`;
  const list = kinds.map(row).join('');
  return [{
    caption: '',
    pointer: false,
    html: `${filmWindow({ cls: 'old', x: 18, y: 48, w: 262, h: 244, title: BROWSERS[b].name, logo: badge(b), body: `<div class="fm-list">${list}</div>` })}
      <svg class="fm-arc" viewBox="0 0 640 340"><path d="M250 128 Q320 58 392 128"/></svg>
      ${filmWindow({ cls: 'new', x: 360, y: 48, w: 262, h: 244, title: 'Shark', logo: SHARK, body: `<div class="fm-list to">${list}</div>` })}`,
    hold: 1800,
    async play(f) {
      for (const k of kinds) {
        const flights = [];
        for (let i = 0; i < 4; i++) {
          flights.push(f.fly(`.old [data-k="${k}"]`, `.new [data-k="${k}"]`, icon(KINDS[k]), { ms: 1000, lift: 60 + i * 12 }));
          await f.wait(150);
        }
        await flights[0];
        await f.show(`.new [data-k="${k}"]`);
        await flights[3];
        await f.wait(180);
      }
    },
  }];
}

const cookieTool = '<span class="fm-ext">🍪</span>'.replace('🍪', icon('cookie'));

function cookieScenes(b) {
  const { short, name } = BROWSERS[b];
  const old = (rest) => filmWindow({ cls: 'old', title: name, logo: badge(b), ...rest });
  const sites = [['mail', '#ea4335'], ['shop', '#ff9f1a'], ['forum', '#7c5cff']];
  return [{
    caption: esc(t('import.cookies.step1', { browser: short })),
    html: old({
      url: b === 'firefox' ? 'addons.mozilla.org' : 'chromewebstore.google.com',
      tools: cookieTool.replace('fm-ext', 'fm-ext hidden-tool'),
      body: `<div class="fm-store"><span class="fm-app">${icon('cookie')}</span><div><b>Cookie-Editor</b><small>★ ★ ★ ★ ★</small></div><button class="fm-btn" id="f-add"><span>${esc(t('import.film.add'))}</span><span class="done">${icon('check')}</span></button></div><div class="fm-lines"><i></i><i></i><i></i></div>`,
    }),
    async play(f) {
      await f.click('#f-add');
      await f.show('#f-add', 'ok');
      await f.wait(250);
      await f.show('.hidden-tool');
    },
  }, {
    caption: t('import.cookies.step2', { icon: `<i class="film-inline">${icon('cookie')}</i>`, menu: '<b>⋮</b>', options: '<b>See All Options</b>' }),
    html: old({
      url: 'example.com', tools: cookieTool,
      body: `<div class="fm-lines big"><i></i><i></i><i></i><i></i></div>
        <div class="fm-popup"><header>Cookie-Editor<span id="f-dots">⋮</span></header><p>session_id</p><p>user</p><p>theme</p><div class="fm-menu"><span>Show Advanced</span><span id="f-all">See All Options</span></div></div>`,
    }),
    from: [330, 250],
    async play(f) {
      await f.click('.fm-ext');
      await f.show('.fm-popup');
      await f.wait(350);
      await f.click('#f-dots');
      await f.show('.fm-menu');
      await f.wait(200);
      await f.click('#f-all');
      await f.show('#f-all', 'hot');
    },
  }, {
    caption: t('import.cookies.step3', { section: '<b>All Cookies</b>', button: '<b>As JSON</b>' }),
    html: old({
      url: 'Cookie-Editor Options', tools: cookieTool,
      body: `<div class="fm-options"><h4>All Cookies</h4><p>Export All Cookies</p><button class="fm-btn" id="f-json">As JSON</button><button class="fm-btn plain">As Netscape</button></div><div class="fm-toast">${icon('copy')}${esc(t('import.film.copied'))}</div>`,
    }),
    from: [470, 280],
    async play(f) {
      await f.click('#f-json');
      await f.show('.fm-toast');
    },
  }, {
    caption: t('import.cookies.step4', { button: `<b>${esc(t('import.cookies.paste'))}</b>` }),
    html: filmWindow({
      cls: 'new', title: 'Shark', logo: SHARK, url: 'shark://settings',
      body: `<div class="fm-drop"><span class="fm-app">${icon('cookie')}</span><b><span id="f-n">0</span></b><small>${esc(t('import.film.cookies'))}</small><button class="fm-btn" id="f-paste">${esc(t('import.cookies.paste'))}</button></div>`,
    }),
    from: [500, 290],
    async play(f) {
      await f.click('#f-paste');
      const flights = Array.from({ length: 6 }, (_, i) => f.fly([90 + i * 90, 318], '.fm-app', icon('cookie'), { ms: 700 + i * 90, lift: 30 }));
      await f.count('#f-n', 1284, 1100);
      await Promise.all(flights);
      await f.show('.fm-app', 'ok');
    },
  }, {
    caption: esc(t('import.cookies.step5')),
    pointer: false,
    html: filmWindow({
      cls: 'new', title: 'Shark', logo: SHARK, url: 'https://',
      body: `<div class="fm-sites">${sites.map(([s, c]) => `<div class="fm-site" style="--c:${c}"><header>${s}.example</header><span class="out">${esc(t('import.film.signIn'))}</span><span class="who">${icon('user')}${icon('check', 'icon fm-tick')}</span></div>`).join('')}</div>`,
    }),
    hold: 2400,
    async play(f) {
      await f.wait(500);
      await f.show('.fm-site', 'in', 420);
    },
  }];
}

function passwordScenes(b) {
  const { name, short, passwords } = BROWSERS[b];
  const file = `<span class="fm-file">${icon('file')}<em>CSV</em></span>`;
  const firefox = b === 'firefox';
  const rows = ['••••••••', '••••••', '•••••••••'];
  return [{
    caption: t(firefox ? 'import.passwords.step1ff' : 'import.passwords.step1', { browser: esc(short), url: `<b>${esc(passwords)}</b>` }),
    html: filmWindow({ cls: 'old', title: name, logo: badge(b), url: '', body: '<div class="fm-lines big"><i></i><i></i><i></i><i></i></div>' }),
    from: [420, 250],
    async play(f) {
      await f.click('.fm-url');
      await f.type('.fm-url', passwords);
    },
  }, {
    caption: esc(t('import.passwords.step2')),
    html: filmWindow({
      cls: 'old', title: name, logo: badge(b), url: passwords,
      body: `<div class="fm-options"><h4>${esc(t('import.passwords'))}</h4><p>${esc(t('import.film.export'))}</p><button class="fm-btn" id="f-exp">${icon('download')}${esc(t('import.film.download'))}</button></div><div class="fm-land">${file}</div>`,
    }),
    async play(f) {
      await f.click('#f-exp');
      await f.fly('#f-exp', '.fm-land', file, { lift: 40 });
      await f.show('.fm-land');
    },
  }, {
    caption: t('import.passwords.step3', { button: `<b>${esc(t('import.passwords.pick'))}</b>` }),
    html: filmWindow({
      cls: 'new', title: 'Shark', logo: SHARK, url: 'shark://settings',
      body: `<button class="fm-btn" id="f-pick" style="margin:14px 0 0 16px">${esc(t('import.passwords.pick'))}</button><div class="fm-list wide">${rows.map((r) => `<div class="fm-row">${icon('key')}<span>${r}</span>${icon('check', 'icon fm-tick')}</div>`).join('')}</div>`,
    }),
    async play(f) {
      await f.click('#f-pick');
      await f.fly([320, 330], '.fm-list', file, { lift: 20, ms: 700 });
      await f.show('.fm-row', 'in', 220);
    },
  }, {
    caption: esc(t('import.passwords.step4')),
    html: filmWindow({
      cls: 'new', title: 'Shark', logo: SHARK, url: 'shark://settings',
      body: `<div class="fm-drop"><div class="fm-land in">${file}</div><button class="fm-btn danger" id="f-del">${icon('trash')}${esc(t('import.passwords.delete'))}</button></div>`,
    }),
    async play(f) {
      await f.click('#f-del');
      await f.show('.fm-land', 'gone');
    },
  }];
}

/* ------------------------------------------------------------------ */
/* Panel                                                              */
/* ------------------------------------------------------------------ */

export class ImportPanel {
  /** onDone: something was moved over (the welcome window then changes its button). */
  constructor(host, { onDone } = {}) {
    this.host = host;
    this.onDone = onDone || (() => {});
    this.tab = 'data';
    this.sources = null;
    this.source = null;
    this.guide = null; // browser shown in the cookie and password films
    this.want = { bookmarks: true, history: true, extensions: new Set() };
    this.progress = null;
    this.message = null;
    host.classList.add('import');
    host.addEventListener('click', (e) => this.onClick(e));
    host.addEventListener('change', (e) => this.onChange(e));
    api.on('import:progress', (p) => this.onProgress(p));
    this.load();
  }

  async load() {
    this.sources = await api.invoke('import:sources').catch(() => []);
    this.choose(this.sources[0]?.id);
    this.paint();
  }

  choose(id) {
    this.source = this.sources.find((s) => s.id === id) || null;
    this.guide = this.source?.browser || this.guide || 'chrome';
    this.want = { bookmarks: this.source?.bookmarks !== 0, history: Boolean(this.source?.history), extensions: new Set((this.source?.extensions || []).filter((x) => !x.installed && !x.off).map((x) => x.id)) };
    this.progress = null;
    this.message = null;
  }

  kinds() {
    const { source: s, want } = this;
    if (!s) return ['bookmarks', 'history', 'extensions'];
    return [s.bookmarks !== 0 && want.bookmarks && 'bookmarks', s.history && want.history && 'history', want.extensions.size && 'extensions'].filter(Boolean);
  }

  /* ---------------- Drawing ---------------- */

  paint() {
    const tabs = [['data', 'import', 'import.tab.data'], ['cookies', 'cookie', 'import.tab.cookies'], ['passwords', 'key', 'import.tab.passwords']];
    this.host.innerHTML = `
      <div class="im-tabs" role="tablist">${tabs.map(([id, ic, key]) => `<button type="button" role="tab" data-tab="${id}" aria-selected="${id === this.tab}" class="${id === this.tab ? 'on' : ''}">${icon(ic)}<span><b>${esc(t(key))}</b><small>${esc(t(`${key}Sub`))}</small></span></button>`).join('')}</div>
      <div class="im-body">${this[`${this.tab}View`]()}</div>`;
    this.playFilm();
  }

  playFilm() {
    this.film?.destroy();
    this.film = null;
    const host = this.host.querySelector('.im-film');
    if (!host) return;
    if (this.tab === 'data') {
      const kinds = this.kinds();
      this.film = new Film(host, transferScenes(this.guide, kinds.length ? kinds : ['bookmarks']), { label: t('import.film.label') });
    } else this.film = new Film(host, (this.tab === 'cookies' ? cookieScenes : passwordScenes)(this.guide), { label: t('import.film.label') });
  }

  /** The browser to move from: the ones found here, or all of them for the guides. */
  picker(ids, current, attr) {
    return `<div class="im-pick" role="radiogroup">${ids.map(({ id, browser, note }) => `
      <button type="button" role="radio" aria-checked="${id === current}" class="${id === current ? 'on' : ''}" data-${attr}="${esc(id)}"><img src="/assets/browsers/${browser}.svg" alt=""><span>${esc(BROWSERS[browser].name)}${note ? `<small>${esc(note)}</small>` : ''}</span></button>`).join('')}</div>`;
  }

  dataView() {
    if (!this.sources) return `<div class="im-wait"><span class="im-spin"></span>${esc(t('import.looking'))}</div>`;
    const file = `<button type="button" class="btn ghost" data-act="html">${icon('file', 'icon icon-s')}${esc(t('import.fromHtml'))}</button>`;
    if (!this.source) return `<div class="im-none">${icon('search')}<b>${esc(t('import.none'))}</b><p>${esc(t('import.noneText'))}</p>${this.note()}${file}</div>`;
    const s = this.source;
    const chosen = this.want.extensions;
    const check = (name, on, label, hint, state) => `<label class="im-check${state ? ` ${state.state}` : ''}"><input type="checkbox" name="${name}" ${on ? 'checked' : ''} ${this.progress ? 'disabled' : ''}>
      <i>${icon(KINDS[name])}</i><span><b>${esc(label)}</b><small>${esc(state ? this.progressText(name, state) : hint)}</small></span>${state ? `<em>${state.state === 'run' ? '<span class="im-spin"></span>' : icon(state.state === 'done' ? 'check' : 'warning')}</em>` : ''}</label>`;
    const pr = this.progress || {};
    const running = Object.values(pr).some((p) => p.state === 'run');
    return `
      ${this.sources.length > 1 ? this.picker(this.sources.map((x) => ({ id: x.id, browser: x.browser, note: x.profile })), s.id, 'source') : ''}
      <div class="im-data"><div class="im-film"></div>
      <div class="im-checks">
        ${s.bookmarks !== 0 ? check('bookmarks', this.want.bookmarks, t('import.bookmarks'), s.bookmarks ? tn('import.found', s.bookmarks) : t('import.bookmarksHint'), pr.bookmarks) : ''}
        ${s.history ? check('history', this.want.history, t('import.history'), t('import.historyHint'), pr.history) : ''}
        ${s.extensions.length ? check('extensions', chosen.size > 0, t('import.extensions'), t('import.extensionsHint', { n: chosen.size, total: s.extensions.length }), pr.extensions) : ''}
      </div></div>
      ${s.extensions.length && !this.progress ? `<details class="im-exts"${this.openExts ? ' open' : ''}><summary>${esc(t('import.chooseExtensions'))}${icon('chevronDown', 'icon icon-s')}</summary><div>${s.extensions.map((x) => `
        <label><input type="checkbox" data-ext="${esc(x.id)}" ${chosen.has(x.id) ? 'checked' : ''} ${x.installed ? 'disabled' : ''}>${x.icon ? `<img src="${esc(x.icon)}" alt="">` : letterTile(x.name)}<span>${esc(x.name)}</span>${x.installed ? `<small>${esc(t('import.already'))}</small>` : ''}</label>`).join('')}</div><p>${esc(t('import.extensionsNote'))}</p></details>` : ''}
      ${this.note()}
      <div class="im-foot">${file}<span></span>${this.progress && !running
        ? `<button type="button" class="btn primary" data-act="next">${icon('cookie', 'icon icon-s')}${esc(t('import.next'))}</button>`
        : `<button type="button" class="btn primary" data-act="run" ${running || !this.kinds().length ? 'disabled' : ''}>${icon('import', 'icon icon-s')}${esc(t(running ? 'import.running' : 'import.start', { browser: BROWSERS[s.browser].short }))}</button>`}</div>`;
  }

  progressText(name, p) {
    if (p.state === 'fail') return t(p.error === 'BUSY' ? 'import.busy' : 'import.failed', { browser: this.source.name });
    if (p.state === 'run') return p.total ? `${p.count + 1}/${p.total} ${p.name || ''}` : t('import.working');
    if (name === 'extensions') return `${t('import.done.extensions', { n: p.count, total: p.total })}${p.failed?.length ? ` ${t('import.extFailed', { names: p.failed.join(', ') })}` : ''}`;
    return p.count ? tn(`import.done.${name}`, p.count, { n: formatNumber(p.count) }) : t('import.nothingNew');
  }

  guides() {
    const found = [...new Set((this.sources || []).map((s) => s.browser))];
    const list = found.length ? found : Object.keys(BROWSERS).filter((b) => b !== 'chromium');
    return list.length > 1 ? this.picker(list.map((b) => ({ id: b, browser: b })), this.guide, 'guide') : '';
  }

  note() {
    return this.message ? `<div class="im-note ${this.message.kind}" role="status">${icon(this.message.kind === 'ok' ? 'check' : 'warning')}<span>${esc(this.message.text)}</span>${this.message.action || ''}</div>` : '';
  }

  cookiesView() {
    return `
      <p class="im-lead">${esc(t('import.cookies.lead'))}</p>
      ${this.guides()}
      <div class="im-film steps"></div>
      ${this.note()}
      <div class="im-foot"><button type="button" class="btn" data-act="copyStore">${icon('copy', 'icon icon-s')}${esc(t('import.cookies.copyLink'))}</button><span></span>
        <button type="button" class="btn" data-act="cookieFile">${icon('folder', 'icon icon-s')}${esc(t('import.cookies.file'))}</button><button type="button" class="btn primary" data-act="cookiePaste">${icon('cookie', 'icon icon-s')}${esc(t('import.cookies.paste'))}</button></div>
      <ul class="im-facts"><li>${icon('check')}<span>${esc(t('import.cookies.works'))}</span></li><li>${icon('info')}<span>${esc(t('import.cookies.limits'))}</span></li><li>${icon('lock')}<span>${esc(t('import.cookies.care'))}</span></li></ul>`;
  }

  passwordsView() {
    return `
      <p class="im-lead">${esc(t('import.passwords.lead'))}</p>
      ${this.guides()}
      <div class="im-film steps"></div>
      ${this.note()}
      <div class="im-foot"><button type="button" class="btn" data-act="copyPasswords">${icon('copy', 'icon icon-s')}${esc(t('import.passwords.copyAddress'))}</button><span></span><button type="button" class="btn primary" data-act="csv">${icon('key', 'icon icon-s')}${esc(t('import.passwords.pick'))}</button></div>`;
  }

  /* ---------------- Events ---------------- */

  say(kind, text, action = '') {
    this.message = { kind, text, action };
    this.updateNote();
  }

  /** Shows the message without starting the film again. */
  updateNote() {
    this.host.querySelector('.im-note')?.remove();
    this.host.querySelector('.im-foot, .im-none .btn')?.insertAdjacentHTML('beforebegin', this.note());
  }

  onChange(e) {
    const { name, checked, dataset } = e.target;
    const { extensions } = this.want;
    this.openExts = this.host.querySelector('.im-exts')?.open;
    if (dataset.ext) {
      if (checked) extensions.add(dataset.ext);
      else extensions.delete(dataset.ext);
    } else if (name === 'extensions') this.want.extensions = new Set(checked ? this.source.extensions.filter((x) => !x.installed).map((x) => x.id) : []);
    else if (name in KINDS) this.want[name] = checked;
    this.paint();
  }

  onProgress(p) {
    if (!this.progress) return;
    this.progress[p.step] = p;
    const body = this.host.querySelector('.im-body');
    if (this.tab !== 'data' || !body) return;
    // Only the list changes; the film goes on.
    const next = document.createElement('div');
    next.innerHTML = this.dataView();
    for (const part of ['.im-checks', '.im-foot']) body.querySelector(part)?.replaceWith(next.querySelector(part));
  }

  async onClick(e) {
    const b = e.target.closest('button');
    if (!b) return;
    const { tab, source, guide, act } = b.dataset;
    if (tab && tab !== this.tab) {
      this.tab = tab;
      this.message = null;
      this.paint();
    } else if (source) {
      if (this.progress && Object.values(this.progress).some((p) => p.state === 'run')) return;
      this.choose(source);
      this.paint();
    } else if (guide) {
      this.guide = guide;
      this.paint();
    } else if (act) await this[act]();
  }

  async run() {
    const { source, want } = this;
    this.progress = {};
    this.message = null;
    this.paint();
    await api.invoke('import:run', source.id, { bookmarks: want.bookmarks, history: want.history, extensions: [...want.extensions] }).catch(() => this.say('bad', t('import.failed', { browser: source.name })));
    this.onDone();
  }

  next() {
    this.tab = 'cookies';
    this.message = null;
    this.paint();
  }

  async html() {
    const added = await api.invoke('bookmarks:importFile').catch(() => null);
    if (added === null) return;
    this.say('ok', added ? tn('import.done.bookmarks', added, { n: formatNumber(added) }) : t('import.nothingNew'));
    this.onDone();
  }

  async copy(text) {
    await navigator.clipboard.writeText(text).then(() => this.say('ok', t('import.copied', { browser: BROWSERS[this.guide].short })), () => {});
  }

  copyStore() {
    return this.copy(BROWSERS[this.guide].store || STORE);
  }

  copyPasswords() {
    return this.copy(BROWSERS[this.guide].passwords);
  }

  cookiePaste() {
    return this.cookies('clipboard');
  }

  cookieFile() {
    return this.cookies('file');
  }

  async cookies(from) {
    const res = await api.invoke('import:cookies', from).catch(() => ({ error: 'FORMAT' }));
    if (!res) return;
    if (res.error || !res.added) {
      this.say('bad', t(from === 'file' ? 'import.cookies.badFile' : 'import.cookies.badClipboard'));
      return;
    }
    this.say('ok', `${tn('import.done.cookies', res.added, { n: formatNumber(res.added), sites: formatNumber(res.sites) })} ${t(from === 'file' ? 'import.cookies.fileLeft' : 'import.cookies.clipboardCleared')}`);
    this.onDone();
  }

  async csv() {
    const res = await api.invoke('passwords:import').catch((err) => ({ error: String(err?.message).includes('LOCKED') ? 'LOCKED' : 'FORMAT' }));
    if (!res) return;
    if (res.error) {
      this.say('bad', t(res.error === 'LOCKED' ? 'import.passwords.locked' : 'passwords.importFailed'));
      return;
    }
    this.say('ok', t('import.passwords.done', { added: res.added, updated: res.updated, file: res.file }), `<button type="button" class="btn danger" data-act="deleteCsv">${icon('trash', 'icon icon-s')}${esc(t('import.passwords.delete'))}</button>`);
    this.onDone();
  }

  async deleteCsv() {
    const ok = await api.invoke('passwords:deleteImported').catch(() => false);
    this.say(ok ? 'ok' : 'bad', t(ok ? 'import.passwords.deleted' : 'import.passwords.notDeleted'));
  }
}
