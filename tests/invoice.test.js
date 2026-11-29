/*
 * invoice.test.js — reading a distributor's purchase invoice (Stock › Bill scan) from text fixtures:
 * a clean PDF-like table, multi-line names with free quantities, noisy OCR-like text, and pdf.js text items
 * with positions. Checks rows, expiry normalisation, supplier / invoice no. / date / total, and unclear cells.
 * Run:  node tests/invoice.test.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const P = require('../public/js/parser/index.js');

let passed = 0, failed = 0;
function test(name, fn) {
  try { const info = fn(); passed++; console.log('PASS  ' + name + (info ? '\n        ' + info : '')); }
  catch (err) { failed++; console.log('FAIL  ' + name + '\n        ' + err.message); }
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label || 'value'}: expected ${e}, got ${a}`);
}
const fixture = name => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
const brief = r => [r.name, r.pack, r.batch, r.expiry, r.qty, r.free, r.mrp, r.rate, r.gst, r.amount];

test('expiry normalisation: 03/27, 3/27, Mar-27, MAR 2027, MAR27, 03/2027, 31/03/2027, 2027-03, OCR "O3/27" → 2027-03', () => {
  ['03/27', '3/27', 'Mar-27', 'MAR 2027', 'MAR27', '03/2027', '31/03/2027', '2027-03', 'O3/27', '03-27', "Mar'27", 'March 2027']
    .forEach(s => eq(P.normalizeExpiry(s), '2027-03', s));
  eq(['Sept-28', '12.29', 'dec 2030'].map(P.normalizeExpiry), ['2028-09', '2029-12', '2030-12'], 'others');
  eq(['13/27', 'abc', '', '33.00', '2/1999'].map(P.normalizeExpiry), ['', '', '', '', ''], 'not an expiry');
});

test('clean PDF-like table: supplier, invoice no., date, 3 rows, grand total (not the sub total)', () => {
  const r = P.parseInvoice(fixture('invoice-clean.txt'));
  eq([r.supplier, r.invoiceNo, r.invoiceDate, r.billTotal], ['SHIV DISTRIBUTORS PVT LTD', 'SD/2611/045', '2026-11-12', 3998.4]);
  eq(r.rows.map(brief), [
    ['DOLO 650 TAB', "15'S", 'DL2411', '2027-08', 10, 2, 33, 24.5, 12, 274.4],
    ['PAN-D CAP', "15'S", 'PD552', '2027-09', 5, 0, 199, 145, 12, 812],
    ['TELMA 40 TAB', "15'S", 'T234', '2028-03', 20, 0, 180, 130, 12, 2912]
  ]);
  eq([r.rows.every(x => !x.unclear.length), P.totalsMatch(r.rows, r.billTotal)], [true, true], 'nothing unclear, rows add up to the bill');
});

test('multi-line names and "10+2" free quantity, HSN column skipped, Net Amount as the total', () => {
  const r = P.parseInvoice(fixture('invoice-multiline.txt'));
  eq([r.supplier, r.invoiceNo, r.invoiceDate, r.billTotal], ['MEDILINK PHARMA AGENCIES', 'ML-7781', '2026-11-05', 2789]);
  eq(r.rows.map(brief), [
    ['AUGMENTIN 625 DUO TABLETS', "10'S", 'AG625', '2028-01', 10, 2, 223.4, 165.5, 12, 1655],
    ['SHELCAL 500 CALCIUM + VITAMIN D3 TAB', '', 'SC500', '2027-11', 6, 0, 120, 86, 12, 516],
    ['OMEZ 20 CAPSULES', '', 'OM2020', '2029-04', 15, 0, 58, 41.2, 12, 618]
  ]);
  eq(P.totalsMatch(r.rows, r.billTotal), true, 'totals');
});

test('noisy OCR-like text: "lnvoice", "|" borders, O for 0, l for 1, blank Free cells', () => {
  const r = P.parseInvoice(fixture('invoice-ocr.txt'));
  eq([r.supplier, r.invoiceNo, r.invoiceDate, r.billTotal], ['CITY DRUG HOUSE', 'CDH-1192', '2026-10-28', 2738.2]);
  eq(r.rows.map(brief), [
    ['Azithral 500 Tab', "5'S", 'AZ5501', '2027-09', 10, 0, 119, 88.5, 12, 885],
    ['Montair LC Tab', "10'S", 'ML7712', '2028-03', 5, 1, 245, 181.2, 12, 906],
    ['Pan 40 Tab', "15'S", 'P1182', '2027-01', 8, 0, 160, 118.4, 12, 947.2]
  ]);
  eq(P.totalsMatch(r.rows, r.billTotal), true, 'totals');
});

test('pdf.js text items with positions: columns from the header, a blank Free cell, numeric batch codes', () => {
  // x of each header word; numbers are right-aligned under their header like on a real PDF
  const X = { sno: 30, product: 60, batch: 250, exp: 320, qty: 380, free: 420, mrp: 470, rate: 530, gst: 590, amount: 640 };
  const item = (str, x, y) => ({ str, transform: [9, 0, 0, 9, x, y], width: str.length * 5 });
  const items = [
    item('KRISHNA MEDICAL AGENCIES', 40, 800), item('Invoice No:', 40, 780), item('KMA-0042', 100, 780), item('Date:', 400, 780), item('03-11-2026', 430, 780),
    item('S.No', X.sno, 740), item('Product', X.product, 740), item('Batch', X.batch, 740), item('Exp', X.exp, 740), item('Qty', X.qty, 740),
    item('Free', X.free, 740), item('MRP', X.mrp, 740), item('Rate', X.rate, 740), item('GST', X.gst, 740), item('Amount', X.amount, 740),
    item('1', X.sno, 720), item('ECOSPRIN 75 TAB', X.product, 720), item('240511', X.batch, 720), item('05/28', X.exp, 720), item('30', X.qty + 4, 720),
    item('4.50', X.mrp, 720), item('3.10', X.rate, 720), item('12', X.gst, 720), item('93.00', X.amount, 720),
    item('2', X.sno, 705), item('THYRONORM 50 MCG', X.product, 705), item('88120', X.batch, 705), item('Jun-27', X.exp, 705), item('4', X.qty + 6, 705),
    item('1', X.free + 6, 705), item('176.00', X.mrp, 705), item('128.00', X.rate, 705), item('5', X.gst + 4, 705), item('512.00', X.amount, 705),
    item('Grand Total', 400, 680), item('605.00', X.amount, 680)
  ];
  const r = P.parseInvoice(P.linesFromPdfItems(items));
  eq([r.supplier, r.invoiceNo, r.invoiceDate, r.billTotal], ['KRISHNA MEDICAL AGENCIES', 'KMA-0042', '2026-11-03', 605]);
  eq(r.rows.map(x => [x.name, x.batch, x.expiry, x.qty, x.free, x.mrp, x.rate, x.gst, x.amount]), [
    ['ECOSPRIN 75 TAB', '240511', '2028-05', 30, 0, 4.5, 3.1, 12, 93],
    ['THYRONORM 50 MCG', '88120', '2027-06', 4, 1, 176, 128, 5, 512]
  ]);
});

test('unclear cells are marked for review: no expiry, rate above MRP, an odd GST, qty × rate ≠ amount', () => {
  const r = P.parseInvoice(['Product Batch Exp Qty MRP Rate GST Amount',
    'DIGENE GEL 200ML DG200 ?? 3 140.00 98.00 12 294.00',
    'VOLINI SPRAY VS11 08/28 2 120.00 180.00 7 999.00'].join('\n'));
  eq(r.rows.length, 2, 'rows');
  eq(r.rows[0].unclear.includes('expiry'), true, 'missing expiry');
  eq(['rate', 'mrp', 'gst', 'amount'].every(k => r.rows[1].unclear.includes(k)), true, 'second row: ' + r.rows[1].unclear.join(','));
});

test('review voice edits: "teesri row expiry March 2028", "row 5 hatao", "row 4 free 2", "pehli row gst 12"', () => {
  eq(P.detectSheetCommand('teesri row expiry March 2028'), { type: 'edit', row: 3, fields: { expiry: '2028-03' } });
  eq(P.detectSheetCommand('row 5 hatao'), { type: 'removeRow', row: 5 });
  eq(P.detectSheetCommand('paanchvi row hatao'), { type: 'removeRow', row: 5 });
  eq(P.detectSheetCommand('row 4 free 2'), { type: 'edit', row: 4, fields: { free: 2 } });
  eq(P.detectSheetCommand('pehli row gst 12'), { type: 'edit', row: 1, fields: { gst: 12 } });
  eq(P.routeCommand('purchase bill scan karo').action, 'scanBill');
  eq(P.routeCommand('bill ki photo lo').action, 'scanBill');
});

console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
process.exit(failed ? 1 : 0);
