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

/* ---------------- Phones: feature detection, short runs that restart, errors, fallback ---------------- */

const S = require('../public/js/voice/support.js');
const UA = {
  androidChrome: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
  iphoneSafari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.54 Mobile/15E148 Safari/604.1',
  firefoxAndroid: 'Mozilla/5.0 (Android 14; Mobile; rv:127.0) Gecko/127.0 Firefox/127.0',
  samsung: 'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36',
  whatsapp: 'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36 WhatsApp/2.24',
  instagramIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 330.0',
  desktopChrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  ipadDesktopMode: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15'
};
function W(ua, extra) {
  function Rec() {}
  return Object.assign({ navigator: { userAgent: ua, maxTouchPoints: 0 }, isSecureContext: true, webkitSpeechRecognition: Rec }, extra || {});
}
const pick = r => [r.mode, r.mobile, r.ios, r.inApp];

test('feature detection: built-in mic on Android Chrome and desktop Chrome', () => {
  eq(pick(S.detectVoiceSupport(W(UA.androidChrome))), ['speech', true, false, false], 'Android Chrome');
  eq(pick(S.detectVoiceSupport(W(UA.desktopChrome))), ['speech', false, false, false], 'desktop Chrome');
});
test('feature detection: every iPhone / iPad browser uses the keyboard 🎤 (built-in recognition is unreliable on iOS)', () => {
  eq(pick(S.detectVoiceSupport(W(UA.iphoneSafari))), ['keyboard', true, true, false], 'iPhone Safari');
  eq(pick(S.detectVoiceSupport(W(UA.ipadDesktopMode, { navigator: { userAgent: UA.ipadDesktopMode, maxTouchPoints: 5 } }))),
    ['keyboard', true, true, false], 'iPad asking for the desktop site');
});
test('feature detection: any non-iOS browser WITH SpeechRecognition uses the built-in mic (Samsung Internet, an in-app view that has it)', () => {
  eq(S.detectVoiceSupport(W(UA.samsung)).mode, 'speech', 'Samsung Internet');
  eq(pick(S.detectVoiceSupport(W(UA.whatsapp))), ['speech', true, false, true], 'WhatsApp in-app with the API (banner still shown)');
});
test('feature detection: keyboard dictation only on iPhone / iPad and without SpeechRecognition', () => {
  eq(S.detectVoiceSupport(W(UA.iphoneChrome)).mode, 'keyboard', 'iPhone Chrome');
  eq(S.detectVoiceSupport(W(UA.firefoxAndroid, { webkitSpeechRecognition: undefined })).mode, 'keyboard', 'Firefox');
  eq(pick(S.detectVoiceSupport(W(UA.whatsapp, { webkitSpeechRecognition: undefined }))), ['keyboard', true, false, true], 'WhatsApp without the API');
  eq(pick(S.detectVoiceSupport(W(UA.instagramIos))), ['keyboard', true, true, true], 'Instagram in-app on iPhone');
  eq(S.detectVoiceSupport(W(UA.androidChrome, { isSecureContext: false })).mode, 'keyboard', 'not https');
  eq(S.detectVoiceSupport(W(UA.androidChrome, { webkitSpeechRecognition: undefined })).mode, 'keyboard', 'no API');
});
test('feature detection: webkitSpeechRecognition is preferred over SpeechRecognition', () => {
  function A() {} function B() {}
  eq(S.detectVoiceSupport(W(UA.androidChrome, { webkitSpeechRecognition: A, SpeechRecognition: B })).SpeechRec === A, true);
  eq(S.detectVoiceSupport(W(UA.androidChrome, { webkitSpeechRecognition: undefined, SpeechRecognition: B })).SpeechRec === B, true);
});

// The mic on a phone: env.mobile, with errors / fallback recorded.
function mobileSetup(opts) {
  const clock = fakeClock();
  const { FakeRec, made } = fakeRecognition();
  const texts = [], errors = [], unavailable = [], live = [];
  const mic = M.createMic(Object.assign({ SpeechRec: FakeRec, mobile: true, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    settings: () => ({}), lang: () => 'en-IN', onText: t => texts.push(t), onError: c => errors.push(c), onLive: t => live.push(t),
    onUnavailable: r => unavailable.push(r) }, opts || {}));
  return { mic, clock, made, texts, errors, unavailable, live };
}
const fail = (rec, code) => { rec.onerror({ error: code }); rec.end(); };

test('mobile: short runs (continuous off, interim on, language from the setting), restarted while the mic is on', () => {
  const { mic, clock, made, texts, live } = mobileSetup();
  eq(mic.toggle(), true, 'started synchronously by the tap');
  eq([made[0].started, made[0].continuous, made[0].interimResults, made[0].lang], [1, false, true, 'en-IN']);
  made[0].say([['dolo 650', false]]);
  eq(live[live.length - 1], 'dolo 650', 'live interim text');
  clock.tick(2000);
  made[0].say([['dolo 650 do patte', true]]);
  made[0].end();                                   // the phone ends the run after a pause
  eq([made.length, made[1].started, mic.isOn()], [2, 1, true], 'a new run started, still listening');
  clock.tick(2000);
  made[1].say([['pan d ek strip', true]]);
  mic.toggle();                                    // tap off
  eq(texts, ['dolo 650 do patte pan d ek strip'], 'the words of both runs, once');
});
test('mobile: unfinished words at the end of a run are kept; 10 s of silence stops it', () => {
  const { mic, clock, made, texts } = mobileSetup();
  mic.toggle();
  made[0].say([['dolo do patte', false]]);
  made[0].end();
  eq(made.length, 2, 'restarted');
  clock.tick(10000);
  eq([mic.isOn(), texts], [false, ['dolo do patte']], 'silence: stopped, text kept');
});
test('mobile: "no-speech" between runs restarts quietly; a blocked mic stops with "not-allowed" (no restart)', () => {
  const { mic, clock, made, errors } = mobileSetup();
  mic.toggle();
  clock.tick(5000);
  fail(made[0], 'no-speech');
  eq([made.length, mic.isOn(), errors], [2, true, []], 'no-speech: restarted, nothing reported');
  fail(made[1], 'not-allowed');
  eq([made.length, mic.isOn(), errors], [2, false, ['not-allowed']], 'blocked: stopped and reported');
});
test('mobile errors are reported by code: service-not-allowed (iPhone dictation off), network, audio-capture', () => {
  for (const code of ['service-not-allowed', 'network', 'audio-capture']) {
    const { mic, made, errors } = mobileSetup();
    mic.toggle();
    fail(made[0], code);
    eq([errors, mic.isOn()], [[code], false], code);
  }
});
test('fallback: two failures in a row (a run that ends at once with nothing heard) -> onUnavailable once', () => {
  const { mic, made, unavailable } = mobileSetup({ mobile: false });
  mic.toggle(); made[0].end();
  eq(unavailable, [], 'one failure is not enough');
  mic.toggle(); made[1].end();
  eq(unavailable, ['ended'], 'second failure: switch to keyboard dictation');
});
test('fallback: start() refused twice -> onUnavailable; a session that heard words resets the count', () => {
  let throwIt = true;
  const { FakeRec, made } = fakeRecognition();
  class Refusing extends FakeRec { start() { if (throwIt) throw new Error('not allowed here'); super.start(); } }
  const { mic, unavailable, errors } = mobileSetup({ SpeechRec: Refusing });
  eq(mic.toggle(), false, 'refused');
  throwIt = false;
  mic.toggle();
  const rec = made.find(r => r.started);
  rec.say([['dolo', true]]);
  mic.toggle();
  throwIt = true;
  mic.toggle();
  eq([unavailable, errors.length], [[], 2], 'count reset by the session that worked');
  mic.toggle();
  eq(unavailable, ['start']);
});
test('mobile: a fatal error twice -> onUnavailable (e.g. iPhone with Siri dictation off)', () => {
  const { mic, made, unavailable } = mobileSetup();
  mic.toggle(); fail(made[0], 'service-not-allowed');
  mic.toggle(); fail(made[1], 'service-not-allowed');
  eq(unavailable, ['service-not-allowed']);
});

test('every error code reaches onError, "aborted" too unless the chemist stopped it; all events go to onEvent', () => {
  const events = [];
  const { mic, made, errors } = mobileSetup({ mobile: false, onEvent: (n, d) => events.push(n) });
  mic.toggle();
  made[0].onstart(); made[0].onaudiostart(); made[0].onsoundstart(); made[0].onspeechstart(); made[0].onnomatch();
  fail(made[0], 'aborted');                         // the browser aborted by itself
  eq(errors, ['aborted'], 'aborted by the browser is shown');
  eq(events, ['start() called', 'start', 'audiostart', 'soundstart', 'speechstart', 'nomatch', 'error', 'end'], 'events');
  mic.toggle();
  made[1].onerror({ error: 'aborted' });
  mic.toggle();                                     // the chemist tapped off
  eq(errors, ['aborted', 'no-speech'], 'aborted after our own stop is not an error (nothing said: "Kuch suna nahi")');
  for (const code of ['not-allowed', 'service-not-allowed', 'network', 'no-speech', 'audio-capture']) {
    const x = mobileSetup({ mobile: false });
    x.mic.toggle();
    fail(x.made[0], code);
    eq(x.errors, [code], code);
  }
});

/* ---------------- Android lifecycle: a new recognizer per tap, release, no double start ---------------- */

// A recognizer that records abort() and, optionally, never sends onend after stop() (some Android builds).
function lifecycleSetup(opts) {
  const o = opts || {};
  const made = [];
  class Rec {
    constructor() { this.started = 0; this.stopped = 0; this.aborted = 0; made.push(this); }
    start() { if (this.started) throw new Error("InvalidStateError: recognition has already started"); this.started++; }
    stop() { this.stopped++; if (!o.noEnd) this.end(); }
    abort() { this.aborted++; }
    end() { if (!this.ended) { this.ended = true; if (this.onend) this.onend(); } }
    say(results) { this.onresult({ results: results.map(([text, isFinal]) => Object.assign([{ transcript: text }], { isFinal })) }); }
  }
  const clock = fakeClock();
  const texts = [], states = [];
  const mic = M.createMic({ SpeechRec: Rec, mobile: true, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    settings: () => ({}), lang: () => 'en-IN', onText: t => texts.push(t), onState: s => states.push(s.on) });
  return { mic, clock, made, texts, states };
}

test('Android: a NEW recognizer on every tap, continuous=false, interimResults, maxAlternatives 5, lang from the setting', () => {
  const { mic, made } = lifecycleSetup();
  mic.toggle(); mic.toggle(); mic.toggle();
  eq(made.length, 2, 'two taps on -> two recognizer objects');
  eq(made[0] === made[1], false);
  eq([made[1].continuous, made[1].interimResults, made[1].maxAlternatives, made[1].lang], [false, true, 5, 'en-IN']);
  eq([made[0].onresult, made[0].onend], [null, null], 'the finished one: handlers removed');
});
test('reset() (sign-out / sign-in / tab tap): abort, handlers removed, nothing handed over; the next tap works at once', () => {
  const { mic, made, texts } = lifecycleSetup();
  mic.toggle();
  made[0].say([['dolo do patte', false]]);
  mic.reset('signout');
  eq([mic.isOn(), made[0].aborted, made[0].onresult, texts], [false, 1, null, []]);
  // signed in again, first tap:
  eq(mic.toggle(), true, 'started on the first tap');
  made[1].say([['pan d ek strip', true]]);
  mic.toggle();
  eq(texts, ['pan d ek strip']);
});
test('Android that never sends onend after stop(): the words are handed over after 1.5 s and the recognizer is aborted', () => {
  const { mic, clock, made, texts } = lifecycleSetup({ noEnd: true });
  mic.toggle();
  made[0].say([['dolo 650 do patte', true]]);
  mic.toggle();
  eq(texts, [], 'waiting for onend');
  clock.tick(1500);
  eq([texts, made[0].aborted], [['dolo 650 do patte'], 1]);
  eq(mic.toggle(), true, 'the next tap starts a new recognizer');
  eq(made.length, 2);
});
test('no double start: tapping again before the old recognizer ended aborts it first (no InvalidStateError)', () => {
  const { mic, made, texts } = lifecycleSetup({ noEnd: true });
  mic.toggle();
  made[0].say([['dolo do patte', true]]);
  mic.toggle();                                   // stopped, but onend never came
  eq(mic.toggle(), true, 'started again straight away');
  eq([made.length, made[0].aborted, made[1].started], [2, 1, 1]);
  eq(texts, ['dolo do patte'], 'the earlier words were handed over, once');
});
test('a stuck session (the browser never said "start" in 4 s): the next tap restarts instead of stopping', () => {
  const { mic, clock, made } = lifecycleSetup();
  mic.toggle();
  clock.tick(4500);
  eq(mic.toggle(), true, 'restarted');
  eq([mic.isOn(), made.length, made[0].aborted], [true, 2, 1]);
  made[1].onstart();
  clock.tick(4500);
  mic.toggle();
  eq(mic.isOn(), false, 'a working session is stopped by a tap as usual');
});

console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
process.exit(failed ? 1 : 0);
