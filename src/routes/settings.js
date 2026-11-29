/*
 * routes/settings.js — shop details printed on the bill (GET / PUT /api/settings).
 */
'use strict';
const { store, saveNow } = require('../db/store');
const { checkGstRate } = require('../services/pricing');
const { readJson } = require('../http/body');
const { bad } = require('../http/validate');

const TEXT_FIELDS = [['shopName', 60], ['address', 200], ['phone', 20], ['drugLicenceNo', 60], ['gstin', 15], ['upiId', 60]];

function register(r) {
  r.get('/api/settings', () => store.db.settings);

  r.put('/api/settings', async ({ req }) => {
    const body = await readJson(req);
    const next = { ...store.db.settings };
    TEXT_FIELDS.forEach(([key, max]) => {
      if (body[key] === undefined) return;
      const v = String(body[key] == null ? '' : body[key]).replace(/\s+/g, ' ').trim();
      if (v.length > max) throw bad(`${key} must be at most ${max} characters`);
      next[key] = v;
    });
    next.gstin = next.gstin.toUpperCase();
    if (next.gstin && !/^[0-9A-Z]{15}$/.test(next.gstin)) throw bad('GSTIN must be exactly 15 letters/digits');
    if (next.upiId && !/^[^@\s]+@[^@\s]+$/.test(next.upiId)) throw bad('UPI ID must look like name@bank');
    if (body.defaultGstRate !== undefined) {
      try { next.defaultGstRate = checkGstRate(body.defaultGstRate, false); }
      catch { throw bad('defaultGstRate must be 0, 5, 12, 18 or 28'); }
    }
    if (body.paper !== undefined) {
      if (!['A5', '80mm'].includes(body.paper)) throw bad('paper must be "A5" or "80mm"');
      next.paper = body.paper;
    }
    store.db.settings = next;
    await saveNow();
    return store.db.settings;
  });
}

module.exports = { register };
