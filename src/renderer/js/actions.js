// User-facing flows shared by several parts of the UI: adding music, managing
// playlists, and the right-click menu for songs.

import * as store from './store.js';
import * as player from './player.js';
import { forget, navigate } from './router.js';
import { showMenu } from './ui/menu.js';
import { confirmDialog, promptText } from './ui/modal.js';
import { toast } from './ui/toast.js';
import { plural } from './util.js';

const api = window.api;

// ---------------------------------------------------------------------------
// Adding music
// ---------------------------------------------------------------------------

/** kind: 'folder' | 'files' | 'rescan' | 'paths' (with a list of dropped paths) */
export async function addMusic(kind, paths = []) {
  let result;
  try {
    if (kind === 'folder') result = await api.library.addFolder();
    else if (kind === 'files') result = await api.library.addFiles();
    else if (kind === 'rescan') result = await api.library.rescan();
    else result = await api.library.addPaths(paths);
  } catch (err) {
    console.error(err);
    toast('Something went wrong while adding music');
    return;
  }
  if (!result) {
    // Dialog cancelled - or a rescan with nothing to scan.
    if (kind === 'rescan') toast('Add a folder first, then rescan to pick up new songs');
    return;
  }

  const unreadable = result.failed ? ` · ${plural(result.failed, 'file')} couldn't be read` : '';
  if (result.cancelled) toast(`Stopped · added ${plural(result.added, 'song')}`);
  else if (result.added) toast(`Added ${plural(result.added, 'song')}${unreadable}`);
  // A rescan retries files that failed before; don't nag about them every time.
  else if (kind === 'rescan') toast('Your library is up to date');
  else if (result.alreadyInLibrary) toast('Already in your library');
  else if (result.failed) toast(`${plural(result.failed, 'file')} couldn't be read`);
  else toast('No music files found there');
}

export function showAddMusicMenu(anchor) {
  showMenu(
    [
      { label: 'Add folder…', icon: 'folder-plus', onClick: () => addMusic('folder') },
      { label: 'Add files…', icon: 'file-plus', onClick: () => addMusic('files') },
      { separator: true },
      {
        label: 'Rescan folders for new songs',
        icon: 'refresh',
        disabled: !store.state.folders.length && !store.state.tracks.size,
        onClick: () => addMusic('rescan'),
      },
    ],
    { anchor },
  );
}

// ---------------------------------------------------------------------------
// Playlists
// ---------------------------------------------------------------------------

function nextPlaylistName() {
  const names = new Set(store.state.playlists.map((playlist) => playlist.name));
  let n = store.state.playlists.length + 1;
  while (names.has(`My Playlist #${n}`)) n += 1;
  return `My Playlist #${n}`;
}

export async function createPlaylistFlow(trackIds = []) {
  const name = await promptText({
    title: 'New playlist',
    label: 'Name',
    value: nextPlaylistName(),
    confirmLabel: 'Create',
  });
  if (!name) return null;
  const playlist = store.createPlaylist(name, trackIds);
  if (trackIds.length) toast(`Added ${plural(playlist.trackIds.length, 'song')} to “${name}”`);
  else navigate({ name: 'playlist', id: playlist.id });
  return playlist;
}

export async function renamePlaylistFlow(id) {
  const playlist = store.playlistById(id);
  if (!playlist) return;
  const name = await promptText({ title: 'Rename playlist', label: 'Name', value: playlist.name });
  if (name && name !== playlist.name) store.renamePlaylist(id, name);
}

export async function deletePlaylistFlow(id) {
  const playlist = store.playlistById(id);
  if (!playlist) return;
  const confirmed = await confirmDialog({
    title: 'Delete playlist?',
    message: `“${playlist.name}” will be deleted. The songs stay in your library.`,
    confirmLabel: 'Delete',
    danger: true,
  });
  if (!confirmed) return;
  store.deletePlaylist(id);
  forget((route) => route.name === 'playlist' && route.id === id);
  toast(`Deleted “${playlist.name}”`);
}

export async function resetAlbumOrderFlow() {
  const confirmed = await confirmDialog({
    title: 'Reset album order?',
    message: 'Your albums will go back to A–Z order. The arrangement you made will be lost.',
    confirmLabel: 'Reset',
  });
  if (confirmed) store.resetAlbumOrder();
}

/** Right-click or ⋯ menu on an album card or album page. */
export function albumMenuItems(albumKey) {
  const album = store.albumByKey(albumKey);
  if (!album) return [];
  const items = [
    { label: 'Play', icon: 'play', onClick: () => player.playList(album.trackIds, 0) },
    { label: 'Shuffle', icon: 'shuffle', onClick: () => player.playList(album.trackIds, 0, { shuffle: true }) },
    { label: 'Play next', icon: 'play-next', onClick: () => queueWithToast('next', album.trackIds) },
    { label: 'Add to queue', icon: 'list-plus', onClick: () => queueWithToast('end', album.trackIds) },
    { separator: true },
    { label: 'Rename album…', icon: 'pencil', onClick: () => renameAlbumFlow(albumKey) },
    { label: 'Change cover…', icon: 'image', onClick: () => changeAlbumCoverFlow(albumKey) },
  ];
  if (album.customName) {
    items.push({
      label: 'Use name from tags',
      icon: 'disc',
      onClick: () => {
        store.clearAlbumName(albumKey);
        toast(`Name reset to “${store.albumByKey(albumKey)?.tagName || album.tagName}”`);
      },
    });
  }
  if (album.customArt) {
    items.push({
      label: 'Use cover from files',
      icon: 'refresh',
      onClick: () => {
        store.clearAlbumArt(albumKey);
        toast('Album cover reset');
      },
    });
  }
  items.push({ separator: true });
  items.push({
    label: 'Add to playlist',
    icon: 'list-music',
    children: [
      { label: 'New playlist…', icon: 'plus', onClick: () => createPlaylistFlow(album.trackIds) },
      ...(store.state.playlists.length ? [{ separator: true }] : []),
      ...store.state.playlists.map((playlist) => ({
        label: playlist.name,
        icon: 'list-music',
        onClick: () => addToPlaylist(playlist.id, album.trackIds),
      })),
    ],
  });
  return items;
}

export async function renameAlbumFlow(albumKey) {
  const album = store.albumByKey(albumKey);
  if (!album) return;
  const name = await promptText({
    title: 'Rename album',
    label: 'Display name',
    value: album.name,
    placeholder: album.tagName,
    confirmLabel: 'Save',
  });
  if (!name) return;
  if (name === album.name && album.customName) return;
  if (name === album.tagName) {
    store.clearAlbumName(albumKey);
    toast('Using the album name from tags');
    return;
  }
  store.setAlbumName(albumKey, name);
  toast(`Renamed to “${name}”`);
}

export async function changeAlbumCoverFlow(albumKey) {
  const art = await window.api.library.importCover();
  if (!art) return;
  store.setAlbumArt(albumKey, art);
  toast('Album cover updated');
}

export async function resetAlbumTrackOrderFlow(albumKey) {
  const album = store.albumByKey(albumKey);
  if (!album) return;
  const confirmed = await confirmDialog({
    title: 'Reset track order?',
    message: `“${album.name}” will go back to the order from disc and track numbers in the file tags.`,
    confirmLabel: 'Reset',
  });
  if (confirmed) store.resetAlbumTrackOrder(albumKey);
}

export function addToPlaylist(id, trackIds) {
  const playlist = store.playlistById(id);
  if (!playlist) return;
  const { added, skipped } = store.addToPlaylist(id, trackIds);
  if (added && skipped) toast(`Added ${plural(added, 'song')} to “${playlist.name}” · ${skipped} already there`);
  else if (added) toast(`Added ${plural(added, 'song')} to “${playlist.name}”`);
  else toast(skipped === 1 ? `Already in “${playlist.name}”` : `Those songs are already in “${playlist.name}”`);
}

export function playlistMenuItems(id) {
  const playlist = store.playlistById(id);
  if (!playlist) return [];
  const empty = !playlist.trackIds.length;
  return [
    { label: 'Play', icon: 'play', disabled: empty, onClick: () => player.playList(playlist.trackIds, 0) },
    { label: 'Play next', icon: 'play-next', disabled: empty, onClick: () => queueWithToast('next', playlist.trackIds) },
    { label: 'Add to queue', icon: 'list-plus', disabled: empty, onClick: () => queueWithToast('end', playlist.trackIds) },
    { separator: true },
    { label: 'Rename', icon: 'pencil', onClick: () => renamePlaylistFlow(id) },
    { label: 'Delete playlist', icon: 'trash', danger: true, onClick: () => deletePlaylistFlow(id) },
  ];
}

// ---------------------------------------------------------------------------
// Songs
// ---------------------------------------------------------------------------

export function queueWithToast(where, trackIds) {
  const count = where === 'next' ? player.playNext(trackIds) : player.enqueue(trackIds);
  if (!count) return;
  toast(where === 'next' ? `Playing ${count === 1 ? 'next' : `${count} songs next`}` : `Added ${plural(count, 'song')} to the queue`);
}

export async function removeFromLibraryFlow(trackIds) {
  if (!trackIds.length) return;
  const first = store.getTrack(trackIds[0]);
  const what = trackIds.length === 1 && first ? `“${first.title}”` : plural(trackIds.length, 'song');
  const confirmed = await confirmDialog({
    title: 'Remove from library?',
    message: `${what} will be removed from your library and playlists. The file${trackIds.length === 1 ? '' : 's'} on your computer won't be deleted.`,
    confirmLabel: 'Remove',
    danger: true,
  });
  if (!confirmed) return;
  await store.removeTracks(trackIds);
  toast(`Removed ${plural(trackIds.length, 'song')} from your library`);
}

/** Items for the "Add to playlist" submenu. */
function playlistTargets(trackIds, excludeId) {
  const targets = store.state.playlists
    .filter((playlist) => playlist.id !== excludeId)
    .map((playlist) => ({
      label: playlist.name,
      icon: 'list-music',
      onClick: () => addToPlaylist(playlist.id, trackIds),
    }));
  const items = [{ label: 'New playlist…', icon: 'plus', onClick: () => createPlaylistFlow(trackIds) }];
  if (targets.length) items.push({ separator: true }, ...targets);
  return items;
}

/**
 * The right-click menu for one or more songs.
 * @param {string[]} trackIds
 * @param {object} context
 * @param {() => void} [context.playInPlace]  play the clicked song within its list
 * @param {string} [context.playlistId]       set when shown inside a playlist
 * @param {number[]} [context.indices]        row positions inside that playlist
 */
export function trackMenuItems(trackIds, context = {}) {
  const single = trackIds.length === 1 ? store.getTrack(trackIds[0]) : null;
  const allFavorites = trackIds.every((id) => store.isFavorite(id));
  const items = [
    {
      label: 'Play',
      icon: 'play',
      onClick: () => (single && context.playInPlace ? context.playInPlace() : player.playList(trackIds, 0)),
    },
    { label: 'Play next', icon: 'play-next', onClick: () => queueWithToast('next', trackIds) },
    { label: 'Add to queue', icon: 'list-plus', onClick: () => queueWithToast('end', trackIds) },
    { separator: true },
    { label: 'Add to playlist', icon: 'list-music', children: playlistTargets(trackIds, context.playlistId) },
    {
      label: allFavorites ? 'Remove from Favorites' : 'Add to Favorites',
      icon: allFavorites ? 'heart-fill' : 'heart',
      onClick: () => store.setFavorite(trackIds, !allFavorites),
    },
  ];

  if (single) {
    items.push(
      { separator: true },
      {
        label: 'Go to album',
        icon: 'disc',
        onClick: () => navigate({ name: 'album', id: store.albumKey(single) }),
      },
      {
        label: 'Go to artist',
        icon: 'mic',
        onClick: () => navigate({ name: 'artist', id: store.artistKey(single) }),
      },
      { label: 'Show in folder', icon: 'folder-open', onClick: () => api.library.showInFolder(single.id) },
    );
  }

  items.push({ separator: true });
  if (context.playlistId) {
    items.push({
      label: 'Remove from this playlist',
      icon: 'minus',
      onClick: () => store.removeFromPlaylist(context.playlistId, context.indices),
    });
  }
  items.push({
    label: 'Remove from library',
    icon: 'trash',
    danger: true,
    onClick: () => removeFromLibraryFlow(trackIds),
  });
  return items;
}
