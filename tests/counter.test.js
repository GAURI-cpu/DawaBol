/*
 * counter.test.js — checks public/js/state/counter.js: when the "Kitna hua?" counter saves a quick sale by itself,
 * rounding, and the total said in Hindi / Hinglish words.
 * Run:  node tests/counter.test.js       (fake timers: time moves only with clock.tick)
 */
const C = require('../public/js/state/counter.js');

let passed = 0, failed = 0;
const queue = [];
function test(name, fn) { queue.push([name, fn]); }
function eq(actual, expected, label) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label || 'value'}: expected ${e}, got ${a}`);
}

function fakeClock() {
  let t = 0, nextId = 1;
  const timers = new Map();
  return {
    now: () => t,
    setTimeout: (f, ms) => { const id = nextId++; timers.set(id, { at: t + ms, f }); return id; },
    clearTimeout: id => timers.delete(id),
    async tick(ms) {
      const end = t + ms;
      for (;;) {
        let next = null;
        for (const [id, x] of timers) if (x.at <= end && (!next || x.at < next[1].at)) next = [id, x];
        if (!next) break;
        timers.delete(next[0]);
        t = next[1].at;
        next[1].f();
        await Promise.resolve(); await Promise.resolve();
      }
      t = end;
      await Promise.resolve(); await Promise.resolve();
    }
  };
}

// The counter as the app drives it: lines, open questions, expired items; save() clears the sale.
function setup(opts) {
  const clock = fakeClock();
  const sale = { lines: 0, pending: 0, expired: 0 };
  const saves = [], blocked = [];
  const auto = C.createAutoSave({
    now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    settings: () => Object.assign({}, opts || {}),
    status: () => ({ ...sale }),
    save: async ({ skipPending, reason }) => {
      saves.push({ reason, skipPending, lines: sale.lines });
      sale.lines = 0; sale.pending = 0;
      return true;
    },
    onBlocked: r => blocked.push(r)
  });
  // "Dolo do, Pan-D ek" said: lines change and the total is shown.
  const order = n => { sale.lines += n; auto.changed(); auto.totalShown(); };
  return { clock, sale, saves, blocked, auto, order };
}

test('next order 6 s after the total: the current sale is saved once, before the new order', async () => {
  const { clock, saves, auto, order } = setup();
  order(2);
  await clock.tick(5000);
  eq(await auto.beforeOrder(false), false, 'not yet at 5 s');
  await clock.tick(1000);
  eq(await auto.beforeOrder(false), true, 'saved at 6 s');
  eq(await auto.beforeOrder(false), false, 'nothing left to save');
  eq(saves.map(s => [s.reason, s.lines]), [['newOrder', 2]]);
});

test('"aur …" / removals add to the same sale (no save even after 6 s)', async () => {
  const { clock, saves, auto, order } = setup();
  order(1);
  await clock.tick(20000);
  eq(await auto.beforeOrder(true), false);
  eq(saves.length, 0);
});

test('"agla" / Next customer saves at once, exactly once (double tap)', async () => {
  const { saves, auto, order } = setup();
  order(3);
  const [a, b] = await Promise.all([auto.next(), auto.next()]);
  eq([a, b], [true, false]);
  eq(saves.map(s => s.reason), ['next']);
});

test('inactivity: saved 60 s after the last change, once; a change restarts the clock', async () => {
  const { clock, saves, auto, order } = setup();
  order(1);
  await clock.tick(50000);
  order(1);                                  // "aur Pan-D" at 50 s
  await clock.tick(59999);
  eq(saves.length, 0, 'not before 60 s after the last change');
  await clock.tick(1);
  eq(saves.map(s => [s.reason, s.lines]), [['idle', 2]]);
  await clock.tick(300000);
  eq(saves.length, 1, 'only once');
});

test('inactivity setting (30 s) is respected', async () => {
  const { clock, saves, order } = setup({ idleMs: 30000 });
  order(1);
  await clock.tick(30000);
  eq(saves.length, 1);
});

test('an empty counter is never saved', async () => {
  const { clock, saves, auto } = setup();
  auto.changed();
  await clock.tick(120000);
  eq(await auto.next(), false);
  eq(saves.length, 0);
});

test('a pending question blocks auto-save until it is answered', async () => {
  const { clock, sale, saves, blocked, auto, order } = setup();
  order(1);
  sale.pending = 1; auto.questionAsked();    // "Azithral 250 ya 500?"
  await clock.tick(6000);
  eq(await auto.beforeOrder(false), false, 'new order does not save');
  eq(await auto.next(), false, '"agla" does not save');
  eq(blocked.includes('pending'), true, 'told why');
  await clock.tick(30000);
  sale.pending = 0; sale.lines += 1; auto.questionsCleared(); auto.changed(); auto.totalShown();   // answered: "500"
  eq(await auto.next(), true, 'saves after the answer');
  eq([saves.length, saves[0].skipPending, saves[0].lines], [1, false, 2]);
});

test('a question left open: after 60 s the sale is saved without that item ("1 item skipped")', async () => {
  const { clock, sale, saves, auto, order } = setup();
  order(2);
  sale.pending = 1; auto.questionAsked();
  await clock.tick(59999);
  eq(saves.length, 0);
  await clock.tick(1);
  eq(saves.map(s => [s.reason, s.skipPending, s.lines]), [['idle', true, 2]]);
});

test('an expired-only item blocks every save until it is removed', async () => {
  const { clock, sale, saves, blocked, auto, order } = setup();
  order(2);
  sale.expired = 1;
  await clock.tick(120000);
  eq(await auto.next(), false);
  eq(saves.length, 0);
  eq(blocked.includes('expired'), true);
  sale.expired = 0; sale.lines = 1; auto.changed();          // removed
  eq(await auto.next(), true);
});

test('rounding: none / nearest ₹1 / ₹5 / ₹10', async () => {
  eq([C.roundTotal(267.4, 'none'), C.roundTotal(267.4, '1'), C.roundTotal(267.5, '1'), C.roundTotal(267.4, '5'),
    C.roundTotal(267.4, '10'), C.roundTotal(265, '10'), C.roundTotal(262.4, '5')], [267.4, 267, 268, 265, 270, 270, 260]);
});

test('the total in words: Hinglish "do sau sadsath", Hindi "दो सौ सड़सठ", English digits', async () => {
  eq(C.numberWords(267, 'hinglish'), 'do sau sadsath');
  eq(C.numberWords(267, 'hi'), 'दो सौ सड़सठ');
  eq(C.numberWords(267, 'en'), '267');
  eq(C.numberWords(1550, 'hinglish'), 'ek hazaar paanch sau pachaas');
  eq(C.numberWords(99, 'hi'), 'निन्यानवे');
  eq(C.numberWords(125000, 'hinglish'), 'ek laakh pachchees hazaar');
  eq(C.numberWords(0, 'hinglish'), 'shunya');
});

(async () => {
  for (const [name, fn] of queue) {
    try { await fn(); passed++; console.log('PASS  ' + name); }
    catch (err) { failed++; console.log('FAIL  ' + name + '\n        ' + err.message); }
  }
  console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
  process.exit(failed ? 1 : 0);
})();
