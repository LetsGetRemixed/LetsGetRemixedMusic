// Small modal dialogs: a text prompt and a confirmation.

import { escapeHtml } from '../util.js';

const layer = () => document.getElementById('layer');

function openModal(html, { onSubmit, initialFocus }) {
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `<form class="modal" role="dialog" aria-modal="true">${html}</form>`;
    layer().appendChild(backdrop);
    const form = backdrop.querySelector('form');
    const previousFocus = document.activeElement;

    const close = (value) => {
      document.removeEventListener('keydown', onKey, true);
      backdrop.remove();
      if (previousFocus && previousFocus.focus) previousFocus.focus();
      resolve(value);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        close(null);
      }
    };

    document.addEventListener('keydown', onKey, true);
    backdrop.addEventListener('pointerdown', (event) => {
      if (event.target === backdrop) close(null);
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const value = onSubmit(form);
      if (value !== undefined) close(value);
    });
    form.querySelector('[data-cancel]').addEventListener('click', () => close(null));

    const focusTarget = form.querySelector(initialFocus);
    if (focusTarget) {
      focusTarget.focus();
      if (focusTarget.select) focusTarget.select();
    }
  });
}

/** Resolves with the trimmed text, or null if cancelled. */
export function promptText({ title, label, value = '', placeholder = '', confirmLabel = 'Save' }) {
  return openModal(
    `<h2>${escapeHtml(title)}</h2>
     <label class="field">
       <span>${escapeHtml(label)}</span>
       <input type="text" name="value" maxlength="80" spellcheck="false" autocomplete="off"
              value="${escapeHtml(value)}" placeholder="${escapeHtml(placeholder)}" />
     </label>
     <div class="modal-actions">
       <button type="button" class="btn btn-ghost" data-cancel>Cancel</button>
       <button type="submit" class="btn btn-primary">${escapeHtml(confirmLabel)}</button>
     </div>`,
    {
      initialFocus: 'input',
      onSubmit: (form) => {
        const text = form.elements.value.value.trim();
        if (!text) {
          form.elements.value.focus();
          return undefined; // keep the dialog open until there's a name
        }
        return text;
      },
    },
  );
}

/** Resolves true when confirmed, otherwise null. */
export function confirmDialog({ title, message, confirmLabel = 'OK', danger = false }) {
  return openModal(
    `<h2>${escapeHtml(title)}</h2>
     <p class="modal-text">${escapeHtml(message)}</p>
     <div class="modal-actions">
       <button type="button" class="btn btn-ghost" data-cancel>Cancel</button>
       <button type="submit" class="btn ${danger ? 'btn-danger' : 'btn-primary'}">${escapeHtml(confirmLabel)}</button>
     </div>`,
    { initialFocus: 'button[type="submit"]', onSubmit: () => true },
  );
}
