/*
 * body.js — read request bodies with a size limit (413 when over it).
 */
'use strict';
const { MAX_BODY } = require('../config');
const { HttpError } = require('./validate');

// The raw body as a Buffer, refusing anything over `limit` bytes.
function readBuffer(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0, tooBig = false;
    const chunks = [];
    req.on('data', chunk => {
      if (tooBig) return;
      size += chunk.length;
      if (size > limit) { tooBig = true; chunks.length = 0; return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!tooBig) return resolve(Buffer.concat(chunks));
      const mb = limit >= 1024 * 1024 ? `${Math.round(limit / 1024 / 1024)} MB` : `${Math.round(limit / 1024)} KB`;
      reject(new HttpError(413, `request body over ${mb}`));
    });
    req.on('error', reject);
  });
}

// A text body (CSV uploads).
async function readText(req, limit) {
  return (await readBuffer(req, limit)).toString('utf8');
}

// A JSON body; an empty body is {}.
async function readJson(req, limit) {
  const text = (await readBuffer(req, limit || MAX_BODY)).toString('utf8');
  if (!text.trim()) return {};
  try { return JSON.parse(text); } catch { throw new HttpError(400, 'invalid JSON'); }
}

module.exports = { readBuffer, readText, readJson };
