/*
 * auth.test.js — shop accounts: sign up / in / out, sessions, the rate limit, one shop never sees another's data,
 * moving an old db.json into a shop, the demo shop, and a start with no .env at all.
 * Run:  node tests/auth.test.js
 *
 * Most checks run the real server in this process (so the accounts clock can be moved forward) on a throw-away
 * folder with data/stock.demo.json. The old-db.json and no-.env checks start server.js as its own process.
 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pharmi-auth-'));
fs.copyFileSync(path.join(ROOT, 'data', 'stock.demo.json'), path.join(tmp, 'stock.demo.json'));
process.env.PHARMI_DATA_DIR = tmp;
process.env.PHARMI_QUIET = '1';
delete process.env.DB_DIR;
delete process.env.DEMO_SHOP;

const accounts = require('../src/services/accounts');
const shops = require('../src/services/shops');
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

// Time for sessions and the rate limit: moved forward by the tests.
let offset = 0;
accounts.clock.now = () => Date.now() + offset;

let BASE = '';
// A tiny client with its own cookie (one per shop / browser).
function client(base) {
  const c = { cookie: '', lastSetCookie: '' };
  c.call = async (method, p, body, headers) => {
    const r = await fetch((base || BASE) + p, { method, headers: { 'Content-Type': 'application/json', ...(c.cookie ? { Cookie: c.cookie } : {}), ...(headers || {}) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const set = r.headers.get('set-cookie');
    if (set) { c.lastSetCookie = set; const v = set.split(';')[0]; c.cookie = /=$/.test(v) ? '' : v; }
    const type = r.headers.get('content-type') || '';
    return { status: r.status, data: type.includes('json') ? await r.json() : await r.text(), headers: r.headers };
  };
  return c;
}
const maxAge = set => Number((/Max-Age=(\d+)/.exec(set || '') || [])[1]);

// Start server.js as its own process; resolves { base, out(), stop() } once /api/health answers.
async function startProcess(env) {
  const port = 4600 + Math.floor(Math.random() * 300);
  let out = '';
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, PORT: String(port), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  const base = `http://localhost:${port}`;
  for (let i = 0; i < 150; i++) { try { if ((await fetch(base + '/api/health')).ok) break; } catch { /* starting */ } await new Promise(r => setTimeout(r, 100)); }
  let exited = null;
  const stop = () => exited || (exited = new Promise(r => { if (child.exitCode !== null) return r(); child.on('exit', r); child.kill(); }));
  return { base, out: () => out, stop };
}

(async () => {
  await shops.setup();
  const server = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${server.address().port}`;

  /* ---------------- Sign up, sign in, sign out, me ---------------- */

  const a = client();
  await test('sign up: a new shop, signed in at once (cookie), /api/auth/me tells who', async () => {
    const r = await a.call('POST', '/api/auth/signup', { shopName: 'Gupta Medical', username: '9876543210', password: 'pass1234' });
    eq(r.status, 201, 'created');
    eq([r.data.shopName, r.data.username], ['Gupta Medical', '9876543210']);
    ok(/pharmi_session=[^;]+; HttpOnly; SameSite=Lax; Path=\//.test(a.lastSetCookie), 'cookie flags: ' + a.lastSetCookie);
    ok(!/Secure/.test(a.lastSetCookie), 'no Secure flag on plain http');
    const me = await a.call('GET', '/api/auth/me');
    eq([me.status, me.data.shopName, me.data.username], [200, 'Gupta Medical', '9876543210']);
    eq((await a.call('GET', '/api/settings')).data.shopName, 'Gupta Medical', 'the shop name is on its bill');
  });

  await test('username checks: 3–40 characters, letters / numbers / spaces / . _ - @ + only', async () => {
    const c = client();
    eq((await c.call('POST', '/api/auth/signup', { shopName: 'X', username: 'ab', password: 'pass1234' })).data.code, 'username', '2 chars');
    eq((await c.call('POST', '/api/auth/signup', { shopName: 'X', username: 'a'.repeat(41), password: 'pass1234' })).data.code, 'username', '41 chars');
    eq((await c.call('POST', '/api/auth/signup', { shopName: 'X', username: 'bad<name>', password: 'pass1234' })).data.code, 'username', 'odd characters');
  });

  await test('password rules: "abc12" refused, PIN "1234" and "123456" allowed, "secret1" allowed; duplicate username 409', async () => {
    const c = client();
    const r1 = await c.call('POST', '/api/auth/signup', { shopName: 'X', username: 'pin shop', password: 'abc12' });
    eq([r1.status, r1.data.code], [400, 'password'], '5 letters/digits mixed');
    eq((await c.call('POST', '/api/auth/signup', { shopName: 'X', username: 'pin shop', password: '123' })).status, 400, '3-digit PIN');
    eq((await c.call('POST', '/api/auth/signup', { shopName: '', username: 'pin shop', password: '1234' })).status, 400, 'no shop name');
    eq((await c.call('POST', '/api/auth/signup', { shopName: 'PIN shop', username: 'pin shop', password: '1234' })).status, 201, '4-digit PIN');
    eq((await client().call('POST', '/api/auth/signup', { shopName: 'Y', username: 'PIN Shop', password: '123456' })).status, 409, 'same username, other case');
    eq((await client().call('POST', '/api/auth/signup', { shopName: 'Y', username: 'demo', password: '123456' })).status, 409, 'the demo username is taken');
  });

  await test('passwords are stored only as scrypt salt + hash (never in plain text)', async () => {
    await accounts.flushAccounts();
    const text = fs.readFileSync(path.join(tmp, 'accounts.json'), 'utf8');
    ok(!text.includes('pass1234') && !text.includes('"password"'), 'a plain password is in accounts.json');
    const rec = JSON.parse(text).shops.find(s => s.username === '9876543210');
    eq([rec.salt.length, rec.hash.length], [32, 128], '16-byte salt, 64-byte hash (hex)');
    ok(JSON.parse(text).sessions.every(s => /^[0-9a-f]{64}$/.test(s.tokenHash) && !s.token), 'sessions keep only a sha256 of the token');
  });

  await test('sign out: the session is deleted and the cookie cleared; the old cookie no longer works', async () => {
    const c = client();
    eq((await c.call('POST', '/api/auth/signin', { username: '9876543210', password: 'pass1234', remember: true })).status, 200);
    const old = c.cookie;
    const r = await c.call('POST', '/api/auth/signout');
    eq(r.status, 200);
    eq(maxAge(c.lastSetCookie), 0, 'cookie Max-Age=0');
    c.cookie = old;
    eq((await c.call('GET', '/api/auth/me')).status, 401, 'me after sign out');
    eq((await c.call('GET', '/api/stock')).status, 401, 'data after sign out');
  });

  await test('wrong password: 401 with a friendly message; the right one signs in', async () => {
    accounts.resetRateLimit();
    const c = client();
    const r = await c.call('POST', '/api/auth/signin', { username: '9876543210', password: 'nope-nope' });
    eq([r.status, r.data.code, r.data.error], [401, 'bad_login', 'Wrong username or password']);
    eq((await c.call('POST', '/api/auth/signin', { username: 'nobody here', password: 'pass1234' })).status, 401, 'unknown username');
    eq((await c.call('POST', '/api/auth/signin', { username: ' 9876543210 ', password: 'pass1234' })).status, 200, 'spaces around the username are fine');
  });

  await test('"Keep me signed in": cookie Max-Age 30 days; without it 12 hours', async () => {
    const c = client();
    await c.call('POST', '/api/auth/signin', { username: '9876543210', password: 'pass1234', remember: true });
    eq(maxAge(c.lastSetCookie), 30 * 24 * 3600, 'remember');
    await c.call('POST', '/api/auth/signin', { username: '9876543210', password: 'pass1234', remember: false });
    eq(maxAge(c.lastSetCookie), 12 * 3600, 'not remembered');
    const s = await c.call('POST', '/api/auth/signin', { username: '9876543210', password: 'pass1234', remember: true }, { 'X-Forwarded-Proto': 'https' });
    ok(/; Secure/.test(c.lastSetCookie), 'Secure behind https');
    eq(s.status, 200);
  });

  await test('session expiry: a 12-hour session ends after 12 h, a remembered one lasts 30 days', async () => {
    const short = client(), long = client();
    await short.call('POST', '/api/auth/signin', { username: '9876543210', password: 'pass1234', remember: false });
    await long.call('POST', '/api/auth/signin', { username: '9876543210', password: 'pass1234', remember: true });
    offset += 11 * 3600 * 1000;
    eq((await short.call('GET', '/api/stock?limit=1')).status, 200, 'after 11 h');
    offset += 2 * 3600 * 1000;
    eq((await short.call('GET', '/api/stock?limit=1')).status, 401, 'after 13 h');
    eq((await long.call('GET', '/api/stock?limit=1')).status, 200, 'remembered, after 13 h');
    offset += 30 * 24 * 3600 * 1000;
    eq((await long.call('GET', '/api/auth/me')).status, 401, 'remembered, after 30 days');
  });

  await test('rate limit: 5 wrong tries for a username lock it for 10 minutes (429), then it works again', async () => {
    accounts.resetRateLimit();
    const c = client();
    const codes = [];
    for (let i = 0; i < 5; i++) codes.push((await c.call('POST', '/api/auth/signin', { username: '9876543210', password: 'wrong' + i }, { 'X-Forwarded-For': '10.0.0.' + i })).status);
    eq(codes, [401, 401, 401, 401, 429], 'the 5th wrong try locks it');
    const locked = await c.call('POST', '/api/auth/signin', { username: '9876543210', password: 'pass1234' }, { 'X-Forwarded-For': '10.0.0.9' });
    eq([locked.status, locked.data.code], [429, 'too_many_attempts'], 'even the right password waits');
    ok(/wait 10 minutes/.test(locked.data.error), 'friendly message: ' + locked.data.error);
    offset += 9 * 60 * 1000;
    eq((await c.call('POST', '/api/auth/signin', { username: '9876543210', password: 'pass1234' })).status, 429, 'after 9 min');
    offset += 2 * 60 * 1000;
    eq((await c.call('POST', '/api/auth/signin', { username: '9876543210', password: 'pass1234' })).status, 200, 'after 11 min');
  });

  await test('rate limit per IP: 5 wrong tries from one address (any usernames) lock that address', async () => {
    accounts.resetRateLimit();
    const c = client();
    const ip = { 'X-Forwarded-For': '203.0.113.7' };
    for (let i = 0; i < 5; i++) await c.call('POST', '/api/auth/signin', { username: 'guess' + i, password: 'x' + i }, ip);
    eq((await c.call('POST', '/api/auth/signin', { username: '9876543210', password: 'pass1234' }, ip)).status, 429, 'same address');
    eq((await c.call('POST', '/api/auth/signin', { username: '9876543210', password: 'pass1234' }, { 'X-Forwarded-For': '203.0.113.8' })).status, 200, 'another address');
    accounts.resetRateLimit();
  });

  /* ---------------- One shop never sees another's data ---------------- */

  await test('every /api route except health and auth needs a session (401); static files do not', async () => {
    const anon = client();
    const routes = [['GET', '/api/stock'], ['GET', '/api/stock/M001'], ['GET', '/api/settings'], ['PUT', '/api/settings', {}], ['GET', '/api/bills/today'],
      ['POST', '/api/bills', { lines: [{ id: 'M001', qty: 1 }] }], ['GET', '/api/alerts'], ['GET', '/api/sheets'], ['GET', '/api/aliases'],
      ['GET', '/api/export'], ['POST', '/api/import', {}], ['GET', '/api/backups'], ['GET', '/api/match?q=dolo'], ['GET', '/api/udhaar?name=a'],
      ['GET', '/api/reorder'], ['GET', '/api/purchases/today'], ['POST', '/api/reset'], ['GET', '/api/shop'], ['GET', '/api/top-sellers'],
      ['POST', '/api/stock-in', { lines: [] }], ['GET', '/api/salt?q=paracetamol'], ['GET', '/api/nope']];
    for (const [m, p, body] of routes) {
      const r = await anon.call(m, p, body);
      eq([p, r.status, r.data.code], [p, 401, 'auth_required'], m + ' ' + p);
    }
    eq((await anon.call('GET', '/api/health')).status, 200, 'health');
    eq((await anon.call('GET', '/api/auth/config')).status, 200, 'auth config');
    const page = await fetch(BASE + '/');
    eq(page.status, 200, 'index.html');
    eq((await fetch(BASE + '/js/main.js')).status, 200, 'a script');
  });

  await test('shop A cannot read or change shop B\'s data (stock, bills, settings, sheets, aliases, reorder, udhaar, export, backups)', async () => {
    const A = client(), B = client();
    eq((await A.call('POST', '/api/auth/signup', { shopName: 'Shop A', username: 'shop-a', password: 'aaaa1111' })).status, 201);
    eq((await B.call('POST', '/api/auth/signup', { shopName: 'Shop B', username: 'shop-b', password: 'bbbb2222' })).status, 201);
    const stockB = (await B.call('GET', '/api/stock/M001')).data.stock;
    // Shop A works.
    const bill = await A.call('POST', '/api/bills', { lines: [{ id: 'M001', qty: 3 }], customer: 'Sharma ji', paymentMode: 'udhaar' });
    eq(bill.status, 201, 'A bill');
    await A.call('PUT', '/api/settings', { shopName: 'Shop A', upiId: 'shopa@okaxis' });
    await A.call('PATCH', '/api/stock/M006', { price: 999 });
    await A.call('POST', '/api/stock-in', { lines: [{ id: 'M002', qty: 7, batch: 'A1', expiry: '2030-01' }] });
    const sheet = await A.call('POST', '/api/sheets', { title: 'A sheet', rows: [{ name: 'Telma 40', itemId: 'M006', qty: 2, unit: 'pack', mrp: 180, rate: 120 }] });
    await A.call('POST', '/api/aliases', { spoken: 'dolly', strength: '650', id: 'M001' });
    await A.call('POST', '/api/reorder', { items: [{ name: 'Montair LC', qty: 2 }] });
    // Shop B sees none of it.
    eq((await B.call('GET', '/api/bills/today')).data.count, 0, 'B bills today');
    eq((await B.call('GET', '/api/bills/' + encodeURIComponent(bill.data.billNo))).status, 404, 'B cannot open A\'s bill');
    eq((await B.call('DELETE', '/api/bills/' + encodeURIComponent(bill.data.billNo))).status, 404, 'B cannot delete A\'s bill');
    eq((await B.call('GET', '/api/stock/M001')).data.stock, stockB, 'B stock unchanged by A\'s sale');
    eq((await B.call('GET', '/api/stock/M006')).data.price, 180, 'B price unchanged');
    eq((await B.call('GET', '/api/stock/M002')).data.stock < (await A.call('GET', '/api/stock/M002')).data.stock, true, 'stock-in only in A');
    const sB = (await B.call('GET', '/api/settings')).data;
    eq([sB.shopName, sB.upiId], ['Shop B', ''], 'B settings');
    eq((await B.call('GET', '/api/sheets')).data.sheets.length, 0, 'B sheets');
    eq((await B.call('GET', '/api/sheets/' + sheet.data.id)).status, 404, 'B cannot open A\'s sheet');
    eq(Object.keys((await B.call('GET', '/api/aliases')).data.aliases || {}).length, 0, 'B aliases');
    eq((await B.call('GET', '/api/reorder')).data.items.length, 0, 'B to-order list');
    eq((await B.call('GET', '/api/udhaar?name=sharma')).data.count, 0, 'B udhaar');
    eq((await B.call('GET', '/api/purchases/today')).data.purchases.length, 0, 'B purchases');
    const exp = (await B.call('GET', '/api/export')).data;
    eq([exp.bills.length, exp.settings.shopName], [0, 'Shop B'], 'B export');
    eq((await A.call('GET', '/api/bills/today')).data.count, 1, 'A still has its bill');
    // Their files are apart.
    const idA = (await A.call('GET', '/api/auth/me')).data.shopId, idB = (await B.call('GET', '/api/auth/me')).data.shopId;
    ok(idA !== idB, 'two shop ids');
    ok(fs.existsSync(path.join(tmp, 'shops', idA, 'db.json')) && fs.existsSync(path.join(tmp, 'shops', idB, 'db.json')), 'shops/<id>/db.json each');
    const backupsB = (await B.call('GET', '/api/backups')).data.backups;
    ok(backupsB.length >= 1 && fs.existsSync(path.join(tmp, 'shops', idB, 'backups', backupsB[0])), 'B backups in its own folder');
    // Reset in B does not touch A.
    await B.call('POST', '/api/reset');
    eq((await A.call('GET', '/api/bills/today')).data.count, 1, 'A bill survives B\'s reset');
  });

  /* ---------------- The demo shop ---------------- */

  await test('demo shop: "Try demo shop" signs in with one tap; the fixed login works too; reset from Settings', async () => {
    const cfg = (await client().call('GET', '/api/auth/config')).data;
    eq(cfg.demo, { username: 'demo', password: 'demo1234' }, 'login shown on the sign-in screen');
    const d = client();
    const r = await d.call('POST', '/api/auth/demo', { remember: true });
    eq([r.status, r.data.shopName, r.data.demo], [200, 'Demo Pharmacy', true]);
    const dolo = (await d.call('GET', '/api/stock/M001')).data;
    eq([dolo.brand, dolo.batch], ['Dolo', 'DL2411'], 'demo stock');
    const sale = await d.call('POST', '/api/bills', { type: 'quick', lines: [{ id: 'M001', qty: 1 }] });
    eq(sale.status, 201, 'a sale');
    const reset = await d.call('POST', '/api/reset');
    eq([reset.status, reset.data.demo], [200, true], 'reset demo');
    eq((await d.call('GET', '/api/bills/today')).data.count, 0, 'demo sales cleared');
    eq((await d.call('GET', '/api/stock/M001')).data.stock, dolo.stock, 'demo stock back');
    eq((await d.call('GET', '/api/settings')).data.shopName, 'Demo Pharmacy', 'demo name back');
    const login = client();
    eq((await login.call('POST', '/api/auth/signin', { username: 'demo', password: 'demo1234' })).status, 200, 'demo / demo1234');
  });

  server.close();
  await shops.flushAll();

  /* ---------------- Separate processes ---------------- */

  await test('an old single-shop db.json moves into its own shop; the first sign-up claims it with the setup code', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pharmi-legacy-'));
    fs.copyFileSync(path.join(ROOT, 'data', 'stock.demo.json'), path.join(dir, 'stock.demo.json'));
    const stock = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'stock.demo.json'), 'utf8'));
    stock[0].stock = 7;
    fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify({ stock, bills: [], settings: { shopName: 'Shivam Pharma', upiId: 'shivam@okaxis' } }));
    fs.mkdirSync(path.join(dir, 'backups'));
    fs.writeFileSync(path.join(dir, 'backups', 'db-2026-01-01.json.gz'), '');
    const p = await startProcess({ PHARMI_DATA_DIR: dir, PHARMI_QUIET: '1', DEMO_SHOP: 'false' });
    try {
      ok(!fs.existsSync(path.join(dir, 'db.json')), 'db.json moved away');
      const code = (/setup code:\s+([0-9A-F]{8})/.exec(p.out()) || [])[1];
      ok(code, 'a setup code in the console: ' + p.out());
      ok(/Shivam Pharma/.test(p.out()), 'the notice names the shop');
      const c = client(p.base);
      const cfg = (await c.call('GET', '/api/auth/config')).data;
      eq([cfg.claimable, cfg.claimShopName, cfg.demo], [true, 'Shivam Pharma', null], 'claimable, demo off');
      eq((await c.call('POST', '/api/auth/signup', { shopName: 'Shivam Pharma', username: 'shivam', password: 'shivam123', claimExisting: true, setupCode: 'WRONG123' })).status, 403, 'wrong code');
      const r = await c.call('POST', '/api/auth/signup', { shopName: 'Shivam Pharma', username: 'shivam', password: 'shivam123', claimExisting: true, setupCode: code.toLowerCase() });
      eq(r.status, 201, 'claimed');
      eq((await c.call('GET', '/api/stock/M001')).data.stock, 7, 'the old stock');
      eq((await c.call('GET', '/api/settings')).data.upiId, 'shivam@okaxis', 'the old settings');
      ok((await c.call('GET', '/api/backups')).data.backups.includes('db-2026-01-01.json.gz'), 'the old backups came along');
      eq((await client(p.base).call('GET', '/api/auth/config')).data.claimable, false, 'claimed only once');
      eq((await client(p.base).call('POST', '/api/auth/demo')).status, 404, 'DEMO_SHOP=false: no demo shop');
    } finally { await p.stop(); }
    const p2 = await startProcess({ PHARMI_DATA_DIR: dir, PHARMI_QUIET: '1', DEMO_SHOP: 'false' });
    try {
      ok(!/setup code/.test(p2.out()), 'no notice once claimed');
      const c = client(p2.base);
      eq((await c.call('POST', '/api/auth/signin', { username: 'shivam', password: 'shivam123' })).status, 200, 'signs in after a restart');
      eq((await c.call('GET', '/api/stock/M001')).data.stock, 7, 'data kept');
      const id = (await c.call('GET', '/api/auth/me')).data.shopId;
      await c.call('PUT', '/api/settings', { phone: '9999999999' });     // a save: written in the compact form
      await p2.stop();
      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'shops', id, 'db.json'), 'utf8'));
      eq([saved.stockMode, saved.stock.map(x => [x.id, x.stock])], ['overlay', [['M001', 7]]], 'the old full copy now keeps only the changed item');
    } finally { await p2.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
  });

  await test('no .env at all: the app starts and "Try demo shop" works', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pharmi-noenv-'));
    fs.copyFileSync(path.join(ROOT, 'data', 'stock.demo.json'), path.join(dir, 'stock.demo.json'));
    const p = await startProcess({ PHARMI_DATA_DIR: dir });   // only PORT and the data folder; no DEMO_SHOP, no keys
    try {
      eq((await fetch(p.base + '/')).status, 200, 'the page');
      const c = client(p.base);
      eq((await c.call('GET', '/api/auth/me')).status, 401, 'not signed in yet');
      const r = await c.call('POST', '/api/auth/demo', { remember: true });
      eq([r.status, r.data.shopName], [200, 'Demo Pharmacy'], 'one tap');
      eq((await c.call('GET', '/api/match?q=dolo&strength=650')).status, 200, 'billing works');
    } finally { await p.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
  process.exit(failed ? 1 : 0);
})();
