/*
 * voice/recognition.js — when Pharmi listens. Tap the mic to start, tap again to stop (or hold to talk, a setting).
 *
 * Privacy first: it listens only after a tap (or while held), never continuously, and stops by itself
 *   - after a silence (default 10 s after the last recognised speech; setting 5 / 10 / 15 s),
 *   - after a hard limit (default 60 s on; setting 30 / 60 / 90 s),
 *   - when the browser ends the session on its own (it is NOT restarted),
 *   - when the app goes to the background or a dialog opens (the app calls stop()).
 * Phones (env.mobile): short runs (continuous = false, interim results on), restarted on onend while the mic is on,
 * until a tap or the silence timer; this is what Android Chrome and iPhone Safari do reliably. A fatal error
 * (mic blocked, Siri dictation off, no network, no microphone) stops it. Two failures in a row (start refused,
 * fatal error, or a session that ended at once with nothing heard) call env.onUnavailable(): the app then uses
 * keyboard dictation instead.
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
const QUICK_END_MS = 1500; // a run that ends this fast with nothing heard did not really listen
const FAIL_LIMIT = 2;      // failures in a row before the app falls back to keyboard dictation
const END_WAIT_MS = 1500;  // after stop(): wait this long for the browser's onend, then abort
const STUCK_MS = 4000;     // a session with no "start" event from the browser after 4 s is stuck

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
    // "aborted" after our own stop (a tap, the app going to the background) is not an error; any other is shown.
    const ownStop = ['tap', 'release', 'hidden', 'dialog', 'cancel'].includes(s.reason);
    if (s.error && !(s.error === 'aborted' && ownStop)) { if (env.onError) env.onError(s.error); return; }
    const { text, alts } = unsent(s, true);
    markSent(s);
    if (text) emit(text, alts);
    else if (!s.sentAny && env.onError && s.reason !== 'cancel') env.onError('no-speech');
  }

  function armSilence(s) {
    clearT(silenceTimer);
    silenceTimer = setT(() => { if (on && session === s) stop('silence'); }, settings().silenceMs);
  }

  // Browser errors that end listening for good (no restart); every other error ends one short run only.
  const FATAL = new Set(['not-allowed', 'service-not-allowed', 'audio-capture', 'network', 'language-not-supported', 'bad-grammar']);
  // Failures in a row (a start that throws, a fatal error, or a session that ended by itself at once with
  // nothing heard): after FAIL_LIMIT the app switches to keyboard dictation (env.onUnavailable).
  let failures = 0;
  function failed(reason) {
    failures++;
    if (failures >= FAIL_LIMIT && env.onUnavailable) env.onUnavailable(reason);
  }

  // Start listening. Called straight from the tap handler: everything up to r.start() is synchronous,
  // or mobile browsers refuse to open the mic.
  function start() {
    if (on || !env.SpeechRec) return false;
    // A recognizer left from before (stopped but never ended — Android after a dialog or a sign-in): hand over
    // its words, then abort it, so the new one never meets "InvalidStateError: already started" or a busy mic.
    if (session && !session.delivered) deliver(session);
    if (rec) { detach(rec); rec = null; session = null; }
    if (env.beforeStart) env.beforeStart();
    const s = { id: nextSessionId++, finals: [], alts: [], interim: '', error: null, delivered: false, startedAt: now(), lastSpeechAt: now(), reason: '',
      sentCount: 0, sentText: '', sentAny: false, streamTimer: null, base: { finals: [], alts: [] }, heardAny: false, quickEnds: 0 };
    if (!run(s)) return false;
    session = s;
    on = true;
    armSilence(s);
    const limitMs = settings().limitMs;
    limitTimer = setT(() => { if (on && session === s) stop('limit'); }, limitMs);
    if (env.onState) env.onState({ on: true, reason: 'start', limitMs });
    return true;
  }

  // One recognizer run. Desktop: one continuous run per session. Mobile (env.mobile): short runs
  // (continuous = false is what Android Chrome and iPhone Safari do reliably), restarted on onend while the mic
  // is on, until the chemist taps off or the silence timer stops it; the words of every run are kept.
  function run(s) {
    const mobile = !!env.mobile;
    const r = new env.SpeechRec();
    const runStarted = now();
    let runHeard = false;
    r.lang = env.lang ? env.lang() : 'hi-IN';
    r.continuous = !mobile;
    r.interimResults = true;
    r.maxAlternatives = 5;   // misheard names: the app scores every alternative (voice/reading.js)
    // Every browser event goes to env.onEvent (the ?debug=1 panel shows them on the phone).
    const ev = (name, detail) => { if (env.onEvent) env.onEvent(name, detail === undefined ? '' : detail); };
    ['start', 'audiostart', 'soundstart', 'speechstart', 'speechend', 'soundend', 'audioend'].forEach(name => {
      r['on' + name] = () => { s.gotStart = true; ev(name); };
    });
    r.onnomatch = () => ev('nomatch');
    r.onresult = e => {
      if (env.onEvent) {
        const last = e.results[e.results.length - 1];
        ev('result', (last && last.isFinal ? 'final: ' : 'interim: ') + (last && last[0] ? last[0].transcript : ''));
      }
      if (s.delivered || rec !== r) return;    // a late result of a finished session or run
      const finals = [], altsList = [];
      let interim = '';
      for (let i = 0; i < e.results.length; i++) {
        const res = e.results[i];
        const piece = String(res[0].transcript || '').trim();
        if (!res.isFinal) { interim += ' ' + piece; continue; }
        const alts = [];
        for (let a = 0; a < (res.length || 1); a++) {
          const alt = res[a];
          if (alt && String(alt.transcript || '').trim()) alts.push({ transcript: String(alt.transcript).trim(), confidence: Number(alt.confidence) || 0 });
        }
        // Some Android builds repeat earlier text in each new final result: keep the longer one.
        const last = finals[finals.length - 1];
        if (last && piece.toLowerCase().startsWith(last.toLowerCase())) { finals[finals.length - 1] = piece; altsList[altsList.length - 1] = alts; }
        else if (piece) { finals.push(piece); altsList.push(alts); }
      }
      s.finals = s.base.finals.concat(finals);
      s.alts = s.base.alts.concat(altsList);
      s.interim = interim;
      if (finals.length || interim.trim()) { runHeard = true; s.heardAny = true; failures = 0; }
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
    r.onerror = e => { ev('error', (e && e.error) + (e && e.message ? ' — ' + e.message : '')); if (!s.delivered && rec === r) s.error = e && e.error; };
    r.onend = () => {
      ev('end');
      if (s.delivered || rec !== r) return;    // a second onend, or an old run
      const quick = !runHeard && now() - runStarted < QUICK_END_MS;
      s.quickEnds = quick ? s.quickEnds + 1 : 0;
      // Mobile: keep listening with a new short run (words said so far are kept, unfinished ones too).
      if (mobile && on && session === s && !FATAL.has(s.error) && s.quickEnds < 3) {
        const tail = s.interim.trim();
        s.base = { finals: s.finals.concat(tail ? [tail] : []), alts: s.alts.concat(tail ? [[{ transcript: tail, confidence: 1 }]] : []) };
        s.finals = s.base.finals.slice();
        s.alts = s.base.alts.slice();
        s.interim = '';
        s.error = null;                        // "no-speech" between two runs is normal
        if (run(s)) return;
      }
      if (session === s && on) {
        // The browser stopped by itself (desktop: silence, ~60 s, network): an automatic stop, never a restart.
        on = false;
        s.reason = s.reason || 'ended';
        clearTimers();
        if (env.onState) env.onState({ on: false, reason: s.reason });
      }
      if (session === s) { rec = null; session = null; }
      clearT(s.endTimer);
      detach(r);
      // Nothing heard at all and the browser gave up at once (or a hard error): one failure towards the fallback.
      if (!s.heardAny && (FATAL.has(s.error) || (s.reason === 'ended' && quick))) failed(s.error || 'ended');
      deliver(s);
    };
    ev('start() called', 'lang=' + r.lang + ' continuous=' + r.continuous);
    try { r.start(); }
    catch (err) {
      ev('start() threw', err && err.message ? err.message : String(err));
      failed('start');
      if (env.onError) env.onError(err && err.message ? err.message : 'start');
      return false;
    }
    rec = r;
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
    const r = rec;
    try { if (r) r.stop(); } catch (e) { /* already stopped */ }
    // stop() lets the browser finish the last words (onend). Some Android builds never send onend: then the
    // words heard so far are handed over and the recognizer is aborted after END_WAIT_MS, so the mic is free.
    if (s && !s.delivered) {
      s.endTimer = setT(() => {
        if (s.delivered) return;
        if (rec === r) { rec = null; session = null; }
        deliver(s);
        detach(r);
      }, END_WAIT_MS);
    }
    return true;
  }

  // Drop everything now (sign-out, sign-in, a tab change): abort the recognizer, remove its handlers, forget it,
  // hand nothing over. The next tap starts a brand-new recognizer.
  function release(reason) {
    const s = session, r = rec;
    rec = null;
    session = null;
    if (s) { s.delivered = true; clearT(s.streamTimer); clearT(s.endTimer); }
    detach(r);
    clearTimers();
    if (on) { on = false; if (env.onState) env.onState({ on: false, reason: reason || 'release' }); }
  }

  // Remove a recognizer's handlers and abort it (releases the microphone).
  function detach(r) {
    if (!r) return;
    for (const k of ['onstart', 'onaudiostart', 'onsoundstart', 'onspeechstart', 'onspeechend', 'onsoundend', 'onaudioend',
      'onresult', 'onnomatch', 'onerror', 'onend']) { try { r[k] = null; } catch (e) { /* read-only */ } }
    try { if (typeof r.abort === 'function') r.abort(); } catch (e) { /* already ended */ }
  }

  const stuck = () => on && session && !session.gotStart && !session.heardAny && now() - session.startedAt > STUCK_MS;
  const toggle = () => {
    if (stuck()) { release('stuck'); return start(); }
    return on ? stop('tap') : start();
  };

  // Hold-to-talk mode: press starts, release stops. In tap mode a press toggles and release does nothing.
  function press() { return settings().mode === 'hold' ? start() : toggle(); }
  function releaseHold() { return settings().mode === 'hold' ? stop('release') : false; }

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

  return { start, stop, toggle, press, release: releaseHold, reset: release, key, isOn: () => on, settings,
    sessionId: () => (session ? session.id : null), failures: () => failures };
}

export { createMic, isToggleKey, isRemoteKey, DEFAULTS, SILENCE_CHOICES, LIMIT_CHOICES, REPEAT_MS, FAIL_LIMIT };
