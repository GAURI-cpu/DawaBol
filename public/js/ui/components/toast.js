/*
 * Toast — short feedback near the top of the screen, and the Undo toast above the mic dock.
 *
 *   showToast('Saved', 'ok')                 type: info | ok | warn | error | private (Discreet / Silent replies)
 *   showUndo({ text, onUndo, actions })     10 s, with an Undo button (and optional extra actions)
 */
import { t } from '../../i18n/index.js';
import { el } from '../dom.js';

let toastTimer = null;
let undoTimer = null;

export function showToast(text, type) {
  const box = document.getElementById('toast');
  if (!box) return;
  box.className = 'toast' + (type && type !== 'info' ? ' toast-' + type : '');
  box.textContent = String(text == null ? '' : text);
  box.hidden = false;
  clearTimeout(toastTimer);
  // Errors and private (not spoken) messages stay longer.
  toastTimer = setTimeout(() => { box.hidden = true; }, type === 'error' || type === 'private' ? 6500 : 3500);
}

// Undo toast: { text, onUndo, actions: [{ label, onClick }], ms }. Returns a function that hides it.
export function showUndo({ text, onUndo, actions, ms } = {}) {
  const box = document.getElementById('undo-toast');
  if (!box) return () => {};
  while (box.firstChild) box.removeChild(box.firstChild);
  const hide = () => { box.hidden = true; clearTimeout(undoTimer); };
  box.appendChild(el('span', 'undo-text', text));
  const add = (label, fn) => {
    const b = el('button', 'undo-btn', label);
    b.type = 'button';
    b.addEventListener('click', () => { hide(); fn(); });
    box.appendChild(b);
  };
  if (onUndo) add(t('undo'), onUndo);
  (actions || []).forEach(a => add(a.label, a.onClick));
  box.hidden = false;
  clearTimeout(undoTimer);
  undoTimer = setTimeout(hide, ms || 10000);
  return hide;
}

export function hideUndo() {
  const box = document.getElementById('undo-toast');
  if (box) box.hidden = true;
  clearTimeout(undoTimer);
}
