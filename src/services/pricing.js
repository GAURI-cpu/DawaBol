/*
 * pricing.js — bill maths on the server: discount, GST (MRP already includes GST), round off.
 * The browser shows the same sum (screens/counter), but the saved bill always uses these numbers.
 */
'use strict';
const { bad, round2 } = require('../http/validate');

const GST_RATES = [0, 5, 12, 18, 28];
const PAYMENT_MODES = ['cash', 'upi', 'card', 'udhaar'];

// Price of one tablet/unit, so packs of different sizes can be compared fairly.
const unitPrice = item => item.price / (item.packSize || 1);

// Every money figure of a bill, worked out in paise (whole numbers) so the parts always add up exactly.
//   lines: [{ amount, gstRate }]   discount: { type: "percent"|"flat", value } or null
// Returns { lines: [{ discount, net, taxable, cgst, sgst }], subtotal, discountAmount, taxable, cgst, sgst, roundOff, total }.
function computeBill(lines, discount) {
  const paise = n => Math.round(n * 100);
  const amounts = lines.map(l => paise(l.amount));
  const subtotal = amounts.reduce((a, b) => a + b, 0);

  let off = 0;
  if (discount) off = discount.type === 'percent' ? Math.round(subtotal * discount.value / 100) : paise(discount.value);
  off = Math.min(off, subtotal);

  // Share the discount across lines in proportion to their amounts; the last line takes the remainder.
  let given = 0;
  const out = amounts.map((amt, i) => {
    const share = i === amounts.length - 1 ? off - given : (subtotal ? Math.round(off * amt / subtotal) : 0);
    given += share;
    const net = amt - share;
    const taxable = Math.round(net / (1 + lines[i].gstRate / 100));   // MRP already includes GST
    const gst = net - taxable;
    const cgst = Math.round(gst / 2);
    return { discount: share / 100, net: net / 100, taxable: taxable / 100, cgst: cgst / 100, sgst: (gst - cgst) / 100 };
  });
  const sum = key => Math.round(out.reduce((a, l) => a + l[key] * 100, 0));
  const net = subtotal - off;
  const total = Math.round(net / 100) * 100;                 // nearest rupee
  return {
    lines: out,
    subtotal: subtotal / 100, discountAmount: off / 100,
    taxable: sum('taxable') / 100, cgst: sum('cgst') / 100, sgst: sum('sgst') / 100,
    roundOff: (total - net) / 100, total: total / 100
  };
}

// Check a discount from the request: { type: "percent", value: 0..30 } or { type: "flat", value: 0..subtotal }.
function checkDiscount(d, subtotal) {
  if (d === undefined || d === null || d === '') return null;
  if (typeof d !== 'object') throw bad('discount must be { type, value }');
  const value = Number(d.value);
  if (d.type === 'percent') {
    if (!(value >= 0 && value <= 30)) throw bad('discount percent must be between 0 and 30');
    return value ? { type: 'percent', value } : null;
  }
  if (d.type === 'flat') {
    if (!(value >= 0) || !Number.isFinite(value)) throw bad('flat discount must be 0 or more');
    if (value > subtotal + 1e-9) throw bad('flat discount cannot be more than the subtotal');
    return value ? { type: 'flat', value: round2(value) } : null;
  }
  throw bad('discount type must be "percent" or "flat"');
}

// A GST rate from a request: 0/5/12/18/28, or null (empty) for the shop default.
function checkGstRate(v, allowEmpty) {
  if (allowEmpty && (v === null || v === '')) return null;
  if (!GST_RATES.includes(Number(v))) throw bad(`gstRate must be 0, 5, 12, 18 or 28${allowEmpty ? ' (or empty for the shop default)' : ''}`);
  return Number(v);
}

module.exports = { GST_RATES, PAYMENT_MODES, unitPrice, computeBill, checkDiscount, checkGstRate };
