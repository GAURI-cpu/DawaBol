/*
 * i18n.test.js — the three languages are complete: every key in English / Hinglish / Hindi, no empty text,
 * the same {placeholders}, and every label the code or the page uses exists.
 * Run:  node tests/i18n.test.js
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const load = l => require(`../public/js/i18n/${l}.js`).default;
const LANGS = { en: load('en'), hinglish: load('hinglish'), hi: load('hi') };

let passed = 0, failed = 0;
function test(name, fn) {
  try { const info = fn(); passed++; console.log('PASS  ' + name + (info ? '\n        ' + info : '')); }
  catch (err) { failed++; console.log('FAIL  ' + name + '\n        ' + err.message); }
}
const list = a => a.slice(0, 12).join(', ') + (a.length > 12 ? ` … (+${a.length - 12})` : '');

test('every key exists in all 3 languages (no missing, no extra)', () => {
  const all = new Set(Object.values(LANGS).flatMap(d => Object.keys(d)));
  const problems = [];
  for (const [lang, dict] of Object.entries(LANGS)) {
    const missing = [...all].filter(k => !(k in dict));
    if (missing.length) problems.push(`${lang} is missing ${list(missing)}`);
  }
  if (problems.length) throw new Error(problems.join('; '));
  return `${all.size} keys × 3 languages`;
});

test('no empty labels', () => {
  const empty = [];
  for (const [lang, dict] of Object.entries(LANGS)) {
    for (const [k, v] of Object.entries(dict)) if (k !== 'heardEmpty' && (typeof v !== 'string' || !v.trim())) empty.push(`${lang}.${k}`);
  }
  if (empty.length) throw new Error(list(empty));
});

test('the same {placeholders} in every language', () => {
  const vars = s => [...String(s).matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort().join(',');
  const bad = Object.keys(LANGS.en).filter(k => vars(LANGS.hinglish[k]) !== vars(LANGS.en[k]) || vars(LANGS.hi[k]) !== vars(LANGS.en[k]));
  if (bad.length) throw new Error(list(bad.map(k => `${k} (${vars(LANGS.en[k])})`)));
});

test('every label used in the code and the page exists', () => {
  const files = [];
  (function walk(d) {
    for (const f of fs.readdirSync(d)) {
      const p = path.join(d, f);
      if (fs.statSync(p).isDirectory()) { if (f !== 'i18n' && f !== 'parser') walk(p); } else if (f.endsWith('.js')) files.push(p);
    }
  })(path.join(ROOT, 'public', 'js'));
  const used = new Set();
  for (const f of files) {
    const s = fs.readFileSync(f, 'utf8');
    // t('key'), t(cond ? 'a' : 'b'), i18n: 'key' and the key arguments of the settings / first-run helpers
    // In t(...) a key is a quoted word that is not compared (=== 'x') and not glued to a variable ('pay_' + mode).
    for (const m of s.matchAll(/\bt\(([^()]*?)(?:,\s*\{|\))/g)) {
      for (const k of m[1].matchAll(/(===?\s*|!==?\s*|\+\s*)?'([A-Za-z][A-Za-z0-9_]*)'(\s*\+)?/g)) if (!k[1] && !k[3]) used.add(k[2]);
    }
    for (const m of s.matchAll(/(?:i18n|labelI18n|placeholderI18n):\s*'([A-Za-z0-9_]+)'/g)) used.add(m[1]);
    // Settings / first-run helpers: label keys are camelCase or snake_case ('setShopName', 'mode_normal').
    for (const m of s.matchAll(/\b(?:note|field|radios|stepFrame)\(([^)]*)\)/g)) for (const k of m[1].matchAll(/'([a-z]+(?:[A-Z_][A-Za-z0-9_]*)+)'/g)) used.add(k[1]);
  }
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  for (const m of html.matchAll(/data-i18n(?:-aria|-placeholder)?="([A-Za-z0-9_]+)"/g)) used.add(m[1]);
  // Helper arguments that are values, not labels.
  ['shopName', 'address', 'phone', 'dl', 'gstin', 'upi', 'gst', 'paper', 'speech', 'autosave', 'round', 'silence', 'limit',
    'normal', 'discreet', 'silent', 'counter', 'bill', 'tap', 'hold', 'voice-mode', 'main-screen', 'mic-mode', 'packSize', 'gstRate'].forEach(k => used.delete(k));
  const missing = [...used].filter(k => !(k in LANGS.en));
  if (missing.length) throw new Error('missing in en.js: ' + list(missing));
  return `${used.size} labels used`;
});

test('dynamic keys have every variant (pay_*, mode_*, helpGroup_*, cmd_*, food_*)', () => {
  const P = require('../public/js/parser/index.js');
  const need = [...['cash', 'upi', 'card', 'udhaar'].map(m => 'pay_' + m), ...['normal', 'discreet', 'silent'].flatMap(m => ['mode_' + m, 'modeHint_' + m, 'modeToast_' + m]),
    ...P.helpGroups().map(g => 'helpGroup_' + g.group), ...P.helpGroups().flatMap(g => g.items.map(i => 'cmd_' + i.action)),
    ...['before', 'after', 'empty'].map(f => 'food_' + f), ...['counter', 'stock', 'alerts', 'today', 'sheet'].map(v => 'tab' + v[0].toUpperCase() + v.slice(1))];
  const missing = [...new Set(need)].filter(k => !(k in LANGS.en));
  if (missing.length) throw new Error(list(missing));
});

console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
process.exit(failed ? 1 : 0);
