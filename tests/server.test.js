/*
 * server.test.js — checks the bill maths, udhaar and settings through the real HTTP API.
 * Run:  node tests/server.test.js
 * Starts server.js on a free port with a throw-away copy of data/stock.demo.json
 * (PHARMI_DATA_DIR), so the shop's real data/db.json is never touched.
 * Prints PASS/FAIL for each test and a final count; exits with code 1 if anything fails.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { crc32 } = require('../src/services/xlsx.js');

const ROOT = path.join(__dirname, '..');
const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://localhost:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pharmi-test-'));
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
// Every call is made as one signed-in test shop (signed up below); fetchAs() adds its session cookie.
let cookie = '';
const fetchAs = (url, opts) => fetch(url, { ...(opts || {}), headers: { ...((opts && opts.headers) || {}), Cookie: cookie } });
const call = async (method, p, body) => {
  const r = await fetchAs(BASE + p, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, data: await r.json() };
};

const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
  env: { ...process.env, PORT: String(PORT), PHARMI_DATA_DIR: tmp, PHARMI_QUIET: '1' }, stdio: ['ignore', 'ignore', 'inherit']
});

(async () => {
  for (let i = 0; i < 100; i++) { try { await fetch(BASE + '/api/health'); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
  const signup = await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ shopName: 'Test shop', username: 'server-test', password: 'secret123' }) });
  cookie = (signup.headers.get('set-cookie') || '').split(';')[0];
  if (signup.status !== 201 || !cookie) { console.log('FAIL  could not sign up the test shop: ' + signup.status); process.exit(1); }
  // A new shop starts with no shop name on the bill (as a fresh install did), so the settings tests read the same.
  await call('PUT', '/api/settings', { shopName: '' });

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

  await test('GET /api/company: a company\'s medicines in stock; maker is required', async () => {
    const add = await call('POST', '/api/items', { brand: 'Azee', strength: '500', price: 132, stock: 7, maker: 'Cipla Ltd' });
    eq(add.status, 201, 'add a Cipla item');
    const r = await call('GET', '/api/company?maker=cipla&limit=20');
    eq(r.status, 200, 'status');
    eq(r.data.items.map(i => i.brand), ['Azee'], 'items');
    eq([r.data.total, r.data.inStock], [1, 1], 'counts');
    eq((await call('GET', '/api/company')).status, 400, 'no maker');
    const salt = await call('GET', '/api/salt?q=paracetamol&maker=cipla');
    eq([salt.status, salt.data.items.length], [200, 0], 'salt filtered by maker');
  });

  // Expiry months relative to today, so these tests keep working: "this month" expires within 30 days.
  const month = add => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + add); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
  const OLD = month(-3), SOON = month(0), LATE = month(12);
  const avail = async items => (await call('POST', '/api/check-availability', { items })).data.results;

  let fefoId = null;
  await test('availability: three batches in FEFO order (expired first, flagged), give = first non-expired, low stock', async () => {
    const made = await call('POST', '/api/items', { brand: 'Fefotest', strength: '10', form: 'tablet', price: 50, stock: 0 });
    eq(made.status, 201, 'new item');
    fefoId = made.data.id;
    const sin = await call('POST', '/api/stock-in', { lines: [
      { id: fefoId, qty: 5, batch: 'LATE1', expiry: LATE }, { id: fefoId, qty: 3, batch: 'SOON1', expiry: SOON },
      { id: fefoId, qty: 2, batch: 'OLD1', expiry: OLD }] });
    eq(sin.status, 201, 'stock-in');
    const [r] = await avail([{ id: fefoId }]);
    const a = r.availability;
    eq(a.batches.map(b => [b.batch, b.qty, b.status]), [['OLD1', 2, 'expired'], ['SOON1', 3, 'soon'], ['LATE1', 5, 'ok']], 'FEFO order + status');
    eq([a.totalStock, a.sellable, a.status], [10, 8, 'low'], 'expired stock is not sellable; 8 < 10 is low');
    eq([a.give.batch, a.give.status], ['SOON1', 'soon'], 'give the first-expiring good batch');
    eq(a.alternatives, [], 'no alternatives while it can be given');
  });

  await test('billing takes the first-expiring non-expired batch first (FEFO), never the expired one', async () => {
    const bill = await call('POST', '/api/bills', { lines: [{ id: fefoId, qty: 4 }] });
    eq(bill.status, 201, 'bill');
    eq(bill.data.lines[0].batches.map(b => [b.batch, b.qty]), [['SOON1', 3], ['LATE1', 1]], 'batches used');
    eq(bill.data.lines[0].batch, 'SOON1 + LATE1', 'batch on the bill line');
    const item = (await call('GET', '/api/stock/' + fefoId)).data;
    eq(item.batches.find(b => b.batch === 'SOON1'), undefined, 'SOON1 used up');
    eq(item.batches.find(b => b.batch === 'LATE1').qty, 4, 'LATE1 left');
    eq(item.batches.find(b => b.batch === 'OLD1').qty, 2, 'expired batch untouched');
    eq(item.stock, 6, 'stock = sum of batches');
  });

  await test('expired-only stock: status "expired", no batch to give, billing refused (409)', async () => {
    eq((await call('POST', '/api/bills', { lines: [{ id: fefoId, qty: 4 }] })).status, 201, 'sell the last good strips');
    const [r] = await avail([{ id: fefoId }]);
    eq([r.availability.status, r.availability.give, r.availability.sellable, r.availability.totalStock], ['expired', null, 0, 2]);
    const refused = await call('POST', '/api/bills', { lines: [{ id: fefoId, qty: 1 }] });
    eq(refused.status, 409, 'expired stock is never sold');
    eq(/expired/i.test(refused.data.error), true, 'says why');
  });

  await test('out of stock: same-salt alternatives that are in stock (expired ones never suggested), cheapest first', async () => {
    eq((await call('PATCH', '/api/stock/M003', { stock: 0 })).status, 200, 'Calpol 500 sold out');
    const [r] = await avail([{ spokenName: 'calpol', strength: '500' }]);
    eq([r.status, r.availability.name, r.availability.status], ['ok', 'Calpol 500', 'out']);
    const alts = r.availability.alternatives;
    eq(alts.some(x => x.id === 'M001'), true, 'Dolo 650 (paracetamol) offered');
    eq(alts.some(x => x.id === 'M002'), false, 'Crocin (only expired stock) not offered');
    eq(alts.every(x => x.sameSalt === true && x.stock > 0), true, 'labelled same salt, in stock');
    eq(alts.length <= 3, true, 'at most 3');
  });

  await test('in stock by name: "telma 40" -> in stock with its batch; unknown name -> notfound', async () => {
    const [t, x] = await avail([{ spokenName: 'telma', strength: '40', qty: 2 }, { spokenName: 'qwzxv' }]);
    eq([t.status, t.availability.status, t.availability.give.batch, t.input.qty], ['ok', 'in', 'T234', 2]);
    eq(x.status, 'notfound');
    eq((await call('POST', '/api/check-availability', { items: [] })).status, 400, 'empty list');
  });

  await test('to-order list: add, list, clear', async () => {
    eq((await call('POST', '/api/reorder', { items: [{ name: 'Montair LC', id: 'M014', qty: 2, customer: 'Sharma ji' }] })).status, 201);
    const list = (await call('GET', '/api/reorder')).data.items;
    eq([list[0].name, list[0].qty, list[0].customer], ['Montair LC', 2, 'Sharma ji']);
    await call('DELETE', '/api/reorder');
    eq((await call('GET', '/api/reorder')).data.items.length, 0, 'cleared');
  });

  // ---- voice sheets ----
  const sheetBody = { title: 'Purchase Test', supplier: 'Gupta Distributors', rows: [
    { name: 'Telma 40', itemId: 'M006', company: 'Glenmark', batch: 't999', expiry: LATE, qty: 20, unit: 'pack', unitWord: 'patte', mrp: 180, rate: 120 },
    { name: 'Newmed 25', strength: '25', isNew: true, company: 'Acme & Sons', batch: 'N1', expiry: LATE, qty: 5, unit: 'pack', unitWord: 'box', mrp: 99, rate: 60.5 }
  ] };
  let sheetId = null;
  await test('POST /api/sheets saves; GET returns it; it appears in the list', async () => {
    const r = await call('POST', '/api/sheets', sheetBody);
    eq(r.status, 200, 'saved');
    sheetId = r.data.id;
    eq([r.data.rows.length, r.data.rows[0].batch, r.data.addedToStock], [2, 'T999', null]);
    eq((await call('GET', '/api/sheets/' + sheetId)).data.title, 'Purchase Test');
    eq((await call('GET', '/api/sheets')).data.sheets[0].total, 2702.5, 'total amount 20×120 + 5×60.5');
    eq((await call('POST', '/api/sheets', { rows: [{ expiry: 'March' }] })).status, 400, 'bad expiry refused');
  });

  // Read a ZIP: every local header, the central directory and the end record; inflate and CRC-check each file.
  function readZip(buf) {
    const eocd = buf.length - 22;
    if (buf.readUInt32LE(eocd) !== 0x06054b50) throw new Error('no end-of-central-directory record');
    const count = buf.readUInt16LE(eocd + 10), cdSize = buf.readUInt32LE(eocd + 12), cdStart = buf.readUInt32LE(eocd + 16);
    if (cdStart + cdSize !== eocd) throw new Error('central directory size/offset do not add up');
    const files = {};
    let at = cdStart;
    for (let i = 0; i < count; i++) {
      if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('bad central directory entry ' + i);
      const method = buf.readUInt16LE(at + 10), crc = buf.readUInt32LE(at + 16), csize = buf.readUInt32LE(at + 20);
      const size = buf.readUInt32LE(at + 24), nlen = buf.readUInt16LE(at + 28), xlen = buf.readUInt16LE(at + 30), clen = buf.readUInt16LE(at + 32);
      const local = buf.readUInt32LE(at + 42);
      const name = buf.toString('utf8', at + 46, at + 46 + nlen);
      if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error('bad local file header for ' + name);
      if (buf.toString('utf8', local + 30, local + 30 + buf.readUInt16LE(local + 26)) !== name) throw new Error('local name differs: ' + name);
      const dataAt = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const raw = buf.subarray(dataAt, dataAt + csize);
      const data = method === 8 ? zlib.inflateRawSync(raw) : raw;
      if (data.length !== size) throw new Error('size differs for ' + name);
      if (crc32(data) !== crc) throw new Error('CRC differs for ' + name);
      files[name] = data.toString('utf8');
      at += 46 + nlen + xlen + clen;
    }
    return files;
  }
  // Well-formed XML: one root, every tag closed in order, attributes quoted, entities known.
  function checkXml(xml, name) {
    const body = xml.replace(/^<\?xml[^?]*\?>\s*/, '');
    const stack = [];
    const tag = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>|<|&(?!(?:amp|lt|gt|quot|apos);)/g;
    let m, roots = 0;
    while ((m = tag.exec(body))) {
      if (m[0] === '<' || m[0] === '&') throw new Error(`${name}: stray "${m[0]}" at ${m.index}`);
      if (m[1]) { if (stack.pop() !== m[2]) throw new Error(`${name}: </${m[2]}> closes the wrong tag`); }
      else if (!m[4]) { if (!stack.length) roots++; stack.push(m[2]); }
      else if (!stack.length) roots++;
    }
    if (stack.length) throw new Error(`${name}: <${stack.pop()}> is never closed`);
    if (roots !== 1) throw new Error(`${name}: ${roots} root elements`);
  }

  await test('GET export.xlsx: a valid ZIP with the OOXML parts, well-formed XML, rows, numbers as numbers', async () => {
    const r = await fetchAs(BASE + `/api/sheets/${sheetId}/export.xlsx`);
    eq(r.status, 200, 'status');
    eq(r.headers.get('content-type'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'type');
    eq(/filename="Pharmi_Purchase_Test_\d{4}-\d{2}-\d{2}\.xlsx"/.test(r.headers.get('content-disposition')), true, 'file name');
    const buf = Buffer.from(await r.arrayBuffer());
    eq(buf.readUInt32LE(0), 0x04034b50, 'starts with a local file header');
    const files = readZip(buf);
    eq(Object.keys(files).sort(), ['[Content_Types].xml', '_rels/.rels', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml']);
    Object.entries(files).forEach(([name, xml]) => checkXml(xml, name));
    const sheet = files['xl/worksheets/sheet1.xml'];
    ['Medicine', 'Telma 40', 'Newmed 25 (new)', 'Acme &amp; Sons', 'T999'].forEach(x => eq(sheet.includes(x), true, x));
    eq(/<c r="F2"[^>]*><v>20<\/v><\/c>/.test(sheet), true, 'qty is a number cell');
    eq(/<c r="J2"[^>]*><v>2400<\/v><\/c>/.test(sheet), true, 'amount 20 × 120');
    eq(/<c r="A1"[^>]*s="1"/.test(sheet), true, 'header is bold');
    eq(files['xl/styles.xml'].includes('<b/>'), true, 'bold font');
    return `${buf.length} bytes, ${Object.keys(files).length} parts`;
  });

  await test('GET export.csv: UTF-8 BOM, header, rows, totals', async () => {
    const r = await fetchAs(BASE + `/api/sheets/${sheetId}/export.csv`);
    const buf = Buffer.from(await r.arrayBuffer());
    eq([...buf.subarray(0, 3)], [0xEF, 0xBB, 0xBF], 'BOM');
    const lines = buf.toString('utf8').slice(1).split('\r\n');
    eq(lines[1], '#,Medicine,Company,Batch,Expiry,Qty,Unit,MRP,Rate,Amount', 'header');
    eq(lines[2].startsWith('1,Telma 40,Glenmark,T999,'), true, 'row 1');
    eq(lines[2].endsWith(',20,patte,180,120,2400'), true, 'row 1 numbers');
    eq(lines[4], ',Total,,,,25,,,,2702.5', 'totals');
  });

  await test('"Add to stock": stock goes up, the batch and expiry are recorded, a new item is created; twice is refused', async () => {
    const before = (await call('GET', '/api/stock/M006')).data.stock;
    const r = await call('POST', `/api/sheets/${sheetId}/stock-in`, {});
    eq(r.status, 201, 'added');
    eq(r.data.created.map(x => x.name), ['Newmed 25'], 'new item created');
    const telma = (await call('GET', '/api/stock/M006')).data;
    eq(telma.stock, before + 20, 'Telma stock +20');
    eq(telma.batches.some(b => b.batch === 'T999' && b.expiry === LATE && b.qty === 20), true, 'batch T999 with its expiry');
    const fresh = (await call('GET', '/api/stock/' + r.data.created[0].id)).data;
    eq([fresh.stock, fresh.price, fresh.expiry, fresh.maker], [5, 99, LATE, 'Acme & Sons'], 'new item stock, MRP, expiry, company');
    eq(r.data.sheet.addedToStock.purchaseNo, r.data.purchase.purchaseNo, 'marked added');
    eq((await call('POST', `/api/sheets/${sheetId}/stock-in`, {})).status, 409, 'second time refused');
    eq((await call('POST', '/api/sheets', { ...sheetBody, id: sheetId })).status, 409, 'cannot be edited afterwards');
    eq((await call('GET', '/api/stock/M006')).data.stock, before + 20, 'stock not added twice');
    const exp = (await call('GET', '/api/expiring?days=100000&limit=200')).data.items;
    eq(exp.some(x => x.id === 'M006' && x.batch === 'T999'), true, 'feeds the expiry list');
  });

  await test('"Add to stock" checks every row first: a row without quantity is refused and nothing changes', async () => {
    const bad = await call('POST', '/api/sheets', { title: 'Bad', rows: [{ name: 'Telma 40', itemId: 'M006', qty: 3 }, { name: 'Dolo 650', itemId: 'M001' }] });
    const before = (await call('GET', '/api/stock/M006')).data.stock;
    const r = await call('POST', `/api/sheets/${bad.data.id}/stock-in`, {});
    eq([r.status, /row 2/.test(r.data.error)], [400, true]);
    eq((await call('GET', '/api/stock/M006')).data.stock, before, 'unchanged');
    eq((await call('DELETE', `/api/sheets/${bad.data.id}`)).status, 200, 'deleted');
  });

  // ---- "Kitna hua?" quick sales ----
  const stockOf = async id => (await call('GET', '/api/stock/' + id)).data.stock;
  await test('quick sale: saved as type "quick", cash, no customer; stock goes down', async () => {
    const before = await stockOf('M017');
    const r = await call('POST', '/api/bills', { type: 'quick', lines: [{ id: 'M017', qty: 2 }], customer: 'ignored', paymentMode: 'udhaar' });
    eq(r.status, 201, 'saved');
    eq([r.data.type, r.data.paymentMode, r.data.customer, r.data.total], ['quick', 'cash', '', 60]);
    eq(await stockOf('M017'), before - 2, 'stock -2');
  });

  await test('Undo: the quick sale is deleted and its stock goes back into the same batch', async () => {
    const before = await stockOf('M018');
    const batchBefore = (await call('GET', '/api/stock/M018')).data.batch;
    const sale = (await call('POST', '/api/bills', { type: 'quick', lines: [{ id: 'M018', qty: 3 }] })).data;
    eq(await stockOf('M018'), before - 3, 'sold');
    const undo = await call('DELETE', '/api/bills/' + sale.billNo);
    eq([undo.status, undo.data.stockNow.M018], [200, before], 'undone');
    const item = (await call('GET', '/api/stock/M018')).data;
    eq([item.stock, item.batch], [before, batchBefore], 'stock and batch restored');
    eq((await call('GET', '/api/bills/today')).data.bills.some(b => b.billNo === sale.billNo), false, 'sale gone');
    eq((await call('DELETE', '/api/bills/' + sale.billNo)).status, 404, 'cannot undo twice');
  });

  await test('"Bill do": a quick sale becomes a customer bill (same number) without taking stock twice', async () => {
    const before = await stockOf('M027');
    const sale = (await call('POST', '/api/bills', { type: 'quick', lines: [{ id: 'M027', qty: 1 }] })).data;
    eq(await stockOf('M027'), before - 1, 'quick sale');
    const conv = await call('POST', '/api/bills/' + sale.billNo + '/convert',
      { lines: [{ id: 'M027', qty: 1 }], customer: 'Sharma ji', paymentMode: 'upi', doctor: 'Dr. Mehta' });
    eq(conv.status, 200, 'converted');
    eq([conv.data.billNo, conv.data.type, conv.data.customer, conv.data.paymentMode, conv.data.time], [sale.billNo, 'bill', 'Sharma ji', 'upi', sale.time]);
    eq(await stockOf('M027'), before - 1, 'stock reduced once only');
    const more = await call('POST', '/api/bills/' + sale.billNo + '/convert', { lines: [{ id: 'M027', qty: 2 }] });
    eq(more.status, 409, 'a bill is not converted again');
    eq((await call('GET', '/api/bills/today')).data.bills.filter(b => b.billNo === sale.billNo).length, 1, 'one record');
  });

  await test('"Bill do" with changed lines takes only the difference; an invalid conversion changes nothing', async () => {
    const before = await stockOf('M028');
    const sale = (await call('POST', '/api/bills', { type: 'quick', lines: [{ id: 'M028', qty: 1 }] })).data;
    const bad = await call('POST', '/api/bills/' + sale.billNo + '/convert', { lines: [{ id: 'M028', qty: 9999 }] });
    eq(bad.status, 409, 'not enough stock');
    eq(await stockOf('M028'), before - 1, 'stock exactly as after the quick sale');
    eq((await call('GET', '/api/bills/today')).data.bills.find(b => b.billNo === sale.billNo).type, 'quick', 'still a quick sale');
    const ok = await call('POST', '/api/bills/' + sale.billNo + '/convert', { lines: [{ id: 'M028', qty: 2 }] });
    eq(ok.status, 200);
    eq(await stockOf('M028'), before - 2, 'one more strip taken, not three');
  });

  await test('today: quick sales and bills counted apart; top sellers for the quick-tap chips', async () => {
    const t = (await call('GET', '/api/bills/today')).data;
    eq(t.quickCount + t.billCount, t.count, 'quick + bills = all');
    eq(t.quickCount >= 1 && t.billCount >= 1, true, 'both kinds today');
    const top = (await call('GET', '/api/top-sellers?limit=5')).data.items;
    eq(top.length > 0 && top.length <= 5, true, 'some top sellers');
    eq(top.every((x, i) => i === 0 || top[i - 1].sold >= x.sold), true, 'most sold first');
  });

  // ---- Scan purchase bill: match → reviewed rows → stock batches ----
  const P = require('../public/js/parser/index.js');
  const scanned = P.parseInvoice(fs.readFileSync(path.join(__dirname, 'fixtures', 'invoice-clean.txt'), 'utf8'));
  await test('purchase bill: each product is matched to the medicine list; an unknown one has no match', async () => {
    const names = scanned.rows.map(r => r.name).concat(['XYZOVIT 100 TAB']);
    const r = await call('POST', '/api/purchase-bills/match', { names });
    eq(r.status, 200);
    eq(r.data.results.slice(0, 3).map(x => x.matched && x.matched.id), ['M001', 'M005', 'M006'], 'Dolo 650, Pan-D, Telma 40');
    eq(r.data.results[3].matched, null, 'unknown product');
  });

  const billBody = (extra) => ({
    supplier: scanned.supplier, invoiceNo: scanned.invoiceNo, invoiceDate: scanned.invoiceDate, billTotal: scanned.billTotal,
    rows: scanned.rows.map((r, i) => ({ ...r, itemId: ['M001', 'M005', 'M006'][i] }))
      .concat([{ isNew: true, name: 'XYZOVIT 100 TAB', company: 'Xyz Labs', batch: 'XZ1', expiry: '2027-06', qty: 3, free: 0, mrp: 95, rate: 70, gst: 12 }]),
    ...extra
  });
  let savedBill = null;
  await test('purchase bill saved: stock += qty + free, batches keep MRP / rate / GST / supplier / invoice, new item created, reorder cleared', async () => {
    await call('POST', '/api/reorder', { items: [{ name: 'Telma 40', id: 'M006', qty: 5 }] });
    const before = { dolo: await stockOf('M001'), telma: await stockOf('M006') };
    const r = await call('POST', '/api/purchase-bills', billBody());
    eq(r.status, 201, 'saved: ' + JSON.stringify(r.data.error || ''));
    savedBill = r.data;
    eq([await stockOf('M001'), await stockOf('M006')], [before.dolo + 12, before.telma + 20], '10 + 2 free Dolo, 20 Telma');
    const dolo = (await call('GET', '/api/stock/M001')).data;
    const b = dolo.batches.find(x => x.batch === 'DL2411');
    eq([b.qty >= 12, b.expiry, b.mrp, b.rate, b.gst, b.supplier, b.invoiceNo, b.invoiceDate],
      [true, '2027-08', 33, 24.5, 12, 'SHIV DISTRIBUTORS PVT LTD', 'SD/2611/045', '2026-11-12'], 'batch facts');
    eq(r.data.created.length, 1, 'one new medicine');
    const made = (await call('GET', '/api/stock/' + r.data.created[0].id)).data;
    eq([made.stock, made.price, made.maker, made.gstRate, made.batch], [3, 95, 'Xyz Labs', 12, 'XZ1'], 'new item');
    eq((await call('GET', '/api/reorder')).data.items.some(x => x.id === 'M006'), false, 'Telma left the to-order list');
    const purchase = (await call('GET', '/api/purchases/today')).data.purchases.find(p => p.invoiceNo === 'SD/2611/045');
    eq([!!purchase, purchase.source, purchase.billTotal], [true, 'scan', 3998.4], 'purchase recorded');
  });

  await test('the same invoice again (supplier written differently) is rejected and nothing changes', async () => {
    const before = await stockOf('M001');
    const dup = await call('POST', '/api/purchase-bills', billBody({ supplier: 'Shiv Distributors Pvt. Ltd.', invoiceNo: 'sd/2611/045' }));
    eq([dup.status, dup.data.code, dup.data.purchaseNo], [409, 'conflict', savedBill.purchase.purchaseNo]);
    eq(await stockOf('M001'), before, 'stock unchanged');
    eq((await call('GET', '/api/purchase-bills/check?supplier=SHIV%20DISTRIBUTORS&invoiceNo=x')).data.duplicate, null, 'other invoice is fine');
  });

  await test('purchase bill: bad rows are refused before anything changes; batches feed expiry alerts and FEFO prices', async () => {
    const bad = await call('POST', '/api/purchase-bills', { supplier: 'A', invoiceNo: 'B1', rows: [{ itemId: 'M001', qty: 0 }, { name: 'X' }] });
    eq([bad.status, /row 1/.test(bad.data.error), /row 2/.test(bad.data.error)], [400, true, true]);
    eq((await call('POST', '/api/purchase-bills', { invoiceNo: 'B1', rows: [{ itemId: 'M001', qty: 1 }] })).status, 400, 'supplier needed');
    // A batch of Pan-D that expires soon: it shows in Alerts, and Pan-D now sells at that batch's MRP (FEFO).
    const soon = new Date();   // the end of this month: always within 30 days
    const ym = `${soon.getFullYear()}-${String(soon.getMonth() + 1).padStart(2, '0')}`;
    const r = await call('POST', '/api/purchase-bills', { supplier: 'Near Expiry Traders', invoiceNo: 'NE-1',
      rows: [{ itemId: 'M005', batch: 'PDSOON', expiry: ym, qty: 2, mrp: 205, rate: 150, gst: 12 }] });
    eq(r.status, 201);
    const a = (await call('GET', '/api/alerts')).data;
    eq(a.expiry.soon.some(x => x.id === 'M005' && x.batch === 'PDSOON'), true, 'in the expiring-soon list');
    eq((await call('GET', '/api/stock/M005')).data.price, 205, 'Pan-D sells at the first-expiring batch MRP');
    const sale = await call('POST', '/api/bills', { type: 'quick', lines: [{ id: 'M005', qty: 1 }] });
    eq([sale.data.lines[0].price, sale.data.lines[0].batch], [205, 'PDSOON'], 'billed from that batch at its MRP');
  });

  // ---- Final integration: error shape, alerts, data safety ----
  await test('match: batch of spoken names, base + prior on each result, re-split words; a weak match is never silent', async () => {
    const r = await call('POST', '/api/match/batch', { queries: [{ q: 'dolo', strength: '650' }, { q: 'pan d' }, { q: '' }] });
    eq(r.status, 200, 'status');
    eq(r.data.results.length, 3, 'one list per query');
    const top = r.data.results[0][0];
    eq([top.item.id, top.base, typeof top.prior], ['M001', 1, 'number'], 'Dolo 650');
    eq(r.data.results[2], [], 'empty query');
    eq((await call('POST', '/api/match/batch', { queries: [] })).status, 400, 'empty list refused');
    const words = await call('GET', '/api/match/words');
    eq([words.status, words.data.words.includes('dolo'), words.data.words.includes('azee')], [200, true, true], 'known words');
    // "dol" is only the start of Dolo: the parchi check asks instead of taking Dolo 650.
    const chk = await call('POST', '/api/check-availability', { items: [{ spokenName: 'dol', strength: '' }] });
    eq([chk.data.results[0].status, chk.data.results[0].unsure], ['choose', true], 'prefix guess is confirmed');
  });

  await test('every error has the same JSON shape { error, code }', async () => {
    const a = await call('GET', '/api/nope');
    const b = await call('GET', '/api/stock/NOPE');
    const c = await call('POST', '/api/bills', { lines: [] });
    eq([a.status, a.data.code, b.status, b.data.code, c.status, c.data.code], [404, 'not_found', 404, 'not_found', 400, 'bad_request']);
    eq([typeof a.data.error, typeof b.data.error, typeof c.data.error], ['string', 'string', 'string'], 'readable messages');
  });

  await test('alerts: expiry groups, out of stock, returns per supplier, price changes and the badge count', async () => {
    await call('POST', '/api/stock-in', { supplier: 'Shiv Distributors', lines: [{ id: 'M002', qty: 2, batch: 'OLD1', expiry: '2020-01', price: 99 }] });
    const a = (await call('GET', '/api/alerts')).data;
    eq(a.expiry.expired.some(x => x.id === 'M002' && x.batch === 'OLD1'), true, 'expired batch listed');
    const g = a.returns.find(x => x.supplier === 'Shiv Distributors');
    eq(!!g && g.items.some(x => x.batch === 'OLD1'), true, 'return grouped under its supplier');
    eq(a.priceChanges[0].id === 'M002' && a.priceChanges[0].to === 99, true, 'MRP change recorded');
    eq(a.summary.badge, a.summary.expired + a.summary.soon + a.summary.outOfStock, 'badge = expired + soon + sold out');
    eq((await call('GET', '/api/alerts/summary')).data.badge, a.summary.badge, 'summary endpoint agrees');
  });

  await test('to-order list: Clear returns the old items and PUT puts them back (Undo)', async () => {
    await call('POST', '/api/reorder', { items: [{ name: 'Ascoril', qty: 2 }] });
    const cleared = await call('DELETE', '/api/reorder');
    eq([(await call('GET', '/api/reorder')).data.items.length, cleared.data.items.length > 0], [0, true]);
    eq((await call('PUT', '/api/reorder', { items: cleared.data.items })).data.count, cleared.data.items.length, 'restored');
  });

  await test('daily sales CSV for the accountant: one row per sale and a total row', async () => {
    const r = await fetchAs(BASE + '/api/export/sales.csv');
    const text = await r.text();
    eq([r.status, /text\/csv/.test(r.headers.get('content-type')), /attachment/.test(r.headers.get('content-disposition'))], [200, true, true]);
    const today = (await call('GET', '/api/bills/today')).data;
    eq(text.replace(/^﻿/, '').trim().split(/\r\n/).length, today.count + 2, 'header + sales + total');
    eq((await call('GET', '/api/export/sales.csv?date=29-11-2026')).status, 400, 'bad date refused');
  });

  await test('export all data -> import: bills, settings and changed stock come back exactly', async () => {
    const exp = await fetchAs(BASE + '/api/export');
    eq([exp.status, /attachment/.test(exp.headers.get('content-disposition'))], [200, true], 'download');
    const data = await exp.json();
    eq([data.app, data.schemaVersion, data.stock.mode], ['pharmi', 2, 'changes'], 'format');
    const before = { bills: (await call('GET', '/api/bills/today')).data.count, m002: (await call('GET', '/api/stock/M002')).data };
    await call('POST', '/api/reset');
    eq((await call('GET', '/api/bills/today')).data.count, 0, 'reset cleared the bills');
    const imp = await call('POST', '/api/import', data);
    eq(imp.status, 200, 'imported');
    eq((await call('GET', '/api/bills/today')).data.count, before.bills, 'bills back');
    eq((await call('GET', '/api/stock/M002')).data, before.m002, 'stock item back');
    eq((await call('POST', '/api/import', { hello: 1 })).status, 400, 'a random file is refused');
    const backups = (await call('GET', '/api/backups')).data.backups;
    eq(backups.some(f => /before-import/.test(f)), true, 'backup taken before the import');
    eq(backups.some(f => /^db-\d{4}-\d{2}-\d{2}\.json\.gz$/.test(f)), true, 'daily backup exists');
  });

  server.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
  process.exit(failed ? 1 : 0);
})().catch(err => { console.error(err); server.kill(); process.exit(1); });
