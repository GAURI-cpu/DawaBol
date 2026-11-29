/*
 * store.js — the database: everything lives in memory (store.db) and is saved to DB_DIR/db.json.
 *
 *  - Atomic writes: db.json.tmp is written first, then renamed over db.json, so a crash mid-write
 *    never leaves a half-written database. Writes are chained so two saves never overlap.
 *  - saveNow() before answering a request that must not be lost (bills, stock); scheduleSave() for the rest
 *    (at most one write per second).
 *  - Schema version + migrations: older db.json files are upgraded when loaded (see MIGRATIONS).
 *  - Daily backup: once a day db.json is gzipped to DB_DIR/backups/db-YYYY-MM-DD.json.gz; the last 7 are kept.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { pipeline } = require('stream/promises');
const { DB_DIR, DB_PATH, BACKUP_DIR, BACKUPS_KEPT } = require('../config');
const { normaliseItem, loadSource } = require('../services/catalogue');

const SCHEMA_VERSION = 2;
const DB_TMP = DB_PATH + '.tmp';

// Shop details printed on the bill. Kept when demo data is reset.
const DEFAULT_SETTINGS = { shopName: '', address: '', phone: '', drugLicenceNo: '', gstin: '', upiId: '', defaultGstRate: 5, paper: 'A5' };
const COLLECTIONS = { bills: [], purchases: [], sheets: [], reorder: [], priceChanges: [] };

const store = { db: null };   // { schemaVersion, source, stock, bills, aliases, purchases, settings, sheets, reorder }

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
function migrate(db) {
  if (!db || typeof db !== 'object' || !Array.isArray(db.stock) || !db.stock.length) throw new Error('no stock in db.json');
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

// A fresh database from the medicine source files.
function freshDb() {
  const { source, stock } = loadSource();
  return { schemaVersion: SCHEMA_VERSION, source, stock, bills: [], aliases: {}, purchases: [],
    settings: { ...DEFAULT_SETTINGS }, sheets: [], reorder: [], priceChanges: [] };
}

// db.json, migrated; null when there is none. An unreadable file is kept aside for inspection.
function loadSaved() {
  if (!fs.existsSync(DB_PATH)) return null;
  try {
    const db = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
    const applied = migrate(db);
    if (applied.length) console.log(`[db] upgraded db.json to schema ${SCHEMA_VERSION} (steps ${applied.join(', ')})`);
    return { db, migrated: applied.length > 0 };
  } catch (err) {
    const bad = DB_PATH + '.corrupt-' + Date.now();
    console.warn(`[db] db.json unreadable (${err.message}); moved to ${path.basename(bad)}, rebuilding`);
    try { fs.renameSync(DB_PATH, bad); } catch { /* ignore */ }
    return null;
  }
}

// Load db.json (or build a fresh one) into store.db. Returns { created, migrated }.
function open() {
  fs.mkdirSync(DB_DIR, { recursive: true });   // e.g. a fresh Docker volume
  const saved = loadSaved();
  if (saved) {
    store.db = saved.db;
    console.log(`[db] loaded ${DB_PATH} (source: ${store.db.source}): ${store.db.stock.length} medicines, ${store.db.bills.length} bills`);
    if (saved.migrated) saveNow();
    return { created: false, migrated: saved.migrated };
  }
  store.db = freshDb();
  console.log(`[db] created ${DB_PATH} from ${store.db.source}: ${store.db.stock.length} medicines`);
  saveNow();
  return { created: true, migrated: false };
}

/* ---------------- Save ---------------- */

let writeChain = Promise.resolve();
let saveTimer = null;
let lastWrite = 0;

function writeDb() {
  writeChain = writeChain.then(async () => {
    await fs.promises.writeFile(DB_TMP, JSON.stringify(store.db));
    try {
      await fs.promises.rename(DB_TMP, DB_PATH);
    } catch {
      // Windows can briefly lock db.json (antivirus, indexer, a backup reading it). Retry once after a pause.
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

// Immediate save (bills, stock, settings, reset, import).
function saveNow() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  return writeDb();
}

// Wait for pending saves (Ctrl+C / docker stop).
async function flush() {
  if (saveTimer) await saveNow();
  await writeChain;
}

/* ---------------- Daily backups ---------------- */

// The shop's local date, "2026-11-29".
const dayKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const DAILY_RE = /^db-\d{4}-\d{2}-\d{2}\.json\.gz$/;
const LABELLED_RE = /^db-\d{4}-\d{2}-\d{2}-[a-z-]+\.json\.gz$/;

// Gzip db.json into backups/<name> unless it exists (force: replace it). Runs inside the write chain,
// so it never reads db.json while a save is renaming over it.
function backupTo(name, force) {
  const file = path.join(BACKUP_DIR, name);
  writeChain = writeChain.then(async () => {
    if ((!force && fs.existsSync(file)) || !fs.existsSync(DB_PATH)) return;
    await fs.promises.mkdir(BACKUP_DIR, { recursive: true });
    const tmp = file + '.tmp';
    await pipeline(fs.createReadStream(DB_PATH), zlib.createGzip({ level: 6 }), fs.createWriteStream(tmp));
    await fs.promises.rename(tmp, file);
    console.log(`[backup] ${name}`);
    pruneBackups();
  }).catch(err => console.error('[backup] failed:', err.message));
  return writeChain;
}

// Today's backup: backups/db-<date>.json.gz (once a day).
const backupDaily = now => backupTo(`db-${dayKey(now || new Date())}.json.gz`, false);
// A backup before a risky change (import): backups/db-<date>-<label>.json.gz.
const backupNow = label => backupTo(`db-${dayKey(new Date())}-${label}.json.gz`, true);

function listBackups() {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs.readdirSync(BACKUP_DIR).filter(f => DAILY_RE.test(f) || LABELLED_RE.test(f)).sort();
}

// Keep the newest BACKUPS_KEPT daily backups and the newest 3 labelled ones.
function pruneBackups() {
  const drop = (list, keep) => list.slice(0, Math.max(0, list.length - keep)).forEach(f => {
    try { fs.unlinkSync(path.join(BACKUP_DIR, f)); } catch { /* ignore */ }
  });
  const all = listBackups();
  drop(all.filter(f => DAILY_RE.test(f)), BACKUPS_KEPT);
  drop(all.filter(f => LABELLED_RE.test(f)), 3);
}

// A backup now, then a check every hour (the day changes while the shop stays open).
function startBackups() {
  backupDaily();
  setInterval(() => backupDaily(), 60 * 60 * 1000).unref();
}

module.exports = { store, SCHEMA_VERSION, DEFAULT_SETTINGS, MIGRATIONS, migrate, freshDb, open, saveNow, scheduleSave, flush,
  backupDaily, backupNow, listBackups, startBackups };
