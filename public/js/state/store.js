/*
 * state/store.js — the single app state. Every screen reads it; changes go through the screen modules,
 * then render() (screens/counter/render.js) or the tab's own load / render function draws them.
 *   subscribe('alerts', fn) / emit('alerts', data): small notifications between screens (badge count, data changed).
 */
/* ================================================================ *
 * State
 * ================================================================ */

export const state = {
  saleId: 1,          // the sale on the Counter now: bill questions carry it (state/sale.js)
  lines: [],          // [{ key, item, qty, unit }]   unit = "pack" | "tab"
  questions: [],      // [{ id, type: "choose"|"qty"|"notfound", ... }] — the first one is asked
  saved: null,        // the last saved bill (from the server), while the "saved" card is shown
  listening: false,
  nextKey: 1,
  discount: null,            // { type: "percent"|"flat", value } or null
  paymentMode: 'cash',       // cash | upi | card | udhaar
  doctor: '',                // "Dr. Mehta"
  askedDoctor: false,        // the Rx doctor question is asked only once per bill
  settings: { defaultGstRate: 5, paper: 'A5' },   // shop details (loaded from the server)
  stockIn: [],               // purchase lines waiting for confirm: [{ key, item, qty, unit, batch, expiry, price }]
  newItem: null,             // new-medicine card values (or null)
  focus: 'bill',             // what the chemist worked on last: "bill" or "stockin" (for replies and "haan")
  customer: '',              // optional customer name for this bill ("Sharma ji")
  info: null,                // answer panel for shop questions: { title, rows: [text] }
  warnings: [],              // double-dose warnings from /api/check
  spokenWarnings: new Set(), // ingredients already warned about out loud (once per bill)
  expiryNotes: [],           // items just added whose stock has expired: warned about in the next reply
  justAdded: [],             // lines added since the last reply: { item, qty, unit }
  lastCheckKey: '',          // ids last sent to /api/check
  step: 'bill',              // "bill" (lines + total + Next) or "checkout" (payment, customer, tax, Save)
  view: 'counter',           // the open tab: counter | stock | alerts | today
  stockPane: 'list',         // the Stock tab's pane: list | sheet (voice sheet)
  check: null,               // parchi check in progress: { reading, rows }
  sheet: null,               // the voice sheet (Stock › Sheet)
  sheetConfirmNew: false,    // "naya sheet" waits for a yes
  sheetQuestions: [],        // "which Telma?" for sheet rows (kept apart from the bill's questions)
  convertFrom: null,         // "Bill do": the quick sale (bill number) being turned into a customer bill
  afterSave: null,           // "print karo" / "WhatsApp bhejo" said before saving: done right after the save
  lastQuick: null,           // the quick sale saved last: { bill, at } ("undo" within 10 s, "bill banao")
  scan: null,                // a scanned purchase bill being reviewed (screens/stock/scan.js)
  queue: Promise.resolve()   // makes sure one utterance is finished before the next starts
};

// Screen-only flags shared by several modules (what is open, counters for ids).
export const ui = {
  expandedKey: null,
  cheaperKey: null,
  warnOpen: false,
  taxOpen: false,
  nextQuestionId: 1,
  doseEditKey: null,
  sheetTimer: null,
  typeSticky: false,
  stockDirty: true,
  micTest: null      // first-run mic test: { live(text), final(text) } takes what is heard instead of the order flow
};

// On the voice sheet every utterance is a purchase row (Stock tab, Sheet pane).
export const sheetActive = () => state.view === 'stock' && state.stockPane === 'sheet';

// Tiny publish / subscribe for things several screens care about ("alerts" counts, "stock" changed, "sales" changed).
const listeners = new Map();
export function subscribe(topic, fn) {
  if (!listeners.has(topic)) listeners.set(topic, new Set());
  listeners.get(topic).add(fn);
  return () => listeners.get(topic).delete(fn);
}
export function emit(topic, data) {
  (listeners.get(topic) || []).forEach(fn => { try { fn(data); } catch (e) { console.error(e); } });
}
