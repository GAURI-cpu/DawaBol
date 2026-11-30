/*
 * reply.test.js — the reply sentences (public/js/voice/replyText.js) in Hindi, Hinglish and English: one short
 * sentence per action, the medicine named once (brand + strength, no "Tablet" / "strip of 10"), and how it is
 * spoken: Devanagari for a Hindi voice (Dolo -> डोलो, Pan-D -> पैन डी), Hinglish for an English voice when the
 * device has no Hindi voice.
 * Run:  node tests/reply.test.js
 */
'use strict';
const R = require('../public/js/voice/replyText.js');
const { transliterate } = require('../public/js/parser/index.js');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('PASS  ' + name); }
  catch (err) { failed++; console.log('FAIL  ' + name + '\n        ' + err.message); }
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label || 'value'}: expected ${e}, got ${a}`);
}
// How many times a word occurs in a text.
const count = (text, word) => (String(text).match(new RegExp(word, 'gi')) || []).length;

const DOLO = { brand: 'Dolo', strength: '650', name: 'Dolo 650 Tablet', pack: 'strip', packSize: 15 };
const DOLO500 = { brand: 'Dolo', strength: '500', name: 'Dolo 500 Tablet', pack: 'strip' };
const PAND = { brand: 'Pan-D', strength: '', name: 'Pan-D Capsule PR', pack: 'strip' };
const AUG = { brand: 'Augmentin 625 Duo', strength: '625', name: 'Augmentin 625 Duo Tablet', pack: 'strip' };
const SYRUP = { brand: 'Benadryl', strength: '', name: 'Benadryl Syrup', pack: 'bottle' };

test('spokenName: brand + strength, never "Tablet" / "Capsule PR" / the strength twice', () => {
  eq([R.spokenName(DOLO), R.spokenName(PAND), R.spokenName(AUG), R.spokenName({ brand: 'Moxybless CV 500mg/125mg', strength: '' })],
    ['Dolo 650', 'Pan-D', 'Augmentin 625 Duo', 'Moxybless CV 500/125']);
});

test('added (hi): "Dolo 650, 2 पत्ते जोड़ दिए, कुल ₹66।" — one sentence, the name once', () => {
  const s = R.addedSentence([{ item: DOLO, qty: 2, unit: 'pack' }], 66, 'hi');
  eq(s, 'Dolo 650, 2 पत्ते जोड़ दिए, कुल ₹66।');
  eq(count(s, 'Dolo'), 1, 'name once');
});
test('added (hinglish / en)', () => {
  eq(R.addedSentence([{ item: DOLO, qty: 2, unit: 'pack' }], 66, 'hinglish'), 'Dolo 650, 2 patte jod diye, kul ₹66.');
  eq(R.addedSentence([{ item: DOLO, qty: 2, unit: 'pack' }], 66, 'en'), 'Added Dolo 650, 2 strips. Total ₹66.');
  eq(R.addedSentence([{ item: PAND, qty: 1, unit: 'pack' }], 199, 'hi'), 'Pan-D, 1 पत्ता जोड़ दिया, कुल ₹199।');
});
test('added: two medicines, tablets and a bottle', () => {
  const lines = [{ item: DOLO, qty: 10, unit: 'tab' }, { item: SYRUP, qty: 1, unit: 'pack' }];
  eq(R.addedSentence(lines, 120.5, 'hi'), 'Dolo 650, 10 गोलियां; Benadryl, 1 बोतल जोड़ दिए, कुल ₹120.50।');
  eq(R.addedSentence(lines, 120.5, 'hinglish'), 'Dolo 650, 10 goliyan; Benadryl, 1 bottle jod diye, kul ₹120.50.');
  eq(R.addedSentence(lines, 120.5, 'en'), 'Added Dolo 650, 10 tablets; Benadryl, 1 bottle. Total ₹120.50.');
});
test('total only', () => {
  eq([R.totalSentence(66, 'hi'), R.totalSentence(66, 'hinglish'), R.totalSentence(66, 'en')], ['कुल ₹66।', 'Kul ₹66.', 'Total ₹66.']);
});
test('choose: "कौन सा? Dolo 650 या Dolo 500?" — each option once, at most 3', () => {
  eq(R.chooseSentence([DOLO, DOLO500], 'hi'), 'कौन सा? Dolo 650 या Dolo 500?');
  eq(R.chooseSentence([DOLO, DOLO500], 'hinglish'), 'Kaun sa? Dolo 650 ya Dolo 500?');
  eq(R.chooseSentence([DOLO, DOLO500, PAND, AUG], 'en'), 'Which one? Dolo 650 or Dolo 500 or Pan-D?');
  eq(R.chooseSentence([DOLO, DOLO], 'en'), 'Which one? Dolo 650?', 'the same name never twice');
});
test('confirm: "Pan-D, यही?" / "Pan-D, yahi?" / "Pan-D, right?"', () => {
  eq([R.confirmSentence(PAND, 'hi'), R.confirmSentence(PAND, 'hinglish'), R.confirmSentence(PAND, 'en')], ['Pan-D, यही?', 'Pan-D, yahi?', 'Pan-D, right?']);
});

test('Hindi voice: Latin brand words become Devanagari (Dolo -> डोलो, Pan-D -> पैन डी, Tablet -> टैबलेट), digits stay', () => {
  eq(['Dolo', 'Pan', 'D', 'Crocin', 'Telma', 'Azithral', 'LC', 'CV', 'Tablet', 'Benadryl'].map(R.latinWordToDevanagari),
    ['डोलो', 'पैन', 'डी', 'क्रोसिन', 'टेल्मा', 'अज़िथ्रल', 'एलसी', 'सीवी', 'टैबलेट', 'बेनड्रिल']);
  eq(R.toHindiSpeech('Dolo 650, 2 पत्ते जोड़ दिए, कुल ₹66।'), 'डोलो 650, 2 पत्ते जोड़ दिए, कुल 66 रुपये।');
  eq(R.toHindiSpeech('कौन सा? Pan-D या Montair LC?'), 'कौन सा? पैन डी या मोन्टैर एलसी?');
});
test('spoken replies drop "Tablet / Capsule / Strip of 10"', () => {
  eq(R.toHindiSpeech('Dolo 650 Tablet, strip of 15 जोड़ दिया'), 'डोलो 650, जोड़ दिया');
  eq(R.toLatinSpeech('Added Dolo 650 Tablet (strip of 10). Total ₹66.', 'en'), 'Added Dolo 650. Total 66 rupees.');
});
test('speechFor: hi with a Hindi voice -> Devanagari, hi-IN', () => {
  eq(R.speechFor('Dolo 650, 2 पत्ते जोड़ दिए, कुल ₹66।', 'hi', true, transliterate),
    { text: 'डोलो 650, 2 पत्ते जोड़ दिए, कुल 66 रुपये।', lang: 'hi-IN' });
});
test('speechFor: hi WITHOUT a Hindi voice -> the Hinglish twin, en-IN (never a voice that cannot read it)', () => {
  const part = R.replyPart(l => R.addedSentence([{ item: DOLO, qty: 2, unit: 'pack' }], 66, l), 'hi');
  eq(part.hinglish, 'Dolo 650, 2 patte jod diye, kul ₹66.');
  eq(R.speechFor(part.text, 'hi', false, transliterate, part.hinglish), { text: 'Dolo 650, 2 patte jod diye, kul 66 rupaye.', lang: 'en-IN' });
  // A sentence without a twin is transliterated: still Latin for the English voice.
  eq(/^[\x00-\x7F]*$/.test(R.speechFor('कौन सा? Dolo 650 या Dolo 500?', 'hi', false, transliterate).text), true, 'Latin only');
});
test('speechFor: Hinglish and English use the English (India) voice, Latin text', () => {
  eq(R.speechFor('Kaun sa? Dolo 650 ya Dolo 500?', 'hinglish', true, transliterate), { text: 'Kaun sa? Dolo 650 ya Dolo 500?', lang: 'en-IN' });
  eq(R.speechFor('Total ₹66.', 'en', true, transliterate), { text: 'Total 66 rupees.', lang: 'en-IN' });
});

console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
process.exit(failed ? 1 : 0);
