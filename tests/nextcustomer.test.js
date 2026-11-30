/*
 * nextcustomer.test.js — "Next customer", one handleText per mic session, and no repeated speech, without a browser.
 * Run:  node tests/nextcustomer.test.js
 *
 * Loads public/js/state/sale.js, voice/speech.js and voice/recognition.js with fakes: a fake speechSynthesis
 * (records speak / cancel), a fake SpeechRecognition, a fake clock, a small fake DOM (elements by id) and a
 * fake server that keeps stock counts and saved sales.
 */
const S = require('../public/js/state/sale.js');
const V = require('../public/js/voice/speech.js');
const M = require('../public/js/voice/recognition.js');

let passed = 0, failed = 0;
const queue = [];
function test(name, fn) { queue.push([name, fn]); }
function eq(actual, expected, label) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label || 'value'}: expected ${e}, got ${a}`);
}

function fakeClock() {
  let t = 1000000, nextId = 1;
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

// Elements by id with the bits the counter uses (textContent, dataset, hidden, classList, children).
function fakeDocument(ids) {
  const els = {};
  ids.forEach(id => {
    const classes = new Set();
    els[id] = {
      id, textContent: '', dataset: {}, hidden: false, title: '', children: [],
      get firstChild() { return this.children[0] || null; },
      appendChild(c) { this.children.push(c); return c; },
      removeChild(c) { this.children.splice(this.children.indexOf(c), 1); return c; },
      classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c) }
    };
  });
  return { getElementById: id => els[id] || null, els };
}

// A fake speechSynthesis + the real speaker (voice/speech.js).
function fakeVoice(clock) {
  const rec = { spoken: [], cancels: 0 };
  function Utterance(text) { this.text = text; }
  const voice = V.createVoice({
    synth: { cancel() { rec.cancels++; }, speak(u) { rec.spoken.push(u.text); } },
    Utterance, storage: null, now: clock ? clock.now : undefined
  });
  return { rec, voice };
}

// The shop's server: stock counts, saved sales, POST a sale (stock down) and DELETE it (stock back).
function fakeServer() {
  const stock = { D650: 10, PAND: 5 };
  const bills = [];
  let no = 0;
  return {
    stock, bills,
    async post(lines) {
      lines.forEach(l => { stock[l.id] -= l.qty; });
      const bill = { billNo: 'Q' + (++no), total: lines.reduce((a, l) => a + l.qty * l.price, 0), lines: lines.map(l => ({ ...l })) };
      bills.push(bill);
      return bill;
    },
    async remove(billNo) {
      const i = bills.findIndex(b => b.billNo === billNo);
      if (i < 0) return false;
      bills[i].lines.forEach(l => { stock[l.id] += l.qty; });
      bills.splice(i, 1);
      return true;
    }
  };
}

const DOM_IDS = ['heard', 'reply', 'counter-heard', 'counter-total', 'counter-approx', 'counter-lines', 'caption'];
const line = (id, qty, price) => ({ key: id + qty, item: { id, price }, qty, unit: 'pack' });

// The counter as the app wires it (screens/counter/quick.js), on fakes.
function counterApp() {
  const clock = fakeClock();
  const doc = fakeDocument(DOM_IDS);
  const { rec, voice } = fakeVoice(clock);
  const server = fakeServer();
  const state = { saleId: 1, lines: [], questions: [], discount: null, paymentMode: 'cash', customer: '', doctor: '', askedDoctor: false };
  const toasts = [];
  let lastQuick = null;
  // What the sale looks like on screen while it is being made.
  function showSale(heard, reply) {
    doc.els.heard.textContent = heard; doc.els.heard.dataset.filled = '1';
    doc.els.reply.textContent = reply;
    doc.els['counter-heard'].textContent = '“' + heard + '”';
    const total = state.lines.reduce((a, l) => a + l.qty * l.item.price, 0);
    doc.els['counter-total'].textContent = '₹' + total;
    doc.els['counter-lines'].children = state.lines.map(l => ({ text: l.item.id }));
    doc.els.caption.classList.add('show');
    voice.speak(reply);
  }
  function reset() {
    S.startSale(state);
    state.lines = []; state.questions = []; state.discount = null; state.customer = ''; state.doctor = '';
    S.clearSaleScreen(doc);
  }
  async function save() {
    const snap = S.snapshotSale(state);
    const bill = await server.post(state.lines.map(l => ({ id: l.item.id, qty: l.qty, price: l.item.price })));
    lastQuick = { bill, snap };
    toasts.push(`Saved ₹${bill.total} · Undo · Bill`);
    return bill;
  }
  const next = S.createNextCustomer({
    stopSpeech: () => voice.clear(),
    hasLines: () => state.lines.length > 0,
    blocked: () => null,
    save, reset
  });
  async function undo() {
    voice.clear();
    const { bill, snap } = lastQuick;
    lastQuick = null;
    if (!(await server.remove(bill.billNo))) return false;
    if (!state.lines.length) S.restoreSale(state, snap);
    return true;
  }
  return { clock, doc, rec, voice, server, state, toasts, showSale, next, undo };
}

/* ---------------- Next customer ---------------- */

test('Next customer with lines: one saved sale, an empty counter, no pending questions, speech cancelled', async () => {
  const app = counterApp();
  const { state, doc, rec, server } = app;
  state.lines = [line('D650', 2, 30), line('PAND', 1, 120)];
  state.questions.push(S.tagQuestion(state, { id: 1, type: 'choose', options: [{ id: 'AZ250' }, { id: 'AZ500' }] }));
  state.questions.push(S.tagQuestion(state, { id: 2, type: 'notfound', options: [] }));   // a card with "Skip"
  state.discount = { type: 'percent', value: 10 }; state.customer = 'Sharma ji'; state.doctor = 'Dr. Mehta';
  app.showSale('Dolo do patta, Pan D ek', 'Total ₹180');
  const cancelsBefore = rec.cancels;
  // A double tap: the sale is still saved once.
  const [a, b] = await Promise.all([app.next.run(), app.next.run()]);
  eq(server.bills.length, 1, 'one saved sale');
  eq(a.saved.billNo, 'Q1'); eq(b.saved.billNo, 'Q1', 'the second tap shares the first');
  eq([state.lines.length, state.questions.length], [0, 0], 'no lines, no questions');
  eq([state.discount, state.customer, state.doctor], [null, '', ''], 'discount / customer / doctor cleared');
  eq(doc.els['counter-total'].textContent, '₹0', 'total ₹0');
  eq(doc.els['counter-lines'].children.length, 0, 'no lines on screen');
  eq([doc.els.heard.dataset.filled, doc.els.reply.textContent, doc.els['counter-heard'].textContent], ['', '', ''], 'caption and "You said" cleared');
  eq(doc.els.caption.hidden, true, 'caption hidden');
  if (!(rec.cancels > cancelsBefore)) throw new Error('speechSynthesis.cancel() was not called');
  eq(app.toasts, ['Saved ₹180 · Undo · Bill'], 'one toast with the total');
  eq(server.stock, { D650: 8, PAND: 4 }, 'stock taken once');
});

test('Next customer on an empty counter: reset only, nothing saved, no toast', async () => {
  const app = counterApp();
  app.state.questions.push(S.tagQuestion(app.state, { id: 1, type: 'name', options: [] }));
  app.doc.els.reply.textContent = 'Kaunsi dawai?';
  const out = await app.next.run();
  eq([out.saved, out.reset], [null, true]);
  eq(app.server.bills.length, 0, 'no save');
  eq(app.toasts, [], 'no toast');
  eq(app.state.questions.length, 0, 'the question is gone');
  eq(app.doc.els.reply.textContent, '', 'caption cleared');
  if (!app.rec.cancels) throw new Error('speech was not cancelled');
});

test('nothing from the previous customer is spoken again after Next customer', async () => {
  const app = counterApp();
  app.state.lines = [line('D650', 1, 30)];
  app.showSale('Dolo ek', 'Total ₹30');
  await app.next.run();
  // Next customer cancelled speech and forgot the last reply: nothing old is spoken by the reset itself,
  // and the next customer's own "Total ₹30" is said (once) even within 3 s.
  eq(app.rec.spoken, ['Total ₹30'], 'spoken once before Next, nothing during the reset');
  app.voice.speak('Total ₹30');
  eq(app.rec.spoken.length, 2, 'cleared memory: the next customer can hear the same total');
});

test('a server refusal keeps the sale on screen (not reset, no toast)', async () => {
  const app = counterApp();
  app.state.lines = [line('D650', 1, 30)];
  const next = S.createNextCustomer({ stopSpeech: () => {}, hasLines: () => app.state.lines.length > 0, save: async () => false, reset: () => { app.state.lines = []; } });
  const out = await next.run();
  eq([out.failed, out.reset, app.state.lines.length], [true, false, 1]);
});

test('Undo after Next customer: the lines are back on screen and the stock is back', async () => {
  const app = counterApp();
  const { state, server } = app;
  state.lines = [line('D650', 2, 30), line('PAND', 1, 120)];
  state.customer = 'Sharma ji';
  await app.next.run();
  eq(server.stock, { D650: 8, PAND: 4 });
  eq(state.lines.length, 0);
  eq(await app.undo(), true);
  eq(state.lines.map(l => [l.item.id, l.qty]), [['D650', 2], ['PAND', 1]], 'lines restored');
  eq(state.customer, 'Sharma ji', 'customer restored');
  eq(server.stock, { D650: 10, PAND: 5 }, 'stock restored');
  eq(server.bills.length, 0, 'the sale is gone');
});

/* ---------------- Questions belong to one sale ---------------- */

test('questions are tied to the sale id: a reset drops them, stock-in questions stay', () => {
  const state = { saleId: 4, questions: [] };
  state.questions.push(S.tagQuestion(state, { id: 1, type: 'choose' }));
  state.questions.push({ id: 2, type: 'choose', target: 'stockin' });
  const late = S.tagQuestion(state, { id: 3, type: 'qty' });   // made for sale 4, arrives after the reset
  S.startSale(state);
  eq(state.questions.map(q => q.id), [2], 'only the stock-in question is left');
  state.questions.push(late);
  S.dropStaleQuestions(state);
  eq(state.questions.map(q => q.id), [2], 'a late question of the old sale is dropped');
  eq(state.saleId, 5);
});

/* ---------------- One handleText per mic session ---------------- */

function fakeRecognition() {
  const made = [];
  class FakeRec {
    constructor() { made.push(this); }
    start() {}
    stop() { if (this.onend) this.onend(); }
    say(results) { this.onresult({ results: results.map(([text, isFinal]) => Object.assign([{ transcript: text }], { isFinal })) }); }
  }
  return { FakeRec, made };
}
function micSetup() {
  const clock = fakeClock();
  const { FakeRec, made } = fakeRecognition();
  const texts = [];
  const mic = M.createMic({ SpeechRec: FakeRec, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    settings: () => ({}), lang: () => 'hi-IN', onText: t => texts.push(t) });
  return { mic, clock, made, texts };
}

test('a duplicate final transcript is processed once (late onresult / second onend ignored)', () => {
  const { mic, made, texts } = micSetup();
  mic.toggle();
  made[0].say([['Dolo 650 do patta', true]]);
  mic.toggle();                                     // stop -> onend -> handed over
  // The finished recognizer's handlers are removed (and it is aborted): a late result or a second onend
  // cannot reach the app at all.
  eq([made[0].onresult, made[0].onend], [null, null], 'handlers removed');
  if (made[0].onresult) made[0].say([['Dolo 650 do patta', true]]);
  if (made[0].onend) made[0].onend();
  eq(texts, ['Dolo 650 do patta'], 'handed over once');
});

test('the same final text from a new session within 2 s is dropped; after 2 s it is a new order', () => {
  const { mic, clock, made, texts } = micSetup();
  mic.toggle(); made[0].say([['Pan D ek', true]]); mic.toggle();
  clock.tick(500);
  mic.toggle(); made[1].say([['pan d  ek', true]]); mic.toggle();
  eq(texts, ['Pan D ek'], 'repeat within 2 s dropped');
  clock.tick(2500);
  mic.toggle(); made[2].say([['Pan D ek', true]]); mic.toggle();
  eq(texts, ['Pan D ek', 'Pan D ek'], 'said again later: handled');
  const ids = new Set(); mic.toggle(); ids.add(mic.sessionId()); mic.toggle(); mic.toggle(); ids.add(mic.sessionId()); mic.toggle();
  eq(ids.size, 2, 'each session has its own id');
});

/* ---------------- speak(): no repeats ---------------- */

test('the same reply is not spoken twice (re-render / tab change within 8 s); a new reply cancels the old one', () => {
  const clock = fakeClock();
  const { rec, voice } = fakeVoice(clock);
  voice.speak('Total ₹69');
  voice.speak('Total ₹69');                 // a re-render
  clock.tick(1500);
  voice.speak('Total ₹69');                 // a tab change
  eq(rec.spoken, ['Total ₹69'], 'once');
  const cancels = rec.cancels;
  voice.speak('Azithral 250 ya 500?');
  eq(rec.spoken.length, 2);
  eq(rec.cancels, cancels + 1, 'previous speech cancelled before speaking');
  clock.tick(5000);
  voice.speak('Azithral 250 ya 500?');      // the same question again within 8 s: not repeated
  eq(rec.spoken.length, 2, 'not repeated within 8 s');
  clock.tick(3100);
  voice.speak('Azithral 250 ya 500?');      // asked again on purpose, later
  eq(rec.spoken.length, 3);
});

test('clear(): speech cancelled and the queue forgotten (Next customer, Undo, Cancel, mic on)', () => {
  const clock = fakeClock();
  const { rec, voice } = fakeVoice(clock);
  voice.speak('Saved');
  const before = rec.cancels;
  voice.clear();
  eq(rec.cancels, before + 1, 'cancel() called');
  voice.speak('Saved');
  eq(rec.spoken, ['Saved', 'Saved'], 'after clear the same words can be said for the next sale');
});

(async () => {
  for (const [name, fn] of queue) {
    try { await fn(); passed++; console.log('PASS  ' + name); }
    catch (err) { failed++; console.log('FAIL  ' + name + '\n        ' + err.message); }
  }
  console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
  process.exit(failed ? 1 : 0);
})();
