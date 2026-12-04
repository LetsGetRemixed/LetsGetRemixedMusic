// Entry point: wires the modules together, plus the window chrome, search box,
// keyboard shortcuts and drag-and-drop of files from outside the app.

import * as store from './store.js';
import * as player from './player.js';
import * as actions from './actions.js';
import { canGoBack, canGoForward, currentRoute, goBack, goForward, navigate, onRoute } from './router.js';
import { hydrateIcons, setIcon } from './icons.js';
import { initViews, handleKey as handleListKey } from './views.js';
import { initSidebar } from './sidebar.js';
import { initPlayerUi, isMini, setMini, togglePlay } from './playerui.js';
import { initQueue } from './queue.js';
import { drag, endDrag, isFileDrag } from './ui/dnd.js';
import { debounce } from './util.js';

const api = window.api;

function initWindowControls() {
  const maxButton = document.getElementById('win-max');
  document.getElementById('win-min').addEventListener('click', () => api.win.minimize());
  maxButton.addEventListener('click', () => api.win.toggleMaximize());
  document.getElementById('win-close').addEventListener('click', () => api.win.close());
  document.getElementById('mini-close').addEventListener('click', () => api.win.close());
  api.win.onMaximized((maximized) => {
    setIcon(maxButton, maximized ? 'restore' : 'square');
    maxButton.title = maximized ? 'Restore' : 'Maximize';
  });

  const back = document.getElementById('nav-back');
  const forward = document.getElementById('nav-forward');
  back.addEventListener('click', goBack);
  forward.addEventListener('click', goForward);
  const paint = () => {
    back.disabled = !canGoBack();
    forward.disabled = !canGoForward();
  };
  onRoute(paint);
  paint();
}

function initSearch() {
  const input = document.getElementById('search');
  const clear = document.getElementById('search-clear');

  const apply = () => {
    const query = input.value.trim();
    clear.hidden = !input.value;
    if (query) {
      // Keep refining one history entry rather than adding one per keystroke.
      navigate({ name: 'search', query }, { replace: currentRoute().name === 'search' });
    } else if (currentRoute().name === 'search') {
      goBack();
    }
  };

  input.addEventListener('input', debounce(apply, 140));
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (input.value) {
        input.value = '';
        apply();
      }
      input.blur();
    }
  });
  clear.addEventListener('click', () => {
    input.value = '';
    apply();
    input.focus();
  });

  onRoute((route) => {
    const text = route.name === 'search' ? route.query : '';
    // Don't fight the user while they're typing.
    if (document.activeElement !== input || !text) input.value = text;
    clear.hidden = !input.value;
  });
}

function initShortcuts() {
  // A button clicked with the mouse shouldn't keep focus, or the next press of
  // Space would click it again instead of toggling playback.
  document.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (button && event.detail > 0) button.blur();
  });

  document.addEventListener('keydown', (event) => {
    const target = event.target;
    const mod = event.ctrlKey || event.metaKey;
    if (document.querySelector('.modal-backdrop')) return;

    if (mod && event.key.toLowerCase() === 'm') {
      event.preventDefault();
      setMini(!isMini());
      return;
    }
    if (target.matches('input[type="text"], textarea')) return;
    const onSlider = target.matches('input[type="range"]');

    if (event.key === ' ' && !target.closest('button')) {
      event.preventDefault();
      togglePlay();
    } else if (event.key === 'ArrowRight' && mod) {
      event.preventDefault();
      player.next();
    } else if (event.key === 'ArrowLeft' && mod) {
      event.preventDefault();
      player.prev();
    } else if ((event.key === 'ArrowRight' || event.key === 'ArrowLeft') && event.altKey && !isMini()) {
      event.preventDefault();
      if (event.key === 'ArrowLeft') goBack();
      else goForward();
    } else if ((event.key === 'ArrowRight' || event.key === 'ArrowLeft') && !onSlider && !event.altKey) {
      event.preventDefault();
      player.seek(player.position() + (event.key === 'ArrowRight' ? 5 : -5));
    } else if (event.key.toLowerCase() === 'm' && !mod && !event.altKey) {
      player.toggleMute();
    } else if (((mod && event.key.toLowerCase() === 'f') || event.key === '/') && !isMini()) {
      event.preventDefault();
      document.getElementById('search').focus();
    } else if (!isMini() && !onSlider && handleListKey(event)) {
      event.preventDefault();
    }
  });
}

/** Files and folders dragged in from Explorer are added to the library. */
function initFileDrop() {
  const overlay = document.getElementById('drop-overlay');
  let depth = 0; // dragenter/dragleave fire for every element crossed

  const hide = () => {
    depth = 0;
    overlay.hidden = true;
  };

  window.addEventListener('dragenter', (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    depth += 1;
    overlay.hidden = false;
  });
  window.addEventListener('dragover', (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', (event) => {
    if (!isFileDrag(event)) return;
    depth -= 1;
    if (depth <= 0) hide();
  });
  window.addEventListener('drop', (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    hide();
    const paths = [...event.dataTransfer.files].map((file) => api.pathForFile(file)).filter(Boolean);
    if (paths.length) actions.addMusic('paths', paths);
  });

  // In-app drags: make sure the shared drag state is always cleared, even if the
  // element that started the drag was removed before 'dragend' could reach it.
  document.addEventListener('dragend', endDrag, true);
  document.addEventListener('mousemove', () => {
    if (drag.kind) endDrag(); // mouse events are suppressed during a drag, so it must be over
  });
}

async function main() {
  hydrateIcons();
  await store.init();

  initWindowControls();
  initSearch();
  initSidebar();
  initViews();
  initPlayerUi();
  initQueue();
  initShortcuts();
  initFileDrop();
  player.restore();

  window.addEventListener('beforeunload', () => {
    player.snapshotSession();
    store.saveNow();
  });
}

main().catch((err) => {
  console.error(err);
  document.getElementById('view').textContent = `Remixed could not start: ${err.message}`;
});
