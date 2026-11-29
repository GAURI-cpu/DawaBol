/*
 * store.js — the database of one shop: everything lives in memory (store.db) and is saved to <shop dir>/db.json.
 *
 *  - Shops: each signed-in shop has its own folder (DB_DIR/shops/<shopId>/) with db.json and backups/.
 *    A request runs inside withShop(shop, fn) (AsyncLocalStorage), and store.db / store.shop are that shop's,
 *    so every route and service reads and writes only the signed-in shop's data. Outside a request
 *    (tools, tests, start-up) the "legacy" shop is used: DB_DIR/db.json, as before accounts.
 *  - Atomic writes: db.json.tmp is written first, then renamed over db.json, so a crash mid-write
 *    never leaves a half-written database. Writes of one shop are chained so two saves never overlap.
 *  - saveNow() before answering a request that must not be lost (bills, stock); scheduleSave() for the rest
 *    (at most one write per second).
 *  - Schema version + migrations: older db.json files are upgraded when loaded (see MIGRATIONS).
 *  - Daily backup: once a day db.json is gzipped to <shop dir>/backups/db-YYYY-MM-DD.json.gz; the last 7 are kept.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { AsyncLocalStorage } = require('async_hooks');
const { pipeline } = require('stream/promises');
const { DB_DIR, BACKUPS_KEPT } = require('../config');
const { normaliseItem, sharedCatalogue, isShared, ownCopy } = require('../services/catalogue');

const SCHEMA_VERSION = 2;

// Shop details printed on the bill. Kept when demo data is reset.
const DEFAULT_SETTINGS = { shopName: '', address: '', phone: '', drugLicenceNo: '', gstin: '', upiId: '', defaultGstRate: 5, paper: 'A5' };
const COLLECTIONS = { bills: [], purchases: [], sheets: [], reorder: [], priceChanges: [] };

/* ---------------- Shops ---------------- */

// One shop's data in memory: its db, its search indexes (ix, built by services/indexes.js) and its save state.
function createShop(id, dir, extra) {
  return Object.assign({ id, dir, dbPath: path.join(dir, 'db.json'), backupDir: path.join(dir, 'backups'),
    db: null, ix: {}, writeChain: Promise.resolve(), saveTimer: null, lastWrite: 0, usedAt: 0, active: 0 }, extra || {});
}
const legacy = createShop(null, DB_DIR);          // DB_DIR/db.json: tools, tests, and the data from before accounts
const context = new AsyncLocalStorage();
const current = () => context.getStore() || legacy;
const touched = new Set([legacy]);               // shops that may have writes pending (flush() waits for all)

// Run fn with `shop` as the current shop (and every await inside it).
function withShop(shop, fn) {
  touched.add(shop);
  return context.run(shop, fn);
}

// store.db: the current shop's database { schemaVersion, source, stock, bills, aliases, purchases, settings, sheets, reorder }.
// Replacing it (reset, import) drops the old search indexes; the caller rebuilds them (buildIndexes()).
const store = {
  get db() { return current().db; },
  set db(db) { const shop = current(); shop.db = db; shop.ix = {}; },
  get shop() { return current(); }
};

/* ---------------- Migrations ---------------- */

// Each step upgrades a db from version (to - 1) to `to`. Files from before versioning count as version 0.
const MIGRATIONS = [
  {
    to: 1,   // every collection present, settings filled in, stock items in the full shape
    up(db) {
      for (const [key, empty] of Object.entries(COLLECTIONS)) if (!Array.isArray(db[key])) db[key] = empty.slice();
      if (!db.aliases || typeof db.aliases !== 'object' || Array.isArray(db.aliases)) db.aliases = {};
      db.settings = { ...DEFAULT_SETTINGS, ...(db.settings && typeof db.settings === 'object' ? db.settings : {}) };
      db.stock = db.stock.map(normaliseItem);
      db.source = db.source || 'db.json';
    }
  },
  {
    to: 2,   // every sale says what it is: type "bill" | "quick" and a payment mode (older bills were cash bills)
    up(db) {
      db.bills.forEach(b => {
        if (b.type !== 'quick' && b.type !== 'bill') b.type = 'bill';
        if (!b.paymentMode) b.paymentMode = 'cash';
      });
    }
  }
];

// Bring any loaded db up to SCHEMA_VERSION. Returns the list of versions applied.
// (A shop's own-items file, stockMode "overlay", may have no stock of its own yet.)
function migrate(db) {
  if (!db || typeof db !== 'object' || !Array.isArray(db.stock) || (!db.stock.length && db.stockMode !== 'overlay')) throw new Error('no stock in db.json');
  const from = Number(db.schemaVersion) || 0;
  if (from > SCHEMA_VERSION) throw new Error(`db.json is schema ${from}, newer than this Pharmi (${SCHEMA_VERSION})`);
  const applied = [];
  for (const m of MIGRATIONS) if (m.to > from) { m.up(db); applied.push(m.to); }
  // Version 1 also normalises the stock; newer files are normalised here too (cheap, and keeps the shape exact).
  if (from >= 1) db.stock = db.stock.map(normaliseItem);
  db.schemaVersion = SCHEMA_VERSION;
  return applied;
}

/* ---------------- Load ---------------- */

/* ---------------- Stock: the shared catalogue + the shop's own items ---------------- */

// db.catalogue (not saved): the shared catalogue this db's stock points into.
function attachCatalogue(db, cat) {
  Object.defineProperty(db, 'catalogue', { value: cat, enumerable: false, writable: true, configurable: true });
  return db;
}

// A shop's stock from its own items: the shared catalogue with the shop's copies in place, its own new medicines
// at the end. overlay false (an old full-copy db.json, or a full import): an item equal to the catalogue's
// is dropped in favour of the shared one, so only real changes stay the shop's own.
function withCatalogue(db, overlay) {
  const cat = sharedCatalogue();
  const stock = cat.items.slice();
  const extra = [];
  for (const x of db.stock) {
    const i = cat.pos.get(String(x.id));
    if (i === undefined) extra.push(x);
    else if (overlay || JSON.stringify(x) !== JSON.stringify(cat.items[i])) stock[i] = x;
  }
  db.stock = extra.length ? stock.concat(extra) : stock;
  db.stockMode = 'overlay';
  return attachCatalogue(db, cat);
}

// The items a shop's db.json keeps: its copies that differ from the shared catalogue, and its own medicines.
function ownItems(db) {
  const cat = db.catalogue;
  if (!cat) return db.stock;
  const out = [];
  const n = cat.items.length;
  for (let i = 0; i < db.stock.length; i++) {
    const x = db.stock[i];
    if (i >= n) { out.push(x); continue; }
    if (x === cat.items[i] || isShared(x)) continue;
    if (JSON.stringify(x) !== JSON.stringify(cat.items[i])) out.push(x);
  }
  return out;
}

// What db.json holds: everything, with the stock as the shop's own items only (a few KB for a new shop).
function serialize(db) {
  return JSON.stringify(db.catalogue ? { ...db, stockMode: 'overlay', stock: ownItems(db) } : db);
}

// The item at position i of the current shop's stock, as the shop's own changeable copy.
function ownAt(i) {
  const stock = current().db.stock;
  const x = stock[i];
  if (x && isShared(x)) stock[i] = ownCopy(x);
  return stock[i];
}

// A fresh database: the shared catalogue (no copy), no sales. Instant.
function freshDb() {
  const cat = sharedCatalogue();
  return attachCatalogue({ schemaVersion: SCHEMA_VERSION, source: cat.source, stockMode: 'overlay', stock: cat.items.slice(), bills: [],
    aliases: {}, purchases: [], settings: { ...DEFAULT_SETTINGS }, sheets: [], reorder: [], priceChanges: [] }, cat);
}

// A shop's db.json, migrated; null when there is none. An unreadable file is kept aside for inspection.
function loadSaved(shop) {
  if (!fs.existsSync(shop.dbPath)) return null;
  try {
    const db = JSON.parse(fs.readFileSync(shop.dbPath, 'utf8'));
    const applied = migrate(db);
    if (applied.length) console.log(`[db] upgraded ${shop.dbPath} to schema ${SCHEMA_VERSION} (steps ${applied.join(', ')})`);
    // An older db.json holds a full copy of the medicine list: keep only what differs (saved that way from now on).
    const full = db.stockMode !== 'overlay';
    withCatalogue(db, !full);
    if (full) console.log(`[db] ${shop.dbPath}: ${ownItems(db).length} items of the shop's own, the rest from the shared catalogue`);
    return { db, migrated: applied.length > 0 || full };
  } catch (err) {
    const bad = shop.dbPath + '.corrupt-' + Date.now();
    console.warn(`[db] ${shop.dbPath} unreadable (${err.message}); moved to ${path.basename(bad)}, rebuilding`);
    try { fs.renameSync(shop.dbPath, bad); } catch { /* ignore */ }
    return null;
  }
}

// Load the current shop's db.json (or build one with `fresh`, default freshDb) into store.db.
// Returns { created, migrated }.
function open(fresh) {
  const shop = current();
  fs.mkdirSync(shop.dir, { recursive: true });   // e.g. a fresh Docker volume or a new shop
  const saved = loadSaved(shop);
  if (saved) {
    store.db = saved.db;
    console.log(`[db] loaded ${shop.dbPath} (source: ${store.db.source}): ${store.db.stock.length} medicines, ${store.db.bills.length} bills`);
    if (saved.migrated) saveNow();
    return { created: false, migrated: saved.migrated };
  }
  store.db = (fresh || freshDb)();
  console.log(`[db] created ${shop.dbPath} from ${store.db.source}: ${store.db.stock.length} medicines`);
  saveNow();
  return { created: true, migrated: false };
}

// Drop a shop's data from memory once its pending writes are done (services/shops.js: least recently used).
// stillIdle(): checked after the writes; false (a request picked the shop up meanwhile) keeps it loaded.
async function unload(shop, stillIdle) {
  if (shop.saveTimer) { clearTimeout(shop.saveTimer); shop.saveTimer = null; writeDb(shop); }
  await shop.writeChain;
  if (stillIdle && !stillIdle()) return false;
  shop.db = null;
  shop.ix = {};
  touched.delete(shop);
  return true;
}

/* ---------------- Save ---------------- */

function writeDb(shop) {
  const db = shop.db, tmp = shop.dbPath + '.tmp';
  shop.writeChain = shop.writeChain.then(async () => {
    if (!db) return;
    await fs.promises.mkdir(shop.dir, { recursive: true });
    await fs.promises.writeFile(tmp, serialize(db));
    try {
      await fs.promises.rename(tmp, shop.dbPath);
    } catch {
      // Windows can briefly lock db.json (antivirus, indexer, a backup reading it). Retry once after a pause.
      await new Promise(r => setTimeout(r, 100));
      await fs.promises.rename(tmp, shop.dbPath);
    }
    shop.lastWrite = Date.now();
  }).catch(err => console.error('[db] save failed:', err.message));
  return shop.writeChain;
}

// Debounced save: at most one write per second for non-critical changes.
function scheduleSave() {
  const shop = current();
  if (shop.saveTimer) return;
  const wait = Math.max(0, 1000 - (Date.now() - shop.lastWrite));
  shop.saveTimer = setTimeout(() => { shop.saveTimer = null; writeDb(shop); }, wait);
}

// Immediate save (bills, stock, settings, reset, import).
function saveNow() {
  const shop = current();
  if (shop.saveTimer) { clearTimeout(shop.saveTimer); shop.saveTimer = null; }
  return writeDb(shop);
}

// Wait for pending saves of every shop (Ctrl+C / docker stop).
async function flush() {
  for (const shop of touched) {
    if (shop.saveTimer) { clearTimeout(shop.saveTimer); shop.saveTimer = null; writeDb(shop); }
    await shop.writeChain;
  }
}

/* ---------------- Daily backups ---------------- */

// The shop's local date, "2026-11-29".
const dayKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const DAILY_RE = /^db-\d{4}-\d{2}-\d{2}\.json\.gz$/;
const LABELLED_RE = /^db-\d{4}-\d{2}-\d{2}-[a-z-]+\.json\.gz$/;

// Gzip the shop's db.json into backups/<name> unless it exists (force: replace it). Runs inside the shop's
// write chain, so it never reads db.json while a save is renaming over it.
function backupTo(name, force, shop) {
  shop = shop || current();
  const file = path.join(shop.backupDir, name);
  shop.writeChain = shop.writeChain.then(async () => {
    if ((!force && fs.existsSync(file)) || !fs.existsSync(shop.dbPath)) return;
    await fs.promises.mkdir(shop.backupDir, { recursive: true });
    const tmp = file + '.tmp';
    await pipeline(fs.createReadStream(shop.dbPath), zlib.createGzip({ level: 6 }), fs.createWriteStream(tmp));
    await fs.promises.rename(tmp, file);
    console.log(`[backup] ${shop.id ? shop.id + '/' : ''}${name}`);
    pruneBackups(shop);
  }).catch(err => console.error('[backup] failed:', err.message));
  return shop.writeChain;
}

// Today's backup: backups/db-<date>.json.gz (once a day).
const backupDaily = (now, shop) => backupTo(`db-${dayKey(now || new Date())}.json.gz`, false, shop);
// A backup before a risky change (import): backups/db-<date>-<label>.json.gz.
const backupNow = label => backupTo(`db-${dayKey(new Date())}-${label}.json.gz`, true);

function listBackups(shop) {
  const dir = (shop || current()).backupDir;
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(f => DAILY_RE.test(f) || LABELLED_RE.test(f)).sort();
}

// Keep the newest BACKUPS_KEPT daily backups and the newest 3 labelled ones.
function pruneBackups(shop) {
  const drop = (list, keep) => list.slice(0, Math.max(0, list.length - keep)).forEach(f => {
    try { fs.unlinkSync(path.join(shop.backupDir, f)); } catch { /* ignore */ }
  });
  const all = listBackups(shop);
  drop(all.filter(f => DAILY_RE.test(f)), BACKUPS_KEPT);
  drop(all.filter(f => LABELLED_RE.test(f)), 3);
}

// A backup of every open shop now, then a check every hour (the day changes while the shop stays open).
// openShops(): the shops with data in memory (default: the current one).
function startBackups(openShops) {
  const each = () => (openShops ? openShops() : [current()]).forEach(shop => { if (shop.db) backupDaily(null, shop); });
  each();
  setInterval(each, 60 * 60 * 1000).unref();
}

module.exports = { store, SCHEMA_VERSION, DEFAULT_SETTINGS, MIGRATIONS, migrate, freshDb, withCatalogue, ownItems, ownAt, open, unload, saveNow, scheduleSave, flush,
  backupDaily, backupNow, listBackups, startBackups, createShop, withShop, legacy };
