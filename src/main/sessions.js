'use strict';
/*
 * Browsing sessions ("profiles"):
 *   normal  -> persist:shark   (saved to disk)
 *   private -> shark-private   (in memory, wiped when the last private window closes)
 *   tor     -> shark-tor       (in memory, proxied through Tor)
 * The browser UI itself runs in the default session, isolated from websites.
 */
const { app, session } = require('electron');
const protocol = require('./protocol');
const shields = require('./shields');
const permissions = require('./permissions');
const downloads = require('./downloads');
const settings = require('./settings');
const tor = require('./tor');
const useragent = require('./useragent');

const PARTITIONS = { normal: 'persist:shark', private: 'shark-private', tor: 'shark-tor' };
const configured = new Map();

function acceptLanguages() {
  const preferred = app.getPreferredSystemLanguages?.() || [app.getLocale()];
  const list = [...new Set(preferred.concat(settings.get('language') === 'pl' ? ['pl-PL', 'pl'] : []).concat(['en-US', 'en']))];
  return list.slice(0, 6).join(',');
}

function initDefault() {
  const ui = session.defaultSession;
  ui.protocol.handle('shark', protocol.makeHandler({ allowUI: true }));
  // The UI never needs camera/mic/etc.
  ui.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'clipboard-sanitized-write' || permission === 'fullscreen'));
  app.userAgentFallback = useragent.chrome();
}

const setupPromises = new Map();

/** Returns the session for a window kind, configuring it on first use. */
function get(kind) {
  if (!PARTITIONS[kind]) return Promise.reject(new Error(`Unknown session kind ${kind}`));
  if (!setupPromises.has(kind)) setupPromises.set(kind, setup(kind));
  return setupPromises.get(kind);
}

async function setup(kind) {
  const ses = session.fromPartition(PARTITIONS[kind]);

  if (kind === 'tor') {
    // Set the proxy before anything can load, so nothing ever goes direct.
    const port = await tor.preparePorts();
    await ses.setProxy({ proxyRules: `socks5://127.0.0.1:${port}`, proxyBypassRules: '<-loopback>' });
    ses.setSpellCheckerEnabled(false);
    ses.setUserAgent(useragent.chrome(), 'en-US,en');
  } else {
    ses.setUserAgent(useragent.chrome(), acceptLanguages());
  }

  ses.protocol.handle('shark', protocol.makeHandler({ allowUI: false }));
  shields.attach(ses, kind);
  permissions.attach(ses, kind);
  downloads.attach(ses, kind);
  configured.set(kind, ses);
  return ses;
}

function getSync(kind) {
  return configured.get(kind) || null;
}

function kindOf(ses) {
  for (const [kind, s] of configured) if (s === ses) return kind;
  return null;
}

async function wipe(kind) {
  const ses = configured.get(kind);
  if (!ses || kind === 'normal') return;
  await ses.clearStorageData();
  await ses.clearCache();
  await ses.clearAuthCache?.();
  ses.closeAllConnections?.();
  permissions.forgetKind(kind);
  downloads.forgetPrivate(kind);
}

async function clearBrowsingData({ cookies = false, cache = false } = {}) {
  const ses = await get('normal');
  if (cookies) await ses.clearStorageData();
  if (cache) {
    await ses.clearCache();
    await ses.clearCodeCaches?.({});
  }
}

const DOH = {
  cloudflare: ['https://cloudflare-dns.com/dns-query'],
  google: ['https://dns.google/dns-query{?dns}'],
  quad9: ['https://dns.quad9.net/dns-query'],
};

function applySecureDns() {
  const mode = settings.get('privacy.secureDns');
  try {
    if (mode === 'off') app.configureHostResolver({ secureDnsMode: 'off' });
    else if (mode === 'automatic') app.configureHostResolver({ secureDnsMode: 'automatic' });
    else app.configureHostResolver({ secureDnsMode: 'secure', secureDnsServers: DOH[mode] });
  } catch (err) {
    console.warn('[dns] could not configure secure DNS:', err.message);
  }
}

module.exports = { initDefault, get, getSync, kindOf, wipe, clearBrowsingData, applySecureDns, PARTITIONS };
