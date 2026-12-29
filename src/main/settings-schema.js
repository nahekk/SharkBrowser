'use strict';
/* Settings schema: defaults, allowed values and ranges. No Electron imports, so scripts/check.js can load it. */

const DEFAULTS = {
  schemaVersion: 0,
  language: 'en',
  theme: 'system',
  showHomeButton: false,
  homePage: 'shark://newtab/',
  bookmarksBar: 'always',
  startup: 'newtab',
  startMaximized: true, // new windows open maximized
  welcomeSeen: false, // the window that greets new users and offers to import from another browser
  confirmClose: true, // ask before closing Shark with 2+ tabs
  appearance: {
    accent: 'ocean',
    accentColor: '#2b8cff', // used when accent is 'custom'
    density: 'comfortable',
    motion: 'full',
    tabHoverCards: true,
    tabMemory: true,
    corners: 'standard',
    tabStyle: 'classic',
    tabLayout: 'horizontal', // or 'vertical': the tabs in a sidebar
    sidebarWidth: 244,
    sidebarCollapsed: false,
    font: 'system',
    tint: false,
    startupAnimation: true,
  },
  toolbar: {
    shields: true,
    volume: true,
    cookies: true,
    downloads: true,
    extensions: true,
  },
  search: {
    engine: 'google',
    suggestions: true,
    oneOffs: true,
  },
  shields: {
    adblock: 'standard',
    httpsOnly: true,
    cookies: 'container', // cookies of other sites: a container per website, blocked, or allowed
    sendGPC: true,
    webrtcProtection: true,
  },
  privacy: {
    doNotTrack: false,
    clearOnExit: false,
    secureDns: 'automatic',
    protectedContent: true,
  },
  passwords: {
    offerSave: true,
    autofill: true,
    addresses: true,
    autoLockMinutes: 15,
  },
  permissions: {
    camera: 'ask',
    microphone: 'ask',
    geolocation: 'ask',
    notifications: 'ask',
  },
  downloads: {
    askWhereToSave: false,
    directory: '',
  },
  newTab: {
    showStats: true,
    showPinned: true,
    showTopSites: true,
    showClock: true,
    showGreeting: true,
    background: 'ocean',
    font: 'outfit',
    tileSize: 'medium',
    whatsNewSeen: '', // version whose "What's new" was closed
  },
  claude: {
    enabled: true,
    mode: '', // 'account' (claude.ai in the sidebar) or 'api' (a key); empty until the user picks one
    model: 'claude-opus-5-5',
    effort: 'medium',
    includePage: true,
    panelWidth: 380,
    apiKeyEnc: '',
  },
  performance: {
    memorySaver: true,
    memorySaverMinutes: 30,
    hardwareAcceleration: true,
  },
  updates: {
    auto: true,
  },
  reader: {
    theme: 'auto',
    font: 'serif',
    size: 19, // px
    width: 'medium',
  },
  tor: {
    binaryPath: '',
  },
};

const ENUMS = {
  language: ['en', 'pl'],
  theme: ['system', 'dark', 'light'],
  bookmarksBar: ['always', 'ntp', 'never'],
  startup: ['newtab', 'restore', 'home'],
  'appearance.accent': ['ocean', 'violet', 'teal', 'green', 'amber', 'rose', 'graphite', 'custom'],
  'appearance.density': ['comfortable', 'compact'],
  'appearance.motion': ['full', 'reduced'],
  'appearance.corners': ['sharp', 'standard', 'round'],
  'appearance.tabStyle': ['classic', 'pills'],
  'appearance.tabLayout': ['horizontal', 'vertical'],
  'reader.theme': ['auto', 'light', 'sepia', 'dark'],
  'reader.font': ['serif', 'sans'],
  'reader.width': ['narrow', 'medium', 'wide'],
  'appearance.font': ['system', 'outfit', 'grotesk', 'rounded'],
  'shields.adblock': ['standard', 'aggressive', 'off'],
  'shields.cookies': ['container', 'block', 'allow'],
  'privacy.secureDns': ['automatic', 'cloudflare', 'google', 'quad9', 'off'],
  'permissions.*': ['ask', 'allow', 'block'],
  'newTab.background': ['ocean', 'aurora', 'sunset', 'forest', 'midnight', 'plain', 'custom'],
  'newTab.font': ['outfit', 'grotesk', 'rounded', 'system'],
  'newTab.tileSize': ['small', 'medium', 'large'],
  'claude.mode': ['', 'account', 'api'],
  'claude.model': ['claude-opus-5-6', 'claude-opus-5-5', 'claude-fable-5-2', 'claude-sonnet-5-6', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
  'claude.effort': ['low', 'medium', 'high', 'xhigh', 'max'],
  'passwords.autoLockMinutes': [0, 1, 5, 15, 30, 60, 240],
};

// Free-form strings that must match a pattern.
const PATTERNS = {
  'appearance.accentColor': /^#[0-9a-f]{6}$/i,
  'newTab.whatsNewSeen': /^(\d+\.\d+\.\d+)?$/,
};

const RANGES = {
  'performance.memorySaverMinutes': [5, 240],
  'claude.panelWidth': [300, 720],
  'appearance.sidebarWidth': [180, 420],
  'reader.size': [14, 30],
};

// Keys that renderers may never read or write directly.
const PRIVATE_KEYS = new Set(['claude.apiKeyEnc', 'schemaVersion']);

// Bumped when a stored setting needs a one-time migration (see settings.js).
const SCHEMA_VERSION = 4;

module.exports = { DEFAULTS, ENUMS, PATTERNS, RANGES, PRIVATE_KEYS, SCHEMA_VERSION };
