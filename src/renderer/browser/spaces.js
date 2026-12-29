// Spaces in the window UI: the switcher in the title bar or sidebar, the menu and the editor.
// The tabs themselves are handled by TabManager (tabs.js), the cookie jars by main/spaces.js.
import { ctx } from './ctx.js';
import { icon } from '/shared/icons.js';
import { t, tn } from '/shared/i18n.js';
import { esc } from '/shared/util.js';
import { GROUP_COLORS } from './tabs.js';

const $ = (id) => document.getElementById(id);
const isMac = ctx.platform === 'darwin';
const MAX_SPACES = 12;

export const spaceName = (s) => s?.name || t('spaces.default');
const badge = (s) => `<span class="sp-badge" data-color="${esc(s.color)}">${icon(s.icon)}</span>`;
const keyFor = (i) => (i < 9 ? `${isMac ? '⌃' : 'Alt+'}${i + 1}` : '');

export class SpacesUI {
  constructor() {
    $('btn-space').addEventListener('click', () => this.open($('btn-space')));
    $('side-spaces').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b?.dataset.id) ctx.tabs.switchSpace(b.dataset.id);
      else if (b) this.edit(null);
    });
    $('side-spaces').addEventListener('contextmenu', (e) => {
      const id = e.target.closest('[data-id]')?.dataset.id;
      e.preventDefault();
      if (id) this.edit(ctx.spaces.find((s) => s.id === id));
    });
    // Scrolling over the row of spaces goes through them.
    $('side-spaces').addEventListener('wheel', (e) => {
      if (this.wheeled || !e.deltaY) return;
      this.wheeled = true;
      setTimeout(() => { this.wheeled = false; }, 260);
      this.step(e.deltaY > 0 ? 1 : -1);
    }, { passive: true });
  }

  get current() {
    return ctx.spaces.find((s) => s.id === ctx.tabs.space) || ctx.spaces[0];
  }

  step(dir) {
    const i = ctx.spaces.findIndex((s) => s.id === ctx.tabs.space) + dir;
    if (ctx.spaces[i]) ctx.tabs.switchSpace(ctx.spaces[i].id);
  }

  render() {
    const s = this.current;
    const several = ctx.kind === 'normal' && ctx.spaces.length > 1;
    const btn = $('btn-space');
    btn.hidden = ctx.kind !== 'normal' || !(several || ctx.tabs.vertical);
    btn.innerHTML = `${badge(s)}<span class="sp-name">${esc(spaceName(s))}</span>${icon('chevronDown', 'icon sp-chev')}`;
    btn.title = t('spaces.switch');
    ctx.ui.app.dataset.color = s.color; // --g: the space's colour
    ctx.ui.app.classList.toggle('other-space', s.id !== 'default');
    const row = $('side-spaces');
    row.hidden = ctx.kind !== 'normal';
    row.innerHTML = ctx.spaces.map((x, i) => `<button role="tab" aria-selected="${x === s}" class="${x === s ? 'on' : ''}" data-id="${esc(x.id)}" data-color="${esc(x.color)}" title="${esc([spaceName(x), keyFor(i)].filter(Boolean).join('  ·  '))}">${icon(x.icon)}</button>`).join('')
      + (ctx.spaces.length < MAX_SPACES ? `<button class="sp-add" title="${esc(t('spaces.new'))}">${icon('plus')}</button>` : '');
    ctx.tabs.layout();
  }

  onChanged(forward) {
    this.render();
    const strip = $('tabstrip');
    strip.classList.remove('space-next', 'space-prev');
    void strip.offsetWidth;
    strip.classList.add(forward ? 'space-next' : 'space-prev');
    clearTimeout(this.animTimer);
    this.animTimer = setTimeout(() => strip.classList.remove('space-next', 'space-prev'), 340);
  }

  open(anchor) {
    if (ctx.kind !== 'normal') return;
    const row = (s, i) => {
      const n = ctx.tabs.tabsIn(s.id).length;
      return `<div class="sp-row${s.id === ctx.tabs.space ? ' on' : ''}">
        <button class="menu-item" data-id="${esc(s.id)}">${badge(s)}<span class="label"><b>${esc(spaceName(s))}</b><small>${esc(tn('groups.tabs', n))}</small></span><span class="accel">${esc(keyFor(i))}</span></button>
        <button class="icon-btn small" data-edit="${esc(s.id)}" title="${esc(t('common.edit'))}">${icon('edit')}</button>
      </div>`;
    };
    const el = ctx.ui.openPopup('spaces-menu', anchor, `
      <div class="sp-head"><b>${esc(t('spaces.title'))}</b><span>${esc(t('spaces.intro'))}</span></div>
      ${ctx.spaces.map(row).join('')}
      <div class="menu-sep"></div>
      <button class="menu-item" data-new ${ctx.spaces.length >= MAX_SPACES ? 'disabled' : ''}>${icon('plus')}<span class="label">${esc(t('spaces.newDots'))}</span></button>`,
    { width: 292, align: anchor.id === 'btn-menu' ? 'right' : 'left' });
    el?.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      ctx.ui.closePopups();
      if (b.dataset.id) ctx.tabs.switchSpace(b.dataset.id);
      else this.edit(b.dataset.edit ? ctx.spaces.find((s) => s.id === b.dataset.edit) : null);
    });
  }

  moveTab(tab, id) {
    const space = ctx.spaces.find((s) => s.id === id);
    if (!space) return;
    ctx.tabs.moveToSpace(tab, id);
    ctx.ui.toast(t('spaces.moved', { name: spaceName(space) }), 'layers', { label: t('spaces.show'), run: () => ctx.tabs.switchSpace(id) });
  }

  /** Creates (space = null) or edits a space. moveTab: a tab that goes to the new space. */
  edit(space, { moveTab = null } = {}) {
    if (ctx.kind !== 'normal' || $('space-dialog')) return;
    ctx.ui.closePopups();
    const used = new Set(ctx.spaces.map((s) => s.color));
    const state = {
      color: space?.color || GROUP_COLORS.find((c) => c !== 'grey' && !used.has(c)) || 'blue',
      icon: space?.icon || ctx.spaceIcons.find((i) => !ctx.spaces.some((s) => s.icon === i)) || 'star',
    };
    const scrim = document.createElement('div');
    scrim.id = 'space-dialog';
    scrim.className = 'modal-scrim';
    scrim.innerHTML = `
      <form class="modal sp-edit" role="dialog" aria-modal="true" aria-labelledby="sp-title">
        <div class="sp-top"><span class="sp-badge big">${icon(state.icon)}</span><h2 id="sp-title">${esc(t(space ? 'spaces.edit' : 'spaces.new'))}</h2></div>
        <input name="name" class="input" maxlength="30" spellcheck="false" autocomplete="off" placeholder="${esc(space?.id === 'default' ? t('spaces.default') : t('spaces.namePlaceholder'))}" value="${esc(space?.name || '')}">
        <div class="sp-label">${esc(t('spaces.color'))}</div>
        <div class="tg-colors">${GROUP_COLORS.map((c) => `<button type="button" class="tg-color" data-color="${c}" title="${esc(t(`groups.color.${c}`))}"></button>`).join('')}</div>
        <div class="sp-label">${esc(t('spaces.icon'))}</div>
        <div class="sp-icons">${ctx.spaceIcons.map((i) => `<button type="button" data-ic="${i}">${icon(i)}</button>`).join('')}</div>
        <p class="sp-note">${icon('info', 'icon icon-s')}<span>${esc(t(space?.id === 'default' ? 'spaces.noteDefault' : 'spaces.note'))}</span></p>
        <div class="modal-actions">
          ${space && space.id !== 'default' ? `<button type="button" class="btn danger" data-act="delete">${esc(t('spaces.delete'))}</button><span style="flex:1"></span>` : ''}
          <button type="button" class="btn" data-act="cancel">${esc(t('common.cancel'))}</button>
          <button class="btn primary">${esc(t(space ? 'common.save' : 'spaces.create'))}</button>
        </div>
      </form>`;
    ctx.ui.app.append(scrim);
    requestAnimationFrame(() => scrim.classList.add('in'));
    const form = scrim.querySelector('form');
    const name = form.elements.name;
    const paint = () => {
      const top = scrim.querySelector('.sp-badge.big');
      top.dataset.color = state.color;
      top.innerHTML = icon(state.icon);
      for (const b of form.querySelectorAll('.tg-color')) b.classList.toggle('on', b.dataset.color === state.color);
      for (const b of form.querySelectorAll('[data-ic]')) b.classList.toggle('on', b.dataset.ic === state.icon);
    };
    paint();
    setTimeout(() => name.focus(), 40);
    const close = () => {
      scrim.classList.remove('in');
      scrim.classList.add('out');
      scrim.removeAttribute('id');
      setTimeout(() => scrim.remove(), 200);
    };
    let armed = false;
    scrim.addEventListener('click', async (e) => {
      if (e.target === scrim) return close();
      const b = e.target.closest('button');
      if (!b) return undefined;
      if (b.dataset.color) state.color = b.dataset.color;
      if (b.dataset.ic) state.icon = b.dataset.ic;
      if (b.dataset.act === 'cancel') return close();
      if (b.dataset.act === 'delete') {
        if (!armed) { // a second click confirms
          armed = true;
          b.textContent = t('spaces.deleteConfirm');
          return undefined;
        }
        close();
        await ctx.api.invoke('spaces:remove', space.id).catch(() => {});
        ctx.ui.toast(t('spaces.deleted', { name: spaceName(space) }), 'layers');
      }
      return paint();
    });
    scrim.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') close();
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const value = name.value.trim();
      if (!value && space?.id !== 'default') {
        name.focus();
        return;
      }
      const data = { name: value, ...state };
      if (space) {
        close();
        await ctx.api.invoke('spaces:update', space.id, data).catch(() => {});
        return;
      }
      const made = await ctx.api.invoke('spaces:add', data).catch(() => null);
      close();
      if (!made?.id) return;
      if (!ctx.spaces.some((s) => s.id === made.id)) ctx.tabs.onSpaces([...ctx.spaces, made]);
      if (moveTab && !moveTab.closing) this.moveTab(moveTab, made.id);
      else ctx.tabs.switchSpace(made.id);
    });
  }
}
