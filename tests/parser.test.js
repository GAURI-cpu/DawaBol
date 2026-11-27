/*
 * parser.test.js — checks public/parser.js without any test framework.
 * Run:  node tests/parser.test.js
 * Prints PASS/FAIL for each test and a final count; exits with code 1 if anything fails.
 */
const P = require('../public/parser.js');

let passed = 0, failed = 0;

// Run one named check. `fn` returns nothing on success or throws with the reason.
function test(name, fn) {
  try { fn(); passed++; console.log('PASS  ' + name); }
  catch (err) { failed++; console.log('FAIL  ' + name + '\n        ' + err.message); }
}

// Compare two values as JSON; throw a readable message if they differ.
function eq(actual, expected, label) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label || 'value'}: expected ${e}, got ${a}`);
}

// Check only the listed fields of a parsed segment.
function seg(actual, expected) {
  if (!actual) throw new Error('segment missing');
  for (const k of Object.keys(expected)) eq(actual[k], expected[k], k + ' (raw: "' + actual.raw + '")');
}

/* ---------- normalize ---------- */
test('normalize: Devanagari "डोलो 650 दो पत्ता" -> "dolo 650 do patta"', () =>
  eq(P.normalize('डोलो 650 दो पत्ता'), 'dolo 650 do patta'));
test('normalize: Devanagari digits ६५०', () => eq(P.normalize('डोलो ६५०'), 'dolo 650'));
test('normalize: 650mg / 650 mg / 5ml', () => {
  eq(P.normalize('Dolo 650mg'), 'dolo 650');
  eq(P.normalize('Dolo 650 mg'), 'dolo 650');
  eq(P.normalize('Benadryl 5ml'), 'benadryl 5');
});
test('normalize: dolo650 / 2strip / Pan-D', () => {
  eq(P.normalize('dolo650'), 'dolo 650');
  eq(P.normalize('2strip'), '2 strip');
  eq(P.normalize('Pan-D!'), 'pan d');
});
test('normalize: keeps decimals like 0.5', () => eq(P.normalize('Dolo 0.5 patta.'), 'dolo 0.5 patta .'));

/* ---------- split + readSegment ---------- */
test('"Dolo 650 do patta, Pan-D ek strip" -> 2 segments', () => {
  const s = P.parse('Dolo 650 do patta, Pan-D ek strip');
  eq(s.length, 2, 'segments');
  seg(s[0], { spokenName: 'dolo', strength: '650', qty: 2, unit: 'pack', qtyMissing: false });
  seg(s[1], { spokenName: 'pan d', strength: '', qty: 1, unit: 'pack', qtyMissing: false });
});
test('"Dolo 650 do patta Pan-D ek strip" (no comma) -> same 2 segments', () => {
  const s = P.parse('Dolo 650 do patta Pan-D ek strip');
  eq(s.length, 2, 'segments');
  seg(s[0], { spokenName: 'dolo', strength: '650', qty: 2, unit: 'pack' });
  seg(s[1], { spokenName: 'pan d', strength: '', qty: 1, unit: 'pack' });
});
test('"डोलो 650 दो पत्ता" -> dolo, 650, qty 2', () => {
  const s = P.parse('डोलो 650 दो पत्ता');
  eq(s.length, 1, 'segments');
  seg(s[0], { spokenName: 'dolo', strength: '650', qty: 2, unit: 'pack' });
});
test('"Dolo 650 5 goli" -> qty 5, unit tab', () =>
  seg(P.parse('Dolo 650 5 goli')[0], { spokenName: 'dolo', strength: '650', qty: 5, unit: 'tab' }));
test('"2 Dolo 650" -> qty 2, strength 650', () =>
  seg(P.parse('2 Dolo 650')[0], { spokenName: 'dolo', strength: '650', qty: 2, qtyMissing: false }));
test('"Azithral 500" -> qtyMissing, strength 500', () =>
  seg(P.parse('Azithral 500')[0], { spokenName: 'azithral', strength: '500', qty: 1, qtyMissing: true }));
test('"Augmentin 625 aur Telma 40 teen patte" -> 2 segments, Telma qty 3', () => {
  const s = P.parse('Augmentin 625 aur Telma 40 teen patte');
  eq(s.length, 2, 'segments');
  seg(s[0], { spokenName: 'augmentin', strength: '625', qtyMissing: true });
  seg(s[1], { spokenName: 'telma', strength: '40', qty: 3, unit: 'pack' });
});
test('fillers ignored: "bhaiya Dolo 650 ka do patta dena"', () =>
  seg(P.parse('bhaiya Dolo 650 ka do patta dena')[0], { spokenName: 'dolo', strength: '650', qty: 2 }));
test('quantity before name: "do patta dolo 650" kept together', () => {
  const s = P.parse('do patta dolo 650');
  eq(s.length, 1, 'segments');
  seg(s[0], { spokenName: 'dolo', strength: '650', qty: 2 });
});
test('"aadha patta Dolo 650" -> qty 0.5', () => seg(P.parse('aadha patta Dolo 650')[0], { qty: 0.5 }));
test('segments with no name are dropped: "do patta"', () => eq(P.parse('do patta').length, 0, 'segments'));
test('Devanagari "और" splits: "डोलो 650 और पैन डी"', () => eq(P.parse('डोलो 650 और पैन डी').length, 2, 'segments'));

/* ---------- detectCommand ---------- */
test('"haan" -> confirm', () => eq(P.detectCommand('haan'), 'confirm'));
test('"Theek hai" -> confirm', () => eq(P.detectCommand('Theek hai'), 'confirm'));
test('"हाँ" -> confirm', () => eq(P.detectCommand('हाँ'), 'confirm'));
test('"last item hatao" -> removeLast', () => eq(P.detectCommand('last item hatao'), 'removeLast'));
test('"पिछला हटाओ" -> removeLast', () => eq(P.detectCommand('पिछला हटाओ'), 'removeLast'));
test('"naya bill" -> cancel', () => eq(P.detectCommand('naya bill'), 'cancel'));
test('"Dolo 650 do patta" -> null (not a command)', () => eq(P.detectCommand('Dolo 650 do patta'), null));
test('"ok dolo" -> null (single word must be the whole utterance)', () => eq(P.detectCommand('ok dolo'), null));

/* ---------- decide ---------- */
const item = (id, name, strength) => ({ id, name, brand: name.split(' ')[0], strength });
test('decide: learned candidate -> ok', () => {
  const r = P.decide([{ item: item('M1', 'Dolo 650 Tablet', '650'), score: 1, learned: true },
    { item: item('M2', 'Dolo 500 Tablet', '500'), score: 1 }], {});
  eq(r.status, 'ok'); eq(r.item.id, 'M1', 'item');
});
test('decide: 0.95 vs 0.70 -> ok', () => {
  const r = P.decide([{ item: item('M1', 'A', ''), score: 0.95 }, { item: item('M2', 'B', ''), score: 0.70 }], {});
  eq(r.status, 'ok'); eq(r.item.id, 'M1', 'item');
});
test('decide: 0.90 vs 0.88 -> choose', () => {
  const r = P.decide([{ item: item('M1', 'A', ''), score: 0.90 }, { item: item('M2', 'B', ''), score: 0.88 }], {});
  eq(r.status, 'choose'); eq(r.options.map(o => o.id), ['M1', 'M2'], 'options');
});
test('decide: best 0.40 -> notfound with options', () => {
  const r = P.decide([{ item: item('M1', 'A', ''), score: 0.40 }, { item: item('M2', 'B', ''), score: 0.30 }], {});
  eq(r.status, 'notfound'); eq(r.options.length, 2, 'options');
});
test('decide: no candidates -> notfound', () => eq(P.decide([], {}).status, 'notfound'));
test('decide: accepts the raw /api/match response { results }', () =>
  eq(P.decide({ results: [{ item: item('M1', 'A', ''), score: 0.9 }] }, {}).status, 'ok'));

/* ---------- pickOption ---------- */
const azi = [item('M7', 'Azithral 250 Tablet', '250'), item('M8', 'Azithral 500 Tablet', '500')];
test('pickOption("500") -> Azithral 500', () => eq(P.pickOption('500', azi).id, 'M8'));
test('pickOption("doosra") -> 2nd option', () => eq(P.pickOption('doosra', azi).id, 'M8'));
test('pickOption("pehla wala") -> 1st option', () => eq(P.pickOption('pehla wala', azi).id, 'M7'));
test('pickOption("दूसरा") -> 2nd option', () => eq(P.pickOption('दूसरा', azi).id, 'M8'));
test('pickOption by name: "injection"', () => {
  const opts = [item('A', 'Azithral 500 Tablet', '500'), item('B', 'Azithral 500mg Injection', '500')];
  eq(P.pickOption('injection', opts).id, 'B');
});
test('pickOption: nothing matches -> null', () => eq(P.pickOption('kuch aur', azi), null));

/* ---------- readNumber ---------- */
test('readNumber("teen") -> 3', () => eq(P.readNumber('teen'), 3));
test('readNumber("5 patte") -> 5', () => eq(P.readNumber('5 patte'), 5));
test('readNumber("do") -> 2', () => eq(P.readNumber('do'), 2));
test('readNumber("pata nahi") -> null', () => eq(P.readNumber('pata nahi'), null));

console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
process.exit(failed ? 1 : 0);
