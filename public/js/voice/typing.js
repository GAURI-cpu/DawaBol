/*
 * voice/typing.js — typing instead of speaking: the one-line input above the mic (always open when there is no mic).
 */
import { ui } from '../state/store.js';
import { $ } from '../ui/dom.js';
import { measureLayout } from '../ui/shell.js';
import { handleText } from './commands.js';

/* ================================================================ *
 * Typing fallback: the keyboard button next to the mic opens a one-line input
 * ================================================================ */

// Show or hide the typing line above the dock (focus = put the cursor in it).
export function setTyping(on, focus) {
  const form = $('type-form');
  if (!form) return;
  form.hidden = !(on || ui.typeSticky);
  const kbd = $('btn-keyboard');
  if (kbd) kbd.setAttribute('aria-expanded', String(!form.hidden));
  if (!form.hidden && focus !== false) $('type-input').focus();
  measureLayout();
}

export function setupTyping() {
  const form = $('type-form');
  const input = $('type-input');
  // Enter or the Add button (the form submit covers both); the line hides again after adding.
  form.addEventListener('submit', e => {
    e.preventDefault();
    const text = input.value;
    input.value = '';
    handleText(text);
    setTyping(false);
    if (!form.hidden) input.focus();
  });
  const kbd = $('btn-keyboard');
  if (kbd) {
    kbd.addEventListener('pointerdown', e => e.preventDefault());   // keep focus in the input while toggling
    kbd.addEventListener('click', () => setTyping(form.hidden));
  }
  // Tapping Add must not blur the input first (the line would close before the tap lands).
  $('type-add').addEventListener('pointerdown', e => e.preventDefault());
  input.addEventListener('blur', () => {
    setTimeout(() => { if (!form.contains(document.activeElement) && !input.value.trim()) setTyping(false); }, 150);
  });
  input.addEventListener('keydown', e => { if (e.key === 'Escape') { input.value = ''; input.blur(); setTyping(false); } });
}
