/*
 * company.js — medicines by manufacturer ("Cipla ka stock", "Azithromycin 500 Cipla wala").
 */
'use strict';
const { store } = require('../db/store');

// Manufacturer name in lowercase ("Cipla Ltd" -> "cipla ltd"), and a cleaned "maker=" search value.
const makerOf = item => String(item.maker || '').toLowerCase();
const makerPrefix = v => String(v || '').toLowerCase().replace(/[^a-z0-9' ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);

// A company's medicines that are in stock, most stock first: { maker, total, inStock, items }.
function companyStock(makerValue, limit) {
  const maker = makerPrefix(makerValue);
  const all = store.db.stock.filter(item => makerOf(item).startsWith(maker));
  const inStock = all.filter(item => item.stock > 0)
    .sort((a, b) => b.stock - a.stock || String(a.name || a.brand).localeCompare(String(b.name || b.brand)));
  return { maker, total: all.length, inStock: inStock.length, items: inStock.slice(0, limit) };
}

module.exports = { makerOf, makerPrefix, companyStock };
