/*
 * numbers.test.js — the general number parser (parser/text.js readNumberPhrase / parseNumber) checked exhaustively
 * against a reverse generator (parser/numbers.js): every n from 1 to 1000 and 1000..10000 in steps of 50 in Hindi
 * words (and every spelling variant of 0–99), the same in English, Devanagari digits, mixed digits + words,
 * साढ़े / सवा / पौने / डेढ़ / ढाई / आधा, and decimals (पॉइंट / दशमलव). Must be 100 %.
 * Run:  node tests/numbers.test.js
 */
'use strict';
const P = require('../public/js/parser/index.js');
const N = require('../public/js/parser/numbers.js');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('PASS  ' + name); }
  catch (err) { failed++; console.log('FAIL  ' + name + '\n        ' + err.message); }
}

// Check many (text, expected) pairs; report how many were checked and the first failures.
function sweep(cases) {
  const bad = [];
  for (const [text, want] of cases) {
    const got = P.parseNumber(text);
    if (got !== want) bad.push(`"${text}" -> ${got} (want ${want})`);
  }
  if (bad.length) throw new Error(`${bad.length} of ${cases.length} wrong, e.g. ${bad.slice(0, 5).join('; ')}`);
  return cases.length;
}
const counts = {};
const range = (a, b, step) => { const out = []; for (let n = a; n <= b; n += step || 1) out.push(n); return out; };
const DEV_DIGITS = '०१२३४५६७८९';
const toDevDigits = n => String(n).split('').map(d => DEV_DIGITS[+d]).join('');

test('Hindi words: every n from 1 to 1000', () => { counts.hindi1000 = sweep(range(1, 1000).map(n => [N.hindiWords(n), n])); });
test('Hindi words: 1000 to 10000 in steps of 50', () => { counts.hindiThousands = sweep(range(1000, 10000, 50).map(n => [N.hindiWords(n), n])); });
test('Hindi words: every spelling variant of 0–99 (छह / छः / छे, पैंतालीस / पैंतालिस ...), alone and after सौ', () => {
  const cases = [];
  N.HINDI_0_99.forEach((list, n) => list.forEach(w => {
    cases.push([w, n]);
    if (n > 0) cases.push(['तीन सौ ' + w, 300 + n]);
  }));
  counts.variants = sweep(cases);
});
test('Hindi words with variant spellings throughout, 1..1000', () => {
  counts.hindiVariant = sweep(range(1, 1000).map(n => [N.hindiWords(n, 1), n]));
});
test('English words: every n from 1 to 1000, and 1000..10000 step 50', () => {
  counts.english = sweep(range(1, 1000).map(n => [N.englishWords(n), n]).concat(range(1000, 10000, 50).map(n => [N.englishWords(n), n])));
});
test('English shorthand: "six fifty" = 650, "one twenty" = 120, "six twenty five" = 625 (X YZ for 1..9 × 10..99)', () => {
  const cases = [];
  for (let h = 1; h <= 9; h++) for (let r = 10; r <= 99; r++) cases.push([N.englishWords(h) + ' ' + N.englishWords(r), h * 100 + r]);
  counts.englishShort = sweep(cases);
});
test('digits: ASCII and Devanagari (६५० = 650), 0..10000', () => {
  counts.digits = sweep(range(0, 10000).flatMap(n => [[String(n), n], [toDevDigits(n), n]]));
});
test('mixed digits and words: "6 सौ 50", "६ सौ ५०", "six सौ fifty", "2 हज़ार 5 सौ"', () => {
  const cases = [];
  for (let h = 1; h <= 9; h++) for (let r = 1; r <= 99; r++) {
    const n = h * 100 + r;
    cases.push([`${h} सौ ${r}`, n], [`${toDevDigits(h)} सौ ${toDevDigits(r)}`, n], [`${N.englishWords(h)} सौ ${N.englishWords(r)}`, n]);
  }
  cases.push(['2 हज़ार 5 सौ', 2500], ['एक हज़ार 250', 1250], ['10 हजार', 10000]);
  counts.mixed = sweep(cases);
});
test('fractions: साढ़े X = X + 0.5, सवा X = X + 0.25, पौने X = X − 0.25 (X = 1..99, and × सौ / हज़ार)', () => {
  const cases = [];
  for (let x = 1; x <= 99; x++) {
    const w = N.hindiWords(x);
    cases.push([`साढ़े ${w}`, x + 0.5], [`सवा ${w}`, x + 0.25]);
    if (x >= 2) cases.push([`पौने ${w}`, x - 0.25]);
  }
  for (let x = 1; x <= 9; x++) {
    const w = N.hindiWords(x);
    cases.push([`साढ़े ${w} सौ`, (x + 0.5) * 100], [`सवा ${w} सौ`, (x + 0.25) * 100], [`साढ़े ${w} हज़ार`, (x + 0.5) * 1000]);
    if (x >= 2) cases.push([`पौने ${w} सौ`, (x - 0.25) * 100]);
  }
  cases.push(['सवा सौ', 125], ['पौने सौ', 75], ['साढ़े छह सौ', 650], ['साढ़े तीन', 3.5], ['sadhe chhah sau', 650], ['sava sau', 125]);
  counts.fractions = sweep(cases);
});
test('डेढ़ = 1.5, ढाई = 2.5, आधा = 0.5, with सौ / हज़ार', () => {
  counts.halves = sweep([['डेढ़', 1.5], ['ढाई', 2.5], ['आधा', 0.5], ['डेढ़ सौ', 150], ['ढाई सौ', 250], ['डेढ़ हज़ार', 1500],
    ['ढाई हज़ार', 2500], ['dedh', 1.5], ['dhai sau', 250], ['aadha', 0.5]]);
});
test('decimals: "ज़ीरो पॉइंट पांच" = 0.5, "X दशमलव Y" for X, Y = 0..9, "two point five"', () => {
  const cases = [['ज़ीरो पॉइंट पांच', 0.5], ['zero point five', 0.5], ['two point five', 2.5], ['शून्य दशमलव दो पांच', 0.25]];
  for (let x = 0; x <= 9; x++) for (let y = 0; y <= 9; y++) {
    cases.push([`${N.hindiWords(x)} पॉइंट ${N.hindiWords(y)}`, x + y / 10], [`${N.hindiWords(x)} दशमलव ${N.hindiWords(y)}`, x + y / 10]);
  }
  counts.decimals = sweep(cases);
});

const total = Object.values(counts).reduce((a, b) => a + b, 0);
console.log(`\nnumber forms checked: ${total} (${Object.entries(counts).map(([k, v]) => k + ' ' + v).join(', ')})`);
console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
process.exit(failed ? 1 : 0);
