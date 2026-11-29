/*
 * routes/auth.js — shop accounts (no sign-in needed for these).
 *
 *   GET  /api/auth/config    { demo: { username, password } | null, claimable, claimShopName }  (for the sign-in screen)
 *   POST /api/auth/signup    { shopName, username, password, remember?, claimExisting?, setupCode? } -> 201, signed in
 *   POST /api/auth/signin    { username, password, remember } -> 200 { shopId, shopName, username }; 401 / 429
 *   POST /api/auth/demo      "Try demo shop": signed in to the demo shop in one tap
 *   POST /api/auth/signout   the session is deleted and the cookie cleared
 *   GET  /api/auth/me        { shopId, shopName, username, demo } or 401
 *
 * The session cookie "pharmi_session": HttpOnly; SameSite=Lax; Path=/; Max-Age (30 days or 12 hours); Secure on https.
 */
'use strict';
const accounts = require('../services/accounts');
const shops = require('../services/shops');
const { readJson } = require('../http/body');
const { sendJson } = require('../http/router');
const { HttpError } = require('../http/validate');
const { DEMO_SHOP } = require('../config');

const COOKIE = 'pharmi_session';

function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      try { return decodeURIComponent(part.slice(i + 1).trim()); } catch { return null; }
    }
  }
  return null;
}
const sessionToken = req => readCookie(req, COOKIE);

const isHttps = req => !!(req.socket && req.socket.encrypted) || /^https$/i.test(String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim());

function cookieHeader(req, token, maxAge) {
  return `${COOKIE}=${token ? encodeURIComponent(token) : ''}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}` + (isHttps(req) ? '; Secure' : '');
}

// The caller's address (the first X-Forwarded-For entry behind a proxy).
const clientIp = req => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || (req.socket && req.socket.remoteAddress) || '?';

// Answer with a new session cookie.
function signedIn(req, res, status, session, shop) {
  res.setHeader('Set-Cookie', cookieHeader(req, session.token, session.maxAge));
  sendJson(res, status, accounts.publicShop(shop));
  return status;
}

// New shops per address: at most 5 an hour (each one is a full copy of the catalogue on disk).
const signups = new Map();
function recentSignups(ip) {
  const now = accounts.clock.now();
  const recent = (signups.get(ip) || []).filter(t => now - t < 60 * 60 * 1000);
  signups.set(ip, recent);
  return recent;
}
function checkSignupRate(ip) {
  if (recentSignups(ip).length >= 5) throw Object.assign(new HttpError(429, 'Too many new accounts from here. Please try again in an hour.'), { code: 'too_many_signups' });
}

function register(r) {
  r.get('/api/auth/config', () => {
    const old = accounts.unclaimedShop();
    return { demo: DEMO_SHOP ? accounts.demoLogin() : null, claimable: !!old, claimShopName: old ? old.shopName : null };
  });

  r.post('/api/auth/signup', async ({ req, res }) => {
    const body = await readJson(req);
    const ip = clientIp(req);
    if (!body.claimExisting) checkSignupRate(ip);
    const { shop, created } = await accounts.signUp(body);
    if (created) { recentSignups(ip).push(accounts.clock.now()); await shops.createShopData(shop); }
    console.log(`[auth] ${created ? 'new shop' : 'claimed shop'} ${shop.id} "${shop.shopName}"`);
    return signedIn(req, res, 201, accounts.createSession(shop.id, body.remember !== false), shop);
  });

  r.post('/api/auth/signin', async ({ req, res }) => {
    const body = await readJson(req);
    const out = await accounts.signIn(body, clientIp(req));
    return signedIn(req, res, 200, out, out.shop);
  });

  r.post('/api/auth/demo', async ({ req, res }) => {
    const body = await readJson(req);
    const demo = DEMO_SHOP && accounts.findShop(accounts.DEMO_ID);
    if (!demo || demo.disabled) throw new HttpError(404, 'The demo shop is switched off on this server');
    return signedIn(req, res, 200, accounts.createSession(demo.id, body.remember !== false), demo);
  });

  r.post('/api/auth/signout', ({ req, res }) => {
    accounts.signOut(sessionToken(req));
    res.setHeader('Set-Cookie', cookieHeader(req, '', 0));
    return { ok: true };
  });

  r.get('/api/auth/me', ({ req }) => {
    const auth = accounts.sessionFor(sessionToken(req));
    if (!auth) throw Object.assign(new HttpError(401, 'Please sign in'), { code: 'auth_required' });
    return accounts.publicShop(auth.shop);
  });
}

module.exports = { register, sessionToken, readCookie, COOKIE };
