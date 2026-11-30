/*
 * voice/reply.js — what Pharmi says back: the caption above the mic (heard + reply) and spoken replies through voice/speech.js.
 */
import * as Voice from './speech.js';
import { speechFor } from './replyText.js';
import { getLang } from '../i18n/index.js';
import { transliterate } from '../parser/index.js';
import { state } from '../state/store.js';
import { showToast } from '../ui/components/index.js';
import { $ } from '../ui/dom.js';

/* ================================================================ *
 * Speaking (speechSynthesis)
 * ================================================================ */

export let hiVoice = null;   // a real Hindi voice (Google हिन्दी, Lekha ...), or null when the device has none
export let enVoice = null;   // English (India) first, else any English voice

// The device's voices: Hindi only when it really is Hindi (lang hi-IN / hi); English (India) for English,
// Hinglish, and Hindi on a device without a Hindi voice (Hinglish words read by a voice that can read them).
export function pickVoice() {
  if (!window.speechSynthesis) return;
  const voices = window.speechSynthesis.getVoices() || [];
  const code = v => (v.lang || '').replace('_', '-').toLowerCase();
  const hindi = voices.filter(v => code(v) === 'hi-in' || /^hi(-|$)/.test(code(v)));
  hiVoice = hindi.find(v => /google/i.test(v.name)) || hindi.find(v => /lekha/i.test(v.name)) || hindi[0] || null;
  enVoice = voices.find(v => code(v) === 'en-in' && /google/i.test(v.name)) || voices.find(v => code(v) === 'en-in') ||
    voices.find(v => /^en(-|$)/.test(code(v))) || null;
}
// The voice and language a reply is spoken with right now.
function voiceFor() {
  if (getLang() === 'hi' && hiVoice) return { voice: hiVoice, lang: 'hi-IN' };
  return { voice: enVoice, lang: enVoice ? enVoice.lang : 'en-IN' };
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
  // (say() below already made each part speakable: Devanagari for a Hindi voice, Latin otherwise.)
  configure: u => { const v = voiceFor(); if (v.voice) u.voice = v.voice; u.lang = v.lang; u.rate = 1.0; }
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
  if (!quiet && parts.length) voiceOut.speak(parts.map(spoken));
}

// How one reply part is said: hi with a Hindi voice -> Devanagari (brands too: Dolo -> डोलो, Pan-D -> पैन डी);
// hi without one -> its Hinglish twin (or a transliteration) for the English (India) voice; form words dropped.
function spoken(part) {
  const lang = getLang();
  const hasHindi = !!hiVoice;
  // A part that brings its own speech ("₹267" said "दो सौ सड़सठ"): Latin for a voice that cannot read Devanagari.
  const base = part.speech ? (lang === 'hi' && !hasHindi ? transliterate(part.speech) : part.speech) : part.text;
  const said = speechFor(base, lang, hasHindi, transliterate, part.speech ? null : part.hinglish);
  return Object.assign({}, part, { speech: said.text });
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
