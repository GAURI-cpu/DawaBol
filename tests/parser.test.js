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

/* ---------- spoken numbers -> strength ---------- */
test('"dolo six fifty do patta" -> strength 650, qty 2', () =>
  seg(P.parse('dolo six fifty do patta')[0], { spokenName: 'dolo', strength: '650', qty: 2, unit: 'pack' }));
test('"डोलो छह सौ पचास दो पत्ता" -> strength 650, qty 2', () => {
  const s = P.parse('डोलो छह सौ पचास दो पत्ता');
  eq(s.length, 1, 'segments');
  seg(s[0], { spokenName: 'dolo', strength: '650', qty: 2, unit: 'pack' });
});
test('"azithral paanch sau ek patta" -> strength 500, qty 1', () =>
  seg(P.parse('azithral paanch sau ek patta')[0], { spokenName: 'azithral', strength: '500', qty: 1, qtyMissing: false }));
test('"dolo 650 do patta" still works', () =>
  seg(P.parse('dolo 650 do patta')[0], { spokenName: 'dolo', strength: '650', qty: 2 }));
test('English number phrases -> digits', () => {
  eq(P.normalize('dolo six fifty'), 'dolo 650');
  eq(P.normalize('dolo five hundred'), 'dolo 500');
  eq(P.normalize('dolo six hundred fifty'), 'dolo 650');
  eq(P.normalize('dolo six hundred and fifty'), 'dolo 650');
  eq(P.normalize('azithral two fifty'), 'azithral 250');
  eq(P.normalize('telma forty'), 'telma 40');
  eq(P.normalize('allegra one twenty'), 'allegra 120');
  eq(P.normalize('augmentin six twenty five'), 'augmentin 625');
});
test('Hindi/Hinglish number phrases -> digits', () => {
  eq(P.normalize('dolo chhe sau pachaas'), 'dolo 650');
  eq(P.normalize('dolo chah sau pachas'), 'dolo 650');
  eq(P.normalize('azithral paanch sau'), 'azithral 500');
  eq(P.normalize('azithral do sau pachaas'), 'azithral 250');
  eq(P.normalize('telma chaalis'), 'telma 40');
  eq(P.normalize('telma chalis'), 'telma 40');
  eq(P.normalize('allegra ek sau bees'), 'allegra 120');
  eq(P.normalize('augmentin chhe sau pachchees'), 'augmentin 625');
  eq(P.normalize('अलेग्रा एक सौ बीस'), 'alegra 120');
  eq(P.normalize('टेल्मा चालीस'), 'telma 40');
});
test('small quantity words stay quantities', () => {
  seg(P.parse('Pan D ek strip')[0], { spokenName: 'pan d', strength: '', qty: 1 });
  seg(P.parse('pan d ek')[0], { spokenName: 'pan d', strength: '', qty: 1, qtyMissing: false });
  seg(P.parse('dolo do patta')[0], { spokenName: 'dolo', strength: '', qty: 2 });
  seg(P.parse('telma chalis teen patte')[0], { spokenName: 'telma', strength: '40', qty: 3 });
  seg(P.parse('dolo 650 paanch sau goli')[0], { strength: '650', qty: 500, unit: 'tab' });
});
test('a bigger number word before a unit is the quantity: "augmentin 625 sattar patte" -> 70', () => {
  seg(P.parse('augmentin 625 sattar patte')[0], { spokenName: 'augmentin', strength: '625', qty: 70, unit: 'pack', qtyMissing: false });
  seg(P.parse('dolo 650 chalis goli')[0], { strength: '650', qty: 40, unit: 'tab' });
  seg(P.parse('dolo 650 do patta')[0], { strength: '650', qty: 2 });
});
test('"saath" alone still splits: "dolo 650 saath mein pan d"', () => eq(P.parse('dolo 650 saath pan d').length, 2, 'segments'));
test('readNumber("pachchees") -> 25, readNumber("ek sau") -> 100, readNumber("aadha") -> 0.5', () => {
  eq(P.readNumber('pachchees'), 25); eq(P.readNumber('ek sau'), 100); eq(P.readNumber('aadha'), 0.5);
});
test('pickOption("paanch sau") -> Azithral 500', () => {
  const opts = [{ id: 'A', name: 'Azithral 250 Tablet', brand: 'Azithral', strength: '250' },
    { id: 'B', name: 'Azithral 500 Tablet', brand: 'Azithral', strength: '500' }];
  eq(P.pickOption('paanch sau', opts).id, 'B');
});

/* ---------- customers, repeat orders, shop questions ---------- */
test('detectCustomer("Sharma ji ke liye Telma 40 ek patta") -> Sharma ji + rest', () =>
  eq(P.detectCustomer('Sharma ji ke liye Telma 40 ek patta'), { name: 'Sharma ji', rest: 'Telma 40 ek patta' }));
test('detectCustomer: other forms', () => {
  eq(P.detectCustomer('Telma 40 ek patta, Sharma ji ke liye'), { name: 'Sharma ji', rest: 'Telma 40 ek patta' });
  eq(P.detectCustomer('customer Sharma ji Telma 40'), { name: 'Sharma ji', rest: 'Telma 40' });
  eq(P.detectCustomer('Sharma ji ka bill'), { name: 'Sharma ji', rest: '' });
  eq(P.detectCustomer('Sharmaji ke liye dolo 650').name, 'Sharma ji', 'Sharmaji');
  eq(P.detectCustomer('शर्मा जी के लिए टेल्मा 40 एक पत्ता'), { name: 'Sharma ji', rest: 'telma 40 ek patta' });
});
test('detectCustomer: no name in an order or "for fever"', () => {
  eq(P.detectCustomer('Dolo 650 do patta'), null);
  eq(P.detectCustomer('bukhar ke liye dolo 650'), null);
  eq(P.detectCustomer('sar dard ke liye combiflam'), null);
  eq(P.detectCustomer('Dolo 650 ke liye'), null);
});
test('detectRepeat("Sharma ji wala pichla bill") -> "Sharma ji"', () => eq(P.detectRepeat('Sharma ji wala pichla bill'), 'Sharma ji'));
test('detectRepeat: other forms', () => {
  eq(P.detectRepeat('Sharma ji ka last bill'), 'Sharma ji');
  eq(P.detectRepeat('Sharma ji ki dawai repeat karo'), 'Sharma ji');
  eq(P.detectRepeat('repeat Sharma ji'), 'Sharma ji');
  eq(P.detectRepeat('शर्मा जी का पिछला बिल'), 'Sharma ji');
});
test('detectRepeat: not a repeat', () => {
  eq(P.detectRepeat('last item hatao'), null);
  eq(P.detectRepeat('pichla hatao'), null);
  eq(P.detectRepeat('Dolo 650 do patta'), null);
});
test('detectQuery("Dolo 650 kitna bacha hai") -> stock, dolo, 650', () =>
  eq(P.detectQuery('Dolo 650 kitna bacha hai'), { type: 'stock', name: 'dolo', strength: '650' }));
test('detectQuery: other stock forms', () => {
  eq(P.detectQuery('Dolo 650 kitne patte hain'), { type: 'stock', name: 'dolo', strength: '650' });
  eq(P.detectQuery('how many Dolo 650'), { type: 'stock', name: 'dolo', strength: '650' });
  eq(P.detectQuery('Dolo 650 stock'), { type: 'stock', name: 'dolo', strength: '650' });
  eq(P.detectQuery('डोलो 650 कितना बचा है'), { type: 'stock', name: 'dolo', strength: '650' });
});
test('detectQuery("aaj kitni sale hui") -> sales', () => {
  eq(P.detectQuery('aaj kitni sale hui'), { type: 'sales' });
  eq(P.detectQuery('aaj ki sale'), { type: 'sales' });
  eq(P.detectQuery('today sales'), { type: 'sales' });
});
test('detectQuery("kya khatam ho raha hai") -> lowstock', () => {
  eq(P.detectQuery('kya khatam ho raha hai'), { type: 'lowstock' });
  eq(P.detectQuery('kaunsi dawai kam hai'), { type: 'lowstock' });
  eq(P.detectQuery('low stock'), { type: 'lowstock' });
});
test('detectQuery: expiry', () => {
  eq(P.detectQuery('kya expire ho raha hai'), { type: 'expiry' });
  eq(P.detectQuery('expiry'), { type: 'expiry' });
});
test('detectQuery("Dolo 650 do patta") -> null (an order, not a query)', () => {
  eq(P.detectQuery('Dolo 650 do patta'), null);
  eq(P.detectQuery('Pan D ek strip'), null);
  eq(P.detectQuery('haan'), null);
});

/* ---------- stock-in and new items ---------- */
test('detectStockIn("Stock aaya: Telma 40 bees patte, batch T234, expiry March 2028")', () => {
  const r = P.detectStockIn('Stock aaya: Telma 40 bees patte, batch T234, expiry March 2028');
  eq(r.lines.length, 1, 'lines');
  seg(r.lines[0], { spokenName: 'telma', strength: '40', qty: 20, unit: 'pack', batch: 'T234', expiry: '2028-03' });
});
test('detectStockIn("maal aaya Dolo 650 pachaas patte, Pan-D bees patte") -> 2 lines', () => {
  const r = P.detectStockIn('maal aaya Dolo 650 pachaas patte, Pan-D bees patte');
  eq(r.lines.length, 2, 'lines');
  seg(r.lines[0], { spokenName: 'dolo', strength: '650', qty: 50 });
  seg(r.lines[1], { spokenName: 'pan d', qty: 20 });
});
test('detectStockIn: expiry forms, MRP, details after each item, no commas', () => {
  const r = P.detectStockIn('stock aa gaya Telma 40 bees patte batch T234 expiry 3/28 MRP 185 Dolo 650 pachaas patte expire march 28');
  eq(r.lines.length, 2, 'lines');
  seg(r.lines[0], { spokenName: 'telma', qty: 20, batch: 'T234', expiry: '2028-03', price: 185 });
  seg(r.lines[1], { spokenName: 'dolo', qty: 50, expiry: '2028-03' });
  seg(P.detectStockIn('purchase: Azithral 500 das patte, expiry 03 2028, rate 119').lines[0], { qty: 10, expiry: '2028-03', price: 119 });
});
test('detectStockIn: Hindi "स्टॉक आया टेल्मा 40 बीस पत्ते, बैच T234, एक्सपायरी मार्च 2028"', () => {
  const r = P.detectStockIn('स्टॉक आया टेल्मा 40 बीस पत्ते, बैच T234, एक्सपायरी मार्च 2028');
  eq(r.lines.length, 1, 'lines');
  seg(r.lines[0], { spokenName: 'telma', strength: '40', qty: 20, batch: 'T234', expiry: '2028-03' });
});
test('a normal order "Telma 40 ek patta" -> detectStockIn null, detectNewItem null', () => {
  eq(P.detectStockIn('Telma 40 ek patta'), null);
  eq(P.detectNewItem('Telma 40 ek patta'), null);
});
test('detectNewItem("Naya item: Sugar Free Gold, 100 pellets, MRP 185, das dabbe")', () => {
  const r = P.detectNewItem('Naya item: Sugar Free Gold, 100 pellets, MRP 185, das dabbe');
  eq(r.brand, 'Sugar Free Gold', 'brand'); eq(r.price, 185, 'price'); eq(r.stock, 10, 'stock');
  eq(r.packSize, 100, 'packSize'); eq(r.pack, 'box', 'pack');
});
test('detectNewItem("new medicine Xyz 500 tablet, 10 tablet ka patta, MRP 85, 20 patte")', () => {
  const r = P.detectNewItem('new medicine Xyz 500 tablet, 10 tablet ka patta, MRP 85, 20 patte');
  eq([r.brand, r.strength, r.form, r.packSize, r.pack, r.price, r.stock], ['Xyz', '500', 'tablet', 10, 'strip', 85, 20]);
});
test('stock-in / new item are not shop questions', () => {
  eq(P.detectQuery('Stock aaya: Telma 40 bees patte'), null);
  eq(P.detectQuery('naya item Xyz 500'), null);
});

/* ---------- discount, payment, doctor ---------- */
test('detectDiscount: percent phrases', () => {
  eq(P.detectDiscount('10 percent discount'), { type: 'percent', value: 10, rest: '' });
  eq(P.detectDiscount('das percent chhoot'), { type: 'percent', value: 10, rest: '' });
  eq(P.detectDiscount('Dolo 650 do patta 10% discount'), { type: 'percent', value: 10, rest: 'Dolo 650 do patta' });
  eq(P.detectDiscount('दस प्रतिशत छूट').value, 10, 'Hindi');
});
test('detectDiscount: flat phrases', () => {
  eq(P.detectDiscount('discount 20 rupaye'), { type: 'flat', value: 20, rest: '' });
  eq(P.detectDiscount('20 rupaye kam'), { type: 'flat', value: 20, rest: '' });
  eq(P.detectDiscount('Dolo 650 do patta'), null);
});
test('detectPayment: UPI / cash / card / udhaar', () => {
  eq(P.detectPayment('UPI se'), { mode: 'upi', rest: '' });
  eq(P.detectPayment('cash'), { mode: 'cash', rest: '' });
  eq(P.detectPayment('card se'), { mode: 'card', rest: '' });
  eq(P.detectPayment('udhaar'), { mode: 'udhaar', rest: '' });
  eq(P.detectPayment('khate mein likh do'), { mode: 'udhaar', rest: '' });
  eq(P.detectPayment('Dolo 650 do patta, udhaar'), { mode: 'udhaar', rest: 'Dolo 650 do patta' });
  eq(P.detectPayment('Dolo 650 do patta'), null);
});
test('detectDoctor: "Doctor Mehta", "Dr Mehta ki parchi", "Mehta doctor ne likha"', () => {
  eq(P.detectDoctor('Doctor Mehta'), { name: 'Dr. Mehta', rest: '' });
  eq(P.detectDoctor('Dr Mehta ki parchi'), { name: 'Dr. Mehta', rest: '' });
  eq(P.detectDoctor('Mehta doctor ne likha'), { name: 'Dr. Mehta', rest: '' });
  eq(P.detectDoctor('Dr. Mehta, Dolo 650 do patta'), { name: 'Dr. Mehta', rest: 'Dolo 650 do patta' });
  eq(P.detectDoctor('Dolo 650 do patta'), null);
});

/* ---------- dosage ---------- */
const dose = (m, a, n, food, days, note) => ({ morning: m, afternoon: a, night: n, food, days, note: note || '' });
test('readDosage("Dolo 650 do patta, din mein teen baar khane ke baad paanch din")', () =>
  eq(P.readDosage('Dolo 650 do patta, din mein teen baar khane ke baad paanch din'), dose(1, 1, 1, 'after', 5)));
test('readDosage("Pan-D subah khali pet, das din")', () =>
  eq(P.readDosage('Pan-D subah khali pet, das din'), dose(1, 0, 0, 'empty', 10)));
test('readDosage("Telma 40 roz raat ko ek")', () =>
  eq(P.readDosage('Telma 40 roz raat ko ek'), dose(0, 0, 1, null, null)));
test('readDosage("Azithral 500 1-0-0 teen din")', () =>
  eq(P.readDosage('Azithral 500 1-0-0 teen din'), dose(1, 0, 0, null, 3)));
test('readDosage: weeks, Hindi, once a day is not guessed', () => {
  eq(P.readDosage('Augmentin 625 subah shaam ek hafta'), dose(1, 0, 1, null, 7));
  eq(P.readDosage('Shelcal 500 do hafte khane ke baad'), dose(0, 0, 0, 'after', 14));
  eq(P.readDosage('डोलो 650 दो पत्ता दिन में तीन बार खाने के बाद पाँच दिन'), dose(1, 1, 1, 'after', 5));
  eq(P.readDosage('Crocin din mein ek baar'), dose(0, 0, 0, null, null, 'Din mein 1 baar'));
  eq(P.readDosage('Dolo 650 do patta'), null);
});
test('an order with a dosage does not create extra lines', () => {
  const s = P.parse('Dolo 650 do patta din mein teen baar khane ke baad paanch din, Telma 40 ek patta roz raat ko');
  eq(s.length, 2, 'lines');
  seg(s[0], { spokenName: 'dolo', strength: '650', qty: 2, dosage: dose(1, 1, 1, 'after', 5) });
  seg(s[1], { spokenName: 'telma', strength: '40', qty: 1, dosage: dose(0, 0, 1, null, null) });
  const p = P.parse('Pan-D subah khali pet, das din');
  eq(p.length, 1, 'Pan-D lines');
  seg(p[0], { spokenName: 'pan d', dosage: dose(1, 0, 0, 'empty', 10) });
  eq(P.parse('Azithral 500 1-0-0 teen din').length, 1, 'Azithral lines');
});
test('"Dolo ka dose: ..." names the line; udhaar question; print command', () => {
  eq(P.detectDoseFor('Dolo ka dose: din mein do baar khane ke baad'), { name: 'dolo', dosage: dose(1, 0, 1, 'after', null) });
  eq(P.detectQuery('Sharma ji ka kitna udhaar hai'), { type: 'udhaar', name: 'Sharma ji' });
  eq(P.detectQuery('Sharma ji ka kitna baaki hai'), { type: 'udhaar', name: 'Sharma ji' });
  eq(P.detectCommand('print karo'), 'print');
});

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
test('decide: spoken strength matches exactly one close candidate -> ok', () => {
  const r = P.decide([{ item: item('A', 'Azithral 250 Tablet', '250'), score: 0.95 },
    { item: item('B', 'Azithral 500 Tablet', '500'), score: 0.93 }], { strength: '500' });
  eq(r.status, 'ok'); eq(r.item.id, 'B', 'item');
});
test('decide: two candidates with the spoken strength -> still choose', () => {
  const r = P.decide([{ item: { ...item('T', 'Azithral 500 Tablet', '500'), form: 'tablet' }, score: 1.15 },
    { item: { ...item('I', 'Azithral 500mg Injection', '500'), form: 'injection' }, score: 1.15 }], { strength: '500' });
  eq(r.status, 'choose');
});
test('decide: choose options -> spoken strength first, then tablets/capsules', () => {
  const r = P.decide([
    { item: { ...item('INJ', 'Azithral 500mg Injection', '500'), form: 'injection' }, score: 1.0 },
    { item: { ...item('SYR', 'Azithral 200 Liquid', '200'), form: 'syrup' }, score: 1.0 },
    { item: { ...item('TAB', 'Azithral 250 Tablet', '250'), form: 'tablet' }, score: 0.98 }], {});
  eq(r.status, 'choose'); eq(r.options.map(o => o.id), ['TAB', 'INJ', 'SYR'], 'order');
  const r2 = P.decide([
    { item: { ...item('TAB', 'Azithral 500 Tablet', '500'), form: 'tablet' }, score: 1.15 },
    { item: { ...item('INJ', 'Azithral 500mg Injection', '500'), form: 'injection' }, score: 1.15 },
    { item: { ...item('T2', 'Azithral Tablet', ''), form: 'tablet' }, score: 1.12 }], { strength: '500' });
  eq(r2.options.map(o => o.id), ['TAB', 'INJ', 'T2'], 'order with strength');
});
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
