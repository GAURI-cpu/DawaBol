/*
 * voice/speech.js — how Pharmi talks back: one speak() for every reply, with three privacy modes.
 *
 *   normal    speak every reply
 *   discreet  speak only neutral replies; sensitive ones (expiry, udhaar, stock counts, same-salt
 *             suggestions, sales, rates, double-dose warnings, customer names) are shown on screen
 *             with a soft beep and a short vibration
 *   silent    speak nothing; beep / vibrate for confirmations and warnings; everything on screen
 *
 * Native ES module: the browser imports it and tests/voice.test.js loads it in Node.
 *
 *   const voice = PharmiVoice.createVoice({ synth, Utterance, AudioContext, vibrate, storage,
 *                                            onSensitive(text), isListening(), prepare(text), configure(utterance) });
 *   voice.speak('Bill saved');                                   // neutral
 *   voice.speak('Pan-D expires in 18 days', { sensitive: true }); // sensitive
 *   voice.speak([{ text: 'Total ₹69.' }, { text: 'Caution: paracetamol twice', sensitive: true }]);
 *   voice.clear();                                              // stop speaking, nothing left queued
 * The previous reply is always cancelled first, and the same text is never said twice within 8 s.
 */
const MODES = ['normal', 'discreet', 'silent'];
const MODE_KEY = 'pharmi_voiceMode';
const BEEP_KEY = 'pharmi_beep';
const REPEAT_MS = 8000;   // the same reply is not spoken twice within 8 s

function createVoice(env) {
  env = env || {};
  const storage = env.storage || null;
  const load = key => { try { return storage ? storage.getItem(key) : null; } catch (e) { return null; } };
  const store = (key, value) => { try { if (storage) storage.setItem(key, value); } catch (e) { /* private mode etc. */ } };

  let mode = MODES.includes(load(MODE_KEY)) ? load(MODE_KEY) : 'normal';
  let beepOn = load(BEEP_KEY) !== '0';           // on unless switched off
  let audio = null;

  function setMode(next) {
    if (!MODES.includes(next)) return mode;
    mode = next;
    store(MODE_KEY, mode);
    if (mode !== 'normal' && env.synth && typeof env.synth.cancel === 'function') env.synth.cancel();
    return mode;
  }
  function setBeep(on) { beepOn = !!on; store(BEEP_KEY, beepOn ? '1' : '0'); return beepOn; }

  // A short soft tone (Web Audio) and an 80 ms vibration. kind "warn": two low notes; "ok": one high note.
  // Returns true when a beep or vibration was started.
  // kind "start" / "stop": the mic turning on (rising) / off (falling); only "stop" does not vibrate.
  function beep(kind) {
    if (!beepOn) return false;
    let did = false;
    try {
      const Ctx = env.AudioContext;
      if (Ctx) {
        audio = audio || new Ctx();
        const notes = kind === 'warn' ? [[523, 0], [392, 0.16]] : kind === 'start' ? [[660, 0], [880, 0.09]]
          : kind === 'stop' ? [[880, 0], [660, 0.09]] : [[880, 0]];
        notes.forEach(([freq, at]) => {
          const osc = audio.createOscillator();
          const gain = audio.createGain();
          osc.type = 'sine';
          osc.frequency.value = freq;
          const t0 = (audio.currentTime || 0) + at;
          gain.gain.setValueAtTime(0.0001, t0);
          gain.gain.exponentialRampToValueAtTime(0.08, t0 + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.14);
          osc.connect(gain);
          gain.connect(audio.destination);
          osc.start(t0);
          osc.stop(t0 + 0.15);
        });
        did = true;
      }
    } catch (e) { /* no audio: fine */ }
    try { if (kind !== 'stop' && env.vibrate && env.vibrate(80) !== false) did = true; } catch (e) { /* no vibration */ }
    return did;
  }

  // The last reply said aloud: the same text within REPEAT_MS is never said again (a re-render, a tab change,
  // a late duplicate event). clear() forgets it.
  const now = env.now || (() => Date.now());
  let last = { text: '', at: -Infinity };
  function say(text) {
    const synth = env.synth, Utterance = env.Utterance;
    if (!text || !synth || !Utterance) return false;
    if (env.isListening && env.isListening()) return false;          // never talk over the chemist
    const spokenText = env.prepare ? env.prepare(text) : text;
    const key = String(spokenText).trim().toLowerCase().replace(/\s+/g, ' ');
    if (key === last.text && now() - last.at < REPEAT_MS) return false;
    // One reply at a time: whatever is being said or queued is dropped first.
    if (synth.speaking || synth.pending || typeof synth.speaking === 'undefined') synth.cancel();
    const u = new Utterance(spokenText);
    if (env.configure) env.configure(u);
    synth.speak(u);
    last = { text: key, at: now() };
    return true;
  }

  // Stop what is being said and anything queued, and forget the last reply (Next customer, Undo, Cancel, mic on).
  function clear() {
    last = { text: '', at: -Infinity };
    try { if (env.synth && typeof env.synth.cancel === 'function') env.synth.cancel(); } catch (e) { /* nothing to stop */ }
  }

  // speak(text, { sensitive }) or speak([{ text, sensitive, speech }, ...]).
  // speech: how a part is said when it differs from how it is shown ("₹267" said "दो सौ सड़सठ").
  // Returns { spoken, shown, beeped } — spoken: what was said aloud; shown: what went to onSensitive.
  function speak(input, opts) {
    const parts = (Array.isArray(input) ? input : [{ text: input, sensitive: !!(opts && opts.sensitive) }])
      .filter(x => x && x.text);
    const join = list => list.map(x => String(x.speech || x.text).trim()).filter(Boolean).join(' ');
    const shownOf = list => list.map(x => String(x.text).trim()).filter(Boolean).join(' ');
    const neutral = join(parts.filter(x => !x.sensitive));
    const sensitive = shownOf(parts.filter(x => x.sensitive));
    const result = { spoken: '', shown: '', beeped: false };
    if (!parts.length) return result;
    if (mode === 'normal') {
      const all = join(parts);
      if (say(all)) result.spoken = all;
      return result;
    }
    if (sensitive) { result.shown = sensitive; if (env.onSensitive) env.onSensitive(sensitive); }
    if (mode === 'discreet') {
      if (neutral && say(neutral)) result.spoken = neutral;
      if (sensitive) result.beeped = beep('warn');
      return result;
    }
    // silent: nothing aloud; a beep for the confirmation or the warning
    result.beeped = beep(sensitive ? 'warn' : 'ok');
    return result;
  }

  return { speak, clear, beep, setMode, getMode: () => mode, setBeep, getBeep: () => beepOn, MODES };
}

export { createVoice, MODES, REPEAT_MS };
