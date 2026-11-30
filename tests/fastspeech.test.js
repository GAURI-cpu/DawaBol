/*
 * fastspeech.test.js — fast, natural counter speech read by sound (public/js/parser/spot.js + reading.js):
 * recognizer punctuation ignored, misheard quantity / unit words, brands merged or split by the recognizer,
 * several medicines in one breath, Devanagari, speech alternatives, the shop's stock first, aliases learned
 * after "Kaun sa?", and the safety rule: a wrong medicine is never added silently.
 * Uses the REAL shared catalogue (~2.4 lakh medicines) with the real server matcher, as the app does.
 * Run:  node tests/fastspeech.test.js
 */
'use strict';
const P = require('../public/js/parser/index.js');
const { store } = require('../src/db/store');
const { sharedCatalogue } = require('../src/services/catalogue');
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

// Catalogue ids used below.
const ID = {
  DOLO650: 'M055524', PAND: 'M165329', AZITHRAL500: 'M000002', MONTAIRLC: 'M127050', MOXIKINDCV625: 'M127053',
  CROCINADV: 'M032324', CROCIN1000: 'M034143', AZEE500: 'M000008', CALPOL500: 'M032328', TELMA40: 'M204716', ALLEGRA120: 'M000004',
  AUGMENTIN625: 'M000001', ZERODOLSP: 'M234776', PANTOPD: 'M165341', ASCORILLS: 'M000003', COMBIFLAM: 'M032312',
  MEFTALSPAS: 'M127048', CETZINE: 'M032342', ECOSPRIN75: 'M068986', PAN40: 'M165328'
};
// What a typical shop has received (its own stock: tier 0 for spotting, +0.15 ranking prior).
const STOCKED = [ID.DOLO650, ID.PAND, ID.AZITHRAL500, ID.MONTAIRLC, ID.MOXIKINDCV625, ID.CROCINADV, ID.AZEE500, ID.CALPOL500,
  ID.TELMA40, ID.ALLEGRA120, ID.AUGMENTIN625, ID.ZERODOLSP, ID.PANTOPD, ID.ASCORILLS, ID.COMBIFLAM, ID.MEFTALSPAS, ID.ECOSPRIN75];

const cat = sharedCatalogue();
// noPurchases: the stock is the shop's own (an import, the demo shop) with no purchase bills on record.
function useShop(stocked, aliases, noPurchases) {
  const db = { stock: cat.items.slice(), bills: [], aliases: Object.assign({}, aliases || {}), sheets: [], reorder: [], priceChanges: [],
    purchases: stocked.length && !noPurchases ? [{ purchaseNo: 1, lines: stocked.map(id => ({ id, qty: 20 })) }] : [] };
  Object.defineProperty(db, 'catalogue', { value: cat, enumerable: false, writable: true, configurable: true });
  store.db = db;
  matching.buildMatchIndex();
  // Stocked items are the shop's own copies with stock on hand.
  for (const id of stocked) { const it = matching.getItem(id); it.stock = 20; }
}
const matchMany = async queries => queries.map(q => matching.match(q.q, q.strength));

// What the counter does with an utterance: choose the reading (all alternatives, by sound), parse it,
// then decide per medicine. Returns the chosen text and one line per medicine:
//   { id, qty, unit }        added without a question
//   { ask: [ids], qty }      a "Kaun sa?" card (first = best guess); nothing added
//   { name: true, qty }      "Kaunsi dawai?" (a quantity with no medicine)
async function order(text, alternatives) {
  const lex = matching.spotLexicon();
  const lexicon = P.buildLexicon(lex);
  const known = new Set(matching.knownBrandWords());
  const alts = alternatives || [{ transcript: text, confidence: 0.9 }];
  const best = await P.chooseReading(alts, { known, lexicon, matchMany });
  const lines = P.parseOrder(best.text).map(seg => {
    if (seg.needName) return { name: true, qty: seg.qty };
    const spot = P.spotFor(seg, best.spots);
    if (spot) seg.spot = spot;
    const heard = spot && !spot.alias && spot.score < 1 ? matching.match(spot.heard, seg.strength) : null;
    const d = P.decideSpoken(matching.match(seg.spokenName, seg.strength), seg, heard);
    if (d.status === 'ok') return { id: d.item.id, qty: seg.qty, unit: seg.unit };
    return { ask: (d.options || []).map(o => o.id), qty: seg.qty, seg };
  });
  return { text: best.text, lines };
}
// Only the added ids + quantities (and asks as "?first").
const short = r => r.lines.map(l => (l.name ? 'name?' : l.ask ? '?' + (l.ask[0] || '-') : l.id) + 'x' + l.qty + (l.unit === 'tab' ? 'tab' : ''));
const expectLines = async (text, expected, alts) => {
  const r = await order(text, alts);
  eq(short(r), expected, `"${text}" -> "${r.text}"`);
  return r;
};

/* ---------------- The shop with its usual stock ---------------- */

test('setup: the shop with its stock', () => useShop(STOCKED));

test('"Pan, D Extrap." (recognizer split Pan-D and glued "ek strip") -> Pan-D x1, never "Pan" + "Dextra"', () =>
  expectLines('Pan, D Extrap.', [ID.PAND + 'x1']));
test('"Pan D, Extrap." -> Pan-D x1', () => expectLines('Pan D, Extrap.', [ID.PAND + 'x1']));
test('"Pan-D ek strip" as said -> Pan-D x1', () => expectLines('Pan-D ek strip', [ID.PAND + 'x1']));
test('"Pandey ek strip" -> Pan-D x1 (the shop stocks Pan-D)', () => expectLines('Pandey ek strip', [ID.PAND + 'x1']));
test('"pandi ek strip" (Pandi 40mg is a real brand; the shop stocks Pan-D) -> asked, Pan-D first, nothing added', async () => {
  const r = await order('pandi ek strip');
  eq([r.lines.length, r.lines[0].ask[0], r.lines[0].qty], [1, ID.PAND, 1]);
});
test('"pan di ek strip" (letter name said apart) -> Pan-D x1', () => expectLines('pan di ek strip', [ID.PAND + 'x1']));
test('"Pan D do strap" (strip misheard) -> Pan-D x2', () => expectLines('Pan D do strap', [ID.PAND + 'x2']));
test('"x trip pan d" -> Pan-D x1', () => expectLines('x trip pan d', [ID.PAND + 'x1']));
test('"dolo 650 do patte pan d ek strip" -> Dolo 650 x2, Pan-D x1', () =>
  expectLines('dolo 650 do patte pan d ek strip', [ID.DOLO650 + 'x2', ID.PAND + 'x1']));
test('one breath: "dolo 650 do patte pan d ek strip azithral 500 teen goli" -> 3 items', () =>
  expectLines('dolo 650 do patte pan d ek strip azithral 500 teen goli', [ID.DOLO650 + 'x2', ID.PAND + 'x1', ID.AZITHRAL500 + 'x3tab']));
test('one breath, recognizer commas in odd places: "Dolo 650 do, patte Pan, D ek strip." -> 2 items', () =>
  expectLines('Dolo 650 do, patte Pan, D ek strip.', [ID.DOLO650 + 'x2', ID.PAND + 'x1']));
test('"do patte dolo" (quantity first, no strength) -> Dolo 650 x2 (the shop\'s Dolo, strips not drops)', () =>
  expectLines('do patte dolo', [ID.DOLO650 + 'x2']));
test('"Dolo 650, do patte." -> Dolo 650 x2', () => expectLines('Dolo 650, do patte.', [ID.DOLO650 + 'x2']));
test('"dolo six fifty do patte" -> Dolo 650 x2', () => expectLines('dolo six fifty do patte', [ID.DOLO650 + 'x2']));
test('"dolodo patte 650" (glued quantity) -> Dolo 650 x2', () => expectLines('dolodo patte 650', [ID.DOLO650 + 'x2']));
test('"azithral 500 teen goli" -> Azithral 500 tablet x3 tablets (never the injection)', () =>
  expectLines('azithral 500 teen goli', [ID.AZITHRAL500 + 'x3tab']));
test('"teen goli azithral 500" -> Azithral 500 x3 tablets', () => expectLines('teen goli azithral 500', [ID.AZITHRAL500 + 'x3tab']));
test('"montair LC do patta" -> Montair-LC x2', () => expectLines('montair LC do patta', [ID.MONTAIRLC + 'x2']));
test('"montairlc do patta" (merged) -> Montair-LC x2', () => expectLines('montairlc do patta', [ID.MONTAIRLC + 'x2']));
test('"montair el si do patta" (letter names) -> Montair-LC x2', () => expectLines('montair el si do patta', [ID.MONTAIRLC + 'x2']));
test('"moxikind cv ek strip aur crocin do" -> Moxikind-CV 625 x1; Crocin asked (Crocin Advance offered), not guessed', async () => {
  const r = await order('moxikind cv ek strip aur crocin do');
  eq(r.lines[0].id, ID.MOXIKINDCV625, 'moxikind');
  eq(r.lines.length, 2, 'two items');
  eq([!!r.lines[1].ask, r.lines[1].ask.includes(ID.CROCINADV), r.lines[1].qty], [true, true, 2], 'crocin asked with Advance');
});
test('Devanagari "डोलो 650 दो पत्ते" -> Dolo 650 x2', () => expectLines('डोलो 650 दो पत्ते', [ID.DOLO650 + 'x2']));
test('Devanagari "पैन डी एक स्ट्रिप" -> Pan-D x1', () => expectLines('पैन डी एक स्ट्रिप', [ID.PAND + 'x1']));
test('"do dolo teen azee" -> Dolo 650 x2, Azee 500 x3', () => expectLines('do dolo teen azee', [ID.DOLO650 + 'x2', ID.AZEE500 + 'x3']));
test('"dolo 650 calpol 500" (no quantities, no "aur") -> two medicines', () =>
  expectLines('dolo 650 calpol 500', [ID.DOLO650 + 'x1', ID.CALPOL500 + 'x1']));
test('"a strip dolo 650" -> Dolo 650 x1', () => expectLines('a strip dolo 650', [ID.DOLO650 + 'x1']));
test('"telma 40 ek patta then allegra 120 do patte" -> Telma 40 x1, Allegra 120 x2', () =>
  expectLines('telma 40 ek patta then allegra 120 do patte', [ID.TELMA40 + 'x1', ID.ALLEGRA120 + 'x2']));
test('"zerodol sp ek strip plus ecosprin 75 do patte" -> Zerodol-SP x1, Ecosprin 75 x2', () =>
  expectLines('zerodol sp ek strip plus ecosprin 75 do patte', [ID.ZERODOLSP + 'x1', ID.ECOSPRIN75 + 'x2']));
test('"augmentin 625 do patte aur pan d" -> Augmentin 625 x2, Pan-D x1', () =>
  expectLines('augmentin 625 do patte aur pan d', [ID.AUGMENTIN625 + 'x2', ID.PAND + 'x1']));
test('"pantop d do patte" stays Pantop-D (not Pan-D) -> x2', () => expectLines('pantop d do patte', [ID.PANTOPD + 'x2']));
test('"ascoril ls ek bottle" -> Ascoril LS syrup x1', () => expectLines('ascoril ls ek bottle', [ID.ASCORILLS + 'x1']));
test('"combiflam ek patta meftal spas do patte" -> Combiflam x1, Meftal-Spas tablet x2', () =>
  expectLines('combiflam ek patta meftal spas do patte', [ID.COMBIFLAM + 'x1', ID.MEFTALSPAS + 'x2']));
test('"cetzine das goli" -> 10 tablets; goli rules out the syrup; Setzine 5mg sounds the same, so asked with Cetzine first', async () => {
  const r = await order('cetzine das goli');
  eq([r.lines[0].ask[0], r.lines[0].ask.includes('M032437'), r.lines[0].qty, r.lines[0].seg.unit], [ID.CETZINE, false, 10, 'tab']);
});
test('alternatives: ["Pan, D Extrap." 0.8, "pan d ek strip" 0.6] -> Pan-D x1', () =>
  expectLines('Pan, D Extrap.', [ID.PAND + 'x1'], [{ transcript: 'Pan, D Extrap.', confidence: 0.8 }, { transcript: 'pan d ek strip', confidence: 0.6 }]));
test('alternatives: wrong best alternative "Dolo 650 do patte pandey" vs "dolo 650 do patte pan d" -> Dolo 650 x2, Pan-D x1', () =>
  expectLines('', [ID.DOLO650 + 'x2', ID.PAND + 'x1'], [{ transcript: 'Dolo 650 do patte pandey', confidence: 0.7 }, { transcript: 'dolo 650 do patte pan d', confidence: 0.5 }]));

/* ---------------- A shop whose stock has no purchase bills (imported / demo stock), Hinglish ---------------- */


test('setup: stock held as the shop own items, no purchases on record', () => useShop(STOCKED, {}, true));
test('real case: "Dolo 650 Ek Patta. Pan die strip." -> Dolo 650 x1, Pan-D x1', () =>
  expectLines('Dolo 650 Ek Patta. Pan die strip.', [ID.DOLO650 + 'x1', ID.PAND + 'x1']));
test('"Pan die strip" ("die" = the letter D; "strip" with no number = 1) -> Pan-D x1', async () => {
  const r = await expectLines('Pan die strip', [ID.PAND + 'x1']);
  eq(P.parseOrder(r.text)[0].qtyMissing, false, 'quantity is not asked');
});
test('"pan dee ek strip" -> Pan-D x1', () => expectLines('pan dee ek strip', [ID.PAND + 'x1']));
test('"pan the do strip" -> Pan-D x2', () => expectLines('pan the do strip', [ID.PAND + 'x2']));
test('"montair el see do patta" -> Montair-LC x2', () => expectLines('montair el see do patta', [ID.MONTAIRLC + 'x2']));
test('"moxikind see vee ek strip" -> Moxikind-CV 625 x1', () => expectLines('moxikind see vee ek strip', [ID.MOXIKINDCV625 + 'x1']));
test('"pandi ek strip" (shop stocks Pan-D, not Pandi) -> "Kaun sa?" with Pan-D first and marked in stock, max 3', async () => {
  const r = await order('pandi ek strip');
  const ask = r.lines[0].ask;
  eq([ask[0], ask.length <= 3, r.lines[0].qty], [ID.PAND, true, 1]);
  eq(matching.match('pan d', '').find(c => c.item.id === ID.PAND).inStock, true, 'in stock flag from /api/match');
});
test('heard reading only ("pandi"): match ranks the shop Pan-D above Pandi / Pandee, and decide asks with it first', () => {
  const list = matching.match('pandi', '');
  eq(list[0].item.id, ID.PAND, 'Pan-D first');
  const d = P.decide(list, P.parseOrder('pandi ek strip')[0]);
  eq([d.status, d.options[0].id], ['choose', ID.PAND]);
});
test('learning: pick Pan-D once for "pandi" -> next time added directly', async () => {
  const r1 = await order('pandi ek strip');
  store.db.aliases[P.phon(r1.lines[0].seg.spot.heard) + '|'] = ID.PAND;   // what learnAlias saves
  await expectLines('pandi ek strip', [ID.PAND + 'x1']);
});
test('stockFirst: the best in-stock match is put first even when left out of the options', () => {
  const pand = { id: ID.PAND }, a = { id: 'A' }, b = { id: 'B' }, c = { id: 'C' };
  const list = [{ item: a, score: 1 }, { item: b, score: 1 }, { item: c, score: 0.95 }, { item: pand, score: 0.9, inStock: true }];
  eq(P.stockFirst([a, b, c], list).map(x => x.id), [ID.PAND, 'A', 'B']);
});

/* ---------------- The demo shop: two-stage search (its own stock first), unit <-> form, expiry ---------------- */

const shops = require('../src/services/shops');
const NOV_2026 = new Date(2026, 10, 30);
test('setup: the demo shop (stock from data/stock.demo.json, no purchases)', () => { store.db = shops.demoDb(); matching.buildMatchIndex(); });
test('real case: "kerosene one strip" -> the shop Crocin 500 x1 (expired Jan 2026: added with a warning)', async () => {
  const r = await order('kerosene one strip');
  eq(r.lines.length, 1);
  const item = matching.getItem(r.lines[0].id);
  eq([item && item.brand, item && item.strength, r.lines[0].qty], ['Crocin', '500', 1]);
  eq(P.expiredStock(item, NOV_2026), true, 'expired -> the reply warns "Crocin 500 expired hai"');
});
test('"Kerosene one strip" never offers an injection (Keroxine 750mg Injection)', async () => {
  const r = await order('Kerosene one strip');
  eq(JSON.stringify(r.lines).includes('M112454'), false);
});
test('demo: "pan die strip" -> Pan-D x1', () => expectLines('pan die strip', [ID.PAND + 'x1']));
test('demo: "dollo 650 do patte" -> Dolo 650 x2', () => expectLines('dollo 650 do patte', [ID.DOLO650 + 'x2']));
test('demo: "augment 625 ek strip" -> Augmentin 625 x1', () => expectLines('augment 625 ek strip', [ID.AUGMENTIN625 + 'x1']));
test('demo: "keroxine injection" (injection said) -> the catalogue Keroxine injection may still match', async () => {
  const r = await order('keroxine injection');
  const l = r.lines[0];
  eq(l.id === 'M112454' || (l.ask && l.ask[0] === 'M112454'), true, JSON.stringify(l).slice(0, 120));
});
test('demo: a catalogue name that sounds clearly closer still wins ("dolopar 650 ek strip" -> Dolopar 650, not Dolo)', () =>
  expectLines('dolopar 650 ek strip', ['M055652x1']));
test('demo: a strength the shop does not have is not swapped ("crocin 650 ek strip" never adds Crocin 500)', async () => {
  const r = await order('crocin 650 ek strip');
  const item = r.lines[0].id ? matching.getItem(r.lines[0].id) : null;
  eq(!!item && item.strength === '500', false);
});
test('demo: "dol ek strip" (only the start of Dolo) is confirmed, not added', async () => {
  const r = await order('dol ek strip');
  eq(!!r.lines[0].ask, true);
});
test('expiredStock: month-end rule, and batches (one good batch left = not expired)', () => {
  eq(P.expiredStock({ expiry: '2026-11' }, NOV_2026), false, 'good until the end of the month');
  eq(P.expiredStock({ expiry: '2026-10' }, NOV_2026), true);
  eq(P.expiredStock({ expiry: '2026-01', batches: [{ expiry: '2026-01', qty: 3 }, { expiry: '2027-05', qty: 2 }] }, NOV_2026), false);
  eq(P.expiredStock({ expiry: '', batches: [] }, NOV_2026), false, 'unknown expiry is not expired');
});

/* ---------------- Safety ---------------- */

test('safety: "D Extrap" alone is a quantity with no medicine ("Kaunsi dawai?"), never Dextra', () =>
  expectLines('D Extrap', ['name?x1']));
test('demo: "crocin do patte" -> the shop Crocin 500 (stock first), not the catalogue Crocin 1000mg', async () => {
  const r = await order('crocin do patte');
  const item = r.lines[0].id && matching.getItem(r.lines[0].id);
  eq([item && item.strength, r.lines[0].qty], ['500', 2]);
});
test('safety: "crocin do" in a shop with only Crocin Advance is asked, never Crocin 1000mg silently', async () => {
  useShop(STOCKED);
  const r = await order('crocin do');
  eq(!!r.lines[0].ask, true, 'asked');
});
test('safety: Dosage after an order stays the dosage ("Dolo 650 do patta, din mein teen baar khane ke baad")', async () => {
  const r = await order('Dolo 650 do patta, din mein teen baar khane ke baad');
  eq(short(r), [ID.DOLO650 + 'x2']);
  eq(!!P.parseOrder(r.text)[0].dosage, true, 'dosage kept');
});
test('safety: discount words are left alone ("dolo 650 do patte das percent discount")', async () => {
  const r = await order('dolo 650 do patte das percent discount');
  eq(/das percent discount/.test(r.text) || /10 percent discount/.test(r.text), true, 'discount words intact: ' + r.text);
});

/* ---------------- A new shop: common brands, and learning ---------------- */

test('new shop (no stock): "Pandey ek strip" -> "Kaun sa?" with Pan-D first (a real Pandi 40 exists); nothing added', async () => {
  useShop([]);
  const r = await order('Pandey ek strip');
  eq(r.lines.length, 1);
  eq([r.lines[0].ask && r.lines[0].ask[0], r.lines[0].qty], [ID.PAND, 1]);
  eq(r.lines[0].seg.spot.heard, 'pandey', 'the heard phrase is kept for learning');
});
test('learning: after picking Pan-D for "pandey", the shop alias makes it automatic next time', async () => {
  useShop([]);
  const r1 = await order('Pandey ek strip');
  // The app saves the HEARD phrase (questions.js learnAlias): POST /api/aliases { spoken: 'pandey', id }.
  const spoken = r1.lines[0].seg.spot.heard;
  store.db.aliases[P.phon(spoken) + '|'] = ID.PAND;
  await expectLines('pandey ek strip', [ID.PAND + 'x1']);
  await expectLines('Pandey do strip', [ID.PAND + 'x2']);
});
test('new shop: "Pan, D Extrap." -> Pan-D x1 (said clearly, the letter D is part of the brand)', async () => {
  useShop([]);
  await expectLines('Pan, D Extrap.', [ID.PAND + 'x1']);
});

(async () => {
  for (const run of pending) await run();
  console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
  process.exit(failed ? 1 : 0);
})();
