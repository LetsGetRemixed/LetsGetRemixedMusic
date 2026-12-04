// Application data: the track library, playlists, favorites and settings.
// Everything else reads from here and listens for change events.
//
// Events: 'library' {removed?}, 'playlists' {id?}, 'favorites', 'albums', 'albumTracks' key, 'settings' key, 'track' id

import { debounce, moveItems, newId } from './util.js';

const api = window.api;
const listeners = new Map();

export function on(event, fn) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(fn);
  return () => listeners.get(event).delete(fn);
}

function emit(event, detail) {
  for (const fn of listeners.get(event) || []) fn(detail);
}

const DEFAULT_SETTINGS = {
  volume: 0.8,
  muted: false,
  shuffle: false,
  repeat: 'off', // 'off' | 'all' | 'one'
  songSort: { key: 'title', dir: 1 },
  queueOpen: false,
  session: null, // { queue: [trackId], index, position }
};

export const state = {
  tracks: new Map(),
  playlists: [],
  favorites: [], // newest first
  albumOrder: [], // album keys in the order the user arranged them; empty means A–Z
  albumTrackOrders: {}, // album key → track ids, when the user reordered songs inside that album
  albumEdits: {}, // album key → { name?, art? } display overrides (files on disk are not changed)
  settings: { ...DEFAULT_SETTINGS },
  folders: [],
  miniOnTop: true,
};

let favoriteSet = new Set();
let derived = {}; // memoised views of the library; cleared whenever tracks change

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

// ---------------------------------------------------------------------------
// Loading and saving
// ---------------------------------------------------------------------------

export async function init() {
  const data = await api.library.load();
  for (const track of data.tracks || []) state.tracks.set(track.id, track);
  state.folders = data.folders || [];
  state.miniOnTop = data.miniOnTop !== false;

  const saved = data.state || {};
  const settings = { ...DEFAULT_SETTINGS, ...(saved.settings || {}) };
  if (!(settings.volume >= 0 && settings.volume <= 1)) settings.volume = DEFAULT_SETTINGS.volume;
  if (!['off', 'all', 'one'].includes(settings.repeat)) settings.repeat = 'off';
  if (!settings.songSort || !SORTERS[settings.songSort.key]) settings.songSort = { ...DEFAULT_SETTINGS.songSort };
  state.settings = settings;

  state.playlists = (Array.isArray(saved.playlists) ? saved.playlists : [])
    .filter((p) => p && p.id && typeof p.name === 'string')
    .map((p) => ({
      id: p.id,
      name: p.name,
      createdAt: p.createdAt || Date.now(),
      trackIds: (Array.isArray(p.trackIds) ? p.trackIds : []).filter((id) => state.tracks.has(id)),
    }));

  state.favorites = (Array.isArray(saved.favorites) ? saved.favorites : []).filter((id) => state.tracks.has(id));
  favoriteSet = new Set(state.favorites);

  state.albumOrder = (Array.isArray(saved.albumOrder) ? saved.albumOrder : []).filter((key) => typeof key === 'string');

  state.albumTrackOrders = {};
  const savedTrackOrders = saved.albumTrackOrders && typeof saved.albumTrackOrders === 'object' ? saved.albumTrackOrders : {};
  for (const [key, ids] of Object.entries(savedTrackOrders)) {
    if (!Array.isArray(ids)) continue;
    const filtered = ids.filter((id) => typeof id === 'string' && state.tracks.has(id));
    if (filtered.length) state.albumTrackOrders[key] = filtered;
  }

  state.albumEdits = {};
  const savedEdits = saved.albumEdits && typeof saved.albumEdits === 'object' ? saved.albumEdits : {};
  for (const [key, edit] of Object.entries(savedEdits)) {
    if (!edit || typeof edit !== 'object') continue;
    const next = {};
    if (typeof edit.name === 'string' && edit.name.trim()) next.name = edit.name.trim();
    if (typeof edit.art === 'string' && edit.art) next.art = edit.art;
    if (next.name || next.art) state.albumEdits[key] = next;
  }
}

function snapshot() {
  return {
    playlists: state.playlists,
    favorites: state.favorites,
    albumOrder: state.albumOrder,
    albumTrackOrders: state.albumTrackOrders,
    albumEdits: state.albumEdits,
    settings: state.settings,
  };
}

export const save = debounce(() => api.state.save(snapshot()), 400);

/** Synchronous save for window unload. */
export function saveNow() {
  save.cancel();
  api.state.saveSync(snapshot());
}

export function setSetting(key, value) {
  state.settings[key] = value;
  save();
  emit('settings', key);
}

// ---------------------------------------------------------------------------
// Tracks
// ---------------------------------------------------------------------------

export const getTrack = (id) => state.tracks.get(id) || null;

export function addTracks(tracks) {
  if (!tracks.length) return;
  for (const track of tracks) state.tracks.set(track.id, track);
  derived = {};
  pruneAlbumMetadata();
  emit('library', {});
}

/** Drop saved album order/edits for albums that no longer exist. */
function pruneAlbumMetadata() {
  albums();
  const keys = derived.albumMap;
  for (const key of Object.keys(state.albumTrackOrders)) {
    if (!keys.has(key)) delete state.albumTrackOrders[key];
  }
  for (const key of Object.keys(state.albumEdits)) {
    if (!keys.has(key)) delete state.albumEdits[key];
  }
}

export async function removeTracks(ids) {
  const removed = ids.filter((id) => state.tracks.has(id));
  if (!removed.length) return;
  await api.library.remove(removed);
  const gone = new Set(removed);
  for (const id of removed) state.tracks.delete(id);
  for (const playlist of state.playlists) {
    playlist.trackIds = playlist.trackIds.filter((id) => !gone.has(id));
  }
  state.favorites = state.favorites.filter((id) => !gone.has(id));
  favoriteSet = new Set(state.favorites);
  for (const key of Object.keys(state.albumTrackOrders)) {
    const ids = state.albumTrackOrders[key].filter((id) => !gone.has(id));
    if (ids.length) state.albumTrackOrders[key] = ids;
    else delete state.albumTrackOrders[key];
  }
  derived = {};
  pruneAlbumMetadata();
  save();
  emit('library', { removed });
  emit('playlists', {});
  emit('favorites');
}

/** Update a track's duration or missing flag (both discovered during playback). */
export function patchTrack(id, patch) {
  const track = state.tracks.get(id);
  if (!track) return;
  if ('duration' in patch) track.duration = patch.duration;
  if ('missing' in patch) {
    if (patch.missing) track.missing = true;
    else delete track.missing;
  }
  api.library.updateTrack(id, patch);
  derived = {};
  emit('track', id);
}

// ---------------------------------------------------------------------------
// Derived views of the library
// ---------------------------------------------------------------------------

function compareTrackOrder(a, b) {
  return (
    (a.discNo || 1) - (b.discNo || 1) || (a.trackNo || 0) - (b.trackNo || 0) || collator.compare(a.title, b.title)
  );
}

const SORTERS = {
  title: (a, b) => collator.compare(a.title, b.title) || collator.compare(a.artist, b.artist),
  artist: (a, b) =>
    collator.compare(a.artist, b.artist) || collator.compare(a.album, b.album) || compareTrackOrder(a, b),
  // The key tie-break keeps two different albums that share a name from interleaving.
  album: (a, b) =>
    collator.compare(a.album, b.album) || albumKey(a).localeCompare(albumKey(b)) || compareTrackOrder(a, b),
  duration: (a, b) => (a.duration || 0) - (b.duration || 0) || collator.compare(a.title, b.title),
  added: (a, b) => (a.addedAt || 0) - (b.addedAt || 0) || collator.compare(a.title, b.title),
};

/** Every track id, sorted. The returned array is cached: do not mutate it. */
export function songIds(sort = state.settings.songSort) {
  const cacheKey = `songs:${sort.key}:${sort.dir}`;
  if (!derived[cacheKey]) {
    const list = [...state.tracks.values()].sort(SORTERS[sort.key] || SORTERS.title);
    if (sort.dir < 0) list.reverse();
    derived[cacheKey] = list.map((track) => track.id);
  }
  return derived[cacheKey];
}

const folderOf = (track) => {
  const cut = Math.max(track.path.lastIndexOf('\\'), track.path.lastIndexOf('/'));
  return track.path.slice(0, cut);
};

/**
 * Which album a track belongs to. Tracks tagged with an album artist group by
 * that; otherwise by folder, so a compilation with a different artist on every
 * track still shows up as one album instead of one per artist.
 */
export const albumKey = (track) =>
  `${track.albumArtist ? `artist:${track.albumArtist}` : `folder:${folderOf(track)}`}\n${track.album}`.toLowerCase();
export const artistKey = (track) => track.artist.toLowerCase();

function buildGroups() {
  const albumMap = new Map();
  const artistMap = new Map();
  for (const track of state.tracks.values()) {
    const aKey = albumKey(track);
    let album = albumMap.get(aKey);
    if (!album) {
      album = { key: aKey, name: track.album, artist: track.albumArtist, year: null, art: null, tracks: [], duration: 0 };
      album.trackArtists = new Set();
      albumMap.set(aKey, album);
    }
    album.tracks.push(track);
    album.trackArtists.add(track.artist);
    album.duration += track.duration || 0;
    if (!album.art && track.art) album.art = track.art;
    if (!album.year && track.year) album.year = track.year;

    const rKey = artistKey(track);
    let artist = artistMap.get(rKey);
    if (!artist) {
      artist = { key: rKey, name: track.artist, art: null, tracks: [], albums: new Set(), duration: 0 };
      artistMap.set(rKey, artist);
    }
    artist.tracks.push(track);
    artist.albums.add(aKey);
    artist.duration += track.duration || 0;
    if (!artist.art && track.art) artist.art = track.art;
  }

  for (const album of albumMap.values()) {
    const tagOrder = album.tracks.sort(compareTrackOrder).map((track) => track.id);
    album.trackIds = applyAlbumTrackOrder(album.key, tagOrder);
    if (!album.artist) album.artist = album.trackArtists.size === 1 ? album.tracks[0].artist : 'Various Artists';
    album.tagName = album.name;
    const edit = state.albumEdits[album.key];
    if (edit?.name) album.name = edit.name;
    if (edit?.art) album.art = edit.art;
    album.customName = Boolean(edit?.name);
    album.customArt = Boolean(edit?.art);
    delete album.tracks;
    delete album.trackArtists;
  }
  for (const artist of artistMap.values()) {
    artist.trackIds = artist.tracks.sort(SORTERS.album).map((track) => track.id);
    artist.albumCount = artist.albums.size;
    delete artist.tracks;
    delete artist.albums;
  }

  derived.albumMap = albumMap;
  derived.artistMap = artistMap;
  derived.albumsAz = [...albumMap.values()].sort(
    (a, b) => collator.compare(a.name, b.name) || collator.compare(a.artist, b.artist),
  );
  derived.artists = [...artistMap.values()].sort((a, b) => collator.compare(a.name, b.name));
}

/**
 * Every album, in the user's own order if they have arranged them, otherwise
 * A–Z. Albums added after the arranging follow the arranged ones, A–Z.
 * The returned array is cached: do not mutate it.
 */
export function albums() {
  if (!derived.albumsAz) buildGroups();
  if (!derived.albums) {
    const rank = new Map(state.albumOrder.map((key, i) => [key, i]));
    const placed = derived.albumsAz
      .filter((album) => rank.has(album.key))
      .sort((a, b) => rank.get(a.key) - rank.get(b.key));
    derived.albumsArranged = placed.length > 0;
    derived.albums = placed.length
      ? [...placed, ...derived.albumsAz.filter((album) => !rank.has(album.key))]
      : derived.albumsAz;
  }
  return derived.albums;
}

/** True once the user has dragged albums into their own order. */
export function albumsArranged() {
  albums();
  return derived.albumsArranged;
}

function albumOrderChanged() {
  delete derived.albums;
  save();
  emit('albums');
}

/** Move an album to just before another one; `beforeKey` null means the end. */
export function moveAlbum(key, beforeKey = null) {
  const keys = albums().map((album) => album.key);
  const from = keys.indexOf(key);
  const to = beforeKey === null ? keys.length : keys.indexOf(beforeKey);
  if (from < 0 || to < 0 || to === from || to === from + 1) return;
  state.albumOrder = moveItems(keys, [from], to).list;
  albumOrderChanged();
}

export function resetAlbumOrder() {
  if (!state.albumOrder.length) return;
  state.albumOrder = [];
  albumOrderChanged();
}

/** Default tag-based order merged with any custom order saved for this album. */
function applyAlbumTrackOrder(albumKey, tagOrder) {
  const saved = state.albumTrackOrders[albumKey];
  if (!saved?.length) return tagOrder;
  const inAlbum = new Set(tagOrder);
  const placed = new Set();
  const ordered = [];
  for (const id of saved) {
    if (!inAlbum.has(id) || placed.has(id)) continue;
    placed.add(id);
    ordered.push(id);
  }
  return [...ordered, ...tagOrder.filter((id) => !placed.has(id))];
}

export const albumTracksArranged = (albumKey) => Boolean(state.albumTrackOrders[albumKey]?.length);

function albumTrackOrderChanged(albumKey) {
  derived = {};
  save();
  emit('albumTracks', { key: albumKey });
}

/** Reorder songs on an album page; returns where the moved block now starts. */
export function moveInAlbum(albumKey, indices, to) {
  const album = albumByKey(albumKey);
  if (!album) return 0;
  const moved = moveItems(album.trackIds, indices, to);
  state.albumTrackOrders[albumKey] = moved.list;
  albumTrackOrderChanged(albumKey);
  return moved.start;
}

export function resetAlbumTrackOrder(albumKey) {
  if (!state.albumTrackOrders[albumKey]) return;
  delete state.albumTrackOrders[albumKey];
  albumTrackOrderChanged(albumKey);
}

function albumMetadataChanged(albumKey) {
  derived = {};
  save();
  emit('albums');
  emit('albumTracks', { key: albumKey });
}

function patchAlbumEdit(albumKey, patch) {
  let edit = state.albumEdits[albumKey];
  if (!edit) edit = {};
  if ('name' in patch) {
    const name = typeof patch.name === 'string' ? patch.name.trim() : '';
    if (name) edit.name = name;
    else delete edit.name;
  }
  if ('art' in patch) {
    if (patch.art) edit.art = patch.art;
    else delete edit.art;
  }
  if (!edit.name && !edit.art) delete state.albumEdits[albumKey];
  else state.albumEdits[albumKey] = edit;
  albumMetadataChanged(albumKey);
}

export function setAlbumName(albumKey, name) {
  patchAlbumEdit(albumKey, { name });
}

export function setAlbumArt(albumKey, art) {
  if (!art) return;
  patchAlbumEdit(albumKey, { art });
}

export function clearAlbumName(albumKey) {
  if (!state.albumEdits[albumKey]?.name) return;
  patchAlbumEdit(albumKey, { name: '' });
}

export function clearAlbumArt(albumKey) {
  if (!state.albumEdits[albumKey]?.art) return;
  patchAlbumEdit(albumKey, { art: '' });
}

export function artists() {
  if (!derived.artists) buildGroups();
  return derived.artists;
}

export function albumByKey(key) {
  albums();
  return derived.albumMap.get(key) || null;
}

export function artistByKey(key) {
  artists();
  return derived.artistMap.get(key) || null;
}

/** Tracks whose title, artist or album contain every word of the query. */
export function search(query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  if (!derived.haystack) {
    albums();
    derived.haystack = new Map();
    for (const track of state.tracks.values()) {
      const displayAlbum = derived.albumMap.get(albumKey(track))?.name || track.album;
      derived.haystack.set(
        track.id,
        `${track.title}\n${track.artist}\n${track.album}\n${displayAlbum}`.toLowerCase(),
      );
    }
  }
  return songIds({ key: 'title', dir: 1 }).filter((id) => {
    const text = derived.haystack.get(id);
    return words.every((word) => text.includes(word));
  });
}

export function totalDuration(ids) {
  let total = 0;
  for (const id of ids) total += (state.tracks.get(id) || {}).duration || 0;
  return total;
}

// ---------------------------------------------------------------------------
// Favorites
// ---------------------------------------------------------------------------

export const isFavorite = (id) => favoriteSet.has(id);

export function setFavorite(ids, favorite) {
  const list = Array.isArray(ids) ? ids : [ids];
  let changed = 0;
  for (const id of list) {
    if (!state.tracks.has(id) || favoriteSet.has(id) === favorite) continue;
    if (favorite) {
      favoriteSet.add(id);
      state.favorites.unshift(id);
    } else {
      favoriteSet.delete(id);
    }
    changed += 1;
  }
  if (!changed) return 0;
  if (!favorite) state.favorites = state.favorites.filter((id) => favoriteSet.has(id));
  save();
  emit('favorites');
  return changed;
}

export function toggleFavorite(id) {
  setFavorite(id, !favoriteSet.has(id));
  return favoriteSet.has(id);
}

// ---------------------------------------------------------------------------
// Playlists
// ---------------------------------------------------------------------------

export const playlistById = (id) => state.playlists.find((playlist) => playlist.id === id) || null;

function playlistsChanged(id) {
  save();
  emit('playlists', { id });
}

export function createPlaylist(name, trackIds = []) {
  const playlist = {
    id: newId(),
    name,
    createdAt: Date.now(),
    trackIds: [...new Set(trackIds)].filter((id) => state.tracks.has(id)),
  };
  state.playlists.push(playlist);
  playlistsChanged(playlist.id);
  return playlist;
}

export function renamePlaylist(id, name) {
  const playlist = playlistById(id);
  if (!playlist) return;
  playlist.name = name;
  playlistsChanged(id);
}

export function deletePlaylist(id) {
  const before = state.playlists.length;
  state.playlists = state.playlists.filter((playlist) => playlist.id !== id);
  if (state.playlists.length !== before) playlistsChanged(id);
}

/** Songs already in the playlist are skipped rather than duplicated. */
export function addToPlaylist(id, trackIds) {
  const playlist = playlistById(id);
  const result = { added: 0, skipped: 0 };
  if (!playlist) return result;
  const have = new Set(playlist.trackIds);
  for (const trackId of trackIds) {
    if (!state.tracks.has(trackId)) continue;
    if (have.has(trackId)) {
      result.skipped += 1;
      continue;
    }
    have.add(trackId);
    playlist.trackIds.push(trackId);
    result.added += 1;
  }
  if (result.added) playlistsChanged(id);
  return result;
}

export function removeFromPlaylist(id, indices) {
  const playlist = playlistById(id);
  if (!playlist) return;
  const drop = new Set(indices);
  playlist.trackIds = playlist.trackIds.filter((_, i) => !drop.has(i));
  playlistsChanged(id);
}

/** Reorder songs inside a playlist; returns where the moved block now starts. */
export function moveInPlaylist(id, indices, to) {
  const playlist = playlistById(id);
  if (!playlist) return 0;
  const moved = moveItems(playlist.trackIds, indices, to);
  playlist.trackIds = moved.list;
  playlistsChanged(id);
  return moved.start;
}

/** Reorder the playlists themselves in the sidebar. */
export function movePlaylist(from, to) {
  state.playlists = moveItems(state.playlists, [from], to).list;
  playlistsChanged();
}
