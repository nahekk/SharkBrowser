// "Ask Claude" sidebar.
import { ctx } from './ctx.js';
import { icon } from '/shared/icons.js';
import { t } from '/shared/i18n.js';
import { esc } from '/shared/util.js';
import { renderMarkdown } from '/shared/markdown.js';

const MODEL_NAMES = {
  'claude-opus-5-5': 'Opus 5.5',
  'claude-sonnet-5-5': 'Sonnet 5.5',
  'claude-haiku-5-5': 'Haiku 5.5',
};

export class ClaudePanel {
  constructor() {
    this.app = document.getElementById('app');
    this.el = document.getElementById('claude-panel');
    this.resizer = document.getElementById('claude-resizer');
    this.isOpen = false;
    this.messages = [];
    this.pending = null;
    this.includePage = ctx.settings.claude.includePage;
    this.renderQueued = false;
    this.build();
    this.setupResize();
    this.setWidth(ctx.settings.claude.panelWidth);

    ctx.api.on('claude:delta', ({ requestId, delta }) => {
      if (this.pending?.requestId !== requestId) return;
      this.pending.message.content += delta;
      this.queueRender();
    });
    ctx.api.on('claude:page', ({ requestId, ...page }) => {
      if (this.pending?.requestId !== requestId) return;
      this.pending.message.page = page;
      this.queueRender();
    });
    ctx.api.on('claude:done', ({ requestId, stopReason }) => {
      if (this.pending?.requestId !== requestId) return;
      const msg = this.pending.message;
      msg.streaming = false;
      if (stopReason === 'max_tokens') msg.note = t('claude.truncated');
      if (stopReason === 'aborted' && !msg.content) msg.content = `_${t('claude.stopped')}_`;
      this.pending = null;
      this.render();
    });
    ctx.api.on('claude:error', ({ requestId, code, message }) => {
      if (this.pending?.requestId !== requestId) return;
      const msg = this.pending.message;
      msg.streaming = false;
      msg.error = { code, message };
      this.pending = null;
      this.render();
    });
    ctx.api.on('claude:prompt', ({ text, action }) => {
      this.toggle(true);
      if (action === 'summarize') this.send(t('claude.prompt.summarize'), { includePage: true });
      else if (text) this.send(t('claude.prompt.explain', { text: text.length > 2000 ? `${text.slice(0, 2000)}…` : text }), { includePage: true });
    });
  }

  build() {
    this.el.innerHTML = `
      <div class="cl-head">
        <div class="cl-title"><span class="spark">${icon('spark')}</span>${esc(t('claude.title'))}<span class="cl-model"></span></div>
        <button class="icon-btn small" data-act="new" title="${esc(t('claude.newChat'))}">${icon('plus')}</button>
        <button class="icon-btn small" data-act="close" title="${esc(t('common.close'))}">${icon('close')}</button>
      </div>
      <div class="cl-body"></div>
      <div class="cl-foot">
        <div class="cl-context">
          <label><span class="switch"><input type="checkbox" id="cl-page"></span><span class="page-name"></span></label>
        </div>
        <div class="cl-input-wrap">
          <textarea id="cl-input" rows="1" placeholder="${esc(t('claude.placeholder'))}"></textarea>
          <button class="icon-btn" id="cl-send" title="${esc(t('claude.send'))}">${icon('send')}</button>
        </div>
        <div class="cl-note">${esc(t('claude.note'))}</div>
      </div>`;
    this.body = this.el.querySelector('.cl-body');
    this.nodes = [];
    this.input = this.el.querySelector('#cl-input');
    this.sendBtn = this.el.querySelector('#cl-send');
    this.pageToggle = this.el.querySelector('#cl-page');
    this.pageName = this.el.querySelector('.page-name');
    this.modelBadge = this.el.querySelector('.cl-model');

    this.el.querySelector('[data-act="close"]').addEventListener('click', () => this.toggle(false));
    this.el.querySelector('[data-act="new"]').addEventListener('click', () => this.reset());
    this.pageToggle.checked = this.includePage;
    this.pageToggle.addEventListener('change', () => {
      this.includePage = this.pageToggle.checked;
    });
    this.input.addEventListener('input', () => this.autosize());
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        this.submit();
      }
      if (e.key === 'Escape' && this.pending) this.stop();
    });
    this.sendBtn.addEventListener('click', () => (this.pending ? this.stop() : this.submit()));
    this.body.addEventListener('click', (e) => {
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
          setTimeout(() => { copy.textContent = 'Copy'; }, 1200);
        });
        return;
      }
      const copyMsg = e.target.closest('[data-copy-msg]');
      if (copyMsg) {
        const msg = this.messages[Number(copyMsg.dataset.copyMsg)];
        if (msg) navigator.clipboard.writeText(msg.content).then(() => ctx.ui.toast(t('common.copied'), 'copy'));
        return;
      }
      const chip = e.target.closest('[data-prompt]');
      if (chip) {
        this.send(chip.dataset.prompt, { includePage: chip.dataset.page === '1' || this.includePage });
        return;
      }
      if (e.target.closest('[data-open-settings]')) ctx.ui.openInternal('shark://settings/#claude');
      if (e.target.closest('[data-retry]')) this.retry();
    });
    this.render();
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
    if (open) {
      this.updateContext();
      setTimeout(() => this.input.focus(), 200);
    }
  }

  updateContext() {
    const tab = ctx.tabs.active;
    const web = tab && /^https?:/i.test(tab.url);
    this.pageName.textContent = web ? t('claude.usePage', { title: tab.displayTitle() }) : t('claude.noPage');
    this.pageToggle.disabled = !web;
    this.modelBadge.textContent = MODEL_NAMES[ctx.settings.claude.model] || '';
  }

  autosize() {
    this.input.style.height = 'auto';
    this.input.style.height = `${Math.min(160, this.input.scrollHeight)}px`;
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
    const usePage = (includePage ?? this.includePage) && tab && /^https?:/i.test(tab.url);
    this.messages.push({ role: 'user', content: text });
    const message = { role: 'assistant', content: '', streaming: true, page: null };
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

  reset() {
    this.stop();
    this.pending = null;
    this.messages = [];
    this.render();
    this.input.focus();
  }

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
    this.updateContext();
    this.sendBtn.innerHTML = icon(this.pending ? 'stop' : 'send');
    this.sendBtn.title = t(this.pending ? 'claude.stop' : 'claude.send');
    const nearBottom = this.body.scrollHeight - this.body.scrollTop - this.body.clientHeight < 80;

    if (!this.messages.length) {
      this.nodes = [];
      const hasKey = ctx.settings.claude.hasKey;
      const prompts = [
        ['sparkles', 'claude.chip.summarize', 'claude.prompt.summarize'],
        ['check', 'claude.chip.keyPoints', 'claude.prompt.keyPoints'],
        ['info', 'claude.chip.eli5', 'claude.prompt.eli5'],
        ['language', 'claude.chip.translate', 'claude.prompt.translate'],
      ];
      this.body.innerHTML = `
        <div class="cl-empty">
          <div class="hero">${icon('spark')}</div>
          <h2>${esc(t('claude.emptyTitle'))}</h2>
          <p>${esc(t('claude.emptyText'))}</p>
          <div class="cl-chips">${prompts.map(([ic, label, prompt]) => `<button class="cl-chip" data-page="1" data-prompt="${esc(t(prompt))}">${icon(ic)}${esc(t(label))}</button>`).join('')}</div>
          ${hasKey ? '' : `<div class="cl-nokey"><b>${esc(t('claude.noKeyTitle'))}</b><br>${esc(t('claude.noKeyText'))}<br><button class="btn primary" data-open-settings>${icon('key', 'icon icon-s')}${esc(t('claude.addKey'))}</button></div>`}
        </div>`;
      return;
    }

    if (this.body.querySelector('.cl-empty')) this.body.innerHTML = '';
    this.nodes = this.nodes || [];
    while (this.nodes.length > this.messages.length) this.nodes.pop().remove();
    this.messages.forEach((m, i) => {
      const key = `${m.content.length}|${m.streaming}|${m.error?.code || ''}|${m.page ? 1 : 0}|${m.note || ''}`;
      let node = this.nodes[i];
      if (!node) {
        node = document.createElement('div');
        this.body.appendChild(node);
        this.nodes[i] = node;
      } else if (node.dataset.key === key) {
        return;
      }
      node.dataset.key = key;
      const [cls, html] = this.messageView(m, i);
      node.className = cls;
      node.innerHTML = html;
    });
    if (nearBottom || this.pending) this.body.scrollTop = this.body.scrollHeight;
  }

  messageView(m, i) {
    if (m.role === 'user') return ['cl-msg user', `<div class="bubble">${esc(m.content)}</div>`];
    const page = m.page?.used ? `<div class="cl-page-chip">${icon('globe')}${esc(m.page.title || m.page.url)}${m.page.truncated ? ` · ${esc(t('claude.pageTruncated'))}` : ''}</div>` : '';
    if (m.error) {
      const action = m.error.code === 'no_key' || m.error.code === 'auth'
        ? `<button class="btn" data-open-settings>${esc(t('claude.addKey'))}</button>`
        : `<button class="btn" data-retry>${esc(t('common.retry'))}</button>`;
      return ['cl-msg assistant', `${page}<div class="cl-error">${esc(this.errorText(m.error.code))}<br>${action}</div>`];
    }
    const content = m.content ? renderMarkdown(m.content) : '<div class="cl-thinking"><i></i><i></i><i></i></div>';
    const tools = !m.streaming && m.content ? `<div class="cl-tools"><button class="icon-btn small" data-copy-msg="${i}" title="${esc(t('common.copy'))}">${icon('copy')}</button></div>` : '';
    const note = m.note ? `<div class="faint" style="font-size:12px">${esc(m.note)}</div>` : '';
    return [`cl-msg assistant${m.streaming && m.content ? ' streaming' : ''}`, `${page}<div class="bubble">${content}</div>${note}${tools}`];
  }
}
