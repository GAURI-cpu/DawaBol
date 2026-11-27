/*
 * DawaBol server — voice-first billing for Indian chemist shops.
 *
 * Node built-ins only (http, fs, path, url, zlib). No npm packages, no .env, no secret keys.
 * Run:  node server.js          (port = process.env.PORT or 3000)
 *
 * Everything (stock, bills, aliases) lives in memory and is saved to data/db.json.
 * Saves go to data/db.json.tmp first and are then renamed over db.json, so a crash
 * mid-write never leaves a half-written database.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const zlib = require('zlib');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DB_PATH = path.join(DATA_DIR, 'db.json');
const DB_TMP = DB_PATH + '.tmp';
const MAX_BODY = 100 * 1024;          // 100 KB request body limit
const DEFAULT_STOCK = 50;             // starting stock when building from the catalogue

/* ------------------------------------------------------------------ *
 * 1. Loading medicines from the best available source
 * ------------------------------------------------------------------ */

// Turn any stock-like record into the full stock shape. Demo items lack name/variant/form/maker.
function normaliseItem(m) {
  const brand = String(m.brand || '').trim();
  const strength = m.strength == null ? '' : String(m.strength).trim();
  return {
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
    maker: m.maker || ''
  };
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

function freshDb() {
  const { source, stock } = loadSource();
  return { source, stock, bills: [], aliases: {} };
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
        aliases: saved.aliases && typeof saved.aliases === 'object' ? saved.aliases : {}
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

function buildIndex() {
  const t0 = Date.now();
  buckets = new Map();
  byId = new Map();
  indexById = new Map();
  searchText = new Array(db.stock.length);
  db.stock.forEach((item, i) => {
    byId.set(item.id, item);
    indexById.set(item.id, i);
    searchText[i] = `${item.name}|${item.brand}|${item.salt}`.toLowerCase();
    const p = phon(item.brand);
    if (!p) return;
    const key = p.slice(0, 2);
    if (!buckets.has(key)) buckets.set(key, new Map());
    const group = buckets.get(key);
    if (!group.has(p)) group.set(p, []);
    group.get(p).push(i);
  });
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

function buildSaltIndex() {
  const t0 = Date.now();
  const cache = new Map();   // ~11k distinct salt strings for ~2 lakh items: parse each once
  saltOf = new Array(db.stock.length);
  bySaltKey = new Map();
  byIngredient = new Map();
  db.stock.forEach((item, i) => {
    let info = cache.get(item.salt);
    if (!info) {
      const parts = parseSalt(item.salt);
      info = { parts, key: parts.map(p => p.name + ':' + p.amount).sort().join('+') };
      cache.set(item.salt, info);
    }
    saltOf[i] = info;
    if (!info.key) return;
    if (!bySaltKey.has(info.key)) bySaltKey.set(info.key, []);
    bySaltKey.get(info.key).push(i);
    for (const name of new Set(info.parts.map(p => p.name))) {
      if (!byIngredient.has(name)) byIngredient.set(name, []);
      byIngredient.get(name).push(i);
    }
  });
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
function scoreBuckets(keys, q, strength, out, seen) {
  for (const key of keys) {
    const group = buckets.get(key);
    if (!group || seen.has(key)) continue;
    seen.add(key);
    for (const [brandPhon, idxs] of group) {
      const base = similarity(q, brandPhon);
      if (base < 0.4) continue;   // too different to be useful
      for (const i of idxs) {
        const item = db.stock[i];
        let score = base;
        if (strength) {
          if (item.strength === strength) score += 0.15;
          else if (item.strength) score -= 0.3;
        }
        out.push({ i, score });
      }
    }
  }
}

function match(spoken, strength) {
  const q = phon(spoken);
  const results = [];
  if (!q) return results;

  // A shopkeeper-taught alias always wins.
  const aliasId = db.aliases[q + '|' + strength];
  const aliasItem = aliasId && byId.get(aliasId);
  if (aliasItem) results.push({ item: aliasItem, score: 1, learned: true });

  // Main bucket first; widen to buckets with the same first letter if there are fewer than 5 good hits.
  const scored = [];
  const seen = new Set();
  scoreBuckets([q.slice(0, 2)], q, strength, scored, seen);
  if (scored.filter(s => s.score >= 0.5).length < 5) {
    const wider = [...buckets.keys()].filter(k => k[0] === q[0]);
    scoreBuckets(wider, q, strength, scored, seen);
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
    const items = [];
    for (let i = 0; i < db.stock.length && items.length < limit; i++) {
      if (!q || searchText[i].includes(q)) items.push(db.stock[i]);
    }
    return sendJson(res, 200, { items, count: items.length });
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
    const strength = (url.searchParams.get('strength') || '').replace(/\D/g, '');
    return sendJson(res, 200, { q, strength, results: match(q, strength) });
  }

  // POST /api/bills — all-or-nothing: validate every line before touching stock
  if (method === 'POST' && p === '/api/bills') {
    const body = await readJson(req);
    const lines = body && body.lines;
    if (!Array.isArray(lines) || !lines.length) throw new HttpError(400, 'lines must be a non-empty array');
    if (lines.length > 100) throw new HttpError(400, 'a bill can have at most 100 lines');

    const prepared = [];
    const needed = new Map();   // id -> total packs needed across all lines
    lines.forEach((line, n) => {
      const item = line && byId.get(String(line.id));
      if (!item) throw new HttpError(400, `line ${n + 1}: unknown medicine id "${line && line.id}"`);
      const qty = Number(line.qty);
      if (!(qty > 0) || !Number.isFinite(qty)) throw new HttpError(400, `line ${n + 1}: qty must be greater than 0`);
      const unit = line.unit === undefined ? 'pack' : line.unit;
      if (unit !== 'pack' && unit !== 'tab') throw new HttpError(400, `line ${n + 1}: unit must be "pack" or "tab"`);
      const packs = unit === 'tab' ? qty / item.packSize : qty;
      needed.set(item.id, (needed.get(item.id) || 0) + packs);
      prepared.push({ item, qty, unit, packs });
    });

    for (const [id, packs] of needed) {
      const item = byId.get(id);
      if (item.stock - packs < -1e-9) {
        throw new HttpError(409, `Not enough stock for ${item.name}: ${round2(item.stock)} ${item.pack}(s) available, ${round2(packs)} needed`);
      }
    }

    // Everything checks out: reduce stock and record the bill.
    const billLines = prepared.map(({ item, qty, unit, packs }) => {
      item.stock = Math.round((item.stock - packs) * 10000) / 10000;
      return { id: item.id, name: item.name, qty, unit, price: item.price, amount: round2(packs * item.price) };
    });
    const lastNo = db.bills.reduce((max, b) => Math.max(max, b.billNo || 0), 1000);
    // Optional customer name ("Sharma ji"), trimmed to 40 characters.
    const customer = typeof body.customer === 'string' ? body.customer.replace(/\s+/g, ' ').trim().slice(0, 40) : '';
    const bill = {
      billNo: lastNo + 1,
      time: new Date().toISOString(),
      customer,
      lines: billLines,
      total: round2(billLines.reduce((s, l) => s + l.amount, 0))
    };
    db.bills.push(bill);
    await saveNow();
    return sendJson(res, 201, bill);
  }

  // GET /api/bills/today — server local date, newest first
  if (method === 'GET' && p === '/api/bills/today') {
    const today = localDateKey(new Date());
    const bills = db.bills.filter(b => localDateKey(new Date(b.time)) === today).reverse();
    return sendJson(res, 200, { bills, total: round2(bills.reduce((s, b) => s + b.total, 0)), count: bills.length });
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
      const end = expiryDate(item.expiry);
      if (!end) continue;                                  // no expiry recorded
      const left = Math.floor((end - now) / 86400000);
      if (left <= days) items.push({ ...item, daysLeft: left });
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
      const strength = String(body.strength || '').replace(/\D/g, '');
      const key = phon(spoken) + '|' + strength;
      db.aliases[key] = String(body.id);
      scheduleSave();
      return sendJson(res, 201, { key, id: String(body.id) });
    }
  }

  // POST /api/reset — rebuild from the source files, clear bills and aliases
  if (method === 'POST' && p === '/api/reset') {
    db = freshDb();
    buildIndex();
    await saveNow();
    console.log(`[reset] reloaded ${db.stock.length} medicines from ${db.source}`);
    return sendJson(res, 200, { ok: true, source: db.source, stockCount: db.stock.length });
  }

  // GET /api/salts/names — every ingredient name (the browser caches it for the parser)
  if (method === 'GET' && p === '/api/salts/names') {
    return sendJson(res, 200, { names: saltNames });
  }

  // GET /api/salt?q=paracetamol&strength=650 — brands that contain this ingredient
  if (method === 'GET' && p === '/api/salt') {
    const q = (url.searchParams.get('q') || '').trim();
    if (!q) throw new HttpError(400, 'q is required');
    const strength = (url.searchParams.get('strength') || '').replace(/[^\d.]/g, '');
    const ingredient = resolveIngredient(q);
    if (!ingredient) return sendJson(res, 200, { ingredient: null, strength, total: 0, plainTotal: 0, items: [] });
    const doseOk = amount => !strength || amount === strength + 'mg' || amount.startsWith(strength + 'mg/');
    const found = (byIngredient.get(ingredient) || []).filter(i =>
      saltOf[i].parts.some(part => part.name === ingredient && doseOk(part.amount)));
    // In stock first, then plain (single-ingredient) medicines before combinations, then cheapest.
    found.sort((a, b) =>
      (db.stock[b].stock > 0) - (db.stock[a].stock > 0) ||
      (saltOf[a].parts.length === 1 ? 0 : 1) - (saltOf[b].parts.length === 1 ? 0 : 1) ||
      db.stock[a].price - db.stock[b].price);
    const items = found.slice(0, 10).map(i => ({ ...db.stock[i], saltKey: saltOf[i].key }));
    const plainTotal = found.filter(i => saltOf[i].parts.length === 1).length;   // single-ingredient only
    return sendJson(res, 200, { ingredient, strength, total: found.length, plainTotal, items });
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

const PLACEHOLDER = '<!doctype html><html><head><meta charset="utf-8"><title>DawaBol</title></head>' +
  '<body style="font-family:system-ui,sans-serif;padding:2rem"><h1>DawaBol server is running — UI coming in Step 3</h1>' +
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
    fs.createReadStream(file).pipe(res);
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
      if (status === 500) console.error('[api]', err);
      if (!res.headersSent) sendJson(res, status, { error: status === 500 ? 'internal error' : err.message });
      // Stop reading an oversized upload once the 413 has been sent.
      if (status === 413) req.resume();
    }
    return;
  }
  serveStatic(req, res, url);
});

function start() {
  const t0 = Date.now();
  const saved = loadDb();
  if (saved) {
    db = saved;
    console.log(`[db] loaded data/db.json (source: ${db.source}): ${db.stock.length} medicines, ${db.bills.length} bills`);
  } else {
    db = freshDb();
    console.log(`[db] created data/db.json from ${db.source}: ${db.stock.length} medicines`);
    saveNow();
  }
  buildIndex();
  server.listen(PORT, () => {
    console.log(`DawaBol running on http://localhost:${PORT} (ready in ${Date.now() - t0} ms)`);
  });
}

// Flush pending changes when stopped with Ctrl+C.
process.on('SIGINT', async () => {
  if (saveTimer) await saveNow();
  await writeChain;
  process.exit(0);
});

// Start only when run directly (node server.js); tests can require() the salt helpers.
if (require.main === module) start();

module.exports = { parseSalt, saltKey, canonicalSalt, customerKey, similarity };
