/*
 * routes/stock.js — the stock list, one item (read / correct), new medicines, stock-in and CSV purchase lists,
 * and a company's medicines.
 */
'use strict';
const { saveNow } = require('../db/store');
const { getItem, searchStock } = require('../services/matching');
const { createItem, patchItem, prepareStockIn, applyStockIn } = require('../services/items');
const { companyStock, makerPrefix } = require('../services/company');
const { previewPurchaseCsv } = require('../services/csv');
const { readJson, readText } = require('../http/body');
const { sendJson } = require('../http/router');
const { HttpError, bad, notFound, cleanText, clampLimit, list } = require('../http/validate');
const { MAX_CSV } = require('../config');

const itemOr404 = id => { const item = getItem(id); if (!item) throw notFound(`medicine ${id} not found`); return item; };

function register(r) {
  // GET /api/stock?q=&limit= — substring search, never the whole stock
  r.get('/api/stock', ({ query }) => {
    const items = searchStock((query.get('q') || '').trim().toLowerCase(), clampLimit(query.get('limit'), 50));
    return { items, count: items.length };
  });

  // POST /api/stock-in — add bought stock. All lines are checked first; nothing is saved if one is wrong.
  r.post('/api/stock-in', async ({ req, res }) => {
    const body = await readJson(req);
    const prepared = prepareStockIn(list(body, 'lines', 200));
    const purchase = applyStockIn(prepared, cleanText(body.supplier, 60));
    await saveNow();
    // Also tell the app the new stock of each item ("Telma 40 ab 32 patte").
    sendJson(res, 201, { ...purchase, stockNow: Object.fromEntries(prepared.map(x => [x.item.id, x.item.stock])) });
  });

  // POST /api/stock-in/csv — CSV text "name,qty,unit,batch,expiry,price" -> preview with matches (nothing saved)
  r.post('/api/stock-in/csv', async ({ req }) => {
    const out = previewPurchaseCsv(await readText(req, MAX_CSV));
    if (out.error) throw bad(out.error);
    return out;
  });

  // POST /api/items — a medicine that is not in the list yet
  r.post('/api/items', async ({ req, res }) => {
    const { item, existing } = createItem(await readJson(req));
    if (existing) throw new HttpError(409, `${existing.name} is already in the list`, { id: existing.id, item: existing });
    await saveNow();
    sendJson(res, 201, item);
  });

  // GET /api/stock/:id, PATCH /api/stock/:id { stock?, price?, batch?, expiry?, rx?, gstRate? }
  r.get('/api/stock/:id', ({ params }) => itemOr404(params.id));
  r.patch('/api/stock/:id', async ({ req, params }) => {
    const item = itemOr404(params.id);
    patchItem(item, await readJson(req));
    await saveNow();
    return item;
  });

  // GET /api/company?maker=cipla&limit=20 — a company's medicines that are in stock, most stock first
  r.get('/api/company', ({ query }) => {
    if (!makerPrefix(query.get('maker'))) throw bad('maker is required');
    return companyStock(query.get('maker'), clampLimit(query.get('limit'), 20, 50));
  });
}

module.exports = { register };
