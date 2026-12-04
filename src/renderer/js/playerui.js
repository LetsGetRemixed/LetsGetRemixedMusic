// Transport controls. The player bar and the mini player share one set of
// handlers: buttons declare data-action, labels data-bind, sliders data-slider,
// and everything here updates every matching element at once.

import * as store from './store.js';
import * as player from './player.js';
import { navigate } from './router.js';
import { setIcon } from './icons.js';
import { closeMenu } from './ui/menu.js';
import { toast } from './ui/toast.js';
import { coverHtml } from './views.js';
import { clamp, formatTime, nextFrame, sleep } from './util.js';

const api = window.api;
const all = (selector) => [...document.querySelectorAll(selector)];
const content = document.getElementById('content');

let els = null;
let scrubbing = false; // true while the user is dragging a seek slider
let miniMode = false;
let shownArt = null;
let savedScroll = 0;

function setSlider(slider, value, max) {
  slider.value = value;
  slider.style.setProperty('--p', `${max ? (value / max) * 100 : 0}%`);
}

// ---------------------------------------------------------------------------
// Painting
// ---------------------------------------------------------------------------

function paintTrack() {
  const track = player.currentTrack();
  document.body.classList.toggle('has-track', Boolean(track));
  for (const el of els.title) el.textContent = track ? track.title : 'Nothing playing';
  for (const el of els.artist) el.textContent = track ? track.artist : 'Pick a song to get started';
  // Only touch the artwork when it actually changes, so it doesn't flicker.
  const artKey = track ? `${track.art}|${track.album}` : '';
  if (artKey !== shownArt) {
    shownArt = artKey;
    for (const el of els.art) el.innerHTML = coverHtml(track && track.art, track ? track.album : 'remixed');
  }
  document.title = track ? `${track.title} · ${track.artist}` : 'Remixed';
  paintFavorite();
  paintTime();
}

function paintFavorite() {
  const id = player.currentId();
  const on = Boolean(id) && store.isFavorite(id);
  for (const button of els.favorite) {
    button.classList.toggle('on', on);
    button.title = on ? 'Remove from Favorites' : 'Add to Favorites';
    setIcon(button, on ? 'heart-fill' : 'heart');
  }
}

function paintState() {
  const playing = player.isPlaying();
  document.body.classList.toggle('is-playing', playing);
  for (const button of els.play) {
    setIcon(button, playing ? 'pause' : 'play');
    button.title = playing ? 'Pause (Space)' : 'Play (Space)';
  }
}

function paintTime() {
  const total = player.duration();
  const now = Math.min(player.position(), total || Infinity);
  for (const el of els.duration) el.textContent = formatTime(total);
  if (scrubbing) return;
  for (const el of els.time) el.textContent = formatTime(now);
  for (const slider of els.seek) setSlider(slider, total ? Math.round((now / total) * 1000) : 0, 1000);
}

function paintModes() {
  const { shuffle, repeat } = store.state.settings;
  for (const button of els.shuffle) {
    button.classList.toggle('active', shuffle);
    button.title = shuffle ? 'Shuffle is on' : 'Shuffle';
  }
  for (const button of els.repeat) {
    button.classList.toggle('active', repeat !== 'off');
    setIcon(button, repeat === 'one' ? 'repeat-one' : 'repeat');
    button.title = { off: 'Repeat', all: 'Repeating all', one: 'Repeating this song' }[repeat];
  }
}

function paintVolume() {
  const { volume, muted } = store.state.settings;
  const shown = muted ? 0 : volume;
  for (const slider of els.volume) setSlider(slider, Math.round(shown * 100), 100);
  for (const button of els.mute) {
    setIcon(button, shown === 0 ? 'volume-x' : shown < 0.5 ? 'volume-1' : 'volume-2');
    button.title = muted ? 'Unmute (M)' : 'Mute (M)';
  }
}

function paintPin() {
  for (const button of els.pin) {
    button.classList.toggle('active', store.state.miniOnTop);
    button.title = store.state.miniOnTop ? 'Always on top: on' : 'Always on top: off';
  }
}

// ---------------------------------------------------------------------------
// Mini player
// ---------------------------------------------------------------------------

export const isMini = () => miniMode;

/**
 * Switch between the full app and the mini player. The main process hides the
 * window while it changes size, and shows it again once we've drawn the layout.
 */
export async function setMini(on) {
  if (miniMode === on) return;
  miniMode = on;
  closeMenu();
  if (on) savedScroll = content.scrollTop; // hidden elements forget their scroll position
  await api.win.setMode(on ? 'mini' : 'main');
  document.body.classList.toggle('mini', on);
  if (!on) content.scrollTop = savedScroll;
  await Promise.race([nextFrame().then(nextFrame), sleep(150)]);
  api.win.reveal();
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

/** Play/pause - or, with nothing queued yet, start playing the whole library. */
export function togglePlay() {
  if (player.hasTrack()) {
    player.toggle();
  } else if (store.state.tracks.size) {
    player.playList(store.songIds(), 0);
  } else {
    toast('Add some music to get started');
  }
}

const ACTIONS = {
  'toggle-play': togglePlay,
  next: () => player.next(),
  prev: () => player.prev(),
  shuffle: () => player.toggleShuffle(),
  repeat: () => player.cycleRepeat(),
  mute: () => player.toggleMute(),
  'fav-current': () => {
    const id = player.currentId();
    if (id) store.toggleFavorite(id);
  },
  'goto-album': () => {
    const track = player.currentTrack();
    if (track) navigate({ name: 'album', id: store.albumKey(track) });
  },
  mini: () => setMini(true),
  expand: () => setMini(false),
  pin: () => {
    store.state.miniOnTop = !store.state.miniOnTop;
    api.win.setMiniOnTop(store.state.miniOnTop);
    paintPin();
  },
};

export function initPlayerUi() {
  els = {
    title: all('[data-bind="title"]'),
    artist: all('[data-bind="artist"]'),
    art: all('[data-bind="art"]'),
    time: all('[data-bind="time"]'),
    duration: all('[data-bind="duration"]'),
    seek: all('[data-slider="seek"]'),
    volume: all('[data-slider="volume"]'),
    play: all('[data-action="toggle-play"]'),
    shuffle: all('[data-action="shuffle"]'),
    repeat: all('[data-action="repeat"]'),
    mute: all('[data-action="mute"]'),
    favorite: all('[data-action="fav-current"]'),
    pin: all('[data-action="pin"]'),
  };

  document.addEventListener('click', (event) => {
    const el = event.target.closest('[data-action]');
    const action = el && ACTIONS[el.dataset.action];
    if (action) action(el);
  });

  for (const slider of els.seek) {
    // 'input' fires continuously while dragging; 'change' once on release.
    slider.addEventListener('input', () => {
      scrubbing = true;
      const preview = (slider.value / 1000) * player.duration();
      for (const other of els.seek) setSlider(other, Number(slider.value), 1000);
      for (const el of els.time) el.textContent = formatTime(preview);
    });
    slider.addEventListener('change', () => {
      scrubbing = false;
      player.seek((slider.value / 1000) * player.duration());
    });
    // Safety net in case a drag ends without a change event.
    slider.addEventListener('blur', () => {
      scrubbing = false;
    });
  }

  for (const slider of els.volume) {
    slider.addEventListener('input', () => player.setVolume(slider.value / 100));
    slider.parentElement.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        player.setVolume(clamp(store.state.settings.volume + (event.deltaY < 0 ? 0.05 : -0.05), 0, 1));
      },
      { passive: false },
    );
  }

  player.on('track', paintTrack);
  player.on('state', paintState);
  player.on('time', paintTime);
  player.on('modes', paintModes);
  player.on('volume', paintVolume);
  player.on('error', (track) => toast(`Couldn't play “${track.title}” - the file is missing or unsupported`));
  store.on('favorites', paintFavorite);
  store.on('track', (id) => {
    if (id === player.currentId()) paintTrack();
  });

  paintTrack();
  paintState();
  paintModes();
  paintVolume();
  paintPin();
}
