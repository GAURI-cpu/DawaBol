/*
 * dictation.test.js — the "Type or dictate" box (public/js/voice/dictation.js): text that arrives in a burst
 * (Wispr Flow and other dictation tools) is submitted by itself 1.2 s after it stops; normal typing waits for Enter.
 * The submitted text then goes through the same reading + matching as the mic (checked here on the demo shop).
 * Run:  node tests/dictation.test.js
 */
'use strict';
const D = require('../public/js/voice/dictation.js');
const P = require('../public/js/parser/index.js');
const { store } = require('../src/db/store');
const shops = require('../src/services/shops');
const matching = require('../src/services/matching');

let passed = 0, failed = 0;
const pending = [];
function test(name, fn) {
  pending.push(async () => {
    try { await fn(); passed++; console.log('PASS  ' + name); }
    catch (err) { failed++; console.log('FAIL  ' + name + '\n        ' + err.message); }
  });
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label || 'value'}: expected ${e}, got ${a}`);
}

// A manual clock.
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
function setup() {
  const clock = fakeClock();
  const sent = [];
  const d = D.createDictation({ submit: t => sent.push(t), now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
  return { clock, sent, d };
}
// Type text one character at a time, `gap` ms apart (a person typing).
function typeSlowly(d, clock, text, gap) {
  for (let i = 1; i <= text.length; i++) { d.input(text.slice(0, i)); clock.tick(gap); }
}

// The same reading + matching as the app's handleText() (voice/reading.js -> screens/counter/order.js).
async function order(text) {
  const lexicon = P.buildLexicon(matching.spotLexicon());
  const known = new Set(matching.knownBrandWords());
  const matchMany = async qs => qs.map(q => matching.match(q.q, q.strength));
  const best = await P.chooseReading([{ transcript: text, confidence: 1 }], { known, lexicon, matchMany });
  return P.parseOrder(best.text).map(seg => {
    const spot = P.spotFor(seg, best.spots);
    if (spot) seg.spot = spot;
    const heard = spot && !spot.alias && spot.score < 1 ? matching.match(spot.heard, seg.strength) : null;
    const d = P.decideSpoken(matching.match(seg.spokenName, seg.strength), seg, heard);
    return d.status === 'ok' ? { brand: d.item.brand, strength: d.item.strength, qty: seg.qty } : { ask: true };
  });
}

test('burst (pasted at once): "Dolo 650 do patte, Pan-D ek strip" is submitted by itself 1.2 s after it stops', () => {
  const { clock, sent, d } = setup();
  d.input('Dolo 650 do patte, Pan-D ek strip');
  clock.tick(1100);
  eq(sent, [], 'not before 1.2 s');
  clock.tick(100);
  eq(sent, ['Dolo 650 do patte, Pan-D ek strip'], 'submitted once');
  clock.tick(5000);
  eq(sent.length, 1, 'only once');
});

test('burst typed as fast keystrokes (a dictation tool typing, 2 ms per character) also auto-submits', () => {
  const { clock, sent, d } = setup();
  typeSlowly(d, clock, 'Dolo 650 do patte', 2);
  clock.tick(1200);
  eq(sent, ['Dolo 650 do patte']);
});

test('dictation that continues (two bursts, 0.5 s apart) is submitted once, after the last one', () => {
  const { clock, sent, d } = setup();
  d.input('Dolo 650 do patte,');
  clock.tick(500);
  d.input('Dolo 650 do patte, Pan-D ek strip');
  clock.tick(1199);
  eq(sent, []);
  clock.tick(1);
  eq(sent, ['Dolo 650 do patte, Pan-D ek strip']);
});

test('slow typing (a person, 180 ms per key, with a 2 s pause to think) is never submitted early', () => {
  const { clock, sent, d } = setup();
  typeSlowly(d, clock, 'Dolo 650 ', 180);
  clock.tick(2000);
  typeSlowly(d, clock, 'do patte', 180);
  clock.tick(10000);
  eq(sent, [], 'waits for Enter');
  eq(d.enter('Dolo 650 do patte'), true, 'Enter submits');
  eq(sent, ['Dolo 650 do patte']);
});

test('Enter during a burst submits now and does not submit again later; an emptied box submits nothing', () => {
  const { clock, sent, d } = setup();
  d.input('Pan-D ek strip and more words');
  d.enter('Pan-D ek strip and more words');
  clock.tick(3000);
  eq(sent.length, 1);
  d.input('Dolo 650 do patte, Pan-D ek strip');
  d.input('');
  clock.tick(3000);
  eq(sent.length, 1, 'cleared box: nothing sent');
});

test('keyboard dictation (mic fallback, arm()): words arriving one by one are submitted 1.2 s after they stop', () => {
  const { clock, sent, d } = setup();
  d.arm();
  // The phone keyboard's 🎤 types word by word, ~400 ms apart: never a burst.
  for (const part of ['Dolo', 'Dolo 650', 'Dolo 650 do', 'Dolo 650 do patte']) { d.input(part); clock.tick(400); }
  eq(sent, [], 'not while words still arrive');
  clock.tick(800);
  eq(sent, ['Dolo 650 do patte'], 'submitted after 1.2 s of no change');
  d.input('Pan-D'); clock.tick(300); d.input('Pan-D ek strip');
  clock.tick(1200);
  eq(sent, ['Dolo 650 do patte', 'Pan-D ek strip'], 'stays armed for the next order');
  d.disarm();
  typeSlowly(d, clock, 'Dolo', 200);
  clock.tick(5000);
  eq(sent.length, 2, 'disarmed (keyboard closed): normal typing waits for Enter');
});

test('the auto-submitted text adds 2 items in the demo shop: Dolo 650 x2, Pan-D x1 (same pipeline as the mic)', async () => {
  store.db = shops.demoDb();
  matching.buildMatchIndex();
  const { clock, sent, d } = setup();
  d.input('Dolo 650 do patte, Pan-D ek strip');
  clock.tick(1200);
  eq(sent.length, 1);
  eq(await order(sent[0]), [{ brand: 'Dolo', strength: '650', qty: 2 }, { brand: 'Pan-D', strength: '', qty: 1 }]);
});

(async () => {
  for (const run of pending) await run();
  console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
  process.exit(failed ? 1 : 0);
})();
