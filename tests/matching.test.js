/*
 * matching.test.js — misheard and fast speech: word order, run-on orders, name-less quantities,
 * re-splits ("dolodo"), speech alternatives, the shop-sales ranking prior, and the safety rule that a
 * wrong medicine is never added silently. Uses the real server matcher (src/services/matching.js) on a
 * small in-memory catalogue, and the shared parser (public/js/parser).
 * Run:  node tests/matching.test.js
 */
'use strict';
const P = require('../public/js/parser/index.js');
const { store } = require('../src/db/store');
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

// A small catalogue with the hard cases: Dol 80 (a rare brand that is also the start of Dolo),
// Azitin (sounds exactly like "azeeteen"), Calpo / Calpodo (a real brand ending like "do").
const item = (id, brand, strength, extra) => Object.assign({ id, brand, strength, name: `${brand}${strength ? ' ' + strength : ''} Tablet`,
  salt: '', pack: 'strip', packSize: 10, price: 30, stock: 20, form: 'tablet' }, extra || {});
const STOCK = [
  item('D650', 'Dolo', '650'), item('D500', 'Dolo', '500'), item('DOL80', 'Dol', '80'), item('DPAR', 'Dolopar', '650'),
  item('PAND', 'Pan-D', '', { form: 'capsule' }), item('PAN40', 'Pan', '40'),
  item('AZEE', 'Azee', '500'), item('AZITIN', 'Azitin', '500'),
  item('CROC', 'Crocin', '500'), item('TELMA', 'Telma', '40'), item('TELMAH', 'Telma-H', ''),
  item('CALPO', 'Calpo', ''), item('CALPODO', 'Calpodo', '')
];
function useShop(purchasedIds) {
  store.db = { stock: STOCK.map(x => ({ ...x })), bills: [], aliases: {}, sheets: [], reorder: [], priceChanges: [],
    purchases: purchasedIds && purchasedIds.length ? [{ purchaseNo: 501, lines: purchasedIds.map(id => ({ id, qty: 10 })) }] : [] };
  matching.buildMatchIndex();
}
const matchMany = async queries => queries.map(q => matching.match(q.q, q.strength));
const known = () => new Set(matching.knownBrandWords().concat(['calpo']));

// What the counter would do with an utterance: the chosen reading, then decide() per medicine.
async function order(text, alternatives) {
  const best = await P.chooseReading(alternatives || [{ transcript: text, confidence: 0.9 }], { known: known(), matchMany });
  const lines = P.parseOrder(best.text).map(seg => {
    if (seg.needName) return { ask: 'name', qty: seg.qty };
    const d = P.decide(matching.match(seg.spokenName, seg.strength), seg);
    const out = { status: d.status + (d.unsure ? ':unsure' : ''), qty: seg.qty };
    if (d.item) out.id = d.item.id; else out.options = d.options.map(o => o.id);
    return out;
  });
  return { text: best.text, lines };
}

useShop([]);

/* ---------- Word order: strength before or after the quantity ---------- */
for (const t of ['dolo do patte 650', 'dolo do patte chhe sau pachaas', 'dolo 650 do patte', 'do patte dolo 650']) {
  test(`"${t}" -> Dolo 650 × 2 strips`, async () => {
    const r = await order(t);
    eq(r.lines, [{ status: 'ok', qty: 2, id: 'D650' }], 'lines');
  });
}
test('"Dolo 650, do patte" (pause) -> the quantity belongs to Dolo', () => {
  eq(P.parseOrder('Dolo 650, do patte').map(s => [s.spokenName, s.strength, s.qty]), [['dolo', '650', 2]]);
});
test('a quantity after the unit is not a strength: "dolo 650 do patte 20 crocin"', () => {
  eq(P.parseOrder('dolo 650 do patte 20 crocin').map(s => [s.spokenName, s.strength, s.qty]), [['dolo', '650', 2], ['crocin', '', 20]]);
});

/* ---------- Run-on speech ---------- */
test('"dolo do patte 650 pan d ek azee teen" (no pauses) -> 3 lines in spoken order', async () => {
  const r = await order('dolo do patte 650 pan d ek azee teen');
  eq(r.lines, [{ status: 'ok', qty: 2, id: 'D650' }, { status: 'ok', qty: 1, id: 'PAND' }, { status: 'ok', qty: 3, id: 'AZEE' }], 'lines');
});
test('run-on never splits inside a dosage: "dolo do din mein teen baar khane ke baad"', () => {
  const s = P.parseOrder('dolo do din mein teen baar khane ke baad');
  eq(s.length, 1, 'segments'); eq(s[0].spokenName, 'dolo', 'name'); eq(!!s[0].dosage, true, 'dosage kept');
});
test('"do dolo teen crocin" -> Dolo × 2, Crocin × 3', () => {
  eq(P.parseOrder('do dolo teen crocin').map(s => [s.spokenName, s.qty]), [['dolo', 2], ['crocin', 3]]);
});
test('order noise is never part of a name: "dolo do patte sir jaldi"', () => {
  eq(P.parseOrder('dolo do patte sir jaldi').map(s => s.spokenName), ['dolo']);
});

/* ---------- Never match from almost nothing ---------- */
for (const [t, qty] of [['do patte', 2], ['ek', 1], ['teen strip', 3], ['di do patte', 2]]) {
  test(`"${t}" -> ask "Kaunsi dawai?" keeping quantity ${qty}, no matching`, async () => {
    const s = P.parseOrder(t);
    eq(s.map(x => [!!x.needName, x.qty]), [[true, qty]], 'segment');
    let asked = 0;
    await P.chooseReading([{ transcript: t, confidence: 0.9 }, { transcript: t + ' ji', confidence: 0.5 }],
      { known: known(), matchMany: async q => { asked += q.length; return matchMany(q); } });
    eq(asked, 0, 'names sent to matching');
  });
}
test('number words are never part of a name: "dolo sau"', () => {
  const s = P.parseOrder('dolo sau');
  eq(s[0].spokenName, 'dolo', 'name');
});

/* ---------- Re-splits of merged words ---------- */
test('"dolodo patte 650" -> Dolo 650 × 2', async () => {
  const r = await order('dolodo patte 650');
  eq(r.text, 'dolo do patte 650', 'reading');
  eq(r.lines, [{ status: 'ok', qty: 2, id: 'D650' }], 'lines');
});
test('"do lo do patte 650" -> "dolo do patte 650"', async () => eq((await order('do lo do patte 650')).text, 'dolo do patte 650'));
test('"pandi ek" -> Pan-D × 1', async () => {
  eq((await order('pandi ek')).lines, [{ status: 'ok', qty: 1, id: 'PAND' }], 'lines');
  eq(P.respell('pandi ek', new Set(['pan'])).includes('pan d ek'), true, 're-split offered');
});
test('"azeeteen" -> Azee × 3 (although it sounds like Azitin)', async () => {
  const r = await order('azeeteen');
  eq(r.text, 'azee teen', 'reading'); eq(r.lines, [{ status: 'ok', qty: 3, id: 'AZEE' }], 'lines');
});
test('a brand that surely matches as heard is never re-split: "calpodo ek" stays Calpodo', async () => {
  const r = await order('calpodo ek');
  eq(r.text, 'calpodo ek', 'reading'); eq(r.lines, [{ status: 'ok', qty: 1, id: 'CALPODO' }], 'lines');
});
test('re-splits keep the rest of the text as said ("10% discount")', () => {
  eq(P.respell('dolodo patte, 10% discount', new Set(['dolo'])).includes('dolo do patte, 10% discount'), true);
});

/* ---------- Speech alternatives ---------- */
test('the alternative whose medicines match best wins (match × alternative confidence)', async () => {
  const r = await order('', [{ transcript: 'dalo do patte 650', confidence: 0.8 }, { transcript: 'dolo do patte 650', confidence: 0.7 }]);
  eq(r.text, 'dolo do patte 650', 'reading'); eq(r.lines, [{ status: 'ok', qty: 2, id: 'D650' }], 'lines');
});
test('alternatives with 0 confidence fall back to their order', async () => {
  const r = await P.chooseReading([{ transcript: 'telma 40 ek', confidence: 0 }, { transcript: 'tel ma 40 ek', confidence: 0 }], { known: known(), matchMany });
  eq(r.text, 'telma 40 ek');
});

/* ---------- Nothing is added silently when unsure ---------- */
test('dropped letters "dol do patte" -> asks (Dol 80 or Dolo), never adds', async () => {
  const r = await order('dol do patte');
  eq(r.lines[0].status, 'choose:unsure', 'status');
  eq(r.lines[0].options.includes('D650') || r.lines[0].options.includes('D500'), true, 'Dolo offered');
});
test('a prefix "telm ek" -> asks, never adds', async () => eq((await order('telm ek')).lines[0].status, 'choose:unsure'));
test('a strength the shop does not have: "crocin 650" -> asks "Crocin 500?"', async () => {
  const r = await order('crocin 650 ek');
  eq([r.lines[0].status, r.lines[0].options[0]], ['choose:unsure', 'CROC']);
});
test('a weak sound-alike "delo do" -> asks, never adds', async () => {
  const r = await order('delo do');
  eq(r.lines[0].status === 'ok', false, 'not added');
});

/* ---------- Ranking prior ---------- */
test('prior: Dolo 650 received here -> "dolo" picks it; without stock-in it asks which Dolo', async () => {
  useShop([]);
  eq((await order('dolo do')).lines[0].status, 'choose', 'no prior: ask');
  useShop(['D650']);
  const r = matching.match('dolo', '');
  eq([r[0].item.id, r[0].prior], ['D650', 0.2], 'stocked + common brand');
  eq((await order('dolo do')).lines, [{ status: 'ok', qty: 2, id: 'D650' }], 'stocked one chosen');
});
test('prior never makes a weak match sure: "dol" with Dolo 650 received -> still asks', async () => {
  useShop(['D650']);
  const line = (await order('dol ek')).lines[0];
  eq([line.status.startsWith('choose'), line.options.includes('D650')], [true, true]);
});
test('common brands from data/common-brands.json get +0.05', () => {
  useShop([]);
  eq(matching.match('pan d', '')[0].prior, 0.05, 'Pan-D');
  eq(matching.match('azitin', '')[0].prior, 0, 'Azitin');
  eq(matching.knownBrandWords().includes('dolo'), true, 'dolo in the re-split words');
});

(async () => {
  for (const run of pending) await run();
  console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
  process.exit(failed ? 1 : 0);
})();
