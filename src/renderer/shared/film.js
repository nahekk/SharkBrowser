// Short looping "films" that show how something is done: a drawn window, a pointer that moves and clicks.
// They are ordinary elements moved by the Web Animations API, so they follow the theme and stay sharp.
import { icon } from './icons.js';
import { t } from './i18n.js';
import { esc } from './util.js';

const WIDTH = 640; // the stage is laid out in these pixels and scaled to the space there is
const HEIGHT = 340;
const EASE = 'cubic-bezier(0.45, 0.05, 0.2, 1)';
const STOPPED = Symbol('stopped');

/**
 * scenes: [{ caption, html, play(film) }]. A scene starts from its html and play() acts it out with
 * move, click, type, fly, show and wait. With several scenes the captions are listed as steps.
 */
export class Film {
  constructor(host, scenes, { label = '' } = {}) {
    this.scenes = scenes;
    this.index = 0;
    this.run = 0;
    this.paused = false;
    this.visible = false;
    this.still = document.documentElement.dataset.motion === 'reduced' || matchMedia('(prefers-reduced-motion: reduce)').matches;
    const steps = scenes.length > 1;
    host.classList.add('film');
    host.innerHTML = `
      <div class="film-screen" role="img" aria-label="${esc(label)}"><div class="film-stage"></div>
        ${this.still ? '' : `<button type="button" class="film-toggle"></button>`}</div>
      ${steps ? `<ol class="film-steps">${scenes.map((s, i) => `<li><button type="button" data-scene="${i}"><b>${i + 1}</b><span>${s.caption}</span></button></li>`).join('')}</ol>` : ''}`;
    this.host = host;
    this.screen = host.querySelector('.film-screen');
    this.stage = host.querySelector('.film-stage');
    this.toggle = host.querySelector('.film-toggle');
    this.toggle?.addEventListener('click', () => this.pause(!this.paused));
    host.querySelector('.film-steps')?.addEventListener('click', (e) => {
      const b = e.target.closest('[data-scene]');
      if (!b) return;
      this.pause(false);
      this.start(Number(b.dataset.scene));
    });
    this.sizer = new ResizeObserver(() => {
      this.scale = this.screen.clientWidth / WIDTH;
      this.stage.style.transform = `scale(${this.scale})`;
    });
    this.sizer.observe(this.screen);
    // It only plays while it can be seen.
    this.watcher = new IntersectionObserver(([entry]) => {
      const was = this.visible;
      this.visible = entry.isIntersecting;
      this.sync();
      if (this.visible && !was && !this.run) this.start(0);
    });
    this.watcher.observe(this.screen);
    this.pause(false);
  }

  destroy() {
    this.run = -1;
    this.sizer.disconnect();
    this.watcher.disconnect();
  }

  pause(on) {
    this.paused = on;
    if (this.toggle) {
      this.toggle.innerHTML = icon(on ? 'play' : 'pause');
      this.toggle.title = t(on ? 'film.play' : 'film.pause');
      this.toggle.setAttribute('aria-label', this.toggle.title);
    }
    this.sync();
  }

  get held() {
    return this.paused || !this.visible;
  }

  sync() {
    for (const a of this.stage.getAnimations({ subtree: true })) {
      if (this.held) a.pause();
      else if (a.playState === 'paused') a.play();
    }
    this.host.classList.toggle('held', this.held);
  }

  async start(index) {
    if (this.run < 0) return;
    const run = ++this.run;
    this.index = index;
    const scene = this.scenes[index];
    for (const b of this.host.querySelectorAll('[data-scene]')) b.parentElement.classList.toggle('on', Number(b.dataset.scene) === index);
    this.stage.innerHTML = `${scene.html}<div class="fm-pointer"><svg viewBox="0 0 24 24" width="26" height="26"><path d="M5 2.5v16.2l4.3-3.9 2.9 6.5 3-1.3-2.9-6.4 5.9-.4z" fill="#fff" stroke="#10131a" stroke-width="1.4" stroke-linejoin="round"/></svg></div>`;
    this.pointer = this.stage.querySelector('.fm-pointer');
    this.at = scene.from || [WIDTH * 0.62, HEIGHT * 0.86];
    this.pointer.style.transform = `translate(${this.at[0]}px, ${this.at[1]}px)`;
    this.pointer.hidden = scene.pointer === false;
    const act = Object.fromEntries(['move', 'click', 'type', 'fly', 'show', 'wait', 'count'].map((name) => [name, async (...args) => {
      if (run !== this.run) throw STOPPED;
      const out = await this[name](...args);
      if (run !== this.run) throw STOPPED;
      return out;
    }]));
    act.$ = (sel) => this.stage.querySelector(sel);
    try {
      await act.wait(350);
      await scene.play(act);
      if (this.still) return; // the last picture stays; the steps are there to go on
      await act.wait(scene.hold ?? 1500);
      this.start((index + 1) % this.scenes.length);
    } catch (err) {
      if (err !== STOPPED) console.error(err);
    }
  }

  /* ---------------- What a scene can do ---------------- */

  wait(ms) {
    if (this.still) return Promise.resolve();
    return new Promise((resolve) => {
      let left = ms;
      let last = performance.now();
      const { run } = this;
      const tick = (now) => {
        if (run !== this.run) return resolve();
        if (!this.held) left -= now - last;
        last = now;
        return left <= 0 ? resolve() : requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  }

  async animate(el, frames, options) {
    const a = el.animate(frames, { fill: 'both', easing: EASE, ...options, ...(this.still ? { duration: 0, delay: 0 } : {}) });
    if (this.held && !this.still) a.pause();
    await a.finished.catch(() => {});
    return a;
  }

  /** Middle of an element, in stage pixels. */
  centre(target) {
    if (Array.isArray(target)) return target;
    const el = typeof target === 'string' ? this.stage.querySelector(target) : target;
    const r = el.getBoundingClientRect();
    const s = this.stage.getBoundingClientRect();
    const scale = this.scale || 1;
    return [(r.left - s.left + r.width / 2) / scale, (r.top - s.top + r.height / 2) / scale];
  }

  async move(target, ms = 850) {
    const to = this.centre(target);
    const from = this.at;
    this.at = to;
    const mid = [(from[0] + to[0]) / 2 + (to[1] - from[1]) * 0.12, (from[1] + to[1]) / 2 - (to[0] - from[0]) * 0.08]; // a slight curve, like a hand
    await this.animate(this.pointer, [from, mid, to].map(([x, y]) => ({ transform: `translate(${x}px, ${y}px)` })), { duration: ms });
  }

  async click(target) {
    await this.move(target);
    const el = typeof target === 'string' ? this.stage.querySelector(target) : target;
    const ring = document.createElement('i');
    ring.className = 'fm-ring';
    ring.style.cssText = `left:${this.at[0]}px;top:${this.at[1]}px`;
    this.stage.append(ring);
    this.animate(ring, [{ transform: 'scale(0.2)', opacity: 0.9 }, { transform: 'scale(1)', opacity: 0 }], { duration: 460 }).then(() => ring.remove());
    if (el instanceof Element) await this.animate(el, [{ scale: 1 }, { scale: 0.93 }, { scale: 1 }], { duration: 240 });
    await this.wait(140);
  }

  async type(sel, text, ms = 38) {
    const el = this.stage.querySelector(sel);
    el.classList.add('typing');
    for (let i = this.still ? text.length : 1; i <= text.length; i++) {
      el.textContent = text.slice(0, i);
      await this.wait(ms);
    }
    el.classList.remove('typing');
  }

  /** Turns classes on: the stylesheet does the rest ("in" lets something appear). */
  async show(sel, cls = 'in', stagger = 0) {
    for (const el of this.stage.querySelectorAll(sel)) {
      el.classList.add(...cls.split(' '));
      if (stagger) await this.wait(stagger);
    }
  }

  /** Throws a small tile in an arc from one place to another. */
  async fly(from, to, html, { ms = 900, lift = 70 } = {}) {
    const a = this.centre(from);
    const b = this.centre(to);
    const el = document.createElement('div');
    el.className = 'fm-fly';
    el.innerHTML = html;
    this.stage.append(el);
    const steps = 14;
    const frames = Array.from({ length: steps + 1 }, (_, i) => {
      const p = i / steps;
      const x = a[0] + (b[0] - a[0]) * p;
      const y = a[1] + (b[1] - a[1]) * p - Math.sin(p * Math.PI) * lift;
      return { transform: `translate(${x}px, ${y}px) translate(-50%, -50%) scale(${0.6 + Math.sin(p * Math.PI) * 0.6}) rotate(${Math.sin(p * Math.PI * 2) * 9}deg)`, opacity: i === 0 || i === steps ? 0 : 1 };
    });
    await this.animate(el, frames, { duration: ms, easing: 'cubic-bezier(0.5, 0, 0.4, 1)' });
    el.remove();
  }

  /** Counts a number up. */
  async count(sel, to, ms = 900) {
    const el = this.stage.querySelector(sel);
    const steps = this.still ? 1 : 24;
    for (let i = 1; i <= steps; i++) {
      el.textContent = String(Math.round(to * (1 - (1 - i / steps) ** 2)));
      await this.wait(ms / steps);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Drawn windows                                                      */
/* ------------------------------------------------------------------ */

/** A browser window: x, y, w, h in stage pixels. `tools` goes to the right of the address. */
export function filmWindow({ cls = '', x = 24, y = 20, w = 592, h = 300, title, url = '', logo = '', tools = '', body = '' }) {
  return `<div class="fm-win ${cls}" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px">
    <div class="fm-tabs"><span class="fm-tab">${logo}<em>${esc(title)}</em></span><i></i><i></i><i></i></div>
    <div class="fm-bar"><span class="fm-url">${esc(url)}</span><span class="fm-tools">${tools}</span></div>
    <div class="fm-page">${body}</div>
  </div>`;
}
