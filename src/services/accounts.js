/*
 * accounts.js — shop accounts: sign up, sign in, sessions and the sign-in rate limit.
 *
 * Everything is kept in DB_DIR/accounts.json (atomic writes: .tmp then rename):
 *   { version: 1,
 *     shops:    [{ id, shopName, username, usernameKey, salt, hash, createdAt, demo?, unclaimed?, claimHash? }],
 *     sessions: [{ tokenHash, shopId, createdAt, expiresAt, remember }] }
 *
 *  - Passwords: crypto.scrypt with a random 16-byte salt (salt + hash stored as hex), compared with
 *    crypto.timingSafeEqual. Plain passwords are never stored or logged.
 *  - Sessions: a random 32-byte token goes to the browser (cookie "pharmi_session"); only its sha256 is stored.
 *    30 days with "Keep me signed in", else 12 hours.
 *  - Rate limit: 5 failed sign-ins for one username or one IP within 10 minutes lock that username / IP
 *    for 10 minutes (429).
 *  - A shop moved from the old single db.json has no login yet ("unclaimed"): the first sign-up that ticks
 *    "Claim existing data" and gives the setup code printed in the server console becomes its login.
 */
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { promisify } = require('util');
const { ACCOUNTS_PATH } = require('../config');
const { HttpError } = require('../http/validate');

// An API error with its own code: { error, code } (and extra fields such as retryAfter).
function fail(status, message, code, extra) { const e = new HttpError(status, message, extra); e.code = code; return e; }

const scrypt = promisify(crypto.scrypt);
const KEY_LEN = 64;

const REMEMBER_MS = 30 * 24 * 60 * 60 * 1000;   // "Keep me signed in"
const SHORT_MS = 12 * 60 * 60 * 1000;           // otherwise
const FAIL_LIMIT = 5;
const FAIL_WINDOW_MS = 10 * 60 * 1000;
const LOCK_MS = 10 * 60 * 1000;

// Tests move time with clock.now = () => ...
const clock = { now: () => Date.now() };

/* ---------------- The file ---------------- */

let data = null;
let file = ACCOUNTS_PATH;
let writeChain = Promise.resolve();

function empty() { return { version: 1, shops: [], sessions: [] }; }

// Read accounts.json (or start empty). `at` lets tests point it at another file.
function load(at) {
  if (at) file = at;
  data = empty();
  if (fs.existsSync(file)) {
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (saved && Array.isArray(saved.shops)) data = { version: 1, shops: saved.shops, sessions: Array.isArray(saved.sessions) ? saved.sessions : [] };
    } catch (err) {
      const badFile = file + '.corrupt-' + Date.now();
      console.warn(`[accounts] ${path.basename(file)} unreadable (${err.message}); kept as ${path.basename(badFile)}`);
      try { fs.renameSync(file, badFile); } catch { /* ignore */ }
    }
  }
  pruneSessions();
  return data;
}
const ensure = () => data || load();

// Atomic, chained writes (two saves never overlap).
function save() {
  const text = JSON.stringify(ensure(), null, 1);
  const tmp = file + '.tmp';
  writeChain = writeChain.then(async () => {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(tmp, text, { mode: 0o600 });
    try { await fs.promises.rename(tmp, file); }
    catch { await new Promise(r => setTimeout(r, 100)); await fs.promises.rename(tmp, file); }   // Windows file locks
  }).catch(err => console.error('[accounts] save failed:', err.message));
  return writeChain;
}
const flushAccounts = () => writeChain;

function pruneSessions() {
  const now = clock.now();
  data.sessions = data.sessions.filter(s => s && s.expiresAt > now && data.shops.some(x => x.id === s.shopId && !x.disabled));
}

/* ---------------- Checks ---------------- */

const usernameKey = u => String(u || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

function cleanShopName(v) {
  const name = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  if (!name) throw fail(400, 'Please enter your shop name', 'shop_name');
  if (name.length > 60) throw fail(400, 'Shop name must be at most 60 characters', 'shop_name');
  return name;
}

// A phone number or a name: 3–40 letters, digits, spaces or . _ - @ +
function cleanUsername(v) {
  const name = String(v == null ? '' : v).normalize('NFKC').replace(/\s+/g, ' ').trim();
  if (name.length < 3 || name.length > 40) throw fail(400, 'Username must be 3 to 40 characters', 'username');
  if (!/^[\p{L}\p{N} ._@+-]+$/u.test(name)) throw fail(400, 'Username can have letters, numbers, spaces and . _ - @ + only', 'username');
  return name;
}

// At least 6 characters, or a 4–6 digit PIN.
function checkPassword(v) {
  const pw = typeof v === 'string' ? v : '';
  if (pw.length > 200) throw fail(400, 'Password is too long', 'password');
  if (/^\d{4,6}$/.test(pw) || pw.length >= 6) return pw;
  throw fail(400, 'Password must be at least 6 characters, or a 4–6 digit PIN', 'password');
}

async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(pw, salt, KEY_LEN);
  return { salt: salt.toString('hex'), hash: hash.toString('hex') };
}

async function passwordMatches(pw, rec) {
  const salt = Buffer.from(rec.salt, 'hex'), want = Buffer.from(rec.hash, 'hex');
  const got = await scrypt(String(pw), salt, want.length || KEY_LEN);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
// For an unknown username the same work is done, so the answer time does not tell which usernames exist.
const DUMMY = { salt: crypto.randomBytes(16).toString('hex'), hash: crypto.randomBytes(KEY_LEN).toString('hex') };

const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const sameHash = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length &&
  crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));

/* ---------------- Shops ---------------- */

const newShopId = () => crypto.randomBytes(8).toString('hex');
const publicShop = s => ({ shopId: s.id, shopName: s.shopName, username: s.username, demo: !!s.demo });

const findShop = id => ensure().shops.find(s => s.id === id) || null;
const findByUsername = u => { const k = usernameKey(u); return ensure().shops.find(s => s.usernameKey === k && !s.unclaimed) || null; };
const listShops = () => ensure().shops.slice();
const unclaimedShop = () => ensure().shops.find(s => s.unclaimed) || null;

// Sign up: a new shop (or, with claim + the setup code, the shop moved from the old db.json).
// Returns { shop, created: bool } — created false when an unclaimed shop got its login.
async function signUp(body) {
  ensure();
  const shopName = cleanShopName(body.shopName);
  const username = cleanUsername(body.username);
  const password = checkPassword(body.password);
  if (findByUsername(username) || usernameKey(username) === usernameKey(demoLogin().username)) {
    throw fail(409, 'That username is taken. Please choose another.', 'username_taken');
  }
  const pw = await hashPassword(password);
  if (body.claimExisting) {
    const old = unclaimedShop();
    if (!old) throw fail(400, 'There is no existing data to claim', 'nothing_to_claim');
    if (!sameHash(sha256(String(body.setupCode || '').trim().toUpperCase()), old.claimHash)) {
      throw fail(403, 'The setup code is not right. It is printed in the server console.', 'bad_setup_code');
    }
    Object.assign(old, { shopName, username, usernameKey: usernameKey(username), ...pw, claimedAt: new Date(clock.now()).toISOString() });
    delete old.unclaimed; delete old.claimHash;
    await save();
    return { shop: old, created: false };
  }
  const shop = { id: newShopId(), shopName, username, usernameKey: usernameKey(username), ...pw, createdAt: new Date(clock.now()).toISOString() };
  data.shops.push(shop);
  await save();
  return { shop, created: true };
}

// The shop moved from the old db.json: no login until it is claimed. A fresh setup code each start.
function addUnclaimedShop(shopName) {
  ensure();
  const shop = { id: newShopId(), shopName, username: null, usernameKey: null, unclaimed: true, createdAt: new Date(clock.now()).toISOString() };
  data.shops.push(shop);
  return shop;
}
function newSetupCode(shop) {
  const code = crypto.randomBytes(4).toString('hex').toUpperCase();
  shop.claimHash = sha256(code);
  return code;
}

// The demo shop's fixed login (shown on the sign-in screen).
const DEMO_ID = 'demo';
const demoLogin = () => ({ username: 'demo', password: 'demo1234' });
async function ensureDemoAccount(enabled) {
  ensure();
  let shop = findShop(DEMO_ID);
  if (!enabled) {
    if (shop && !shop.disabled) { shop.disabled = true; pruneSessions(); await save(); }
    return shop;
  }
  if (!shop) {
    shop = { id: DEMO_ID, shopName: 'Demo Pharmacy', username: demoLogin().username, usernameKey: usernameKey(demoLogin().username),
      ...(await hashPassword(demoLogin().password)), demo: true, createdAt: new Date(clock.now()).toISOString() };
    data.shops.push(shop);
    await save();
  } else if (shop.disabled) { delete shop.disabled; await save(); }
  return shop;
}

/* ---------------- Rate limit ---------------- */

const failures = new Map();   // "u:<username>" | "ip:<address>" -> { times: [ms], lockedUntil }

function lockedFor(keys) {
  const now = clock.now();
  let until = 0;
  for (const k of keys) { const f = failures.get(k); if (f && f.lockedUntil > now) until = Math.max(until, f.lockedUntil); }
  return until ? until - now : 0;
}
function recordFailure(keys) {
  const now = clock.now();
  for (const k of keys) {
    const f = failures.get(k) || { times: [], lockedUntil: 0 };
    f.times = f.times.filter(t => now - t < FAIL_WINDOW_MS);
    f.times.push(now);
    if (f.times.length >= FAIL_LIMIT) { f.lockedUntil = now + LOCK_MS; f.times = []; }
    failures.set(k, f);
  }
  if (failures.size > 10000) for (const [k, f] of failures) if (f.lockedUntil < now && !f.times.some(t => now - t < FAIL_WINDOW_MS)) failures.delete(k);
}
function tooMany(ms) {
  const min = Math.max(1, Math.ceil(ms / 60000));
  return fail(429, `Too many wrong tries. Please wait ${min} minute${min === 1 ? '' : 's'} and try again.`, 'too_many_attempts', { retryAfter: Math.ceil(ms / 1000) });
}

/* ---------------- Sessions ---------------- */

function createSession(shopId, remember) {
  ensure();
  const token = crypto.randomBytes(32).toString('base64url');
  const ttl = remember ? REMEMBER_MS : SHORT_MS;
  const now = clock.now();
  data.sessions.push({ tokenHash: sha256(token), shopId, createdAt: now, expiresAt: now + ttl, remember: !!remember });
  pruneSessions();
  save();
  return { token, maxAge: Math.floor(ttl / 1000) };
}

// Sign in with username + password. Returns { token, maxAge, shop }; throws 401 / 429.
async function signIn(body, ip) {
  ensure();
  const username = String(body.username == null ? '' : body.username);
  const keys = ['u:' + usernameKey(username), 'ip:' + (ip || '?')];
  const wait = lockedFor(keys);
  if (wait) throw tooMany(wait);
  const shop = findByUsername(username);
  const usable = shop && !shop.disabled;
  const ok = await passwordMatches(typeof body.password === 'string' ? body.password : '', usable ? shop : DUMMY);
  if (!usable || !ok) {
    recordFailure(keys);
    const after = lockedFor(keys);
    if (after) throw tooMany(after);
    throw fail(401, 'Wrong username or password', 'bad_login');
  }
  failures.delete(keys[0]);
  return { ...createSession(shop.id, body.remember !== false), shop };
}

// The signed-in shop for a session token, or null (unknown, expired, or the shop is gone / disabled).
function sessionFor(token) {
  if (!token) return null;
  ensure();
  const h = sha256(token), now = clock.now();
  const s = data.sessions.find(x => x.tokenHash === h);
  if (!s) return null;
  if (s.expiresAt <= now) { pruneSessions(); save(); return null; }
  const shop = findShop(s.shopId);
  if (!shop || shop.disabled || shop.unclaimed) return null;
  return { session: s, shop };
}

function signOut(token) {
  if (!token) return false;
  ensure();
  const h = sha256(token);
  const before = data.sessions.length;
  data.sessions = data.sessions.filter(s => s.tokenHash !== h);
  if (data.sessions.length !== before) save();
  return data.sessions.length !== before;
}

// Tests: forget failed sign-ins.
const resetRateLimit = () => failures.clear();

module.exports = { clock, load, save, flushAccounts, signUp, signIn, signOut, sessionFor, createSession, findShop, listShops,
  unclaimedShop, addUnclaimedShop, newSetupCode, ensureDemoAccount, demoLogin, publicShop, resetRateLimit, usernameKey,
  DEMO_ID, REMEMBER_MS, SHORT_MS, FAIL_LIMIT, LOCK_MS };
