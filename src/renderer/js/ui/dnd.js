// Shared state for in-app drag and drop. HTML5 drag events can't carry live
// objects, so the thing being dragged is remembered here for the drop target.

import { plural } from '../util.js';

export const drag = {
  kind: null, // 'tracks' | 'playlist' | 'queue' | 'card'
  trackIds: [],
  indices: [],
  source: null, // the TrackList the drag started in, when kind is 'tracks'
  from: -1, // source index for 'playlist' and 'queue' drags
  key: null, // which card is being dragged, when kind is 'card'
};

export function endDrag() {
  drag.kind = null;
  drag.trackIds = [];
  drag.indices = [];
  drag.source = null;
  drag.from = -1;
  drag.key = null;
  document.body.classList.remove('dragging-tracks');
}

/** Replace the browser's default drag preview with a compact pill. */
export function setDragLabel(event, text) {
  const ghost = document.createElement('div');
  ghost.className = 'drag-ghost';
  ghost.textContent = text;
  document.body.appendChild(ghost);
  event.dataTransfer.setDragImage(ghost, 14, 18);
  // The browser snapshots the element immediately; it can go on the next tick.
  setTimeout(() => ghost.remove());
}

export function startTrackDrag(event, { trackIds, indices, source, title }) {
  drag.kind = 'tracks';
  drag.trackIds = trackIds;
  drag.indices = indices;
  drag.source = source;
  event.dataTransfer.effectAllowed = 'copyMove';
  event.dataTransfer.setData('application/x-remixed', 'tracks');
  setDragLabel(event, trackIds.length === 1 ? title : plural(trackIds.length, 'song'));
  document.body.classList.add('dragging-tracks');
}

/** True for files dragged in from outside the app (Explorer, the desktop...). */
export function isFileDrag(event) {
  return !drag.kind && Array.from(event.dataTransfer?.types || []).includes('Files');
}
