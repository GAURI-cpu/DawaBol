/*
 * voice/typing.js — the "Type or dictate" box under the mic: typing, or a dictation tool such as Wispr Flow typing
 * into it. One tap on ⌨ (or "/" on a keyboard) puts the cursor in it; on desktop it is always shown.
 * Enter submits; dictated text (a burst, see voice/dictation.js) is submitted by itself 1.2 s after it stops.
 * Either way it goes through handleText(), the same path as the mic: reading by sound, Kaun sa?, shop stock first,
 * expiry warnings and the spoken reply.
 */
import { ui } from '../state/store.js';
import { $ } from '../ui/dom.js';
import { measureLayout } from '../ui/shell.js';
import { handleText } from './commands.js';
import { createDictation } from './dictation.js';

let dictation = null;   // set up in setupTyping()

// Desktop (a wide screen with a mouse): the box stays open under the mic.
const isDesktop = () => !!(window.matchMedia && window.matchMedia('(min-width: 1024px) and (pointer: fine)').matches);

// Show or hide the box (focus = put the cursor in it).
export function setTyping(on, focus) {
  const form = $('type-form');
  if (!form) return;
  form.hidden = !(on || ui.typeSticky);
  const kbd = $('btn-keyboard');
  if (kbd) kbd.setAttribute('aria-expanded', String(!form.hidden));
  if (!form.hidden && focus !== false) $('type-input').focus();
  measureLayout();
}

// A field that takes typing has the focus: "/" is a character there, not the shortcut.
const typingIn = el => !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable);

// The mic where the browser cannot listen (iPhone Chrome, Firefox, Samsung Internet, WhatsApp...): open the box
// and the phone keyboard (focus inside the tap, or the keyboard does not open) for the keyboard's own 🎤.
// What it types is submitted 1.2 s after it stops changing, through the same path as the mic.
export function startKeyboardDictation() {
  ui.typeSticky = true;
  setTyping(true, true);
  if (dictation) dictation.arm();
}

export function setupTyping() {
  const form = $('type-form');
  const input = $('type-input');

  // One submit for Enter, the Add button and dictation: clear the box, keep it ready for the next order.
  const submit = (text, dictated) => {
    input.value = '';
    dictation.reset();
    if (!String(text || '').trim()) return;
    if (dictated) ui.typeSticky = true;        // dictating: the box stays open for the next order
    handleText(text);
    setTyping(false, false);
    if (!form.hidden) input.focus();
  };
  dictation = createDictation({ submit: text => submit(text, true) });

  form.addEventListener('submit', e => {
    e.preventDefault();
    submit(input.value, dictation.isBurst());
  });
  input.addEventListener('input', () => dictation.input(input.value));

  const kbd = $('btn-keyboard');
  if (kbd) {
    kbd.addEventListener('pointerdown', e => e.preventDefault());   // keep focus in the input while toggling
    kbd.addEventListener('click', () => (form.hidden ? setTyping(true) : document.activeElement === input ? setTyping(false) : input.focus()));
  }
  // Tapping Add must not blur the input first (the box would close before the tap lands).
  $('type-add').addEventListener('pointerdown', e => e.preventDefault());
  input.addEventListener('blur', () => {
    setTimeout(() => {
      if (form.contains(document.activeElement) || input.value.trim()) return;
      dictation.disarm();                      // keyboard closed: back to normal typing
      setTyping(false);
    }, 150);
  });
  input.addEventListener('keydown', e => {
    if (e.key === 'Escape') { input.value = ''; dictation.reset(); dictation.disarm(); input.blur(); setTyping(false); }
  });

  // "/" anywhere (not while typing in another field) opens the box and puts the cursor in it.
  document.addEventListener('keydown', e => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || typingIn(document.activeElement)) return;
    e.preventDefault();
    setTyping(true);
  });

  if (isDesktop()) { ui.typeSticky = true; setTyping(true, false); }
}
