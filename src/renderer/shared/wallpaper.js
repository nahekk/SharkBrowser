// The user's own new tab backgrounds: drawing one, choosing which to show, and the small previews.

export const wallpaperURL = (item) => `/wallpaper/${item.id}`;
export const thumbURL = (item) => (item.thumb ? `/wallpaper/${item.id}.thumb` : wallpaperURL(item));

const load = async (src) => {
  const img = new Image();
  img.src = src;
  await img.decode();
  return img;
};

/** Which image to show now. With rotation on, a new tab, an hour or a day brings another one. */
export function pickWallpaper({ items, current, rotate }) {
  if (!items.length) return null;
  const chosen = items.find((w) => w.id === current) || items[0];
  if (rotate === 'off' || items.length < 2) return chosen;
  if (rotate === 'newtab') {
    const last = localStorage.getItem('wallpaper');
    const others = items.filter((w) => w.id !== last);
    const next = others[Math.floor(Math.random() * others.length)];
    localStorage.setItem('wallpaper', next.id);
    return next;
  }
  const now = new Date();
  const local = now.getTime() - now.getTimezoneOffset() * 60e3; // so that a "day" starts at local midnight
  return items[Math.floor(local / (rotate === 'hour' ? 3600e3 : 86400e3)) % items.length];
}

/** Draws previews for images that have none yet, one at a time. */
export async function makeThumbs(api, items) {
  for (const item of items) {
    if (item.thumb) continue;
    try {
      const img = await load(wallpaperURL(item));
      const canvas = document.createElement('canvas');
      canvas.width = 384;
      canvas.height = 240;
      const scale = Math.max(canvas.width / img.naturalWidth, canvas.height / img.naturalHeight);
      const [w, h] = [img.naturalWidth * scale, img.naturalHeight * scale];
      const g = canvas.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
      const blob = await new Promise((resolve) => { canvas.toBlob(resolve, 'image/jpeg', 0.82); });
      await api.invoke('ntp:wallpaperThumb', item.id, new Uint8Array(await blob.arrayBuffer()));
    } catch { /* a damaged file: the list shows the image itself, or nothing */ }
  }
}

/**
 * One image behind the page. The size is worked out in pixels, so the browser scales the original
 * once, straight to the screen, and it stays as sharp as the file allows.
 */
export class Backdrop {
  constructor(host) {
    this.host = host;
    this.fill = document.createElement('div');
    this.fill.className = 'wp-fill';
    this.photo = document.createElement('div');
    this.photo.className = 'wp-photo';
    this.shade = document.createElement('div');
    this.shade.className = 'wp-shade';
    host.append(this.fill, this.photo, this.shade);
    addEventListener('resize', () => this.layout());
  }

  /** @returns {Promise<boolean>} false when the image could not be read */
  async show(item) {
    if (this.item?.id !== item.id) {
      try {
        const img = await load(wallpaperURL(item));
        this.natural = { w: img.naturalWidth, h: img.naturalHeight };
      } catch {
        return false;
      }
      this.photo.style.backgroundImage = `url("${wallpaperURL(item)}")`;
      this.fill.style.backgroundImage = `url("${thumbURL(item)}")`;
    }
    this.item = { ...item };
    this.layout();
    return true;
  }

  /** Applies a changed look at once; the editor calls it on every movement. */
  adjust(patch) {
    Object.assign(this.item, patch);
    this.layout();
  }

  layout() {
    const { item, natural } = this;
    if (!item || !natural) return;
    const edge = item.blur * 2; // a blurred image fades at its edges: let them lie outside the window
    this.photo.style.inset = `${-edge}px`;
    const view = { w: innerWidth + edge * 2, h: innerHeight + edge * 2 };
    const fitScale = item.fit === 'actual'
      ? 1 / devicePixelRatio
      : Math[item.fit === 'contain' ? 'min' : 'max'](view.w / natural.w, view.h / natural.h);
    const scale = fitScale * (item.zoom / 100);
    this.size = { w: natural.w * scale, h: natural.h * scale };
    this.slack = { x: view.w - this.size.w, y: view.h - this.size.h };
    const { style } = this.photo;
    style.backgroundSize = `${this.size.w}px ${this.size.h}px`;
    style.backgroundPosition = `${item.x}% ${item.y}%`;
    const filters = [];
    if (item.brightness !== 100) filters.push(`brightness(${item.brightness}%)`);
    if (item.contrast !== 100) filters.push(`contrast(${item.contrast}%)`);
    if (item.saturation !== 100) filters.push(`saturate(${item.saturation}%)`);
    if (item.blur) filters.push(`blur(${item.blur}px)`);
    style.filter = filters.join(' ') || 'none';
    this.fill.hidden = this.slack.x <= 0.5 && this.slack.y <= 0.5;
    this.shade.style.setProperty('--shade', String(item.shade / 100));
  }

  /** The look after dragging the image by dx, dy pixels. */
  moved(from, dx, dy) {
    const axis = (start, delta, slack) => (Math.abs(slack) < 1 ? start : Math.min(100, Math.max(0, start + (delta / slack) * 100)));
    return { x: axis(from.x, dx, this.slack.x), y: axis(from.y, dy, this.slack.y) };
  }
}
