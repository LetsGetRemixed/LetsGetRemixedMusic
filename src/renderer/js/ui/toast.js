// Brief status messages at the bottom of the window.

const MAX_VISIBLE = 3;

export function toast(message, { duration = 3200 } = {}) {
  const host = document.getElementById('toasts');
  while (host.children.length >= MAX_VISIBLE) host.firstElementChild.remove();

  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  host.appendChild(el);

  setTimeout(() => {
    el.classList.add('leaving');
    el.addEventListener('animationend', () => el.remove(), { once: true });
    setTimeout(() => el.remove(), 400); // in case the animation never runs
  }, duration);
}
