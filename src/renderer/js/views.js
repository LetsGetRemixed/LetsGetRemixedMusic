// The content area: turns the current route into a page.

import * as store from './store.js';
import * as player from './player.js';
import * as actions from './actions.js';
import { currentRoute, navigate, onRoute } from './router.js';
import { TrackList } from './ui/tracklist.js';
import { showMenu } from './ui/menu.js';
import { drag, endDrag, setDragLabel } from './ui/dnd.js';
import { icon } from './icons.js';
import { artUrl, clamp, debounce, escapeHtml, formatLength, hueFor, plural } from './util.js';

const content = document.getElementById('content');
const viewEl = document.getElementById('view');

/** The page currently on screen: { update?, list?, acts?, destroy? } */
let active = null;
let shownRoute = null;

// ---------------------------------------------------------------------------
// Shared HTML helpers
// ---------------------------------------------------------------------------

/** Contents for a .cover box: the artwork, or a tinted placeholder. */
export function coverHtml(art, seed, placeholderIcon = 'music') {
  const url = artUrl(art);
  return url
    ? `<img src="${url}" alt="" loading="lazy" draggable="false" />`
    : `<span class="ph" style="--h:${hueFor(seed)}">${icon(placeholderIcon)}</span>`;
}

/** Playlists get a 2x2 mosaic once they span four different covers. */
export function playlistCoverHtml(playlist) {
  const arts = [];
  for (const id of playlist.trackIds) {
    const track = store.getTrack(id);
    if (track && track.art && !arts.includes(track.art)) arts.push(track.art);
    if (arts.length === 4) break;
  }
  if (arts.length === 4) {
    return `<div class="mosaic">${arts.map((art) => `<img src="${artUrl(art)}" alt="" loading="lazy" draggable="false" />`).join('')}</div>`;
  }
  return coverHtml(arts[0], playlist.name, 'list-music');
}

const summary = (ids) => `${plural(ids.length, 'song')} · ${formatLength(store.totalDuration(ids))}`;

function playButtons(disabled) {
  const off = disabled ? 'disabled' : '';
  return `
    <button class="btn btn-primary" data-view-act="play" ${off}>${icon('play')}<span>Play</span></button>
    <button class="btn btn-ghost" data-view-act="shuffle" ${off}>${icon('shuffle')}<span>Shuffle</span></button>`;
}

function heroHtml({ kind, title, cover, coverClass = '', meta, count, more = false, extraActions = '' }) {
  return `
    <div class="hero">
      <div class="cover hero-cover ${coverClass}">${cover}</div>
      <div class="hero-info">
        <span class="hero-kind">${kind}</span>
        <h1 title="${escapeHtml(title)}">${escapeHtml(title)}</h1>
        <p class="hero-meta">${meta}</p>
        <div class="hero-actions">
          ${playButtons(!count)}
          ${extraActions}
          ${more ? `<button class="icon-btn" data-view-act="more" title="More">${icon('more')}</button>` : ''}
        </div>
      </div>
    </div>`;
}

function pageHeadHtml({ title, sub, actionsHtml = '' }) {
  return `
    <div class="page-head">
      <div>
        <h1>${escapeHtml(title)}</h1>
        <p class="sub">${sub}</p>
      </div>
      <div class="page-actions">${actionsHtml}</div>
    </div>`;
}

function emptyHtml({ iconName, title, text, actionsHtml = '', compact = false }) {
  return `
    <div class="empty${compact ? ' compact' : ''}">
      <div class="empty-icon">${icon(iconName)}</div>
      <h2>${escapeHtml(title)}</h2>
      <p>${text}</p>
      ${actionsHtml ? `<div class="empty-actions">${actionsHtml}</div>` : ''}
    </div>`;
}

// ---------------------------------------------------------------------------
// Page builders
// ---------------------------------------------------------------------------

/** First-run page, shown wherever the library would otherwise be blank. */
function welcomeView() {
  viewEl.innerHTML = emptyHtml({
    iconName: 'music',
    title: 'Bring in your music',
    text: 'Choose a folder and Remixed will find every song inside it, including subfolders. You can also drag files or folders straight onto this window.',
    actionsHtml: `
      <button class="btn btn-primary" data-view-act="add-folder">${icon('folder-plus')}<span>Add a folder</span></button>
      <button class="btn btn-ghost" data-view-act="add-files">${icon('file-plus')}<span>Add files</span></button>`,
  });
  return {
    acts: {
      'add-folder': () => actions.addMusic('folder'),
      'add-files': () => actions.addMusic('files'),
    },
  };
}

function messageView(options) {
  viewEl.innerHTML = emptyHtml(options);
  return { acts: options.acts || {} };
}

/**
 * A header followed by a track list.
 * @param {object} config
 * @param {() => string[]} config.ids
 * @param {(ids: string[]) => string} config.head
 * @param {object} [config.list]     extra TrackList options
 * @param {object} [config.empty]    emptyHtml() options for when there are no tracks
 * @param {string} [config.playlistId]
 * @param {(indices: number[], ids: string[]) => void} [config.onDelete]
 * @param {object} [config.acts]     extra header button handlers
 * @param {(list: import('./ui/tracklist.js').TrackList) => void} [config.patchList]  tweak list options on each refresh
 */
function listView(config) {
  viewEl.innerHTML = '<div class="view-head"></div><div class="view-list"></div><div class="view-empty"></div>';
  const headEl = viewEl.querySelector('.view-head');
  const emptyEl = viewEl.querySelector('.view-empty');

  const list = new TrackList({
    mount: viewEl.querySelector('.view-list'),
    scroller: content,
    ...config.list,
    onPlay: (index) => player.playList(list.ids, index),
    onMenu: (indices, at) => {
      const ids = indices.map((i) => list.ids[i]);
      showMenu(
        actions.trackMenuItems(ids, {
          playInPlace: () => player.playList(list.ids, indices[0]),
          playlistId: config.playlistId,
          indices,
        }),
        at,
      );
    },
    onDelete: (indices) => {
      const ids = indices.map((i) => list.ids[i]);
      if (config.onDelete) config.onDelete(indices, ids);
      else actions.removeFromLibraryFlow(ids);
    },
  });

  const update = () => {
    const ids = config.ids();
    if (config.patchList) config.patchList(list);
    headEl.innerHTML = config.head(ids);
    emptyEl.innerHTML = ids.length || !config.empty ? '' : emptyHtml({ ...config.empty, compact: true });
    list.setIds(ids);
  };
  update();

  return {
    list,
    update,
    destroy: () => list.destroy(),
    acts: {
      play: () => player.playList(list.ids, 0, { shuffle: false }),
      shuffle: () => player.playList(list.ids, 0, { shuffle: true }),
      ...config.acts,
    },
  };
}

const SORT_LABELS = {
  title: 'Title',
  artist: 'Artist',
  album: 'Album',
  added: 'Date added',
  duration: 'Duration',
};

function songsView() {
  if (!store.state.tracks.size) return welcomeView();
  const view = listView({
    ids: () => store.songIds(),
    head: (ids) => {
      const sort = store.state.settings.songSort;
      return pageHeadHtml({
        title: 'Songs',
        sub: summary(ids),
        actionsHtml: `
          <button class="btn btn-text" data-view-act="sort" title="Change sort order">
            ${icon(sort.dir > 0 ? 'arrow-up' : 'arrow-down')}<span>${SORT_LABELS[sort.key]}</span>
          </button>
          ${playButtons(false)}`,
      });
    },
    acts: {
      sort: (button) => {
        const sort = store.state.settings.songSort;
        showMenu(
          Object.entries(SORT_LABELS).map(([key, label]) => ({
            label,
            icon: key === sort.key ? (sort.dir > 0 ? 'arrow-up' : 'arrow-down') : undefined,
            // Picking the current column again flips its direction.
            onClick: () => {
              const dir = key === sort.key ? -sort.dir : key === 'added' ? -1 : 1;
              store.setSetting('songSort', { key, dir });
              view.update();
              content.scrollTop = 0;
            },
          })),
          { anchor: button },
        );
      },
    },
  });
  return view;
}

function searchView(route) {
  return listView({
    ids: () => store.search(route.query),
    head: (ids) =>
      pageHeadHtml({
        title: `Results for “${route.query}”`,
        sub: ids.length ? plural(ids.length, 'song') : 'No matches',
        actionsHtml: ids.length ? playButtons(false) : '',
      }),
    empty: {
      iconName: 'search',
      title: 'Nothing found',
      text: 'Try a different song title, artist or album name.',
    },
  });
}

function favoritesView() {
  return listView({
    ids: () => store.state.favorites,
    head: (ids) =>
      heroHtml({
        kind: 'Collection',
        title: 'Favorites',
        cover: icon('heart-fill'),
        coverClass: 'favorites',
        meta: summary(ids),
        count: ids.length,
      }),
    empty: {
      iconName: 'heart',
      title: 'No favorites yet',
      text: 'Click the heart next to any song and it will show up here.',
    },
    onDelete: (_indices, ids) => store.setFavorite(ids, false),
  });
}

function playlistView(route) {
  const find = () => store.playlistById(route.id);
  if (!find()) {
    return messageView({
      iconName: 'list-music',
      title: 'Playlist not found',
      text: 'It may have been deleted.',
    });
  }
  return listView({
    playlistId: route.id,
    ids: () => (find() ? find().trackIds : []),
    head: (ids) => {
      const playlist = find();
      if (!playlist) return '';
      return heroHtml({
        kind: 'Playlist',
        title: playlist.name,
        cover: playlistCoverHtml(playlist),
        meta: summary(ids),
        count: ids.length,
        more: true,
      });
    },
    empty: {
      iconName: 'list-music',
      title: 'This playlist is empty',
      text: 'Drag songs onto it in the sidebar, or right-click any song and choose “Add to playlist”.',
      actionsHtml: `<button class="btn btn-ghost" data-view-act="browse">${icon('music')}<span>Browse songs</span></button>`,
    },
    list: {
      onReorder: (indices, to) => store.moveInPlaylist(route.id, indices, to),
    },
    onDelete: (indices) => store.removeFromPlaylist(route.id, indices),
    acts: {
      more: (button) => showMenu(actions.playlistMenuItems(route.id), { anchor: button }),
      browse: () => navigate({ name: 'songs' }),
    },
  });
}

function albumView(route) {
  const find = () => store.albumByKey(route.id);
  if (!find()) {
    return messageView({
      iconName: 'disc',
      title: 'Album not found',
      text: 'Its songs are no longer in your library.',
    });
  }
  const albumKey = route.id;
  return listView({
    ids: () => (find() ? find().trackIds : []),
    head: (ids) => {
      const album = find();
      if (!album) return '';
      const parts = [escapeHtml(album.artist)];
      if (album.year) parts.push(album.year);
      parts.push(summary(ids));
      return heroHtml({
        kind: 'Album',
        title: album.name,
        cover: coverHtml(album.art, album.name, 'disc'),
        meta: parts.join(' · '),
        count: ids.length,
        more: true,
        extraActions: store.albumTracksArranged(albumKey)
          ? `<button class="btn btn-text" data-view-act="reset-track-order" title="Use disc and track numbers from tags">
               ${icon('disc')}<span>Reset track order</span>
             </button>`
          : '',
      });
    },
    patchList: (list) => {
      list.options.numbering = store.albumTracksArranged(albumKey) ? 'index' : 'track';
    },
    list: {
      showAlbum: false,
      numbering: 'track',
      onReorder: (indices, to) => store.moveInAlbum(albumKey, indices, to),
    },
    acts: {
      more: (button) => showMenu(actions.albumMenuItems(albumKey), { anchor: button }),
      'reset-track-order': () => actions.resetAlbumTrackOrderFlow(albumKey),
    },
  });
}

function artistView(route) {
  const find = () => store.artistByKey(route.id);
  if (!find()) {
    return messageView({
      iconName: 'mic',
      title: 'Artist not found',
      text: 'Their songs are no longer in your library.',
    });
  }
  return listView({
    ids: () => (find() ? find().trackIds : []),
    head: (ids) => {
      const artist = find();
      if (!artist) return '';
      return heroHtml({
        kind: 'Artist',
        title: artist.name,
        cover: coverHtml(artist.art, artist.name, 'mic'),
        coverClass: 'round',
        meta: `${plural(artist.albumCount, 'album')} · ${summary(ids)}`,
        count: ids.length,
      });
    },
  });
}

const GRID_AUTOSCROLL_ZONE = 72;
const GRID_AUTOSCROLL_STEP = 18;

/**
 * Drag-to-reorder for a grid of cards. A line shows where the card will land;
 * `onMove(key, beforeKey)` is called on drop, with `beforeKey` null for the end.
 */
function enableCardReorder(grid, groups, onMove) {
  const cards = [...grid.querySelectorAll('.card')];
  const line = document.createElement('div');
  line.className = 'grid-line';
  line.hidden = true;
  grid.appendChild(line);
  let spot = null; // { card, after, index }: the insertion point under the pointer

  const hideLine = () => {
    spot = null;
    line.hidden = true;
  };
  const finish = () => {
    hideLine();
    for (const el of grid.querySelectorAll('.card.dragging')) el.classList.remove('dragging');
  };

  /** Left half of a card means "before it", right half "after it". */
  const locate = (event) => {
    const card = event.target.closest('.card');
    if (card) {
      const rect = card.getBoundingClientRect();
      const after = event.clientX > rect.left + rect.width / 2;
      return { card, after, index: Number(card.dataset.card) + (after ? 1 : 0) };
    }
    // The empty stretch of the last row counts as "at the end".
    const last = cards[cards.length - 1];
    const rect = last.getBoundingClientRect();
    if (event.clientY >= rect.top && event.clientX > rect.right) return { card: last, after: true, index: cards.length };
    return spot; // in the gap between two cards: keep the previous answer
  };

  const showLine = () => {
    const { card, after } = spot;
    const gap = parseFloat(getComputedStyle(grid).columnGap) || 0;
    const x = after ? card.offsetLeft + card.offsetWidth + gap / 2 : card.offsetLeft - gap / 2;
    line.style.left = `${clamp(x - 1.5, 0, grid.clientWidth - 3)}px`;
    line.style.top = `${card.offsetTop + 10}px`;
    line.style.height = `${card.offsetHeight - 20}px`;
    line.hidden = false;
  };

  grid.addEventListener('dragstart', (event) => {
    const card = event.target.closest('.card');
    if (!card) return;
    drag.kind = 'card';
    drag.key = groups[Number(card.dataset.card)].key;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/x-remixed', 'card');
    setDragLabel(event, card.querySelector('.card-title').textContent);
    card.classList.add('dragging');
  });

  grid.addEventListener('dragend', () => {
    finish();
    endDrag();
  });

  grid.addEventListener('dragover', (event) => {
    if (drag.kind !== 'card') return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';

    const view = content.getBoundingClientRect();
    if (event.clientY < view.top + GRID_AUTOSCROLL_ZONE) content.scrollTop -= GRID_AUTOSCROLL_STEP;
    else if (event.clientY > view.bottom - GRID_AUTOSCROLL_ZONE) content.scrollTop += GRID_AUTOSCROLL_STEP;

    spot = locate(event);
    if (spot) showLine();
  });

  grid.addEventListener('dragleave', (event) => {
    if (!grid.contains(event.relatedTarget)) hideLine();
  });

  grid.addEventListener('drop', (event) => {
    if (drag.kind !== 'card') return;
    event.preventDefault();
    const key = drag.key;
    const target = locate(event);
    finish();
    endDrag();
    if (!target) return;
    const from = groups.findIndex((group) => group.key === key);
    // Dropping a card on either side of itself changes nothing.
    if (from < 0 || target.index === from || target.index === from + 1) return;
    onMove(key, target.index < groups.length ? groups[target.index].key : null);
  });
}

/**
 * Albums and Artists: a grid of cards.
 * @param {object} config
 * @param {() => string} [config.actionsHtml]  buttons for the page header
 * @param {object} [config.acts]               handlers for those buttons
 * @param {(key: string, beforeKey: string|null) => void} [config.onMove]  enables drag-to-reorder
 * @param {(group: object) => object[]} [config.menuItems]  full context menu for a card
 */
function gridView({ title, noun, items, round, card, open, actionsHtml, acts = {}, onMove, menuItems }) {
  if (!store.state.tracks.size) return welcomeView();
  const groups = items();
  viewEl.innerHTML = `
    ${pageHeadHtml({ title, sub: plural(groups.length, noun), actionsHtml: actionsHtml ? actionsHtml() : '' })}
    <div class="grid">
      ${groups
        .map((group, i) => {
          const { cover, name, sub } = card(group);
          return `
            <div class="card${round ? ' round' : ''}" data-card="${i}" tabindex="0" role="button"${onMove ? ' draggable="true"' : ''}>
              <div class="card-art">
                <div class="cover card-cover">${cover}</div>
                <button class="play-btn card-play" data-card-act="play" tabindex="-1" title="Play">${icon('play')}</button>
              </div>
              <div class="card-title" title="${escapeHtml(name)}">${escapeHtml(name)}</div>
              <div class="card-sub">${sub}</div>
            </div>`;
        })
        .join('')}
    </div>`;

  const grid = viewEl.querySelector('.grid');
  const groupAt = (event) => {
    const el = event.target.closest('.card');
    return el ? groups[Number(el.dataset.card)] : null;
  };
  grid.addEventListener('click', (event) => {
    const group = groupAt(event);
    if (!group) return;
    if (event.target.closest('[data-card-act="play"]')) player.playList(group.trackIds, 0);
    else open(group);
  });
  grid.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || !event.target.matches('.card')) return;
    const group = groupAt(event);
    if (group) open(group);
  });
  const defaultMenuItems = (group) => [
    { label: 'Play', icon: 'play', onClick: () => player.playList(group.trackIds, 0) },
    { label: 'Shuffle', icon: 'shuffle', onClick: () => player.playList(group.trackIds, 0, { shuffle: true }) },
    { label: 'Play next', icon: 'play-next', onClick: () => actions.queueWithToast('next', group.trackIds) },
    { label: 'Add to queue', icon: 'list-plus', onClick: () => actions.queueWithToast('end', group.trackIds) },
    { separator: true },
    {
      label: 'Add to playlist',
      icon: 'list-music',
      children: [
        { label: 'New playlist…', icon: 'plus', onClick: () => actions.createPlaylistFlow(group.trackIds) },
        ...(store.state.playlists.length ? [{ separator: true }] : []),
        ...store.state.playlists.map((playlist) => ({
          label: playlist.name,
          icon: 'list-music',
          onClick: () => actions.addToPlaylist(playlist.id, group.trackIds),
        })),
      ],
    },
  ];
  grid.addEventListener('contextmenu', (event) => {
    const group = groupAt(event);
    if (!group) return;
    event.preventDefault();
    showMenu(menuItems ? menuItems(group) : defaultMenuItems(group), { x: event.clientX, y: event.clientY });
  });
  if (onMove && groups.length > 1) enableCardReorder(grid, groups, onMove);
  return { acts };
}

function albumsView() {
  return gridView({
    title: 'Albums',
    noun: 'album',
    items: store.albums,
    card: (album) => ({
      cover: coverHtml(album.art, album.name, 'disc'),
      name: album.name,
      sub: escapeHtml(album.artist) + (album.year ? ` · ${album.year}` : ''),
    }),
    open: (album) => navigate({ name: 'album', id: album.key }),
    menuItems: (album) => actions.albumMenuItems(album.key),
    // Drag albums into any order; the button undoes the arranging.
    onMove: (key, beforeKey) => store.moveAlbum(key, beforeKey),
    actionsHtml: () =>
      store.albumsArranged()
        ? `<button class="btn btn-text" data-view-act="reset-order" title="Put albums back in A–Z order">
             ${icon('arrow-down-a-z')}<span>Reset to A–Z</span>
           </button>`
        : '',
    acts: { 'reset-order': () => actions.resetAlbumOrderFlow() },
  });
}

function artistsView() {
  return gridView({
    title: 'Artists',
    noun: 'artist',
    round: true,
    items: store.artists,
    card: (artist) => ({
      cover: coverHtml(artist.art, artist.name, 'mic'),
      name: artist.name,
      sub: plural(artist.trackIds.length, 'song'),
    }),
    open: (artist) => navigate({ name: 'artist', id: artist.key }),
  });
}

const BUILDERS = {
  songs: songsView,
  albums: albumsView,
  artists: artistsView,
  favorites: favoritesView,
  playlist: playlistView,
  album: albumView,
  artist: artistView,
  search: searchView,
};

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function render({ keepScroll = false } = {}) {
  const route = currentRoute();
  const scrollTop = content.scrollTop;
  // Remember where the page we're leaving was scrolled to, for back/forward.
  if (shownRoute && shownRoute !== route) shownRoute.scroll = scrollTop;

  if (active && active.destroy) active.destroy();
  active = (BUILDERS[route.name] || songsView)(route) || {};
  shownRoute = route;
  content.scrollTop = keepScroll ? scrollTop : route.scroll || 0;
  if (active.list) active.list.update();
}

/** Keyboard events for the list on screen; returns true when handled. */
export function handleKey(event) {
  return Boolean(active && active.list && active.list.handleKey(event));
}

export function initViews() {
  viewEl.addEventListener('click', (event) => {
    const button = event.target.closest('[data-view-act]');
    if (!button || !active || !active.acts) return;
    const act = active.acts[button.dataset.viewAct];
    if (act) act(button);
  });

  onRoute(() => render());

  // A scan adds tracks in batches; coalesce those into one repaint.
  const rerender = debounce(() => render({ keepScroll: true }), 80);
  store.on('library', rerender);

  store.on('playlists', ({ id } = {}) => {
    const route = currentRoute();
    if (route.name !== 'playlist' || (id && id !== route.id)) return;
    // Update in place when possible so the list (and an in-progress drop) survives.
    if (active && active.update && store.playlistById(route.id)) active.update();
    else render({ keepScroll: true });
  });

  store.on('albums', () => {
    const route = currentRoute();
    if (route.name === 'albums') render({ keepScroll: true });
    else if (route.name === 'album' && active?.update && store.albumByKey(route.id)) active.update();
  });

  store.on('albumTracks', ({ key }) => {
    const route = currentRoute();
    if (route.name !== 'album' || route.id !== key) return;
    if (active?.update && store.albumByKey(key)) active.update();
    else render({ keepScroll: true });
  });

  store.on('favorites', () => {
    if (!active) return;
    if (currentRoute().name === 'favorites' && active.update) active.update();
    else if (active.list) active.list.refresh();
  });

  const refreshRows = () => active && active.list && active.list.refresh();
  store.on('track', refreshRows);
  player.on('track', refreshRows);

  render();
}
