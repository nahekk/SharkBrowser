// Appearance settings shared by the browser window and the internal pages.

const HEX = /^#[0-9a-f]{6}$/i;
const CUSTOM_VARS = ['--accent', '--accent-strong', '--accent-2', '--accent-grad', '--on-accent'];

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l * 100];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h * 60, s * 100, l * 100];
}

function hsl(h, s, l) {
  return `hsl(${Math.round(((h % 360) + 360) % 360)} ${Math.round(s)}% ${Math.round(Math.min(92, Math.max(8, l)))}%)`;
}

/** Relative luminance (WCAG) of a #rrggbb color. */
export function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The accent variables for a custom color: a darker press state, a lighter companion hue for gradients
 *  and a text color that stays readable on top of it. */
export function accentVars(hex) {
  const [h, s, l] = rgbToHsl(hexToRgb(hex));
  const second = hsl(h + 28, Math.min(100, s + 6), l + 14);
  return {
    '--accent': hex,
    '--accent-strong': hsl(h, s, l - 9),
    '--accent-2': second,
    '--accent-grad': `linear-gradient(135deg, ${hsl(h - 6, s, l - 4)} 0%, ${second} 100%)`,
    '--on-accent': luminance(hex) > 0.42 ? '#10131a' : '#ffffff',
  };
}

/**
 * Puts the appearance settings on the root element as data attributes (the CSS in base.css does the rest)
 * and, for a custom accent, the color variables themselves.
 */
export function applyAppearance(settings, root = document.documentElement) {
  const a = settings?.appearance || {};
  root.dataset.accent = a.accent || 'ocean';
  root.dataset.motion = a.motion || 'full';
  root.dataset.corners = a.corners || 'standard';
  root.dataset.font = a.font || 'system';
  root.dataset.tint = a.tint ? 'on' : 'off';
  // No graphics card in use: lighter visuals (see base.css), or every frame is drawn by the processor.
  root.dataset.render = settings?.softwareRendering ? 'software' : 'gpu';
  if (a.accent === 'custom' && HEX.test(a.accentColor || '')) {
    for (const [k, v] of Object.entries(accentVars(a.accentColor))) root.style.setProperty(k, v);
  } else {
    for (const k of CUSTOM_VARS) root.style.removeProperty(k);
  }
}

let probe;
/** Resolves any CSS color (color-mix, var(), oklab...) to #rrggbb, e.g. for the native caption buttons. */
export function resolveColor(value, fallback = '#15171c', host = document.body) {
  try {
    if (!probe) {
      const el = document.createElement('i');
      el.style.cssText = 'position:fixed;width:0;height:0;visibility:hidden;pointer-events:none';
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      probe = { el, g: canvas.getContext('2d', { willReadFrequently: true }) };
    }
    host.append(probe.el);
    probe.el.style.color = '';
    probe.el.style.color = value;
    const computed = getComputedStyle(probe.el).color;
    probe.el.remove();
    probe.g.clearRect(0, 0, 1, 1);
    probe.g.fillStyle = '#000';
    probe.g.fillStyle = computed;
    probe.g.fillRect(0, 0, 1, 1);
    const [r, g, b] = probe.g.getImageData(0, 0, 1, 1).data;
    return `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`;
  } catch {
    return fallback;
  }
}
