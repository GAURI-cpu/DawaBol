/*
 * voice/recognition.js — when Pharmi listens. Tap the mic to start, tap again to stop (or hold to talk, a setting).
 *
 * Privacy first: it listens only after a tap (or while held), never continuously, and stops by itself
 *   - after a silence (default 10 s after the last recognised speech; setting 5 / 10 / 15 s),
 *   - after a hard limit (default 60 s on; setting 30 / 60 / 90 s),
 *   - when the browser ends the session on its own (it is NOT restarted),
 *   - when the app goes to the background or a dialog opens (the app calls stop()).
 * Streaming (env.streamMs > 0, the app uses 700 ms): while the mic stays on, every finished phrase is handed to
 * onText() as soon as the recognizer has been quiet for streamMs with nothing unfinished pending, so a fast
 * "dolo 650 do patte pan d ek strip azithral 500 teen goli" is billed while the chemist keeps talking and words
 * said in one breath stay together. Only the words not handed over yet go out; on stop, the rest (with any
 * unfinished words) follows. Without streaming:
 * When it stops, everything heard is handed to onText() exactly once per session: each session has its own id,
 * late or repeated onresult / onend events of a finished session are ignored, and a final text identical to
 * the one handed over less than 2 s ago is dropped (some browsers end a session twice).
 *
 * Native ES module: the browser imports it and tests/mic.test.js loads it in Node with a fake
 * SpeechRecognition and fake timers.
 *
 *   const mic = PharmiMic.createMic({ SpeechRec, now, setTimeout, clearTimeout, settings: () => ({ mode, silenceMs, limitMs }),
 *     lang: () => 'hi-IN', onText(text), onLive(text), onState({ on, reason, limitMs }), onError(code), beforeStart() });
 *   mic.toggle(); mic.press(); mic.release(); mic.stop('hidden'); mic.key(event, 'down' | 'up');
 */
const DEFAULTS = { mode: 'tap', silenceMs: 10000, limitMs: 60000 };
const SILENCE_CHOICES = [5000, 10000, 15000];
const LIMIT_CHOICES = [30000, 60000, 90000];
const REPEAT_MS = 2000;   // the same final text again within 2 s is a duplicate, not a new order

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
  let nextSessionId = 1;
  let lastDelivered = { text: '', at: -Infinity };

  const textOf = s => (s.finals.join(' ') + s.interim).trim();
  function clearTimers() { clearT(silenceTimer); clearT(limitTimer); silenceTimer = limitTimer = null; }

  // The words not handed over yet: { text, alts } (finals after the ones already sent, plus unfinished words).
  function unsent(s, withInterim) {
    const all = s.finals.join(' ').trim();
    let text, alts;
    const sentPart = s.finals.slice(0, s.sentCount).join(' ').trim();
    if (!s.sentText || sentPart.toLowerCase() === s.sentText.toLowerCase()) {
      text = s.finals.slice(s.sentCount).join(' ').trim();
      alts = s.alts.slice(s.sentCount);
    } else if (all.toLowerCase().startsWith(s.sentText.toLowerCase())) {
      // A final already sent grew (some Android builds repeat earlier text): only the new words go.
      text = all.slice(s.sentText.length).trim();
      alts = text ? [[{ transcript: text, confidence: 1 }]] : [];
    } else { text = ''; alts = []; }
    if (withInterim && s.interim.trim()) {
      text = (text + ' ' + s.interim.trim()).trim();
      alts = alts.concat([[{ transcript: s.interim.trim(), confidence: 1 }]]);
    }
    return { text, alts };
  }
  function markSent(s) { s.sentCount = s.finals.length; s.sentText = s.finals.join(' ').trim(); }

  // Hand words to the app. Every final result's alternatives ([{ transcript, confidence }], best first); unfinished words last.
  function emit(text, alts) {
    const key = text.toLowerCase().replace(/\s+/g, ' ');
    if (key === lastDelivered.text && now() - lastDelivered.at < REPEAT_MS) return;
    lastDelivered = { text: key, at: now() };
    if (env.onText) env.onText(text, alts);
  }

  // Streaming: send the finished phrases now (the mic stays on).
  function flush(s) {
    clearT(s.streamTimer);
    s.streamTimer = null;
    if (s.delivered || s.interim.trim()) return;
    const { text, alts } = unsent(s, false);
    markSent(s);
    if (text) { s.sentAny = true; emit(text, alts); }
  }

  // Hand the rest of the text to the app once per session (on stop, or when the browser ends it).
  function deliver(s) {
    if (!s || s.delivered) return;
    s.delivered = true;
    clearT(s.streamTimer);
    if (s.error && s.error !== 'aborted') { if (env.onError) env.onError(s.error); return; }
    const { text, alts } = unsent(s, true);
    markSent(s);
    if (text) emit(text, alts);
    else if (!s.sentAny && env.onError && s.reason !== 'cancel') env.onError('no-speech');
  }

  function armSilence(s) {
    clearT(silenceTimer);
    silenceTimer = setT(() => { if (on && session === s) stop('silence'); }, settings().silenceMs);
  }

  function start() {
    if (on || !env.SpeechRec) return false;
    if (env.beforeStart) env.beforeStart();
    const s = { id: nextSessionId++, finals: [], alts: [], interim: '', error: null, delivered: false, startedAt: now(), lastSpeechAt: now(), reason: '',
      sentCount: 0, sentText: '', sentAny: false, streamTimer: null };
    const r = new env.SpeechRec();
    r.lang = env.lang ? env.lang() : 'hi-IN';
    r.continuous = true;
    r.interimResults = true;
    r.maxAlternatives = 5;   // misheard names: the app scores every alternative (voice/reading.js)
    r.onresult = e => {
      if (s.delivered) return;                 // a late result of a finished session
      s.finals = [];
      s.alts = [];
      s.interim = '';
      for (let i = 0; i < e.results.length; i++) {
        const res = e.results[i];
        const piece = String(res[0].transcript || '').trim();
        if (!res.isFinal) { s.interim += ' ' + piece; continue; }
        const alts = [];
        for (let a = 0; a < (res.length || 1); a++) {
          const alt = res[a];
          if (alt && String(alt.transcript || '').trim()) alts.push({ transcript: String(alt.transcript).trim(), confidence: Number(alt.confidence) || 0 });
        }
        // Some Android builds repeat earlier text in each new final result: keep the longer one.
        const last = s.finals[s.finals.length - 1];
        if (last && piece.toLowerCase().startsWith(last.toLowerCase())) { s.finals[s.finals.length - 1] = piece; s.alts[s.alts.length - 1] = alts; }
        else if (piece) { s.finals.push(piece); s.alts.push(alts); }
      }
      s.lastSpeechAt = now();
      if (on && session === s) armSilence(s);   // silence is counted from the last recognised speech
      if (env.onLive) env.onLive(textOf(s));
      // Streaming: once the recognizer is quiet for streamMs with nothing unfinished, send the new phrases.
      const streamMs = env.streamMs || 0;
      if (streamMs > 0 && on && session === s) {
        clearT(s.streamTimer);
        s.streamTimer = s.interim.trim() || !unsent(s, false).text ? null : setT(() => flush(s), streamMs);
      }
    };
    r.onerror = e => { if (!s.delivered) s.error = e && e.error; };
    r.onend = () => {
      if (s.delivered) return;                 // a second onend for the same session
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

  return { start, stop, toggle, press, release, key, isOn: () => on, settings, sessionId: () => (session ? session.id : null) };
}

export { createMic, isToggleKey, isRemoteKey, DEFAULTS, SILENCE_CHOICES, LIMIT_CHOICES, REPEAT_MS };
