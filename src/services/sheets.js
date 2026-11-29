/*
 * sheets.js — voice sheets (spoken purchase lists): cleaning, totals, the table for Excel / CSV, and stock-in.
 */
'use strict';
const { store } = require('../db/store');
const { getItem, hasItem } = require('./matching');
const { createItem, applyStockIn } = require('./items');
const { buildXlsx } = require('./xlsx');
const { csvBuffer } = require('./csv');
const { HttpError, bad, cleanText, num, round2, EXPIRY_RE } = require('../http/validate');

// Keep only clean fields from a sheet sent by the browser.
function cleanSheet(body) {
  if (!body || typeof body !== 'object') throw bad('sheet must be an object');
  const rows = Array.isArray(body.rows) ? body.rows : [];
  if (rows.length > 500) throw bad('at most 500 rows');
  return {
    title: cleanText(body.title, 80) || 'Purchase',
    supplier: cleanText(body.supplier, 80),
    rows: rows.map((r, n) => {
      r = r && typeof r === 'object' ? r : {};
      const expiry = String(r.expiry || '');
      if (expiry && !EXPIRY_RE.test(expiry)) throw bad(`row ${n + 1}: expiry must look like 2028-03`);
      const qty = num(r.qty);
      if (qty !== null && qty < 0) throw bad(`row ${n + 1}: qty must be 0 or more`);
      return {
        name: cleanText(r.name, 80), strength: cleanText(r.strength, 20), itemId: hasItem(r.itemId) ? String(r.itemId) : '',
        isNew: r.isNew === true, company: cleanText(r.company, 60), batch: cleanText(r.batch, 30).toUpperCase(), expiry,
        qty, unit: r.unit === 'tab' ? 'tab' : 'pack', unitWord: cleanText(r.unitWord, 20),
        mrp: num(r.mrp) > 0 ? num(r.mrp) : null, rate: num(r.rate) > 0 ? num(r.rate) : null
      };
    })
  };
}

function nextSheetId() {
  const max = store.db.sheets.reduce((m, x) => Math.max(m, +String(x.id).replace(/\D/g, '') || 0), 0);
  return 'SH' + String(max + 1).padStart(4, '0');
}

// Save a sheet (with body.id = update). Returns the stored sheet.
function saveSheet(body) {
  const clean = cleanSheet(body);
  let sheet = body.id ? store.db.sheets.find(x => x.id === String(body.id)) : null;
  if (sheet && sheet.addedToStock) throw new HttpError(409, 'this sheet was already added to stock and cannot be changed');
  const now = new Date().toISOString();
  if (!sheet) {
    sheet = { id: nextSheetId(), createdAt: now, addedToStock: null };
    store.db.sheets.push(sheet);
    if (store.db.sheets.length > 200) store.db.sheets.splice(0, store.db.sheets.length - 200);
  }
  Object.assign(sheet, clean, { updatedAt: now });
  return sheet;
}

const rowAmount = r => (r.qty > 0 && r.rate > 0 ? round2(r.qty * r.rate) : null);
function sheetTotals(sheet) {
  return {
    qty: round2(sheet.rows.reduce((a, r) => a + (r.qty > 0 ? r.qty : 0), 0)),
    amount: round2(sheet.rows.reduce((a, r) => a + (rowAmount(r) || 0), 0))
  };
}

// The recent sheets list (GET /api/sheets).
function recentSheets() {
  return store.db.sheets.slice().sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, 20)
    .map(x => ({ id: x.id, title: x.title, supplier: x.supplier, count: x.rows.length, total: sheetTotals(x).amount,
      updatedAt: x.updatedAt, addedToStock: x.addedToStock }));
}

// "2028-03" -> "Mar 2028"
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function expiryText(expiry) {
  const m = /^(\d{4})-(\d{2})$/.exec(expiry || '');
  return m ? `${MONTH_SHORT[+m[2] - 1]} ${m[1]}` : '';
}

const SHEET_HEAD = ['#', 'Medicine', 'Company', 'Batch', 'Expiry', 'Qty', 'Unit', 'MRP', 'Rate', 'Amount'];
// One sheet as table rows (strings and numbers), the header first and the totals last.
function sheetTable(sheet) {
  const t = sheetTotals(sheet);
  const rows = sheet.rows.map((r, i) => [i + 1, r.name + (r.isNew && !r.itemId ? ' (new)' : ''), r.company, r.batch,
    expiryText(r.expiry), r.qty, r.unitWord || (r.unit === 'tab' ? 'tablet' : 'pack'), r.mrp, r.rate, rowAmount(r)]);
  return [SHEET_HEAD, ...rows, ['', 'Total', '', '', '', t.qty, '', '', '', t.amount]];
}

function sheetFileName(sheet, ext) {
  const safe = String(sheet.title || 'Sheet').replace(/[^A-Za-z0-9\-]+/g, '_').replace(/^_+|_+$/g, '') || 'Sheet';
  return `Pharmi_${safe}_${new Date().toISOString().slice(0, 10)}.${ext}`;
}

function sheetXlsx(sheet) {
  const table = sheetTable(sheet);
  return buildXlsx(sheet.title, table, { boldRows: [0, table.length - 1], widths: [5, 32, 18, 12, 11, 8, 9, 10, 10, 12] });
}
function sheetCsv(sheet) {
  return csvBuffer([[`${sheet.title}${sheet.supplier ? ' - ' + sheet.supplier : ''}`], ...sheetTable(sheet)]);
}

// "Add to stock": every row goes in through the normal stock-in (batch, expiry, price = MRP);
// rows marked "new item" create the medicine first. Checked completely before anything changes.
function sheetToStock(sheet) {
  if (!sheet.rows.length) throw bad('the sheet is empty');
  const problems = [];
  sheet.rows.forEach((r, n) => {
    const where = `row ${n + 1}`;
    if (!(r.qty > 0)) problems.push(`${where}: quantity is missing`);
    if (!r.itemId && !(r.isNew && r.name)) problems.push(`${where}: choose the medicine`);
    if (!r.itemId && r.isNew && !(r.mrp > 0)) problems.push(`${where}: a new item needs its MRP`);
  });
  if (problems.length) throw bad(problems.slice(0, 5).join('; '));
  const created = [];
  const prepared = sheet.rows.map(r => {
    let item = r.itemId ? getItem(r.itemId) : null;
    if (!item) {
      const strength = r.strength || ((/\s(\d+(?:\.\d+)?)$/.exec(r.name) || [])[1] || '');
      const brand = strength ? r.name.replace(new RegExp('\\s*' + strength.replace('.', '\\.') + '$'), '') : r.name;
      const made = createItem({ brand, strength, price: r.mrp, maker: r.company, form: r.unit === 'tab' ? 'tablet' : 'other' });
      item = made.item || made.existing;
      if (made.item) created.push({ id: item.id, name: item.name });
      r.itemId = item.id;
    }
    const extras = { price: r.mrp > 0 ? r.mrp : undefined, batch: r.batch || undefined, expiry: r.expiry || undefined };
    return { item, qty: r.qty, unit: r.unit, packs: r.unit === 'tab' ? r.qty / item.packSize : r.qty, extras, rate: r.rate };
  });
  const purchase = applyStockIn(prepared, sheet.supplier || sheet.title);
  sheet.addedToStock = { time: purchase.time, purchaseNo: purchase.purchaseNo };
  return { sheet, purchase, created, stockNow: Object.fromEntries(prepared.map(x => [x.item.id, x.item.stock])) };
}

module.exports = { saveSheet, recentSheets, sheetTotals, sheetFileName, sheetXlsx, sheetCsv, sheetToStock };
