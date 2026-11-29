/*
 * csv.js — reading purchase-list CSV files and writing CSV downloads (Excel-friendly: UTF-8 BOM).
 */
'use strict';
const { EXPIRY_RE } = require('../http/validate');
const { matchListName } = require('./matching');

// Split one CSV line, with "quoted, values" and "" for a quote.
function splitCsvLine(line) {
  const out = [];
  let cur = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out.map(v => v.trim());
}

// Rows (arrays) -> CSV text with CRLF line ends.
function toCsv(rows) {
  const cell = v => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return rows.map(r => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

// CSV text as a download: the BOM makes Excel read ₹ and Hindi correctly.
const csvBuffer = rows => Buffer.from('﻿' + toCsv(rows), 'utf8');

// A purchase list "name,qty,unit,batch,expiry,price" -> preview rows with matches (nothing is saved).
// Returns { rows } or throws { message } for a missing header.
function previewPurchaseCsv(text) {
  const rows = text.replace(/^﻿/, '').split(/\r?\n/).filter(r => r.trim());
  if (!rows.length) return { error: 'the CSV is empty' };
  const header = splitCsvLine(rows[0]).map(h => h.toLowerCase());
  const col = name => header.indexOf(name);
  if (col('name') < 0 || col('qty') < 0) return { error: 'the first line must be a header with at least: name,qty' };
  if (rows.length > 5001) return { error: 'at most 5000 rows' };
  return {
    rows: rows.slice(1).map((line, n) => {
      const cells = splitCsvLine(line);
      const get = name => (col(name) >= 0 ? cells[col(name)] || '' : '');
      const name = get('name');
      const qty = Number(get('qty'));
      const unitRaw = get('unit').toLowerCase();
      const unit = /^(tab|tabs|tablet|tablets|goli|cap|capsule|capsules)$/.test(unitRaw) ? 'tab' : 'pack';
      const row = { row: n + 2, name, qty: qty > 0 ? qty : null, unit,
        batch: get('batch').toUpperCase(), expiry: get('expiry'), price: Number(get('price')) > 0 ? Number(get('price')) : null };
      const problems = [];
      if (!name) problems.push('name is empty');
      if (!(qty > 0)) problems.push('qty must be greater than 0');
      if (row.expiry && !EXPIRY_RE.test(row.expiry)) problems.push('expiry must look like 2028-03');
      Object.assign(row, name ? matchListName(name) : { matched: null, options: [] });
      if (problems.length) row.problems = problems;
      return row;
    })
  };
}

module.exports = { splitCsvLine, toCsv, csvBuffer, previewPurchaseCsv };
