/*
 * hindi.test.js — Hindi (hi-IN) orders are read exactly like English ones: Devanagari brands transliterated and
 * matched by sound, Hindi number words / Devanagari digits as the strength, Hindi units (एमजी, पत्ते, गोली, शीशी),
 * and "a strength next to the brand is the strength, the number before the unit is the quantity".
 * Same reading + matching as the app (voice/reading.js -> screens/counter/order.js), on the demo shop and on a
 * new shop with nothing in stock (the whole catalogue).
 * Run:  node tests/hindi.test.js
 */
'use strict';
const P = require('../public/js/parser/index.js');
const { store } = require('../src/db/store');
const shops = require('../src/services/shops');
const matching = require('../src/services/matching');

let passed = 0, failed = 0;
const pending = [];
function test(name, fn) {
  pending.push(async () => {
    try { await fn(); passed++; console.log('PASS  ' + name); }
    catch (err) { failed++; console.log('FAIL  ' + name + '\n        ' + err.message); }
  });
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label || 'value'}: expected ${e}, got ${a}`);
}

// The app's path for one utterance: choose the reading, parse, decide per medicine.
// -> [{ brand, strength, qty, unit } | { ask: [brands] }]
async function order(text) {
  const lexicon = P.buildLexicon(matching.spotLexicon());
  const known = new Set(matching.knownBrandWords());
  const matchMany = async qs => qs.map(q => matching.match(q.q, q.strength));
  const best = await P.chooseReading([{ transcript: text, confidence: 0.9 }], { known, lexicon, matchMany });
  return P.parseOrder(best.text).map(seg => {
    if (seg.needName) return { name: true, qty: seg.qty };
    const spot = P.spotFor(seg, best.spots);
    if (spot) seg.spot = spot;
    const heard = spot && !spot.alias && spot.score < 1 ? matching.match(spot.heard, seg.strength) : null;
    const d = P.decideSpoken(matching.match(seg.spokenName, seg.strength), seg, heard);
    if (d.status === 'ok') return { brand: d.item.brand, strength: d.item.strength, qty: seg.qty, unit: seg.unit };
    return { ask: d.options.map(o => o.brand + (o.strength ? ' ' + o.strength : '')), qty: seg.qty };
  });
}
const line = (brand, strength, qty, unit) => ({ brand, strength, qty, unit: unit || 'pack' });
const expect = (text, lines) => async () => eq(await order(text), lines, text);

test('setup: the demo shop', () => { store.db = shops.demoDb(); matching.buildMatchIndex(); });

test('"डोलो 650 एमजी" -> Dolo 650', expect('डोलो 650 एमजी', [line('Dolo', '650', 1)]));
test('"डोलो 650 एमजी दो पत्ते" -> Dolo 650 x2 strips (650 = strength, दो = quantity)', expect('डोलो 650 एमजी दो पत्ते', [line('Dolo', '650', 2)]));
test('"डोलो छह सौ पचास मिलीग्राम दो पत्ते" -> Dolo 650 x2', expect('डोलो छह सौ पचास मिलीग्राम दो पत्ते', [line('Dolo', '650', 2)]));
test('"डोलो साढ़े छह सौ एक पत्ता" -> Dolo 650 x1', expect('डोलो साढ़े छह सौ एक पत्ता', [line('Dolo', '650', 1)]));
test('"पैन डी एक स्ट्रिप" -> Pan-D x1', expect('पैन डी एक स्ट्रिप', [line('Pan-D', '', 1)]));
test('"ऑगमेंटिन छह सौ पच्चीस" -> Augmentin 625', async () => {
  const r = await order('ऑगमेंटिन छह सौ पच्चीस');
  eq([r[0].brand, r[0].strength], ['Augmentin', '625']);
});
test('"Dolo 650 mg" (hi-IN speech in Latin letters) -> Dolo 650', expect('Dolo 650 mg', [line('Dolo', '650', 1)]));
test('Devanagari digits and units: "डोलो ६५० मि.ग्रा. तीन गोलियां" -> Dolo 650 x3 tablets',
  expect('डोलो ६५० मि.ग्रा. तीन गोलियां', [line('Dolo', '650', 3, 'tab')]));
test('mixed digits and words: "डोलो 6 सौ 50 दो पत्तों" -> Dolo 650 x2', expect('डोलो 6 सौ 50 दो पत्तों', [line('Dolo', '650', 2)]));
test('"डोलो छः सौ पचास एम जी दो पत्ते" (छः, "एम जी") -> Dolo 650 x2', expect('डोलो छः सौ पचास एम जी दो पत्ते', [line('Dolo', '650', 2)]));
test('common Hindi spellings: "ढोलो 650 दो पत्ते", "डोलू 650 दो पत्ते" -> Dolo 650 x2', async () => {
  eq(await order('ढोलो 650 दो पत्ते'), [line('Dolo', '650', 2)], 'ढोलो');
  eq(await order('डोलू 650 दो पत्ते'), [line('Dolo', '650', 2)], 'डोलू');
});
test('"क्रोसिन पांच सौ दो टैबलेट" -> Crocin 500 x2 tablets', expect('क्रोसिन पांच सौ दो टैबलेट', [line('Crocin', '500', 2, 'tab')]));
test('"अज़िथ्रल पांच सौ तीन गोली" -> Azithral 500 x3 tablets', expect('अज़िथ्रल पांच सौ तीन गोली', [line('Azithral', '500', 3, 'tab')]));
test('"टेल्मा चालीस एक पत्ता" -> Telma 40 x1', expect('टेल्मा चालीस एक पत्ता', [line('Telma', '40', 1)]));
test('"बेनाड्रिल एक शीशी" -> Benadryl x1 bottle', async () => {
  const r = await order('बेनाड्रिल एक शीशी');
  eq([r[0].brand, r[0].qty], ['Benadryl', 1]);
});
test('two medicines in Hindi: "डोलो 650 दो पत्ते और पैन डी एक स्ट्रिप"', expect('डोलो 650 दो पत्ते और पैन डी एक स्ट्रिप',
  [line('Dolo', '650', 2), line('Pan-D', '', 1)]));

test('new shop (whole catalogue, nothing stocked): "ऑगमेंटिन छह सौ पच्चीस" finds Augmentin 625', async () => {
  const cat = require('../src/services/catalogue').sharedCatalogue();
  const db = { stock: cat.items.slice(), bills: [], aliases: {}, purchases: [], sheets: [], reorder: [], priceChanges: [] };
  Object.defineProperty(db, 'catalogue', { value: cat, enumerable: false, writable: true, configurable: true });
  store.db = db;
  matching.buildMatchIndex();
  const r = await order('ऑगमेंटिन छह सौ पच्चीस');
  const first = r[0].brand ? r[0].brand + ' ' + r[0].strength : r[0].ask[0];
  eq(/^Augmentin 625/.test(first), true, JSON.stringify(r));
});
test('new shop: "डोलो छह सौ पचास मिलीग्राम दो पत्ते" -> Dolo 650 x2', expect('डोलो छह सौ पचास मिलीग्राम दो पत्ते', [line('Dolo', '650', 2)]));

(async () => {
  for (const run of pending) await run();
  console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
  process.exit(failed ? 1 : 0);
})();
