// Minimal i18n: flat JSON dictionaries in /locales.
let dict = {};
let fallback = {};
let current = 'en';

async function fetchJSON(url) {
  try {
    const res = await fetch(url);
    return res.ok ? await res.json() : {};
  } catch {
    return {};
  }
}

export async function loadLocale(lang = 'en') {
  current = lang;
  fallback = await fetchJSON('/locales/en.json');
  dict = lang === 'en' ? fallback : await fetchJSON(`/locales/${lang}.json`);
  document.documentElement.lang = lang;
}

export function lang() {
  return current;
}

export function t(key, vars) {
  let text = dict[key] ?? fallback[key] ?? key;
  if (vars) text = text.replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : `{${k}}`));
  return text;
}

/** Plural helper: keys `${key}.one` / `${key}.few` / `${key}.many` / `${key}.other`. */
export function tn(key, n, vars = {}) {
  const rules = new Intl.PluralRules(current);
  const cat = rules.select(n);
  const k = dict[`${key}.${cat}`] || fallback[`${key}.${cat}`] ? `${key}.${cat}` : `${key}.other`;
  return t(k, { n, ...vars });
}

export function applyI18n(root = document) {
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll('[data-i18n-ph]')) el.setAttribute('placeholder', t(el.dataset.i18nPh));
  for (const el of root.querySelectorAll('[data-i18n-title]')) {
    const text = t(el.dataset.i18nTitle);
    el.setAttribute('title', text);
    el.setAttribute('aria-label', text);
  }
}

/** Locale for dates and numbers: the UI language, keeping the system's region when it matches (en-GB, en-US…). */
export function dateLocale() {
  const sys = navigator.language || '';
  if (sys.toLowerCase().startsWith(current)) return sys;
  return current === 'pl' ? 'pl-PL' : 'en-US';
}

export function formatNumber(n) {
  return new Intl.NumberFormat(current === 'pl' ? 'pl-PL' : 'en-US').format(n);
}

export function compactNumber(n) {
  return new Intl.NumberFormat(current === 'pl' ? 'pl-PL' : 'en-US', { notation: n >= 10000 ? 'compact' : 'standard', maximumFractionDigits: 1 }).format(n);
}
