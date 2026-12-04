// Playback engine: one <audio> element plus the play queue.
//
// `queue` is the order tracks will actually play in; `base` holds the same
// items in their original order so turning shuffle off can restore it. Items
// are {uid, id} so the same track can appear in a queue more than once.
//
// Events: 'track', 'state', 'time', 'queue', 'modes', 'volume', 'error' track

import * as store from './store.js';
import { clamp, shuffled } from './util.js';

const audio = new Audio();
audio.preload = 'auto';

const listeners = new Map();
export function on(event, fn) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(fn);
}
function emit(event, detail) {
  for (const fn of listeners.get(event) || []) fn(detail);
}

let queue = [];
let base = [];
let index = -1;
let playing = false; // what the user asked for, even while a track is still loading
let pendingSeek = 0;
let failures = 0; // consecutive tracks that failed to load
let nextUid = 1;
let lastSessionSave = 0;

const settings = () => store.state.settings;
const makeItems = (ids) => ids.map((id) => ({ uid: nextUid++, id }));

// ---------------------------------------------------------------------------
// Read-only accessors
// ---------------------------------------------------------------------------

export const getQueue = () => queue;
export const getIndex = () => index;
export const isPlaying = () => playing;
export const hasTrack = () => index >= 0 && index < queue.length;

export function currentTrack() {
  const item = queue[index];
  return item ? store.getTrack(item.id) : null;
}

export function currentId() {
  const item = queue[index];
  return item ? item.id : null;
}

export function position() {
  return hasTrack() ? audio.currentTime || 0 : 0;
}

export function duration() {
  if (!hasTrack()) return 0;
  if (Number.isFinite(audio.duration) && audio.duration > 0) return audio.duration;
  const track = currentTrack();
  return (track && track.duration) || 0;
}

// ---------------------------------------------------------------------------
// Loading tracks
// ---------------------------------------------------------------------------

function load(newIndex, { autoplay = true, startAt = 0 } = {}) {
  index = newIndex;
  const track = currentTrack();
  if (!track) {
    unload();
    return;
  }
  pendingSeek = startAt;
  audio.src = `/media/${track.id}`;
  playing = autoplay;
  if (autoplay) startPlayback();
  emit('track');
  emit('state');
  emit('queue');
  emit('time');
  updateMediaSession();
  saveSession(true);
}

function unload() {
  index = -1;
  playing = false;
  audio.removeAttribute('src');
  audio.load();
  emit('track');
  emit('state');
  emit('queue');
  emit('time');
  updateMediaSession();
  saveSession(true);
}

function startPlayback() {
  // A rejected play() means either the source was swapped before it started
  // (harmless) or the file can't be decoded, which the 'error' event handles.
  audio.play().catch(() => {});
}

audio.addEventListener('loadedmetadata', () => {
  if (pendingSeek > 0 && pendingSeek < audio.duration - 1) audio.currentTime = pendingSeek;
  pendingSeek = 0;
  const track = currentTrack();
  if (track && Number.isFinite(audio.duration) && Math.abs((track.duration || 0) - audio.duration) > 1) {
    store.patchTrack(track.id, { duration: audio.duration });
  }
  emit('time');
});

audio.addEventListener('playing', () => {
  failures = 0;
  const track = currentTrack();
  if (track && track.missing) store.patchTrack(track.id, { missing: false });
});

audio.addEventListener('timeupdate', () => {
  emit('time');
  saveSession(false);
});

audio.addEventListener('ended', () => next({ auto: true }));

audio.addEventListener('error', () => {
  const track = currentTrack();
  if (!track || !audio.getAttribute('src')) return;
  failures += 1;
  if (!track.missing) store.patchTrack(track.id, { missing: true });
  emit('error', track);
  // Skip past unplayable files, but give up if the whole queue seems broken.
  if (playing && failures < Math.min(queue.length, 10)) {
    next({ auto: true, afterError: true });
  } else {
    playing = false;
    emit('state');
  }
});

// The OS can pause us (e.g. media keys routed elsewhere); keep our state honest.
audio.addEventListener('pause', () => {
  if (playing && !audio.ended && audio.readyState >= 2 && !audio.seeking) {
    playing = false;
    emit('state');
    updateMediaSession();
  }
});
audio.addEventListener('play', () => {
  if (!playing) {
    playing = true;
    emit('state');
    updateMediaSession();
  }
});

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

/** Replace the queue with `ids` and start playing at `start`. */
export function playList(ids, start = 0, { shuffle } = {}) {
  const items = makeItems(ids.filter((id) => store.getTrack(id)));
  if (!items.length) return;
  if (typeof shuffle === 'boolean' && shuffle !== settings().shuffle) {
    store.setSetting('shuffle', shuffle);
    emit('modes');
  }
  base = items;
  failures = 0;
  if (settings().shuffle) {
    const first = shuffle === true ? items[Math.floor(Math.random() * items.length)] : items[clamp(start, 0, items.length - 1)];
    queue = [first, ...shuffled(items.filter((item) => item !== first))];
    load(0);
  } else {
    queue = items.slice();
    load(clamp(start, 0, items.length - 1));
  }
}

export function play() {
  if (!hasTrack()) return;
  playing = true;
  startPlayback();
  emit('state');
  updateMediaSession();
}

export function pause() {
  if (!hasTrack()) return;
  playing = false;
  audio.pause();
  emit('state');
  updateMediaSession();
  saveSession(true);
}

export function toggle() {
  if (playing) pause();
  else play();
}

export function next({ auto = false, afterError = false } = {}) {
  if (!queue.length) return;
  if (auto && !afterError && settings().repeat === 'one') {
    audio.currentTime = 0;
    startPlayback();
    return;
  }
  let target = index + 1;
  if (target >= queue.length) {
    const wrap = settings().repeat === 'all' || (!auto && !afterError);
    if (!wrap) {
      // End of the queue: stop, with the first track cued up.
      load(0, { autoplay: false });
      return;
    }
    if (settings().shuffle && queue.length > 2) {
      const last = queue[queue.length - 1];
      do {
        queue = shuffled(queue);
      } while (queue[0] === last);
    }
    target = 0;
  }
  load(target);
}

export function prev() {
  if (!queue.length) return;
  // Like most players: a few seconds in, "previous" restarts the current song.
  if (audio.currentTime > 3 || (index === 0 && settings().repeat !== 'all')) {
    audio.currentTime = 0;
    if (!playing) play();
    emit('time');
    return;
  }
  load(index === 0 ? queue.length - 1 : index - 1);
}

export function seek(seconds) {
  if (!hasTrack()) return;
  const total = duration();
  const target = clamp(seconds, 0, total > 0 ? Math.max(0, total - 0.25) : 0);
  if (audio.readyState === 0) pendingSeek = target;
  else audio.currentTime = target;
  emit('time');
  saveSession(true);
}

export function jumpTo(queueIndex) {
  if (queueIndex >= 0 && queueIndex < queue.length) load(queueIndex);
}

// ---------------------------------------------------------------------------
// Modes and volume
// ---------------------------------------------------------------------------

export function toggleShuffle() {
  const enabled = !settings().shuffle;
  store.setSetting('shuffle', enabled);
  const current = queue[index];
  if (enabled) {
    const rest = shuffled(base.filter((item) => item !== current));
    queue = current ? [current, ...rest] : rest;
    index = current ? 0 : -1;
  } else {
    queue = base.slice();
    index = current ? queue.indexOf(current) : -1;
  }
  emit('modes');
  emit('queue');
  saveSession(true);
}

export function cycleRepeat() {
  const order = ['off', 'all', 'one'];
  store.setSetting('repeat', order[(order.indexOf(settings().repeat) + 1) % order.length]);
  emit('modes');
}

function applyVolume() {
  // Squaring the slider value tracks perceived loudness far better than a linear ramp.
  audio.volume = settings().volume ** 2;
  audio.muted = settings().muted;
}

export function setVolume(value) {
  store.setSetting('volume', clamp(value, 0, 1));
  if (settings().muted && value > 0) store.setSetting('muted', false);
  applyVolume();
  emit('volume');
}

export function toggleMute() {
  // Un-muting at zero volume would still be silent; bring it back to something audible.
  if (!settings().muted && settings().volume === 0) store.setSetting('volume', 0.5);
  else store.setSetting('muted', !settings().muted);
  applyVolume();
  emit('volume');
}

// ---------------------------------------------------------------------------
// Queue editing
// ---------------------------------------------------------------------------

/** Insert tracks right after the current one. */
export function playNext(ids) {
  const items = makeItems(ids.filter((id) => store.getTrack(id)));
  if (!items.length) return 0;
  if (!hasTrack()) {
    base = items;
    queue = items.slice();
    load(0, { autoplay: false });
    return items.length;
  }
  const current = queue[index];
  queue.splice(index + 1, 0, ...items);
  base.splice(base.indexOf(current) + 1, 0, ...items);
  emit('queue');
  saveSession(true);
  return items.length;
}

/** Append tracks to the end of the queue. */
export function enqueue(ids) {
  const items = makeItems(ids.filter((id) => store.getTrack(id)));
  if (!items.length) return 0;
  if (!hasTrack()) {
    base = items;
    queue = items.slice();
    load(0, { autoplay: false });
    return items.length;
  }
  queue.push(...items);
  base.push(...items);
  emit('queue');
  saveSession(true);
  return items.length;
}

export function removeAt(queueIndex) {
  const item = queue[queueIndex];
  if (!item) return;
  queue.splice(queueIndex, 1);
  base = base.filter((other) => other !== item);
  if (queueIndex < index) {
    index -= 1;
  } else if (queueIndex === index) {
    if (!queue.length) {
      unload();
      return;
    }
    load(Math.min(index, queue.length - 1), { autoplay: playing });
    return;
  }
  emit('queue');
  saveSession(true);
}

/** Move a queue item; `to` is an insertion point in the current order. */
export function moveInQueue(from, to) {
  if (from < 0 || from >= queue.length) return;
  const current = queue[index];
  const [item] = queue.splice(from, 1);
  queue.splice(clamp(to > from ? to - 1 : to, 0, queue.length), 0, item);
  index = queue.indexOf(current);
  emit('queue');
  saveSession(true);
}

export function clearUpcoming() {
  if (!hasTrack()) return;
  queue = queue.slice(0, index + 1);
  const keep = new Set(queue);
  base = base.filter((item) => keep.has(item));
  emit('queue');
  saveSession(true);
}

// Tracks deleted from the library must leave the queue too.
store.on('library', ({ removed } = {}) => {
  if (!removed || !removed.length || !queue.length) return;
  const gone = new Set(removed);
  const current = queue[index];
  const currentGone = current && gone.has(current.id);
  const resumeAt = currentGone ? queue.slice(index).find((item) => !gone.has(item.id)) : current;
  queue = queue.filter((item) => !gone.has(item.id));
  base = base.filter((item) => !gone.has(item.id));
  if (!queue.length) {
    unload();
  } else if (currentGone) {
    load(resumeAt ? queue.indexOf(resumeAt) : 0, { autoplay: playing && Boolean(resumeAt) });
  } else {
    index = queue.indexOf(current);
    emit('queue');
    saveSession(true);
  }
});

// ---------------------------------------------------------------------------
// Session persistence (so the app reopens where you left off)
// ---------------------------------------------------------------------------

function saveSession(force) {
  const now = Date.now();
  if (!force && now - lastSessionSave < 5000) return;
  lastSessionSave = now;
  store.setSetting(
    'session',
    hasTrack() ? { queue: queue.map((item) => item.id), index, position: position() } : null,
  );
}

export function snapshotSession() {
  saveSession(true);
}

/** Restore the last queue, paused where playback stopped. */
export function restore() {
  applyVolume();
  const session = settings().session;
  if (!session || !Array.isArray(session.queue)) return;
  const items = [];
  let restoredIndex = 0;
  session.queue.forEach((id, i) => {
    if (!store.getTrack(id)) return;
    if (i === session.index) restoredIndex = items.length;
    items.push({ uid: nextUid++, id });
  });
  if (!items.length) return;
  base = items;
  queue = items.slice();
  load(restoredIndex, { autoplay: false, startAt: Number(session.position) || 0 });
}

// ---------------------------------------------------------------------------
// OS media controls (hardware media keys, Windows media flyout)
// ---------------------------------------------------------------------------

function updateMediaSession() {
  if (!('mediaSession' in navigator)) return;
  const track = currentTrack();
  if (!track) {
    navigator.mediaSession.metadata = null;
    navigator.mediaSession.playbackState = 'none';
    return;
  }
  navigator.mediaSession.metadata = new MediaMetadata({
    title: track.title,
    artist: track.artist,
    album: track.album,
    artwork: track.art ? [{ src: new URL(`/art/${encodeURIComponent(track.art)}`, location.href).href }] : [],
  });
  navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
}

if ('mediaSession' in navigator) {
  const handlers = {
    play,
    pause,
    previoustrack: prev,
    nexttrack: () => next(),
    seekto: (event) => seek(event.seekTime),
  };
  for (const [action, handler] of Object.entries(handlers)) {
    try {
      navigator.mediaSession.setActionHandler(action, handler);
    } catch {
      /* action not supported on this platform */
    }
  }
}
