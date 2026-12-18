'use strict';
/*
 * User-Agent policy.
 *
 * Everywhere else Shark sends a plain Chrome User-Agent, like other
 * Chromium-based browsers, so sites treat it as the Chromium it is and it
 * blends in with Chrome users.
 *
 * On Google sign-in it sends its own identity: Shark, its Chromium version and
 * the Electron runtime. Google requires browsers to "identify itself clearly in
 * the User-Agent when connecting to accounts.google.com" and not to "use
 * another browser's User-Agent string". A Chromium app that calls itself Chrome
 * there is refused with "This browser or app may not be secure".
 *
 * The identity is applied in two places so they always agree:
 *   - on the HTTP header (applyToHeaders, from the Shields request pipeline), which
 *     also covers sign-in frames embedded in other sites;
 *   - on the page (attach), so navigator.userAgent on the sign-in page matches.
 */
const { app } = require('electron');

const SIGN_IN_HOSTS = new Set(['accounts.google.com', 'accounts.youtube.com']);

function platformToken() {
  if (process.platform === 'darwin') return 'Macintosh; Intel Mac OS X 10_15_7';
  if (process.platform === 'linux') return 'X11; Linux x86_64';
  return 'Windows NT 10.0; Win64; x64';
}

/** What Shark sends everywhere: Chrome's reduced User-Agent for this Chromium. */
function chrome() {
  const major = String(process.versions.chrome || '140').split('.')[0];
  return `Mozilla/5.0 (${platformToken()}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

/** Shark's own identity, in the format Electron uses by default. */
function identity() {
  return `Mozilla/5.0 (${platformToken()}) AppleWebKit/537.36 (KHTML, like Gecko) Shark/${app.getVersion()} Chrome/${process.versions.chrome} Electron/${process.versions.electron} Safari/537.36`;
}

function isSignInURL(url) {
  if (typeof url !== 'string' || !url.startsWith('https://')) return false;
  try { return SIGN_IN_HOSTS.has(new URL(url).hostname); } catch { return false; }
}

/** The User-Agent a top-level page at this URL should present. */
function forPage(url) {
  return isSignInURL(url) ? identity() : chrome();
}

/**
 * Sets the User-Agent header for one request. `pageUrl` is the page the request
 * belongs to (for a main-frame request, the URL being loaded).
 * Returns true when the header was changed.
 */
function applyToHeaders(details, pageUrl, headers) {
  const want = isSignInURL(details.url) || isSignInURL(pageUrl) ? identity() : chrome();
  const key = Object.keys(headers).find((name) => name.toLowerCase() === 'user-agent');
  if (!key || headers[key] === want) return false;
  headers[key] = want;
  return true;
}

/**
 * Keeps a tab's navigator.userAgent in step with the page it is loading.
 *
 * Chromium only takes a new User-Agent cleanly at the start of a navigation.
 * Set later, it reloads the page, and set while a redirect is being handled it
 * crashes the browser. So:
 *   - every navigation picks its User-Agent as it starts;
 *   - a redirect into Google sign-in (e.g. opening Gmail while signed out) is
 *     stopped and the sign-in page is loaded as a fresh navigation, which then
 *     starts with Shark's identity. Those redirects are plain GETs, so nothing
 *     is lost;
 *   - redirects out of sign-in are left alone, so finishing a sign-in can never
 *     break. That page's requests still carry the Chrome header, and the next
 *     navigation resets navigator.userAgent.
 */
function attach(wc) {
  wc.on('did-start-navigation', (details) => {
    if (!details.isMainFrame || details.isSameDocument) return;
    const want = forPage(details.url);
    if (wc.getUserAgent() !== want) wc.setUserAgent(want);
  });
  wc.on('will-redirect', (details) => {
    if (!details.isMainFrame || !isSignInURL(details.url) || wc.getUserAgent() === identity()) return;
    details.preventDefault();
    const { url } = details;
    setImmediate(() => {
      if (!wc.isDestroyed()) wc.loadURL(url).catch(() => {});
    });
  });
}

module.exports = { chrome, identity, isSignInURL, forPage, applyToHeaders, attach };
