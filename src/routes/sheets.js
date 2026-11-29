/*
 * routes/sheets.js — voice sheets: save (autosave), list, read, delete, Excel / CSV download, add to stock.
 */
'use strict';
const { store, saveNow, scheduleSave } = require('../db/store');
const { saveSheet, recentSheets, sheetFileName, sheetXlsx, sheetCsv, sheetToStock } = require('../services/sheets');
const { readJson } = require('../http/body');
const { sendJson, sendFile } = require('../http/router');
const { HttpError, notFound } = require('../http/validate');

const sheetOr404 = id => { const s = store.db.sheets.find(x => x.id === id); if (!s) throw notFound(`sheet ${id} not found`); return s; };

function register(r) {
  // POST /api/sheets (with id = update) — written shortly after, not on every keystroke
  r.post('/api/sheets', async ({ req }) => {
    const sheet = saveSheet(await readJson(req));
    scheduleSave();
    return sheet;
  });
  r.get('/api/sheets', () => ({ sheets: recentSheets() }));
  r.get('/api/sheets/:id', ({ params }) => sheetOr404(params.id));
  r.delete('/api/sheets/:id', async ({ params }) => {
    const sheet = sheetOr404(params.id);
    store.db.sheets = store.db.sheets.filter(x => x !== sheet);
    await saveNow();
    return { ok: true };
  });
  r.get('/api/sheets/:id/export.xlsx', ({ params, res }) => {
    const sheet = sheetOr404(params.id);
    sendFile(res, sheetXlsx(sheet), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', sheetFileName(sheet, 'xlsx'));
  });
  r.get('/api/sheets/:id/export.csv', ({ params, res }) => {
    const sheet = sheetOr404(params.id);
    sendFile(res, sheetCsv(sheet), 'text/csv; charset=utf-8', sheetFileName(sheet, 'csv'));
  });
  r.post('/api/sheets/:id/stock-in', async ({ params, res }) => {
    const sheet = sheetOr404(params.id);
    if (sheet.addedToStock) throw new HttpError(409, 'this sheet was already added to stock');
    const result = sheetToStock(sheet);
    await saveNow();
    sendJson(res, 201, result);
  });
}

module.exports = { register };
