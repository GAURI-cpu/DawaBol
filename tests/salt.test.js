/*
 * salt.test.js — checks the salt helpers (src/services/salt.js) and salt-name matching (public/js/parser).
 * Run:  node tests/salt.test.js
 * Prints PASS/FAIL for each test and a final count; exits with code 1 if anything fails.
 * Requiring server.js does not start the server (it only starts when run directly).
 */
const { parseSalt, saltKey } = require('../src/services/salt.js');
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

/* ---------- parseSalt ---------- */
test('parseSalt("Paracetamol (650mg)")', () =>
  eq(parseSalt('Paracetamol (650mg)'), [{ name: 'paracetamol', amount: '650mg' }]));
test('parseSalt("Amoxycillin (500mg) + Clavulanic Acid (125mg)") unifies amoxycillin', () =>
  eq(parseSalt('Amoxycillin (500mg) + Clavulanic Acid (125mg)'),
    [{ name: 'amoxicillin', amount: '500mg' }, { name: 'clavulanic acid', amount: '125mg' }]));
test('parseSalt("Pantoprazole (40mg) + Domperidone (30mg)")', () =>
  eq(parseSalt('Pantoprazole (40mg) + Domperidone (30mg)'),
    [{ name: 'pantoprazole', amount: '40mg' }, { name: 'domperidone', amount: '30mg' }]));
test('parseSalt: extra spaces as in the Kaggle file ("Amoxycillin  (500mg) ")', () =>
  eq(parseSalt('Amoxycillin  (500mg) ,  Clavulanic Acid (125mg)'),
    [{ name: 'amoxicillin', amount: '500mg' }, { name: 'clavulanic acid', amount: '125mg' }]));
test('parseSalt: syrup dose "30mg/5ml" and "Paracetamol/Acetaminophen"', () =>
  eq(parseSalt('Paracetamol/Acetaminophen (125 mg/5 ml)'), [{ name: 'paracetamol', amount: '125mg/5ml' }]));
test('parseSalt: note in brackets before the dose stays in the name', () =>
  eq(parseSalt('Doxylamine (10mg) + Vitamin B6 (Pyridoxine) (10mg)'),
    [{ name: 'doxylamine', amount: '10mg' }, { name: 'vitamin b6 (pyridoxine)', amount: '10mg' }]));
test('parseSalt: comma inside a name is not a split ("Rabies vaccine, Human (2.5IU)")', () =>
  eq(parseSalt('Rabies vaccine, Human (2.5IU)'), [{ name: 'rabies vaccine, human', amount: '2.5iu' }]));
test('parseSalt: "(NA)" dose -> empty amount; empty salt -> []', () => {
  eq(parseSalt('Rabies vaccine, Human (NA)'), [{ name: 'rabies vaccine, human', amount: '' }]);
  eq(parseSalt(''), []);
});

/* ---------- saltKey ---------- */
test('saltKey is the same whatever the order and spelling', () => {
  const a = saltKey('Amoxycillin (500mg) + Clavulanic Acid (125mg)');
  const b = saltKey('Clavulanic Acid (125mg) + Amoxicillin (500mg)');
  eq(a, 'amoxicillin:500mg+clavulanic acid:125mg', 'key');
  eq(a, b, 'same key');
});
test('saltKey differs when the dose differs', () => {
  if (saltKey('Paracetamol (650mg)') === saltKey('Paracetamol (500mg)')) throw new Error('650mg and 500mg gave the same key');
});
test('saltKey accepts an item object', () => eq(saltKey({ salt: 'Paracetamol (650mg)' }), 'paracetamol:650mg'));

/* ---------- isSaltName ---------- */
const NAMES = ['amoxicillin', 'azithromycin', 'cetirizine', 'clavulanic acid', 'domperidone', 'metformin',
  'pantoprazole', 'paracetamol', 'telmisartan', 'vitamin b6 (pyridoxine)'];
test('isSaltName("parasitamol") -> paracetamol', () => eq(P.isSaltName('parasitamol', NAMES), 'paracetamol'));
test('isSaltName: Devanagari "पैरासिटामोल" -> paracetamol', () =>
  eq(P.isSaltName(P.normalize('पैरासिटामोल'), NAMES), 'paracetamol'));
test('isSaltName: common salts by sound', () => {
  for (const [said, want] of [['pantoprazol', 'pantoprazole'], ['amoxycillin', 'amoxicillin'], ['cetrizine', 'cetirizine'],
    ['azithromycin', 'azithromycin'], ['metformin', 'metformin'], ['telmisartan', 'telmisartan']]) {
    eq(P.isSaltName(said, NAMES), want, said);
  }
});
test('isSaltName: brand names are not salts', () => {
  for (const brand of ['dolo', 'pan d', 'telma', 'azithral', 'augmentin', 'crocin']) eq(P.isSaltName(brand, NAMES), null, brand);
});
test('detectCommand("sasta wala") -> cheaper', () => {
  eq(P.detectCommand('sasta wala'), 'cheaper');
  eq(P.detectCommand('सबसे सस्ता'), 'cheaper');
  eq(P.detectCommand('paracetamol sasta wala do patta'), null);
});

console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
process.exit(failed ? 1 : 0);
