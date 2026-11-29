/*
 * signup.test.js — with the FULL medicine catalogue loaded (data/catalogue.json.gz, ~2.4 lakh medicines):
 * sign-up answers in under 1 s, a new shop can search and bill any medicine, its db.json holds only its own
 * items, shops never share a changed item, and a second sign-up with the same username fails cleanly.
 * Run:  node tests/signup.test.js     (the shop data goes to a throw-away DB_DIR; the catalogue is only read)
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pharmi-signup-'));
process.env.DB_DIR = tmp;
process.env.PHARMI_QUIET = '1';
process.env.DEMO_SHOP = 'false';
delete process.env.PHARMI_DATA_DIR;      // the real data folder: the full catalogue

const shops = require('../src/services/shops');
const { sharedCatalogue } = require('../src/services/catalogue');
const { createServer } = require('../src/app');

let passed = 0, failed = 0;
async function test(name, fn) {
  try { const info = await fn(); passed++; console.log('PASS  ' + name + (info ? '\n        ' + info : '')); }
  catch (err) { failed++; console.log('FAIL  ' + name + '\n        ' + err.message); }
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label || 'value'}: expected ${e}, got ${a}`);
}
function ok(cond, label) { if (!cond) throw new Error(label); }

let BASE = '';
function client() {
  const c = { cookie: '' };
  c.call = async (method, p, body) => {
    const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...(c.cookie ? { Cookie: c.cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const set = r.headers.get('set-cookie');
    if (set) c.cookie = set.split(';')[0];
    return { status: r.status, data: await r.json() };
  };
  return c;
}

(async () => {
  const t0 = Date.now();
  await shops.setup();
  const cat = sharedCatalogue();
  console.log(`      catalogue: ${cat.items.length} medicines from ${cat.source}, ready in ${Date.now() - t0} ms`);
  const server = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${server.address().port}`;

  const a = client(), b = client();
  let shopA = null;
  await test('sign-up answers in under 1 s with the full catalogue loaded', async () => {
    ok(cat.items.length > 100000, 'the full catalogue is loaded: ' + cat.items.length);
    const t = Date.now();
    const r = await a.call('POST', '/api/auth/signup', { shopName: 'Speedy Medicos', username: 'speedy', password: 'speedy123' });
    const ms = Date.now() - t;
    eq(r.status, 201, 'created');
    shopA = r.data.shopId;
    ok(ms < 1000, `sign-up took ${ms} ms`);
    const t2 = Date.now();
    eq((await a.call('GET', '/api/settings')).data.shopName, 'Speedy Medicos', 'first request');
    ok(Date.now() - t2 < 1000, `first request took ${Date.now() - t2} ms`);
    eq((await b.call('POST', '/api/auth/signup', { shopName: 'Other Shop', username: 'other', password: 'other123' })).status, 201, 'second shop');
    return `sign-up ${ms} ms, first request ${Date.now() - t2} ms`;
  });

  // Any medicine of the catalogue, deep in the list.
  const pick = cat.items[Math.floor(cat.items.length * 0.73)];
  await test('a new shop can search and bill any catalogue medicine', async () => {
    const found = (await a.call('GET', '/api/stock?q=' + encodeURIComponent(pick.brand.toLowerCase()) + '&limit=200')).data.items;
    ok(found.some(x => x.id === pick.id), `${pick.name} found by search`);
    const m = (await a.call('GET', `/api/match?q=${encodeURIComponent(pick.brand)}&strength=${encodeURIComponent(pick.strength || '')}`)).data;
    ok(JSON.stringify(m).includes(pick.id), `${pick.name} matched by name`);
    const before = (await a.call('GET', '/api/stock/' + pick.id)).data.stock;
    const bill = await a.call('POST', '/api/bills', { lines: [{ id: pick.id, qty: 2 }] });
    eq(bill.status, 201, 'billed');
    eq(bill.data.lines[0].price, pick.price, 'catalogue price');
    eq((await a.call('GET', '/api/stock/' + pick.id)).data.stock, before - 2, 'stock taken in this shop');
    eq((await b.call('GET', '/api/stock/' + pick.id)).data.stock, before, 'the other shop and the catalogue unchanged');
    ok(Object.isFrozen(cat.items[cat.pos.get(pick.id)]) && cat.items[cat.pos.get(pick.id)].stock === before, 'shared item untouched');
    return `${pick.name}: ₹${bill.data.total}`;
  });

  await test("a new shop's db.json holds only its own items (small), and they come back after a reload", async () => {
    await shops.flushAll();
    const file = path.join(tmp, 'shops', shopA, 'db.json');
    const size = fs.statSync(file).size;
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    eq([saved.stockMode, saved.stock.map(x => x.id)], ['overlay', [pick.id]], 'only the sold item');
    ok(size < 50000, `db.json is ${size} bytes`);
    const otherFile = path.join(tmp, 'shops', (await b.call('GET', '/api/auth/me')).data.shopId, 'db.json');
    eq(JSON.parse(fs.readFileSync(otherFile, 'utf8')).stock.length, 0, 'the other shop has nothing of its own');
    // Drop shop A from memory and load it again from its small file.
    const ctx = shops.contextFor(shopA);
    ctx.db = null; ctx.ix = {};
    const again = (await a.call('GET', '/api/stock/' + pick.id)).data;
    eq(again.stock, pick.stock - 2, 'the sale is still there');
    return `db.json ${size} bytes`;
  });

  await test('a second sign-up with the same username fails cleanly (409, no new shop)', async () => {
    const dirs = fs.readdirSync(path.join(tmp, 'shops')).length;
    const r = await client().call('POST', '/api/auth/signup', { shopName: 'Copy', username: 'Speedy', password: 'another123' });
    eq([r.status, r.data.code], [409, 'username_taken']);
    ok(/taken/.test(r.data.error), 'friendly message: ' + r.data.error);
    await new Promise(res => setTimeout(res, 50));
    eq(fs.readdirSync(path.join(tmp, 'shops')).length, dirs, 'no new shop folder');
    eq((await client().call('POST', '/api/auth/signin', { username: 'speedy', password: 'speedy123' })).status, 200, 'the first account still works');
  });

  server.close();
  await shops.flushAll();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
  process.exit(failed ? 1 : 0);
})();
