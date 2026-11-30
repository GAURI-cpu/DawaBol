/*
 * parser.test.js — checks public/js/parser (all modules) without any test framework.
 * Run:  node tests/parser.test.js
 * Prints PASS/FAIL for each test and a final count; exits with code 1 if anything fails.
 */
const P = require('../public/js/parser/index.js');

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

/* ---------- company names and glued Hindi endings ---------- */
test('normalize splits a glued ending off a company: "siplawala", "ciplaka", "sunwali"', () => {
  eq(P.normalize('siplawala'), 'sipla wala');
  eq(P.normalize('ciplaka'), 'cipla ka');
  eq(P.normalize('sunwali'), 'sun wali');
});
test('normalize keeps real medicine words that end in ka/ki/ke ("Intalka", "Becosules")', () => {
  eq(P.normalize('Intalka'), 'intalka');
  eq(P.normalize('Becosules'), 'becosules');
});
test('matchCompany: by sound', () => {
  ['sipla', 'cipla', 'seepla', 'sipala'].forEach(w => eq((P.matchCompany(w) || {}).name, 'Cipla', w));
  eq((P.matchCompany('sun farma') || {}).name, 'Sun Pharma', 'sun farma');
  eq((P.matchCompany('mankaind') || {}).name, 'Mankind', 'mankaind');
  eq(P.matchCompany('dolo'), null, 'dolo');
});
test('detectQuery("Siplawala stock") -> company stock query for Cipla', () =>
  eq(P.detectQuery('Siplawala stock'), { type: 'company', company: 'Cipla', maker: 'cipla', bare: false }));
test('detectQuery("ciplaka stock kitna hai") -> company stock query for Cipla', () =>
  eq(P.detectQuery('ciplaka stock kitna hai'), { type: 'company', company: 'Cipla', maker: 'cipla', bare: false }));
test('detectQuery: other company forms', () => {
  ['Cipla wala stock', 'Cipla stock', 'Cipla ki dawai', 'Cipla ka stock', 'Cipla ke products'].forEach(t =>
    eq(P.detectQuery(t), { type: 'company', company: 'Cipla', maker: 'cipla', bare: false }, t));
  eq(P.detectQuery('sun farma ka stock').company, 'Sun Pharma');
  eq(P.detectQuery('Cipla wala'), { type: 'company', company: 'Cipla', maker: 'cipla', bare: true }, 'only the company');
});
test('detectQuery: a brand that sounds like a company stays a medicine ("Ciplar stock")', () =>
  eq(P.detectQuery('Ciplar stock'), { type: 'stock', name: 'ciplar', strength: '' }));
test('parse("Azithromycin 500 siplawala ek patta") -> azithromycin 500, company Cipla, qty 1', () => {
  const s = P.parse('Azithromycin 500 siplawala ek patta');
  eq(s.length, 1, 'segments');
  seg(s[0], { spokenName: 'azithromycin', strength: '500', qty: 1, unit: 'pack', qtyMissing: false, company: 'Cipla', maker: 'cipla' });
  eq(P.isSaltName(s[0].spokenName, ['azithromycin', 'paracetamol']), 'azithromycin', 'salt');
});
test('parse("Dolo 650 do patta") is unchanged (no company)', () =>
  eq(P.parse('Dolo 650 do patta'), [{ spokenName: 'dolo', strength: '650', qty: 2, unit: 'pack', qtyMissing: false, raw: 'dolo 650 do patta', unitWord: 'patta' }]));
test('parse: a brand close to a company name is not cut ("Ciplar ek patta", "Olkem 500 do patta")', () => {
  seg(P.parse('Ciplar ek patta')[0], { spokenName: 'ciplar', qty: 1 });
  seg(P.parse('Olkem 500 do patta')[0], { spokenName: 'olkem', strength: '500', qty: 2 });
  eq(P.parse('Olkem 500 do patta')[0].company, undefined, 'no company');
});

/* ---------- voice sheet: one utterance = one purchase row ---------- */
test('parseSheetRow: "Telma 40, Glenmark, batch T234, expiry March 2028, bees patte, MRP 180, rate 120" -> every field', () =>
  eq(P.parseSheetRow('Telma 40, Glenmark, batch T234, expiry March 2028, bees patte, MRP 180, rate 120'), {
    name: 'telma', strength: '40', company: 'Glenmark', maker: 'glenmark', batch: 'T234', expiry: '2028-03',
    qty: 20, unit: 'pack', unitWord: 'patte', mrp: 180, rate: 120 }));
test('parseSheetRow: any order — "bees patte Telma 40 expiry 3/28 batch T234"', () => {
  const r = P.parseSheetRow('bees patte Telma 40 expiry 3/28 batch T234');
  eq([r.name, r.strength, r.qty, r.unitWord, r.expiry, r.batch], ['telma', '40', 20, 'patte', '2028-03', 'T234']);
});
test('parseSheetRow: Hindi month "expiry agast 2027" and Devanagari "एक्सपायरी मार्च 2028 … एमआरपी 180"', () => {
  eq(P.parseSheetRow('Dolo 650 das patte expiry agast 2027').expiry, '2027-08');
  const r = P.parseSheetRow('टेल्मा 40 बीस पत्ते एक्सपायरी मार्च 2028 एमआरपी 180');
  eq([r.name, r.strength, r.qty, r.expiry, r.mrp], ['telma', '40', 20, '2028-03', 180]);
});
test('parseSheetRow: missing rate stays empty; "lene ka" / "purchase" are the rate; bottle / dabbe units', () => {
  const a = P.parseSheetRow('Ascoril syrup 10 bottle MRP 118');
  eq([a.name, a.qty, a.unitWord, a.mrp, a.rate], ['ascoril syrup', 10, 'bottle', 118, null]);
  eq(P.parseSheetRow('Pan D 5 dabbe lene ka 150').rate, 150);
  eq(P.parseSheetRow('Pan D 5 dabbe purchase 150 MRP 199').rate, 150);
  eq(P.parseSheetRow('Telma 40').qty, null, 'no quantity said');
});
test('parseExpiry: "Mar 2028", "3/28", "2028-3", "agast 2027"; nonsense -> ""', () =>
  eq([P.parseExpiry('Mar 2028'), P.parseExpiry('3/28'), P.parseExpiry('2028-3'), P.parseExpiry('agast 2027'), P.parseExpiry('soon')],
    ['2028-03', '2028-03', '2028-03', '2027-08', '']));
test('detectSheetCommand: remove / export / add to stock / new sheet', () => {
  ['pichli row hatao', 'last row hatao'].forEach(t => eq(P.detectSheetCommand(t), { type: 'removeLast' }, t));
  ['sheet save karo', 'Excel banao', 'excel bana do'].forEach(t => eq(P.detectSheetCommand(t), { type: 'export' }, t));
  eq(P.detectSheetCommand('stock mein daal do'), { type: 'addToStock' });
  eq(P.detectSheetCommand('naya sheet'), { type: 'newSheet' });
});
test('detectSheetCommand: edits — "expiry April 2028 karo", "teesri row ki quantity tees karo", "row 3 qty 30", "MRP 190 karo"', () => {
  eq(P.detectSheetCommand('expiry April 2028 karo'), { type: 'edit', row: null, fields: { expiry: '2028-04' } });
  eq(P.detectSheetCommand('teesri row ki quantity tees karo'), { type: 'edit', row: 3, fields: { qty: 30 } });
  eq(P.detectSheetCommand('row 3 qty 30'), { type: 'edit', row: 3, fields: { qty: 30 } });
  eq(P.detectSheetCommand('MRP 190 karo'), { type: 'edit', row: null, fields: { mrp: 190 } });
});
test('detectSheetCommand: an ordinary row is not a command', () =>
  eq(P.detectSheetCommand('Telma 40, Glenmark, bees patte'), null));

/* ---------- parchi check ---------- */
test('detectCheck: start phrases', () => {
  ['parchi check', 'parchi dekho', 'check karo', 'stock check karo', 'kya kya hai'].forEach(t =>
    eq(P.detectCheck(t), { type: 'start', rest: '' }, t));
  eq(P.detectCheck('Dolo 650 do patta'), null, 'an order');
});
test('detectCheck: end, make bill, "X mat do"', () => {
  ['bas', 'ho gaya', 'done'].forEach(t => eq(P.detectCheck(t), { type: 'end' }, t));
  ['bill bana do', 'sab de do'].forEach(t => eq(P.detectCheck(t), { type: 'toBill' }, t));
  eq(P.detectCheck('Dolo mat do'), { type: 'remove', name: 'dolo' });
});
test('a multi-item reading: "Azee 500, Pan-D, Dolo 650, Ascoril syrup" -> four medicines (quantities optional)', () => {
  const s = P.parse('Azee 500, Pan-D, Dolo 650, Ascoril syrup');
  eq(s.map(x => [x.spokenName, x.strength, x.qtyMissing]), [['azee', '500', true], ['pan d', '', true], ['dolo', '650', true], ['ascoril syrup', '', true]]);
  const started = P.detectCheck('parchi check Azee 500, Pan D');
  eq(P.parse(started.rest).map(x => x.spokenName), ['azee', 'pan d'], 'medicines said with "parchi check"');
});
test('planCheckToBill ("bill bana do"): available -> bill; chosen same-salt -> bill instead; out -> to order; more than in stock -> rest ordered', () => {
  const rows = [
    { spokenName: 'azee', qty: 2, status: 'ok', availability: { id: 'A1', name: 'Azee 500', sellable: 10, packSize: 5 } },
    { spokenName: 'ascoril', qty: null, status: 'ok', availability: { id: 'B1', name: 'Ascoril', sellable: 0 }, chosenAlt: { id: 'B2', name: 'Ascoril Plus' } },
    { spokenName: 'montair lc', qty: 1, status: 'ok', availability: { id: 'C1', name: 'Montair LC', sellable: 0 } },
    { spokenName: 'xyzzy', qty: null, status: 'notfound', availability: null },
    { spokenName: 'pan d', qty: 5, status: 'ok', availability: { id: 'D1', name: 'Pan-D', sellable: 3 } },
    { spokenName: 'azithral', qty: 1, status: 'choose', availability: null }
  ];
  const plan = P.planCheckToBill(rows);
  eq(plan.bill, [{ id: 'A1', name: 'Azee 500', qty: 2, unit: 'pack' }, { id: 'B2', name: 'Ascoril Plus', qty: 1, unit: 'pack' },
    { id: 'D1', name: 'Pan-D', qty: 3, unit: 'pack' }], 'bill');
  eq(plan.order, [{ id: 'C1', name: 'Montair LC', qty: 1 }, { id: '', name: 'Xyzzy', qty: 1 }, { id: 'D1', name: 'Pan-D', qty: 2 }], 'to order');
  eq(plan.unresolved.length, 1, 'waiting for a choice');
});
test('detectQuery: "Pan-D kaunsa batch pehle dena hai?" -> batch question', () =>
  eq(P.detectQuery('Pan-D kaunsa batch pehle dena hai?'), { type: 'batch', name: 'pan d', strength: '' }));

/* ---------- "Kitna hua?" counter ---------- */
test('detectCounter: "agla", "next", "ho gaya", "agla customer" -> next', () =>
  ['agla', 'next', 'ho gaya', 'agla customer', 'next customer'].forEach(t => eq(P.detectCounter(t), { type: 'next' }, t)));
test('detectCounter: "aur Pan-D ek" adds to the same sale', () => {
  eq(P.detectCounter('aur Pan-D ek'), { type: 'add', rest: 'pan d ek' });
  eq(P.parse(P.detectCounter('aur Dolo do').rest).map(s => [s.spokenName, s.qty]), [['dolo', 2]]);
});
test('detectCounter: "<item> hatao" removes that item; "last hatao" / "galat" stay the remove-last command', () => {
  eq(P.detectCounter('Dolo hatao'), { type: 'remove', name: 'dolo' });
  eq(P.detectCounter('Pan D hata do'), { type: 'remove', name: 'pan d' });
  eq([P.detectCounter('last hatao'), P.detectCommand('last hatao')], [null, 'removeLast']);
  eq([P.detectCounter('galat'), P.detectCommand('galat')], [null, 'removeLast']);
});
test('detectCounter: an ordinary order is not a counter command', () =>
  eq([P.detectCounter('Dolo do, Pan-D ek'), P.detectCounter('Dolo 650 do patta')], [null, null]));

/* ---------- one voice command router ---------- */
const actionOf = r => (r ? r.action + (r.view ? ':' + r.view : '') + (r.mode ? ':' + r.mode : '') + (r.theme ? ':' + r.theme : '') : null);
test('routeCommand: every phrase in the command table maps to its action', () => {
  P.VOICE_COMMANDS.forEach(c => c.say.forEach(phrase => {
    const want = c.action + (c.view ? ':' + c.view : '') + (c.mode ? ':' + c.mode : '') + (c.theme ? ':' + c.theme : '');
    eq(actionOf(P.routeCommand(phrase)), want, phrase);
  }));
});
test('routeCommand: misspelled / misheard variants still work (1–2 per command)', () => {
  const variants = {
    total: ['kitna huaa', 'kitnaa hua'], bill: ['bil banao', 'bill banaao'], save: ['save kro', 'saiv karo'],
    next: ['agla custmer', 'nekst'], undo: ['wapas kro', 'galath'], newBill: ['naya bil', 'nayaa bill'],
    print: ['prent karo', 'print nikaalo'], whatsapp: ['watsapp bhejo', 'whatsap karo'],
    expiryShare: ['expiri report whatsapp karo'], expiry: ['expiri batao', 'kya expair ho raha hai'],
    today: ['aaj ka hisab', 'aj ki sale'], check: ['parchee check', 'parchi chek'], camera: ['foto lo', 'scan kro'],
    reset: ['riset karo'], 'tab:stock': ['stok kholo'], 'tab:today': ['aaj kolo'], 'tab:sheet': ['sheet kolo'],
    'tab:settings': ['setings kholo'], 'tab:counter': ['bil kholo'], 'tab:alerts': ['alart kholo'], 'mode:silent': ['silent mod', 'chup rho'],
    'mode:discreet': ['dhire bolo'], 'mode:normal': ['bolna suru karo'], help: ['helpp', 'kya kya bol sakte he'],
    'theme:dark': ['darak mode', 'dark mod'], 'theme:light': ['light mod'], 'theme:auto': ['auto theme']
  };
  Object.entries(variants).forEach(([want, list]) => list.forEach(v => eq(actionOf(P.routeCommand(v)), want, v)));
});
test('routeCommand: arguments — customer, doctor, payment, discount, stock question, stock in', () => {
  eq([P.routeCommand('Sharma ji ke liye').action, P.routeCommand('Sharma ji ke liye').name], ['customer', 'Sharma ji']);
  eq(P.routeCommand('customer Sharma').name, 'Sharma');
  eq([P.routeCommand('doctor Mehta').action, P.routeCommand('Dr Mehta ki parchi').name], ['doctor', 'Dr. Mehta']);
  ['UPI', 'UPI se', 'cash', 'card', 'udhaar', 'khate mein likh do'].forEach(t => eq(P.routeCommand(t).action, 'payment', t));
  eq(P.routeCommand('khate mein likh do').mode, 'udhaar');
  eq([P.routeCommand('discount 10 percent').action, P.routeCommand('20 rupaye kam').value], ['discount', 20]);
  eq(P.routeCommand('Dolo 650 kitna bacha hai').action, 'stockQuery');
  eq(P.routeCommand('stock aaya Telma 40 bees patte').action, 'stockIn');
  eq(P.routeCommand('maal aaya Dolo 650 pachaas patte').action, 'stockIn');
});
test('orders are never commands', () => {
  ['Dolo 650 do patta', 'Pan-D ek strip', 'Dolo do, Pan-D ek', 'Telma 40', 'Azithral 500 ek patta', 'Sharma ji ke liye Dolo do',
    'UPI se Dolo do patta', 'doctor Mehta Pan D ek strip', 'aur Pan-D ek'].forEach(t => eq(P.routeCommand(t), null, t));
});
test('"Sharma ji ke liye Dolo do": not a command; the order sets the customer AND adds Dolo ×2', () => {
  eq(P.routeCommand('Sharma ji ke liye Dolo do'), null);
  const c = P.detectCustomer('Sharma ji ke liye Dolo do');
  eq(c.name, 'Sharma ji');
  eq(P.parse(c.rest).map(s => [s.spokenName, s.qty]), [['dolo', 2]]);
});
test('destructive commands are marked; only "haan" within 10 s proceeds', () => {
  ['naya bill', 'sab hatao', 'reset'].forEach(t => eq(P.routeCommand(t).destructive, true, t));
  eq(P.routeCommand('print karo').destructive, false);
  let now = 0;
  const c = P.createConfirm({ now: () => now, ms: 10000 });
  eq(c.answer('haan'), null, 'nothing waiting');
  c.ask({ action: 'newBill' });
  now = 9000;
  eq(c.pending().action, 'newBill');
  eq(c.answer('haan'), { result: 'yes', command: { action: 'newBill' } }, 'haan in time');
  eq(c.pending(), null, 'answered');
  c.ask({ action: 'reset' }); now = 10000;
  eq(c.answer('Dolo do').result, 'no', 'anything else cancels');
  c.ask({ action: 'reset' }); now = 20001;
  eq([c.pending(), c.answer('haan').result], [null, 'expired'], 'too late');
});
test('help lists every command (grouped), each with an example to say', () => {
  const groups = P.helpGroups();
  const listed = groups.flatMap(g => g.items.map(i => i.action + (i.view ? ':' + i.view : '') + (i.mode ? ':' + i.mode : '') + (i.theme ? ':' + i.theme : '')));
  const all = P.VOICE_COMMANDS.map(c => c.action + (c.view ? ':' + c.view : '') + (c.mode ? ':' + c.mode : '') + (c.theme ? ':' + c.theme : ''))
    .concat(P.ARG_COMMANDS.map(c => c.action));
  eq(all.filter(a => !listed.includes(a)), [], 'missing from help');
  eq(groups.every(g => g.items.every(i => i.example)), true, 'examples');
  groups.forEach(g => g.items.forEach(i => {
    const r = P.routeCommand(i.example);
    if (r) eq(r.action, i.action, 'example "' + i.example + '" runs its command');
  }));
});
test('WhatsApp link: location.assign is used (mocked); installed app or a blocked link -> the big button', () => {
  const calls = [];
  eq(P.shareLink('https://wa.me/?text=hi', { assign: u => calls.push(u) }), 'opened');
  eq(calls, ['https://wa.me/?text=hi']);
  eq(P.shareLink('https://wa.me/?text=hi', { assign: () => { throw new Error('blocked'); } }), 'button');
  eq(P.shareLink('https://wa.me/?text=hi', { standalone: true, assign: u => calls.push(u) }), 'button');
  eq(calls.length, 1, 'not opened from the installed app');
});

/* ---------- voice privacy commands ---------- */
test('detectVoiceMode: silent / discreet / normal phrases (also Devanagari)', () => {
  ['chup raho', 'silent mode', 'awaaz band', 'आवाज़ बंद'].forEach(t => eq(P.detectVoiceMode(t), 'silent', t));
  ['dheere bolo', 'discreet mode', 'private mode'].forEach(t => eq(P.detectVoiceMode(t), 'discreet', t));
  ['bolna shuru karo', 'awaaz chalu', 'normal mode'].forEach(t => eq(P.detectVoiceMode(t), 'normal', t));
});
test('mode commands are not orders or bill commands; orders are not mode commands', () => {
  ['chup raho', 'dheere bolo', 'awaaz chalu'].forEach(t => {
    eq(P.detectCommand(t), null, t + ' command');
    eq(P.detectCheck(t), null, t + ' check');
  });
  ['Dolo 650 do patta', 'chup raho Dolo', 'haan'].forEach(t => eq(P.detectVoiceMode(t), null, t));
});

console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
process.exit(failed ? 1 : 0);
