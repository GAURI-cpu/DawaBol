/*
 * purchaseBills.js — a scanned distributor's invoice, after the chemist reviewed it, goes into stock:
 * every row becomes a batch (batch, expiry, qty + free, MRP, rate, GST, supplier, invoice no. / date),
 * new medicines are created, the same invoice (supplier + invoice no.) is never added twice, and what
 * arrived leaves the to-order list.
 */
'use strict';
const { store } = require('../db/store');
const { getItem, matchListName } = require('./matching');
const { createItem, applyStockIn } = require('./items');
const { GST_RATES } = require('./pricing');
const { HttpError, bad, cleanText, num, round2, EXPIRY_RE } = require('../http/validate');

// "Shiv Distributors Pvt. Ltd." + "SD/2611/045" → "shivdistributorspvtltd|sd2611045"
const keyPart = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const invoiceKey = (supplier, invoiceNo) => keyPart(supplier) + '|' + keyPart(invoiceNo);

function findDuplicate(supplier, invoiceNo) {
  const key = invoiceKey(supplier, invoiceNo);
  return store.db.purchases.find(p => p.invoiceNo && invoiceKey(p.supplier, p.invoiceNo) === key) || null;
}

// The medicine list's best guesses for each product name on the bill (the review screen shows them).
function matchNames(names) {
  return names.map(name => {
    const m = name ? matchListName(name) : { matched: null, options: [] };
    const withMaker = x => x && { ...x, maker: (getItem(x.id) || {}).maker || '', packSize: (getItem(x.id) || {}).packSize || 1 };
    return { matched: withMaker(m.matched), options: (m.options || []).map(withMaker) };
  });
}

// "DOLO 650 TAB 15'S" → { brand: "DOLO", strength: "650", form: "tablet" } for a new medicine.
const FORM_WORDS = [[/\b(?:tab|tabs|tablet|tablets)\b/i, 'tablet'], [/\b(?:cap|caps|capsule|capsules)\b/i, 'capsule'],
  [/\b(?:syp|syr|syrup|susp|suspension)\b/i, 'syrup'], [/\b(?:inj|injection)\b/i, 'injection'], [/\b(?:cream|oint|ointment)\b/i, 'cream'],
  [/\b(?:gel)\b/i, 'gel'], [/\b(?:drops?)\b/i, 'drops']];
function newItemFields(name) {
  let rest = String(name || '').replace(/\b\d+\s*['’`]?\s*s\b/gi, ' ').replace(/\b\d+\s*[x*]\s*\d+\b/gi, ' ');
  let form = 'other';
  for (const [re, f] of FORM_WORDS) if (re.test(rest)) { form = f; rest = rest.replace(re, ' '); break; }
  rest = rest.replace(/\s+/g, ' ').trim();
  const m = /^(.*?)\s+(\d+(?:\.\d+)?)\s*(?:mg|ml|mcg|gm|g)?\b(.*)$/i.exec(rest);
  const brand = (m ? (m[1] + ' ' + m[3]) : rest).replace(/\s+/g, ' ').trim();
  return { brand: brand || rest, strength: m ? m[2] : '', form };
}

// Save a reviewed bill. body: { supplier, invoiceNo, invoiceDate?, billTotal?, rows: [{ itemId | isNew + name, company?,
// batch, expiry (YYYY-MM), qty, free?, mrp, rate?, gst? }] }. All rows are checked before anything changes.
function savePurchaseBill(body) {
  const supplier = cleanText(body.supplier, 80);
  const invoiceNo = cleanText(body.invoiceNo, 40).toUpperCase();
  if (!supplier || !invoiceNo) throw bad('supplier and invoice no. are needed');
  const invoiceDate = cleanText(body.invoiceDate, 10);
  if (invoiceDate && !/^\d{4}-\d{2}-\d{2}$/.test(invoiceDate)) throw bad('invoice date must look like 2026-11-29');
  const rows = Array.isArray(body.rows) ? body.rows : [];
  if (!rows.length) throw bad('the bill has no rows');
  if (rows.length > 300) throw bad('at most 300 rows');

  const problems = [];
  const clean = rows.map((r, n) => {
    r = r && typeof r === 'object' ? r : {};
    const where = `row ${n + 1}`;
    const item = r.itemId ? getItem(r.itemId) : null;
    if (r.itemId && !item) problems.push(`${where}: unknown medicine`);
    const name = cleanText(r.name, 80);
    if (!item && !(r.isNew && name)) problems.push(`${where}: choose the medicine or mark it as a new item`);
    const qty = num(r.qty), free = num(r.free) || 0, mrp = num(r.mrp), rate = num(r.rate);
    if (!(qty > 0)) problems.push(`${where}: quantity is missing`);
    if (free < 0) problems.push(`${where}: free must be 0 or more`);
    const expiry = String(r.expiry || '');
    if (expiry && !EXPIRY_RE.test(expiry)) problems.push(`${where}: expiry must look like 2028-03`);
    if (!item && !(mrp > 0)) problems.push(`${where}: a new item needs its MRP`);
    if (mrp !== null && mrp <= 0) problems.push(`${where}: MRP must be greater than 0`);
    if (rate !== null && rate < 0) problems.push(`${where}: rate must be 0 or more`);
    const gst = r.gst === null || r.gst === undefined || r.gst === '' ? null : Number(r.gst);
    if (gst !== null && !GST_RATES.includes(gst)) problems.push(`${where}: GST must be 0, 5, 12, 18 or 28`);
    return { item, name, company: cleanText(r.company, 60), batch: cleanText(r.batch, 30).toUpperCase(), expiry, qty, free, mrp, rate, gst };
  });
  if (problems.length) throw bad(problems.slice(0, 5).join('; '));
  const dup = findDuplicate(supplier, invoiceNo);
  if (dup) throw new HttpError(409, `invoice ${invoiceNo} from ${supplier} was already added (purchase #${dup.purchaseNo})`, { purchaseNo: dup.purchaseNo });

  // Everything is valid: new medicines first, then every row as a batch.
  const created = [];
  const prepared = clean.map(r => {
    let item = r.item;
    if (!item) {
      const f = newItemFields(r.name);
      const made = createItem({ ...f, price: r.mrp, maker: r.company, gstRate: r.gst === null ? undefined : r.gst });
      item = made.item || made.existing;
      if (made.item) created.push({ id: item.id, name: item.name });
    }
    if (r.gst !== null) item.gstRate = r.gst;
    const packs = r.qty + r.free;   // free strips go into stock too
    return { item, qty: packs, unit: 'pack', packs, rate: r.rate > 0 ? r.rate : undefined, free: r.free, gst: r.gst,
      extras: { price: r.mrp > 0 ? round2(r.mrp) : undefined, batch: r.batch || undefined, expiry: r.expiry || undefined } };
  });
  const purchase = applyStockIn(prepared, supplier, { invoiceNo, invoiceDate, billTotal: num(body.billTotal), source: 'scan' });
  // What arrived is no longer "to order".
  const arrived = new Set(prepared.map(p => p.item.id));
  const before = store.db.reorder.length;
  store.db.reorder = store.db.reorder.filter(x => !(x.id && arrived.has(x.id)));
  return { purchase, created, removedFromReorder: before - store.db.reorder.length,
    stockNow: Object.fromEntries(prepared.map(x => [x.item.id, x.item.stock])) };
}

/* ---------------- Optional: AI reading (only when GEMINI_API_KEY is set; never needed) ---------------- */

const AI_PROMPT = 'You read Indian pharmacy distributor invoices. From the OCR text below return ONLY JSON: ' +
  '{"supplier":"","invoiceNo":"","invoiceDate":"YYYY-MM-DD","billTotal":0,"rows":[{"name":"","pack":"","batch":"","expiry":"YYYY-MM",' +
  '"qty":0,"free":0,"mrp":0,"rate":0,"gst":0,"amount":0}]}. Use null for anything you cannot read. Do not invent rows.\n\n';

async function aiRead(text) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new HttpError(501, 'AI reading is off (GEMINI_API_KEY is not set)');
  const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const res = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ contents: [{ parts: [{ text: AI_PROMPT + String(text).slice(0, 20000) }] }],
      generationConfig: { responseMimeType: 'application/json', temperature: 0 } }),
    signal: AbortSignal.timeout(30000)
  });
  if (!res.ok) throw new HttpError(400, `AI reading failed (${res.status})`);
  const data = await res.json();
  const out = (((data.candidates || [])[0] || {}).content || {}).parts;
  try { return JSON.parse(out.map(p => p.text || '').join('')); } catch { throw bad('AI reading gave no usable answer'); }
}

module.exports = { invoiceKey, findDuplicate, matchNames, newItemFields, savePurchaseBill, aiRead };
