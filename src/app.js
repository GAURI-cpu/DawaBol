/*
 * app.js — puts the server together: every route, the static files, the request log.
 *   createServer()   the http.Server (server.js starts it)
 *   loadForTools()   the same stock and indexes without a server or any file writes (tools/benchmark.js)
 */
'use strict';
const http = require('http');
const fs = require('fs');
const { URL } = require('url');
const { createRouter, sendJson, logRequest } = require('./http/router');
const { serveStatic } = require('./http/static');
const { store, migrate, freshDb } = require('./db/store');
const { buildIndexes } = require('./services/indexes');
const { DB_PATH } = require('./config');

const ROUTES = ['catalogue', 'stock', 'match', 'salt', 'bills', 'sales', 'purchases', 'purchaseBills', 'alerts', 'sheets', 'settings', 'export'];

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
      status = url.pathname === '/api' || url.pathname.startsWith('/api/') ? await api.handle(req, res, url) : await serveStatic(req, res, url);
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
