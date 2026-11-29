/*
 * routes/export.js — Settings → "Export all data" (one JSON file) / "Import data", the daily sales CSV,
 * and the list of automatic backups.
 */
'use strict';
const { listBackups } = require('../db/store');
const { exportAll, importAll, salesCsv } = require('../services/transfer');
const { readJson } = require('../http/body');
const { sendFile } = require('../http/router');
const { bad } = require('../http/validate');
const { MAX_IMPORT } = require('../config');

function register(r) {
  // GET /api/export — every bill, purchase, setting and changed stock item as Pharmi_data_<date>.json
  r.get('/api/export', ({ res }) => {
    const file = Buffer.from(JSON.stringify(exportAll()), 'utf8');
    sendFile(res, file, 'application/json; charset=utf-8', `Pharmi_data_${new Date().toISOString().slice(0, 10)}.json`);
  });

  // POST /api/import — replace everything with an export file (the current data is backed up first)
  r.post('/api/import', async ({ req }) => ({ ok: true, ...(await importAll(await readJson(req, MAX_IMPORT))) }));

  // GET /api/export/sales.csv?date=2026-11-29 — one day's sales (default today) for the accountant
  r.get('/api/export/sales.csv', ({ query, res }) => {
    const date = query.get('date');
    let key = null;
    if (date) {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
      if (!m) throw bad('date must look like 2026-11-29');
      key = `${+m[1]}-${+m[2]}-${+m[3]}`;
    }
    const out = salesCsv(key);
    sendFile(res, out.file, 'text/csv; charset=utf-8', out.name);
  });

  // GET /api/backups — the automatic daily backups kept in DB_DIR/backups (newest last)
  r.get('/api/backups', () => ({ backups: listBackups() }));
}

module.exports = { register };
