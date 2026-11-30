/*
 * voice/reply.js — what Pharmi says back: the caption above the mic (heard + reply) and spoken replies through voice/speech.js.
 */
import * as Voice from './speech.js';
import { getLang } from '../i18n/index.js';
import { state } from '../state/store.js';
import { showToast } from '../ui/components/index.js';
import { $ } from '../ui/dom.js';

/* ================================================================ *
 * Speaking (speechSynthesis)
 * ================================================================ */

export let ttsVoice = null;

// Prefer a Hindi (India) voice, then English (India), else the browser default.
export function pickVoice() {
  if (!window.speechSynthesis) return;
  const voices = window.speechSynthesis.getVoices() || [];
  const byLang = code => voices.find(v => (v.lang || '').replace('_', '-').toLowerCase() === code);
  ttsVoice = byLang('hi-in') || voices.find(v => /^hi/i.test(v.lang || '')) || byLang('en-in') || null;
}
if (window.speechSynthesis) {
  pickVoice();
  if (typeof window.speechSynthesis.addEventListener === 'function') {
    window.speechSynthesis.addEventListener('voiceschanged', pickVoice);
  }
}

// Every spoken reply goes through one speaker (voice.js) with three modes: Normal speaks everything,
// Discreet keeps sensitive replies on screen only (with a beep), Silent speaks nothing.
export const voiceOut = (Voice || {
  createVoice: () => ({ speak: () => ({}), clear: () => {}, beep: () => false, setMode: m => m, getMode: () => 'normal', setBeep: b => b, getBeep: () => true })
}).createVoice({
  synth: window.speechSynthesis || null,
  Utterance: window.SpeechSynthesisUtterance || null,
  AudioContext: window.AudioContext || window.webkitAudioContext || null,
  vibrate: navigator && typeof navigator.vibrate === 'function' ? ms => navigator.vibrate(ms) : null,
  storage: (() => { try { return window.localStorage; } catch (e) { return null; } })(),
  onSensitive: text => showToast(text, 'private'),
  isListening: () => state.listening,
  // "₹267.54" is read better as "267.54 rupaye".
  prepare: text => text.replace(/₹\s?([\d,]+(\.\d+)?)/g, (m, n) => n.replace(/,/g, '') + (getLang() === 'en' ? ' rupees' : ' rupaye')),
  configure: u => { if (ttsVoice) { u.voice = ttsVoice; u.lang = ttsVoice.lang; } else u.lang = 'hi-IN'; u.rate = 1.0; }
});

// Stop speaking now and drop anything waiting to be said (Next customer, Undo, Cancel, the mic turning on).
export function stopSpeaking() { voiceOut.clear(); }

// A reply part that must not be spoken in Discreet mode (expiry, udhaar, stock counts, same-salt
// suggestions, sales, rates, double-dose warnings, customer and doctor names).
export const secret = text => ({ text, sensitive: true });

// Show a reply in the caption above the mic and speak it (quiet = show only).
// input: text, or a list of parts ("text" or { text, sensitive }). sensitive: the whole text is sensitive.
export function say(input, quiet, sensitive) {
  const parts = (Array.isArray(input) ? input : [{ text: input, sensitive: !!sensitive }])
    .map(x => (typeof x === 'string' ? { text: x } : x)).filter(x => x && x.text);
  $('reply').textContent = parts.map(x => x.text).join(' ');
  showCaption();
  if (!quiet && parts.length) voiceOut.speak(parts);
}

// Show what was heard (live or final) in the caption above the mic.
export function showHeard(text) {
  const heard = $('heard');
  heard.textContent = text || '…';
  heard.dataset.filled = text ? '1' : '';
  heard.title = text || '';          // the caption shows 2 lines at most; the full text is in the tooltip
  const echo = $('counter-heard');      // the current-sale card shows what was said, on the right
  if (echo && text) echo.textContent = '“' + text + '”';
  showCaption();
}

// While listening: "Sun raha hoon…" in the caption (live words replace it), never echoed on the sale card.
export function showListening(text) {
  const heard = $('heard');
  heard.textContent = text || '…';
  heard.dataset.filled = '1';
  heard.title = '';
  showCaption();
}

// The caption bubble: visible while there is something to show, fades 6 s after the last change
// (it stays while the mic is listening).
export let captionTimer = null;
export function showCaption() {
  const cap = $('caption');
  if (!cap || !cap.classList) return;
  clearTimeout(captionTimer);
  const hasText = $('heard').dataset.filled === '1' || !!$('reply').textContent;
  if (!hasText) { cap.classList.remove('show'); cap.hidden = true; return; }
  cap.hidden = false;
  void cap.offsetWidth;                // start the fade-in from the hidden state
  cap.classList.add('show');
  if (!state.listening) captionTimer = setTimeout(hideCaption, 6000);
}
export function hideCaption() {
  const cap = $('caption');
  if (!cap || !cap.classList) return;
  cap.classList.remove('show');
  captionTimer = setTimeout(() => { if (!cap.classList.contains('show')) cap.hidden = true; }, 300);
}
