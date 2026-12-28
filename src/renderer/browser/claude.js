// "Ask Claude" sidebar. Two ways to use it:
//   account  the real claude.ai website, signed in with the user's own (free or paid) account
//   api      Shark's own chat, paid per use with an API key (main/claude.js does the talking)
import { ctx } from './ctx.js';
import { icon } from '/shared/icons.js';
import { t } from '/shared/i18n.js';
import { esc } from '/shared/util.js';
import { renderMarkdown } from '/shared/markdown.js';

export const MODELS = [
  ['claude-opus-5-6', 'Opus 5.6', 'opus'],
  ['claude-opus-5-5', 'Opus 5.5', 'opusPrevious'],
  ['claude-fable-5-2', 'Fable 5.2', 'fable'],
  ['claude-sonnet-5-6', 'Sonnet 5.6', 'sonnet'],
  ['claude-sonnet-5-5', 'Sonnet 5.5', 'sonnetPrevious'],
  ['claude-haiku-5-5', 'Haiku 5.5', 'haiku'],
];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const PROMPTS = [
  ['sparkles', 'claude.chip.summarize', 'claude.prompt.summarize'],
  ['check', 'claude.chip.keyPoints', 'claude.prompt.keyPoints'],
  ['info', 'claude.chip.eli5', 'claude.prompt.eli5'],
  ['language', 'claude.chip.translate', 'claude.prompt.translate'],
];
const CLAUDE_HOME = 'https://claude.ai/new';
const PANEL_SRC = 'about:blank#shark-claude'; // main/claude-panel.js turns this into claude.ai
const KEYS_URL = 'https://platform.claude.com/settings/keys';
const UNLOAD_AFTER = 20 * 60000; // a closed panel gives its memory back

const modelName = (id) => MODELS.find(([m]) => String(id || '').startsWith(m))?.[1] || '';
const isWeb = (url) => /^https?:/i.test(url || '');

export class ClaudePanel {
  constructor() {
    this.app = document.getElementById('app');
    this.el = document.getElementById('claude-panel');
    this.resizer = document.getElementById('claude-resizer');
    this.isOpen = false;
    this.messages = [];
    this.nodes = [];
    this.pending = null;
    this.includePage = ctx.settings.claude.includePage;
    this.renderQueued = false;
    this.webview = null;
    this.panelId = null; // web contents id of claude.ai
    this.webUrl = '';
    this.queued = null; // asked for before a way to use Claude was picked

    // .cl-web stays in place for good: moving a web view in the page would reload it.
    this.el.innerHTML = '<div class="cl-head"></div><div class="cl-choose"></div><div class="cl-web"><div class="cl-web-state"></div></div><div class="cl-strip"></div><div class="cl-body"></div><div class="cl-foot"></div><div class="cl-pop" hidden></div>';
    for (const part of ['head', 'choose', 'web', 'strip', 'body', 'foot', 'pop']) this[part] = this.el.querySelector(`.cl-${part}`);
    this.bind();
    this.build();
    this.setupResize();
    this.setWidth(ctx.settings.claude.panelWidth);

    const mine = (fn) => ({ requestId, ...rest }) => {
      if (this.pending?.requestId === requestId) fn(this.pending.message, rest);
    };
    ctx.api.on('claude:delta', mine((msg, { delta }) => {
      if (!msg.content) msg.thoughtMs = Date.now() - msg.started;
      msg.content += delta;
      this.queueRender();
    }));
    ctx.api.on('claude:thinking', mine((msg, { delta }) => {
      msg.thinking += delta;
      this.queueRender();
    }));
    ctx.api.on('claude:page', mine((msg, page) => {
      msg.page = page;
      this.queueRender();
    }));
    ctx.api.on('claude:done', mine((msg, { stopReason, model }) => {
      msg.streaming = false;
      msg.model = modelName(model) || msg.model;
      if (stopReason === 'max_tokens') msg.note = t('claude.truncated');
      if (stopReason === 'aborted' && !msg.content) msg.content = `_${t('claude.stopped')}_`;
      this.pending = null;
      this.render();
    }));
    ctx.api.on('claude:error', mine((msg, { code, message }) => {
      msg.streaming = false;
      msg.error = { code, message };
      this.pending = null;
      this.render();
    }));
    ctx.api.on('claude:prompt', ({ text, action }) => {
      const prompt = action === 'summarize' ? t('claude.prompt.summarize') : text ? t('claude.prompt.explain', { text: text.length > 2000 ? `${text.slice(0, 2000)}…` : text }) : '';
      this.toggle(true);
      if (prompt) this.use(prompt, action === 'summarize' || this.mode === 'api');
    });
  }

  get mode() {
    return ctx.settings.claude.mode;
  }

  /* ---------------- Layout ---------------- */

  /** Fills in all texts. Called again when the language changes. */
  build() {
    const button = (act, ic, label, cls = '') => `<button class="icon-btn small ${cls}" data-act="${act}" title="${esc(label)}">${icon(ic)}</button>`;
    this.head.innerHTML = `
      <button class="cl-mode" data-act="modes" aria-haspopup="true">
        <span class="spark">${icon('spark')}</span>
        <span class="cl-mode-text"><b>Claude</b><small></small></span>${icon('chevronDown')}
      </button>
      ${button('new', 'plus', t('claude.newChat'), 'not-choose')}
      ${button('reloadWeb', 'reload', t('tooltip.reload'), 'only-account')}
      ${button('openTab', 'external', t('claude.openInTab'), 'only-account')}
      ${button('close', 'close', t('common.close'))}`;
    this.choose.innerHTML = `
      <div class="cl-hero"><span class="hero">${icon('spark')}</span><h2>${esc(t('claude.chooseTitle'))}</h2><p>${esc(t('claude.chooseText'))}</p></div>
      ${this.modeCards()}
      <p class="cl-fine">${esc(t('claude.chooseNote'))}</p>`;
    this.strip.innerHTML = `
      <div class="cl-strip-page"></div>
      <div class="cl-strip-row">
        ${PROMPTS.map(([ic, label, prompt]) => `<button class="cl-pill" data-act="web" data-prompt="${esc(t(prompt))}">${icon(ic)}${esc(t(label))}</button>`).join('')}
        <button class="cl-pill" data-act="web" data-prompt="">${icon('file')}${esc(t('claude.addPage'))}</button>
      </div>`;
    const draft = this.input?.value || '';
    this.foot.innerHTML = `
      <div class="cl-composer">
        <textarea id="cl-input" rows="1" placeholder="${esc(t('claude.placeholder'))}">${esc(draft)}</textarea>
        <div class="cl-bar">
          <button class="cl-tool cl-page" data-act="page" aria-pressed="false"><span class="fav"></span><span class="name"></span></button>
          <button class="cl-tool cl-model" data-act="model" aria-haspopup="true" title="${esc(t('claude.modelAndEffort'))}"></button>
          <button class="icon-btn" id="cl-send"></button>
        </div>
      </div>
      <div class="cl-note">${esc(t('claude.note'))}</div>`;
    this.input = this.foot.querySelector('#cl-input');
    this.sendBtn = this.foot.querySelector('#cl-send');
    this.pageBtn = this.foot.querySelector('.cl-page');
    this.modelBtn = this.foot.querySelector('.cl-model');
    this.closePop();
    this.nodes = [];
    this.body.innerHTML = '';
    this.render();
  }

  modeCards(small = false) {
    const card = (mode, ic, title, text) => `<button class="cl-card${this.mode === mode ? ' on' : ''}" data-act="setMode" data-mode="${mode}"><span class="ic">${icon(ic)}</span><span><b>${esc(title)}</b><small>${esc(text)}</small></span>${icon(this.mode === mode ? 'check' : 'chevronRight')}</button>`;
    return `<div class="cl-cards${small ? ' small' : ''}">
      ${card('account', 'user', t('claude.mode.account'), t('claude.mode.accountText'))}
      ${card('api', 'key', t('claude.mode.api'), t('claude.mode.apiText'))}
    </div>`;
  }

  bind() {
    this.el.addEventListener('click', (e) => this.onClick(e));
    this.el.addEventListener('input', (e) => {
      if (e.target === this.input) this.autosize();
      if (e.target.name === 'effort') this.setEffort(EFFORTS[Number(e.target.value)]);
    });
    this.el.addEventListener('keydown', (e) => {
      if (e.target === this.input && e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        this.submit();
      }
      if (e.key === 'Escape') {
        if (!this.pop.hidden) {
          this.closePop();
          e.stopPropagation();
        } else if (this.pending) this.stop();
      }
    });
    this.el.addEventListener('submit', (e) => {
      e.preventDefault();
      if (e.target.matches('.cl-keyform')) this.saveKey(e.target);
    });
    document.addEventListener('mousedown', (e) => {
      if (!this.pop.hidden && !this.pop.contains(e.target) && !e.target.closest?.('[data-act="model"], [data-act="modes"]')) this.closePop();
    }, true);
    window.addEventListener('blur', () => this.closePop());
  }

  onClick(e) {
    const link = e.target.closest('a[data-external]');
    if (link) {
      e.preventDefault();
      ctx.tabs.create({ url: link.href, openerId: ctx.tabs.active?.wcId ?? null }, { activate: !(e.ctrlKey || e.metaKey) });
      return;
    }
    const copy = e.target.closest('[data-copy]');
    if (copy) {
      const code = copy.closest('.md-code')?.querySelector('code')?.textContent || '';
      navigator.clipboard.writeText(code).then(() => {
        copy.textContent = t('common.copied');
        setTimeout(() => { copy.textContent = t('common.copy'); }, 1200);
      });
      return;
    }
    const btn = e.target.closest('[data-act], #cl-send');
    if (!btn || btn.disabled) return;
    if (btn === this.sendBtn) {
      if (this.pending) this.stop();
      else this.submit();
      return;
    }
    switch (btn.dataset.act) {
      case 'close': this.toggle(false); break;
      case 'new': this.newChat(); break;
      case 'reloadWeb': this.reloadWeb(); break;
      case 'openTab':
        ctx.tabs.create({ url: this.webUrl || CLAUDE_HOME });
        break;
      case 'modes': this.openPop('modes', `${this.modeCards(true)}<button class="menu-item" data-act="settings">${icon('settings')}<span class="label">${esc(t('claude.settings'))}</span></button>`); break;
      case 'setMode': this.setMode(btn.dataset.mode); break;
      case 'settings':
        this.closePop();
        ctx.ui.openInternal('shark://settings/#claude');
        break;
      case 'model': this.openPop('model', this.modelMenu()); break;
      case 'pickModel': ctx.api.invoke('settings:set', 'claude.model', btn.dataset.model).catch(() => {}); break;
      case 'page':
        this.includePage = !this.includePage;
        this.updateContext();
        break;
      case 'web': this.insert(btn.dataset.prompt, true, btn); break;
      case 'ask': this.send(btn.dataset.prompt, { includePage: true }); break;
      case 'retry': this.retry(); break;
      case 'editKey':
        this.editingKey = true;
        this.render();
        break;
      case 'getKey': ctx.tabs.create({ url: KEYS_URL }); break;
      case 'copyMsg': {
        const msg = this.messages[Number(btn.dataset.i)];
        if (msg) navigator.clipboard.writeText(msg.content).then(() => ctx.ui.toast(t('common.copied'), 'copy'));
        break;
      }
      default: break;
    }
  }

  setupResize() {
    let start = null;
    this.resizer.addEventListener('pointerdown', (e) => {
      if (!this.isOpen) return;
      start = { x: e.clientX, w: this.width };
      this.resizer.setPointerCapture(e.pointerId);
      this.resizer.classList.add('dragging');
      this.app.classList.add('resizing');
    });
    this.resizer.addEventListener('pointermove', (e) => {
      if (!start) return;
      this.setWidth(start.w + (start.x - e.clientX));
    });
    const end = () => {
      if (!start) return;
      start = null;
      this.resizer.classList.remove('dragging');
      this.app.classList.remove('resizing');
      ctx.api.invoke('settings:set', 'claude.panelWidth', Math.round(this.width)).catch(() => {});
    };
    this.resizer.addEventListener('pointerup', end);
    this.resizer.addEventListener('pointercancel', end);
  }

  setWidth(w) {
    this.width = Math.max(300, Math.min(720, w, window.innerWidth - 360));
    this.app.style.setProperty('--claude-w', `${this.width}px`);
  }

  toggle(force) {
    const open = typeof force === 'boolean' ? force : !this.isOpen;
    if (ctx.kind === 'tor') return;
    this.isOpen = open;
    this.app.classList.toggle('claude-open', open);
    this.el.setAttribute('aria-hidden', String(!open));
    document.getElementById('btn-claude').classList.toggle('active', open);
    clearTimeout(this.unloadTimer);
    if (!open) {
      this.closePop();
      if (this.webview) this.unloadTimer = setTimeout(() => this.unloadWeb(), UNLOAD_AFTER);
      return;
    }
    this.render();
    setTimeout(() => this.focus(), 200);
  }

  focus() {
    if (!this.isOpen) return;
    if (this.mode === 'api') (this.body.querySelector('.cl-keyform input') || this.input).focus();
    if (this.mode === 'account') this.webview?.focus();
  }

  /* ---------------- Mode, model and effort ---------------- */

  async setMode(mode) {
    this.closePop();
    if (mode !== this.mode) ctx.settings = await ctx.api.invoke('settings:set', 'claude.mode', mode).catch(() => ctx.settings);
    this.render();
    this.focus();
    const { queued } = this;
    this.queued = null;
    if (queued) this.use(queued.prompt, queued.withPage);
  }

  openPop(kind, html) {
    if (!this.pop.hidden && this.pop.dataset.kind === kind) {
      this.closePop();
      return;
    }
    this.pop.dataset.kind = kind;
    this.pop.innerHTML = html;
    this.pop.hidden = false;
  }

  closePop() {
    this.pop.hidden = true;
    this.pop.innerHTML = '';
  }

  modelMenu() {
    const { model, effort } = ctx.settings.claude;
    const level = Math.max(0, EFFORTS.indexOf(effort));
    return `
      <div class="cl-pop-title">${esc(t('settings.claudeModel'))}</div>
      <div role="radiogroup">${MODELS.map(([id, name, key]) => `<button class="cl-model-row${id === model ? ' on' : ''}" data-act="pickModel" data-model="${id}" role="radio" aria-checked="${id === model}"><span><b>${name}</b><small>${esc(t(`claude.model.${key}`))}</small></span>${id === model ? icon('check') : ''}</button>`).join('')}</div>
      <div class="cl-effort">
        <div class="cl-pop-title"><span>${esc(t('claude.effort'))}</span><b>${esc(t(`settings.effort.${EFFORTS[level]}`))}</b></div>
        <input type="range" name="effort" min="0" max="${EFFORTS.length - 1}" step="1" value="${level}" style="--p:${(level / (EFFORTS.length - 1)) * 100}%" aria-label="${esc(t('claude.effort'))}">
        <div class="cl-effort-scale"><span>${esc(t('claude.effortFast'))}</span><span>${esc(t('claude.effortSmart'))}</span></div>
      </div>`;
  }

  setEffort(effort) {
    const input = this.pop.querySelector('[name="effort"]');
    input.style.setProperty('--p', `${(EFFORTS.indexOf(effort) / (EFFORTS.length - 1)) * 100}%`);
    this.pop.querySelector('.cl-effort .cl-pop-title b').textContent = t(`settings.effort.${effort}`);
    ctx.api.invoke('settings:set', 'claude.effort', effort).catch(() => {});
  }

  /** The tab, model and effort shown around the message field. */
  updateContext() {
    const tab = ctx.tabs.active;
    const web = Boolean(tab && isWeb(tab.url));
    const title = web ? tab.displayTitle() : '';
    const fav = web && tab.favicon ? `<img src="${esc(tab.favicon)}" alt="">` : icon(web ? 'globe' : 'file');
    const on = web && this.includePage;
    const key = `${title}|${fav}|${on}`;
    if (this.pageBtn.dataset.key !== key) {
      this.pageBtn.dataset.key = key;
      this.pageBtn.disabled = !web;
      this.pageBtn.setAttribute('aria-pressed', String(on));
      this.pageBtn.title = web ? t(on ? 'claude.pageOn' : 'claude.pageOff', { title }) : t('claude.noPage');
      this.pageBtn.querySelector('.fav').innerHTML = on ? fav : icon('eyeOff');
      this.pageBtn.querySelector('.name').textContent = web ? (on ? title : t('claude.withoutPage')) : t('claude.noPage');
      this.strip.querySelector('.cl-strip-page').innerHTML = web ? `${fav}<span>${esc(title)}</span>` : `${icon('info')}<span>${esc(t('claude.openPage'))}</span>`;
      for (const b of this.strip.querySelectorAll('.cl-pill')) b.disabled = !web;
    }
    const { model, effort } = ctx.settings.claude;
    const modelKey = `${model}|${effort}`;
    if (this.modelBtn.dataset.key !== modelKey) {
      this.modelBtn.dataset.key = modelKey;
      this.modelBtn.innerHTML = `<span>${esc(modelName(model))}</span><em>${esc(t(`settings.effort.${effort}`))}</em>${icon('chevronDown')}`;
      if (!this.pop.hidden && this.pop.dataset.kind === 'model') {
        for (const row of this.pop.querySelectorAll('[data-model]')) {
          const picked = row.dataset.model === model;
          row.classList.toggle('on', picked);
          row.setAttribute('aria-checked', String(picked));
          row.querySelector('.icon')?.remove();
          if (picked) row.insertAdjacentHTML('beforeend', icon('check'));
        }
      }
    }
  }

  /* ---------------- Your account: claude.ai ---------------- */

  ensureWeb() {
    if (this.webview) return;
    const wv = document.createElement('webview');
    wv.setAttribute('partition', ctx.partition);
    wv.setAttribute('allowpopups', '');
    wv.setAttribute('src', PANEL_SRC);
    const back = this.webUrl;
    this.webview = wv;
    this.webState('loading');
    const on = (name, fn) => wv.addEventListener(name, (e) => { if (this.webview === wv) fn(e); });
    on('did-attach', () => {
      this.panelId = wv.getWebContentsId();
      if (back && back !== CLAUDE_HOME) wv.loadURL(back).catch(() => {});
    });
    on('dom-ready', () => this.webState(''));
    on('did-navigate', (e) => { if (e.url.startsWith('https://claude.ai/')) this.webUrl = e.url; });
    on('did-navigate-in-page', (e) => { if (e.isMainFrame && e.url.startsWith('https://claude.ai/')) this.webUrl = e.url; });
    on('did-fail-load', (e) => { if (e.isMainFrame && e.errorCode !== -3) this.webState('error'); });
    on('render-process-gone', () => this.webState('error'));
    on('focus', () => {
      this.closePop();
      ctx.ui.closePopups();
    });
    this.web.prepend(wv);
  }

  webState(state) {
    const el = this.web.querySelector('.cl-web-state');
    el.hidden = !state;
    el.innerHTML = state === 'error'
      ? `<span class="hero">${icon('wifiOff')}</span><b>${esc(t('claude.webError'))}</b><button class="btn primary" data-act="reloadWeb">${esc(t('common.retry'))}</button>`
      : `<span class="hero pulse">${icon('spark')}</span>`;
  }

  reloadWeb() {
    if (!this.webview) return this.ensureWeb();
    this.webState('loading');
    try {
      this.webview.reload();
    } catch {
      this.unloadWeb();
      this.ensureWeb();
    }
    return undefined;
  }

  unloadWeb() {
    this.webview?.remove();
    this.webview = null;
    this.panelId = null;
  }

  /** Writes into claude.ai's message field. The user looks it over and presses Send there. */
  async insert(prompt, withPage, btn = null) {
    const tab = ctx.tabs.active;
    const page = withPage && tab?.wcId && isWeb(tab.url) ? tab.wcId : null;
    this.ensureWeb();
    for (let i = 0; i < 50 && this.webview && !this.panelId; i++) await new Promise((r) => setTimeout(r, 100));
    if (!this.panelId || this.inserting) return;
    this.inserting = true;
    btn?.classList.add('busy');
    const res = await ctx.api.invoke('claude:insert', this.panelId, { prompt, tabId: page }).catch(() => 'gone');
    btn?.classList.remove('busy');
    this.inserting = false;
    const said = { ok: ['claude.inserted', 'check'], cut: ['claude.insertedCut', 'check'], copied: ['claude.insertCopied', 'copy'], empty: ['claude.noPageText', 'info'] }[res];
    if (said) ctx.ui.toast(t(said[0]), said[1], null, 5000);
    if (res === 'ok' || res === 'cut') this.webview?.focus();
  }

  /* ---------------- Asking ---------------- */

  /** A prompt from the page menu, or one that waited until a mode was picked. */
  use(prompt, withPage) {
    if (this.mode === 'account') this.insert(prompt, withPage);
    else if (this.mode === 'api') this.send(prompt, { includePage: withPage });
    else this.queued = { prompt, withPage };
  }

  newChat() {
    if (this.mode === 'account') {
      this.ensureWeb();
      this.webview.loadURL(CLAUDE_HOME).catch(() => {});
      return;
    }
    this.stop();
    this.pending = null;
    this.messages = [];
    this.render();
    this.input.focus();
  }

  autosize() {
    this.input.style.height = 'auto';
    this.input.style.height = `${Math.min(180, this.input.scrollHeight)}px`;
    this.sendBtn.classList.toggle('ready', Boolean(this.input.value.trim()));
  }

  submit() {
    const text = this.input.value.trim();
    if (!text || this.pending) return;
    this.input.value = '';
    this.autosize();
    this.send(text);
  }

  send(text, { includePage } = {}) {
    if (this.pending) return;
    const tab = ctx.tabs.active;
    const usePage = Boolean((includePage ?? this.includePage) && tab && isWeb(tab.url));
    this.messages.push({ role: 'user', content: text });
    const message = { role: 'assistant', content: '', thinking: '', streaming: true, page: null, started: Date.now(), model: modelName(ctx.settings.claude.model) };
    this.messages.push(message);
    const requestId = crypto.randomUUID();
    this.pending = { requestId, message };
    this.lastRequest = { text, includePage: usePage };
    const history = this.messages
      .filter((m) => m !== message && !m.error && m.content && !(m.role === 'assistant' && m.streaming))
      .map((m) => ({ role: m.role, content: m.content }));
    this.render();
    ctx.api.invoke('claude:ask', { requestId, messages: history, tabId: usePage ? tab.wcId : null, includePage: usePage }).catch((err) => {
      message.streaming = false;
      message.error = { code: 'unknown', message: err.message };
      this.pending = null;
      this.render();
    });
  }

  retry() {
    if (this.pending || !this.lastRequest) return;
    // Drop the failed exchange and resend.
    const lastUser = this.messages.map((m) => m.role).lastIndexOf('user');
    if (lastUser >= 0) this.messages.splice(lastUser);
    this.send(this.lastRequest.text, { includePage: this.lastRequest.includePage });
  }

  stop() {
    if (this.pending) ctx.api.invoke('claude:cancel', this.pending.requestId).catch(() => {});
  }

  async saveKey(form) {
    const key = form.elements.key.value.trim();
    const error = form.querySelector('.cl-keyerror');
    if (key.length < 20 || /\s/.test(key)) {
      error.textContent = t('settings.claudeKeyInvalid');
      return;
    }
    try {
      await ctx.api.invoke('claude:setKey', key);
      ctx.settings = await ctx.api.invoke('settings:get');
      this.editingKey = false;
      this.body.innerHTML = '';
      if (this.messages.at(-1)?.error) this.retry();
      else this.render();
      ctx.ui.toast(t('settings.claudeKeyStored'), 'check');
      this.input.focus();
    } catch {
      error.textContent = t('settings.claudeKeyInvalid');
    }
  }

  keyForm() {
    return `<form class="cl-keyform" novalidate>
      <b>${esc(t('claude.keyTitle'))}</b><p>${esc(t('claude.keyText'))}</p>
      <div><input class="input" name="key" type="password" autocomplete="off" spellcheck="false" placeholder="sk-ant-…" aria-label="${esc(t('settings.claudeKey'))}"><button class="btn primary" type="submit">${esc(t('common.save'))}</button></div>
      <div class="cl-keyerror" role="alert"></div>
      <button type="button" class="cl-link" data-act="getKey">${esc(t('settings.claudeGetKey'))}${icon('external')}</button>
    </form>`;
  }

  /* ---------------- Rendering ---------------- */

  queueRender() {
    if (this.renderQueued) return;
    this.renderQueued = true;
    requestAnimationFrame(() => {
      this.renderQueued = false;
      this.render();
    });
  }

  errorText(code) {
    const key = {
      no_key: 'claude.err.noKey',
      auth: 'claude.err.auth',
      rate_limit: 'claude.err.rate',
      network: 'claude.err.network',
      overloaded: 'claude.err.overloaded',
      refusal: 'claude.err.refusal',
      bad_request: 'claude.err.badRequest',
    }[code] || 'claude.err.unknown';
    return t(key);
  }

  render() {
    const mode = this.mode || 'choose';
    if (this.el.dataset.mode !== mode) {
      this.el.dataset.mode = mode;
      this.closePop();
    }
    this.head.querySelector('small').textContent = t(mode === 'choose' ? 'claude.mode.none' : `claude.mode.${mode}`);
    this.updateContext();
    if (mode === 'account' && this.isOpen) this.ensureWeb();
    if (mode !== 'account' && this.webview) this.unloadWeb();
    if (mode !== 'api') return;

    this.sendBtn.innerHTML = icon(this.pending ? 'stop' : 'send');
    this.sendBtn.title = t(this.pending ? 'claude.stop' : 'claude.send');
    this.sendBtn.classList.toggle('busy', Boolean(this.pending));
    const nearBottom = this.body.scrollHeight - this.body.scrollTop - this.body.clientHeight < 80;

    if (!this.messages.length) {
      this.renderEmpty();
      return;
    }
    if (this.body.querySelector('.cl-empty')) this.body.innerHTML = '';
    this.body.dataset.key = '';
    while (this.nodes.length > this.messages.length) this.nodes.pop().remove();
    this.messages.forEach((m, i) => {
      const key = [m.content.length, m.thinking?.length || 0, m.streaming, m.error?.code || '', m.page ? 1 : 0, m.note || '', this.editingKey && m.error ? 1 : 0].join('|');
      let node = this.nodes[i];
      if (!node || !node.isConnected) {
        node = document.createElement('div');
        this.body.appendChild(node);
        this.nodes[i] = node;
      } else if (node.dataset.key === key) {
        return;
      }
      const open = node.querySelector('.cl-thought')?.open;
      node.dataset.key = key;
      const [cls, html] = this.messageView(m, i);
      node.className = cls;
      node.innerHTML = html;
      if (open) node.querySelector('.cl-thought')?.setAttribute('open', '');
    });
    if (nearBottom || this.pending) this.body.scrollTop = this.body.scrollHeight;
  }

  renderEmpty() {
    this.nodes = [];
    const web = isWeb(ctx.tabs.active?.url);
    const { hasKey } = ctx.settings.claude;
    const key = `${web}|${hasKey}`;
    if (this.body.dataset.key === key && this.body.firstElementChild) return; // don't restart the animation, or lose a half-typed key
    this.body.dataset.key = key;
    this.body.innerHTML = `
      <div class="cl-empty">
        <div class="cl-hero"><span class="hero">${icon('spark')}</span><h2>${esc(t('claude.emptyTitle'))}</h2><p>${esc(t('claude.emptyText'))}</p></div>
        ${hasKey ? '' : this.keyForm()}
        ${web ? `<div class="cl-chips">${PROMPTS.map(([ic, label, prompt], i) => `<button class="cl-chip" data-act="ask" data-prompt="${esc(t(prompt))}" style="--i:${i}">${icon(ic)}<span>${esc(t(label))}</span></button>`).join('')}</div>` : ''}
      </div>`;
  }

  messageView(m, i) {
    if (m.role === 'user') return ['cl-msg user', `<div class="bubble">${esc(m.content)}</div>`];
    const page = m.page?.used ? `<div class="cl-page-chip">${icon('globe')}<span>${esc(m.page.title || m.page.url)}${m.page.truncated ? ` · ${esc(t('claude.pageTruncated'))}` : ''}</span></div>` : '';
    if (m.error) {
      const keyProblem = m.error.code === 'no_key' || m.error.code === 'auth';
      const detail = !keyProblem && ['bad_request', 'unknown', 'api'].includes(m.error.code) && m.error.message ? `<small>${esc(m.error.message.slice(0, 300))}</small>` : '';
      const action = keyProblem
        ? (this.editingKey && i === this.messages.length - 1 ? this.keyForm() : `<button class="btn" data-act="editKey">${esc(t('claude.addKey'))}</button>`)
        : `<button class="btn" data-act="retry">${esc(t('common.retry'))}</button>`;
      return ['cl-msg assistant', `${page}<div class="cl-error">${icon('warning')}<div>${esc(this.errorText(m.error.code))}${detail}</div></div>${action}`];
    }
    let thought = '';
    if (m.thinking && m.content) {
      const seconds = Math.max(1, Math.round((m.thoughtMs || 0) / 1000));
      thought = `<details class="cl-thought"><summary>${icon('sparkles')}${esc(t('claude.thoughtFor', { n: seconds }))}${icon('chevronDown')}</summary><div>${renderMarkdown(m.thinking)}</div></details>`;
    }
    const lastThought = m.thinking ? m.thinking.trim().split('\n').at(-1).replace(/[*_`#]/g, '').slice(-140) : '';
    const content = m.content ? renderMarkdown(m.content) : `<div class="cl-thinking"><span class="spark">${icon('spark')}</span><span class="what">${esc(lastThought || t('claude.thinking'))}</span></div>`;
    const tools = !m.streaming && m.content ? `<div class="cl-tools"><button class="icon-btn small" data-act="copyMsg" data-i="${i}" title="${esc(t('common.copy'))}">${icon('copy')}</button>${m.model ? `<span>${esc(m.model)}</span>` : ''}</div>` : '';
    const note = m.note ? `<div class="cl-msgnote">${esc(m.note)}</div>` : '';
    return [`cl-msg assistant${m.streaming && m.content ? ' streaming' : ''}`, `${page}${thought}<div class="bubble">${content}</div>${note}${tools}`];
  }
}
