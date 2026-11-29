/*
 * batches.js — batches, expiry and FEFO (first expiring, first out).
 *
 * An item's batches: [{ batch, expiry, qty }]. Items whose stock never changed here (most of the
 * ~2.4 lakh catalogue) have no list yet: their batch / expiry / stock count as one batch, so db.json
 * stays small. The list is written the first time the stock changes (stock-in, a bill, an edit).
 */
'use strict';
const { round4 } = require('../http/validate');

const LOW_STOCK = 10;   // below this many packs an item is "low"

// "2027-08" -> the last day of that month; "2027-08-15" -> that day. null if missing or unreadable.
function expiryDate(expiry) {
  const m = /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/.exec(String(expiry || '').trim());
  if (!m) return null;
  return m[3] ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(+m[1], +m[2], 0);
}

// Days until a batch expires (end of its month); null when the expiry is not known.
function daysLeftOf(expiry, now) {
  const end = expiryDate(expiry);
  return end ? Math.floor((end - now) / 86400000) : null;
}
const isExpired = (b, now) => { const d = daysLeftOf(b.expiry, now); return d !== null && d < 0; };

// Expiry status of a batch: expired, within 30 days, within 90 days, fine, or unknown.
function expiryStatus(daysLeft) {
  if (daysLeft === null) return 'unknown';
  return daysLeft < 0 ? 'expired' : daysLeft <= 30 ? 'soon' : daysLeft <= 90 ? 'watch' : 'ok';
}

function batchesOf(item) {
  if (Array.isArray(item.batches)) return item.batches;
  return item.stock > 0 ? [{ batch: item.batch || '', expiry: item.expiry || '', qty: item.stock }] : [];
}
function ensureBatches(item) {
  if (!Array.isArray(item.batches)) item.batches = batchesOf(item).map(b => ({ ...b }));
  return item.batches;
}

// Soonest expiry first; batches without an expiry last.
function fefo(batches) {
  return batches.slice().sort((a, b) => {
    const ea = expiryDate(a.expiry), eb = expiryDate(b.expiry);
    if (!ea || !eb) return (ea ? 0 : 1) - (eb ? 0 : 1);
    return ea - eb;
  });
}

// Packs that may be sold: every batch that has not expired.
function sellableQty(item, now) {
  return round4(batchesOf(item).filter(b => b.qty > 0 && !isExpired(b, now)).reduce((a, b) => a + b.qty, 0));
}

// After a change: drop empty batches, stock = sum of batches, and the item's batch / expiry show
// the batch to give next (the first-expiring one that has not expired).
function syncBatches(item, now) {
  const list = ensureBatches(item).filter(b => b.qty > 1e-9).map(b => ({ ...b, qty: round4(b.qty) }));
  item.batches = list;
  item.stock = round4(list.reduce((a, b) => a + b.qty, 0));
  const head = fefo(list.filter(b => !isExpired(b, now || Date.now())))[0] || fefo(list)[0];
  if (head) { item.batch = head.batch; item.expiry = head.expiry; }
}

// Stock-in: add packs to the batch with this code and expiry (or start a new batch).
function addToBatch(item, batch, expiry, packs) {
  const list = ensureBatches(item);
  const same = list.find(b => b.batch === (batch || '') && b.expiry === (expiry || ''));
  if (same) same.qty += packs;
  else list.push({ batch: batch || '', expiry: expiry || '', qty: packs });
  syncBatches(item);
}

// A sale: take packs from the first-expiring batches that have not expired. Returns the batches used.
function takeFefo(item, packs, now) {
  const used = [];
  let left = packs;
  for (const b of fefo(ensureBatches(item).filter(x => x.qty > 0 && !isExpired(x, now)))) {
    if (left <= 1e-9) break;
    const take = Math.min(b.qty, left);
    b.qty -= take;
    left -= take;
    used.push({ batch: b.batch, expiry: b.expiry, qty: round4(take) });
  }
  syncBatches(item, now);
  return used;
}

// Put packs back exactly where `takeFefo` took them from (the opposite of addToBatch for a return / undo).
function takeFromBatch(item, batch, expiry, packs) {
  const same = ensureBatches(item).find(x => x.batch === (batch || '') && x.expiry === (expiry || ''));
  if (same) same.qty -= packs;
}

// A manual stock correction: more goes to the batch to give next; less comes off the oldest first.
function setStockTo(item, stock, now) {
  const diff = round4(stock - item.stock);
  if (!diff) return;
  const list = ensureBatches(item);
  if (diff > 0) {
    const head = fefo(list.filter(b => !isExpired(b, now)))[0];
    if (head) head.qty += diff; else list.push({ batch: item.batch || '', expiry: '', qty: diff });
  } else {
    let left = -diff;
    for (const b of fefo(list)) { const take = Math.min(b.qty, left); b.qty -= take; left -= take; if (left <= 1e-9) break; }
  }
  syncBatches(item, now);
}

// Correct the batch given next (PATCH batch / expiry on an item).
function setHeadBatch(item, batch, expiry) {
  const list = ensureBatches(item);
  const head = fefo(list)[0];
  if (head) { if (batch !== undefined) head.batch = batch; if (expiry !== undefined) head.expiry = expiry; }
  if (batch !== undefined) item.batch = batch;
  if (expiry !== undefined) item.expiry = expiry;
  if (head) syncBatches(item);
}

module.exports = { LOW_STOCK, expiryDate, daysLeftOf, isExpired, expiryStatus, batchesOf, ensureBatches, fefo, sellableQty,
  syncBatches, addToBatch, takeFefo, takeFromBatch, setStockTo, setHeadBatch };
