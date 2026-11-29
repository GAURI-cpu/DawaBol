/*
 * validate.js — the API's error type and small input helpers.
 * Every error answer has one shape: { error: "readable message", code: "bad_request" | "not_found" | ... }.
 */
'use strict';

const CODES = { 400: 'bad_request', 401: 'auth_required', 403: 'forbidden', 404: 'not_found', 405: 'method_not_allowed', 409: 'conflict', 413: 'too_large', 429: 'too_many_requests',
  501: 'not_implemented', 500: 'server_error' };

class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.code = CODES[status] || 'error';
    this.extra = extra || null;     // more fields for the JSON answer (e.g. the existing item on a 409)
  }
}

const bad = message => new HttpError(400, message);
const notFound = message => new HttpError(404, message);

const round2 = n => Math.round(n * 100) / 100;
const round4 = n => Math.round(n * 10000) / 10000;

// A short text field: trimmed, single spaces, at most `max` characters.
function cleanText(v, max) { return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max); }

// A spoken strength as digits with its decimal point ("0.5" stays "0.5", "650mg" -> "650").
function cleanStrength(v) {
  return String(v == null ? '' : v).replace(/[^\d.]/g, '').replace(/^\.+|\.+$/g, '');
}

// ?limit= as a number between 1 and max (default 200).
function clampLimit(value, fallback, max) {
  const n = parseInt(value, 10);
  return n > 0 ? Math.min(n, max || 200) : fallback;
}

// A finite number or null ("" / null / undefined / "abc" -> null), rounded to paise.
const num = v => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? null : round2(Number(v)));

// A number > 0 (or >= 0 with allowZero), else a 400 with "<label> must be ...".
function positive(v, label, allowZero) {
  const n = Number(v);
  if (!Number.isFinite(n) || (allowZero ? n < 0 : n <= 0)) throw bad(`${label} must be ${allowZero ? '0 or more' : 'greater than 0'}`);
  return n;
}

// The body must hold a non-empty array `key` of at most `max` entries.
function list(body, key, max) {
  const value = body && body[key];
  if (!Array.isArray(value) || !value.length) throw bad(`${key} must be a non-empty array`);
  if (value.length > max) throw bad(`at most ${max} ${key}`);
  return value;
}

const EXPIRY_RE = /^\d{4}-(0[1-9]|1[0-2])$/;      // "2028-03"

module.exports = { HttpError, bad, notFound, round2, round4, cleanText, cleanStrength, clampLimit, num, positive, list, EXPIRY_RE };
