/*
 * parser/numbers.js — every Hindi number word, as data, and a generator for tests.
 *
 * Hindi numbers 0–99 are each their own word (इक्यावन = 51, निन्यानवे = 99), so they are listed one by one with
 * the common spelling variants (छह / छः / छे, पैंतालीस / पैंतालिस ...). text.js turns every spelling into the Latin
 * form transliterate() gives it (and adds Hinglish romanizations), so readNumberPhrase() reads Devanagari and
 * Latin alike. Multipliers (सौ, हज़ार, लाख, करोड़), fractions (साढ़े, सवा, पौने, डेढ़, ढाई, आधा) and decimals
 * (पॉइंट / दशमलव) are listed here too.
 *
 *   hindiWords(650)  -> "छह सौ पचास"        (the reverse generator, for tests)
 *   englishWords(650) -> "six hundred fifty"
 */

// n -> spellings, the first one canonical.
export const HINDI_0_99 = [
  ['शून्य', 'ज़ीरो', 'जीरो'],
  ['एक'], ['दो'], ['तीन'], ['चार'], ['पांच', 'पाँच'], ['छह', 'छः', 'छे', 'छै', 'छ'], ['सात'], ['आठ'], ['नौ'], ['दस'],
  ['ग्यारह', 'ग्यारा'], ['बारह', 'बारा'], ['तेरह', 'तेरा'], ['चौदह', 'चौदा'], ['पंद्रह', 'पन्द्रह', 'पंद्रा'], ['सोलह', 'सोला'],
  ['सत्रह', 'सतरह', 'सत्रा'], ['अठारह', 'अठारा'], ['उन्नीस', 'उन्निस'],
  ['बीस'], ['इक्कीस', 'इक्किस'], ['बाईस', 'बाइस'], ['तेईस', 'तेइस'], ['चौबीस', 'चौबिस'], ['पच्चीस', 'पच्चिस'], ['छब्बीस', 'छब्बिस'],
  ['सत्ताईस', 'सत्ताइस'], ['अट्ठाईस', 'अट्ठाइस', 'अठ्ठाईस'], ['उनतीस', 'उनतिस'],
  ['तीस'], ['इकतीस', 'इकतिस', 'इकत्तीस'], ['बत्तीस', 'बत्तिस'], ['तैंतीस', 'तैंतिस', 'तेंतीस'], ['चौंतीस', 'चौंतिस'], ['पैंतीस', 'पैंतिस'],
  ['छत्तीस', 'छत्तिस'], ['सैंतीस', 'सैंतिस'], ['अड़तीस', 'अड़तिस'], ['उनतालीस', 'उनतालिस', 'उन्तालीस'],
  ['चालीस', 'चालिस'], ['इकतालीस', 'इकतालिस'], ['बयालीस', 'बयालिस', 'बियालीस'], ['तैंतालीस', 'तैंतालिस', 'तेंतालीस'],
  ['चवालीस', 'चौवालीस', 'चवालिस', 'चव्वालीस'], ['पैंतालीस', 'पैंतालिस'], ['छियालीस', 'छियालिस'], ['सैंतालीस', 'सैंतालिस'],
  ['अड़तालीस', 'अड़तालिस'], ['उनचास'],
  ['पचास'], ['इक्यावन'], ['बावन'], ['तिरपन', 'तिरेपन'], ['चौवन', 'चव्वन'], ['पचपन'], ['छप्पन'], ['सत्तावन'], ['अट्ठावन', 'अठावन'], ['उनसठ'],
  ['साठ'], ['इकसठ'], ['बासठ'], ['तिरसठ', 'तिरेसठ'], ['चौंसठ'], ['पैंसठ'], ['छियासठ'], ['सड़सठ', 'सरसठ'], ['अड़सठ'], ['उनहत्तर'],
  ['सत्तर'], ['इकहत्तर'], ['बहत्तर'], ['तिहत्तर'], ['चौहत्तर'], ['पचहत्तर'], ['छिहत्तर'], ['सतहत्तर'], ['अठहत्तर'], ['उन्यासी', 'उनासी', 'उन्नासी'],
  ['अस्सी'], ['इक्यासी'], ['बयासी'], ['तिरासी'], ['चौरासी'], ['पचासी'], ['छियासी'], ['सत्तासी'], ['अट्ठासी'], ['नवासी', 'नव्वासी'],
  ['नब्बे'], ['इक्यानवे', 'इक्यानबे'], ['बानवे', 'बानबे'], ['तिरानवे', 'तिरानबे'], ['चौरानवे', 'चौरानबे'], ['पचानवे', 'पचानबे'],
  ['छियानवे', 'छियानबे'], ['सत्तानवे', 'सत्तानबे'], ['अट्ठानवे', 'अट्ठानबे'], ['निन्यानवे', 'निन्यानबे']
];

// Multipliers.
export const HINDI_MULTIPLIERS = [['सौ', 100], ['सै', 100], ['हज़ार', 1000], ['हजार', 1000], ['लाख', 100000], ['करोड़', 10000000], ['करोड', 10000000]];
// Fractions said before a number (साढ़े छह सौ = 6.5 × 100 = 650, सवा सौ = 125, पौने दो = 1.75).
export const HINDI_FRACTIONS = [['साढ़े', 0.5], ['साढे', 0.5], ['सवा', 0.25], ['पौने', -0.25], ['पोने', -0.25]];
// Numbers that are fractions themselves.
export const HINDI_HALVES = [['डेढ़', 1.5], ['डेढ', 1.5], ['ढाई', 2.5], ['अढ़ाई', 2.5], ['आधा', 0.5], ['आधी', 0.5], ['आधे', 0.5]];
// The decimal point ("ज़ीरो पॉइंट पांच" = 0.5).
export const HINDI_POINT = ['पॉइंट', 'पॉइन्ट', 'पोइंट', 'प्वाइंट', 'दशमलव'];

// Hinglish / typed romanizations (what people type and what hi-IN speech gives in Latin), beyond transliteration.
export const LATIN_FRACTIONS = { sadhe: 0.5, saadhe: 0.5, saade: 0.5, sade: 0.5, sarhe: 0.5, saarhe: 0.5, sava: 0.25, savaa: 0.25, sawa: 0.25,
  sawaa: 0.25, paune: -0.25, pone: -0.25, paunay: -0.25 };
export const LATIN_HALVES = { dedh: 1.5, derh: 1.5, dedhh: 1.5, dhai: 2.5, dhaai: 2.5, dhaee: 2.5, adhai: 2.5, arhai: 2.5 };
export const LATIN_MULTIPLIERS = { sau: 100, hundred: 100, hazaar: 1000, hazar: 1000, hajar: 1000, hajaar: 1000, thousand: 1000,
  lakh: 100000, lac: 100000, lakhs: 100000, crore: 10000000, karod: 10000000, karor: 10000000 };
export const LATIN_POINT = new Set(['point', 'pointt', 'dashamlav', 'dashamalav', 'decimal']);
export const LATIN_ZERO = { zero: 0, shunya: 0, shoonya: 0, jiro: 0, ziro: 0 };

// English 0–99.
const EN_ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen',
  'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const EN_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
export function englishUnder100(n) {
  if (n < 20) return EN_ONES[n];
  return EN_TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + EN_ONES[n % 10] : '');
}

/* ---------------- Reverse generators (for tests) ---------------- */

// n (0 .. 99,99,99,999) in Hindi words, the canonical spelling: 650 -> "छह सौ पचास", 1050 -> "एक हज़ार पचास".
export function hindiWords(n, variant) {
  const pick = k => { const list = HINDI_0_99[k]; return variant ? list[variant % list.length] : list[0]; };
  if (n < 100) return pick(n);
  const parts = [];
  const crore = Math.floor(n / 1e7), lakh = Math.floor(n / 1e5) % 100, thousand = Math.floor(n / 1000) % 100, hundred = Math.floor(n / 100) % 10, rest = n % 100;
  if (crore) parts.push(pick(crore), 'करोड़');
  if (lakh) parts.push(pick(lakh), 'लाख');
  if (thousand) parts.push(pick(thousand), 'हज़ार');
  if (hundred) parts.push(pick(hundred), 'सौ');
  if (rest) parts.push(pick(rest));
  return parts.join(' ');
}

// n (0 .. 999,999) in English words: 650 -> "six hundred fifty".
export function englishWords(n) {
  if (n < 100) return englishUnder100(n);
  const parts = [];
  const thousand = Math.floor(n / 1000), hundred = Math.floor(n / 100) % 10, rest = n % 100;
  if (thousand) parts.push(thousand < 100 ? englishUnder100(thousand) : englishWords(thousand), 'thousand');
  if (hundred) parts.push(EN_ONES[hundred], 'hundred');
  if (rest) parts.push(englishUnder100(rest));
  return parts.join(' ');
}
