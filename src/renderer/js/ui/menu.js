// Context / dropdown menus with one level of submenu.
//
// showMenu(items, { x, y })      - at a point (right-click)
// showMenu(items, { anchor })    - attached to a button
// item: { label, icon?, onClick?, danger?, disabled?, children? } | { separator: true }

import { icon } from '../icons.js';
import { escapeHtml } from '../util.js';

const layer = () => document.getElementById('layer');
const MARGIN = 8;
let open = null; // { root, sub, cleanup }

export function closeMenu() {
  if (!open) return;
  open.cleanup();
  open.root.remove();
  if (open.sub) open.sub.remove();
  open = null;
}

function build(items) {
  const el = document.createElement('div');
  el.className = 'menu';
  el.setAttribute('role', 'menu');
  el.innerHTML = items
    .map((item, i) => {
      if (item.separator) return '<div class="menu-sep"></div>';
      const classes = ['menu-item'];
      if (item.danger) classes.push('danger');
      if (item.children) classes.push('has-sub');
      return `<button class="${classes.join(' ')}" role="menuitem" data-i="${i}" ${item.disabled ? 'disabled' : ''}>
        <span class="menu-icon">${item.icon ? icon(item.icon) : ''}</span>
        <span class="menu-label">${escapeHtml(item.label)}</span>
        ${item.children ? `<span class="menu-arrow">${icon('chevron-right')}</span>` : ''}
      </button>`;
    })
    .join('');
  return el;
}

// Menus scale in with an animation, so getBoundingClientRect() would report a
// shrunken box; offsetWidth/offsetHeight give the final layout size.
function place(el, x, y) {
  const left = Math.max(MARGIN, Math.min(x, window.innerWidth - el.offsetWidth - MARGIN));
  const top = Math.max(MARGIN, Math.min(y, window.innerHeight - el.offsetHeight - MARGIN));
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
}

export function showMenu(items, { x = 0, y = 0, anchor = null } = {}) {
  closeMenu();
  const root = build(items);
  layer().appendChild(root);

  if (anchor) {
    const rect = anchor.getBoundingClientRect();
    // Prefer opening below the button; flip above when there's no room.
    const below = rect.bottom + 6 + root.offsetHeight <= window.innerHeight - MARGIN;
    place(root, rect.left, below ? rect.bottom + 6 : rect.top - root.offsetHeight - 6);
  } else {
    place(root, x, y);
  }

  const state = { root, sub: null, subIndex: -1, cleanup: () => {} };

  const openSub = (button, item, i) => {
    if (state.subIndex === i) return;
    closeSub();
    const sub = build(item.children);
    sub.classList.add('submenu');
    layer().appendChild(sub);
    const rect = button.getBoundingClientRect();
    const fitsRight = rect.right + sub.offsetWidth <= window.innerWidth - MARGIN;
    place(sub, fitsRight ? rect.right - 4 : rect.left - sub.offsetWidth + 4, rect.top - 6);
    sub.addEventListener('click', (event) => {
      const target = event.target.closest('.menu-item');
      if (!target || target.disabled) return;
      const child = item.children[Number(target.dataset.i)];
      closeMenu();
      if (child.onClick) child.onClick();
    });
    button.classList.add('open');
    state.sub = sub;
    state.subIndex = i;
  };

  const closeSub = () => {
    if (!state.sub) return;
    state.sub.remove();
    state.sub = null;
    state.subIndex = -1;
    for (const el of root.querySelectorAll('.menu-item.open')) el.classList.remove('open');
  };

  root.addEventListener('pointerover', (event) => {
    const button = event.target.closest('.menu-item');
    if (!button || button.disabled) return;
    const i = Number(button.dataset.i);
    if (items[i].children) openSub(button, items[i], i);
    else closeSub();
  });

  root.addEventListener('click', (event) => {
    const button = event.target.closest('.menu-item');
    if (!button || button.disabled) return;
    const i = Number(button.dataset.i);
    const item = items[i];
    if (item.children) {
      openSub(button, item, i);
      return;
    }
    closeMenu();
    if (item.onClick) item.onClick();
  });

  const onPointerDown = (event) => {
    if (root.contains(event.target) || (state.sub && state.sub.contains(event.target))) return;
    closeMenu();
  };
  const onKey = (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      closeMenu();
    }
  };
  const onDismiss = () => closeMenu();

  // Registered on the next tick so the click that opened the menu doesn't close it.
  const timer = setTimeout(() => {
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('contextmenu', onPointerDown, true);
  });
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('blur', onDismiss);
  window.addEventListener('resize', onDismiss);
  document.addEventListener('wheel', onDismiss, { passive: true, capture: true });

  state.cleanup = () => {
    clearTimeout(timer);
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('contextmenu', onPointerDown, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('blur', onDismiss);
    window.removeEventListener('resize', onDismiss);
    document.removeEventListener('wheel', onDismiss, { capture: true });
  };
  open = state;
}
