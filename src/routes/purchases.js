/*
 * routes/purchases.js — stock bought today (the Stock tab's "Stock in today").
 */
'use strict';
const { store } = require('../db/store');
const { isToday } = require('../services/bills');

function register(r) {
  // GET /api/purchases/today — newest first
  r.get('/api/purchases/today', () => {
    const now = new Date();
    const purchases = store.db.purchases.filter(x => isToday(x.time, now)).reverse();
    return { purchases, count: purchases.length };
  });
}

module.exports = { register };
