/*
 * state/sale.js — one sale at a time on the Counter: its id, an Undo snapshot, a full reset, and "Next customer".
 *
 *   startSale(state)            a new sale id; questions of any other sale are dropped
 *   tagQuestion(state, q)       q belongs to the current sale (every bill question is created with it)
 *   dropStaleQuestions(state)   remove questions that belong to an earlier sale
 *   snapshotSale / restoreSale  the lines (and customer, doctor, discount, payment) for Undo
 *   clearSaleScreen(doc)        caption, "You said", the total (₹0) and the line list on screen
 *   createNextCustomer(env)     "Next customer" / "agla": save once if there are lines, then reset; speech stops first
 *
 * Native ES module: the browser imports it and tests/nextcustomer.test.js loads it in Node with fakes.
 */

// A new sale: a fresh id, and nothing pending from the one before.
function startSale(state) {
  state.saleId = (Number(state.saleId) || 0) + 1;
  dropStaleQuestions(state);
  return state.saleId;
}

function tagQuestion(state, q) {
  if (q && q.saleId === undefined) q.saleId = state.saleId || 0;
  return q;
}

// Questions about stock-in, the sheet or a scanned bill carry no sale id and are kept.
function dropStaleQuestions(state) {
  const cur = state.saleId || 0;
  if (Array.isArray(state.questions)) state.questions = state.questions.filter(q => q.saleId === undefined || q.saleId === cur);
  return state.questions;
}

const SALE_KEYS = ['discount', 'paymentMode', 'customer', 'doctor', 'askedDoctor'];

// What Undo needs to put the sale back on screen.
function snapshotSale(state) {
  const snap = { lines: (state.lines || []).map(l => Object.assign({}, l)) };
  SALE_KEYS.forEach(k => { snap[k] = state[k]; });
  return snap;
}

// Put a snapshot back as the current sale (its own fresh sale id). setters: { customer(name), doctor(name) }
// keep the fields on screen in step when the app has them.
function restoreSale(state, snap, setters) {
  if (!snap) return false;
  startSale(state);
  state.lines = snap.lines.map(l => Object.assign({}, l));
  state.questions = (state.questions || []).filter(q => q.saleId === undefined);
  SALE_KEYS.forEach(k => { if (snap[k] !== undefined) state[k] = snap[k]; });
  if (setters && setters.customer) setters.customer(snap.customer || '');
  if (setters && setters.doctor) setters.doctor(snap.doctor || '');
  return true;
}

// The screen parts of a sale that render() does not redraw on its own: what was heard and replied,
// the "You said" echo on the sale card, the total and the line list.
function clearSaleScreen(doc) {
  const byId = id => (doc && typeof doc.getElementById === 'function' ? doc.getElementById(id) : null);
  const heard = byId('heard');
  if (heard) { heard.textContent = '…'; if (heard.dataset) heard.dataset.filled = ''; heard.title = ''; }
  const reply = byId('reply');
  if (reply) reply.textContent = '';
  const echo = byId('counter-heard');
  if (echo) echo.textContent = '';
  const total = byId('counter-total');
  if (total) total.textContent = '₹0';
  const approx = byId('counter-approx');
  if (approx) { approx.hidden = true; approx.textContent = ''; }
  const list = byId('counter-lines');
  if (list) { while (list.firstChild) list.removeChild(list.firstChild); }
  const cap = byId('caption');
  if (cap) { if (cap.classList) cap.classList.remove('show'); cap.hidden = true; }
}

// env: {
//   stopSpeech()            cancel what is being said and anything queued
//   hasLines() -> bool
//   blocked() -> reason|null   (e.g. an expired-only item: the sale is not saved and the counter is not reset)
//   save() -> Promise<bill|false>  saves the sale once as a quick sale (and shows "Saved ₹… · Undo · Bill")
//   reset()                 the full reset of the counter
// }
// run() resolves to { saved: bill|null, reset: bool, blocked?: reason, failed?: true }. Two taps at once run it once.
function createNextCustomer(env) {
  let running = null;
  async function once() {
    env.stopSpeech();
    if (env.hasLines()) {
      const reason = env.blocked ? env.blocked() : null;
      if (reason) return { saved: null, reset: false, blocked: reason };
      const bill = await env.save();
      // Not saved and the lines are still there (the server said no): keep the sale on screen.
      if (!bill && env.hasLines()) return { saved: null, reset: false, failed: true };
      env.reset();
      return { saved: bill || null, reset: true };
    }
    env.reset();
    return { saved: null, reset: true };
  }
  return {
    run() {
      if (running) return running;
      running = once().finally(() => { running = null; });
      return running;
    },
    isRunning: () => !!running
  };
}

export { startSale, tagQuestion, dropStaleQuestions, snapshotSale, restoreSale, clearSaleScreen, createNextCustomer };
