/*
 * indexes.js — build every lookup index over db.stock, and add one new item to all of them.
 */
'use strict';
const { store } = require('../db/store');
const { buildMatchIndex, addToMatchIndex } = require('./matching');
const { buildSaltIndex, addToSaltIndex } = require('./salt');

function buildIndexes() {
  buildMatchIndex();
  buildSaltIndex();
}

// A new medicine: append it to the stock and make it matchable and billable right away.
function addItem(item) {
  store.db.stock.push(item);
  addToMatchIndex(item);
  addToSaltIndex(item);
}

module.exports = { buildIndexes, addItem };
