/*
 * Pharmi server — voice-first billing for Indian chemist shops.
 *
 * Node built-ins only (http, fs, path, url, zlib). No npm packages, no .env, no secret keys.
 * Run:  node server.js          (port = process.env.PORT or 3000)
 *
 * Everything (stock, bills, aliases) lives in memory and is saved to db.json in DB_DIR
 * (env var; default ./data — Docker uses /app/storage, a volume). Medicine source files are
 * always read from ./data. Saves go to db.json.tmp first and are then renamed over db.json, so a crash
 * mid-write never leaves a half-written database.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const zlib = require('zlib');
// The browser's parser also runs here (decide() and salt names), so the server and the app agree.
const P = require('./public/parser.js');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
// PHARMI_DATA_DIR lets tests run the server on a throw-away copy of the data.
const DATA_DIR = process.env.PHARMI_DATA_DIR ? path.resolve(process.env.PHARMI_DATA_DIR) : path.join(ROOT, 'data');
const PUBLIC_DIR = path.join(ROOT, 'public');
// Where db.json (and db.json.tmp) live: DB_DIR if set, otherwise the data folder above.
// (Tests set only PHARMI_DATA_DIR, so their database stays in their throw-away folder.)
const DB_DIR = process.env.DB_DIR ? path.resolve(process.env.DB_DIR) : DATA_DIR;
fs.mkdirSync(DB_DIR, { recursive: true });   // create it if missing (e.g. a fresh Docker volume)
const DB_PATH = path.join(DB_DIR, 'db.json');
const DB_TMP = DB_PATH + '.tmp';
const MAX_BODY = 100 * 1024;          // 100 KB request body limit
const DEFAULT_STOCK = 50;             // starting stock when building from the catalogue

/* ------------------------------------------------------------------ *
 * 1. Loading medicines from the best available source
 * ------------------------------------------------------------------ */

// Turn any stock-like record into the full stock shape. Demo items lack name/variant/form/maker.
const GST_RATES = [0, 5, 12, 18, 28];

function normaliseItem(m) {
  const brand = String(m.brand || '').trim();
  const strength = m.strength == null ? '' : String(m.strength).trim();
  const item = {
    id: String(m.id),
    name: String(m.name || `${brand} ${strength}`).trim(),
    brand,
    strength,
    variant: m.variant || '',
    form: m.form || 'other',
    salt: m.salt || '',
    pack: m.pack || 'pack',
    packSize: Number(m.packSize) > 0 ? Number(m.packSize) : 1,
    price: Math.round((Number(m.price) || 0) * 100) / 100,
    stock: Number(m.stock) >= 0 ? Number(m.stock) : 0,
    batch: m.batch || '',
    expiry: m.expiry || '',
    rx: m.rx === true || m.rx === false ? m.rx : null,   // null = unknown
    maker: m.maker || '',
    // GST % for this item (0, 5, 12, 18 or 28). null = use the shop's default rate.
    gstRate: GST_RATES.includes(Number(m.gstRate)) && m.gstRate !== null && m.gstRate !== '' ? Number(m.gstRate) : null
  };
  // Batch records ({ batch, expiry, qty }) once the item's stock has changed; see batchesOf().
  if (Array.isArray(m.batches)) {
    item.batches = m.batches.filter(b => b && Number(b.qty) > 0)
      .map(b => ({ batch: String(b.batch || ''), expiry: String(b.expiry || ''), qty: Number(b.qty) }));
  }
  return item;
}

// Convert catalogue entries (Kaggle format, price in "mrp") to stock. Same ids as tools/make-stock.js.
function catalogueToStock(catalogue) {
  const stock = [];
  catalogue.forEach((m, i) => {
    if (!m.brand || !(m.mrp > 0)) return;
    stock.push(normaliseItem({
      ...m,
      id: 'M' + String(i + 1).padStart(6, '0'),
      price: m.mrp,
      stock: DEFAULT_STOCK,
      batch: '', expiry: '', rx: null
    }));
  });
  return stock;
}

// Try each source in order; return { source, stock } or exit if nothing is found.
function loadSource() {
  const seed = path.join(DATA_DIR, 'stock.seed.json');
  const gz = path.join(DATA_DIR, 'catalogue.json.gz');
  const cat = path.join(DATA_DIR, 'catalogue.json');
  const demo = path.join(DATA_DIR, 'stock.demo.json');

  const attempts = [
    ['stock.seed.json', seed, () => JSON.parse(fs.readFileSync(seed, 'utf8')).map(normaliseItem)],
    ['catalogue.json.gz', gz, () => catalogueToStock(JSON.parse(zlib.gunzipSync(fs.readFileSync(gz)).toString('utf8')))],
    ['catalogue.json', cat, () => catalogueToStock(JSON.parse(fs.readFileSync(cat, 'utf8')))],
    ['stock.demo.json', demo, () => JSON.parse(fs.readFileSync(demo, 'utf8')).map(normaliseItem)]
  ];

  for (const [name, file, load] of attempts) {
    if (!fs.existsSync(file) || fs.statSync(file).size === 0) continue;
    try {
      const stock = load();
      if (Array.isArray(stock) && stock.length) return { source: name, stock };
      console.warn(`[load] ${name} has no medicines, trying next source`);
    } catch (err) {
      console.warn(`[load] could not read ${name}: ${err.message}, trying next source`);
    }
  }
  console.error('No medicine data found. Add one of: data/stock.seed.json, data/catalogue.json.gz, ' +
    'data/catalogue.json or data/stock.demo.json (see tools/).');
  process.exit(1);
}

/* ------------------------------------------------------------------ *
 * 2. Database (in memory, saved to data/db.json)
 * ------------------------------------------------------------------ */

let db = null;            // { source, stock, bills, aliases }
let byId = new Map();     // id -> item
let indexById = new Map(); // id -> position in db.stock

// Shop details printed on the bill. Kept when demo data is reset.
const DEFAULT_SETTINGS = { shopName: '', address: '', phone: '', drugLicenceNo: '', gstin: '', upiId: '', defaultGstRate: 5, paper: 'A5' };

function freshDb() {
  const { source, stock } = loadSource();
  return { source, stock, bills: [], aliases: {}, purchases: [], settings: { ...DEFAULT_SETTINGS }, sheets: [], reorder: [] };
}

function loadDb() {
  if (fs.existsSync(DB_PATH)) {
    try {
      const saved = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
      if (!Array.isArray(saved.stock) || !saved.stock.length) throw new Error('no stock in db.json');
      return {
        source: saved.source || 'db.json',
        stock: saved.stock.map(normaliseItem),
        bills: Array.isArray(saved.bills) ? saved.bills : [],
        aliases: saved.aliases && typeof saved.aliases === 'object' ? saved.aliases : {},
        purchases: Array.isArray(saved.purchases) ? saved.purchases : [],
        settings: { ...DEFAULT_SETTINGS, ...(saved.settings && typeof saved.settings === 'object' ? saved.settings : {}) },
        sheets: Array.isArray(saved.sheets) ? saved.sheets : [],
        reorder: Array.isArray(saved.reorder) ? saved.reorder : []
      };
    } catch (err) {
      // Keep the broken file for inspection and start again from the source data.
      const bad = DB_PATH + '.corrupt-' + Date.now();
      console.warn(`[db] db.json unreadable (${err.message}); moved to ${path.basename(bad)}, rebuilding`);
      try { fs.renameSync(DB_PATH, bad); } catch { /* ignore */ }
    }
  }
  return null;
}

// Crash-safe write: write the tmp file, then rename over db.json.
// Writes are chained so two saves never touch the tmp file at once.
let writeChain = Promise.resolve();
let saveTimer = null;
let lastWrite = 0;

function writeDb() {
  writeChain = writeChain.then(async () => {
    const json = JSON.stringify(db);
    await fs.promises.writeFile(DB_TMP, json);
    try {
      await fs.promises.rename(DB_TMP, DB_PATH);
    } catch (err) {
      // Windows can briefly lock db.json (antivirus, indexer). Retry once after a short pause.
      await new Promise(r => setTimeout(r, 100));
      await fs.promises.rename(DB_TMP, DB_PATH);
    }
    lastWrite = Date.now();
  }).catch(err => console.error('[db] save failed:', err.message));
  return writeChain;
}

// Debounced save: at most one write per second for non-critical changes.
function scheduleSave() {
  if (saveTimer) return;
  const wait = Math.max(0, 1000 - (Date.now() - lastWrite));
  saveTimer = setTimeout(() => { saveTimer = null; writeDb(); }, wait);
}

// Immediate save (used before answering POST /api/bills and /api/reset).
function saveNow() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  return writeDb();
}

/* ------------------------------------------------------------------ *
 * 3. Fast matching index
 * ------------------------------------------------------------------ */

// Phonetic key so "ajithral" and "Azithral" end up the same.
function phon(s) {
  let t = String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  t = t.replace(/ph/g, 'f').replace(/z/g, 'j').replace(/w/g, 'v').replace(/ck/g, 'k')
       .replace(/q/g, 'k').replace(/x/g, 'ks').replace(/th/g, 't').replace(/dh/g, 'd')
       .replace(/sh/g, 's').replace(/kh/g, 'k').replace(/ai/g, 'a').replace(/ee/g, 'i')
       .replace(/oo/g, 'u').replace(/aa/g, 'a').replace(/y/g, 'i')
       .replace(/c(?=[ei])/g, 's').replace(/c/g, 'k');
  return t.replace(/(.)\1+/g, '$1');   // collapse repeated letters
}

// Classic edit distance, single row of memory.
function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

function similarity(a, b) {
  const max = Math.max(a.length, b.length);
  if (!max) return 0;
  let s = 1 - levenshtein(a, b) / max;
  if (a.length >= 3 && b.length >= 3 && (a.startsWith(b) || b.startsWith(a))) s += 0.1;
  return Math.min(1, s);
}

// Index: first 2 chars of phon(brand) -> Map(phon(brand) -> [stock indexes]).
// Grouping by the unique phonetic brand means "Dolo" is scored once, not once per Dolo item.
let buckets = new Map();
let searchText = [];      // lowercase "name|brand|salt" per item, for /api/stock
let matchStrength = [];   // per item: its strength, else the first dose in its brand ("Moxybless CV 500mg/125mg" -> "500")
let variantTokens = [];   // per item: short letter words after the first one ("Ebram M" -> ["m"], "Montair LC" -> ["lc"])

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

// A spoken strength as digits with its decimal point ("0.5" stays "0.5", "650mg" -> "650").
function cleanStrength(v) {
  return String(v == null ? '' : v).replace(/[^\d.]/g, '').replace(/^\.+|\.+$/g, '');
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

function buildIndex() {
  const t0 = Date.now();
  buckets = new Map();
  byId = new Map();
  indexById = new Map();
  searchText = new Array(db.stock.length);
  matchStrength = new Array(db.stock.length);
  variantTokens = new Array(db.stock.length);
  db.stock.forEach(indexItem);
  console.log(`[index] ${db.stock.length} items, ${buckets.size} buckets, built in ${Date.now() - t0} ms`);
  buildSaltIndex();
}

/* ------------------------------------------------------------------ *
 * 3b. Salt intelligence: which medicines share the same ingredients
 * ------------------------------------------------------------------ */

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

// "Amoxycillin (500mg) + Clavulanic Acid (125mg)" -> [{ name: "amoxicillin", amount: "500mg" }, ...].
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

// Same ingredients + same amounts -> same key, whatever the order: "amoxicillin:500mg+clavulanic acid:125mg".
function saltKey(itemOrSalt) {
  const salt = typeof itemOrSalt === 'string' ? itemOrSalt : (itemOrSalt && itemOrSalt.salt);
  return parseSalt(salt).map(p => p.name + ':' + p.amount).sort().join('+');
}

let saltOf = [];             // stock index -> { key, parts }
let bySaltKey = new Map();   // saltKey -> [stock indexes]
let byIngredient = new Map();// ingredient name -> [stock indexes]
let saltNames = [];          // every distinct ingredient name (sorted)
let saltPhon = [];           // phon() of each name, for fuzzy lookups

// Add one item to the salt maps. Returns true if it brought a new ingredient name.
function saltIndexItem(item, i, cache) {
  let info = cache && cache.get(item.salt);
  if (!info) {
    const parts = parseSalt(item.salt);
    info = { parts, key: parts.map(p => p.name + ':' + p.amount).sort().join('+') };
    if (cache) cache.set(item.salt, info);
  }
  saltOf[i] = info;
  if (!info.key) return false;
  if (!bySaltKey.has(info.key)) bySaltKey.set(info.key, []);
  bySaltKey.get(info.key).push(i);
  let added = false;
  for (const name of new Set(info.parts.map(p => p.name))) {
    if (!byIngredient.has(name)) { byIngredient.set(name, []); added = true; }
    byIngredient.get(name).push(i);
  }
  return added;
}

function buildSaltIndex() {
  const t0 = Date.now();
  const cache = new Map();   // ~11k distinct salt strings for ~2 lakh items: parse each once
  saltOf = new Array(db.stock.length);
  bySaltKey = new Map();
  byIngredient = new Map();
  db.stock.forEach((item, i) => saltIndexItem(item, i, cache));
  saltNames = [...byIngredient.keys()].sort();
  saltPhon = saltNames.map(phon);
  console.log(`[salt] ${bySaltKey.size} salt combinations, ${saltNames.length} ingredients, built in ${Date.now() - t0} ms`);
}

// Find the ingredient the shopkeeper meant: exact name, else the closest-sounding one (score >= 0.75).
function resolveIngredient(q) {
  const exact = canonicalSalt(q);
  if (byIngredient.has(exact)) return exact;
  const p = phon(exact);
  let best = null, bestScore = 0.75;
  saltPhon.forEach((sp, i) => {
    const s = similarity(p, sp);
    if (s > bestScore) { best = saltNames[i]; bestScore = s; }
  });
  return best;
}

// Manufacturer name in lowercase ("Cipla Ltd" -> "cipla ltd"), and a cleaned "maker=" search value.
const makerOf = item => String(item.maker || '').toLowerCase();
const makerPrefix = v => String(v || '').toLowerCase().replace(/[^a-z0-9' ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);

// Brands that contain an ingredient (GET /api/salt). In stock first, then plain (single-ingredient)
// medicines before combinations, then cheapest. Returns { ingredient, strength, total, plainTotal, items }.
function saltSearch(q, strength, makerValue, limit) {
  const maker = makerPrefix(makerValue);
  const ingredient = resolveIngredient(q);
  if (!ingredient) return { ingredient: null, strength, total: 0, plainTotal: 0, items: [] };
  const doseOk = amount => !strength || amount === strength + 'mg' || amount.startsWith(strength + 'mg/');
  const found = (byIngredient.get(ingredient) || []).filter(i =>
    saltOf[i].parts.some(part => part.name === ingredient && doseOk(part.amount)) &&
    (!maker || makerOf(db.stock[i]).startsWith(maker)));
  found.sort((a, b) =>
    (db.stock[b].stock > 0) - (db.stock[a].stock > 0) ||
    (saltOf[a].parts.length === 1 ? 0 : 1) - (saltOf[b].parts.length === 1 ? 0 : 1) ||
    db.stock[a].price - db.stock[b].price);
  const items = found.slice(0, limit).map(i => ({ ...db.stock[i], saltKey: saltOf[i].key }));
  const plainTotal = found.filter(i => saltOf[i].parts.length === 1).length;   // single-ingredient only
  return { ingredient, strength, total: found.length, plainTotal, items };
}

// Price of one tablet/unit, so packs of different sizes can be compared fairly.
const unitPrice = item => item.price / (item.packSize || 1);

/* ------------------------------------------------------------------ *
 * 3c. Customers, low stock and expiry helpers
 * ------------------------------------------------------------------ */

// Phonetic key of a customer name without the polite "ji": "Sharma ji", "Sharmaji" -> "sarma".
function customerKey(name) {
  const n = String(name || '').toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\bji\b/g, ' ')
    .replace(/\s+/g, ' ').trim().replace(/^(.{3,})ji$/, '$1');
  return phon(n);
}

/* ------------------------------------------------------------------ *
 * 3d. Bill maths: discount, GST (MRP includes GST), round off
 * ------------------------------------------------------------------ */

const PAYMENT_MODES = ['cash', 'upi', 'card', 'udhaar'];

// Work out every money figure of a bill on the server (the browser's numbers are never trusted).
// All maths is done in paise (whole numbers) so the parts always add up exactly.
//   lines: [{ amount, gstRate }]   discount: { type: "percent"|"flat", value } or null
// Returns { lines: [{ discount, net, taxable, cgst, sgst }], subtotal, discountAmount, taxable, cgst, sgst, roundOff, total }.
function computeBill(lines, discount) {
  const paise = n => Math.round(n * 100);
  const amounts = lines.map(l => paise(l.amount));
  const subtotal = amounts.reduce((a, b) => a + b, 0);

  let off = 0;
  if (discount) {
    if (discount.type === 'percent') off = Math.round(subtotal * discount.value / 100);
    else off = paise(discount.value);
  }
  off = Math.min(off, subtotal);

  // Share the discount across lines in proportion to their amounts; the last line takes the remainder.
  let given = 0;
  const out = amounts.map((amt, i) => {
    const share = i === amounts.length - 1 ? off - given : (subtotal ? Math.round(off * amt / subtotal) : 0);
    given += share;
    const net = amt - share;
    const rate = lines[i].gstRate;
    const taxable = Math.round(net / (1 + rate / 100));   // MRP already includes GST
    const gst = net - taxable;
    const cgst = Math.round(gst / 2);
    return { discount: share / 100, net: net / 100, taxable: taxable / 100, cgst: cgst / 100, sgst: (gst - cgst) / 100 };
  });
  const sum = key => Math.round(out.reduce((a, l) => a + l[key] * 100, 0));
  const net = subtotal - off;
  const total = Math.round(net / 100) * 100;                 // nearest rupee
  return {
    lines: out,
    subtotal: subtotal / 100, discountAmount: off / 100,
    taxable: sum('taxable') / 100, cgst: sum('cgst') / 100, sgst: sum('sgst') / 100,
    roundOff: (total - net) / 100, total: total / 100
  };
}

// Check a discount from the request: { type: "percent", value: 0..30 } or { type: "flat", value: 0..subtotal }.
function checkDiscount(d, subtotal) {
  if (d === undefined || d === null || d === '') return null;
  if (typeof d !== 'object') throw new HttpError(400, 'discount must be { type, value }');
  const value = Number(d.value);
  if (d.type === 'percent') {
    if (!(value >= 0 && value <= 30)) throw new HttpError(400, 'discount percent must be between 0 and 30');
    return value ? { type: 'percent', value } : null;
  }
  if (d.type === 'flat') {
    if (!(value >= 0) || !Number.isFinite(value)) throw new HttpError(400, 'flat discount must be 0 or more');
    if (value > subtotal + 1e-9) throw new HttpError(400, 'flat discount cannot be more than the subtotal');
    return value ? { type: 'flat', value: round2(value) } : null;
  }
  throw new HttpError(400, 'discount type must be "percent" or "flat"');
}

// Keep only a clean dosage: counts 0..10 for morning/afternoon/night, food, days 1..365, a short note.
function cleanDosage(d) {
  if (!d || typeof d !== 'object') return null;
  const count = v => { const n = Number(v); return n >= 0 && n <= 10 ? round2(n) : 0; };
  const out = {
    morning: count(d.morning), afternoon: count(d.afternoon), night: count(d.night),
    food: ['before', 'after', 'empty'].includes(d.food) ? d.food : null,
    days: Number(d.days) >= 1 && Number(d.days) <= 365 ? Math.round(Number(d.days)) : null,
    note: cleanText(d.note, 100)
  };
  const empty = !out.morning && !out.afternoon && !out.night && !out.food && !out.days && !out.note;
  return empty ? null : out;
}

// Does a bill's customer match this name? (same rule as /api/customers/last)
function sameCustomer(name, other) {
  const a = customerKey(name), b = customerKey(other);
  return !!a && !!b && a[0] === b[0] && similarity(a, b) >= 0.8;
}

/* ------------------------------------------------------------------ *
 * 3e. Batches and FEFO (first expiring, first out)
 * ------------------------------------------------------------------ */

// An item's batches: [{ batch, expiry, qty }]. Items whose stock never changed here (most of the
// ~2.4 lakh catalogue) have no list yet: their batch / expiry / stock count as one batch, so db.json
// stays small. The list is written the first time the stock changes (stock-in, a bill, an edit).
function batchesOf(item) {
  if (Array.isArray(item.batches)) return item.batches;
  return item.stock > 0 ? [{ batch: item.batch || '', expiry: item.expiry || '', qty: item.stock }] : [];
}
function ensureBatches(item) {
  if (!Array.isArray(item.batches)) item.batches = batchesOf(item).map(b => ({ ...b }));
  return item.batches;
}
const round4 = n => Math.round(n * 10000) / 10000;

// Days until a batch expires (end of its month); null when the expiry is not known.
function daysLeftOf(expiry, now) {
  const end = expiryDate(expiry);
  return end ? Math.floor((end - now) / 86400000) : null;
}
const isExpired = (b, now) => { const d = daysLeftOf(b.expiry, now); return d !== null && d < 0; };

// Soonest expiry first; batches without an expiry last.
function fefo(batches) {
  return batches.slice().sort((a, b) => {
    const ea = expiryDate(a.expiry), eb = expiryDate(b.expiry);
    if (!ea || !eb) return (ea ? 0 : 1) - (eb ? 0 : 1);
    return ea - eb;
  });
}

// Packs that may be sold: every batch that has not expired.
function sellableQty(item, now) {
  return round4(batchesOf(item).filter(b => b.qty > 0 && !isExpired(b, now)).reduce((a, b) => a + b.qty, 0));
}

// After a change: drop empty batches, stock = sum of batches, and the item's batch / expiry show
// the batch to give next (the first-expiring one that has not expired).
function syncBatches(item, now) {
  const list = ensureBatches(item).filter(b => b.qty > 1e-9).map(b => ({ ...b, qty: round4(b.qty) }));
  item.batches = list;
  item.stock = round4(list.reduce((a, b) => a + b.qty, 0));
  const head = fefo(list.filter(b => !isExpired(b, now || Date.now())))[0] || fefo(list)[0];
  if (head) { item.batch = head.batch; item.expiry = head.expiry; }
}

// Stock-in: add packs to the batch with this code and expiry (or start a new batch).
function addToBatch(item, batch, expiry, packs) {
  const list = ensureBatches(item);
  const same = list.find(b => b.batch === (batch || '') && b.expiry === (expiry || ''));
  if (same) same.qty += packs;
  else list.push({ batch: batch || '', expiry: expiry || '', qty: packs });
  syncBatches(item);
}

// A sale: take packs from the first-expiring batches that have not expired. Returns the batches used.
function takeFefo(item, packs, now) {
  const used = [];
  let left = packs;
  for (const b of fefo(ensureBatches(item).filter(x => x.qty > 0 && !isExpired(x, now)))) {
    if (left <= 1e-9) break;
    const take = Math.min(b.qty, left);
    b.qty -= take;
    left -= take;
    used.push({ batch: b.batch, expiry: b.expiry, qty: round4(take) });
  }
  syncBatches(item, now);
  return used;
}

// A manual stock correction: more goes to the batch to give next; less comes off the oldest first.
function setStockTo(item, stock, now) {
  const diff = round4(stock - item.stock);
  if (!diff) return;
  const list = ensureBatches(item);
  if (diff > 0) {
    const head = fefo(list.filter(b => !isExpired(b, now)))[0];
    if (head) head.qty += diff; else list.push({ batch: item.batch || '', expiry: '', qty: diff });
  } else {
    let left = -diff;
    for (const b of fefo(list)) { const take = Math.min(b.qty, left); b.qty -= take; left -= take; if (left <= 1e-9) break; }
  }
  syncBatches(item, now);
}

// Expiry status of a batch: expired, within 30 days, within 90 days, fine, or unknown.
function expiryStatus(daysLeft) {
  if (daysLeft === null) return 'unknown';
  return daysLeft < 0 ? 'expired' : daysLeft <= 30 ? 'soon' : daysLeft <= 90 ? 'watch' : 'ok';
}

const LOW_STOCK = 10;   // the same line as /api/lowstock

// Everything the "parchi check" needs about one item: stock, batches (FEFO), the batch to give,
// and up to 3 same-salt medicines that are in stock (only when this one cannot be given).
function availabilityOf(item, now) {
  const batches = fefo(batchesOf(item).filter(b => b.qty > 1e-9)).map(b => {
    const daysLeft = daysLeftOf(b.expiry, now);
    return { batch: b.batch, expiry: b.expiry, qty: round4(b.qty), daysLeft, status: expiryStatus(daysLeft) };
  });
  const total = round4(batches.reduce((a, b) => a + b.qty, 0));
  const sellable = round4(batches.filter(b => b.status !== 'expired').reduce((a, b) => a + b.qty, 0));
  const status = sellable <= 0 ? (total > 0 ? 'expired' : 'out') : sellable < LOW_STOCK ? 'low' : 'in';
  const give = batches.find(b => b.status !== 'expired') || null;
  const alternatives = status === 'out' || status === 'expired' ? sameSaltInStock(item, 3, now) : [];
  return {
    id: item.id, name: item.name, brand: item.brand, strength: item.strength, form: item.form, company: item.maker || '',
    pack: item.pack, packSize: item.packSize, price: item.price, rx: item.rx, salt: item.salt,
    totalStock: total, sellable, status, batches, give, alternatives
  };
}

// Same salt and dose, any form, that can be sold now (not expired): cheapest per unit first.
function sameSaltInStock(item, limit, now) {
  const i = indexById.get(item.id);
  const info = saltOf[i];
  if (!info || !info.key) return [];
  return (bySaltKey.get(info.key) || [])
    .filter(j => j !== i)
    .map(j => db.stock[j])
    .map(x => ({ x, sellable: sellableQty(x, now) }))
    .filter(({ sellable }) => sellable > 0)
    .sort((a, b) => unitPrice(a.x) - unitPrice(b.x))
    .slice(0, limit)
    .map(({ x, sellable }) => ({ id: x.id, name: x.name, company: x.maker || '', price: x.price, pack: x.pack,
      packSize: x.packSize, form: x.form, stock: sellable, sameSalt: true }));
}

// "2027-08" -> the last day of that month; "2027-08-15" -> that day. null if missing or unreadable.
function expiryDate(expiry) {
  const m = /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/.exec(String(expiry || '').trim());
  if (!m) return null;
  return m[3] ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(+m[1], +m[2], 0);
}

// ?limit= as a number between 1 and 200.
function clampLimit(value, fallback) {
  const n = parseInt(value, 10);
  return n > 0 ? Math.min(n, 200) : fallback;
}

// Cheaper items with exactly the same salt (ingredients and amounts) and the same form, in stock.
function substitutesFor(i, limit) {
  const item = db.stock[i];
  const info = saltOf[i];
  if (!info || !info.key) return [];
  return (bySaltKey.get(info.key) || [])
    .filter(j => j !== i && db.stock[j].stock > 0 && db.stock[j].form === item.form)
    .map(j => db.stock[j])
    .sort((a, b) => unitPrice(a) - unitPrice(b))
    .slice(0, limit)
    .map(sub => {
      const samePack = (sub.packSize || 1) === (item.packSize || 1);
      return {
        ...sub,
        saltKey: info.key,
        saves: samePack ? round2(item.price - sub.price) : round2(unitPrice(item) - unitPrice(sub)),
        per: samePack ? 'pack' : 'tablet'
      };
    });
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

function match(spoken, strength) {
  const q = phon(spoken);
  const results = [];
  if (!q) return results;

  // A shopkeeper-taught alias always wins (older aliases were saved with the decimal point removed).
  const aliasId = db.aliases[q + '|' + strength] || db.aliases[q + '|' + strength.replace(/\D/g, '')];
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
  scored.sort((a, b) => b.score - a.score ||
    db.stock[a.i].name.length - db.stock[b.i].name.length);
  for (const s of scored) {
    if (results.length >= 5) break;
    const item = db.stock[s.i];
    if (aliasItem && item.id === aliasItem.id) continue;
    results.push({ item, score: Math.round(s.score * 1000) / 1000 });
  }
  return results;
}

/* ------------------------------------------------------------------ *
 * 3f. Parchi check: one spoken medicine -> availability
 * ------------------------------------------------------------------ */

// { spokenName, strength, maker?, qty?, id? } -> { input, status: ok | choose | notfound, availability?, options? }
// Matching is the same as the bill's: brand match + decide(), a salt name gives its brands, and a
// spoken company keeps only that company's medicines when it has any.
function checkOne(x, now) {
  const input = { spokenName: cleanText(x.spokenName, 80), strength: cleanStrength(x.strength), maker: makerPrefix(x.maker),
    company: cleanText(x.company, 40), qty: Number(x.qty) > 0 ? round2(Number(x.qty)) : null, unit: x.unit === 'tab' ? 'tab' : 'pack' };
  if (x.id) {
    const item = byId.get(String(x.id));
    if (!item) throw new HttpError(400, `unknown medicine id "${x.id}"`);
    return { input, status: 'ok', availability: availabilityOf(item, now) };
  }
  if (!input.spokenName) return { input, status: 'notfound', options: [] };
  let results = match(input.spokenName, input.strength);
  if (input.maker) {
    const mine = results.filter(r => makerOf(r.item).startsWith(input.maker));
    if (mine.length) results = mine;
  }
  const top = results[0];
  if (!(top && top.learned)) {
    const salt = P.matchSaltName(input.spokenName, saltNames);
    const brandScore = top ? similarity(phon(input.spokenName), phon(top.item.brand)) : 0;
    if (salt && salt.score >= 0.8 && salt.score >= brandScore) {
      const found = saltSearch(salt.name, input.strength, input.maker, 5).items;
      if (found.length) return { input, status: 'choose', salt: salt.name, options: found.map(i => optionOf(i, now)) };
    }
  }
  const d = P.decide(results, input);
  if (d.status === 'ok') return { input, status: 'ok', availability: availabilityOf(d.item, now) };
  return { input, status: d.status, options: (d.options || []).map(i => optionOf(i, now)) };
}
const optionOf = (item, now) => ({ id: item.id, name: item.name, company: item.maker || '', price: item.price,
  pack: item.pack, packSize: item.packSize, strength: item.strength, form: item.form, stock: sellableQty(item, now) });

/* ------------------------------------------------------------------ *
 * 3g. Voice sheets (purchase lists): cleaning, totals, stock-in, CSV and XLSX export
 * ------------------------------------------------------------------ */

const num = v => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? null : round2(Number(v)));

// Keep only clean fields from a sheet sent by the browser.
function cleanSheet(body) {
  if (!body || typeof body !== 'object') throw new HttpError(400, 'sheet must be an object');
  const rows = Array.isArray(body.rows) ? body.rows : [];
  if (rows.length > 500) throw new HttpError(400, 'at most 500 rows');
  return {
    title: cleanText(body.title, 80) || 'Purchase',
    supplier: cleanText(body.supplier, 80),
    rows: rows.map((r, n) => {
      r = r && typeof r === 'object' ? r : {};
      const expiry = String(r.expiry || '');
      if (expiry && !EXPIRY_RE.test(expiry)) throw new HttpError(400, `row ${n + 1}: expiry must look like 2028-03`);
      const qty = num(r.qty);
      if (qty !== null && qty < 0) throw new HttpError(400, `row ${n + 1}: qty must be 0 or more`);
      return {
        name: cleanText(r.name, 80), strength: cleanText(r.strength, 20), itemId: byId.has(String(r.itemId)) ? String(r.itemId) : '',
        isNew: r.isNew === true, company: cleanText(r.company, 60), batch: cleanText(r.batch, 30).toUpperCase(), expiry,
        qty, unit: r.unit === 'tab' ? 'tab' : 'pack', unitWord: cleanText(r.unitWord, 20),
        mrp: num(r.mrp) > 0 ? num(r.mrp) : null, rate: num(r.rate) > 0 ? num(r.rate) : null
      };
    })
  };
}

function nextSheetId() {
  const max = db.sheets.reduce((m, x) => Math.max(m, +String(x.id).replace(/\D/g, '') || 0), 0);
  return 'SH' + String(max + 1).padStart(4, '0');
}

const rowAmount = r => (r.qty > 0 && r.rate > 0 ? round2(r.qty * r.rate) : null);
function sheetTotals(sheet) {
  return {
    qty: round2(sheet.rows.reduce((a, r) => a + (r.qty > 0 ? r.qty : 0), 0)),
    amount: round2(sheet.rows.reduce((a, r) => a + (rowAmount(r) || 0), 0))
  };
}

// "2028-03" -> "Mar 2028"
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function expiryText(expiry) {
  const m = /^(\d{4})-(\d{2})$/.exec(expiry || '');
  return m ? `${MONTH_SHORT[+m[2] - 1]} ${m[1]}` : '';
}

const SHEET_HEAD = ['#', 'Medicine', 'Company', 'Batch', 'Expiry', 'Qty', 'Unit', 'MRP', 'Rate', 'Amount'];
// One sheet as table rows (strings and numbers), the header first and the totals last.
function sheetTable(sheet) {
  const t = sheetTotals(sheet);
  const rows = sheet.rows.map((r, i) => [i + 1, r.name + (r.isNew && !r.itemId ? ' (new)' : ''), r.company, r.batch,
    expiryText(r.expiry), r.qty, r.unitWord || (r.unit === 'tab' ? 'tablet' : 'pack'), r.mrp, r.rate, rowAmount(r)]);
  return [SHEET_HEAD, ...rows, ['', 'Total', '', '', '', t.qty, '', '', '', t.amount]];
}

function buildCsv(sheet) {
  const cell = v => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const head = [`${sheet.title}${sheet.supplier ? ' - ' + sheet.supplier : ''}`];
  return [head, ...sheetTable(sheet)].map(r => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

function sheetFileName(sheet, ext) {
  const safe = String(sheet.title || 'Sheet').replace(/[^A-Za-z0-9\-]+/g, '_').replace(/^_+|_+$/g, '') || 'Sheet';
  return `Pharmi_${safe}_${new Date().toISOString().slice(0, 10)}.${ext}`;
}
const contentDisposition = name => `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`;

// "Add to stock": every row goes in through the normal stock-in (batch, expiry, price = MRP);
// rows marked "new item" create the medicine first. Checked completely before anything changes.
function sheetToStock(sheet) {
  if (!sheet.rows.length) throw new HttpError(400, 'the sheet is empty');
  const problems = [];
  sheet.rows.forEach((r, n) => {
    const where = `row ${n + 1}`;
    if (!(r.qty > 0)) problems.push(`${where}: quantity is missing`);
    if (!r.itemId && !(r.isNew && r.name)) problems.push(`${where}: choose the medicine`);
    if (!r.itemId && r.isNew && !(r.mrp > 0)) problems.push(`${where}: a new item needs its MRP`);
  });
  if (problems.length) throw new HttpError(400, problems.slice(0, 5).join('; '));
  const created = [];
  const prepared = sheet.rows.map(r => {
    let item = r.itemId ? byId.get(r.itemId) : null;
    if (!item) {
      const strength = r.strength || ((/\s(\d+(?:\.\d+)?)$/.exec(r.name) || [])[1] || '');
      const brand = strength ? r.name.replace(new RegExp('\\s*' + strength.replace('.', '\\.') + '$'), '') : r.name;
      const made = createItem({ brand, strength, price: r.mrp, maker: r.company, form: r.unit === 'tab' ? 'tablet' : 'other' });
      item = made.item || made.existing;
      if (made.item) created.push({ id: item.id, name: item.name });
      r.itemId = item.id;
    }
    const extras = { price: r.mrp > 0 ? r.mrp : undefined, batch: r.batch || undefined, expiry: r.expiry || undefined };
    return { item, qty: r.qty, unit: r.unit, packs: r.unit === 'tab' ? r.qty / item.packSize : r.qty, extras, rate: r.rate };
  });
  const purchase = applyStockIn(prepared, sheet.supplier || sheet.title);
  sheet.addedToStock = { time: purchase.time, purchaseNo: purchase.purchaseNo };
  return { sheet, purchase, created, stockNow: Object.fromEntries(prepared.map(x => [x.item.id, x.item.stock])) };
}

/* ---- A small .xlsx writer (Office Open XML in a ZIP), Node built-ins only ---- */

const xmlEscape = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
const colName = i => { let s = ''; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };

function buildXlsx(sheet) {
  const table = sheetTable(sheet);
  const last = table.length - 1;
  const rowsXml = table.map((row, r) => {
    const style = r === 0 || r === last ? ' s="1"' : '';      // bold header and totals
    const cells = row.map((v, c) => {
      const ref = colName(c) + (r + 1);
      if (v === null || v === undefined || v === '') return '';
      if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"${style}><v>${v}</v></c>`;
      return `<c r="${ref}" t="inlineStr"${style}><is><t xml:space="preserve">${xmlEscape(v)}</t></is></c>`;
    }).join('');
    return `<row r="${r + 1}">${cells}</row>`;
  }).join('');
  const widths = [5, 32, 18, 12, 11, 8, 9, 10, 10, 12].map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('');
  const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const files = [
    ['[Content_Types].xml', xml + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '</Types>'],
    ['_rels/.rels', xml + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>'],
    ['xl/workbook.xml', xml + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      `<sheets><sheet name="${xmlEscape(String(sheet.title || 'Sheet').replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Sheet')}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', xml + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '</Relationships>'],
    ['xl/worksheets/sheet1.xml', xml + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
      `<cols>${widths}</cols><sheetData>${rowsXml}</sheetData></worksheet>`],
    ['xl/styles.xml', xml + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
      '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
      '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>']
  ];
  return zipFiles(files.map(([name, text]) => ({ name, data: Buffer.from(text, 'utf8') })));
}

// CRC-32 (the ZIP / PNG one).
const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

// A minimal ZIP writer: each file deflated (method 8), local headers, a central directory and the end record.
function zipFiles(files) {
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts = [], central = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const packed = zlib.deflateRawSync(f.data);
    const crc = crc32(f.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8); local.writeUInt16LE(dosTime, 10); local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(f.data.length, 22);
    local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
    parts.push(local, name, packed);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(20, 6); head.writeUInt16LE(0x0800, 8);
    head.writeUInt16LE(8, 10); head.writeUInt16LE(dosTime, 12); head.writeUInt16LE(dosDate, 14);
    head.writeUInt32LE(crc, 16); head.writeUInt32LE(packed.length, 20); head.writeUInt32LE(f.data.length, 24);
    head.writeUInt16LE(name.length, 28); head.writeUInt16LE(0, 30); head.writeUInt16LE(0, 32);
    head.writeUInt16LE(0, 34); head.writeUInt16LE(0, 36); head.writeUInt32LE(0, 38); head.writeUInt32LE(offset, 42);
    central.push(head, name);
    offset += local.length + name.length + packed.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(0, 4); end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16); end.writeUInt16LE(0, 20);
  return Buffer.concat([...parts, cd, end]);
}

/* ------------------------------------------------------------------ *
 * 3h. Bills: build one (checks, FEFO stock), undo one (stock back into its batches)
 * ------------------------------------------------------------------ */

const UNDO_MS = 30 * 60 * 1000;   // sales can be undone / turned into a bill for 30 minutes

// Check a bill body and, when everything is valid, take the stock (first-expiring good batch first).
// Returns the bill without its number and time. Throws HttpError (nothing changed) when something is wrong.
function buildBill(body, now) {
  const lines = body && body.lines;
  if (!Array.isArray(lines) || !lines.length) throw new HttpError(400, 'lines must be a non-empty array');
  if (lines.length > 100) throw new HttpError(400, 'a bill can have at most 100 lines');
  const type = body.type === 'quick' ? 'quick' : 'bill';

  const prepared = [];
  const needed = new Map();   // id -> total packs needed across all lines
  lines.forEach((line, n) => {
    const item = line && byId.get(String(line.id));
    if (!item) throw new HttpError(400, 'line ' + (n + 1) + ': unknown medicine id "' + (line && line.id) + '"');
    const qty = Number(line.qty);
    if (!(qty > 0) || !Number.isFinite(qty)) throw new HttpError(400, 'line ' + (n + 1) + ': qty must be greater than 0');
    const unit = line.unit === undefined ? 'pack' : line.unit;
    if (unit !== 'pack' && unit !== 'tab') throw new HttpError(400, 'line ' + (n + 1) + ': unit must be "pack" or "tab"');
    const packs = unit === 'tab' ? qty / item.packSize : qty;
    needed.set(item.id, (needed.get(item.id) || 0) + packs);
    prepared.push({ item, qty, unit, packs, dosage: cleanDosage(line.dosage) });
  });

  // Customer, doctor, payment and discount — checked before anything changes. A quick sale is cash, no customer.
  const customer = type === 'quick' ? '' : typeof body.customer === 'string' ? body.customer.replace(/\s+/g, ' ').trim().slice(0, 40) : '';
  const doctor = type === 'quick' ? '' : cleanText(body.doctor, 60);
  const paymentMode = type === 'quick' || body.paymentMode === undefined || body.paymentMode === '' ? 'cash' : String(body.paymentMode);
  if (!PAYMENT_MODES.includes(paymentMode)) throw new HttpError(400, 'paymentMode must be cash, upi, card or udhaar');
  if (paymentMode === 'udhaar' && !customer) throw new HttpError(400, 'an udhaar bill needs a customer name');
  const subtotalCheck = round2(prepared.reduce((a, x) => a + round2(x.packs * x.item.price), 0));
  const discount = type === 'quick' ? null : checkDiscount(body.discount, subtotalCheck);

  // Only batches that have not expired can be sold.
  for (const [id, packs] of needed) {
    const item = byId.get(id);
    const sellable = sellableQty(item, now);
    if (sellable - packs < -1e-9) {
      if (item.stock - packs >= -1e-9) {
        throw new HttpError(409, 'Only expired stock left for ' + item.name + ': ' + round2(sellable) + ' ' + item.pack + '(s) can be sold, ' + round2(packs) + ' needed');
      }
      throw new HttpError(409, 'Not enough stock for ' + item.name + ': ' + round2(sellable) + ' ' + item.pack + '(s) available, ' + round2(packs) + ' needed');
    }
  }

  // Everything checks out: reduce stock.
  const defaultRate = Number(db.settings.defaultGstRate) || 0;
  const billLines = prepared.map(({ item, qty, unit, packs, dosage }) => {
    const used = takeFefo(item, packs, now);          // first-expiring batch first
    const first = used[0] || { batch: item.batch || '', expiry: item.expiry || '' };
    return {
      id: item.id, name: item.name, qty, unit, price: item.price, amount: round2(packs * item.price),
      gstRate: item.gstRate === null || item.gstRate === undefined ? defaultRate : item.gstRate,
      batch: used.length > 1 ? used.map(u => u.batch).filter(Boolean).join(' + ') : first.batch, expiry: first.expiry,
      batches: used, rx: item.rx, dosage
    };
  });
  // Every total is worked out here from the stock prices — totals sent by the browser are ignored.
  const money = computeBill(billLines, discount);
  billLines.forEach((l, i) => Object.assign(l, money.lines[i]));
  return {
    type, customer, doctor, paymentMode,
    discount: discount ? { ...discount, amount: money.discountAmount } : null,
    lines: billLines,
    subtotal: money.subtotal, discountAmount: money.discountAmount,
    taxable: money.taxable, cgst: money.cgst, sgst: money.sgst,
    roundOff: money.roundOff, total: money.total
  };
}

// The batches a bill line took (older bills without the list: its batch / expiry and quantity).
function lineBatches(line) {
  const item = byId.get(line.id);
  if (Array.isArray(line.batches) && line.batches.length) return line.batches;
  const packs = line.unit === 'tab' && item ? line.qty / (item.packSize || 1) : line.qty;
  return [{ batch: line.batch || '', expiry: line.expiry || '', qty: packs }];
}

// Undo: every line's stock goes back into the batch it came from.
function restoreBillStock(bill) {
  bill.lines.forEach(line => {
    const item = byId.get(line.id);
    if (!item) return;
    lineBatches(line).forEach(b => addToBatch(item, b.batch, b.expiry, b.qty));
  });
}

// The opposite of restoreBillStock (used when a conversion fails, so stock ends exactly as before).
function retakeBillStock(bill) {
  bill.lines.forEach(line => {
    const item = byId.get(line.id);
    if (!item) return;
    lineBatches(line).forEach(b => {
      const list = ensureBatches(item);
      const same = list.find(x => x.batch === (b.batch || '') && x.expiry === (b.expiry || ''));
      if (same) same.qty -= b.qty;
    });
    syncBatches(item);
  });
}

/* ------------------------------------------------------------------ *
 * 4. HTTP helpers
 * ------------------------------------------------------------------ */

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

// Read a text body (used for CSV uploads), refusing anything over `limit` bytes.
function readText(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0, tooBig = false;
    const chunks = [];
    req.on('data', chunk => {
      if (tooBig) return;
      size += chunk.length;
      if (size > limit) { tooBig = true; chunks.length = 0; return; }
      chunks.push(chunk);
    });
    req.on('end', () => tooBig
      ? reject(new HttpError(413, `request body over ${Math.round(limit / 1024 / 1024)} MB`))
      : resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// Read a JSON body, refusing anything over 100 KB.
function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    let tooBig = false;
    req.on('data', chunk => {
      if (tooBig) return;
      size += chunk.length;
      if (size > MAX_BODY) { tooBig = true; chunks.length = 0; return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooBig) return reject(new HttpError(413, 'request body over 100 KB'));
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) return resolve({});
      try { resolve(JSON.parse(text)); } catch { reject(new HttpError(400, 'invalid JSON')); }
    });
    req.on('error', reject);
  });
}

const round2 = n => Math.round(n * 100) / 100;

function localDateKey(d) {
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/* ------------------------------------------------------------------ *
 * 4b. Stock-in, new items and edits: validation helpers
 * ------------------------------------------------------------------ */

const EXPIRY_RE = /^\d{4}-(0[1-9]|1[0-2])$/;      // "2028-03"
const FORMS = ['tablet', 'capsule', 'syrup', 'injection', 'cream', 'gel', 'drops', 'inhaler', 'spray',
  'powder', 'solution', 'lotion', 'other'];

// A short text field: trimmed, single spaces, at most `max` characters.
function cleanText(v, max) { return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max); }

// "sugar free gold" -> "Sugar Free Gold" (words already capitalised are kept).
function titleWords(s) { return s.replace(/\b([a-z])/g, c => c.toUpperCase()); }

// Validate the optional batch / expiry / price of a line or item. `where` prefixes error messages.
function checkExtras(src, where) {
  const out = {};
  if (src.batch !== undefined && src.batch !== null && src.batch !== '') {
    out.batch = cleanText(src.batch, 30).toUpperCase();
  }
  if (src.expiry !== undefined && src.expiry !== null && src.expiry !== '') {
    if (!EXPIRY_RE.test(String(src.expiry))) throw new HttpError(400, `${where}expiry must look like 2028-03`);
    out.expiry = String(src.expiry);
  }
  if (src.price !== undefined && src.price !== null && src.price !== '') {
    const price = Number(src.price);
    if (!(price > 0) || !Number.isFinite(price)) throw new HttpError(400, `${where}price must be greater than 0`);
    out.price = round2(price);
  }
  return out;
}

// The next id for a shop-created item: "S00001", "S00002", ...
function nextItemId() {
  let max = 0;
  for (const item of db.stock) {
    const m = /^S(\d+)$/.exec(item.id);
    if (m) max = Math.max(max, +m[1]);
  }
  return 'S' + String(max + 1).padStart(5, '0');
}

// Add a new item to the stock and to every index right away (so it can be matched and billed).
function addItemToIndexes(item) {
  const i = db.stock.length;
  db.stock.push(item);
  searchText.push('');
  indexItem(item, i);
  if (saltIndexItem(item, i, null)) {           // a brand-new ingredient name
    saltNames = [...byIngredient.keys()].sort();
    saltPhon = saltNames.map(phon);
  }
}

// Add checked stock-in lines ({ item, qty, unit, packs, extras }) to stock, each into its batch,
// and record the purchase. Returns the purchase.
function applyStockIn(prepared, supplier) {
  const lines = prepared.map(({ item, qty, unit, packs, extras, rate }) => {
    addToBatch(item, extras.batch || '', extras.expiry || '', packs);
    if (extras.price) item.price = extras.price;
    const line = { id: item.id, name: item.name, qty, unit, batch: extras.batch || '', expiry: extras.expiry || '', price: extras.price || item.price };
    if (rate) line.rate = rate;
    return line;
  });
  const lastNo = db.purchases.reduce((max, x) => Math.max(max, x.purchaseNo || 0), 500);
  const purchase = { purchaseNo: lastNo + 1, time: new Date().toISOString(), supplier: supplier || '', lines };
  db.purchases.push(purchase);
  return purchase;
}

// Create a new medicine from { brand, strength, form, price, ... } (POST /api/items and voice sheets).
// Returns { item } or { existing } when the same brand + strength + form is already there.
function createItem(body) {
  const brand = cleanText(body.brand, 60);
  if (!brand) throw new HttpError(400, 'brand is required');
  const strength = cleanText(body.strength, 20);
  const form = FORMS.includes(String(body.form || '').toLowerCase()) ? String(body.form).toLowerCase() : 'other';
  const extras = checkExtras(body, '');
  if (!extras.price) throw new HttpError(400, 'price is required');
  const packSize = body.packSize === undefined || body.packSize === '' ? 1 : Number(body.packSize);
  if (!(packSize > 0) || packSize > 10000) throw new HttpError(400, 'packSize must be between 1 and 10000');
  const stock = body.stock === undefined || body.stock === '' ? 0 : Number(body.stock);
  if (!(stock >= 0) || !Number.isFinite(stock)) throw new HttpError(400, 'stock must be 0 or more');
  if (body.rx !== undefined && body.rx !== null && body.rx !== true && body.rx !== false) {
    throw new HttpError(400, 'rx must be true, false or null');
  }
  // Same brand + strength + form already there? Tell the caller which one.
  const same = db.stock.find(x => x.brand.toLowerCase() === brand.toLowerCase() &&
    String(x.strength || '').toLowerCase() === strength.toLowerCase() && (x.form || 'other') === form);
  if (same) return { existing: same };
  const nice = /[A-Z]/.test(brand) ? brand : titleWords(brand);
  const item = normaliseItem({
    id: nextItemId(),
    name: [nice, strength, form !== 'other' ? form.charAt(0).toUpperCase() + form.slice(1) : ''].filter(Boolean).join(' '),
    brand: nice, strength, form,
    salt: cleanText(body.salt, 200),
    pack: cleanText(body.pack, 20).toLowerCase() || 'pack',
    packSize, price: extras.price, stock,
    batch: extras.batch || '', expiry: extras.expiry || '',
    rx: body.rx === true || body.rx === false ? body.rx : null,
    maker: cleanText(body.maker, 60),
    gstRate: body.gstRate
  });
  addItemToIndexes(item);
  console.log(`[items] added ${item.id} ${item.name}`);
  return { item };
}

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

// Words in a purchase-list name that are not part of the brand ("Telma 40 Tablet" -> brand "telma").
const CSV_NOISE = new Set(['tablet', 'tablets', 'tab', 'tabs', 'capsule', 'capsules', 'cap', 'caps', 'syrup',
  'injection', 'inj', 'strip', 'strips', 'mg', 'ml', 'gm', 'g', 'mcg', 'cream', 'gel', 'drops', 'drop',
  'suspension', 'susp', 'bottle', 'tube', 'pack', 'of']);

// Match a purchase-list name like "Telma 40 Tablet" the same way /api/match does.
// Returns { matched: { id, name, score } | null, options: [{ id, name, score }] }.
function matchCsvName(name) {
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

/* ------------------------------------------------------------------ *
 * 5. API routes
 * ------------------------------------------------------------------ */

async function handleApi(req, res, url) {
  const p = url.pathname.replace(/\/+$/, '') || '/';
  const method = req.method;

  // GET /api/health
  if (method === 'GET' && p === '/api/health') {
    return sendJson(res, 200, { ok: true, source: db.source, stockCount: db.stock.length, billCount: db.bills.length });
  }

  // GET /api/stock?q=&limit= — substring search, never the whole stock
  if (method === 'GET' && p === '/api/stock') {
    const q = (url.searchParams.get('q') || '').trim().toLowerCase();
    let limit = parseInt(url.searchParams.get('limit'), 10);
    if (!(limit > 0)) limit = 50;
    limit = Math.min(limit, 200);
    // Names/brands that START with the search come first ("dolo" -> Dolo 650 before Aldoloc),
    // then the rest that merely contain it.
    const first = [], rest = [];
    for (let i = 0; i < db.stock.length && first.length < limit; i++) {
      if (!q) { first.push(db.stock[i]); continue; }
      if (!searchText[i].includes(q)) continue;
      const item = db.stock[i];
      if (item.name.toLowerCase().startsWith(q) || item.brand.toLowerCase().startsWith(q)) first.push(item);
      else if (rest.length < limit) rest.push(item);
    }
    const items = first.concat(rest).slice(0, limit);
    return sendJson(res, 200, { items, count: items.length });
  }

  // POST /api/stock-in — add bought stock. All lines are checked first; nothing is saved if one is wrong.
  if (method === 'POST' && p === '/api/stock-in') {
    const body = await readJson(req);
    const lines = body && body.lines;
    if (!Array.isArray(lines) || !lines.length) throw new HttpError(400, 'lines must be a non-empty array');
    if (lines.length > 200) throw new HttpError(400, 'at most 200 lines');
    const prepared = lines.map((line, n) => {
      const where = `line ${n + 1}: `;
      const item = line && byId.get(String(line.id));
      if (!item) throw new HttpError(400, `${where}unknown medicine id "${line && line.id}"`);
      const qty = Number(line.qty);
      if (!(qty > 0) || !Number.isFinite(qty)) throw new HttpError(400, `${where}qty must be greater than 0`);
      const unit = line.unit === undefined ? 'pack' : line.unit;
      if (unit !== 'pack' && unit !== 'tab') throw new HttpError(400, `${where}unit must be "pack" or "tab"`);
      return { item, qty, unit, packs: unit === 'tab' ? qty / item.packSize : qty, extras: checkExtras(line, where) };
    });
    // Everything is valid: apply it.
    const purchase = applyStockIn(prepared, cleanText(body.supplier, 60));
    await saveNow();
    // Also tell the app the new stock of each item ("Telma 40 ab 32 patte").
    return sendJson(res, 201, { ...purchase, stockNow: Object.fromEntries(prepared.map(x => [x.item.id, x.item.stock])) });
  }

  // POST /api/stock-in/csv — CSV text "name,qty,unit,batch,expiry,price" -> preview with matches (nothing saved)
  if (method === 'POST' && p === '/api/stock-in/csv') {
    const text = await readText(req, 2 * 1024 * 1024);
    const rows = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(r => r.trim());
    if (!rows.length) throw new HttpError(400, 'the CSV is empty');
    const header = splitCsvLine(rows[0]).map(h => h.toLowerCase());
    const col = name => header.indexOf(name);
    if (col('name') < 0 || col('qty') < 0) throw new HttpError(400, 'the first line must be a header with at least: name,qty');
    if (rows.length > 5001) throw new HttpError(400, 'at most 5000 rows');
    const preview = rows.slice(1).map((line, n) => {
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
      Object.assign(row, name ? matchCsvName(name) : { matched: null, options: [] });
      if (problems.length) row.problems = problems;
      return row;
    });
    return sendJson(res, 200, { rows: preview });
  }

  // POST /api/items — a medicine that is not in the list yet
  if (method === 'POST' && p === '/api/items') {
    const body = await readJson(req);
    const { item, existing } = createItem(body);
    if (existing) return sendJson(res, 409, { error: `${existing.name} is already in the list`, id: existing.id, item: existing });
    await saveNow();
    return sendJson(res, 201, item);
  }

  // PATCH /api/stock/:id { stock?, price?, batch?, expiry?, rx? } — correct one item
  if (method === 'PATCH' && p.startsWith('/api/stock/')) {
    const id = decodeURIComponent(p.slice('/api/stock/'.length));
    const item = byId.get(id);
    if (!item) throw new HttpError(404, `medicine ${id} not found`);
    const body = await readJson(req);
    const changes = {};
    if (body.stock !== undefined) {
      const stock = Number(body.stock);
      if (!(stock >= 0) || !Number.isFinite(stock)) throw new HttpError(400, 'stock must be 0 or more');
      changes.stock = stock;
    }
    if (body.price !== undefined) {
      const price = Number(body.price);
      if (!(price > 0) || !Number.isFinite(price)) throw new HttpError(400, 'price must be greater than 0');
      changes.price = round2(price);
    }
    if (body.batch !== undefined) changes.batch = cleanText(body.batch, 30).toUpperCase();
    if (body.expiry !== undefined) {
      if (body.expiry !== '' && !EXPIRY_RE.test(String(body.expiry))) throw new HttpError(400, 'expiry must look like 2028-03 (or empty)');
      changes.expiry = String(body.expiry);
    }
    if (body.rx !== undefined) {
      if (body.rx !== true && body.rx !== false && body.rx !== null) throw new HttpError(400, 'rx must be true, false or null');
      changes.rx = body.rx;
    }
    if (body.gstRate !== undefined) {
      if (body.gstRate !== null && body.gstRate !== '' && !GST_RATES.includes(Number(body.gstRate))) {
        throw new HttpError(400, 'gstRate must be 0, 5, 12, 18 or 28 (or empty for the shop default)');
      }
      changes.gstRate = body.gstRate === null || body.gstRate === '' ? null : Number(body.gstRate);
    }
    if (!Object.keys(changes).length) throw new HttpError(400, 'nothing to change');
    const { stock: newStock, batch: newBatch, expiry: newExpiry, ...rest } = changes;
    Object.assign(item, rest);
    // Batch / expiry correct the batch given next; a stock correction goes through the batches too.
    if (newBatch !== undefined || newExpiry !== undefined) {
      const list = ensureBatches(item);
      const head = fefo(list)[0];
      if (head) { if (newBatch !== undefined) head.batch = newBatch; if (newExpiry !== undefined) head.expiry = newExpiry; }
      if (newBatch !== undefined) item.batch = newBatch;
      if (newExpiry !== undefined) item.expiry = newExpiry;
      if (head) syncBatches(item);
    }
    if (newStock !== undefined) setStockTo(item, newStock, Date.now());
    await saveNow();
    return sendJson(res, 200, item);
  }

  // GET /api/purchases/today — stock bought today, newest first
  if (method === 'GET' && p === '/api/purchases/today') {
    const today = localDateKey(new Date());
    const purchases = db.purchases.filter(x => localDateKey(new Date(x.time)) === today).reverse();
    return sendJson(res, 200, { purchases, count: purchases.length });
  }

  // GET /api/stock/:id
  if (method === 'GET' && p.startsWith('/api/stock/')) {
    const id = decodeURIComponent(p.slice('/api/stock/'.length));
    const item = byId.get(id);
    if (!item) throw new HttpError(404, `medicine ${id} not found`);
    return sendJson(res, 200, item);
  }

  // GET /api/match?q=&strength=
  if (method === 'GET' && p === '/api/match') {
    const q = (url.searchParams.get('q') || '').trim();
    if (!q) throw new HttpError(400, 'q is required');
    const strength = cleanStrength(url.searchParams.get('strength'));
    return sendJson(res, 200, { q, strength, results: match(q, strength) });
  }

  // POST /api/bills — all-or-nothing: validate every line before touching stock.
  // type "quick" = a counter sale ("Kitna hua?"): cash, no customer bill; "bill" (default) = a customer bill.
  if (method === 'POST' && p === '/api/bills') {
    const body = await readJson(req);
    const made = buildBill(body, Date.now());
    const lastNo = db.bills.reduce((max, b) => Math.max(max, b.billNo || 0), 1000);
    const bill = { billNo: lastNo + 1, time: new Date().toISOString(), ...made };
    db.bills.push(bill);
    await saveNow();
    return sendJson(res, 201, bill);
  }

  // DELETE /api/bills/:no — undo a sale from the last 30 minutes: it is removed and its stock goes back
  // into the very batches it came from. POST /api/bills/:no/convert — "Bill do": a quick sale becomes a
  // customer bill (same number); its old stock goes back first, so nothing is taken twice.
  if (p.startsWith('/api/bills/') && p !== '/api/bills/today') {
    const [noText, action] = p.slice('/api/bills/'.length).split('/');
    const bill = db.bills.find(b => String(b.billNo) === noText);
    if (!bill) throw new HttpError(404, 'bill ' + noText + ' not found');
    if (method === 'DELETE' && !action) {
      if (Date.now() - new Date(bill.time).getTime() > UNDO_MS) throw new HttpError(409, 'only sales from the last 30 minutes can be undone');
      restoreBillStock(bill);
      db.bills = db.bills.filter(b => b !== bill);
      await saveNow();
      return sendJson(res, 200, { ok: true, billNo: bill.billNo, stockNow: Object.fromEntries(bill.lines.filter(l => byId.has(l.id)).map(l => [l.id, byId.get(l.id).stock])) });
    }
    if (method === 'POST' && action === 'convert') {
      if ((bill.type || 'bill') !== 'quick') throw new HttpError(409, 'only a quick sale can be turned into a bill');
      const body = await readJson(req);
      restoreBillStock(bill);
      let made;
      try { made = buildBill({ ...body, type: 'bill' }, Date.now()); }
      catch (err) { retakeBillStock(bill); throw err; }        // nothing changes when the new bill is not valid
      const converted = { billNo: bill.billNo, time: bill.time, ...made, convertedAt: new Date().toISOString() };
      db.bills[db.bills.indexOf(bill)] = converted;
      await saveNow();
      return sendJson(res, 200, converted);
    }
  }

  // GET /api/bills/today — server local date, newest first; how many were quick sales and how many bills
  if (method === 'GET' && p === '/api/bills/today') {
    const today = localDateKey(new Date());
    const bills = db.bills.filter(b => localDateKey(new Date(b.time)) === today).reverse();
    const quick = bills.filter(b => b.type === 'quick');
    return sendJson(res, 200, {
      bills, total: round2(bills.reduce((s, b) => s + b.total, 0)), count: bills.length,
      quickCount: quick.length, quickTotal: round2(quick.reduce((s, b) => s + b.total, 0)), billCount: bills.length - quick.length,
      undoMinutes: UNDO_MS / 60000
    });
  }

  // GET /api/top-sellers?limit=8 — the medicines sold most (quantity in packs over all sales), for quick-tap chips
  if (method === 'GET' && p === '/api/top-sellers') {
    const limit = clampLimit(url.searchParams.get('limit'), 8);
    const sold = new Map();
    db.bills.forEach(b => b.lines.forEach(l => {
      const item = byId.get(l.id);
      if (!item) return;
      const packs = l.unit === 'tab' ? l.qty / (item.packSize || 1) : l.qty;
      sold.set(l.id, (sold.get(l.id) || 0) + packs);
    }));
    const now = Date.now();
    const items = [...sold].sort((a, b) => b[1] - a[1]).map(([id, packs]) => ({ item: byId.get(id), sold: round2(packs) }))
      .filter(x => sellableQty(x.item, now) > 0).slice(0, limit);
    return sendJson(res, 200, { items });
  }

  // GET /api/settings, PUT /api/settings — shop details for the printed bill
  if (p === '/api/settings' && method === 'GET') return sendJson(res, 200, db.settings);
  if (p === '/api/settings' && method === 'PUT') {
    const body = await readJson(req);
    const next = { ...db.settings };
    const text = (key, max) => {
      if (body[key] === undefined) return;
      const v = String(body[key] == null ? '' : body[key]).replace(/\s+/g, ' ').trim();
      if (v.length > max) throw new HttpError(400, `${key} must be at most ${max} characters`);
      next[key] = v;
    };
    text('shopName', 60); text('address', 200); text('phone', 20); text('drugLicenceNo', 60);
    text('gstin', 15); text('upiId', 60);
    next.gstin = next.gstin.toUpperCase();
    if (next.gstin && !/^[0-9A-Z]{15}$/.test(next.gstin)) throw new HttpError(400, 'GSTIN must be exactly 15 letters/digits');
    if (next.upiId && !/^[^@\s]+@[^@\s]+$/.test(next.upiId)) throw new HttpError(400, 'UPI ID must look like name@bank');
    if (body.defaultGstRate !== undefined) {
      if (!GST_RATES.includes(Number(body.defaultGstRate))) throw new HttpError(400, 'defaultGstRate must be 0, 5, 12, 18 or 28');
      next.defaultGstRate = Number(body.defaultGstRate);
    }
    if (body.paper !== undefined) {
      if (!['A5', '80mm'].includes(body.paper)) throw new HttpError(400, 'paper must be "A5" or "80mm"');
      next.paper = body.paper;
    }
    db.settings = next;
    await saveNow();
    return sendJson(res, 200, db.settings);
  }

  // GET /api/udhaar?name=Sharma ji — how much this customer owes (all udhaar bills)
  if (method === 'GET' && p === '/api/udhaar') {
    const name = (url.searchParams.get('name') || '').trim();
    if (!customerKey(name)) throw new HttpError(400, 'name is required');
    const bills = db.bills.filter(b => b.paymentMode === 'udhaar' && sameCustomer(name, b.customer));
    return sendJson(res, 200, {
      name, count: bills.length, total: round2(bills.reduce((a, b) => a + b.total, 0)),
      bills: bills.map(b => ({ billNo: b.billNo, time: b.time, customer: b.customer, total: b.total }))
    });
  }

  // GET /api/customers/last?name=Sharma ji — that customer's most recent bill, with today's stock
  // for each line. "Sharma ji", "sharma" and "Sharmaji" all match (phonetic similarity >= 0.8).
  if (method === 'GET' && p === '/api/customers/last') {
    const key = customerKey(url.searchParams.get('name'));
    if (!key) throw new HttpError(400, 'name is required');
    for (let i = db.bills.length - 1; i >= 0; i--) {
      const bill = db.bills[i];
      const other = customerKey(bill.customer);
      // Same first sound as well, so "Varma" does not get "Sharma"'s bill (they score exactly 0.8).
      if (other && other[0] === key[0] && similarity(key, other) >= 0.8) {
        return sendJson(res, 200, { ...bill, lines: bill.lines.map(l => ({ ...l, item: byId.get(l.id) || null })) });
      }
    }
    throw new HttpError(404, 'no earlier bill for this customer');
  }

  // GET /api/lowstock?limit=10 — stock between 0 and 10, plus sold-out items that were sold before
  if (method === 'GET' && p === '/api/lowstock') {
    const limit = clampLimit(url.searchParams.get('limit'), 10);
    const sold = new Set();
    db.bills.forEach(b => b.lines.forEach(l => sold.add(l.id)));
    const items = db.stock
      .filter(item => (item.stock > 0 && item.stock < 10) || (item.stock <= 0 && sold.has(item.id)))
      .sort((a, b) => a.stock - b.stock);
    return sendJson(res, 200, { total: items.length, items: items.slice(0, limit) });
  }

  // GET /api/expiring?days=90&limit=10 — expiry within N days (already expired included), soonest first
  if (method === 'GET' && p === '/api/expiring') {
    const limit = clampLimit(url.searchParams.get('limit'), 10);
    const days = Number(url.searchParams.get('days')) > 0 ? Number(url.searchParams.get('days')) : 90;
    const now = Date.now();
    const items = [];
    for (const item of db.stock) {
      for (const b of batchesOf(item)) {                   // every batch that still has stock
        if (!(b.qty > 0)) continue;
        const left = daysLeftOf(b.expiry, now);
        if (left === null) continue;                       // no expiry recorded
        if (left <= days) items.push({ ...item, batch: b.batch, expiry: b.expiry, batchQty: round4(b.qty), daysLeft: left });
      }
    }
    items.sort((a, b) => a.daysLeft - b.daysLeft);
    return sendJson(res, 200, { days, total: items.length, items: items.slice(0, limit) });
  }

  // GET/POST /api/aliases — teach "what the shopkeeper says" -> medicine id
  if (p === '/api/aliases') {
    if (method === 'GET') return sendJson(res, 200, db.aliases);
    if (method === 'POST') {
      const body = await readJson(req);
      const spoken = typeof body.spoken === 'string' ? body.spoken.trim() : '';
      if (spoken.length < 1 || spoken.length > 60) throw new HttpError(400, 'spoken must be 1–60 characters');
      if (!phon(spoken)) throw new HttpError(400, 'spoken must contain letters or digits');
      if (!byId.has(String(body.id))) throw new HttpError(400, `unknown medicine id "${body.id}"`);
      const strength = cleanStrength(body.strength);
      const key = phon(spoken) + '|' + strength;
      db.aliases[key] = String(body.id);
      scheduleSave();
      return sendJson(res, 201, { key, id: String(body.id) });
    }
  }

  // POST /api/reset — rebuild from the source files, clear bills and aliases
  if (method === 'POST' && p === '/api/reset') {
    const keepSettings = db.settings;
    db = freshDb();
    db.settings = keepSettings || db.settings;   // shop details are not demo data
    buildIndex();
    await saveNow();
    console.log(`[reset] reloaded ${db.stock.length} medicines from ${db.source}`);
    return sendJson(res, 200, { ok: true, source: db.source, stockCount: db.stock.length });
  }

  // GET /api/salts/names — every ingredient name (the browser caches it for the parser)
  if (method === 'GET' && p === '/api/salts/names') {
    return sendJson(res, 200, { names: saltNames });
  }

  // GET /api/salt?q=paracetamol&strength=650[&maker=cipla] — brands that contain this ingredient
  // (maker: only brands whose manufacturer name starts with it, e.g. "Azithromycin 500 Cipla wala")
  if (method === 'GET' && p === '/api/salt') {
    const q = (url.searchParams.get('q') || '').trim();
    if (!q) throw new HttpError(400, 'q is required');
    const strength = (url.searchParams.get('strength') || '').replace(/[^\d.]/g, '');
    return sendJson(res, 200, saltSearch(q, strength, url.searchParams.get('maker'), 10));
  }

  // GET /api/company?maker=cipla&limit=20 — a company's medicines that are in stock, most stock first
  if (method === 'GET' && p === '/api/company') {
    const maker = makerPrefix(url.searchParams.get('maker'));
    if (!maker) throw new HttpError(400, 'maker is required');
    let limit = parseInt(url.searchParams.get('limit'), 10);
    if (!(limit > 0)) limit = 20;
    limit = Math.min(limit, 50);
    const all = db.stock.filter(item => makerOf(item).startsWith(maker));
    const inStock = all.filter(item => item.stock > 0)
      .sort((a, b) => b.stock - a.stock || String(a.name || a.brand).localeCompare(String(b.name || b.brand)));
    return sendJson(res, 200, { maker, total: all.length, inStock: inStock.length, items: inStock.slice(0, limit) });
  }

  // GET /api/substitutes/:id — same salt and dose, in stock, cheapest first (max 5)
  if (method === 'GET' && p.startsWith('/api/substitutes/')) {
    const id = decodeURIComponent(p.slice('/api/substitutes/'.length));
    const item = byId.get(id);
    if (!item) throw new HttpError(404, `medicine ${id} not found`);
    const i = indexById.get(id);
    return sendJson(res, 200, { id, saltKey: saltOf[i] ? saltOf[i].key : '', substitutes: substitutesFor(i, 5) });
  }

  // POST /api/check { ids } — the same ingredient in 2+ medicines of one bill (information only)
  if (method === 'POST' && p === '/api/check') {
    const body = await readJson(req);
    if (!Array.isArray(body.ids)) throw new HttpError(400, 'ids must be an array');
    if (body.ids.length > 100) throw new HttpError(400, 'at most 100 ids');
    const seen = new Map();   // ingredient -> Map(id -> name)
    for (const id of new Set(body.ids.map(String))) {
      const item = byId.get(id);
      if (!item) continue;
      const info = saltOf[indexById.get(id)];
      for (const name of new Set(info.parts.map(x => x.name))) {
        if (!seen.has(name)) seen.set(name, new Map());
        seen.get(name).set(id, item.name);
      }
    }
    const warnings = [...seen].filter(([, items]) => items.size >= 2)
      .map(([ingredient, items]) => ({ ingredient, ids: [...items.keys()], items: [...items.values()] }));
    return sendJson(res, 200, { warnings });
  }

  // POST /api/check-availability { items: [{ spokenName, strength, maker?, qty?, id? }] } — parchi check
  if (method === 'POST' && p === '/api/check-availability') {
    const body = await readJson(req);
    if (!Array.isArray(body.items) || !body.items.length) throw new HttpError(400, 'items must be a non-empty array');
    if (body.items.length > 30) throw new HttpError(400, 'at most 30 items');
    const now = Date.now();
    return sendJson(res, 200, { results: body.items.map(x => checkOne(x || {}, now)) });
  }

  // GET /api/reorder — the "to order" list; POST /api/reorder { items: [{ name, id?, qty?, customer? }] } adds to it;
  // DELETE /api/reorder clears it
  if (p === '/api/reorder') {
    if (method === 'GET') return sendJson(res, 200, { items: db.reorder.slice().reverse() });
    if (method === 'POST') {
      const body = await readJson(req);
      if (!Array.isArray(body.items) || !body.items.length) throw new HttpError(400, 'items must be a non-empty array');
      if (body.items.length > 50) throw new HttpError(400, 'at most 50 items');
      const time = new Date().toISOString();
      const added = body.items.map(x => ({
        name: cleanText(x && x.name, 80) || '?', id: x && byId.has(String(x.id)) ? String(x.id) : '',
        qty: Number(x && x.qty) > 0 ? round2(Number(x.qty)) : 1, customer: cleanText(x && x.customer, 40), time
      }));
      db.reorder.push(...added);
      if (db.reorder.length > 500) db.reorder.splice(0, db.reorder.length - 500);
      await saveNow();
      return sendJson(res, 201, { added });
    }
    if (method === 'DELETE') { db.reorder = []; await saveNow(); return sendJson(res, 200, { ok: true }); }
  }

  // Voice sheets: POST /api/sheets (save; with id = update), GET /api/sheets (recent), GET/DELETE /api/sheets/:id,
  // GET /api/sheets/:id/export.xlsx | export.csv, POST /api/sheets/:id/stock-in
  if (p === '/api/sheets' && method === 'POST') {
    const body = await readJson(req);
    const clean = cleanSheet(body);
    let sheet = body.id ? db.sheets.find(x => x.id === String(body.id)) : null;
    if (sheet && sheet.addedToStock) throw new HttpError(409, 'this sheet was already added to stock and cannot be changed');
    const now = new Date().toISOString();
    if (!sheet) {
      sheet = { id: nextSheetId(), createdAt: now, addedToStock: null };
      db.sheets.push(sheet);
      if (db.sheets.length > 200) db.sheets.splice(0, db.sheets.length - 200);
    }
    Object.assign(sheet, clean, { updatedAt: now });
    scheduleSave();                                       // autosave: written shortly after, not on every keystroke
    return sendJson(res, 200, sheet);
  }
  if (p === '/api/sheets' && method === 'GET') {
    const list = db.sheets.slice().sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, 20)
      .map(x => ({ id: x.id, title: x.title, supplier: x.supplier, count: x.rows.length, total: sheetTotals(x).amount,
        updatedAt: x.updatedAt, addedToStock: x.addedToStock }));
    return sendJson(res, 200, { sheets: list });
  }
  if (p.startsWith('/api/sheets/')) {
    const [id, action] = decodeURIComponent(p.slice('/api/sheets/'.length)).split('/');
    const sheet = db.sheets.find(x => x.id === id);
    if (!sheet) throw new HttpError(404, `sheet ${id} not found`);
    if (!action && method === 'GET') return sendJson(res, 200, sheet);
    if (!action && method === 'DELETE') {
      db.sheets = db.sheets.filter(x => x !== sheet);
      await saveNow();
      return sendJson(res, 200, { ok: true });
    }
    if (action === 'export.xlsx' && method === 'GET') {
      const file = buildXlsx(sheet);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': contentDisposition(sheetFileName(sheet, 'xlsx')),
        'Content-Length': file.length, 'Cache-Control': 'no-store'
      });
      return res.end(file);
    }
    if (action === 'export.csv' && method === 'GET') {
      const file = Buffer.from('\uFEFF' + buildCsv(sheet), 'utf8');   // BOM: Excel then reads ₹ and Hindi correctly
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': contentDisposition(sheetFileName(sheet, 'csv')),
        'Content-Length': file.length, 'Cache-Control': 'no-store'
      });
      return res.end(file);
    }
    if (action === 'stock-in' && method === 'POST') {
      if (sheet.addedToStock) throw new HttpError(409, 'this sheet was already added to stock');
      const result = sheetToStock(sheet);
      await saveNow();
      return sendJson(res, 201, result);
    }
  }

  // POST /api/ai-parse — optional AI parsing, only when a key is configured
  if (method === 'POST' && p === '/api/ai-parse') {
    if (!process.env.GEMINI_API_KEY) throw new HttpError(501, 'key not set');
    // TODO: send the spoken text to Gemini and return structured bill lines.
    throw new HttpError(501, 'AI parsing not implemented yet');
  }

  throw new HttpError(404, `no API route ${method} ${url.pathname}`);
}

/* ------------------------------------------------------------------ *
 * 6. Static files from /public
 * ------------------------------------------------------------------ */

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webp': 'image/webp',
  '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2', '.mp3': 'audio/mpeg', '.wav': 'audio/wav'
};

const PLACEHOLDER = '<!doctype html><html><head><meta charset="utf-8"><title>Pharmi</title></head>' +
  '<body style="font-family:system-ui,sans-serif;padding:2rem"><h1>Pharmi server is running — UI coming in Step 3</h1>' +
  '<p>Try <a href="/api/health">/api/health</a>.</p></body></html>';

function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain' });
    return res.end('Method not allowed');
  }
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    return res.end('Bad request');
  }
  if (rel === '/') rel = '/index.html';

  // Block path traversal: the resolved path must stay inside /public.
  const file = path.resolve(PUBLIC_DIR, '.' + rel);
  if (rel.includes('\0') || (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + path.sep))) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    return res.end('Forbidden');
  }

  fs.stat(file, (err, st) => {
    const isIndex = file === path.join(PUBLIC_DIR, 'index.html');
    if (err || !st.isFile() || (isIndex && st.size === 0)) {
      if (isIndex) {
        res.writeHead(200, { 'Content-Type': TYPES['.html'] });
        return res.end(req.method === 'HEAD' ? undefined : PLACEHOLDER);
      }
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('Not found');
    }
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': st.size
    });
    if (req.method === 'HEAD') return res.end();
    const stream = fs.createReadStream(file);
    stream.on('error', e => { console.error('[static]', file, e); res.destroy(); });
    stream.pipe(res);
  });
}

/* ------------------------------------------------------------------ *
 * 7. Start-up
 * ------------------------------------------------------------------ */

const server = http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch {
    return sendJson(res, 400, { error: 'bad URL' });
  }
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
    try {
      await handleApi(req, res, url);
    } catch (err) {
      const status = err.status || 500;
      if (status === 500) console.error('[api]', req.method, url.pathname, err);
      if (!res.headersSent) sendJson(res, status, { error: status === 500 ? 'Something went wrong' : err.message });
      else if (!res.writableEnded) res.end();
      // Stop reading an oversized upload once the 413 has been sent.
      if (status === 413) req.resume();
    }
    return;
  }
  try {
    serveStatic(req, res, url);
  } catch (err) {
    console.error('[static]', req.method, url.pathname, err);
    if (!res.headersSent) sendJson(res, 500, { error: 'Something went wrong' });
  }
});

// A malformed request must never take the server down: answer 400 and close that socket only.
server.on('clientError', (err, socket) => {
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
  else socket.destroy();
});

function start() {
  const t0 = Date.now();
  const saved = loadDb();
  if (saved) {
    db = saved;
    console.log(`[db] loaded ${DB_PATH} (source: ${db.source}): ${db.stock.length} medicines, ${db.bills.length} bills`);
  } else {
    db = freshDb();
    console.log(`[db] created ${DB_PATH} from ${db.source}: ${db.stock.length} medicines`);
    saveNow();
  }
  buildIndex();
  // 0.0.0.0 so the app is reachable from outside a Docker container.
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Pharmi running on http://localhost:${PORT} (ready in ${Date.now() - t0} ms)`);
  });
}

// Last line of defence: log anything unexpected and keep serving (only when run as the server).
if (require.main === module) {
  process.on('uncaughtException', err => console.error('[uncaught]', err));
  process.on('unhandledRejection', err => console.error('[unhandled rejection]', err));
}

// Flush pending changes when stopped with Ctrl+C.
process.on('SIGINT', async () => {
  if (saveTimer) await saveNow();
  await writeChain;
  process.exit(0);
});

// Start only when run directly (node server.js); tests can require() the salt helpers.
if (require.main === module) start();

// For tools (tools/benchmark.js): load the same stock the server uses (db.json if present, else the
// source data) and build the matching and salt indexes, without starting the server or writing any file.
// Shop-taught aliases are left out, so a benchmark measures the matcher itself.
function loadForTools() {
  let stock = null, source = '';
  try {
    if (fs.existsSync(DB_PATH)) {
      const saved = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
      if (Array.isArray(saved.stock) && saved.stock.length) { stock = saved.stock.map(normaliseItem); source = 'db.json'; }
    }
  } catch { /* unreadable: fall back to the source data */ }
  if (!stock) ({ source, stock } = loadSource());
  db = { source, stock, bills: [], aliases: {}, purchases: [], settings: { ...DEFAULT_SETTINGS } };
  buildIndex();
  return { source, stock: db.stock, saltNames };
}

module.exports = { parseSalt, saltKey, canonicalSalt, customerKey, similarity, computeBill,
  loadForTools, match, saltSearch, zipFiles, crc32 };
