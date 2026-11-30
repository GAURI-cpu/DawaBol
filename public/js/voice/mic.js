/*
 * voice/mic.js — the one global mic (same place and behaviour on every tab): tap to start, tap to stop
 * (or hold to talk), stops after 10 s of silence or the time limit (voice/recognition.js does the timing).
 * Space / Enter and Bluetooth remote keys toggle it on the Counter tab and the voice sheet.
 */
import * as Mic from './recognition.js';
import { getSpeechLang, t } from '../i18n/index.js';
import { pref } from '../state/prefs.js';
import { sheetActive, state, ui } from '../state/store.js';
import { showToast } from '../ui/components/index.js';
import { $ } from '../ui/dom.js';
import { handleText } from './commands.js';
import { say, showCaption, showHeard, stopSpeaking, voiceOut } from './reply.js';
import { setTyping } from './typing.js';

/* ================================================================ *
 * Microphone: tap to start, tap to stop (or hold to talk) — mic.js does the timing
 * ================================================================ */

export const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
export const micMode = () => (pref('micMode', 'tap') === 'hold' ? 'hold' : 'tap');

// Listening only after a tap (or while held); stops by itself after a silence or the time limit.
export const micCtl = SpeechRec ? Mic.createMic({
  SpeechRec,
  settings: () => ({ mode: micMode(), silenceMs: Number(pref('micSilence', '10')) * 1000, limitMs: Number(pref('micLimit', '60')) * 1000 }),
  lang: () => (getSpeechLang()),
  streamMs: 700,   // fast counter speech: each finished phrase is billed while the mic stays on
  beforeStart: () => stopSpeaking(),   // never talk over the chemist; nothing queued is said afterwards
  onLive: text => (ui.micTest ? ui.micTest.live(text) : showHeard(text)),
  onState: st => {
    state.listening = st.on;
    setMicUI(st.on, st.limitMs);
    if (st.on) { $('mic-blocked').hidden = true; voiceOut.beep('start'); }
    else { voiceOut.beep('stop'); showCaption(); }
  },
  onText: (text, alts) => (ui.micTest ? ui.micTest.final(text) : handleText(text, alts)),
  onError: code => {
    if (code === 'no-speech') return say(t('noSpeech'));
    if (code === 'not-allowed' || code === 'service-not-allowed') { $('mic-blocked').hidden = false; return; }
    if (code !== 'aborted') showToast(t('micError', { code }), 'error');
  }
}) : null;

// The listening look: pulsing ring, "Listening… tap to stop", and a thin ring counting down to the limit.
export function setMicUI(on, limitMs) {
  const mic = $('mic');
  const tap = micMode() === 'tap';
  mic.classList.toggle('listening', !!on);
  const label = on ? t(tap ? 'listeningTap' : 'listening') : t(tap ? 'tapToSpeak' : 'holdToSpeak');
  $('mic-label').textContent = label;
  mic.setAttribute('aria-label', label);
  mic.setAttribute('aria-pressed', String(!!on));
  const ring = $('mic-ring');
  if (ring) {
    ring.classList.remove('counting');
    if (on) {
      ring.style.setProperty('--limit', (limitMs || 60000) + 'ms');
      void ring.getBoundingClientRect();          // restart the countdown animation
      ring.classList.add('counting');
    }
  }
}

// Wire up the mic button and the keys, or explain why voice is not available.
export function setupMic() {
  const mic = $('mic');
  if (!micCtl || !window.isSecureContext) {
    mic.hidden = true;
    $('mic-label').hidden = true;
    $('mic-unsupported').hidden = false;
    ui.typeSticky = true;            // no mic: the typing line stays open
    setTyping(true, false);
    return;
  }
  setMicUI(false);
  mic.addEventListener('pointerdown', e => {
    if (e.button !== undefined && e.button !== 0) return;   // left button / touch only
    e.preventDefault();                                     // no text selection or focus jump
    if (micMode() === 'hold') micCtl.press();
  });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(type => mic.addEventListener(type, () => { if (micMode() === 'hold') micCtl.release(); }));
  // Tap mode: one click toggles (a tap, a screen reader, or Space / Enter on the focused mic button).
  mic.addEventListener('click', () => { if (micMode() === 'tap') micCtl.toggle(); });
  mic.addEventListener('contextmenu', e => e.preventDefault());   // no long-press menu on mobile
  mic.addEventListener('selectstart', e => e.preventDefault());

  // Space / Enter (when nothing else wants them) and Bluetooth remote keys toggle the mic on the Bill and Sheet tabs.
  const typing = el => !!el && el !== document.body && el !== mic &&
    (/^(INPUT|TEXTAREA|SELECT|BUTTON|A|SUMMARY)$/.test(el.tagName) || el.isContentEditable);
  const handleKey = phase => e => {
    if (state.view !== 'counter' && !sheetActive()) return;
    if (!Mic.isToggleKey(e)) return;
    if (!Mic.isRemoteKey(e) && typing(document.activeElement)) return;
    // Space / Enter on the focused mic button in tap mode: its own click toggles (no double toggle).
    if (micMode() === 'tap' && document.activeElement === mic && !Mic.isRemoteKey(e)) return;
    if (micCtl.key(e, phase)) e.preventDefault();
  };
  document.addEventListener('keydown', handleKey('down'));
  document.addEventListener('keyup', handleKey('up'));

  // Privacy: stop when the app goes to the background, a dialog opens or the window loses focus.
  document.addEventListener('visibilitychange', () => { if (document.hidden) micCtl.stop('hidden'); });
  window.addEventListener('blur', () => micCtl.stop('dialog'));
  ['lang-btn', 'voice-btn'].forEach(id => { const b = $(id); if (b) b.addEventListener('click', () => micCtl.stop('dialog')); });
}
