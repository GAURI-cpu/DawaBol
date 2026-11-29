/*
 * Sheet — the bottom sheet (help, share, confirm). One open at a time; Escape or the backdrop closes it.
 * Opening a sheet stops the mic (a dialog is open), and focus goes into the sheet and back afterwards.
 *
 *   openSheet('help-sheet');  closeSheets();
 *   if (await confirmSheet({ title, text, confirmLabel, danger: true })) { ... }
 */
import { t } from '../../i18n/index.js';

let onOpen = () => {};
let returnFocus = null;
let confirmResolve = null;

// main.js passes a hook (stop the mic) once at start-up.
export function setSheetHook(fn) { onOpen = fn || onOpen; }

const sheets = () => [...document.querySelectorAll('.sheet')];

export function openSheet(id) {
  const target = document.getElementById(id);
  if (!target) return;
  returnFocus = document.activeElement;
  sheets().forEach(s => { s.hidden = s !== target; });
  document.getElementById('sheet-backdrop').hidden = false;
  onOpen();
  const focus = target.querySelector('[data-autofocus]') || target.querySelector('.sheet-close');
  if (focus) focus.focus();
}

export function closeSheets() {
  sheets().forEach(s => { s.hidden = true; });
  const bd = document.getElementById('sheet-backdrop');
  if (bd) bd.hidden = true;
  if (confirmResolve) { confirmResolve(false); confirmResolve = null; }
  if (returnFocus && returnFocus.focus && document.contains(returnFocus)) returnFocus.focus();
  returnFocus = null;
}

export const sheetOpen = () => sheets().some(s => !s.hidden);

// A yes / no question for destructive actions. Resolves true on confirm.
export function confirmSheet({ title, text, confirmLabel, danger } = {}) {
  document.getElementById('confirm-title').textContent = title || t('confirmTitle');
  document.getElementById('confirm-text').textContent = text || '';
  const yes = document.getElementById('confirm-yes');
  yes.querySelector('span').textContent = confirmLabel || t('yes');
  yes.className = 'btn btn-block ' + (danger ? 'btn-danger' : 'btn-primary');
  return new Promise(resolve => {
    if (confirmResolve) confirmResolve(false);
    openSheet('confirm-sheet');
    confirmResolve = resolve;
  });
}

// Wire the backdrop, close buttons, Escape and the confirm buttons (once).
export function setupSheets() {
  document.getElementById('sheet-backdrop').addEventListener('click', closeSheets);
  document.querySelectorAll('.sheet-close').forEach(b => b.addEventListener('click', closeSheets));
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && sheetOpen()) closeSheets(); });
  document.getElementById('confirm-yes').addEventListener('click', () => {
    const r = confirmResolve; confirmResolve = null; closeSheets(); if (r) r(true);
  });
  document.getElementById('confirm-no').addEventListener('click', closeSheets);
}
