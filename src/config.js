/*
 * config.js — paths and limits, read once from the environment.
 *
 *   PORT              HTTP port (default 3000)
 *   DB_DIR            where db.json, db.json.tmp and backups/ live (default: the data folder; Docker: /app/storage)
 *   PHARMI_DATA_DIR   where the medicine source files are read from (default ./data; tests use a throw-away copy)
 *   PHARMI_QUIET=1    no request log lines (tests)
 *   DEMO_SHOP         true (default) | false: keep a "Demo Pharmacy" shop with a one-tap demo login
 *   PHARMI_MAX_OPEN_SHOPS   shops kept in memory at once (default 20; each holds only its own items, the catalogue is shared)
 *
 * Shop accounts: DB_DIR/accounts.json (shops, logins, sessions); each shop's data in DB_DIR/shops/<shopId>/.
 */
'use strict';
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = process.env.PHARMI_DATA_DIR ? path.resolve(process.env.PHARMI_DATA_DIR) : path.join(ROOT, 'data');
// Tests set only PHARMI_DATA_DIR, so their database stays in their throw-away folder.
const DB_DIR = process.env.DB_DIR ? path.resolve(process.env.DB_DIR) : DATA_DIR;

module.exports = {
  ROOT,
  PORT: Number(process.env.PORT) || 3000,
  DATA_DIR,
  DB_DIR,
  DB_PATH: path.join(DB_DIR, 'db.json'),          // the single-shop database from before accounts (moved into a shop)
  BACKUP_DIR: path.join(DB_DIR, 'backups'),
  ACCOUNTS_PATH: path.join(DB_DIR, 'accounts.json'),
  SHOPS_DIR: path.join(DB_DIR, 'shops'),
  DEMO_SHOP: !/^(0|false|no|off)$/i.test(String(process.env.DEMO_SHOP || 'true').trim()),
  MAX_OPEN_SHOPS: Math.max(1, Number(process.env.PHARMI_MAX_OPEN_SHOPS) || 20),
  BACKUPS_KEPT: 7,
  PUBLIC_DIR: path.join(ROOT, 'public'),
  MAX_BODY: 100 * 1024,                 // JSON request bodies (100 KB)
  MAX_CSV: 2 * 1024 * 1024,             // purchase-list CSV uploads (2 MB)
  MAX_IMPORT: 50 * 1024 * 1024,         // "Import data" files (50 MB)
  DEFAULT_STOCK: 50,                    // starting stock when building from the catalogue
  QUIET: process.env.PHARMI_QUIET === '1'
};
