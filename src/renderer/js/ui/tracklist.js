// A virtualised list of tracks: only the rows near the viewport exist in the
// DOM, so a library of many thousands of songs scrolls as smoothly as ten.
// Handles selection (click / Ctrl / Shift / keyboard), drag-out, and optional
// drag-to-reorder.

import * as store from '../store.js';
import * as player from '../player.js';
import { icon } from '../icons.js';
import { artUrl, clamp, escapeHtml, formatTime, hueFor } from '../util.js';
import { drag, endDrag, startTrackDrag } from './dnd.js';

export const ROW_HEIGHT = 56;
const HEAD_HEIGHT = 36;
const OVERSCAN = 8;
const AUTOSCROLL_ZONE = 72;
const AUTOSCROLL_STEP = 18;

export class TrackList {
  /**
   * @param {object} options
   * @param {HTMLElement} options.mount      where the list is rendered
   * @param {HTMLElement} options.scroller   the element that scrolls
   * @param {boolean} [options.showAlbum]    show the album column (default true)
   * @param {'index'|'track'} [options.numbering]  row numbers, or album track numbers
   * @param {(index: number) => void} options.onPlay
   * @param {(indices: number[], at: object) => void} options.onMenu
   * @param {(indices: number[]) => void} [options.onDelete]
   * @param {(indices: number[], to: number) => number} [options.onReorder]
   *        enables drag-to-reorder; returns the new index of the first moved row
   */
  constructor(options) {
    this.options = options;
    this.scroller = options.scroller;
    this.ids = [];
    this.selected = new Set();
    this.anchor = -1; // where a shift-range starts
    this.cursor = -1; // the row keyboard navigation moves from
    this.rows = new Map(); // index -> element, for the rendered window only
    this.first = 0;
    this.last = 0;
    this.frame = 0;

    this.root = document.createElement('div');
    this.root.className = `tl${options.showAlbum === false ? ' no-album' : ''}`;
    this.root.innerHTML = `
      <div class="tl-head">
        <div class="c-idx">#</div>
        <div class="c-title">Title</div>
        <div class="c-album">Album</div>
        <div class="c-fav"></div>
        <div class="c-dur" title="Duration">${icon('clock')}</div>
        <div class="c-more"></div>
      </div>
      <div class="tl-body"><div class="tl-drop" hidden></div></div>`;
    this.body = this.root.querySelector('.tl-body');
    this.dropLine = this.root.querySelector('.tl-drop');
    options.mount.appendChild(this.root);

    this.onScroll = () => {
      if (this.frame) return;
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.update();
      });
    };
    this.scroller.addEventListener('scroll', this.onScroll, { passive: true });
    this.resizeObserver = new ResizeObserver(this.onScroll);
    this.resizeObserver.observe(this.scroller);

    this.body.addEventListener('click', (event) => this.handleClick(event));
    this.body.addEventListener('dblclick', (event) => this.handleDoubleClick(event));
    this.body.addEventListener('contextmenu', (event) => this.handleContextMenu(event));
    this.body.addEventListener('dragstart', (event) => this.handleDragStart(event));
    this.body.addEventListener('dragover', (event) => this.handleDragOver(event));
    this.body.addEventListener('dragleave', (event) => this.handleDragLeave(event));
    this.body.addEventListener('drop', (event) => this.handleDrop(event));
  }

  destroy() {
    cancelAnimationFrame(this.frame);
    this.scroller.removeEventListener('scroll', this.onScroll);
    this.resizeObserver.disconnect();
    this.root.remove();
  }

  // ------------------------------------------------------------------ data

  setIds(ids) {
    this.ids = ids;
    this.selected.clear();
    this.anchor = -1;
    this.cursor = -1;
    this.body.style.height = `${ids.length * ROW_HEIGHT}px`;
    this.root.classList.toggle('empty', ids.length === 0);
    this.update(true);
  }

  /** Rebuild the visible rows (favorites, metadata or playing track changed). */
  refresh() {
    this.update(true);
  }

  selectedIndices() {
    return [...this.selected].sort((a, b) => a - b);
  }

  setSelection(indices) {
    this.selected = new Set(indices);
    this.anchor = indices.length ? indices[0] : -1;
    this.cursor = this.anchor;
    this.paintSelection();
  }

  // ------------------------------------------------------------- rendering

  update(force = false) {
    const count = this.ids.length;
    const view = this.scroller.getBoundingClientRect();
    const offset = view.top - this.body.getBoundingClientRect().top;
    const first = clamp(Math.floor(offset / ROW_HEIGHT) - OVERSCAN, 0, count);
    const last = clamp(Math.ceil((offset + view.height) / ROW_HEIGHT) + OVERSCAN, 0, count);

    if (force) {
      for (const el of this.rows.values()) el.remove();
      this.rows.clear();
    } else if (first === this.first && last === this.last) {
      return;
    }
    for (const [i, el] of this.rows) {
      if (i < first || i >= last) {
        el.remove();
        this.rows.delete(i);
      }
    }
    for (let i = first; i < last; i += 1) {
      if (this.rows.has(i)) continue;
      const el = this.createRow(i);
      this.body.appendChild(el);
      this.rows.set(i, el);
    }
    this.first = first;
    this.last = last;
  }

  createRow(i) {
    const track = store.getTrack(this.ids[i]);
    const el = document.createElement('div');
    el.dataset.i = i;
    el.style.transform = `translateY(${i * ROW_HEIGHT}px)`;
    if (!track) {
      el.className = 'row';
      return el;
    }
    const classes = ['row'];
    if (this.selected.has(i)) classes.push('selected');
    if (track.id === player.currentId()) classes.push('current');
    if (track.missing) classes.push('missing');
    el.className = classes.join(' ');
    el.draggable = true;

    const favorite = store.isFavorite(track.id);
    const number = this.options.numbering === 'track' ? track.trackNo || i + 1 : i + 1;
    const art = artUrl(track.art);
    const thumb = art
      ? `<img class="thumb" src="${art}" alt="" loading="lazy" draggable="false" />`
      : `<span class="thumb ph" style="--h:${hueFor(track.album)}">${icon('music')}</span>`;

    el.innerHTML = `
      <div class="c-idx">
        <span class="num">${number}</span>
        <span class="eq"><i></i><i></i><i></i></span>
        <button class="row-play" data-row-act="play" tabindex="-1" title="Play">
          <span class="when-paused">${icon('play')}</span><span class="when-playing">${icon('pause')}</span>
        </button>
      </div>
      <div class="c-title">
        ${thumb}
        <div class="tt">
          <span class="t">${escapeHtml(track.title)}</span>
          <span class="a">${escapeHtml(track.artist)}${track.missing ? ' · file not found' : ''}</span>
        </div>
      </div>
      <div class="c-album">${escapeHtml(track.album)}</div>
      <div class="c-fav">
        <button class="icon-btn small fav${favorite ? ' on' : ''}" data-row-act="fav" tabindex="-1"
                title="${favorite ? 'Remove from Favorites' : 'Add to Favorites'}">${icon(favorite ? 'heart-fill' : 'heart')}</button>
      </div>
      <div class="c-dur">${track.duration ? formatTime(track.duration) : '–:––'}</div>
      <div class="c-more">
        <button class="icon-btn small" data-row-act="more" tabindex="-1" title="More">${icon('more')}</button>
      </div>`;
    return el;
  }

  paintSelection() {
    for (const [i, el] of this.rows) el.classList.toggle('selected', this.selected.has(i));
  }

  /** Bring a row into view, allowing for the sticky column header. */
  scrollToIndex(i) {
    const view = this.scroller.getBoundingClientRect();
    const top = this.body.getBoundingClientRect().top - view.top + i * ROW_HEIGHT;
    if (top < HEAD_HEIGHT) this.scroller.scrollTop += top - HEAD_HEIGHT;
    else if (top + ROW_HEIGHT > view.height) this.scroller.scrollTop += top + ROW_HEIGHT - view.height;
  }

  // ------------------------------------------------------------- selection

  rowIndex(event) {
    const row = event.target.closest('.row');
    return row && this.body.contains(row) ? Number(row.dataset.i) : -1;
  }

  selectRange(from, to, additive) {
    if (!additive) this.selected.clear();
    const [low, high] = from < to ? [from, to] : [to, from];
    for (let i = low; i <= high; i += 1) this.selected.add(i);
  }

  handleClick(event) {
    const i = this.rowIndex(event);
    if (i < 0) return;
    const action = event.target.closest('[data-row-act]');
    if (action) {
      const kind = action.dataset.rowAct;
      if (kind === 'play') {
        if (this.ids[i] === player.currentId()) player.toggle();
        else this.options.onPlay(i);
      } else if (kind === 'fav') {
        store.toggleFavorite(this.ids[i]);
      } else if (kind === 'more') {
        if (!this.selected.has(i)) this.setSelection([i]);
        this.options.onMenu(this.selectedIndices(), { anchor: action });
      }
      return;
    }

    if (event.shiftKey && this.anchor >= 0) {
      this.selectRange(this.anchor, i, event.ctrlKey || event.metaKey);
    } else if (event.ctrlKey || event.metaKey) {
      if (this.selected.has(i)) this.selected.delete(i);
      else this.selected.add(i);
      this.anchor = i;
    } else {
      this.selected = new Set([i]);
      this.anchor = i;
    }
    this.cursor = i;
    this.paintSelection();
  }

  handleDoubleClick(event) {
    const i = this.rowIndex(event);
    if (i < 0 || event.target.closest('[data-row-act]')) return;
    this.options.onPlay(i);
  }

  handleContextMenu(event) {
    const i = this.rowIndex(event);
    if (i < 0) return;
    event.preventDefault();
    if (!this.selected.has(i)) this.setSelection([i]);
    this.options.onMenu(this.selectedIndices(), { x: event.clientX, y: event.clientY });
  }

  /** Keyboard handling, called by the app when no text field has focus. */
  handleKey(event) {
    const count = this.ids.length;
    if (!count) return false;
    const mod = event.ctrlKey || event.metaKey;

    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !mod) {
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const target = this.cursor < 0 ? (step > 0 ? 0 : count - 1) : clamp(this.cursor + step, 0, count - 1);
      if (event.shiftKey && this.anchor >= 0) {
        this.selectRange(this.anchor, target, false);
      } else {
        this.selected = new Set([target]);
        this.anchor = target;
      }
      this.cursor = target;
      this.scrollToIndex(target);
      this.update();
      this.paintSelection();
      return true;
    }
    if (event.key === 'a' && mod) {
      this.selectRange(0, count - 1, false);
      this.anchor = 0;
      this.paintSelection();
      return true;
    }
    if (!this.selected.size) return false;
    if (event.key === 'Enter') {
      this.options.onPlay(this.selected.has(this.cursor) ? this.cursor : this.selectedIndices()[0]);
      return true;
    }
    if (event.key === 'Delete' && this.options.onDelete) {
      this.options.onDelete(this.selectedIndices());
      return true;
    }
    if (event.key === 'Escape') {
      this.setSelection([]);
      return true;
    }
    return false;
  }

  // --------------------------------------------------------- drag and drop

  handleDragStart(event) {
    const i = this.rowIndex(event);
    if (i < 0) return;
    if (!this.selected.has(i)) this.setSelection([i]);
    const indices = this.selectedIndices();
    const track = store.getTrack(this.ids[i]);
    startTrackDrag(event, {
      trackIds: indices.map((index) => this.ids[index]),
      indices,
      source: this,
      title: track ? track.title : '',
    });
    // Virtualisation may remove this row mid-drag, so listen on the row itself.
    event.target.addEventListener(
      'dragend',
      () => {
        this.dropLine.hidden = true;
        endDrag();
      },
      { once: true },
    );
  }

  canReorder() {
    return Boolean(this.options.onReorder) && drag.kind === 'tracks' && drag.source === this;
  }

  handleDragOver(event) {
    if (!this.canReorder()) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';

    const view = this.scroller.getBoundingClientRect();
    if (event.clientY < view.top + AUTOSCROLL_ZONE) this.scroller.scrollTop -= AUTOSCROLL_STEP;
    else if (event.clientY > view.bottom - AUTOSCROLL_ZONE) this.scroller.scrollTop += AUTOSCROLL_STEP;

    const to = this.dropIndex(event);
    this.dropLine.hidden = false;
    this.dropLine.style.transform = `translateY(${to * ROW_HEIGHT - 1}px)`;
  }

  dropIndex(event) {
    const top = this.body.getBoundingClientRect().top;
    return clamp(Math.round((event.clientY - top) / ROW_HEIGHT), 0, this.ids.length);
  }

  handleDragLeave(event) {
    if (!this.body.contains(event.relatedTarget)) this.dropLine.hidden = true;
  }

  handleDrop(event) {
    if (!this.canReorder()) return;
    event.preventDefault();
    this.dropLine.hidden = true;
    const indices = drag.indices.slice();
    const to = this.dropIndex(event);
    endDrag();
    // Dropping a block back onto itself is a no-op.
    const contiguous = indices.every((value, n) => n === 0 || value === indices[n - 1] + 1);
    if (contiguous && to >= indices[0] && to <= indices[indices.length - 1] + 1) return;
    const start = this.options.onReorder(indices, to);
    this.setSelection(indices.map((_, n) => start + n));
  }
}
