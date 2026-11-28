/*
 * mic.js — when Pharmi listens. Tap the mic to start, tap again to stop (or hold to talk, a setting).
 *
 * Privacy first: it listens only after a tap (or while held), never continuously, and stops by itself
 *   - after a silence (default 10 s after the last recognised speech; setting 5 / 10 / 15 s),
 *   - after a hard limit (default 60 s on; setting 30 / 60 / 90 s),
 *   - when the browser ends the session on its own (it is NOT restarted),
 *   - when the app goes to the background or a dialog opens (the app calls stop()).
 * When it stops, everything heard is handed to onText() exactly once.
 *
 * Works in the browser (window.PharmiMic) and in Node (require('./public/mic.js')) for tests with a fake
 * SpeechRecognition and fake timers. No dependencies.
 *
 *   const mic = PharmiMic.createMic({ SpeechRec, now, setTimeout, clearTimeout, settings: () => ({ mode, silenceMs, limitMs }),
 *     lang: () => 'hi-IN', onText(text), onLive(text), onState({ on, reason, limitMs }), onError(code), beforeStart() });
 *   mic.toggle(); mic.press(); mic.release(); mic.stop('hidden'); mic.key(event, 'down' | 'up');
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.PharmiMic = api;
  else if (root) root.PharmiMic = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULTS = { mode: 'tap', silenceMs: 10000, limitMs: 60000 };
  const SILENCE_CHOICES = [5000, 10000, 15000];
  const LIMIT_CHOICES = [30000, 60000, 90000];

  // Keys that toggle the mic: Space / Enter on the keyboard, and what Bluetooth remotes and
  // selfie buttons usually send (volume up, play/pause).
  const TOGGLE_KEYS = new Set([' ', 'Spacebar', 'Enter', 'AudioVolumeUp', 'VolumeUp', 'MediaPlayPause', 'MediaPlay']);
  const TOGGLE_CODES = new Set(['Space', 'Enter', 'NumpadEnter', 'AudioVolumeUp', 'VolumeUp', 'MediaPlayPause']);
  function isToggleKey(e) { return !!e && (TOGGLE_KEYS.has(e.key) || TOGGLE_CODES.has(e.code)); }
  // Remote keys work anywhere; Space / Enter only when nothing that takes typing or clicks has focus.
  function isRemoteKey(e) { return !!e && /^(AudioVolumeUp|VolumeUp|MediaPlayPause|MediaPlay)$/.test(e.key || e.code || ''); }

  function createMic(env) {
    env = env || {};
    const now = env.now || (() => Date.now());
    const setT = env.setTimeout || ((f, ms) => setTimeout(f, ms));
    const clearT = env.clearTimeout || (id => clearTimeout(id));
    const settings = () => Object.assign({}, DEFAULTS, env.settings ? env.settings() : {});

    let rec = null;          // the running SpeechRecognition
    let on = false;
    let session = null;      // { finals, interim, error, delivered, startedAt, lastSpeechAt, reason }
    let silenceTimer = null, limitTimer = null;

    const textOf = s => (s.finals.join(' ') + s.interim).trim();
    function clearTimers() { clearT(silenceTimer); clearT(limitTimer); silenceTimer = limitTimer = null; }

    // Hand the text to the app once per session (on stop, or when the browser ends it).
    function deliver(s) {
      if (!s || s.delivered) return;
      s.delivered = true;
      if (s.error && s.error !== 'aborted') { if (env.onError) env.onError(s.error); return; }
      const text = textOf(s);
      if (text && env.onText) env.onText(text);
      else if (!text && env.onError && s.reason !== 'cancel') env.onError('no-speech');
    }

    function armSilence(s) {
      clearT(silenceTimer);
      silenceTimer = setT(() => { if (on && session === s) stop('silence'); }, settings().silenceMs);
    }

    function start() {
      if (on || !env.SpeechRec) return false;
      if (env.beforeStart) env.beforeStart();
      const s = { finals: [], interim: '', error: null, delivered: false, startedAt: now(), lastSpeechAt: now(), reason: '' };
      const r = new env.SpeechRec();
      r.lang = env.lang ? env.lang() : 'hi-IN';
      r.continuous = true;
      r.interimResults = true;
      r.maxAlternatives = 1;
      r.onresult = e => {
        s.finals = [];
        s.interim = '';
        for (let i = 0; i < e.results.length; i++) {
          const res = e.results[i];
          const piece = String(res[0].transcript || '').trim();
          if (!res.isFinal) { s.interim += ' ' + piece; continue; }
          // Some Android builds repeat earlier text in each new final result: keep the longer one.
          const last = s.finals[s.finals.length - 1];
          if (last && piece.toLowerCase().startsWith(last.toLowerCase())) s.finals[s.finals.length - 1] = piece;
          else if (piece) s.finals.push(piece);
        }
        s.lastSpeechAt = now();
        if (on && session === s) armSilence(s);   // silence is counted from the last recognised speech
        if (env.onLive) env.onLive(textOf(s));
      };
      r.onerror = e => { s.error = e && e.error; };
      r.onend = () => {
        if (session === s && on) {
          // The browser stopped by itself (silence, ~60 s, network): an automatic stop, never a restart.
          on = false;
          s.reason = s.reason || 'ended';
          clearTimers();
          if (env.onState) env.onState({ on: false, reason: s.reason });
        }
        if (session === s) { rec = null; session = null; }
        deliver(s);
      };
      try { r.start(); }
      catch (err) { if (env.onError) env.onError(err && err.message ? err.message : 'start'); return false; }
      rec = r;
      session = s;
      on = true;
      armSilence(s);
      const limitMs = settings().limitMs;
      limitTimer = setT(() => { if (on && session === s) stop('limit'); }, limitMs);
      if (env.onState) env.onState({ on: true, reason: 'start', limitMs });
      return true;
    }

    // Stop listening. reason: "tap" | "release" | "silence" | "limit" | "hidden" | "dialog" | "cancel".
    // The text arrives through onend (the browser finishes the last words first).
    function stop(reason) {
      if (!on) return false;
      on = false;
      clearTimers();
      const s = session;
      if (s) s.reason = reason || 'tap';
      if (env.onState) env.onState({ on: false, reason: reason || 'tap' });
      try { if (rec) rec.stop(); } catch (e) { /* already stopped */ }
      return true;
    }

    const toggle = () => (on ? stop('tap') : start());

    // Hold-to-talk mode: press starts, release stops. In tap mode a press toggles and release does nothing.
    function press() { return settings().mode === 'hold' ? start() : toggle(); }
    function release() { return settings().mode === 'hold' ? stop('release') : false; }

    // Keyboard / Bluetooth remote. phase "down" or "up". Returns true when the key was used.
    function key(e, phase) {
      if (!isToggleKey(e)) return false;
      if (settings().mode === 'hold') {
        if (phase === 'down' && !e.repeat) start();
        else if (phase === 'up') stop('release');
        return true;
      }
      if (phase === 'down' && !e.repeat) toggle();
      return true;
    }

    return { start, stop, toggle, press, release, key, isOn: () => on, settings };
  }

  return { createMic, isToggleKey, isRemoteKey, DEFAULTS, SILENCE_CHOICES, LIMIT_CHOICES };
});
