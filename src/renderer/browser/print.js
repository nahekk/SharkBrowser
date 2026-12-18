// Print preview dialog: live PDF preview, printers, "Save as PDF", layout options.
import { ctx } from './ctx.js';
import { icon } from '/shared/icons.js';
import { t, tn } from '/shared/i18n.js';
import { esc } from '/shared/util.js';

const PDF = '__pdf__';
const PREFS_KEY = 'shark.print';
const PAPERS = ['A4', 'Letter', 'Legal', 'A3', 'A5', 'Tabloid'];

function loadPrefs() {
  try {
    return { destination: '', landscape: false, color: true, paper: 'A4', margins: 'default', scale: 100, headers: false, background: false, duplex: 'simplex', ...JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') };
  } catch {
    return { destination: '', landscape: false, color: true, paper: 'A4', margins: 'default', scale: 100, headers: false, background: false, duplex: 'simplex' };
  }
}

export class PrintDialog {
  constructor() {
    this.el = null;
    this.tab = null;
    this.seq = 0;
    this.blobUrl = null;
    this.timer = null;
  }

  get isOpen() {
    return Boolean(this.el);
  }

  async open(tab = ctx.tabs.active) {
    if (!tab || this.el) return;
    if (!tab.ready || !tab.wcId) {
      ctx.ui.toast(t('print.notReady'), 'print');
      return;
    }
    ctx.ui.closePopups();
    this.tab = tab;
    this.prefs = loadPrefs();
    this.state = { ...this.prefs, pagesMode: 'all', pages: '', copies: 1 };
    this.build();
    const printers = await ctx.api.invoke('print:printers', tab.wcId).catch(() => []);
    if (!this.el) return;
    this.printers = printers;
    const known = printers.some((p) => p.name === this.state.destination) || this.state.destination === PDF;
    if (!known) this.state.destination = printers.find((p) => p.isDefault)?.name || printers[0]?.name || PDF;
    this.renderDestinations();
    this.sync();
    this.refresh(0);
  }

  build() {
    const s = this.state;
    const seg = (name, options) => `<div class="seg pd-seg" data-name="${name}">${options.map(([v, label, ic]) => `<button type="button" data-v="${esc(v)}">${ic ? icon(ic) : ''}${esc(label)}</button>`).join('')}</div>`;
    const el = document.createElement('div');
    el.className = 'modal-scrim';
    el.id = 'print-scrim';
    el.innerHTML = `
      <div class="print-dialog" role="dialog" aria-modal="true" aria-label="${esc(t('print.title'))}">
        <div class="pd-preview">
          <iframe class="pd-frame" title="${esc(t('print.preview'))}"></iframe>
          <div class="pd-loading"><span class="spinner"></span></div>
          <div class="pd-error" hidden></div>
        </div>
        <form class="pd-side" novalidate>
          <div class="pd-head">
            <h2>${esc(t('print.title'))}</h2>
            <div class="pd-sheets"></div>
          </div>
          <div class="pd-rows">
            <label class="pd-row"><span>${esc(t('print.destination'))}</span><select class="input" name="destination"></select></label>
            <div class="pd-row"><span>${esc(t('print.pages'))}</span>
              <div class="pd-col">${seg('pagesMode', [['all', t('print.pagesAll')], ['custom', t('print.pagesCustom')]])}
                <input class="input" name="pages" placeholder="${esc(t('print.pagesPlaceholder'))}" spellcheck="false" hidden></div></div>
            <div class="pd-row" data-printer-only><span>${esc(t('print.copies'))}</span>
              <div class="stepper"><button type="button" data-step="-1">${icon('minus')}</button><input class="input" name="copies" inputmode="numeric" value="1"><button type="button" data-step="1">${icon('plus')}</button></div></div>
            <div class="pd-row"><span>${esc(t('print.layout'))}</span>${seg('landscape', [['false', t('print.portrait'), 'portrait'], ['true', t('print.landscape'), 'landscape']])}</div>
            <div class="pd-row" data-printer-only><span>${esc(t('print.color'))}</span>${seg('color', [['true', t('print.colorOn')], ['false', t('print.colorOff')]])}</div>
            <details class="pd-more">
              <summary>${icon('chevronRight', 'icon icon-s')}${esc(t('print.more'))}</summary>
              <label class="pd-row"><span>${esc(t('print.paper'))}</span><select class="input" name="paper">${PAPERS.map((p) => `<option value="${p}">${p}</option>`).join('')}</select></label>
              <label class="pd-row"><span>${esc(t('print.margins'))}</span><select class="input" name="margins">
                <option value="default">${esc(t('print.marginsDefault'))}</option><option value="minimum">${esc(t('print.marginsMinimum'))}</option><option value="none">${esc(t('print.marginsNone'))}</option></select></label>
              <label class="pd-row"><span>${esc(t('print.scale'))}</span><div class="pd-scale"><input class="input" name="scale" inputmode="numeric"><span>%</span></div></label>
              <label class="pd-row" data-printer-only><span>${esc(t('print.duplex'))}</span><select class="input" name="duplex">
                <option value="simplex">${esc(t('print.duplexOff'))}</option><option value="longEdge">${esc(t('print.duplexLong'))}</option><option value="shortEdge">${esc(t('print.duplexShort'))}</option></select></label>
              <div class="pd-row top"><span>${esc(t('print.options'))}</span><div class="pd-col">
                <label class="check-row"><input type="checkbox" name="headers">${esc(t('print.headers'))}</label>
                <label class="check-row"><input type="checkbox" name="background">${esc(t('print.background'))}</label></div></div>
            </details>
          </div>
          <div class="pd-foot">
            <button type="button" class="btn" data-act="cancel">${esc(t('common.cancel'))}</button>
            <button type="submit" class="btn primary" data-act="print"></button>
          </div>
        </form>
      </div>`;
    document.getElementById('app').appendChild(el);
    this.el = el;
    this.frame = el.querySelector('.pd-frame');
    const form = el.querySelector('form');
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      this.submit();
    });
    el.addEventListener('mousedown', (e) => {
      if (e.target === el) this.close();
    });
    el.querySelector('[data-act="cancel"]').addEventListener('click', () => this.close());
    this.onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      }
    };
    document.addEventListener('keydown', this.onKey, true);
    for (const segEl of el.querySelectorAll('.pd-seg')) {
      segEl.addEventListener('click', (e) => {
        const b = e.target.closest('[data-v]');
        if (!b) return;
        const name = segEl.dataset.name;
        const v = b.dataset.v;
        this.state[name] = v === 'true' ? true : v === 'false' ? false : v;
        this.sync();
        if (name === 'pagesMode' && v === 'custom') setTimeout(() => form.pages.focus(), 20);
        if (name !== 'color') this.refresh();
        else this.applyColor();
      });
    }
    form.destination.addEventListener('change', () => {
      this.state.destination = form.destination.value;
      this.sync();
    });
    form.pages.addEventListener('input', () => {
      this.state.pages = form.pages.value;
      this.refresh(500);
    });
    for (const b of el.querySelectorAll('[data-step]')) {
      b.addEventListener('click', () => {
        this.state.copies = Math.max(1, Math.min(99, (Number(form.copies.value) || 1) + Number(b.dataset.step)));
        this.sync();
      });
    }
    form.copies.addEventListener('change', () => {
      this.state.copies = Math.max(1, Math.min(99, Math.round(Number(form.copies.value)) || 1));
      this.sync();
    });
    for (const name of ['paper', 'margins', 'duplex']) {
      form[name].addEventListener('change', () => {
        this.state[name] = form[name].value;
        if (name !== 'duplex') this.refresh();
      });
    }
    form.scale.addEventListener('change', () => {
      this.state.scale = Math.max(10, Math.min(200, Math.round(Number(form.scale.value)) || 100));
      this.sync();
      this.refresh();
    });
    for (const name of ['headers', 'background']) {
      form[name].addEventListener('change', () => {
        this.state[name] = form[name].checked;
        this.refresh();
      });
    }
    requestAnimationFrame(() => el.classList.add('in'));
  }

  renderDestinations() {
    const select = this.el.querySelector('[name="destination"]');
    select.innerHTML = `${this.printers.map((p) => `<option value="${esc(p.name)}">${esc(p.displayName)}</option>`).join('')}
      ${this.printers.length ? '<option disabled>──────────</option>' : ''}<option value="${PDF}">${esc(t('print.savePdf'))}</option>`;
  }

  sync() {
    const el = this.el;
    const s = this.state;
    const form = el.querySelector('form');
    const pdf = s.destination === PDF;
    form.destination.value = s.destination;
    for (const segEl of el.querySelectorAll('.pd-seg')) {
      for (const b of segEl.querySelectorAll('[data-v]')) b.classList.toggle('on', b.dataset.v === String(s[segEl.dataset.name]));
    }
    form.pages.hidden = s.pagesMode !== 'custom';
    form.copies.value = String(s.copies);
    form.paper.value = s.paper;
    form.margins.value = s.margins;
    form.scale.value = String(s.scale);
    form.duplex.value = s.duplex;
    form.headers.checked = s.headers;
    form.background.checked = s.background;
    for (const row of el.querySelectorAll('[data-printer-only]')) row.hidden = pdf;
    const btn = el.querySelector('[data-act="print"]');
    btn.innerHTML = `${icon(pdf ? 'download' : 'print', 'icon icon-s')}${esc(t(pdf ? 'common.save' : 'print.print'))}`;
    this.applyColor();
  }

  applyColor() {
    this.frame.classList.toggle('mono', this.state.color === false && this.state.destination !== PDF);
  }

  options() {
    const s = this.state;
    return {
      landscape: s.landscape,
      color: s.color,
      copies: s.copies,
      paper: s.paper,
      margins: s.margins,
      scale: s.scale,
      background: s.background,
      headers: s.headers,
      duplex: s.duplex,
      pages: s.pagesMode === 'custom' ? s.pages : '',
      deviceName: s.destination === PDF ? '' : s.destination,
    };
  }

  refresh(delay = 220) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.renderPreview(), delay);
  }

  async renderPreview() {
    if (!this.el) return;
    const seq = ++this.seq;
    this.el.classList.add('busy');
    const res = await ctx.api.invoke('print:preview', this.tab.wcId, this.options()).catch(() => null);
    if (!this.el || seq !== this.seq) return;
    this.el.classList.remove('busy');
    const errorEl = this.el.querySelector('.pd-error');
    const pagesInput = this.el.querySelector('[name="pages"]');
    pagesInput.classList.toggle('invalid', res?.error === 'RANGE');
    if (!res || res.error) {
      errorEl.hidden = false;
      errorEl.textContent = t(res?.error === 'RANGE' ? 'print.badRange' : 'print.previewFailed');
      this.el.querySelector('[data-act="print"]').disabled = true;
      return;
    }
    errorEl.hidden = true;
    this.el.querySelector('[data-act="print"]').disabled = false;
    if (this.blobUrl) URL.revokeObjectURL(this.blobUrl);
    this.blobUrl = URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }));
    this.frame.src = `${this.blobUrl}#toolbar=0&navpanes=0&view=FitH`;
    this.pages = res.pages;
    const sheets = this.state.destination === PDF ? res.pages : Math.ceil(res.pages / (this.state.duplex === 'simplex' ? 1 : 2)) * this.state.copies;
    this.el.querySelector('.pd-sheets').textContent = this.state.destination === PDF ? tn('print.pageCount', res.pages) : tn('print.sheetCount', sheets);
  }

  savePrefs() {
    const s = this.state;
    const keep = { destination: s.destination, landscape: s.landscape, color: s.color, paper: s.paper, margins: s.margins, scale: s.scale, headers: s.headers, background: s.background, duplex: s.duplex };
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(keep)); } catch { /* storage off */ }
  }

  async submit() {
    if (!this.el || this.el.classList.contains('sending')) return;
    const opts = this.options();
    const pdf = this.state.destination === PDF;
    const tab = this.tab;
    this.savePrefs();
    if (pdf) {
      this.el.classList.add('sending');
      const res = await ctx.api.invoke('print:savePdf', tab.wcId, opts).catch(() => null);
      this.el?.classList.remove('sending');
      if (!res) return; // dialog cancelled: keep the preview open
      this.close();
      if (res.error) ctx.ui.toast(t('print.failed'), 'warning');
      else ctx.ui.toast(t('print.savedPdf', { name: res.name }), 'check', { label: t('downloads.showInFolder'), run: () => ctx.api.invoke('print:reveal') });
      return;
    }
    this.close();
    ctx.ui.toast(t('print.sending'), 'print', null, 2200);
    const res = await ctx.api.invoke('print:run', tab.wcId, opts).catch(() => ({ ok: false }));
    if (!res.ok && res.reason !== 'cancelled') ctx.ui.toast(t('print.failed'), 'warning');
  }

  close() {
    if (!this.el) return;
    clearTimeout(this.timer);
    this.seq++;
    document.removeEventListener('keydown', this.onKey, true);
    const el = this.el;
    this.el = null;
    el.classList.remove('in');
    el.classList.add('out');
    setTimeout(() => {
      el.remove();
      if (this.blobUrl) URL.revokeObjectURL(this.blobUrl);
      this.blobUrl = null;
    }, 200);
    this.tab?.webview?.focus();
  }
}
