/*
 * transfer.js — Settings → "Export all data" / "Import data", and the daily sales CSV (Today tab).
 *
 * The export is one JSON file: the shop's own data (bills, purchases, aliases, settings, sheets, to-order list,
 * price changes) and the stock. To keep it small, the stock holds only items that differ from the medicine
 * source file (stock.mode "changes"); when the source cannot be compared, the whole stock is included ("full").
 */
'use strict';
const { store, SCHEMA_VERSION, migrate, freshDb, saveNow, backupNow } = require('../db/store');
const { loadSource, normaliseItem } = require('./catalogue');
const { buildIndexes } = require('./indexes');
const { localDateKey } = require('./bills');
const { csvBuffer } = require('./csv');
const { bad, round2 } = require('../http/validate');

const SHOP_KEYS = ['settings', 'bills', 'purchases', 'aliases', 'sheets', 'reorder', 'priceChanges'];

function exportAll() {
  const db = store.db;
  let stock = { mode: 'full', items: db.stock };
  try {
    const src = loadSource();
    if (src.source === db.source) {
      const base = new Map(src.stock.map(x => [x.id, JSON.stringify(normaliseItem(x))]));
      stock = { mode: 'changes', items: db.stock.filter(x => base.get(x.id) !== JSON.stringify(x)) };
    }
  } catch { /* no source to compare with: export the full stock */ }
  const out = { app: 'pharmi', kind: 'export', schemaVersion: SCHEMA_VERSION, exportedAt: new Date().toISOString(), source: db.source, stock };
  SHOP_KEYS.forEach(k => { out[k] = db[k]; });
  return out;
}

// Replace the database with an export. Everything is checked and built first; the old db.json is
// backed up (backups/db-<date>-before-import.json.gz) before the new one is saved.
async function importAll(data) {
  if (!data || data.app !== 'pharmi' || !data.stock || !Array.isArray(data.stock.items)) {
    throw bad('this is not a Pharmi export file');
  }
  if (!['changes', 'full'].includes(data.stock.mode)) throw bad('unknown stock mode in the export');
  let db;
  if (data.stock.mode === 'full') {
    if (!data.stock.items.length) throw bad('the export has no stock');
    db = { source: data.source || 'import', stock: data.stock.items };
  } else {
    const fresh = freshDb();
    const at = new Map(fresh.stock.map((x, i) => [x.id, i]));
    data.stock.items.forEach(x => {
      if (!x || x.id === undefined) return;
      const i = at.get(String(x.id));
      if (i === undefined) fresh.stock.push(x); else fresh.stock[i] = x;
    });
    db = { source: fresh.source, stock: fresh.stock };
  }
  SHOP_KEYS.forEach(k => { if (data[k] !== undefined) db[k] = data[k]; });
  if (Number(data.schemaVersion) > SCHEMA_VERSION) throw bad(`this export is from a newer Pharmi (schema ${data.schemaVersion})`);
  // An imported file always goes through every migration (they only fill in what is missing).
  db.schemaVersion = 0;
  try { migrate(db); } catch (err) { throw bad('the export cannot be read: ' + err.message); }
  await backupNow('before-import');
  store.db = db;
  buildIndexes();
  await saveNow();
  return { stockCount: db.stock.length, billCount: db.bills.length, source: db.source };
}

// Today's (or one day's) sales as CSV rows: one row per sale and a total row.
function salesCsv(dateKey) {
  const day = dateKey || localDateKey(new Date());
  const bills = store.db.bills.filter(b => localDateKey(new Date(b.time)) === day);
  const head = ['Bill no', 'Time', 'Type', 'Customer', 'Payment', 'Items', 'Subtotal', 'Discount', 'Taxable', 'CGST', 'SGST', 'Round off', 'Total'];
  const rows = bills.map(b => [b.billNo, new Date(b.time).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }),
    b.type === 'quick' ? 'Quick sale' : 'Bill', b.customer || '', b.paymentMode || 'cash',
    b.lines.map(l => `${l.name} x ${l.qty}${l.unit === 'tab' ? ' tab' : ''}`).join('; '),
    b.subtotal, b.discountAmount || 0, b.taxable, b.cgst, b.sgst, b.roundOff || 0, b.total]);
  const sum = k => round2(bills.reduce((a, b) => a + (Number(b[k]) || 0), 0));
  rows.push(['', '', '', '', '', `Total (${bills.length} sales)`, sum('subtotal'), sum('discountAmount'), sum('taxable'),
    sum('cgst'), sum('sgst'), sum('roundOff'), sum('total')]);
  return { file: csvBuffer([head, ...rows]), name: `Pharmi_sales_${dayFileName(day)}.csv`, count: bills.length };
}
// "2026-11-9" -> "2026-11-09"
const dayFileName = key => key.split('-').map((p, i) => (i ? p.padStart(2, '0') : p)).join('-');

module.exports = { exportAll, importAll, salesCsv };
