/*
 * routes/bills.js — save a sale, undo it, or turn a quick sale into a customer bill.
 *   POST   /api/bills                 all-or-nothing: every line is checked before stock is touched.
 *                                     type "quick" = a counter sale ("Kitna hua?"), cash, no customer; "bill" (default).
 *   DELETE /api/bills/:no             undo a sale from the last 30 minutes; its stock goes back into the very batches.
 *   POST   /api/bills/:no/convert     "Bill do": a quick sale becomes a customer bill (same number, stock not taken twice).
 */
'use strict';
const { store, saveNow } = require('../db/store');
const { buildBill, restoreBillStock, retakeBillStock, nextBillNo, findBill, canUndo, stockNowOf } = require('../services/bills');
const { readJson } = require('../http/body');
const { sendJson } = require('../http/router');
const { HttpError, notFound } = require('../http/validate');

const billOr404 = no => { const bill = findBill(no); if (!bill) throw notFound('bill ' + no + ' not found'); return bill; };

function register(r) {
  r.post('/api/bills', async ({ req, res }) => {
    const made = buildBill(await readJson(req), Date.now());
    const bill = { billNo: nextBillNo(), time: new Date().toISOString(), ...made };
    store.db.bills.push(bill);
    await saveNow();
    sendJson(res, 201, bill);
  });

  r.delete('/api/bills/:no', async ({ params }) => {
    const bill = billOr404(params.no);
    if (!canUndo(bill, Date.now())) throw new HttpError(409, 'only sales from the last 30 minutes can be undone');
    restoreBillStock(bill);
    store.db.bills = store.db.bills.filter(b => b !== bill);
    await saveNow();
    return { ok: true, billNo: bill.billNo, stockNow: stockNowOf(bill.lines) };
  });

  r.post('/api/bills/:no/convert', async ({ req, params }) => {
    const bill = billOr404(params.no);
    if ((bill.type || 'bill') !== 'quick') throw new HttpError(409, 'only a quick sale can be turned into a bill');
    const body = await readJson(req);
    restoreBillStock(bill);
    let made;
    try { made = buildBill({ ...body, type: 'bill' }, Date.now()); }
    catch (err) { retakeBillStock(bill); throw err; }        // nothing changes when the new bill is not valid
    const converted = { billNo: bill.billNo, time: bill.time, ...made, convertedAt: new Date().toISOString() };
    store.db.bills[store.db.bills.indexOf(bill)] = converted;
    await saveNow();
    return converted;
  });
}

module.exports = { register };
