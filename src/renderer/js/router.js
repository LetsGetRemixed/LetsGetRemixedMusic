// Which view is showing, with browser-style back/forward history.
// A route is { name, id? , query? } - e.g. { name: 'playlist', id: 'abc' }.

const listeners = new Set();
let stack = [{ name: 'songs' }];
let cursor = 0;

const same = (a, b) => a.name === b.name && a.id === b.id && a.query === b.query;

function notify() {
  for (const fn of listeners) fn(stack[cursor]);
}

export const onRoute = (fn) => listeners.add(fn);
export const currentRoute = () => stack[cursor];
export const canGoBack = () => cursor > 0;
export const canGoForward = () => cursor < stack.length - 1;

export function navigate(route, { replace = false } = {}) {
  if (same(route, stack[cursor])) return;
  if (replace) {
    stack[cursor] = route;
  } else {
    stack = stack.slice(0, cursor + 1);
    stack.push(route);
    cursor = stack.length - 1;
  }
  notify();
}

export function goBack() {
  if (!canGoBack()) return;
  cursor -= 1;
  notify();
}

export function goForward() {
  if (!canGoForward()) return;
  cursor += 1;
  notify();
}

/** Drop history entries that no longer exist (e.g. a deleted playlist). */
export function forget(predicate) {
  const current = stack[cursor];
  const kept = stack.filter((route) => !predicate(route));
  if (kept.length === stack.length) return;
  stack = kept.length ? kept : [{ name: 'songs' }];
  const index = stack.indexOf(current);
  cursor = index >= 0 ? index : Math.min(cursor, stack.length - 1);
  notify();
}
