/*
 * bills.js — build a bill (all checks first, then FEFO stock), undo one (stock back into its batches),
 * customers (phonetic names: "Sharma ji", "Sharmaji" and "sharma" are one person).
 */
'use strict';
const { store } = require('../db/store');
const P = require('./parser');
const { getItem } = require('./matching');
const { sellableQty, takeFefo, addToBatch, takeFromBatch, syncBatches } = require('./batches');
const { PAYMENT_MODES, computeBill, checkDiscount } = require('./pricing');
const { HttpError, bad, cleanText, round2 } = require('../http/validate');

const UNDO_MS = 30 * 60 * 1000;   // sales can be undone / turned into a bill for 30 minutes

// Phonetic key of a customer name without the polite "ji": "Sharma ji", "Sharmaji" -> "sarma".
function customerKey(name) {
  const n = String(name || '').toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\bji\b/g, ' ')
    .replace(/\s+/g, ' ').trim().replace(/^(.{3,})ji$/, '$1');
  return P.phon(n);
}

// Same first sound as well, so "Varma" does not get "Sharma"'s bill (they score exactly 0.8).
function sameCustomer(name, other) {
  const a = customerKey(name), b = customerKey(other);
  return !!a && !!b && a[0] === b[0] && P.similarity(a, b) >= 0.8;
}

// Keep only a clean dosage: counts 0..10 for morning/afternoon/night, food, days 1..365, a short note.
function cleanDosage(d) {
  if (!d || typeof d !== 'object') return null;
  const count = v => { const n = Number(v); return n >= 0 && n <= 10 ? round2(n) : 0; };
  const out = {
    morning: count(d.morning), afternoon: count(d.afternoon), night: count(d.night),
    food: ['before', 'after', 'empty'].includes(d.food) ? d.food : null,
    days: Number(d.days) >= 1 && Number(d.days) <= 365 ? Math.round(Number(d.days)) : null,
    note: cleanText(d.note, 100)
  };
  const empty = !out.morning && !out.afternoon && !out.night && !out.food && !out.days && !out.note;
  return empty ? null : out;
}

// Packs a line takes from stock (tablets are converted to packs).
const packsOf = (line, item) => (line.unit === 'tab' ? line.qty / ((item && item.packSize) || 1) : line.qty);

// Check a bill body and, when everything is valid, take the stock (first-expiring good batch first).
// Returns the bill without its number and time. Throws HttpError (nothing changed) when something is wrong.
function buildBill(body, now) {
  const lines = body && body.lines;
  if (!Array.isArray(lines) || !lines.length) throw bad('lines must be a non-empty array');
  if (lines.length > 100) throw bad('a bill can have at most 100 lines');
  const type = body.type === 'quick' ? 'quick' : 'bill';

  const prepared = [];
  const needed = new Map();   // id -> total packs needed across all lines
  lines.forEach((line, n) => {
    const item = line && getItem(line.id);
    if (!item) throw bad('line ' + (n + 1) + ': unknown medicine id "' + (line && line.id) + '"');
    const qty = Number(line.qty);
    if (!(qty > 0) || !Number.isFinite(qty)) throw bad('line ' + (n + 1) + ': qty must be greater than 0');
    const unit = line.unit === undefined ? 'pack' : line.unit;
    if (unit !== 'pack' && unit !== 'tab') throw bad('line ' + (n + 1) + ': unit must be "pack" or "tab"');
    const packs = unit === 'tab' ? qty / item.packSize : qty;
    needed.set(item.id, (needed.get(item.id) || 0) + packs);
    prepared.push({ item, qty, unit, packs, dosage: cleanDosage(line.dosage) });
  });

  // Customer, doctor, payment and discount — checked before anything changes. A quick sale is cash, no customer.
  const customer = type === 'quick' ? '' : typeof body.customer === 'string' ? body.customer.replace(/\s+/g, ' ').trim().slice(0, 40) : '';
  const doctor = type === 'quick' ? '' : cleanText(body.doctor, 60);
  const paymentMode = type === 'quick' || body.paymentMode === undefined || body.paymentMode === '' ? 'cash' : String(body.paymentMode);
  if (!PAYMENT_MODES.includes(paymentMode)) throw bad('paymentMode must be cash, upi, card or udhaar');
  if (paymentMode === 'udhaar' && !customer) throw bad('an udhaar bill needs a customer name');
  const subtotalCheck = round2(prepared.reduce((a, x) => a + round2(x.packs * x.item.price), 0));
  const discount = type === 'quick' ? null : checkDiscount(body.discount, subtotalCheck);

  // Only batches that have not expired can be sold.
  for (const [id, packs] of needed) {
    const item = getItem(id);
    const sellable = sellableQty(item, now);
    if (sellable - packs < -1e-9) {
      if (item.stock - packs >= -1e-9) {
        throw new HttpError(409, 'Only expired stock left for ' + item.name + ': ' + round2(sellable) + ' ' + item.pack + '(s) can be sold, ' + round2(packs) + ' needed');
      }
      throw new HttpError(409, 'Not enough stock for ' + item.name + ': ' + round2(sellable) + ' ' + item.pack + '(s) available, ' + round2(packs) + ' needed');
    }
  }

  // Everything checks out: reduce stock.
  const defaultRate = Number(store.db.settings.defaultGstRate) || 0;
  const billLines = prepared.map(({ item, qty, unit, packs, dosage }) => {
    const used = takeFefo(item, packs, now);          // first-expiring batch first
    const first = used[0] || { batch: item.batch || '', expiry: item.expiry || '' };
    return {
      id: item.id, name: item.name, qty, unit, price: item.price, amount: round2(packs * item.price),
      gstRate: item.gstRate === null || item.gstRate === undefined ? defaultRate : item.gstRate,
      batch: used.length > 1 ? used.map(u => u.batch).filter(Boolean).join(' + ') : first.batch, expiry: first.expiry,
      batches: used, rx: item.rx, dosage
    };
  });
  // Every total is worked out here from the stock prices — totals sent by the browser are ignored.
  const money = computeBill(billLines, discount);
  billLines.forEach((l, i) => Object.assign(l, money.lines[i]));
  return {
    type, customer, doctor, paymentMode,
    discount: discount ? { ...discount, amount: money.discountAmount } : null,
    lines: billLines,
    subtotal: money.subtotal, discountAmount: money.discountAmount,
    taxable: money.taxable, cgst: money.cgst, sgst: money.sgst,
    roundOff: money.roundOff, total: money.total
  };
}

// The batches a bill line took (older bills without the list: its batch / expiry and quantity).
function lineBatches(line) {
  if (Array.isArray(line.batches) && line.batches.length) return line.batches;
  return [{ batch: line.batch || '', expiry: line.expiry || '', qty: packsOf(line, getItem(line.id)) }];
}

// Undo: every line's stock goes back into the batch it came from.
function restoreBillStock(bill) {
  bill.lines.forEach(line => {
    const item = getItem(line.id);
    if (item) lineBatches(line).forEach(b => addToBatch(item, b.batch, b.expiry, b.qty));
  });
}

// The opposite of restoreBillStock (used when a conversion fails, so stock ends exactly as before).
function retakeBillStock(bill) {
  bill.lines.forEach(line => {
    const item = getItem(line.id);
    if (!item) return;
    lineBatches(line).forEach(b => takeFromBatch(item, b.batch, b.expiry, b.qty));
    syncBatches(item);
  });
}

const nextBillNo = () => store.db.bills.reduce((max, b) => Math.max(max, b.billNo || 0), 1000) + 1;
const findBill = no => store.db.bills.find(b => String(b.billNo) === String(no));
const canUndo = (bill, now) => now - new Date(bill.time).getTime() <= UNDO_MS;

// The stock now of every item on a bill (the app updates its copies: "Telma 40 ab 32 patte").
const stockNowOf = lines => Object.fromEntries(lines.filter(l => getItem(l.id)).map(l => [l.id, getItem(l.id).stock]));

function localDateKey(d) { return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; }
const isToday = (time, now) => localDateKey(new Date(time)) === localDateKey(now || new Date());

module.exports = { UNDO_MS, customerKey, sameCustomer, cleanDosage, packsOf, buildBill, restoreBillStock, retakeBillStock,
  nextBillNo, findBill, canUndo, stockNowOf, localDateKey, isToday };
