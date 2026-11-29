/*
 * catalogue.js — the medicine list: the stock item shape, and loading it from the best source file.
 *
 * Sources, first found wins (all in DATA_DIR):
 *   stock.seed.json      full shop stock built by tools/make-stock.js (local only, not in git)
 *   catalogue.json.gz    the compressed catalogue in git and in the Docker image
 *   catalogue.json       the uncompressed catalogue (tools/build-catalogue.js)
 *   stock.demo.json      a small demo stock (used by the tests)
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { DATA_DIR, DEFAULT_STOCK } = require('../config');
const { GST_RATES } = require('./pricing');

const FORMS = ['tablet', 'capsule', 'syrup', 'injection', 'cream', 'gel', 'drops', 'inhaler', 'spray',
  'powder', 'solution', 'lotion', 'other'];

// Turn any stock-like record into the full stock shape. Demo items lack name/variant/form/maker.
function normaliseItem(m) {
  const brand = String(m.brand || '').trim();
  const strength = m.strength == null ? '' : String(m.strength).trim();
  const item = {
    id: String(m.id),
    name: String(m.name || `${brand} ${strength}`).trim(),
    brand,
    strength,
    variant: m.variant || '',
    form: m.form || 'other',
    salt: m.salt || '',
    pack: m.pack || 'pack',
    packSize: Number(m.packSize) > 0 ? Number(m.packSize) : 1,
    price: Math.round((Number(m.price) || 0) * 100) / 100,
    stock: Number(m.stock) >= 0 ? Number(m.stock) : 0,
    batch: m.batch || '',
    expiry: m.expiry || '',
    rx: m.rx === true || m.rx === false ? m.rx : null,   // null = unknown
    maker: m.maker || '',
    // GST % for this item (0, 5, 12, 18 or 28). null = use the shop's default rate.
    gstRate: GST_RATES.includes(Number(m.gstRate)) && m.gstRate !== null && m.gstRate !== '' ? Number(m.gstRate) : null
  };
  // Batch records ({ batch, expiry, qty }) once the item's stock has changed; see batches.batchesOf().
  if (Array.isArray(m.batches)) {
    item.batches = m.batches.filter(b => b && Number(b.qty) > 0)
      .map(b => {
        const out = { batch: String(b.batch || ''), expiry: String(b.expiry || ''), qty: Number(b.qty) };
        // From a purchase bill: MRP, purchase rate, GST %, supplier, invoice no. / date
        ['mrp', 'rate', 'gst'].forEach(k => { if (Number(b[k]) >= 0 && b[k] !== null && b[k] !== '' && b[k] !== undefined) out[k] = Number(b[k]); });
        ['supplier', 'invoiceNo', 'invoiceDate'].forEach(k => { if (b[k]) out[k] = String(b[k]); });
        return out;
      });
  }
  return item;
}

// Catalogue entries (Kaggle format, price in "mrp") -> stock. Same ids as tools/make-stock.js.
function catalogueToStock(catalogue) {
  const stock = [];
  catalogue.forEach((m, i) => {
    if (!m.brand || !(m.mrp > 0)) return;
    stock.push(normaliseItem({ ...m, id: 'M' + String(i + 1).padStart(6, '0'), price: m.mrp, stock: DEFAULT_STOCK, batch: '', expiry: '', rx: null }));
  });
  return stock;
}

// Try each source in order; return { source, stock }. Throws when nothing usable is found.
function loadSource() {
  const file = name => path.join(DATA_DIR, name);
  const attempts = [
    ['stock.seed.json', () => JSON.parse(fs.readFileSync(file('stock.seed.json'), 'utf8')).map(normaliseItem)],
    ['catalogue.json.gz', () => catalogueToStock(JSON.parse(zlib.gunzipSync(fs.readFileSync(file('catalogue.json.gz'))).toString('utf8')))],
    ['catalogue.json', () => catalogueToStock(JSON.parse(fs.readFileSync(file('catalogue.json'), 'utf8')))],
    ['stock.demo.json', () => JSON.parse(fs.readFileSync(file('stock.demo.json'), 'utf8')).map(normaliseItem)]
  ];
  for (const [name, load] of attempts) {
    const f = file(name);
    if (!fs.existsSync(f) || fs.statSync(f).size === 0) continue;
    try {
      const stock = load();
      if (Array.isArray(stock) && stock.length) return { source: name, stock };
      console.warn(`[load] ${name} has no medicines, trying next source`);
    } catch (err) {
      console.warn(`[load] could not read ${name}: ${err.message}, trying next source`);
    }
  }
  throw new Error('No medicine data found. Add one of: data/stock.seed.json, data/catalogue.json.gz, ' +
    'data/catalogue.json or data/stock.demo.json (see tools/).');
}

/* ---------------- The shared catalogue ---------------- */

// One read-only copy of the medicine list for every shop, loaded once: { source, items (frozen), pos: id -> position, ix }.
// A shop's db.stock starts as a list of pointers to these items; an item the shop changes becomes its own copy
// (ownCopy), so no shop can change another's. ix: the shared search indexes (services/matching.js, salt.js).
let shared = null;
function deepFreeze(item) {
  if (Array.isArray(item.batches)) { item.batches.forEach(Object.freeze); Object.freeze(item.batches); }
  return Object.freeze(item);
}
function sharedCatalogue() {
  if (shared) return shared;
  const { source, stock } = loadSource();
  stock.forEach(deepFreeze);
  shared = { source, items: stock, pos: new Map(stock.map((x, i) => [x.id, i])), ix: {} };
  return shared;
}
const isShared = item => Object.isFrozen(item);
// A changeable copy of a shared item (its batches too).
const ownCopy = item => JSON.parse(JSON.stringify(item));

module.exports = { FORMS, normaliseItem, catalogueToStock, loadSource, sharedCatalogue, isShared, ownCopy };
