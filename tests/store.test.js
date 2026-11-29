/*
 * store.test.js — db.json schema versions: older files are upgraded by the migrations, newer ones refused.
 * Run:  node tests/store.test.js   (no server, no files written)
 */
'use strict';
const { migrate, SCHEMA_VERSION, DEFAULT_SETTINGS } = require('../src/db/store.js');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('PASS  ' + name); } catch (err) { failed++; console.log('FAIL  ' + name + '\n        ' + err.message); }
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label || 'value'}: expected ${e}, got ${a}`);
}

test('a db.json from before versioning (DawaBol era) is upgraded to the current schema', () => {
  const old = { stock: [{ id: 'M1', brand: 'Dolo', strength: '650', price: 33, stock: 5 }], bills: [{ billNo: 1001, lines: [], total: 33 }] };
  eq(migrate(old), [1, 2], 'steps');
  eq(old.schemaVersion, SCHEMA_VERSION, 'version');
  eq([old.purchases, old.sheets, old.reorder, old.priceChanges, old.aliases], [[], [], [], [], {}], 'collections added');
  eq(old.settings, DEFAULT_SETTINGS, 'settings filled in');
  eq([old.stock[0].name, old.stock[0].pack, old.stock[0].gstRate], ['Dolo 650', 'pack', null], 'stock in the full shape');
  eq([old.bills[0].type, old.bills[0].paymentMode], ['bill', 'cash'], 'old bills are cash bills');
});

test('a current file needs no steps; quick sales stay quick', () => {
  const db = { schemaVersion: SCHEMA_VERSION, stock: [{ id: 'M1', brand: 'Dolo', price: 33 }], bills: [{ type: 'quick', paymentMode: 'cash', lines: [] }],
    purchases: [], sheets: [], reorder: [], priceChanges: [], aliases: {}, settings: DEFAULT_SETTINGS };
  eq(migrate(db), [], 'steps');
  eq(db.bills[0].type, 'quick');
});

test('a file from a newer Pharmi, or one without stock, is refused', () => {
  let msg = '';
  try { migrate({ schemaVersion: SCHEMA_VERSION + 1, stock: [{ id: 'x' }] }); } catch (e) { msg = e.message; }
  eq(/newer/.test(msg), true, 'newer');
  msg = '';
  try { migrate({ stock: [] }); } catch (e) { msg = e.message; }
  eq(/no stock/.test(msg), true, 'empty');
});

console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
process.exit(failed ? 1 : 0);
