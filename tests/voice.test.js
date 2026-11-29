/*
 * voice.test.js — checks public/js/voice/speech.js (one speak() with Normal / Discreet / Silent) without a browser.
 * Run:  node tests/voice.test.js
 * speechSynthesis, SpeechSynthesisUtterance, AudioContext, vibrate and localStorage are fakes that record calls.
 */
const V = require('../public/js/voice/speech.js');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('PASS  ' + name); }
  catch (err) { failed++; console.log('FAIL  ' + name + '\n        ' + err.message); }
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label || 'value'}: expected ${e}, got ${a}`);
}

// A fresh set of fakes. rec.spoken: texts given to speechSynthesis; rec.tones: oscillators started;
// rec.vibrations: vibrate() calls; rec.shown: texts sent to the screen (onSensitive).
function fakes(opts) {
  const rec = { spoken: [], tones: 0, vibrations: [], shown: [], cancels: 0 };
  const store = new Map(Object.entries((opts && opts.stored) || {}));
  function Utterance(text) { this.text = text; }
  class FakeAudioContext {
    constructor() { this.currentTime = 0; this.destination = {}; }
    createOscillator() { return { type: '', frequency: { value: 0 }, connect() {}, start() { rec.tones++; }, stop() {} }; }
    createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
  }
  const env = {
    synth: { cancel() { rec.cancels++; }, speak(u) { rec.spoken.push(u.text); } },
    Utterance,
    AudioContext: FakeAudioContext,
    vibrate: ms => { rec.vibrations.push(ms); return true; },
    storage: (opts && opts.storage) || { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) },
    onSensitive: text => rec.shown.push(text),
    isListening: () => !!(opts && opts.listening),
    prepare: text => text.replace(/₹(\d+)/g, '$1 rupaye')
  };
  return { rec, env, store };
}

test('default mode is Normal and every reply is spoken (sensitive too)', () => {
  const { rec, env } = fakes();
  const v = V.createVoice(env);
  eq(v.getMode(), 'normal');
  v.speak('Bill saved. Total ₹69');
  v.speak('Pan-D expires in 18 days', { sensitive: true });
  eq(rec.spoken, ['Bill saved. Total 69 rupaye', 'Pan-D expires in 18 days']);
  eq([rec.tones, rec.shown.length], [0, 0], 'no beep, nothing extra shown');
});

test('Discreet: sensitive=true is not spoken; it beeps, vibrates (80 ms) and goes to the screen', () => {
  const { rec, env } = fakes();
  const v = V.createVoice(env);
  v.setMode('discreet');
  const r = v.speak('Sharma ji owes ₹540', { sensitive: true });
  eq(rec.spoken, [], 'nothing spoken');
  eq(rec.shown, ['Sharma ji owes ₹540'], 'shown on screen');
  eq(rec.tones > 0, true, 'beep hook played a tone');
  eq(rec.vibrations, [80], 'vibrated');
  eq([r.spoken, r.beeped], ['', true]);
});

test('Discreet: sensitive=false is spoken (no beep)', () => {
  const { rec, env } = fakes();
  const v = V.createVoice(env);
  v.setMode('discreet');
  v.speak('Azithral 250 ya 500?');
  eq(rec.spoken, ['Azithral 250 ya 500?']);
  eq([rec.tones, rec.vibrations.length, rec.shown.length], [0, 0, 0]);
});

test('Discreet: mixed reply speaks only the neutral part', () => {
  const { rec, env } = fakes();
  const v = V.createVoice(env);
  v.setMode('discreet');
  v.speak([{ text: '2 items, total ₹268.' }, { text: 'Caution: paracetamol in 2 medicines', sensitive: true }]);
  eq(rec.spoken, ['2 items, total 268 rupaye.']);
  eq(rec.shown, ['Caution: paracetamol in 2 medicines']);
});

test('Silent: nothing is spoken; confirmations and warnings beep', () => {
  const { rec, env } = fakes();
  const v = V.createVoice(env);
  v.setMode('silent');
  v.speak('Bill saved');
  v.speak('Dolo 650: 3 strips left', { sensitive: true });
  eq(rec.spoken, [], 'nothing spoken');
  eq(rec.shown, ['Dolo 650: 3 strips left'], 'sensitive shown');
  eq(rec.tones >= 2, true, 'a tone for each');
  eq(rec.vibrations, [80, 80]);
});

test('the mode is remembered (localStorage) and read back', () => {
  const first = fakes();
  V.createVoice(first.env).setMode('silent');
  eq(first.store.get('pharmi_voiceMode'), 'silent', 'stored');
  const again = fakes({ stored: { pharmi_voiceMode: 'discreet' } });
  eq(V.createVoice(again.env).getMode(), 'discreet', 'loaded');
  const bad = fakes({ stored: { pharmi_voiceMode: 'loud' } });
  eq(V.createVoice(bad.env).getMode(), 'normal', 'unknown value -> normal');
});

test('blocked storage does not break anything', () => {
  const thrower = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  const { rec, env } = fakes({ storage: thrower });
  const v = V.createVoice(env);
  v.setMode('discreet');
  v.speak('ok');
  eq([v.getMode(), rec.spoken], ['discreet', ['ok']]);
});

test('"Beep on actions" off: no tone and no vibration, still nothing spoken in Silent', () => {
  const { rec, env } = fakes();
  const v = V.createVoice(env);
  v.setMode('silent');
  v.setBeep(false);
  v.speak('Bill saved');
  eq([rec.spoken.length, rec.tones, rec.vibrations.length], [0, 0, 0]);
});

test('never speaks while the mic is listening', () => {
  const { rec, env } = fakes({ listening: true });
  V.createVoice(env).speak('Bill saved');
  eq(rec.spoken, []);
});

test('an unknown mode is ignored; switching away from Normal stops speech in progress', () => {
  const { rec, env } = fakes();
  const v = V.createVoice(env);
  v.setMode('whisper');
  eq(v.getMode(), 'normal');
  v.setMode('silent');
  eq(rec.cancels >= 1, true, 'speechSynthesis.cancel() called');
});

console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
process.exit(failed ? 1 : 0);
