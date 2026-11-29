/*
 * app.js — puts the server together: every route, the static files, the request log, and sign-in.
 *   createServer()   the http.Server (server.js starts it; services/shops.setup() must have run)
 *
 * Every /api route except /api/health and /api/auth/* needs a signed-in shop (cookie "pharmi_session"):
 * the request runs inside that shop (store.withShop), so it reads and writes only that shop's data.
 * Without a valid session the answer is 401 { code: "auth_required" }. Static files never need sign-in.
 *   loadForTools()   the same stock and indexes without a server or any file writes (tools/benchmark.js)
 */
'use strict';
const http = require('http');
const fs = require('fs');
const { URL } = require('url');
const { createRouter, sendJson, logRequest } = require('./http/router');
const { serveStatic } = require('./http/static');
const { store, migrate, freshDb, withShop } = require('./db/store');
const accounts = require('./services/accounts');
const shops = require('./services/shops');
const { sessionToken } = require('./routes/auth');
const { buildIndexes } = require('./services/indexes');
const { DB_PATH } = require('./config');

const ROUTES = ['auth', 'catalogue', 'stock', 'match', 'salt', 'bills', 'sales', 'purchases', 'purchaseBills', 'alerts', 'sheets', 'settings', 'export'];

function createApi() {
  const router = createRouter();
  ROUTES.forEach(name => require('./routes/' + name).register(router));
  return router;
}

function createServer() {
  const api = createApi();
  const server = http.createServer(async (req, res) => {
    const t0 = process.hrtime.bigint();
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { return sendJson(res, 400, { error: 'bad URL', code: 'bad_request' }); }
    let status;
    try {
      status = url.pathname === '/api' || url.pathname.startsWith('/api/') ? await handleApi(api, req, res, url) : await serveStatic(req, res, url);
    } catch (err) {
      console.error('[http]', req.method, url.pathname, err);
      if (!res.headersSent) sendJson(res, 500, { error: 'Something went wrong', code: 'server_error' });
      status = 500;
    }
    logRequest(req, url, status, t0);
  });
  // A malformed request must never take the server down: answer 400 and close that socket only.
  server.on('clientError', (err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    else socket.destroy();
  });
  return server;
}

const isPublicApi = p => p === '/api/health' || p === '/api/health/' || p.startsWith('/api/auth/');

// One API request: public routes as they are; the rest inside the signed-in shop, or 401.
async function handleApi(api, req, res, url) {
  if (isPublicApi(url.pathname)) return api.handle(req, res, url);
  const auth = accounts.sessionFor(sessionToken(req));
  if (!auth) {
    req.resume();
    sendJson(res, 401, { error: 'Please sign in', code: 'auth_required' });
    return 401;
  }
  const shop = shops.acquire(auth.shop.id);
  shop.active++;
  try {
    req.auth = auth;
    return await withShop(shop, () => api.handle(req, res, url));
  } finally {
    shop.active--;
    shop.usedAt = Date.now();
  }
}

// Load the stock the server would use (db.json if present, else the source data) and build the indexes,
// without writing any file. Shop-taught aliases are left out, so a benchmark measures the matcher itself.
function loadForTools() {
  let db = null;
  try {
    if (fs.existsSync(DB_PATH)) { db = JSON.parse(fs.readFileSync(DB_PATH, 'utf8')); migrate(db); db.source = 'db.json'; }
  } catch { db = null; /* unreadable: fall back to the source data */ }
  if (!db) db = freshDb();
  db.aliases = {};
  store.db = db;
  buildIndexes();
  return { source: db.source, stock: db.stock, saltNames: require('./services/salt').getSaltNames() };
}

module.exports = { createServer, createApi, loadForTools };
