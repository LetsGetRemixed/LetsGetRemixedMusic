// Sidebar: library navigation, the playlist list (reorderable, and a drop
// target for songs) and the "Add music" button with scan progress.

import * as store from './store.js';
import * as actions from './actions.js';
import { currentRoute, navigate, onRoute } from './router.js';
import { showMenu } from './ui/menu.js';
import { toast } from './ui/toast.js';
import { drag, endDrag, setDragLabel } from './ui/dnd.js';
import { playlistCoverHtml } from './views.js';
import { debounce, escapeHtml, plural } from './util.js';

const nav = document.getElementById('nav');
const listEl = document.getElementById('playlist-list');
const newButton = document.getElementById('new-playlist');
const favoritesItem = nav.querySelector('[data-route="favorites"]');

function highlight() {
  const route = currentRoute();
  // Detail pages light up the section they belong to.
  const section = { album: 'albums', artist: 'artists' }[route.name] || route.name;
  for (const item of nav.querySelectorAll('.nav-item')) {
    item.classList.toggle('active', item.dataset.route === section);
  }
  for (const item of listEl.querySelectorAll('.pl-item')) {
    item.classList.toggle('active', route.name === 'playlist' && item.dataset.id === route.id);
  }
}

function renderPlaylists() {
  const { playlists } = store.state;
  listEl.innerHTML = playlists.length
    ? playlists
        .map(
          (playlist) => `
          <div class="pl-item" data-id="${playlist.id}" draggable="true" title="${escapeHtml(playlist.name)}">
            <div class="cover pl-cover">${playlistCoverHtml(playlist)}</div>
            <div class="pl-text">
              <span class="pl-name">${escapeHtml(playlist.name)}</span>
              <span class="pl-count">${plural(playlist.trackIds.length, 'song')}</span>
            </div>
          </div>`,
        )
        .join('')
    : '<div class="pl-empty">No playlists yet. Create one with the + button above.</div>';
  highlight();
}

// ---------------------------------------------------------------------------
// Drag and drop
// ---------------------------------------------------------------------------

let line = null;

function clearDropHints() {
  for (const el of document.querySelectorAll('#sidebar .drop-target')) el.classList.remove('drop-target');
  if (line) {
    line.remove();
    line = null;
  }
}

/** Where a dragged playlist would be inserted, judged by row midpoints. */
function insertionIndex(clientY) {
  const items = [...listEl.querySelectorAll('.pl-item')];
  for (let i = 0; i < items.length; i += 1) {
    const rect = items[i].getBoundingClientRect();
    if (clientY < rect.top + rect.height / 2) return i;
  }
  return items.length;
}

function showLine(index) {
  const items = [...listEl.querySelectorAll('.pl-item')];
  if (!line) {
    line = document.createElement('div');
    line.className = 'pl-line';
    listEl.appendChild(line);
  }
  const top = index < items.length ? items[index].offsetTop : items[items.length - 1].offsetTop + items[items.length - 1].offsetHeight;
  line.style.top = `${top - 1}px`;
}

function initPlaylistDnd() {
  listEl.addEventListener('dragstart', (event) => {
    const item = event.target.closest('.pl-item');
    if (!item) return;
    drag.kind = 'playlist';
    drag.from = store.state.playlists.findIndex((playlist) => playlist.id === item.dataset.id);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/x-remixed', 'playlist');
    setDragLabel(event, item.querySelector('.pl-name').textContent);
  });

  listEl.addEventListener('dragend', () => {
    clearDropHints();
    endDrag();
  });

  listEl.addEventListener('dragover', (event) => {
    if (drag.kind === 'tracks') {
      const item = event.target.closest('.pl-item');
      clearDropHints();
      if (!item) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      item.classList.add('drop-target');
    } else if (drag.kind === 'playlist') {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      showLine(insertionIndex(event.clientY));
    }
  });

  listEl.addEventListener('dragleave', (event) => {
    if (!listEl.contains(event.relatedTarget)) clearDropHints();
  });

  listEl.addEventListener('drop', (event) => {
    event.preventDefault();
    if (drag.kind === 'tracks') {
      const item = event.target.closest('.pl-item');
      const trackIds = drag.trackIds.slice();
      clearDropHints();
      if (item) actions.addToPlaylist(item.dataset.id, trackIds);
    } else if (drag.kind === 'playlist') {
      const to = insertionIndex(event.clientY);
      const from = drag.from;
      clearDropHints();
      // Dropping just above or below its own position changes nothing.
      if (from >= 0 && to !== from && to !== from + 1) store.movePlaylist(from, to);
    }
  });

  // Songs can also be dropped on "Favorites" and on the new-playlist button.
  const targets = [
    [favoritesItem, (trackIds) => {
      const added = store.setFavorite(trackIds, true);
      toast(added ? `Added ${plural(added, 'song')} to Favorites` : 'Already in Favorites');
    }],
    [newButton, (trackIds) => actions.createPlaylistFlow(trackIds)],
  ];
  for (const [el, onDrop] of targets) {
    el.addEventListener('dragover', (event) => {
      if (drag.kind !== 'tracks') return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      el.classList.add('drop-target');
    });
    el.addEventListener('dragleave', () => el.classList.remove('drop-target'));
    el.addEventListener('drop', (event) => {
      if (drag.kind !== 'tracks') return;
      event.preventDefault();
      el.classList.remove('drop-target');
      onDrop(drag.trackIds.slice());
    });
  }
}

// ---------------------------------------------------------------------------
// Scan progress
// ---------------------------------------------------------------------------

function initScanStatus() {
  const box = document.getElementById('scan');
  const text = document.getElementById('scan-text');
  const fill = document.getElementById('scan-fill');

  document.getElementById('scan-cancel').addEventListener('click', () => window.api.library.cancelScan());

  window.api.library.onScanProgress((progress) => {
    if (progress.tracks && progress.tracks.length) store.addTracks(progress.tracks);
    if (progress.phase === 'done') {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    const finding = progress.phase === 'finding' || !progress.total;
    box.classList.toggle('indeterminate', finding);
    text.textContent = finding
      ? 'Looking for music…'
      : `Adding ${progress.done.toLocaleString()} of ${progress.total.toLocaleString()}`;
    fill.style.width = finding ? '' : `${(progress.done / progress.total) * 100}%`;
  });
}

// ---------------------------------------------------------------------------

export function initSidebar() {
  nav.addEventListener('click', (event) => {
    const item = event.target.closest('.nav-item');
    if (item) navigate({ name: item.dataset.route });
  });

  listEl.addEventListener('click', (event) => {
    const item = event.target.closest('.pl-item');
    if (item) navigate({ name: 'playlist', id: item.dataset.id });
  });

  listEl.addEventListener('contextmenu', (event) => {
    const item = event.target.closest('.pl-item');
    if (!item) return;
    event.preventDefault();
    showMenu(actions.playlistMenuItems(item.dataset.id), { x: event.clientX, y: event.clientY });
  });

  newButton.addEventListener('click', () => actions.createPlaylistFlow());
  document.getElementById('add-music').addEventListener('click', (event) => {
    actions.showAddMusicMenu(event.currentTarget);
  });

  initPlaylistDnd();
  initScanStatus();

  onRoute(highlight);
  store.on('playlists', renderPlaylists);
  // Playlist covers and counts depend on the library too.
  store.on('library', debounce(renderPlaylists, 150));
  renderPlaylists();
}
