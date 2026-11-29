/*
 * routes/catalogue.js — health, demo reset, and the optional AI parsing hook.
 */
'use strict';
const { store, SCHEMA_VERSION, freshDb, saveNow } = require('../db/store');
const { buildIndexes } = require('../services/indexes');
const { resetDemo } = require('../services/shops');
const { HttpError } = require('../http/validate');

function register(r) {
  // GET /api/health — public (no sign-in): says nothing about any shop's data
  r.get('/api/health', () => ({ ok: true, schemaVersion: SCHEMA_VERSION, ai: !!process.env.GEMINI_API_KEY }));

  // GET /api/shop — the signed-in shop's stock source and counts
  r.get('/api/shop', () => ({ source: store.db.source, stockCount: store.db.stock.length, billCount: store.db.bills.length,
    demo: !!store.shop.demo }));

  // POST /api/reset — rebuild from the source files, clear bills and aliases (shop details are kept).
  // In the demo shop: back to the demo stock (Settings → "Reset demo shop").
  r.post('/api/reset', async () => {
    if (store.shop.demo) {
      const db = await resetDemo();
      console.log(`[reset] demo shop reset: ${db.stock.length} medicines`);
      return { ok: true, demo: true, source: db.source, stockCount: db.stock.length };
    }
    const keepSettings = store.db.settings;
    store.db = freshDb();
    store.db.settings = keepSettings || store.db.settings;
    buildIndexes();
    await saveNow();
    console.log(`[reset] reloaded ${store.db.stock.length} medicines from ${store.db.source}`);
    return { ok: true, source: store.db.source, stockCount: store.db.stock.length };
  });

  // POST /api/ai-parse — reserved for optional AI parsing (GEMINI_API_KEY); the app never needs it
  r.post('/api/ai-parse', () => {
    if (!process.env.GEMINI_API_KEY) throw new HttpError(501, 'key not set');
    throw new HttpError(501, 'AI parsing not implemented yet');
  });
}

module.exports = { register };
