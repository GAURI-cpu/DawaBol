/*
 * voice/dictation.js — dictated text in the "Type or dictate" box (Wispr Flow and other dictation tools).
 *
 * Dictation tools type into the focused field like a keyboard, but in a burst: a whole phrase pasted at once, or
 * many characters within a few milliseconds. A person typing adds 1–3 characters per keystroke, a few per second.
 * So: once a burst came in, the text is submitted by itself after the box has been quiet for quietMs (1.2 s), the
 * same as pressing Enter. Normal typing is never submitted early; Enter always submits.
 *
 * Native ES module with injectable time, so tests/dictation.test.js runs it in Node with a fake clock.
 *
 *   const d = createDictation({ submit(text), now, setTimeout, clearTimeout, quietMs: 1200 });
 *   input.addEventListener('input', () => d.input(input.value));
 *   form submit (Enter)  -> d.enter(input.value)
 *   after a submit the caller clears the box (d.reset() is called by submit).
 *   d.arm()     keyboard dictation (the phone keyboard's 🎤, after a tap on Pharmi's mic where the browser has no
 *               speech recognition): its words arrive one by one, not in a burst, so while armed ANY change is
 *               submitted 1.2 s after the box stops changing. d.disarm() when the box is closed.
 */
export const QUIET_MS = 1200;      // auto-submit this long after the last change, once a burst came in
export const BURST_CHARS = 12;     // this many characters added ...
export const BURST_WINDOW_MS = 300; // ... within this window is dictation, not typing

export function createDictation(env) {
  const e = env || {};
  const now = e.now || (() => Date.now());
  const setT = e.setTimeout || ((f, ms) => setTimeout(f, ms));
  const clearT = e.clearTimeout || (id => clearTimeout(id));
  const quietMs = e.quietMs || QUIET_MS;
  let last = '';            // the box's text at the last change
  let recent = [];          // [{ at, added }] characters added recently
  let burst = false;        // a burst came in since the last submit
  let timer = null;
  let armed = false;        // keyboard dictation: every change counts (stays on across submits)

  function reset() { clearT(timer); timer = null; last = ''; recent = []; burst = false; }

  function fire(text) {
    const t = String(text || '').trim();
    reset();
    if (t && e.submit) e.submit(t);
    return !!t;
  }

  // The box changed (an input event): value is its whole text now.
  function input(value) {
    const text = String(value == null ? '' : value);
    const at = now();
    const added = Math.max(0, text.length - last.length);
    last = text;
    recent = recent.filter(r => at - r.at <= BURST_WINDOW_MS);
    recent.push({ at, added });
    if (recent.reduce((n, r) => n + r.added, 0) >= BURST_CHARS) burst = true;
    if (!text.trim()) { reset(); return; }
    clearT(timer);
    timer = burst || armed ? setT(() => fire(last), quietMs) : null;
  }

  // Enter / the Add button: submit now.
  function enter(value) { return fire(value); }

  return { input, enter, reset, isBurst: () => burst || armed, arm: () => { armed = true; }, disarm: () => { armed = false; },
    isArmed: () => armed };
}
