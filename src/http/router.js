/*
 * router.js — a tiny method + path router with one error handler and a request log.
 *
 *   const r = createRouter();
 *   r.get('/api/stock/:id', async ({ params, query, req, res }) => ({ ... }));   // a returned value is sent as JSON 200
 *   r.post('/api/bills', async ctx => send(ctx.res, 201, bill));                  // or answer yourself
 *
 * Routes are tried in the order they were added (add literal paths before :param ones).
 * Any thrown HttpError becomes { error, code } with its status; anything else is logged and becomes 500.
 */
'use strict';
const { HttpError } = require('./validate');
const { QUIET } = require('../config');

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

// A file download (xlsx, csv, json backup).
function sendFile(res, buffer, type, fileName) {
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Disposition': `attachment; filename="${fileName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    'Content-Length': buffer.length, 'Cache-Control': 'no-store'
  });
  res.end(buffer);
}

// The consistent error answer.
function sendError(res, err) {
  const status = err instanceof HttpError ? err.status : 500;
  const body = status === 500
    ? { error: 'Something went wrong', code: 'server_error' }
    : { error: err.message, code: err.code, ...(err.extra || {}) };
  if (!res.headersSent) sendJson(res, status, body);
  else if (!res.writableEnded) res.end();
  return status;
}

// "/api/bills/:no/convert" -> { re, keys }
function compile(pattern) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/\/:(\w+)/g, (m, k) => { keys.push(k); return '/([^/]+)'; }) + '/?$');
  return { re, keys };
}

function createRouter() {
  const routes = [];
  const add = method => (pattern, handler) => { routes.push({ method, pattern, handler, ...compile(pattern) }); };

  // Answer one API request. Returns the status sent.
  async function handle(req, res, url) {
    const path = url.pathname.replace(/\/+$/, '') || '/';
    try {
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = r.re.exec(path);
        if (!m) continue;
        const params = {};
        r.keys.forEach((k, i) => {
          try { params[k] = decodeURIComponent(m[i + 1]); } catch { throw new HttpError(400, 'bad URL'); }
        });
        const out = await r.handler({ req, res, url, params, query: url.searchParams });
        if (!res.headersSent && out !== undefined) sendJson(res, 200, out);
        return res.statusCode;
      }
      throw new HttpError(404, `no API route ${req.method} ${url.pathname}`);
    } catch (err) {
      const status = sendError(res, err);
      if (status === 500) console.error('[api]', req.method, url.pathname, err);
      if (status === 413) req.resume();          // stop reading an oversized upload
      return status;
    }
  }

  return { get: add('GET'), post: add('POST'), put: add('PUT'), patch: add('PATCH'), delete: add('DELETE'), handle, routes };
}

// One line per request: "GET /api/match 200 4 ms". Health checks (every 30 s in Docker) are not logged.
function logRequest(req, url, status, t0) {
  if (QUIET || url.pathname === '/api/health') return;
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  console.log(`${req.method} ${url.pathname} ${status} ${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms`);
}

module.exports = { createRouter, sendJson, sendFile, sendError, logRequest };
