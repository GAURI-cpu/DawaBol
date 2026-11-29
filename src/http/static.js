/*
 * static.js — files from /public (GET and HEAD only): path-traversal protection, ETags, gzip for text files.
 * Returns the status sent so the request log can show it.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { PUBLIC_DIR } = require('../config');

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm', '.gz': 'application/octet-stream',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webp': 'image/webp',
  '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2', '.mp3': 'audio/mpeg', '.wav': 'audio/wav'
};

const COMPRESS = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.webmanifest', '.txt']);
const gzCache = new Map();   // file -> { key, buf }
async function gzipped(file, st) {
  const key = st.size + ':' + st.mtimeMs;
  const hit = gzCache.get(file);
  if (hit && hit.key === key) return hit.buf;
  const buf = zlib.gzipSync(await fs.promises.readFile(file), { level: 9 });
  gzCache.set(file, { key, buf });
  return buf;
}

function plain(res, status, text) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text);
  return status;
}

function serveStatic(req, res, url) {
  return new Promise(resolve => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return resolve(plain(res, 405, 'Method not allowed'));
    let rel;
    try { rel = decodeURIComponent(url.pathname); } catch { return resolve(plain(res, 400, 'Bad request')); }
    if (rel === '/') rel = '/index.html';
    const file = path.resolve(PUBLIC_DIR, '.' + rel);
    if (rel.includes('\0') || (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + path.sep))) {
      return resolve(plain(res, 403, 'Forbidden'));
    }
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) return resolve(plain(res, 404, 'Not found'));
      const ext = path.extname(file).toLowerCase();
      const headers = {
        'Content-Type': TYPES[ext] || 'application/octet-stream',
        // The page and its modules change with each release: the browser checks for a newer copy (ETag).
        'Cache-Control': ext === '.html' || ext === '.js' || ext === '.mjs' || ext === '.css' ? 'no-cache' : 'public, max-age=86400',
        ETag: `"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`,
        Vary: 'Accept-Encoding'
      };
      if (req.headers['if-none-match'] === headers.ETag) { res.writeHead(304, headers); res.end(); return resolve(304); }
      // Text files go out gzipped (about a third of their size), compressed once and kept in memory.
      if (COMPRESS.has(ext) && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
        return gzipped(file, st).then(buf => {
          res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': buf.length });
          res.end(req.method === 'HEAD' ? undefined : buf);
          resolve(200);
        }, () => resolve(plain(res, 500, 'Could not read file')));
      }
      res.writeHead(200, { ...headers, 'Content-Length': st.size });
      if (req.method === 'HEAD') { res.end(); return resolve(200); }
      const stream = fs.createReadStream(file);
      stream.on('error', e => { console.error('[static]', file, e.message); res.destroy(); });
      stream.on('end', () => resolve(200));
      stream.pipe(res);
    });
  });
}

module.exports = { serveStatic, TYPES };
