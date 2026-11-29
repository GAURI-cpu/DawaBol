/*
 * alerts.js — what needs the chemist's attention: expiry groups, out of stock, low stock, returns per
 * supplier (expired / soon-expiring batches, grouped by who sold them), the to-order list, MRP changes.
 * summary() gives the counts behind the bell badge on the Alerts tab.
 */
'use strict';
const { store } = require('../db/store');
const { LOW_STOCK, batchesOf, daysLeftOf } = require('./batches');
const { round2, round4 } = require('../http/validate');

const SOON_DAYS = 30;     // expiring within 30 days: give first / return
const WATCH_DAYS = 90;    // the default "expiring" window

// Ids of medicines that were ever sold (a sold-out item that never sold is not worth an alert).
function soldIds() {
  const sold = new Set();
  store.db.bills.forEach(b => b.lines.forEach(l => sold.add(l.id)));
  return sold;
}

// Low stock: between 0 and LOW_STOCK packs, plus sold-out items that were sold before; least first.
function lowStock(limit) {
  const sold = soldIds();
  const items = store.db.stock
    .filter(item => (item.stock > 0 && item.stock < LOW_STOCK) || (item.stock <= 0 && sold.has(item.id)))
    .sort((a, b) => a.stock - b.stock);
  return { total: items.length, items: items.slice(0, limit) };
}

// One entry per batch that expires within `days` (already expired included), soonest first.
function expiringBatches(days, now) {
  const items = [];
  for (const item of store.db.stock) {
    for (const b of batchesOf(item)) {                   // every batch that still has stock
      if (!(b.qty > 0)) continue;
      const left = daysLeftOf(b.expiry, now);
      if (left === null) continue;                       // no expiry recorded
      if (left <= days) items.push({ ...item, batch: b.batch, expiry: b.expiry, batchQty: round4(b.qty), daysLeft: left });
    }
  }
  return items.sort((a, b) => a.daysLeft - b.daysLeft);
}

function expiring(days, limit, now) {
  const items = expiringBatches(days, now || Date.now());
  return { days, total: items.length, items: items.slice(0, limit) };
}

// Who sold us this batch: the newest purchase line with the same item and batch (or expiry).
function supplierIndex() {
  const map = new Map();
  store.db.purchases.forEach(p => p.lines.forEach(l => {
    const supplier = p.supplier || '';
    map.set(`${l.id}|${l.batch || ''}|${l.expiry || ''}`, supplier);
    if (l.batch) map.set(`${l.id}|${l.batch}|`, supplier);
  }));
  return map;
}

// Returns per supplier: expired and soon-expiring batches, grouped by supplier, with their MRP value.
function returnsBySupplier(now) {
  const who = supplierIndex();
  const groups = new Map();
  expiringBatches(SOON_DAYS, now).forEach(x => {
    const supplier = who.get(`${x.id}|${x.batch || ''}|${x.expiry || ''}`) ?? who.get(`${x.id}|${x.batch || ''}|`) ?? '';
    if (!groups.has(supplier)) groups.set(supplier, { supplier, items: [], value: 0 });
    const g = groups.get(supplier);
    g.items.push({ id: x.id, name: x.name, batch: x.batch, expiry: x.expiry, qty: x.batchQty, daysLeft: x.daysLeft, price: x.price });
    g.value = round2(g.value + x.batchQty * x.price);
  });
  // Known suppliers first (biggest value first), "unknown" last.
  return [...groups.values()].sort((a, b) => (a.supplier ? 0 : 1) - (b.supplier ? 0 : 1) || b.value - a.value);
}

// MRP changes in the last 30 days, newest first.
function priceChanges(now) {
  const since = (now || Date.now()) - 30 * 86400000;
  return (store.db.priceChanges || []).filter(x => new Date(x.time).getTime() >= since).slice().reverse();
}

// Everything for the Alerts tab in one answer.
function allAlerts(now) {
  now = now || Date.now();
  const exp = expiringBatches(WATCH_DAYS, now);
  const sold = soldIds();
  const out = [], low = [];
  for (const item of store.db.stock) {
    if (item.stock <= 0 && sold.has(item.id)) out.push(item);
    else if (item.stock > 0 && item.stock < LOW_STOCK) low.push(item);
  }
  low.sort((a, b) => a.stock - b.stock);
  const expiry = {
    expired: exp.filter(x => x.daysLeft < 0),
    soon: exp.filter(x => x.daysLeft >= 0 && x.daysLeft <= SOON_DAYS),
    watch: exp.filter(x => x.daysLeft > SOON_DAYS)
  };
  const alerts = {
    expiry, outOfStock: out.slice(0, 100), lowStock: low.slice(0, 100),
    returns: returnsBySupplier(now), reorder: store.db.reorder.slice().reverse(), priceChanges: priceChanges(now)
  };
  alerts.summary = summaryOf(alerts, out.length, low.length);
  return alerts;
}

function summaryOf(a, outCount, lowCount) {
  const counts = {
    expired: a.expiry.expired.length, soon: a.expiry.soon.length, watch: a.expiry.watch.length,
    outOfStock: outCount, lowStock: lowCount, returns: a.returns.reduce((n, g) => n + g.items.length, 0),
    reorder: a.reorder.length, priceChanges: a.priceChanges.length
  };
  // The bell badge: what needs action today (expired, expiring within 30 days, sold out).
  counts.badge = counts.expired + counts.soon + counts.outOfStock;
  return counts;
}

const summary = now => allAlerts(now).summary;

module.exports = { SOON_DAYS, WATCH_DAYS, lowStock, expiring, allAlerts, summary, returnsBySupplier, priceChanges };
