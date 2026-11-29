/*
 * shops.js — every shop's own data folder, loaded when the shop is used.
 *
 *   DB_DIR/accounts.json            shops, logins, sessions (services/accounts.js)
 *   DB_DIR/shops/<shopId>/db.json   one shop's stock, bills, purchases, sheets, alerts lists, aliases, settings
 *   DB_DIR/shops/<shopId>/backups/  its daily backups
 * The medicine catalogue (DATA_DIR) is shared and only read: each shop's stock starts as a copy of it.
 *
 *   setup()          start-up: accounts, the old db.json moved into a shop, the demo shop
 *   acquire(shopId)  the shop's data in memory (loaded on first use); the least recently used shop is
 *                    unloaded when more than MAX_OPEN_SHOPS are open (its writes are finished first)
 *   createShopData(shop, shopName)  a new shop's folder with a fresh copy of the catalogue
 *   resetDemo()      the demo shop back to its demo stock
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { DATA_DIR, DB_DIR, DB_PATH, BACKUP_DIR, SHOPS_DIR, DEMO_SHOP, MAX_OPEN_SHOPS } = require('../config');
const { store, createShop, withShop, open, unload, freshDb, saveNow, flush, backupDaily } = require('../db/store');
const { normaliseItem, sharedCatalogue, ownCopy } = require('./catalogue');
const { catalogueMatchIndex } = require('./matching');
const { catalogueSaltIndex } = require('./salt');
const { buildIndexes } = require('./indexes');
const accounts = require('./accounts');

const open_ = new Map();    // shopId -> shop context (createShop)

const shopDir = id => {
  if (!/^[a-z0-9]{4,40}$/.test(String(id))) throw new Error('bad shop id');
  return path.join(SHOPS_DIR, id);
};

// The context of one shop (data not loaded yet).
function contextFor(id) {
  let shop = open_.get(id);
  if (!shop) {
    const rec = accounts.findShop(id);
    shop = createShop(id, shopDir(id), { demo: !!(rec && rec.demo) });
    open_.set(id, shop);
  }
  return shop;
}

// The shop's data in memory, with its search indexes. Synchronous (a few seconds for a full catalogue).
function acquire(id) {
  const shop = contextFor(id);
  shop.usedAt = Date.now();
  if (!shop.db || !shop.ix.match) {
    withShop(shop, () => {
      if (!shop.db) { open(shop.demo ? demoDb : freshDb); backupDaily(null, shop); }   // today's backup, once a day
      buildIndexes();
    });
    evictIdle(shop);
  }
  return shop;
}

// Keep at most MAX_OPEN_SHOPS in memory: unload the least recently used ones that have no request running.
function evictIdle(keep) {
  const loaded = [...open_.values()].filter(s => s.db).sort((a, b) => a.usedAt - b.usedAt);
  let extra = loaded.length - MAX_OPEN_SHOPS;
  for (const s of loaded) {
    if (extra <= 0) break;
    if (s === keep || s.active > 0) continue;
    extra--;
    const stamp = s.usedAt;
    unload(s, () => s.active === 0 && s.usedAt === stamp)
      .then(done => { if (done) console.log(`[shops] unloaded ${s.id} from memory (it loads again when used)`); });
  }
}

const openShops = () => [...open_.values()].filter(s => s.db);

/* ---------------- New shops ---------------- */

// A new shop: in memory at once (pointers into the shared catalogue, its name on the bill); its small db.json
// is written after the answer has gone (nothing heavy before sign-up answers).
function createShopData(rec) {
  const shop = contextFor(rec.id);
  withShop(shop, () => {
    store.db = freshDb();
    store.db.settings.shopName = rec.shopName;
    buildIndexes();                                   // the shared indexes + nothing of its own yet: instant
    setImmediate(() => withShop(shop, () => { saveNow().then(() => backupDaily(null, shop)); }));
  });
  shop.usedAt = Date.now();
  evictIdle(shop);
  return shop;
}

/* ---------------- The demo shop ---------------- */

// The shared catalogue with the demo stock's counts, batches and expiry dates on top (the demo shop's own items):
// a demo item that is in the catalogue becomes the shop's copy of that item, any other one is added.
function demoDb() {
  const db = freshDb();
  db.settings.shopName = 'Demo Pharmacy';
  db.demo = true;
  let demo = [];
  try { demo = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'stock.demo.json'), 'utf8')).map(normaliseItem); }
  catch { return db; }
  if (db.source === 'stock.demo.json') return db;
  const key = x => (x.brand + '|' + x.strength).toLowerCase();
  const at = new Map();
  db.stock.forEach((x, i) => { const k = key(x); if (!at.has(k)) at.set(k, i); });
  for (const d of demo) {
    const i = at.get(key(d));
    if (i === undefined) { db.stock.push({ ...d, id: 'DEMO' + d.id }); continue; }
    const item = db.stock[i] = ownCopy(db.stock[i]);
    Object.assign(item, { stock: d.stock, batch: d.batch, expiry: d.expiry, price: d.price > 0 ? d.price : item.price });
    if (d.rx !== null) item.rx = d.rx;
    if (d.salt && !item.salt) item.salt = d.salt;
  }
  return db;
}

// Settings → "Reset demo shop": the demo stock again, no sales.
async function resetDemo() {
  const shop = store.shop;
  if (!shop.demo) return null;
  store.db = demoDb();
  buildIndexes();
  await saveNow();
  return store.db;
}

/* ---------------- Start-up ---------------- */

// The old single-shop DB_DIR/db.json (from before accounts) becomes a shop of its own, without a login
// until someone claims it on the sign-up screen with the setup code printed here.
function migrateLegacy() {
  if (!fs.existsSync(DB_PATH)) return null;
  let name = 'My shop';
  try { const old = JSON.parse(fs.readFileSync(DB_PATH, 'utf8')); if (old && old.settings && old.settings.shopName) name = String(old.settings.shopName).slice(0, 60); }
  catch { /* an unreadable file is still moved: the shop's own load keeps it aside */ }
  const rec = accounts.addUnclaimedShop(name);
  const dir = shopDir(rec.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.renameSync(DB_PATH, path.join(dir, 'db.json'));
  if (fs.existsSync(BACKUP_DIR)) { try { fs.renameSync(BACKUP_DIR, path.join(dir, 'backups')); } catch (err) { console.warn('[shops] backups not moved:', err.message); } }
  console.log(`[shops] moved ${DB_PATH} into shop "${name}" (${path.join('shops', rec.id)})`);
  return rec;
}

// Everything the server needs before the first request. Returns { demo, claim } for the start-up message.
async function setup() {
  fs.mkdirSync(DB_DIR, { recursive: true });
  // The one shared medicine list and its search indexes: loaded once, before the first request.
  const cat = sharedCatalogue();
  catalogueMatchIndex(cat);
  catalogueSaltIndex(cat);
  accounts.load();
  migrateLegacy();
  const unclaimed = accounts.unclaimedShop();
  let setupCode = null;
  if (unclaimed) setupCode = accounts.newSetupCode(unclaimed);
  await accounts.save();
  const demo = await accounts.ensureDemoAccount(DEMO_SHOP);
  if (DEMO_SHOP) acquire(demo.id);    // ready for "Try demo shop" right away
  if (unclaimed) {
    console.log('');
    console.log('  ┌──────────────────────────────────────────────────────────────────────┐');
    console.log(`  │ Your existing data is now the shop "${unclaimed.shopName}".`);
    console.log('  │ To create its login: open Pharmi → "Create shop account", tick');
    console.log(`  │ "Claim existing data" and enter the setup code:  ${setupCode}`);
    console.log('  └──────────────────────────────────────────────────────────────────────┘');
    console.log('');
  }
  return { demo: DEMO_SHOP ? accounts.demoLogin() : null, unclaimed: unclaimed ? unclaimed.shopName : null };
}

async function flushAll() {
  await flush();
  await accounts.flushAccounts();
}

module.exports = { setup, acquire, contextFor, createShopData, demoDb, resetDemo, openShops, flushAll, migrateLegacy };
