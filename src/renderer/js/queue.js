// The "Queue" side panel: what's playing and what comes next. Upcoming songs
// can be dragged into a new order, removed, or clicked to jump straight to them.

import * as store from './store.js';
import * as player from './player.js';
import * as actions from './actions.js';
import { drag, endDrag, setDragLabel } from './ui/dnd.js';
import { coverHtml } from './views.js';
import { icon } from './icons.js';
import { escapeHtml } from './util.js';

const MAX_UPCOMING = 150; // keep the panel light for very long queues

const panel = document.getElementById('queue');
const body = document.getElementById('queue-body');
let frame = 0;

function itemHtml(item, queueIndex, isCurrent) {
  const track = store.getTrack(item.id);
  if (!track) return '';
  return `
    <div class="q-item${isCurrent ? ' current' : ''}" data-qi="${queueIndex}" ${isCurrent ? '' : 'draggable="true"'}>
      <div class="cover q-cover">${coverHtml(track.art, track.album)}</div>
      <div class="q-text">
        <span class="q-title">${escapeHtml(track.title)}</span>
        <span class="q-artist">${escapeHtml(track.artist)}</span>
      </div>
      ${isCurrent ? '' : `<button class="icon-btn small q-remove" data-q-act="remove" title="Remove from queue">${icon('x')}</button>`}
    </div>`;
}

function render() {
  frame = 0;
  if (panel.hidden) return;
  const queue = player.getQueue();
  const index = player.getIndex();
  if (!player.hasTrack()) {
    body.innerHTML = '<div class="q-empty">Nothing in the queue.<br />Play something and what comes next will show up here.</div>';
    return;
  }

  const upcoming = queue.slice(index + 1, index + 1 + MAX_UPCOMING);
  const hiddenCount = queue.length - index - 1 - upcoming.length;
  const scrollTop = body.scrollTop;
  body.innerHTML = `
    <div class="q-label">Now playing</div>
    ${itemHtml(queue[index], index, true)}
    <div class="q-label">Next up</div>
    ${
      upcoming.length
        ? upcoming.map((item, n) => itemHtml(item, index + 1 + n, false)).join('')
        : '<div class="q-more">Nothing queued after this song.</div>'
    }
    ${hiddenCount > 0 ? `<div class="q-more">…and ${hiddenCount.toLocaleString()} more</div>` : ''}`;
  body.scrollTop = scrollTop;
}

function scheduleRender() {
  if (!frame) frame = requestAnimationFrame(render);
}

function setOpen(open) {
  panel.hidden = !open;
  for (const button of document.querySelectorAll('[data-action="toggle-queue"]')) {
    button.classList.toggle('active', open && !button.closest('#queue'));
  }
  if (open) render();
}

function clearDropHints() {
  for (const el of body.querySelectorAll('.drop-before, .drop-after')) {
    el.classList.remove('drop-before', 'drop-after');
  }
  body.classList.remove('drop-target');
}

/** The queue position a drop at this pointer location would insert at. */
function dropTarget(event) {
  const item = event.target.closest('.q-item:not(.current)');
  if (!item) return null;
  const rect = item.getBoundingClientRect();
  const after = event.clientY > rect.top + rect.height / 2;
  return { item, after, index: Number(item.dataset.qi) + (after ? 1 : 0) };
}

export function initQueue() {
  document.addEventListener('click', (event) => {
    if (!event.target.closest('[data-action="toggle-queue"]')) return;
    const open = panel.hidden;
    store.setSetting('queueOpen', open);
    setOpen(open);
  });

  document.getElementById('queue-clear').addEventListener('click', () => player.clearUpcoming());

  body.addEventListener('click', (event) => {
    const item = event.target.closest('.q-item');
    if (!item) return;
    const queueIndex = Number(item.dataset.qi);
    if (event.target.closest('[data-q-act="remove"]')) player.removeAt(queueIndex);
    else if (!item.classList.contains('current')) player.jumpTo(queueIndex);
  });

  body.addEventListener('dragstart', (event) => {
    const item = event.target.closest('.q-item');
    if (!item) return;
    drag.kind = 'queue';
    drag.from = Number(item.dataset.qi);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/x-remixed', 'queue');
    setDragLabel(event, item.querySelector('.q-title').textContent);
  });

  body.addEventListener('dragend', () => {
    clearDropHints();
    endDrag();
  });

  body.addEventListener('dragover', (event) => {
    if (drag.kind === 'queue') {
      const target = dropTarget(event);
      clearDropHints();
      if (!target) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      target.item.classList.add(target.after ? 'drop-after' : 'drop-before');
    } else if (drag.kind === 'tracks') {
      // Songs dragged in from a list are added to the end of the queue.
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      body.classList.add('drop-target');
    }
  });

  body.addEventListener('dragleave', (event) => {
    if (!body.contains(event.relatedTarget)) clearDropHints();
  });

  body.addEventListener('drop', (event) => {
    if (drag.kind === 'queue') {
      const target = dropTarget(event);
      const from = drag.from;
      clearDropHints();
      if (!target) return;
      event.preventDefault();
      if (target.index !== from && target.index !== from + 1) player.moveInQueue(from, target.index);
    } else if (drag.kind === 'tracks') {
      event.preventDefault();
      clearDropHints();
      actions.queueWithToast('end', drag.trackIds.slice());
    }
  });

  player.on('queue', scheduleRender);
  player.on('track', scheduleRender);
  store.on('track', scheduleRender);

  setOpen(Boolean(store.state.settings.queueOpen));
}
