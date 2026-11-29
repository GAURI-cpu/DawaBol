/*
 * screens/counter/snapshot.js — getBill(): a plain snapshot of the sale for tests and debugging (window.PharmiApp.getBill).
 */
import { dosageText } from './dosage.js';
import { warningText } from './order.js';
import { promptFor } from './questions.js';
import { billTotal, computeTotals, lineAmount, packsNeeded } from '../../state/bill.js';
import { state } from '../../state/store.js';
import { $ } from '../../ui/dom.js';
import { displayName, money } from '../../ui/format.js';
import { voiceOut } from '../../voice/reply.js';

// A snapshot of the bill for tests and debugging.
export function getBill() {
  return {
    lines: state.lines.map(l => ({
      id: l.item.id, name: displayName(l.item), qty: l.qty, unit: l.unit, price: l.item.price, amount: lineAmount(l)
    })),
    total: billTotal(),
    questions: state.questions.map(q => ({
      type: q.type, prompt: promptFor(q), options: (q.options || []).map(o => `${displayName(o)} (${o.id})`)
    })),
    saved: state.saved ? { billNo: state.saved.billNo, total: state.saved.total } : null,
    cheaper: state.lines.filter(l => l.subs && l.subs.length)
      .map(l => `${displayName(l.item)} -> ${displayName(l.subs[0])} saves ${money(l.subs[0].saves)}/${l.subs[0].per}`),
    warnings: state.warnings.map(warningText),
    reply: $('reply').textContent,
    doctor: state.doctor, paymentMode: state.paymentMode, discount: state.discount,
    totals: state.lines.length ? computeTotals() : null,
    dosages: state.lines.filter(l => l.dosage).map(l => `${displayName(l.item)}: ${dosageText(l.dosage)}`),
    customer: state.customer,
    stockIn: state.stockIn.map(l => ({ id: l.item.id, name: displayName(l.item), qty: l.qty, unit: l.unit, batch: l.batch, expiry: l.expiry, price: l.price })),
    newItem: state.newItem ? Object.assign({}, state.newItem, { existing: state.newItem.existing ? state.newItem.existing.id : null }) : null,
    info: state.info,
    outOfStock: state.lines.filter(l => packsNeeded(l) > l.item.stock).map(l => displayName(l.item)),
    voiceMode: voiceOut.getMode(),
    check: state.check ? { reading: state.check.reading, rows: state.check.rows.map(r => ({ spoken: r.spokenName, status: r.status,
      name: r.availability && r.availability.name, level: r.availability && r.availability.status,
      give: r.availability && r.availability.give, alternatives: r.availability ? r.availability.alternatives.map(a => a.name) : [],
      chosenAlt: r.chosenAlt && r.chosenAlt.name })) } : null,
    sheet: state.sheet ? { id: state.sheet.id, title: state.sheet.title, addedToStock: state.sheet.addedToStock,
      rows: state.sheet.rows.map(({ key, ...r }) => r) } : null
  };
}
