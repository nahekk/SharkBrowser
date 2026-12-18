'use strict';
/*
 * Volume booster: a per-tab gain (0-500%) for the page's <audio> and <video>.
 *
 * Chromium has no per-tab volume, so the gain is applied inside the page: each media element is
 * routed through a Web Audio graph (source -> gain -> limiter -> speakers) in every frame. Two kinds
 * of media are left alone, because Chromium would play them as silence once routed:
 *   - cross-origin files loaded without CORS,
 *   - DRM-protected media (Netflix, Disney+, ...).
 * Routing is permanent for an element, so an element is only touched once the tab's level is not
 * 100%; going back to 100% just sets the gain to 1.
 */
const { webFrameMain } = require('electron');

const MIN = 0;
const MAX = 5;
const levels = new Map(); // webContents id -> level (1 = 100%)
const watched = new WeakSet();

/* Runs in the page (main world of each frame). Must not reference anything outside itself. */
function inPage(level) {
  const KEY = Symbol.for('shark.volumeBooster');
  let st = window[KEY];
  if (!st) {
    st = { ctx: null, gain: null, limiter: null, level: 1, hooked: new WeakSet(), boosted: 0, skipped: new WeakSet(), encrypted: new WeakSet() };
    Object.defineProperty(window, KEY, { value: st });
    // 'encrypted' fires as soon as DRM init data shows up, before the page has set its keys.
    document.addEventListener('encrypted', (e) => st.encrypted.add(e.target), true);

    const reason = (el) => {
      if (el.mediaKeys || st.encrypted.has(el)) return 'protected';
      if (el.readyState < 1) return 'loading'; // wait for metadata, by then DRM media has shown itself
      const src = el.currentSrc || el.src;
      if (!src) return el.srcObject ? 'stream' : 'empty';
      let url;
      try { url = new URL(src, location.href); } catch { return 'invalid'; }
      if (url.protocol === 'blob:' || url.protocol === 'data:' || url.origin === location.origin || el.crossOrigin !== null) return '';
      return 'crossOrigin';
    };
    st.reason = reason;

    st.context = async () => {
      if (!st.ctx) {
        st.ctx = new AudioContext();
        st.gain = st.ctx.createGain();
        // A soft limiter keeps boosted audio from clipping.
        st.limiter = st.ctx.createDynamicsCompressor();
        st.limiter.threshold.value = -2;
        st.limiter.knee.value = 4;
        st.limiter.ratio.value = 14;
        st.limiter.attack.value = 0.002;
        st.limiter.release.value = 0.18;
        st.limiter.connect(st.ctx.destination);
        st.route();
      }
      if (st.ctx.state !== 'running') {
        await Promise.race([st.ctx.resume().catch(() => {}), new Promise((r) => setTimeout(r, 400))]);
      }
      return st.ctx.state === 'running';
    };

    st.route = () => {
      if (!st.ctx) return;
      st.gain.gain.setTargetAtTime(st.level, st.ctx.currentTime, 0.03);
      const boost = st.level > 1;
      if (st.boostRouted === boost) return;
      st.boostRouted = boost;
      st.gain.disconnect();
      st.gain.connect(boost ? st.limiter : st.ctx.destination);
    };

    st.hook = async (el) => {
      if (st.hooked.has(el)) return true;
      if (reason(el)) {
        if (reason(el) === 'protected' || reason(el) === 'crossOrigin') st.skipped.add(el);
        return false;
      }
      if (!(await st.context())) return false;
      if (st.hooked.has(el) || reason(el)) return st.hooked.has(el);
      try {
        st.ctx.createMediaElementSource(el).connect(st.gain);
      } catch {
        st.skipped.add(el); // the page already routes it through its own Web Audio graph
        return false;
      }
      st.hooked.add(el);
      st.skipped.delete(el);
      st.boosted++;
      return true;
    };

    // Media that starts later (next video, SPA navigation) is picked up as it loads and plays.
    const later = (e) => {
      const el = e.target;
      if (st.level !== 1 && (el instanceof HTMLMediaElement)) st.hook(el);
    };
    for (const type of ['loadedmetadata', 'play', 'playing']) document.addEventListener(type, later, true);
  }

  return (async () => {
    if (typeof level === 'number') {
      st.level = level;
      st.route();
    }
    const media = [...document.querySelectorAll('audio, video')];
    if (st.level !== 1) await Promise.all(media.map((el) => st.hook(el)));
    const playing = (el) => !el.paused && !el.ended && el.readyState > 2;
    const unboostable = (el) => st.skipped.has(el) || ['protected', 'crossOrigin'].includes(st.reason(el));
    return {
      media: media.length,
      boosted: media.filter((el) => st.hooked.has(el)).length,
      skipped: media.filter((el) => !st.hooked.has(el) && unboostable(el)).length,
      playing: media.filter(playing).length,
    };
  })();
}

const SCRIPT_BODY = inPage.toString();

async function runInFrame(frame, level) {
  try {
    if (!frame || frame.isDestroyed?.() || !/^(https?|file|blob|data):/i.test(frame.url || '')) return null;
    return await frame.executeJavaScript(`(${SCRIPT_BODY})(${level == null ? 'null' : JSON.stringify(level)})`, false);
  } catch {
    return null;
  }
}

async function runInTab(wc, level) {
  const frames = wc.mainFrame?.framesInSubtree || [];
  const results = (await Promise.all(frames.map((f) => runInFrame(f, level)))).filter(Boolean);
  return results.reduce((sum, r) => ({
    media: sum.media + (r.media || 0),
    boosted: sum.boosted + (r.boosted || 0),
    skipped: sum.skipped + (r.skipped || 0),
    playing: sum.playing + (r.playing || 0),
  }), { media: 0, boosted: 0, skipped: 0, playing: 0 });
}

/** Re-applies the tab's level to frames that load later (navigation, new iframes). */
function watch(wc) {
  if (watched.has(wc)) return;
  watched.add(wc);
  const id = wc.id;
  wc.on('did-frame-finish-load', (_event, _isMainFrame, frameProcessId, frameRoutingId) => {
    const level = levels.get(id);
    if (level == null || level === 1) return;
    let frame = null;
    try { frame = webFrameMain.fromId(frameProcessId, frameRoutingId); } catch { /* gone */ }
    if (frame) runInFrame(frame, level);
  });
  wc.once('destroyed', () => levels.delete(id));
}

/**
 * Sets (level: number) or just reads (level: null) a tab's volume.
 * Returns { level, media, boosted, skipped, playing }.
 */
async function set(wc, level) {
  if (!wc || wc.isDestroyed()) return null;
  if (typeof level === 'number' && Number.isFinite(level)) {
    const value = Math.round(Math.min(MAX, Math.max(MIN, level)) * 100) / 100;
    if (value === 1) levels.delete(wc.id);
    else levels.set(wc.id, value);
    watch(wc);
    const status = await runInTab(wc, value);
    return { level: value, ...status };
  }
  const current = levels.get(wc.id) ?? 1;
  const status = await runInTab(wc, null);
  return { level: current, ...status };
}

function get(wc) {
  return (wc && levels.get(wc.id)) ?? 1;
}

module.exports = { set, get, MIN, MAX };
