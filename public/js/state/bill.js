/*
 * state/bill.js — the sale being built: lines, quantities, line amounts and the GST / discount totals (same sum as the server).
 */
import * as P from '../parser/index.js';
import { askQty } from '../screens/counter/questions.js';
import { state } from './store.js';
import { round2 } from '../ui/format.js';

// Line amount: packs × price, or tablets ÷ pack size × price.
export function lineAmount(line) {
  const packs = line.unit === 'tab' ? line.qty / (line.item.packSize || 1) : line.qty;
  return round2(packs * line.item.price);
}

// GST % of an item: its own rate, else the shop's default.
export function gstRateOf(item) {
  if (item.gstRate !== null && item.gstRate !== undefined && item.gstRate !== '') return Number(item.gstRate);
  const d = Number(state.settings.defaultGstRate);
  return Number.isFinite(d) ? d : 5;
}

// Subtotal, discount, taxable value, CGST, SGST, round off and total for the current bill.
// MRP already includes GST. Worked in paise so the parts add up; the server does the same sum.
export function computeTotals() {
  const amounts = state.lines.map(l => Math.round(lineAmount(l) * 100));
  const subtotal = amounts.reduce((a, b) => a + b, 0);
  let off = 0;
  if (state.discount) off = state.discount.type === 'percent' ? Math.round(subtotal * state.discount.value / 100) : Math.round(state.discount.value * 100);
  off = Math.min(off, subtotal);
  let given = 0, taxable = 0, cgst = 0, sgst = 0;
  amounts.forEach((amt, i) => {
    const share = i === amounts.length - 1 ? off - given : (subtotal ? Math.round(off * amt / subtotal) : 0);
    given += share;
    const net = amt - share;
    const tx = Math.round(net / (1 + gstRateOf(state.lines[i].item) / 100));
    const c = Math.round((net - tx) / 2);
    taxable += tx; cgst += c; sgst += net - tx - c;
  });
  const net = subtotal - off;
  const total = Math.round(net / 100) * 100;
  return { subtotal: subtotal / 100, discountAmount: off / 100, taxable: taxable / 100, cgst: cgst / 100, sgst: sgst / 100,
    roundOff: (total - net) / 100, total: total / 100 };
}

export function billTotal() { return computeTotals().total; }

/* ================================================================ *
 * Bill lines
 * ================================================================ */

// Add an item to the bill; if the same item with the same unit is there, add to its quantity.
export function addLine(item, qty, unit) {
  // Remembered for the reply ("डोलो 650, 2 पत्ते जोड़ दिए"): finishReply() says it once and clears it.
  state.justAdded.push({ item, qty, unit });
  const existing = state.lines.find(l => l.item.id === item.id && l.unit === unit);
  if (existing) { existing.qty = round2(existing.qty + qty); return existing; }
  const line = { key: state.nextKey++, item, qty, unit };
  state.lines.push(line);
  return line;
}

// Add the item a spoken segment asked for. If no quantity was said, add 1 (or keep the
// existing line as it is) and ask "kitne patte?".  `first` puts that question at the front.
export function addFromSegment(item, segment, first) {
  const unit = segment.unit || 'pack';
  // Expired stock is still added (the chemist decides), but the reply warns: "Crocin 500 expired hai — dusra batch dekhiye."
  if (P.expiredStock(item, new Date()) && !state.expiryNotes.some(x => x.id === item.id)) state.expiryNotes.push(item);
  if (!segment.qtyMissing) {
    const added = addLine(item, segment.qty, unit);
    if (segment.dosage) added.dosage = segment.dosage;
    return added;
  }
  const existing = state.lines.find(l => l.item.id === item.id && l.unit === unit);
  const line = existing || addLine(item, 1, unit);
  if (segment.dosage) line.dosage = segment.dosage;
  askQty(line, first);
  return line;
}

// Set a line's quantity (removes the line at 0) and drop its pending quantity question.
export function setQty(line, qty) {
  if (!(qty > 0)) return removeLine(line.key);
  line.qty = round2(qty);
  state.questions = state.questions.filter(q => !(q.type === 'qty' && q.lineKey === line.key));
}

// Remove a line and any question about it.
export function removeLine(key) {
  state.lines = state.lines.filter(l => l.key !== key);
  state.stockIn = state.stockIn.filter(l => l.key !== key);
  state.questions = state.questions.filter(q => !(q.type === 'qty' && q.lineKey === key));
}

// A line by key, on the bill or on the stock-in card.
export function findLine(key) {
  return state.lines.find(l => l.key === key) || state.stockIn.find(l => l.key === key);
}

// Packs a line takes from stock (tablets are converted to packs).
export function packsNeeded(line) {
  return line.unit === 'tab' ? line.qty / (line.item.packSize || 1) : line.qty;
}

// The bill line whose brand sounds like a spoken name ("dolo" -> Dolo 650 Tablet).
export function lineByName(name) {
  const key = P.phon(name);
  let best = null, bestScore = 0.7;
  state.lines.forEach(l => {
    const s = P.similarity(key, P.phon(l.item.brand || l.item.name));
    if (s > bestScore) { best = l; bestScore = s; }
  });
  return best;
}
