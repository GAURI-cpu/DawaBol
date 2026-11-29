/*
 * salt.js — salt intelligence: which medicines share the same ingredients (and doses).
 *   parseSalt("Amoxycillin (500mg) + Clavulanic Acid (125mg)") -> [{ name: "amoxicillin", amount: "500mg" }, ...]
 *   saltKey(...) -> "amoxicillin:500mg+clavulanic acid:125mg" (same ingredients + amounts, any order)
 */
'use strict';
const { store } = require('../db/store');
const { phon, similarity } = require('./parser');
const { getItem, indexOf } = require('./matching');
const { sellableQty } = require('./batches');
const { unitPrice } = require('./pricing');
const { makerOf, makerPrefix } = require('./company');
const { round2 } = require('../http/validate');

// Different spellings of the same ingredient -> one name.
const SALT_SYNONYMS = {
  'amoxycillin': 'amoxicillin',
  'acetaminophen': 'paracetamol',
  'paracetamol/acetaminophen': 'paracetamol',
  'potassium clavulanate': 'clavulanic acid',
  'clavulanate potassium': 'clavulanic acid',
  'cetrizine': 'cetirizine',
  'cholecalciferol': 'vitamin d3',
  'vitamin d3 (cholecalciferol)': 'vitamin d3'
};

// Clean up one ingredient name: lowercase, single spaces, "Thiamine(Vitamin B1)" -> "thiamine (vitamin b1)".
function canonicalSalt(name) {
  const n = String(name || '').toLowerCase().replace(/\s*\(\s*/g, ' (').replace(/\s*\)/g, ')').replace(/\s+/g, ' ').trim();
  return SALT_SYNONYMS[n] || n;
}

// Split at "+" (and at "," between two dosed ingredients), ignoring anything inside brackets
// so "Meningococcal Vaccine (Group A, C, Y & W-135)" stays whole.
function splitTopLevel(text) {
  const parts = [];
  let depth = 0, cur = '';
  for (const c of text) {
    if (c === '(') depth++;
    if (c === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && (c === '+' || c === ',')) { parts.push({ text: cur, sep: c }); cur = ''; continue; }
    cur += c;
  }
  parts.push({ text: cur, sep: null });
  // Re-join pieces split at a comma unless both sides carry their own dose: "Rabies vaccine, Human (2.5IU)".
  const out = [];
  const hasDose = s => /\(\s*[\d.]+[^)]*\)\s*$|\(\s*na\s*\)\s*$/i.test(s);
  parts.forEach((p, i) => {
    const prev = parts[i - 1];
    if (prev && prev.sep === ',' && !(hasDose(out[out.length - 1]) && hasDose(p.text))) out[out.length - 1] += ',' + p.text;
    else out.push(p.text);
  });
  return out.map(s => s.trim()).filter(Boolean);
}

// The dose is the LAST bracket when it starts with a number ("Vitamin B6 (Pyridoxine) (10mg)").
function parseSalt(salt) {
  return splitTopLevel(String(salt || '')).map(part => {
    const m = /\(([^()]*)\)\s*$/.exec(part);
    let amount = '', name = part;
    if (m && /^\s*(\d|\.\d|na\s*$)/i.test(m[1])) {
      amount = m[1].replace(/\s+/g, '').toLowerCase();
      if (amount === 'na') amount = '';
      name = part.slice(0, m.index);
    }
    return { name: canonicalSalt(name), amount };
  }).filter(p => p.name);
}

function saltKey(itemOrSalt) {
  const salt = typeof itemOrSalt === 'string' ? itemOrSalt : (itemOrSalt && itemOrSalt.salt);
  return parseSalt(salt).map(p => p.name + ':' + p.amount).sort().join('+');
}

/* ---------------- The salt index ---------------- */

// Per shop (store.shop.ix.salt): saltOf: stock position -> { key, parts } · bySaltKey: saltKey -> [positions]
// byIngredient: ingredient name -> [positions] · saltNames: every distinct ingredient name (sorted) · saltPhon: phon() of each
function saltIx() {
  const shop = store.shop;
  if (!shop.ix.salt) shop.ix.salt = { saltOf: [], bySaltKey: new Map(), byIngredient: new Map(), saltNames: [], saltPhon: [] };
  return shop.ix.salt;
}

// Add one item to the salt maps. Returns true if it brought a new ingredient name.
function saltIndexItem(item, i, cache) {
  const ix = saltIx();
  let info = cache && cache.get(item.salt);
  if (!info) {
    const parts = parseSalt(item.salt);
    info = { parts, key: parts.map(p => p.name + ':' + p.amount).sort().join('+') };
    if (cache) cache.set(item.salt, info);
  }
  ix.saltOf[i] = info;
  if (!info.key) return false;
  if (!ix.bySaltKey.has(info.key)) ix.bySaltKey.set(info.key, []);
  ix.bySaltKey.get(info.key).push(i);
  let added = false;
  for (const name of new Set(info.parts.map(p => p.name))) {
    if (!ix.byIngredient.has(name)) { ix.byIngredient.set(name, []); added = true; }
    ix.byIngredient.get(name).push(i);
  }
  return added;
}

function buildSaltIndex() {
  const ix = saltIx();
  const stock = store.db.stock;
  const t0 = Date.now();
  const cache = new Map();   // ~11k distinct salt strings for ~2 lakh items: parse each once
  ix.saltOf = new Array(stock.length);
  ix.bySaltKey = new Map();
  ix.byIngredient = new Map();
  stock.forEach((item, i) => saltIndexItem(item, i, cache));
  ix.saltNames = [...ix.byIngredient.keys()].sort();
  ix.saltPhon = ix.saltNames.map(phon);
  console.log(`[salt] ${ix.bySaltKey.size} salt combinations, ${ix.saltNames.length} ingredients, built in ${Date.now() - t0} ms`);
}

// A new item at the end of db.stock.
function addToSaltIndex(item) {
  const ix = saltIx();
  if (saltIndexItem(item, store.db.stock.length - 1, null)) {   // a brand-new ingredient name
    ix.saltNames = [...ix.byIngredient.keys()].sort();
    ix.saltPhon = ix.saltNames.map(phon);
  }
}

const getSaltNames = () => saltIx().saltNames;
const saltInfoOf = id => saltIx().saltOf[indexOf(id)] || null;

// The ingredient the shopkeeper meant: exact name, else the closest-sounding one (score >= 0.75).
function resolveIngredient(q) {
  const ix = saltIx();
  const exact = canonicalSalt(q);
  if (ix.byIngredient.has(exact)) return exact;
  const p = phon(exact);
  let best = null, bestScore = 0.75;
  ix.saltPhon.forEach((sp, i) => {
    const s = similarity(p, sp);
    if (s > bestScore) { best = ix.saltNames[i]; bestScore = s; }
  });
  return best;
}

// Brands that contain an ingredient (GET /api/salt). In stock first, then plain (single-ingredient)
// medicines before combinations, then cheapest. Returns { ingredient, strength, total, plainTotal, items }.
function saltSearch(q, strength, makerValue, limit) {
  const ix = saltIx();
  const stock = store.db.stock;
  const maker = makerPrefix(makerValue);
  const ingredient = resolveIngredient(q);
  if (!ingredient) return { ingredient: null, strength, total: 0, plainTotal: 0, items: [] };
  const doseOk = amount => !strength || amount === strength + 'mg' || amount.startsWith(strength + 'mg/');
  const found = (ix.byIngredient.get(ingredient) || []).filter(i =>
    ix.saltOf[i].parts.some(part => part.name === ingredient && doseOk(part.amount)) &&
    (!maker || makerOf(stock[i]).startsWith(maker)));
  found.sort((a, b) =>
    (stock[b].stock > 0) - (stock[a].stock > 0) ||
    (ix.saltOf[a].parts.length === 1 ? 0 : 1) - (ix.saltOf[b].parts.length === 1 ? 0 : 1) ||
    stock[a].price - stock[b].price);
  const items = found.slice(0, limit).map(i => ({ ...stock[i], saltKey: ix.saltOf[i].key }));
  const plainTotal = found.filter(i => ix.saltOf[i].parts.length === 1).length;   // single-ingredient only
  return { ingredient, strength, total: found.length, plainTotal, items };
}

// Cheaper items with exactly the same salt (ingredients and amounts) and the same form, in stock.
function substitutesFor(id, limit) {
  const ix = saltIx();
  const stock = store.db.stock;
  const i = indexOf(id);
  const item = stock[i];
  const info = ix.saltOf[i];
  if (!info || !info.key) return [];
  return (ix.bySaltKey.get(info.key) || [])
    .filter(j => j !== i && stock[j].stock > 0 && stock[j].form === item.form)
    .map(j => stock[j])
    .sort((a, b) => unitPrice(a) - unitPrice(b))
    .slice(0, limit)
    .map(sub => {
      const samePack = (sub.packSize || 1) === (item.packSize || 1);
      return { ...sub, saltKey: info.key, saves: samePack ? round2(item.price - sub.price) : round2(unitPrice(item) - unitPrice(sub)),
        per: samePack ? 'pack' : 'tablet' };
    });
}

// Same salt and dose, any form, that can be sold now (not expired): cheapest per unit first.
function sameSaltInStock(item, limit, now) {
  const ix = saltIx();
  const stock = store.db.stock;
  const i = indexOf(item.id);
  const info = ix.saltOf[i];
  if (!info || !info.key) return [];
  return (ix.bySaltKey.get(info.key) || [])
    .filter(j => j !== i)
    .map(j => stock[j])
    .map(x => ({ x, sellable: sellableQty(x, now) }))
    .filter(({ sellable }) => sellable > 0)
    .sort((a, b) => unitPrice(a.x) - unitPrice(b.x))
    .slice(0, limit)
    .map(({ x, sellable }) => ({ id: x.id, name: x.name, company: x.maker || '', price: x.price, pack: x.pack,
      packSize: x.packSize, form: x.form, stock: sellable, sameSalt: true }));
}

// The same ingredient in 2+ medicines of one bill (POST /api/check; information only).
function doubleDoses(ids) {
  const seen = new Map();   // ingredient -> Map(id -> name)
  for (const id of new Set(ids.map(String))) {
    const item = getItem(id);
    if (!item) continue;
    for (const name of new Set(saltInfoOf(id).parts.map(x => x.name))) {
      if (!seen.has(name)) seen.set(name, new Map());
      seen.get(name).set(id, item.name);
    }
  }
  return [...seen].filter(([, items]) => items.size >= 2)
    .map(([ingredient, items]) => ({ ingredient, ids: [...items.keys()], items: [...items.values()] }));
}

module.exports = { canonicalSalt, parseSalt, saltKey, buildSaltIndex, addToSaltIndex, getSaltNames, saltInfoOf, resolveIngredient,
  saltSearch, substitutesFor, sameSaltInStock, doubleDoses };
