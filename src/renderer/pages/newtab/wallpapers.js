// "Your wallpapers" in the Customize drawer, and the editor for placing and adjusting one.
import { t } from '/shared/i18n.js';
import { icon } from '/shared/icons.js';
import { esc, debounce } from '/shared/util.js';
import { Backdrop, pickWallpaper, thumbURL, makeThumbs } from '/shared/wallpaper.js';

const api = window.shark;
const $ = (id) => document.getElementById(id);
const SLIDERS = [['zoom', 'zoomIn', '%'], ['brightness', 'sun', '%'], ['shade', 'moon', '%'], ['contrast', 'contrast', '%'], ['saturation', 'palette', '%'], ['blur', 'drop', ' px']];

export class Wallpapers {
  constructor({ onChange }) {
    this.onChange = onChange; // the page then puts the right background class on the body
    this.backdrop = new Backdrop(document.querySelector('.bg'));
    this.state = { items: [], current: '', rotate: 'off' };
    this.shown = null;
    this.editing = null;
  }

  async init() {
    this.state = await api.invoke('ntp:wallpapers').catch(() => this.state);
    this.setupList();
    api.on('wallpapers:changed', (state) => this.update(state));
    await this.showPicked();
    this.renderList();
    makeThumbs(api, this.state.items);
  }

  get ready() {
    return Boolean(this.shown);
  }

  async showPicked() {
    const item = pickWallpaper(this.state);
    this.shown = item && await this.backdrop.show(item) ? item : null;
    this.onChange();
  }

  async update(state) {
    const before = this.state;
    this.state = state;
    this.renderList();
    if (this.editing) return;
    const same = state.items.find((w) => w.id === this.shown?.id);
    if (same && state.rotate !== 'off' && before.rotate === state.rotate) { // rotation: this page keeps its image
      this.shown = same;
      await this.backdrop.show(same);
    } else await this.showPicked();
    if (state.items.length > before.items.length) makeThumbs(api, state.items);
  }

  /* ---------------- The list in the drawer ---------------- */

  setupList() {
    $('wp-list').addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      const id = e.target.closest('[data-id]')?.dataset.id;
      if (act === 'add') this.add();
      else if (act === 'edit') this.edit(id);
      else if (act === 'remove') api.invoke('ntp:removeWallpaper', id);
      else if (id) api.invoke('ntp:selectWallpaper', id);
    });
    $('wp-rotate').addEventListener('change', (e) => api.invoke('ntp:rotateWallpapers', e.target.value));
  }

  renderList() {
    const { items, rotate } = this.state;
    const active = document.body.classList.contains('bg-custom') ? this.shown?.id : '';
    $('wp-list').innerHTML = `${items.map((w) => `
      <div class="wp-item${w.id === active ? ' on' : ''}" data-id="${esc(w.id)}">
        <button type="button" class="wp-pick" title="${esc(w.name || t('ntp.bg.custom'))}" style="background-image:url('${thumbURL(w)}')"></button>
        <span class="wp-acts"><button type="button" data-act="edit" title="${esc(t('ntp.wp.adjust'))}">${icon('sliders')}</button><button type="button" data-act="remove" title="${esc(t('common.remove'))}">${icon('trash')}</button></span>
      </div>`).join('')}
      <button type="button" class="wp-item wp-add" data-act="add">${icon('plus')}<span>${esc(t('ntp.wp.add'))}</span></button>`;
    $('wp-rotate-row').hidden = items.length < 2;
    $('wp-rotate').value = rotate;
  }

  async add() {
    const result = await api.invoke('ntp:addWallpapers').catch(() => ({ added: [], failed: 1 }));
    const note = $('wp-note');
    note.hidden = !result || (!result.failed && !result.full);
    if (result?.full) note.textContent = t('ntp.wp.full', { n: this.state.max });
    else if (result?.failed) note.textContent = t('ntp.wp.failed');
  }

  /* ---------------- The editor ---------------- */

  async edit(id = this.shown?.id) {
    const item = this.state.items.find((w) => w.id === id);
    if (!item || this.editing || !await this.backdrop.show(item)) return;
    this.shown = item;
    this.editing = { ...item };
    const { ranges } = this.state;
    const look = this.editing;
    document.body.classList.add('wp-editing');
    this.onChange();
    $('drawer').hidden = true;

    const stage = document.createElement('div');
    stage.id = 'wp-stage';
    const panel = document.createElement('form');
    panel.id = 'wp-editor';
    panel.className = 'glass';
    panel.innerHTML = `
      <div class="wpe-head"><b>${esc(t('ntp.wp.adjust'))}</b><span>${icon('move', 'icon icon-s')}${esc(t('ntp.wp.hint'))}</span></div>
      <div class="wpe-fit" role="radiogroup">${['cover', 'contain', 'actual'].map((f) => `<button type="button" role="radio" data-fit="${f}">${esc(t(`ntp.wp.fit.${f}`))}</button>`).join('')}</div>
      <div class="wpe-grid">${SLIDERS.map(([key, ic]) => `
        <label>${icon(ic, 'icon icon-s')}<span>${esc(t(`ntp.wp.${key}`))}</span><output></output><input type="range" name="${key}" min="${ranges[key][1]}" max="${ranges[key][2]}" step="1"></label>`).join('')}</div>
      <div class="wpe-foot"><button type="button" class="btn ghost" data-act="reset">${esc(t('ntp.wp.reset'))}</button><i></i><button type="button" class="btn" data-act="cancel">${esc(t('common.cancel'))}</button><button type="submit" class="btn primary">${esc(t('common.save'))}</button></div>`;
    document.body.append(stage, panel);

    const paint = () => {
      this.backdrop.adjust(look);
      for (const [key, , unit] of SLIDERS) {
        const input = panel.elements[key];
        input.value = look[key];
        input.style.setProperty('--p', `${((look[key] - input.min) / (input.max - input.min)) * 100}%`);
        input.previousElementSibling.textContent = `${Math.round(look[key])}${unit}`;
      }
      for (const b of panel.querySelectorAll('[data-fit]')) {
        b.classList.toggle('on', b.dataset.fit === look.fit);
        b.setAttribute('aria-checked', String(b.dataset.fit === look.fit));
      }
    };
    const zoomTo = (zoom) => {
      look.zoom = Math.min(ranges.zoom[2], Math.max(ranges.zoom[1], zoom));
      paint();
    };
    const close = async (save) => {
      removeEventListener('keydown', onKey, true);
      stage.remove();
      panel.remove();
      document.body.classList.remove('wp-editing');
      const { id: edited } = this.editing;
      this.editing = null;
      if (!save) return this.showPicked();
      await api.invoke('ntp:updateWallpaper', edited, look).catch(() => {});
      if (this.state.rotate === 'off') await api.invoke('ntp:selectWallpaper', edited).catch(() => {});
      return this.onChange();
    };
    const onKey = (e) => {
      const step = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] }[e.key];
      if (e.key === 'Escape') close(false);
      else if (step && e.target.type !== 'range') {
        Object.assign(look, this.backdrop.moved(look, ...step));
        paint();
      } else return;
      e.preventDefault();
      e.stopPropagation();
    };
    addEventListener('keydown', onKey, true);

    panel.addEventListener('input', (e) => {
      if (!e.target.name) return;
      look[e.target.name] = Number(e.target.value);
      paint();
    });
    panel.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b?.dataset.fit) Object.assign(look, { fit: b.dataset.fit });
      else if (b?.dataset.act === 'reset') Object.assign(look, this.state.defaults);
      else if (b?.dataset.act === 'cancel') return close(false);
      else return undefined;
      return paint();
    });
    panel.addEventListener('submit', (e) => {
      e.preventDefault();
      close(true);
    });
    // Drag the image itself; the wheel zooms.
    stage.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      stage.setPointerCapture(e.pointerId);
      stage.classList.add('grabbing');
      const from = { x: look.x, y: look.y, px: e.clientX, py: e.clientY };
      const move = (ev) => {
        Object.assign(look, this.backdrop.moved(from, ev.clientX - from.px, ev.clientY - from.py));
        paint();
      };
      stage.addEventListener('pointermove', move);
      stage.addEventListener('lostpointercapture', () => {
        stage.removeEventListener('pointermove', move);
        stage.classList.remove('grabbing');
      }, { once: true });
    });
    stage.addEventListener('wheel', (e) => {
      e.preventDefault();
      zoomTo(look.zoom * (e.deltaY < 0 ? 1.08 : 1 / 1.08));
    }, { passive: false });
    addEventListener('resize', debounce(() => this.editing && paint(), 100));
    paint();
  }
}
