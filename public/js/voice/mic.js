/*
 * voice/mic.js — the one global mic (same place and behaviour on every tab): tap to start, tap to stop
 * (or hold to talk), stops after 10 s of silence or the time limit (voice/recognition.js does the timing).
 * Space / Enter and Bluetooth remote keys toggle it on the Counter tab and the voice sheet.
 *
 * Phones: Android Chrome and iPhone Safari listen in short runs that restart while the mic is on. Where the browser
 * cannot listen (iPhone Chrome, Firefox, Samsung Internet, WhatsApp / Instagram in-app browsers), or after it
 * failed twice, the mic opens the "Type or dictate" box and the phone keyboard instead: the keyboard's own 🎤
 * types the order, which is submitted by itself (voice/typing.js + voice/dictation.js).
 * recognition.start() and the keyboard focus both run synchronously inside the tap, or phones block them.
 */
import * as Mic from './recognition.js';
import { debugLog, setupDebugPanel } from './debug.js';
import { detectVoiceSupport } from './support.js';
import { getSpeechLang, t } from '../i18n/index.js';
import { pref } from '../state/prefs.js';
import { sheetActive, state, ui } from '../state/store.js';
import { showToast } from '../ui/components/index.js';
import { $ } from '../ui/dom.js';
import { handleText } from './commands.js';
import { say, showCaption, showHeard, showListening, stopSpeaking, voiceOut } from './reply.js';
import { setTyping, startKeyboardDictation } from './typing.js';

/* ================================================================ *
 * Microphone: tap to start, tap to stop (or hold to talk) — recognition.js does the timing
 * ================================================================ */

export const support = detectVoiceSupport(window);
export const SpeechRec = support.SpeechRec;
export const micMode = () => (pref('micMode', 'tap') === 'hold' ? 'hold' : 'tap');
// 'speech' (the built-in mic) or 'keyboard' (the mic opens the phone keyboard's dictation).
let voicePath = support.mode;

// What each recognizer error means for the chemist: every code gets a visible message (toast + caption).
export function errorMessage(code) {
  if (code === 'not-allowed') return t('micErrNotAllowed');
  if (code === 'service-not-allowed') return support.ios ? t('micErrDictationOff') : t('micErrServiceBlocked');
  if (code === 'no-speech') return t('micErrNoSpeech');
  if (code === 'network') return t('micErrNetwork');
  if (code === 'audio-capture') return t('micErrNoMic');
  if (code === 'aborted') return t('micErrAborted');
  return t('micError', { code });
}

// Listening only after a tap (or while held); stops by itself after a silence or the time limit.
export const micCtl = SpeechRec ? Mic.createMic({
  SpeechRec,
  mobile: support.mobile,
  settings: () => ({ mode: micMode(), silenceMs: Number(pref('micSilence', '10')) * 1000, limitMs: Number(pref('micLimit', '60')) * 1000 }),
  lang: () => (getSpeechLang()),
  streamMs: 700,   // fast counter speech: each finished phrase is billed while the mic stays on
  beforeStart: () => stopSpeaking(),   // never talk over the chemist; nothing queued is said afterwards
  onEvent: (name, detail) => debugLog('sr ' + name, detail),
  onLive: text => (ui.micTest ? ui.micTest.live(text) : text ? showHeard(text) : showListening(t('listening'))),
  onState: st => {
    state.listening = st.on;
    setMicUI(st.on, st.limitMs);
    // (No start beep on phones: playing a sound while the recognizer opens the mic can make it give up.)
    if (st.on) { $('mic-blocked').hidden = true; if (!support.mobile) voiceOut.beep('start'); showListening(t('listening')); }
    else { voiceOut.beep('stop'); showCaption(); }
  },
  onText: (text, alts) => (ui.micTest ? ui.micTest.final(text) : handleText(text, alts)),
  // One short line for a real problem; nothing heard / aborted just stops quietly.
  onError: code => {
    debugLog('error shown', code);
    if (code === 'no-speech' || code === 'aborted') { showCaption(); return; }
    showToast(errorMessage(code), 'error');
  },
  // Failures are only logged: on Android the built-in mic stays the path (the next tap starts a new recognizer).
  onUnavailable: reason => debugLog('failures', 'twice in a row (' + reason + ')')
}) : null;

// The mic tapped where the browser cannot listen: the box + phone keyboard, and how to speak into it.
function keyboardDictation() {
  startKeyboardDictation();                 // synchronous focus: the keyboard opens
  debugLog('keyboard dictation', 'box focused: ' + (document.activeElement && document.activeElement.id));
  showListening(t('kbdMicHint'));
  say(t('kbdMicHint'), true);
}

// The listening look: pulsing ring, "Sun raha hoon… tap to stop", and a thin ring counting down to the limit.
export function setMicUI(on, limitMs) {
  const mic = $('mic');
  const tap = micMode() === 'tap';
  mic.classList.toggle('listening', !!on);
  const label = voicePath === 'keyboard' ? t('kbdMicLabel') : on ? t(tap ? 'listeningTap' : 'listening') : t(tap ? 'tapToSpeak' : 'holdToSpeak');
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

// Wire up the mic button and the keys. Without built-in speech the mic still shows: it opens keyboard dictation.
export function setupMic() {
  const mic = $('mic');
  setupDebugPanel({ support, lang: getSpeechLang, path: () => (micCtl ? voicePath : 'keyboard (no built-in speech here)') });
  debugLog('path', voicePath + (support.ios ? ' (iOS: the keyboard 🎤 is used)' : ''));
  // WhatsApp / Instagram in-app browser: "For voice, open in Chrome/Safari." (closable)
  const banner = $('inapp-banner');
  if (banner && support.inApp) {
    banner.hidden = false;
    const close = $('inapp-close');
    if (close) close.addEventListener('click', () => { banner.hidden = true; });
  }
  if (!micCtl) voicePath = 'keyboard';
  setMicUI(false);
  const useKeyboard = () => voicePath === 'keyboard' || !micCtl;

  mic.addEventListener('pointerdown', e => {
    debugLog('tap', 'pointerdown ' + (e.pointerType || ''));
    if (e.button !== undefined && e.button !== 0) return;   // left button / touch only
    e.preventDefault();                                     // no text selection or focus jump
    if (!useKeyboard() && micMode() === 'hold') micCtl.press();
  });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(type => mic.addEventListener(type, e => {
    if (type !== 'pointerleave') debugLog('tap', type + ' ' + (e.pointerType || ''));
    if (!useKeyboard() && micMode() === 'hold') micCtl.release();
  }));
  // Tap mode: one click toggles — synchronously, straight into recognition.start() (phones need the tap's gesture).
  // A tap on a touch screen ends in this click too (pointerdown's preventDefault does not stop it).
  mic.addEventListener('click', () => {
    debugLog('tap', 'click -> ' + (useKeyboard() ? 'keyboard dictation' : micMode() === 'tap' ? (micCtl.isOn() ? 'stop' : 'start') : 'hold mode'));
    if (useKeyboard()) { keyboardDictation(); setMicUI(false); return; }
    if (micMode() === 'tap') micCtl.toggle();   // synchronous: toggle() -> start() -> recognition.start(), no await
  });
  mic.addEventListener('contextmenu', e => e.preventDefault());   // no long-press menu on mobile
  mic.addEventListener('selectstart', e => e.preventDefault());

  if (!micCtl) { setTyping(false, false); return; }

  // Space / Enter (when nothing else wants them) and Bluetooth remote keys toggle the mic on the Bill and Sheet tabs.
  const typing = el => !!el && el !== document.body && el !== mic &&
    (/^(INPUT|TEXTAREA|SELECT|BUTTON|A|SUMMARY)$/.test(el.tagName) || el.isContentEditable);
  const handleKey = phase => e => {
    if (state.view !== 'counter' && !sheetActive()) return;
    if (!Mic.isToggleKey(e)) return;
    if (!Mic.isRemoteKey(e) && typing(document.activeElement)) return;
    // Space / Enter on the focused mic button in tap mode: its own click toggles (no double toggle).
    if (micMode() === 'tap' && document.activeElement === mic && !Mic.isRemoteKey(e)) return;
    if (useKeyboard()) return;
    if (micCtl.key(e, phase)) e.preventDefault();
  };
  document.addEventListener('keydown', handleKey('down'));
  document.addEventListener('keyup', handleKey('up'));

  // A tab tapped: release the mic (abort, handlers removed); the next tap on the mic starts a new recognizer.
  document.addEventListener('pharmi:tab', () => { if (micCtl.isOn()) micCtl.reset('tab'); });

  // Privacy: stop when the app goes to the background, a dialog opens or the window loses focus.
  document.addEventListener('visibilitychange', () => { if (document.hidden) micCtl.stop('hidden'); });
  // (Phones blur the window when the permission prompt opens: only desktop stops on blur.)
  if (!support.mobile) window.addEventListener('blur', () => micCtl.stop('dialog'));
  ['lang-btn', 'voice-btn'].forEach(id => { const b = $(id); if (b) b.addEventListener('click', () => micCtl.stop('dialog')); });
}
