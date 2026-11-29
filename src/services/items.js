/*
 * items.js — new medicines, corrections to one item, and stock-in (purchases).
 */
'use strict';
const { store } = require('../db/store');
const { FORMS, normaliseItem } = require('./catalogue');
const { getItem } = require('./matching');
const { addItem } = require('./indexes');
const { addToBatch, setStockTo, setHeadBatch, setHeadPrice } = require('./batches');
const { checkGstRate } = require('./pricing');
const { bad, cleanText, round2, positive, EXPIRY_RE } = require('../http/validate');

// "sugar free gold" -> "Sugar Free Gold" (words already capitalised are kept).
const titleWords = s => s.replace(/\b([a-z])/g, c => c.toUpperCase());

// Validate the optional batch / expiry / price of a line or item. `where` prefixes error messages.
function checkExtras(src, where) {
  const out = {};
  if (src.batch !== undefined && src.batch !== null && src.batch !== '') out.batch = cleanText(src.batch, 30).toUpperCase();
  if (src.expiry !== undefined && src.expiry !== null && src.expiry !== '') {
    if (!EXPIRY_RE.test(String(src.expiry))) throw bad(`${where}expiry must look like 2028-03`);
    out.expiry = String(src.expiry);
  }
  if (src.price !== undefined && src.price !== null && src.price !== '') {
    const price = Number(src.price);
    if (!(price > 0) || !Number.isFinite(price)) throw bad(`${where}price must be greater than 0`);
    out.price = round2(price);
  }
  return out;
}

// The next id for a shop-created item: "S00001", "S00002", ...
function nextItemId() {
  let max = 0;
  for (const item of store.db.stock) {
    const m = /^S(\d+)$/.exec(item.id);
    if (m) max = Math.max(max, +m[1]);
  }
  return 'S' + String(max + 1).padStart(5, '0');
}

// Create a new medicine from { brand, strength, form, price, ... } (POST /api/items and voice sheets).
// Returns { item } or { existing } when the same brand + strength + form is already there.
function createItem(body) {
  const brand = cleanText(body.brand, 60);
  if (!brand) throw bad('brand is required');
  const strength = cleanText(body.strength, 20);
  const form = FORMS.includes(String(body.form || '').toLowerCase()) ? String(body.form).toLowerCase() : 'other';
  const extras = checkExtras(body, '');
  if (!extras.price) throw bad('price is required');
  const packSize = body.packSize === undefined || body.packSize === '' ? 1 : Number(body.packSize);
  if (!(packSize > 0) || packSize > 10000) throw bad('packSize must be between 1 and 10000');
  const stock = body.stock === undefined || body.stock === '' ? 0 : positive(body.stock, 'stock', true);
  if (body.rx !== undefined && body.rx !== null && body.rx !== true && body.rx !== false) throw bad('rx must be true, false or null');
  const same = store.db.stock.find(x => x.brand.toLowerCase() === brand.toLowerCase() &&
    String(x.strength || '').toLowerCase() === strength.toLowerCase() && (x.form || 'other') === form);
  if (same) return { existing: same };
  const nice = /[A-Z]/.test(brand) ? brand : titleWords(brand);
  const item = normaliseItem({
    id: nextItemId(),
    name: [nice, strength, form !== 'other' ? form.charAt(0).toUpperCase() + form.slice(1) : ''].filter(Boolean).join(' '),
    brand: nice, strength, form,
    salt: cleanText(body.salt, 200),
    pack: cleanText(body.pack, 20).toLowerCase() || 'pack',
    packSize, price: extras.price, stock,
    batch: extras.batch || '', expiry: extras.expiry || '',
    rx: body.rx === true || body.rx === false ? body.rx : null,
    maker: cleanText(body.maker, 60),
    gstRate: body.gstRate
  });
  addItem(item);
  console.log(`[items] added ${item.id} ${item.name}`);
  return { item };
}

// PATCH /api/stock/:id { stock?, price?, batch?, expiry?, rx?, gstRate? } — correct one item. Returns the item.
function patchItem(item, body) {
  const changes = {};
  if (body.stock !== undefined) changes.stock = positive(body.stock, 'stock', true);
  if (body.price !== undefined) changes.price = round2(positive(body.price, 'price'));
  if (body.batch !== undefined) changes.batch = cleanText(body.batch, 30).toUpperCase();
  if (body.expiry !== undefined) {
    if (body.expiry !== '' && !EXPIRY_RE.test(String(body.expiry))) throw bad('expiry must look like 2028-03 (or empty)');
    changes.expiry = String(body.expiry);
  }
  if (body.rx !== undefined) {
    if (body.rx !== true && body.rx !== false && body.rx !== null) throw bad('rx must be true, false or null');
    changes.rx = body.rx;
  }
  if (body.gstRate !== undefined) changes.gstRate = checkGstRate(body.gstRate, true);
  if (!Object.keys(changes).length) throw bad('nothing to change');
  const { stock, batch, expiry, ...rest } = changes;
  if (rest.price !== undefined && rest.price !== item.price) { recordPriceChange(item, item.price, rest.price, 'edit'); setHeadPrice(item, rest.price); }
  Object.assign(item, rest);
  // Batch / expiry correct the batch given next; a stock correction goes through the batches too.
  if (batch !== undefined || expiry !== undefined) setHeadBatch(item, batch, expiry);
  if (stock !== undefined) setStockTo(item, stock, Date.now());
  return item;
}

// Remember an MRP change (shown under Alerts → Price changes). The newest 200 are kept.
function recordPriceChange(item, from, to, via) {
  if (!Array.isArray(store.db.priceChanges)) store.db.priceChanges = [];
  store.db.priceChanges.push({ id: item.id, name: item.name, from: round2(from), to: round2(to), via, time: new Date().toISOString() });
  if (store.db.priceChanges.length > 200) store.db.priceChanges.splice(0, store.db.priceChanges.length - 200);
}

// Check POST /api/stock-in lines; nothing changes when one is wrong. Returns prepared lines.
function prepareStockIn(lines) {
  return lines.map((line, n) => {
    const where = `line ${n + 1}: `;
    const item = line && getItem(line.id);
    if (!item) throw bad(`${where}unknown medicine id "${line && line.id}"`);
    const qty = Number(line.qty);
    if (!(qty > 0) || !Number.isFinite(qty)) throw bad(`${where}qty must be greater than 0`);
    const unit = line.unit === undefined ? 'pack' : line.unit;
    if (unit !== 'pack' && unit !== 'tab') throw bad(`${where}unit must be "pack" or "tab"`);
    return { item, qty, unit, packs: unit === 'tab' ? qty / item.packSize : qty, extras: checkExtras(line, where) };
  });
}

// Add checked stock-in lines ({ item, qty, unit, packs, extras, rate?, free?, gst? }) to stock, each into its batch
// (the batch keeps its MRP, rate, GST and the bill it came on), and record the purchase. meta: { invoiceNo,
// invoiceDate, billTotal, source } of a scanned purchase bill. Returns the purchase.
function applyStockIn(prepared, supplier, meta) {
  const m = meta || {};
  const lines = prepared.map(({ item, qty, unit, packs, extras, rate, free, gst }) => {
    if (extras.price && extras.price !== item.price) { recordPriceChange(item, item.price, extras.price, 'stock-in'); item.price = extras.price; }
    addToBatch(item, extras.batch || '', extras.expiry || '', packs, {
      mrp: extras.price, rate, gst, supplier: supplier || '', invoiceNo: m.invoiceNo, invoiceDate: m.invoiceDate });
    const line = { id: item.id, name: item.name, qty, unit, batch: extras.batch || '', expiry: extras.expiry || '', price: extras.price || item.price };
    if (rate) line.rate = rate;
    if (free) line.free = free;
    if (gst !== undefined && gst !== null) line.gst = gst;
    return line;
  });
  const lastNo = store.db.purchases.reduce((max, x) => Math.max(max, x.purchaseNo || 0), 500);
  const purchase = { purchaseNo: lastNo + 1, time: new Date().toISOString(), supplier: supplier || '', lines };
  if (m.invoiceNo) purchase.invoiceNo = m.invoiceNo;
  if (m.invoiceDate) purchase.invoiceDate = m.invoiceDate;
  if (m.billTotal > 0) purchase.billTotal = m.billTotal;
  if (m.source) purchase.source = m.source;
  store.db.purchases.push(purchase);
  return purchase;
}

module.exports = { checkExtras, createItem, patchItem, prepareStockIn, applyStockIn, titleWords };
