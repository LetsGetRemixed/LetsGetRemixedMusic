export const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ESCAPES[ch]);
}

/** 205 -> "3:25", 3725 -> "1:02:05" */
export function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** Total running time for a collection: "1 hr 32 min", "45 min", "50 sec" */
export function formatLength(seconds) {
  const total = Math.round(seconds || 0);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  if (h) return `${h} hr ${m} min`;
  if (m) return `${m} min`;
  return `${total} sec`;
}

export function plural(count, word) {
  return `${count.toLocaleString()} ${word}${count === 1 ? '' : 's'}`;
}

export function debounce(fn, wait) {
  let timer = null;
  const debounced = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, wait);
  };
  debounced.cancel = () => clearTimeout(timer);
  return debounced;
}

/** Fisher-Yates; returns a new array. */
export function shuffled(list) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Move the items at `indices` so they sit together starting at insertion point
 * `to` (an index into the original array, 0..length). Returns the new array
 * and the index the moved block now starts at.
 */
export function moveItems(list, indices, to) {
  const picked = new Set(indices);
  const moving = [...picked].sort((a, b) => a - b).map((i) => list[i]);
  const before = [];
  const after = [];
  list.forEach((item, i) => {
    if (picked.has(i)) return;
    (i < to ? before : after).push(item);
  });
  return { list: [...before, ...moving, ...after], start: before.length };
}

/** A stable hue in the violet-to-magenta range, for placeholder artwork. */
export function hueFor(text) {
  let hash = 0;
  const value = String(text || '');
  for (let i = 0; i < value.length; i += 1) hash = (hash * 31 + value.charCodeAt(i)) | 0;
  return 248 + (Math.abs(hash) % 72);
}

export function artUrl(art) {
  return art ? `/art/${encodeURIComponent(art)}` : null;
}

export function newId() {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
