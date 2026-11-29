/*
 * routes/purchaseBills.js — Stock › Bill scan: match the products, save the reviewed bill, optional AI reading.
 *   POST /api/purchase-bills/match  { names: [...] }  → { results: [{ matched, options }] }
 *   POST /api/purchase-bills        the reviewed bill → stock batches (409 for the same supplier + invoice no.)
 *   GET  /api/purchase-bills/check?supplier=&invoiceNo=  → { duplicate: purchaseNo | null } (warned before saving)
 *   POST /api/purchase-bills/ai     { text } → rows read by Gemini (501 unless GEMINI_API_KEY is set)
 */
'use strict';
const { saveNow } = require('../db/store');
const { matchNames, savePurchaseBill, findDuplicate, aiRead } = require('../services/purchaseBills');
const { readJson } = require('../http/body');
const { sendJson } = require('../http/router');
const { bad, cleanText, list } = require('../http/validate');

function register(r) {
  r.post('/api/purchase-bills/match', async ({ req }) => {
    const names = list(await readJson(req, 300 * 1024), 'names', 300).map(n => cleanText(n, 80));
    return { results: matchNames(names) };
  });

  r.get('/api/purchase-bills/check', ({ query }) => {
    const dup = findDuplicate(cleanText(query.get('supplier'), 80), cleanText(query.get('invoiceNo'), 40));
    return { duplicate: dup ? dup.purchaseNo : null };
  });

  r.post('/api/purchase-bills', async ({ req, res }) => {
    const result = savePurchaseBill(await readJson(req, 300 * 1024));
    await saveNow();
    sendJson(res, 201, result);
  });

  r.post('/api/purchase-bills/ai', async ({ req }) => {
    const body = await readJson(req, 300 * 1024);
    if (!body.text || typeof body.text !== 'string') throw bad('text is required');
    return aiRead(body.text);
  });
}

module.exports = { register };
