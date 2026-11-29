/*
 * routes/sales.js — today's sales, top sellers (quick-tap chips), udhaar and a customer's last bill.
 */
'use strict';
const { store } = require('../db/store');
const { getItem } = require('../services/matching');
const { sellableQty } = require('../services/batches');
const { UNDO_MS, customerKey, sameCustomer, packsOf, isToday } = require('../services/bills');
const { bad, notFound, clampLimit, round2 } = require('../http/validate');

function register(r) {
  // GET /api/bills/today — server local date, newest first; how many were quick sales and how many bills
  r.get('/api/bills/today', () => {
    const now = new Date();
    const bills = store.db.bills.filter(b => isToday(b.time, now)).reverse();
    const quick = bills.filter(b => b.type === 'quick');
    return {
      bills, total: round2(bills.reduce((s, b) => s + b.total, 0)), count: bills.length,
      quickCount: quick.length, quickTotal: round2(quick.reduce((s, b) => s + b.total, 0)), billCount: bills.length - quick.length,
      undoMinutes: UNDO_MS / 60000
    };
  });

  // GET /api/top-sellers?limit=8 — the medicines sold most (packs over all sales) that can be sold now
  r.get('/api/top-sellers', ({ query }) => {
    const limit = clampLimit(query.get('limit'), 8);
    const sold = new Map();
    store.db.bills.forEach(b => b.lines.forEach(l => {
      const item = getItem(l.id);
      if (item) sold.set(l.id, (sold.get(l.id) || 0) + packsOf(l, item));
    }));
    const now = Date.now();
    const items = [...sold].sort((a, b) => b[1] - a[1]).map(([id, packs]) => ({ item: getItem(id), sold: round2(packs) }))
      .filter(x => sellableQty(x.item, now) > 0).slice(0, limit);
    return { items };
  });

  // GET /api/udhaar?name=Sharma ji — how much this customer owes (all udhaar bills)
  r.get('/api/udhaar', ({ query }) => {
    const name = (query.get('name') || '').trim();
    if (!customerKey(name)) throw bad('name is required');
    const bills = store.db.bills.filter(b => b.paymentMode === 'udhaar' && sameCustomer(name, b.customer));
    return {
      name, count: bills.length, total: round2(bills.reduce((a, b) => a + b.total, 0)),
      bills: bills.map(b => ({ billNo: b.billNo, time: b.time, customer: b.customer, total: b.total }))
    };
  });

  // GET /api/customers/last?name=Sharma ji — that customer's most recent bill, with today's stock for each line.
  r.get('/api/customers/last', ({ query }) => {
    const name = query.get('name');
    if (!customerKey(name)) throw bad('name is required');
    for (let i = store.db.bills.length - 1; i >= 0; i--) {
      const bill = store.db.bills[i];
      if (sameCustomer(name, bill.customer)) return { ...bill, lines: bill.lines.map(l => ({ ...l, item: getItem(l.id) || null })) };
    }
    throw notFound('no earlier bill for this customer');
  });
}

module.exports = { register };
