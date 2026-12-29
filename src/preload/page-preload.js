'use strict';
/*
 * Preload for every tab. It only exposes an API on Shark's own internal pages
 * (shark://newtab, settings, ...). Regular websites get nothing, except that
 * window.print() opens Shark's print dialog and their Widevine (EME) calls are
 * reported, so the browser can say when protected content plays or fails; the
 * main process also re-checks the sender of every call.
 */
const { contextBridge, ipcRenderer } = require('electron');

const PAGES = new Set(['newtab', 'settings', 'history', 'bookmarks', 'downloads', 'extensions', 'passwords']);

if (location.protocol === 'shark:' && PAGES.has(location.hostname) && window.top === window) {
  const INVOKE = /^(settings|app|update|stats|topsites|pins|favicons|history|bookmarks|downloads|browsingData|sites|suggest|tor|claude|page|win|ext|engines|passwords|ntp|import):[A-Za-z]+$/;
  const EVENTS = new Set(['settings:changed', 'bookmarks:changed', 'downloads:update', 'update:status', 'tor:status', 'ext:changed', 'engines:changed', 'passwords:changed', 'wallpapers:changed', 'import:progress']);

  contextBridge.exposeInMainWorld('shark', {
    platform: process.platform,
    invoke(channel, ...args) {
      if (!INVOKE.test(channel)) return Promise.reject(new Error(`Blocked channel: ${channel}`));
      return ipcRenderer.invoke(channel, ...args);
    },
    on(channel, callback) {
      if (!EVENTS.has(channel)) return () => {};
      const listener = (_event, ...args) => callback(...args);
      ipcRenderer.on(channel, listener);
      return () => ipcRenderer.removeListener(channel, listener);
    },
  });
} else if (/^https?:$/.test(location.protocol) && window.top === window && typeof contextBridge.executeInMainWorld === 'function') {
  // Route window.print() to the browser's print preview instead of the bare system dialog.
  // The callbacks are handed over as arguments (the bridge proxies functions), so pages
  // see no extra globals.
  try {
    contextBridge.executeInMainWorld({
      func: (request) => {
        const print = function print() { request(); };
        Object.defineProperty(print, 'toString', { value: () => 'function print() { [native code] }' });
        window.print = print;
      },
      args: [() => ipcRenderer.send('page:print')],
    });
  } catch { /* leave the native print() */ }

  // What this page may do: Widevine, password/address autofill, offering to save logins.
  let policy = { drm: false, fill: false, save: false, addresses: false };
  try { policy = { ...policy, ...ipcRenderer.sendSync('page:policy') }; } catch { /* defaults */ }

  // Widevine: report EME calls (see main/widevine.js), or refuse Widevine where it isn't allowed.
  try {
    const report = (what) => ipcRenderer.send('page:drm', String(what));
    contextBridge.executeInMainWorld({ func: hookEme, args: [report, policy.drm === true] });
  } catch { /* leave EME untouched */ }

  if (policy.fill || policy.save || policy.addresses) setupAutofill(policy);
}

/*
 * Password and address autofill (see main/passwords.js). This runs in the
 * preload's isolated world: the page can't see or call any of it. It only
 * finds form fields and reports where they are; the suggestions are drawn by
 * the browser, and values arrive here only after the user picked one.
 */
function setupAutofill(policy) {
  const USERNAME_HINT = /user|login|e-?mail|account|ident|konto|nazwa|u[zż]ytkownik|nick|phone|telefon|mobile/i;
  const SKIP_HINT = /search|szukaj|wyszukaj|query|captcha|one.?time|otp|verification|weryfik|coupon|promo|voucher|2fa|token/i;
  const TEXTUAL = new Set(['text', 'email', 'tel', 'url', 'search']);
  let current = null; // { el, field }
  let menu = { open: false, selected: false };
  let lastUsername = '';
  let lastCapture = 0;

  const visible = (el) => {
    if (!el || !el.isConnected || el.disabled || el.readOnly) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05;
  };
  const textual = (el) => el instanceof HTMLInputElement && TEXTUAL.has(el.type);
  const acOf = (el) => (el.getAttribute('autocomplete') || '').toLowerCase();
  const hintOf = (el) => [el.name, el.id, el.placeholder, el.getAttribute('aria-label'), acOf(el), el.labels?.[0]?.textContent].filter(Boolean).join(' ');
  const containerOf = (el) => el.form || el.closest('form, [role="form"], [role="dialog"], dialog') || document.body;
  const passwordFields = (root) => [...root.querySelectorAll('input[type="password"]')].filter(visible);
  const textInputs = (root) => [...root.querySelectorAll('input')].filter((i) => textual(i) && visible(i));

  function usernameFieldFor(root, pw) {
    const inputs = textInputs(root).filter((i) => !SKIP_HINT.test(hintOf(i)) || /\b(username|email)\b/.test(acOf(i)));
    const tagged = inputs.find((i) => /\b(username|email)\b/.test(acOf(i)));
    if (tagged && (!pw || tagged.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING)) return tagged;
    if (!pw) return inputs.find((i) => USERNAME_HINT.test(hintOf(i))) || null;
    const before = inputs.filter((i) => i.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING);
    return before[before.length - 1] || null;
  }

  /* Address fields: from autocomplete tokens, else from names and labels (English and Polish). */
  const AC_ADDRESS = {
    name: 'name', 'given-name': 'given', 'family-name': 'family', 'additional-name': null, organization: 'organization',
    'street-address': 'street', 'address-line1': 'street', 'address-line2': 'line2', 'address-level2': 'city', 'address-level1': 'region',
    'postal-code': 'postal', country: 'country', 'country-name': 'country', tel: 'phone', 'tel-national': 'phone', email: 'email',
  };
  const HINT_ADDRESS = [
    ['email', /e-?mail/i], ['phone', /phone|tel\b|telefon|mobile|kom[oó]rk/i], ['postal', /zip|postal|post.?code|kod.?pocztowy|plz/i],
    ['city', /city|town|miasto|miejscowo/i], ['region', /state|province|region|wojew[oó]dztwo|county/i], ['country', /country|kraj|pa[nń]stwo/i],
    ['line2', /address.?2|line.?2|apartment|suite|lokal|mieszkani/i], ['street', /street|address|addr|ulica|adres/i],
    ['organization', /company|organi[sz]ation|firma/i], ['given', /first.?name|given|fname|imi[eę](?!.*nazw)/i],
    ['family', /last.?name|surname|family|lname|nazwisko/i], ['name', /full.?name|^name$|your.?name|imi[eę] i nazwisko|\bname\b/i],
  ];
  function addressType(el) {
    const tokens = acOf(el).split(/\s+/).filter((x) => x && !/^(section-|shipping|billing|home|work|mobile)/.test(x));
    for (const tok of tokens) if (Object.hasOwn(AC_ADDRESS, tok)) return AC_ADDRESS[tok];
    if (tokens.includes('off') === false && tokens.length && !tokens.every((x) => x === 'on')) return null;
    const hint = hintOf(el);
    if (SKIP_HINT.test(hint)) return null;
    for (const [type, re] of HINT_ADDRESS) if (re.test(hint)) return type;
    return null;
  }
  function addressFields(root) {
    return [...root.querySelectorAll('input, select, textarea')].filter((el) => (el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement || textual(el)) && visible(el) && addressType(el));
  }

  function classify(el) {
    if (!(el instanceof HTMLInputElement) || !visible(el)) return null;
    const ac = acOf(el);
    const root = containerOf(el);
    const pws = passwordFields(root);
    if (el.type === 'password') {
      if (/\bnew-password\b/.test(ac)) return 'new-password';
      if (/\bcurrent-password\b/.test(ac)) return 'password';
      if (pws.length >= 3) return pws.indexOf(el) === 0 ? 'password' : 'new-password';
      if (pws.length === 2) return 'new-password';
      return 'password';
    }
    if (!textual(el)) return null;
    if (pws.length && usernameFieldFor(root, pws[0]) === el) return 'username';
    if (policy.addresses && addressType(el) && addressFields(root).length >= 2) return 'address';
    if (pws.length) return null;
    if (/\busername\b/.test(ac)) return 'username';
    const smallForm = root !== document.body && textInputs(root).length <= 2;
    if (smallForm && !SKIP_HINT.test(hintOf(el)) && (el.type === 'email' || /\bemail\b/.test(ac) || USERNAME_HINT.test(hintOf(el)))) return 'username';
    return null;
  }

  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  };

  function hide() {
    if (!menu.open) return;
    menu = { open: false, selected: false };
    ipcRenderer.send('autofill:hide');
  }

  function query() {
    if (!current || !visible(current.el)) return;
    const { el, field } = current;
    if (field === 'address' ? !policy.addresses : !policy.fill) return;
    ipcRenderer.invoke('autofill:query', { field, rect: rectOf(el), typed: el.value || '' })
      .then((res) => { if (current?.el === el) menu = { open: Boolean(res?.shown), selected: false }; })
      .catch(() => {});
  }

  document.addEventListener('focusin', (e) => {
    const field = classify(e.target);
    if (!field) {
      if (current) hide();
      current = null;
      return;
    }
    current = { el: e.target, field };
    query();
  }, true);
  document.addEventListener('focusout', (e) => {
    if (!current || e.target !== current.el) return;
    // Focus moving to the browser's own suggestion list keeps the field active.
    setTimeout(() => {
      if (current && document.activeElement !== current.el) {
        hide();
        current = null;
      }
    }, 150);
  }, true);
  document.addEventListener('mousedown', (e) => {
    if (current && e.target === current.el && !menu.open) setTimeout(query, 0);
  }, true);
  document.addEventListener('input', (e) => {
    if (!current || e.target !== current.el) return;
    if (current.field === 'username') lastUsername = current.el.value;
    // Typing a password by hand: the suggestions are not wanted any more.
    if (menu.open && current.el.value && (current.field === 'password' || current.field === 'new-password')) hide();
    else if (menu.open) ipcRenderer.send('autofill:typed', current.el.value);
    else if (!current.el.value) query();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (!current || e.target !== current.el || !menu.open || e.isComposing) return;
    const k = e.key;
    if (k === 'ArrowDown' || k === 'ArrowUp' || k === 'PageDown' || k === 'PageUp' || k === 'Escape' || (k === 'Enter' && menu.selected)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      ipcRenderer.send('autofill:key', k);
      if (k === 'Escape' || k === 'Enter') menu = { open: k !== 'Escape' && menu.open, selected: false };
    } else if (k === 'Tab') {
      ipcRenderer.send('autofill:key', k);
      menu = { open: false, selected: false };
    }
  }, true);
  window.addEventListener('scroll', hide, { capture: true, passive: true });
  window.addEventListener('resize', hide, { passive: true });
  window.addEventListener('pagehide', hide);

  ipcRenderer.on('autofill:state', (_event, state) => {
    menu = { open: Boolean(state?.open), selected: Boolean(state?.selected) };
  });

  function setValue(el, value) {
    if (!el || el.disabled || el.readOnly || value == null) return;
    if (el instanceof HTMLSelectElement) {
      const want = String(value).trim().toLowerCase();
      if (!want) return;
      const opt = [...el.options].find((o) => o.value.toLowerCase() === want || o.textContent.trim().toLowerCase() === want)
        || [...el.options].find((o) => o.textContent.trim().toLowerCase().startsWith(want));
      if (!opt) return;
      el.value = opt.value;
    } else {
      el.value = String(value);
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  ipcRenderer.on('autofill:fill', (_event, data) => {
    const anchor = current?.el || document.activeElement;
    if (!anchor || !(anchor instanceof HTMLElement)) return;
    const root = containerOf(anchor);
    menu = { open: false, selected: false };
    if (data?.kind === 'login') {
      const pws = passwordFields(root);
      const pw = current?.field === 'password' ? current.el : pws.find((f) => classify(f) === 'password') || pws[0];
      const user = current?.field === 'username' ? current.el : usernameFieldFor(root, pw || null);
      if (user && data.username) setValue(user, data.username);
      if (pw) setValue(pw, data.password);
      lastUsername = data.username || lastUsername;
    } else if (data?.kind === 'generated') {
      const targets = passwordFields(root).filter((f) => classify(f) === 'new-password');
      for (const f of targets.length ? targets : [anchor]) setValue(f, data.password);
    } else if (data?.kind === 'address') {
      const a = data.fields || {};
      const [given, ...rest] = String(a.name || '').split(/\s+/);
      const values = { ...a, given, family: rest.join(' '), line2: '' };
      for (const el of addressFields(root)) {
        const type = addressType(el);
        if (values[type] && !el.value) setValue(el, values[type]);
        else if (el === anchor && values[type]) setValue(el, values[type]);
      }
    }
  });

  /* Offer to save: capture the login when its form is sent. */
  function capture(root) {
    if (!policy.save) return;
    const pws = passwordFields(root || document);
    const filled = pws.filter((f) => f.value);
    if (!filled.length) return;
    const fresh = filled.filter((f) => classify(f) === 'new-password');
    const password = (fresh.length ? fresh[fresh.length - 1] : filled[0]).value;
    const user = usernameFieldFor(root || document.body, pws[0]);
    const username = (user && user.value) || lastUsername;
    const now = Date.now();
    if (now - lastCapture < 1200) return;
    lastCapture = now;
    ipcRenderer.send('passwords:capture', { username, password });
    // Single-page logins: the form disappearing means the login went through.
    const field = pws[0];
    let n = 0;
    const timer = setInterval(() => {
      n++;
      if (!visible(field)) {
        clearInterval(timer);
        ipcRenderer.send('passwords:gone');
      } else if (n > 15) clearInterval(timer);
    }, 400);
  }
  document.addEventListener('submit', (e) => capture(e.target instanceof HTMLElement ? e.target : null), true);
  document.addEventListener('click', (e) => {
    const b = e.target instanceof Element ? e.target.closest('button, input[type="submit"], input[type="image"], [role="button"]') : null;
    if (!b || (b instanceof HTMLButtonElement && b.type === 'button' && !/log|sign|zaloguj|submit|continue|dalej|next/i.test(b.textContent || ''))) return;
    const root = containerOf(b);
    if (passwordFields(root).some((f) => f.value)) capture(root);
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || menu.selected || !(e.target instanceof HTMLInputElement)) return;
    const root = containerOf(e.target);
    if (passwordFields(root).some((f) => f.value)) setTimeout(() => capture(root), 0);
  }, true);

  // A password field on a freshly loaded page right after a login attempt
  // usually means the login failed: the browser then doesn't offer to save.
  const reportForm = () => { if (passwordFields(document).length) ipcRenderer.send('passwords:formPresent'); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(reportForm, 600), { once: true });
  else setTimeout(reportForm, 600);
}

/* Runs in the page's main world, so it must not use anything from this file. */
function hookEme(report, allowed) {
  const WIDEVINE = /^com\.widevine\.alpha/i;
  const widevineKeys = new WeakSet();
  const widevineSessions = new WeakSet();
  const send = (what) => { try { report(what); } catch { /* browser gone */ } };
  const wrap = (proto, method, body) => {
    const original = proto && proto[method];
    if (typeof original !== 'function') return;
    const wrapped = { [method](...args) { return body.call(this, original, args); } }[method];
    Object.defineProperty(wrapped, 'toString', { value: () => `function ${method}() { [native code] }` });
    Object.defineProperty(proto, method, { ...Object.getOwnPropertyDescriptor(proto, method), value: wrapped });
  };
  const watch = (promise, ok, fail) => {
    if (promise && typeof promise.then === 'function') promise.then(ok, fail);
    return promise;
  };
  if (typeof Navigator === 'function') {
    wrap(Navigator.prototype, 'requestMediaKeySystemAccess', function (original, args) {
      if (!WIDEVINE.test(String(args[0]))) return original.apply(this, args);
      if (!allowed) return Promise.reject(new DOMException('Unsupported keySystem or supportedConfigurations.', 'NotSupportedError'));
      return watch(original.apply(this, args), null, () => send('access-failed'));
    });
  }
  if (!allowed) return;
  if (typeof MediaKeySystemAccess === 'function') {
    wrap(MediaKeySystemAccess.prototype, 'createMediaKeys', function (original, args) {
      const promise = original.apply(this, args);
      if (!WIDEVINE.test(this.keySystem)) return promise;
      return watch(promise, (keys) => keys && widevineKeys.add(keys), () => send('keys-failed'));
    });
  }
  if (typeof MediaKeys === 'function') {
    wrap(MediaKeys.prototype, 'createSession', function (original, args) {
      const session = original.apply(this, args);
      if (widevineKeys.has(this) && session) widevineSessions.add(session);
      return session;
    });
  }
  if (typeof MediaKeySession === 'function') {
    wrap(MediaKeySession.prototype, 'generateRequest', function (original, args) {
      const promise = original.apply(this, args);
      if (!widevineSessions.has(this)) return promise;
      return watch(promise, () => send('session'), () => send('session-failed'));
    });
    wrap(MediaKeySession.prototype, 'update', function (original, args) {
      const promise = original.apply(this, args);
      if (!widevineSessions.has(this)) return promise;
      return watch(promise, () => send('licensed'), () => send('license-failed'));
    });
  }
}
