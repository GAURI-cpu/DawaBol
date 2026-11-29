/*
 * routes/alerts.js — the Alerts tab: everything at once, the badge count, low stock, expiring batches,
 * and the to-order list.
 */
'use strict';
const { store, saveNow } = require('../db/store');
const { hasItem } = require('../services/matching');
const { allAlerts, summary, lowStock, expiring, WATCH_DAYS } = require('../services/alerts');
const { readJson } = require('../http/body');
const { sendJson } = require('../http/router');
const { cleanText, clampLimit, list, round2 } = require('../http/validate');

function register(r) {
  // GET /api/alerts — expiry groups, out of stock, low stock, returns per supplier, to order, price changes, summary
  r.get('/api/alerts', () => allAlerts(Date.now()));
  // GET /api/alerts/summary — just the counts (the bell badge)
  r.get('/api/alerts/summary', () => summary(Date.now()));

  // GET /api/lowstock?limit=10 — stock between 0 and 10, plus sold-out items that were sold before
  r.get('/api/lowstock', ({ query }) => lowStock(clampLimit(query.get('limit'), 10)));

  // GET /api/expiring?days=90&limit=10 — expiry within N days (already expired included), soonest first
  r.get('/api/expiring', ({ query }) => {
    const days = Number(query.get('days')) > 0 ? Number(query.get('days')) : WATCH_DAYS;
    return expiring(days, clampLimit(query.get('limit'), 10), Date.now());
  });

  // GET /api/reorder — the "to order" list; POST adds { items: [{ name, id?, qty?, customer? }] }; DELETE clears it
  r.get('/api/reorder', () => ({ items: store.db.reorder.slice().reverse() }));
  r.post('/api/reorder', async ({ req, res }) => {
    const items = list(await readJson(req), 'items', 50);
    const time = new Date().toISOString();
    const added = items.map(x => ({
      name: cleanText(x && x.name, 80) || '?', id: x && hasItem(x.id) ? String(x.id) : '',
      qty: Number(x && x.qty) > 0 ? round2(Number(x.qty)) : 1, customer: cleanText(x && x.customer, 40), time
    }));
    store.db.reorder.push(...added);
    if (store.db.reorder.length > 500) store.db.reorder.splice(0, store.db.reorder.length - 500);
    await saveNow();
    sendJson(res, 201, { added });
  });
  r.delete('/api/reorder', async () => {
    const before = store.db.reorder;
    store.db.reorder = [];
    await saveNow();
    return { ok: true, cleared: before.length, items: before };   // the app can put them back (Undo)
  });
  // PUT /api/reorder { items } — replace the list (Undo after "Clear")
  r.put('/api/reorder', async ({ req }) => {
    const body = await readJson(req, 200 * 1024);
    const items = Array.isArray(body.items) ? body.items.slice(-500) : [];
    store.db.reorder = items.map(x => ({ name: cleanText(x && x.name, 80) || '?', id: x && hasItem(x.id) ? String(x.id) : '',
      qty: Number(x && x.qty) > 0 ? round2(Number(x.qty)) : 1, customer: cleanText(x && x.customer, 40), time: String((x && x.time) || new Date().toISOString()) }));
    await saveNow();
    return { ok: true, count: store.db.reorder.length };
  });
}

module.exports = { register };
