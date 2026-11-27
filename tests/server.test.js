/*
 * server.test.js — checks the bill maths, udhaar and settings through the real HTTP API.
 * Run:  node tests/server.test.js
 * Starts server.js on a free port with a throw-away copy of data/stock.demo.json
 * (DAWABOL_DATA_DIR), so the shop's real data/db.json is never touched.
 * Prints PASS/FAIL for each test and a final count; exits with code 1 if anything fails.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://localhost:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dawabol-test-'));
fs.copyFileSync(path.join(ROOT, 'data', 'stock.demo.json'), path.join(tmp, 'stock.demo.json'));

let passed = 0, failed = 0;
const results = [];

// Run one named check (async). It throws with the reason on failure.
async function test(name, fn) {
  try { const info = await fn(); passed++; console.log('PASS  ' + name + (info ? '\n        ' + info : '')); }
  catch (err) { failed++; console.log('FAIL  ' + name + '\n        ' + err.message); }
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label || 'value'}: expected ${e}, got ${a}`);
}
const call = async (method, p, body) => {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, data: await r.json() };
};

const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
  env: { ...process.env, PORT: String(PORT), DAWABOL_DATA_DIR: tmp }, stdio: ['ignore', 'ignore', 'inherit']
});

(async () => {
  for (let i = 0; i < 100; i++) { try { await fetch(BASE + '/api/health'); break; } catch { await new Promise(r => setTimeout(r, 100)); } }

  // Demo stock: M001 Dolo 650 (₹33, strip of 15), M006 Telma 40 (₹180, Rx). Default GST is 5%.
  await test('GST bill: Dolo ×2 at 5% + Telma ×1 at 12%, 10% discount', async () => {
    eq((await call('PATCH', '/api/stock/M006', { gstRate: 12 })).status, 200, 'PATCH gstRate');
    const r = await call('POST', '/api/bills', {
      lines: [{ id: 'M001', qty: 2 }, { id: 'M006', qty: 1 }], discount: { type: 'percent', value: 10 }, doctor: 'Dr. Mehta'
    });
    eq(r.status, 201, 'status');
    const b = r.data;
    // 66 + 180 = 246; 10% = 24.60 shared 6.60 / 18.00; Dolo net 59.40 -> taxable 56.57, GST 2.83 (1.42 + 1.41);
    // Telma net 162.00 -> taxable 144.64, GST 17.36 (8.68 + 8.68); total 221.40 -> 221 (round off -0.40).
    eq([b.subtotal, b.discountAmount, b.taxable, b.cgst, b.sgst, b.roundOff, b.total], [246, 24.6, 201.21, 10.1, 10.09, -0.4, 221], 'totals');
    eq(b.lines.map(l => [l.gstRate, l.net, l.taxable, l.cgst, l.sgst]), [[5, 59.4, 56.57, 1.42, 1.41], [12, 162, 144.64, 8.68, 8.68]], 'lines');
    const parts = Math.round((b.taxable + b.cgst + b.sgst) * 100) / 100;
    eq(parts, Math.round((b.subtotal - b.discountAmount) * 100) / 100, 'taxable + CGST + SGST = total before round off');
    eq(b.doctor, 'Dr. Mehta', 'doctor');
    return `subtotal ₹${b.subtotal}, discount ₹${b.discountAmount}, taxable ₹${b.taxable} + CGST ₹${b.cgst} + SGST ₹${b.sgst} = ₹${parts}; round off ${b.roundOff}; total ₹${b.total}`;
  });

  await test('server ignores totals sent by the browser', async () => {
    const r = await call('POST', '/api/bills', {
      lines: [{ id: 'M001', qty: 1, amount: 1, price: 1 }], total: 1, subtotal: 1, cgst: 0, sgst: 0, taxable: 1
    });
    eq(r.status, 201, 'status');
    eq([r.data.lines[0].price, r.data.lines[0].amount, r.data.subtotal, r.data.total], [33, 33, 33, 33], 'real prices');
    return `sent total 1, stored total ₹${r.data.total}`;
  });

  await test('udhaar: two bills for Sharma ji add up; cash and other people do not count', async () => {
    const a = await call('POST', '/api/bills', { lines: [{ id: 'M001', qty: 1 }], customer: 'Sharma ji', paymentMode: 'udhaar' });
    const b = await call('POST', '/api/bills', { lines: [{ id: 'M006', qty: 1 }], customer: 'Sharmaji', paymentMode: 'udhaar' });
    await call('POST', '/api/bills', { lines: [{ id: 'M002', qty: 1 }], customer: 'Sharma ji', paymentMode: 'cash' });
    await call('POST', '/api/bills', { lines: [{ id: 'M002', qty: 1 }], customer: 'Varma ji', paymentMode: 'udhaar' });
    const u = await call('GET', '/api/udhaar?name=' + encodeURIComponent('sharma'));
    eq([a.status, b.status], [201, 201], 'saved');
    eq(u.data.count, 2, 'udhaar bills');
    eq(u.data.total, a.data.total + b.data.total, 'total');
    return `₹${a.data.total} + ₹${b.data.total} = ₹${u.data.total} (${u.data.count} bills)`;
  });

  await test('udhaar without a customer -> 400; bad payment mode -> 400', async () => {
    eq((await call('POST', '/api/bills', { lines: [{ id: 'M001', qty: 1 }], paymentMode: 'udhaar' })).status, 400, 'no name');
    eq((await call('POST', '/api/bills', { lines: [{ id: 'M001', qty: 1 }], paymentMode: 'cheque' })).status, 400, 'cheque');
  });

  await test('discount limits: 31% -> 400, flat more than the bill -> 400', async () => {
    eq((await call('POST', '/api/bills', { lines: [{ id: 'M001', qty: 1 }], discount: { type: 'percent', value: 31 } })).status, 400, '31%');
    eq((await call('POST', '/api/bills', { lines: [{ id: 'M001', qty: 1 }], discount: { type: 'flat', value: 34 } })).status, 400, '₹34 on ₹33');
    const ok = await call('POST', '/api/bills', { lines: [{ id: 'M001', qty: 1 }], discount: { type: 'flat', value: 3 } });
    eq([ok.status, ok.data.total], [201, 30], 'flat ₹3');
  });

  await test('dosage is cleaned and stored per line', async () => {
    const r = await call('POST', '/api/bills', { lines: [{ id: 'M001', qty: 1, dosage: { morning: 1, afternoon: 1, night: 1, food: 'after', days: 5, junk: 'x' } }] });
    eq(r.data.lines[0].dosage, { morning: 1, afternoon: 1, night: 1, food: 'after', days: 5, note: '' }, 'dosage');
  });

  await test('PUT /api/settings validation', async () => {
    eq((await call('PUT', '/api/settings', { gstin: '07ABCDE1234F1Z' })).status, 400, 'GSTIN 14 chars');
    eq((await call('PUT', '/api/settings', { upiId: 'shopokaxis' })).status, 400, 'UPI without @');
    eq((await call('PUT', '/api/settings', { shopName: 'x'.repeat(61) })).status, 400, 'shop name 61 chars');
    eq((await call('PUT', '/api/settings', { defaultGstRate: 7 })).status, 400, 'GST 7%');
    eq((await call('PUT', '/api/settings', { paper: 'A4' })).status, 400, 'paper A4');
    const good = await call('PUT', '/api/settings', { shopName: 'Gupta Medical Store', gstin: '07abcde1234f1z5', upiId: 'gupta@okaxis', paper: '80mm' });
    eq(good.status, 200, 'valid');
    eq([good.data.gstin, good.data.upiId, good.data.paper], ['07ABCDE1234F1Z5', 'gupta@okaxis', '80mm'], 'saved');
    eq((await call('GET', '/api/settings')).data.shopName, 'Gupta Medical Store', 'read back');
  });

  await test('reset keeps shop settings but clears bills', async () => {
    await call('POST', '/api/reset', {});
    eq((await call('GET', '/api/settings')).data.shopName, 'Gupta Medical Store', 'settings kept');
    eq((await call('GET', '/api/bills/today')).data.count, 0, 'bills cleared');
  });

  server.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
  process.exit(failed ? 1 : 0);
})().catch(err => { console.error(err); server.kill(); process.exit(1); });
