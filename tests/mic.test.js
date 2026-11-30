/*
 * mic.test.js — checks public/js/voice/recognition.js (tap-to-toggle listening with automatic stop) without a browser.
 * Run:  node tests/mic.test.js
 * SpeechRecognition and the timers are fakes: time only moves when the test calls clock.tick(ms).
 */
const M = require('../public/js/voice/recognition.js');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('PASS  ' + name); }
  catch (err) { failed++; console.log('FAIL  ' + name + '\n        ' + err.message); }
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label || 'value'}: expected ${e}, got ${a}`);
}

// A manual clock with setTimeout / clearTimeout.
function fakeClock() {
  let t = 0, nextId = 1;
  const timers = new Map();
  return {
    now: () => t,
    setTimeout: (f, ms) => { const id = nextId++; timers.set(id, { at: t + ms, f }); return id; },
    clearTimeout: id => timers.delete(id),
    tick(ms) {
      const end = t + ms;
      for (;;) {
        let next = null;
        for (const [id, x] of timers) if (x.at <= end && (!next || x.at < next[1].at)) next = [id, x];
        if (!next) break;
        timers.delete(next[0]);
        t = next[1].at;
        next[1].f();
      }
      t = end;
    }
  };
}

// A fake SpeechRecognition: records starts / stops; say() sends a result; stop() ends the session.
function fakeRecognition() {
  const made = [];
  class FakeRec {
    constructor() { this.started = 0; this.stopped = 0; this.continuous = false; this.interimResults = false; made.push(this); }
    start() { this.started++; }
    stop() { this.stopped++; this.end(); }
    end() { if (!this.ended) { this.ended = true; if (this.onend) this.onend(); } }
    // results: [[text, isFinal], ...] — the whole list so far, as browsers send it
    say(results) { this.onresult({ results: results.map(([text, isFinal]) => Object.assign([{ transcript: text }], { isFinal })) }); }
  }
  return { FakeRec, made };
}

function setup(opts) {
  const clock = fakeClock();
  const { FakeRec, made } = fakeRecognition();
  const texts = [], states = [], errors = [];
  let starts = 0;
  const mic = M.createMic({
    SpeechRec: FakeRec, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    settings: () => Object.assign({}, opts || {}), lang: () => 'hi-IN',
    onText: t => texts.push(t), onState: s => states.push(s), onError: c => errors.push(c), beforeStart: () => starts++
  });
  return { mic, clock, made, texts, states, errors, starts: () => starts };
}

test('defaults: tap mode, 10 s silence, 60 s hard limit', () =>
  eq(M.DEFAULTS, { mode: 'tap', silenceMs: 10000, limitMs: 60000 }));

test('tap toggles: first tap starts (continuous + interim results), second tap stops and processes the text once', () => {
  const { mic, made, texts, states, starts } = setup();
  mic.press();
  eq([mic.isOn(), made.length, made[0].started, made[0].continuous, made[0].interimResults, starts()], [true, 1, 1, true, true, 1]);
  made[0].say([['Dolo do', true], ['Pan D ek', false]]);
  mic.press();
  eq([mic.isOn(), made[0].stopped], [false, 1]);
  eq(texts, ['Dolo do Pan D ek'], 'sent once');
  mic.press(); mic.press();
  eq(made.length, 2, 'a new session for the next tap');
  eq(states.map(s => s.on), [true, false, true, false]);
});

test('silence auto-stop: 10 s after the last recognised speech (not before)', () => {
  const { mic, clock, made, texts, states } = setup();
  mic.toggle();
  clock.tick(4000);
  made[0].say([['Telma 40', false]]);
  clock.tick(9000);
  eq(mic.isOn(), true, 'still on 9 s after speech');
  made[0].say([['Telma 40 ek patta', true]]);
  clock.tick(9999);
  eq(mic.isOn(), true, 'speech moved the silence timer');
  clock.tick(1);
  eq([mic.isOn(), states[states.length - 1].reason], [false, 'silence']);
  eq(texts, ['Telma 40 ek patta']);
});

test('silence setting 5 s is respected', () => {
  const { mic, clock, made } = setup({ silenceMs: 5000 });
  mic.toggle();
  made[0].say([['Dolo', true]]);
  clock.tick(5000);
  eq(mic.isOn(), false);
});

test('hard limit: always stops after 60 s on, even while speaking', () => {
  const { mic, clock, made, texts, states } = setup();
  mic.toggle();
  for (let s = 0; s < 59; s++) { clock.tick(1000); made[0].say([['dolo ' + s, false]]); }
  eq(mic.isOn(), true, 'on at 59 s');
  clock.tick(1000);
  eq([mic.isOn(), states[states.length - 1].reason, texts.length], [false, 'limit', 1]);
});

test('hard limit setting 30 s; the limit is reported to the screen (progress ring)', () => {
  const { mic, clock, states } = setup({ limitMs: 30000, silenceMs: 60000 });
  mic.toggle();
  eq(states[0].limitMs, 30000);
  clock.tick(30000);
  eq([mic.isOn(), states[1].reason], [false, 'limit']);
});

test('no automatic restart when the browser ends the session by itself; the text is still processed once', () => {
  const { mic, clock, made, texts, states } = setup();
  mic.toggle();
  made[0].say([['Azithral 500', true]]);
  made[0].end();                                   // the browser gives up on its own
  clock.tick(120000);
  eq([mic.isOn(), made.length, made[0].started], [false, 1, 1], 'not restarted');
  eq(states[states.length - 1].reason, 'ended');
  eq(texts, ['Azithral 500']);
});

test('stop on background / dialog; nothing heard -> "no-speech", not processed', () => {
  const { mic, made, texts, errors, states } = setup();
  mic.toggle();
  mic.stop('hidden');
  eq([mic.isOn(), made[0].stopped, states[1].reason], [false, 1, 'hidden']);
  eq([texts.length, errors], [0, ['no-speech']]);
});

test('keyboard and remote keys toggle: Space, Enter, VolumeUp, MediaPlayPause (key repeat ignored)', () => {
  const { mic } = setup();
  const keys = [{ key: ' ', code: 'Space' }, { key: 'Enter', code: 'Enter' }, { key: 'AudioVolumeUp' }, { key: 'MediaPlayPause' }];
  keys.forEach(k => {
    eq(mic.key(k, 'down'), true, k.key + ' used');
    eq(mic.isOn(), true, k.key + ' on');
    mic.key(Object.assign({ repeat: true }, k), 'down');
    eq(mic.isOn(), true, k.key + ' repeat ignored');
    mic.key(k, 'up');
    eq(mic.isOn(), true, k.key + ' key up does nothing in tap mode');
    mic.key(k, 'down');
    eq(mic.isOn(), false, k.key + ' off');
  });
  eq(mic.key({ key: 'a' }, 'down'), false, 'other keys ignored');
});

test('hold mode still works: press starts, release stops (also with Space down / up)', () => {
  const { mic, made, texts } = setup({ mode: 'hold' });
  mic.press();
  eq(mic.isOn(), true);
  made[0].say([['Dolo 650 do patta', true]]);
  mic.release();
  eq([mic.isOn(), texts], [false, ['Dolo 650 do patta']]);
  mic.key({ key: ' ', code: 'Space' }, 'down');
  eq(mic.isOn(), true, 'space down');
  mic.key({ key: ' ', code: 'Space' }, 'up');
  eq(mic.isOn(), false, 'space up');
});

test('microphone blocked: the error is reported, nothing processed', () => {
  const { mic, made, texts, errors } = setup();
  mic.toggle();
  made[0].onerror({ error: 'not-allowed' });
  made[0].end();
  eq([texts.length, errors, mic.isOn()], [0, ['not-allowed'], false]);
});

test('speech alternatives: up to 5 asked for, every final result\'s alternatives handed over with the text', () => {
  const clock = fakeClock();
  const { FakeRec, made } = fakeRecognition();
  const got = [];
  const mic = M.createMic({ SpeechRec: FakeRec, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    settings: () => ({}), lang: () => 'hi-IN', onText: (t, alts) => got.push([t, alts]) });
  mic.press();
  eq(made[0].maxAlternatives, 5, 'maxAlternatives');
  const final = (list) => Object.assign(list.map(([transcript, confidence]) => ({ transcript, confidence })), { isFinal: true });
  made[0].onresult({ results: [final([['dolodo patte 650', 0.8], ['dolo do patte 650', 0.6]]), Object.assign([{ transcript: 'pan d' }], { isFinal: false })] });
  mic.press();
  eq(got, [['dolodo patte 650 pan d', [
    [{ transcript: 'dolodo patte 650', confidence: 0.8 }, { transcript: 'dolo do patte 650', confidence: 0.6 }],
    [{ transcript: 'pan d', confidence: 1 }]]]], 'text + alternatives');
});

// Streaming (the app passes streamMs: 700): each finished phrase is handled while the mic stays on.
function streamSetup() {
  const clock = fakeClock();
  const { FakeRec, made } = fakeRecognition();
  const texts = [], errors = [];
  const mic = M.createMic({ SpeechRec: FakeRec, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    settings: () => ({}), lang: () => 'hi-IN', streamMs: 700, onText: t => texts.push(t), onError: c => errors.push(c) });
  return { mic, clock, made, texts, errors };
}

test('streaming: a finished phrase is handled 0.7 s after it arrives, while the mic stays on; the rest on stop', () => {
  const { mic, clock, made, texts, errors } = streamSetup();
  mic.press();
  made[0].say([['dolo 650 do patte', true]]);
  clock.tick(500);
  eq(texts, [], 'not before 0.7 s of quiet');
  clock.tick(300);
  eq([texts, mic.isOn()], [['dolo 650 do patte'], true], 'sent, still listening');
  made[0].say([['dolo 650 do patte', true], ['pan d ek strip', true], ['azithral 500', false]]);
  clock.tick(2000);
  eq(texts, ['dolo 650 do patte'], 'waits while words are unfinished (one breath stays together)');
  made[0].say([['dolo 650 do patte', true], ['pan d ek strip', true], ['azithral 500 teen goli', true]]);
  clock.tick(700);
  eq(texts, ['dolo 650 do patte', 'pan d ek strip azithral 500 teen goli'], 'only the new words, once');
  mic.press();
  eq([texts.length, errors], [2, []], 'stop: nothing left, and no "no-speech"');
});

test('streaming: a final that grows (Android repeats earlier text) sends only the new words', () => {
  const { mic, clock, made, texts } = streamSetup();
  mic.press();
  made[0].say([['dolo do patte', true]]);
  clock.tick(700);
  made[0].say([['dolo do patte pan d ek strip', true]]);
  clock.tick(700);
  eq(texts, ['dolo do patte', 'pan d ek strip']);
  mic.press();
  eq(texts.length, 2, 'nothing again on stop');
});

test('streaming: unfinished words when the chemist stops are still handed over', () => {
  const { mic, clock, made, texts } = streamSetup();
  mic.press();
  made[0].say([['dolo do patte', true], ['pan d', false]]);
  clock.tick(300);
  mic.press();
  eq(texts, ['dolo do patte pan d']);
});

console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
process.exit(failed ? 1 : 0);
