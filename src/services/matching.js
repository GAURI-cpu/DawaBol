/*
 * matching.js — the fast spoken-name index over the whole stock (~2.4 lakh medicines).
 *
 * Index: first 2 letters of phon(brand) -> Map(phon(brand) -> [stock positions]). Grouping by the unique
 * phonetic brand means "Dolo" is scored once, not once per Dolo item. A shop-taught alias always wins.
 */
'use strict';
const { store } = require('../db/store');
const { phon, similarity } = require('./parser');

let byId = new Map();      // id -> item
let indexById = new Map(); // id -> position in db.stock
let buckets = new Map();
let searchText = [];       // lowercase "name|brand|salt" per item, for GET /api/stock
let matchStrength = [];    // per item: its strength, else the first dose in its brand ("Moxybless CV 500mg/125mg" -> "500")
let variantTokens = [];    // per item: short letter words after the first one ("Ebram M" -> ["m"], "Montair LC" -> ["lc"])

const getItem = id => byId.get(String(id));
const hasItem = id => byId.has(String(id));
const indexOf = id => indexById.get(String(id));

// What people say for a brand. The catalogue's brand field often carries the dose and the form
// ("Moxybless CV 500mg/125mg", "Clingen Plus Suppository"); nobody says those words, so the
// matching key leaves them out. A number without a unit stays ("Liv 52").
const DOSE_IN_BRAND = /\b\d+(?:\.\d+)?\s*(?:mg|mcg|g|gm|ml|iu|%)(?:\s*\/\s*\d*(?:\.\d+)?\s*(?:mg|mcg|g|gm|ml|iu|%)?)*/gi;
const FORM_IN_BRAND = /\b(?:tablets?|capsules?|syrup|suspension|injection|suppository|suppositories|cream|gel|ointment|lotion|drops?|solution|cartridge|inhaler|spray|powder|sachet|vial|infusion)\b/gi;
function spokenBrand(brand) {
  const raw = String(brand || '');
  const s = raw.replace(DOSE_IN_BRAND, ' ').replace(FORM_IN_BRAND, ' ').replace(/\s+/g, ' ').trim();
  return s || raw;
}
function effectiveStrength(item) {
  if (item.strength) return String(item.strength);
  const m = /\b(\d+(?:\.\d+)?)\s*(?:mg|mcg|iu)\b/i.exec(String(item.brand || ''));
  return m ? m[1] : '';
}

// Hindi letter names as speech recognition writes them ("पी" -> "pi", "एमआर" -> "emar").
const LETTER_NAMES = { a: ['e', 'ae'], b: ['bi', 'bee'], c: ['si', 'see'], d: ['di', 'dee'], e: ['i', 'ee'], f: ['ef', 'eff'],
  g: ['ji', 'jee'], h: ['ech', 'aich', 'ach'], i: ['ai', 'aai'], j: ['je', 'jay'], k: ['ke', 'kay'], l: ['el'], m: ['em'],
  n: ['en'], o: ['o', 'oh'], p: ['pi', 'pee'], q: ['kyu', 'kyoo'], r: ['ar', 'aar'], s: ['es', 'ess'], t: ['ti', 'tee'],
  u: ['yu', 'you'], v: ['vi', 'vee'], w: ['dablyu', 'dabalyu', 'dablu'], x: ['eks', 'ex'], y: ['vai', 'wai', 'why'], z: ['jed', 'zed', 'zee'] };
const LETTER_BY_NAME = Object.entries(LETTER_NAMES).flatMap(([l, names]) => names.map(n => [n, l]))
  .sort((a, b) => b[0].length - a[0].length);
// "emar" -> "mr", "elsi" -> "lc", "pi" -> "p"; null when the word is not made of letter names.
function letterNamesToLetters(word) {
  const memo = new Map();
  const walk = i => {
    if (i === word.length) return '';
    if (memo.has(i)) return memo.get(i);
    let out = null;
    for (const [name, letter] of LETTER_BY_NAME) {
      if (word.startsWith(name, i)) { const rest = walk(i + name.length); if (rest !== null) { out = letter + rest; break; } }
    }
    memo.set(i, out);
    return out;
  };
  return word.length >= 2 ? walk(0) : null;
}

// Short letter words after the first word: the part of a name that tells variants apart
// ("Ebram M", "Huminsulin N", "Montair LC"). For spoken words each entry is [as said, as letters]
// ("pi" -> ["pi", "p"], "emar" -> ["emar", "mr"]) and either form may match.
function shortTokens(text, spoken) {
  const words = String(text || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).slice(1);
  const out = [];
  for (const w of words) {
    if (!/^[a-z]+$/.test(w)) continue;
    if (!spoken) { if (w.length <= 3) out.push(w); continue; }
    const letters = letterNamesToLetters(w);
    const alt = letters && letters.length <= 3 ? letters : null;
    if (w.length <= 3 || alt) out.push([w, alt || w]);
  }
  return out;
}

// Put one item (at position i in db.stock) into the id map, the search text and the brand buckets.
function indexItem(item, i) {
  byId.set(item.id, item);
  indexById.set(item.id, i);
  searchText[i] = `${item.name}|${item.brand}|${item.salt}`.toLowerCase();
  const said = spokenBrand(item.brand);
  matchStrength[i] = effectiveStrength(item);
  variantTokens[i] = shortTokens(said, false);
  const p = phon(said);
  if (!p) return;
  const key = p.slice(0, 2);
  if (!buckets.has(key)) buckets.set(key, new Map());
  const group = buckets.get(key);
  if (!group.has(p)) group.set(p, []);
  group.get(p).push(i);
}

function buildMatchIndex() {
  const stock = store.db.stock;
  const t0 = Date.now();
  buckets = new Map();
  byId = new Map();
  indexById = new Map();
  searchText = new Array(stock.length);
  matchStrength = new Array(stock.length);
  variantTokens = new Array(stock.length);
  stock.forEach(indexItem);
  console.log(`[index] ${stock.length} items, ${buckets.size} buckets, built in ${Date.now() - t0} ms`);
}

// A new item at the end of db.stock (already pushed by the caller).
function addToMatchIndex(item) {
  const i = store.db.stock.length - 1;
  searchText.push('');
  indexItem(item, i);
}

// Score every brand in the given buckets against the spoken phonetic key.
// Strength: +0.15 when it matches the item's strength (or the dose written in its brand), -0.3 when it differs.
// Variant letters ("Ebram M" vs "Ebram", "Huminsulin N" vs "R"): -0.08 for each one said but missing, or
// present but not said (at most -0.16), because the phonetic key alone cannot tell them apart.
function scoreBuckets(keys, q, strength, spokenTokens, out, seen) {
  for (const key of keys) {
    const group = buckets.get(key);
    if (!group || seen.has(key)) continue;
    seen.add(key);
    for (const [brandPhon, idxs] of group) {
      const base = similarity(q, brandPhon);
      if (base < 0.4) continue;   // too different to be useful
      for (const i of idxs) {
        let score = base;
        const itemStrength = matchStrength[i];
        if (strength) {
          if (itemStrength === strength) score += 0.15;
          else if (itemStrength) score -= 0.3;
        }
        const mine = variantTokens[i];
        let miss = 0;
        for (const [said, asLetters] of spokenTokens) if (!mine.includes(said) && !mine.includes(asLetters)) miss++;
        for (const t of mine) if (!spokenTokens.some(([said, asLetters]) => said === t || asLetters === t)) miss++;
        score -= Math.min(miss, 2) * 0.08;
        out.push({ i, score });
      }
    }
  }
}

// The best 5 medicines for a spoken name (+ strength): [{ item, score, learned? }].
function match(spoken, strength) {
  const q = phon(spoken);
  const results = [];
  if (!q) return results;
  strength = strength || '';
  const stock = store.db.stock;

  // A shopkeeper-taught alias always wins (older aliases were saved with the decimal point removed).
  const aliases = store.db.aliases;
  const aliasId = aliases[q + '|' + strength] || aliases[q + '|' + strength.replace(/\D/g, '')];
  const aliasItem = aliasId && byId.get(aliasId);
  if (aliasItem) results.push({ item: aliasItem, score: 1, learned: true });

  // Main bucket first; widen to buckets with the same first letter if there are fewer than 5 good hits.
  const scored = [];
  const seen = new Set();
  const spokenTokens = shortTokens(spoken, true);
  scoreBuckets([q.slice(0, 2)], q, strength, spokenTokens, scored, seen);
  if (scored.filter(s => s.score >= 0.5).length < 5) {
    const wider = [...buckets.keys()].filter(k => k[0] === q[0]);
    scoreBuckets(wider, q, strength, spokenTokens, scored, seen);
  }

  // Highest score first; on ties prefer the shorter (simpler) name.
  scored.sort((a, b) => b.score - a.score || stock[a.i].name.length - stock[b.i].name.length);
  for (const s of scored) {
    if (results.length >= 5) break;
    const item = stock[s.i];
    if (aliasItem && item.id === aliasItem.id) continue;
    results.push({ item, score: Math.round(s.score * 1000) / 1000 });
  }
  return results;
}

// GET /api/stock search: names / brands that START with q first ("dolo" -> Dolo 650 before Aldoloc), then the rest.
function searchStock(q, limit) {
  const stock = store.db.stock;
  const first = [], rest = [];
  for (let i = 0; i < stock.length && first.length < limit; i++) {
    if (!q) { first.push(stock[i]); continue; }
    if (!searchText[i].includes(q)) continue;
    const item = stock[i];
    if (item.name.toLowerCase().startsWith(q) || item.brand.toLowerCase().startsWith(q)) first.push(item);
    else if (rest.length < limit) rest.push(item);
  }
  return first.concat(rest).slice(0, limit);
}

// Words in a purchase-list name that are not part of the brand ("Telma 40 Tablet" -> brand "telma").
const CSV_NOISE = new Set(['tablet', 'tablets', 'tab', 'tabs', 'capsule', 'capsules', 'cap', 'caps', 'syrup',
  'injection', 'inj', 'strip', 'strips', 'mg', 'ml', 'gm', 'g', 'mcg', 'cream', 'gel', 'drops', 'drop',
  'suspension', 'susp', 'bottle', 'tube', 'pack', 'of']);

// Match a purchase-list name like "Telma 40 Tablet" the same way /api/match does.
// Returns { matched: { id, name, score } | null, options: [{ id, name, score }] }.
function matchListName(name) {
  const words = String(name).toLowerCase().replace(/(\d)([a-z])/g, '$1 $2').replace(/([a-z])(\d)/g, '$1 $2')
    .replace(/[^a-z0-9.\s-]/g, ' ').split(/[\s-]+/).filter(Boolean);
  const strength = (words.find(w => /^\d+(\.\d+)?$/.test(w)) || '');
  const brandWords = words.filter(w => !/^\d/.test(w) && !CSV_NOISE.has(w));
  const results = match(brandWords.join(' '), strength);
  const options = results.slice(0, 3).map(r => ({ id: r.item.id, name: r.item.name, score: r.score }));
  if (!results.length || results[0].score < 0.62) return { matched: null, options };
  const best = results[0];
  const close = results.filter(r => best.score - r.score <= 0.06 + 1e-9);
  const sameStrength = strength ? results.filter(r => r.score >= 0.62 && r.item.strength === strength) : [];
  const sure = close.length === 1 || (sameStrength.length === 1 && close.includes(sameStrength[0]));
  const pick = sameStrength.length === 1 && close.includes(sameStrength[0]) ? sameStrength[0] : best;
  return { matched: sure ? { id: pick.item.id, name: pick.item.name, score: pick.score } : null, options };
}

module.exports = { getItem, hasItem, indexOf, buildMatchIndex, addToMatchIndex, match, searchStock, matchListName, spokenBrand };
