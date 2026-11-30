/*
 * matching.js — the fast spoken-name index over the whole stock (~2.4 lakh medicines).
 *
 * Index: first 2 letters of phon(brand) -> Map(phon(brand) -> [stock positions]). Grouping by the unique
 * phonetic brand means "Dolo" is scored once, not once per Dolo item. A shop-taught alias always wins.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { store, ownAt } = require('../db/store');
const { phon, similarity } = require('./parser');

// Ranking prior: what the shop really sells comes first among similar-sounding names. It only orders
// candidates (results carry it as `prior`); decide() still needs a sure spoken match to add anything.
const PRIOR_STOCKED = 0.15;   // received on a purchase / stock-in here and still in stock
const PRIOR_TOP = 0.10;       // among the shop's top sellers
const PRIOR_COMMON = 0.05;    // a common Indian counter brand (data/common-brands.json)
const TOP_SELLERS = 50;
// A spoken name that is only the start of a longer brand ("dol" -> Dolonex, "pand" -> Pan-D DSR) is a guess:
// its name score stays between these two, so it is always confirmed, never added silently.
const PREFIX_MIN = 0.7, PREFIX_MAX = 0.78;

// The index has two layers (store.shop.ix.match = { base, baseLen, ext, shopCache }):
//   base  the shared catalogue's index, built once and used by every shop (positions 0 .. baseLen-1). It holds no
//         item objects: an item is always read from the shop's own db.stock[position] (its own copy once changed).
//   ext   the medicines this shop added itself (positions >= baseLen), small.
// A db without the shared catalogue (tests, tools) gets a base of its own.
//   indexById: id -> position · buckets: see above · searchText: lowercase "name|brand|salt" (GET /api/stock)
//   matchStrength: the strength, else the first dose in the brand ("Moxybless CV 500mg/125mg" -> "500")
//   variantTokens: short letter words after the first one ("Ebram M" -> ["m"], "Montair LC" -> ["lc"])
//   commonPrior: true when the brand is a common counter brand · shopCache: items received here / top sellers
function newIndex(small) {
  const list = () => (small ? new Map() : []);
  return { indexById: new Map(), buckets: new Map(), searchText: list(), matchStrength: list(), variantTokens: list(), commonPrior: list() };
}
function matchIx() {
  if (!store.shop.ix.match) buildMatchIndex();
  return store.shop.ix.match;
}
// One per-position value from whichever layer holds position i.
const at = (ix, name, i) => (i < ix.baseLen ? ix.base[name][i] : ix.ext[name].get(i));

// Common counter brands, by their words: "pan d" matches Pan-D, "dolo" matches Dolo / Dolo 650.
const brandWords = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
let commonByFirst = null;
function commonBrands() {
  if (commonByFirst) return commonByFirst;
  commonByFirst = new Map();
  let list = [];
  try { list = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'data', 'common-brands.json'), 'utf8')).brands || []; }
  catch (e) { /* the list is optional */ }
  for (const b of list) {
    const words = brandWords(b).split(' ').filter(Boolean);
    if (!words.length) continue;
    if (!commonByFirst.has(words[0])) commonByFirst.set(words[0], []);
    commonByFirst.get(words[0]).push(words);
  }
  return commonByFirst;
}
function isCommonBrand(brand) {
  const words = brandWords(brand).split(' ').filter(Boolean);
  const entries = words.length ? commonBrands().get(words[0]) : null;
  return !!entries && entries.some(e => e.every((w, k) => words[k] === w));
}

// Items received on a purchase here, and the top sellers: recomputed when purchases / bills change.
function shopSets() {
  const ix = matchIx();
  const db = store.db;
  if (ix.shopCache.purchases === db.purchases.length && ix.shopCache.bills === db.bills.length) return ix.shopCache;
  const stocked = new Set();
  db.purchases.forEach(p => (p.lines || []).forEach(l => stocked.add(String(l.id))));
  const sold = new Map();
  db.bills.forEach(b => (b.lines || []).forEach(l => sold.set(String(l.id), (sold.get(String(l.id)) || 0) + (Number(l.qty) || 0))));
  const top = new Set([...sold].sort((a, b) => b[1] - a[1]).slice(0, TOP_SELLERS).map(([id]) => id));
  ix.shopCache = { purchases: db.purchases.length, bills: db.bills.length, stocked, top };
  return ix.shopCache;
}

// The ranking prior of one item (position i in db.stock): +0.15 received here and in stock,
// +0.10 a top seller, +0.05 a common counter brand.
function priorOf(i, item) {
  const ix = matchIx();
  const sets = shopSets();
  let p = 0;
  if (sets.stocked.has(String(item.id)) && item.stock > 0) p += PRIOR_STOCKED;
  if (sets.top.has(String(item.id))) p += PRIOR_TOP;
  if (at(ix, 'commonPrior', i)) p += PRIOR_COMMON;
  return Math.round(p * 1000) / 1000;
}

function indexOf(id) {
  const ix = matchIx(), k = String(id);
  const i = ix.base.indexById.get(k);
  return i !== undefined ? i : ix.ext.indexById.get(k);
}
const hasItem = id => indexOf(id) !== undefined;
// The shop's item for an id. A shared catalogue item becomes the shop's own copy here, so whatever the caller
// changes (a sale, stock-in, a new MRP) stays in this shop; only copies that differ are saved (db/store.js).
function getItem(id) {
  const i = indexOf(id);
  return i === undefined ? undefined : ownAt(i);
}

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

// Put one item (at position i in db.stock) into one index layer: the id map, the search text and the brand buckets.
const put = (ix, name, i, v) => { if (ix[name] instanceof Map) ix[name].set(i, v); else ix[name][i] = v; };
function indexItem(ix, item, i) {
  ix.indexById.set(item.id, i);
  put(ix, 'searchText', i, `${item.name}|${item.brand}|${item.salt}`.toLowerCase());
  const said = spokenBrand(item.brand);
  put(ix, 'matchStrength', i, effectiveStrength(item));
  put(ix, 'variantTokens', i, shortTokens(said, false));
  put(ix, 'commonPrior', i, isCommonBrand(said));
  const p = phon(said);
  if (!p) return;
  const key = p.slice(0, 2);
  if (!ix.buckets.has(key)) ix.buckets.set(key, new Map());
  const group = ix.buckets.get(key);
  if (!group.has(p)) group.set(p, []);
  group.get(p).push(i);
}

// The index of a whole list (the shared catalogue once, or a db of its own).
function buildBase(items) {
  const t0 = Date.now();
  const ix = newIndex(false);
  items.forEach((item, i) => indexItem(ix, item, i));
  console.log(`[index] ${items.length} items, ${ix.buckets.size} buckets, built in ${Date.now() - t0} ms`);
  return ix;
}
// The shared catalogue's index, built once (start-up) and kept on the catalogue.
function catalogueMatchIndex(cat) {
  if (!cat.ix.match) cat.ix.match = buildBase(cat.items);
  return cat.ix.match;
}

// The current shop's index: the shared catalogue's (no work) + its own added medicines.
function buildMatchIndex() {
  const db = store.db, cat = db.catalogue;
  const base = cat ? catalogueMatchIndex(cat) : buildBase(db.stock);
  const baseLen = cat ? cat.items.length : db.stock.length;
  const ix = { base, baseLen, ext: newIndex(true), shopCache: { purchases: -1, bills: -1, stocked: new Set(), top: new Set() } };
  for (let i = baseLen; i < db.stock.length; i++) indexItem(ix.ext, db.stock[i], i);
  store.shop.ix.match = ix;
}

// A new item at the end of db.stock (already pushed by the caller).
function addToMatchIndex(item) {
  indexItem(matchIx().ext, item, store.db.stock.length - 1);
}

// Score every brand in the given buckets against the spoken phonetic key.
// Strength: +0.15 when it matches the item's strength (or the dose written in its brand), -0.3 when it differs.
// Variant letters ("Ebram M" vs "Ebram", "Huminsulin N" vs "R"): -0.08 for each one said but missing, or
// present but not said (at most -0.16), because the phonetic key alone cannot tell them apart.
function scoreBuckets(keys, q, strength, spokenTokens, out, seen) {
  const ix = matchIx();
  for (const key of keys) {
    if (seen.has(key)) continue;
    seen.add(key);
    const groups = [ix.base.buckets.get(key), ix.ext.buckets.get(key)].filter(Boolean);
    for (const [brandPhon, idxs] of groups.flatMap(g => [...g])) {
      let base = similarity(q, brandPhon);
      let prefix = false;
      // Only the start of a longer name was said ("dol" for Dolonex, "pand" for Pan-D DSR): a guess to confirm.
      if (q.length >= 3 && brandPhon.length > q.length && brandPhon.startsWith(q) && /[a-z]/.test(brandPhon.slice(q.length))) {
        base = Math.min(PREFIX_MAX, Math.max(PREFIX_MIN, base));
        prefix = true;
      }
      if (base < 0.4) continue;   // too different to be useful
      for (const i of idxs) {
        let score = base;
        const itemStrength = at(ix, 'matchStrength', i);
        if (strength) {
          if (itemStrength === strength) score += 0.15;
          else if (itemStrength) score -= 0.3;
        }
        const mine = at(ix, 'variantTokens', i);
        let miss = 0;
        for (const [said, asLetters] of spokenTokens) if (!mine.includes(said) && !mine.includes(asLetters)) miss++;
        for (const t of mine) if (!spokenTokens.some(([said, asLetters]) => said === t || asLetters === t)) miss++;
        score -= Math.min(miss, 2) * 0.08;
        out.push({ i, score, base, prefix });
      }
    }
  }
}

// The best 5 medicines for a spoken name (+ strength): [{ item, score, base, prior, learned? }].
// score: how well the name (and strength) matches; base: the name alone; prior: what the shop sells.
// Ranked by score + prior, so among similar names the shop's own stock comes first.
function match(spoken, strength) {
  const ix = matchIx();
  const q = phon(spoken);
  const results = [];
  if (!q) return results;
  strength = strength || '';
  const stock = store.db.stock;

  // A shopkeeper-taught alias always wins (older aliases were saved with the decimal point removed).
  const aliases = store.db.aliases;
  const aliasId = aliases[q + '|' + strength] || aliases[q + '|' + strength.replace(/\D/g, '')];
  const aliasAt = aliasId ? indexOf(aliasId) : undefined;
  const aliasItem = aliasAt === undefined ? null : stock[aliasAt];
  if (aliasItem) results.push({ item: aliasItem, score: 1, base: 1, prior: 0, learned: true });

  // Main bucket first; widen to buckets with the same first letter if there are fewer than 5 good hits.
  const scored = [];
  const seen = new Set();
  const spokenTokens = shortTokens(spoken, true);
  scoreBuckets([q.slice(0, 2)], q, strength, spokenTokens, scored, seen);
  if (scored.filter(s => s.score >= 0.5).length < 5) {
    const wider = [...new Set([...ix.base.buckets.keys(), ...ix.ext.buckets.keys()])].filter(k => k[0] === q[0]);
    scoreBuckets(wider, q, strength, spokenTokens, scored, seen);
  }

  // Highest score + prior first; on ties prefer the shorter (simpler) name.
  for (const s of scored) s.prior = priorOf(s.i, stock[s.i]);
  scored.sort((a, b) => (b.score + b.prior) - (a.score + a.prior) || stock[a.i].name.length - stock[b.i].name.length);
  for (const s of scored) {
    if (results.length >= 5) break;
    const item = stock[s.i];
    if (aliasItem && item.id === aliasItem.id) continue;
    const r = { item, score: Math.round(s.score * 1000) / 1000, base: Math.round(s.base * 1000) / 1000, prior: s.prior };
    if (s.prefix) r.prefix = true;   // the spoken name is only the start of this brand
    results.push(r);
  }
  return results;
}

// GET /api/stock search: names / brands that START with q first ("dolo" -> Dolo 650 before Aldoloc), then the rest.
function searchStock(q, limit) {
  const ix = matchIx();
  const stock = store.db.stock;
  const first = [], rest = [];
  for (let i = 0; i < stock.length && first.length < limit; i++) {
    if (!q) { first.push(stock[i]); continue; }
    if (!at(ix, 'searchText', i).includes(q)) continue;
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
  // Purchase bills are matched on the printed name alone: best score first, no prior.
  const results = match(brandWords.join(' '), strength)
    .sort((a, b) => (b.learned ? 1 : 0) - (a.learned ? 1 : 0) || b.score - a.score);
  const options = results.slice(0, 3).map(r => ({ id: r.item.id, name: r.item.name, score: r.score }));
  if (!results.length || results[0].score < 0.62) return { matched: null, options };
  const best = results[0];
  const close = results.filter(r => best.score - r.score <= 0.06 + 1e-9);
  const sameStrength = strength ? results.filter(r => r.score >= 0.62 && r.item.strength === strength) : [];
  const sure = close.length === 1 || (sameStrength.length === 1 && close.includes(sameStrength[0]));
  const pick = sameStrength.length === 1 && close.includes(sameStrength[0]) ? sameStrength[0] : best;
  return { matched: sure ? { id: pick.item.id, name: pick.item.name, score: pick.score } : null, options };
}

// Words the app may use to re-split run-together speech ("dolodo" -> "dolo do"): the first words of the
// common counter brands and of the brands the shop has received or sells most.
function knownBrandWords() {
  const ix = matchIx();
  const sets = shopSets();
  const words = new Set();
  const add = name => { const w = brandWords(name).split(' ')[0]; if (w && w.length >= 3 && /^[a-z]+$/.test(w)) words.add(w); };
  for (const entries of commonBrands().values()) entries.forEach(e => add(e.join(' ')));
  for (const id of new Set([...sets.stocked, ...sets.top])) { const i = indexOf(id); if (i !== undefined) add(spokenBrand(store.db.stock[i].brand)); }
  return [...words].sort();
}

// The lexicon for sound-based brand spotting in the app (public/js/parser/spot.js), in priority order:
//   tier 0  brands this shop received / sells most (its own medicines too), tier 1  common counter brands,
//   aliases the phonetic keys of names this shop taught ("pandey" after the chemist picked Pan-D once).
function spotLexicon() {
  const sets = shopSets();
  const brands = new Map();
  const add = (name, tier) => {
    const say = brandWords(spokenBrand(name));
    if (!say || !/[a-z]{2}/.test(say)) return;
    if (!brands.has(say) || brands.get(say) > tier) brands.set(say, tier);
  };
  for (const id of new Set([...sets.stocked, ...sets.top])) { const i = indexOf(id); if (i !== undefined) add(store.db.stock[i].brand, 0); }
  const ix = matchIx();
  for (const i of ix.ext.indexById.values()) add(store.db.stock[i].brand, 0);   // medicines the shop added itself
  for (const entries of commonBrands().values()) entries.forEach(e => add(e.join(' '), 1));
  const aliases = Object.keys(store.db.aliases || {}).map(k => k.split('|')[0]).filter(k => k.length >= 3);
  return { brands: [...brands].map(([say, tier]) => ({ say, tier })), aliases: [...new Set(aliases)] };
}

module.exports = { spotLexicon, catalogueMatchIndex, getItem, hasItem, indexOf, buildMatchIndex, addToMatchIndex, match, searchStock, matchListName, spokenBrand, knownBrandWords };
