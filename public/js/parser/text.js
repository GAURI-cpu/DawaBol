/*
 * parser/text.js — word lists, Devanagari -> Latin, normalize(), spoken numbers -> digits, small word helpers.
 * Shared by the browser and Node (server, tests, benchmark). No dependencies.
 */
import { companyByKey, phon } from './fuzzy.js';
import { HINDI_0_99, HINDI_FRACTIONS, HINDI_HALVES, HINDI_MULTIPLIERS, HINDI_POINT, LATIN_FRACTIONS, LATIN_HALVES, LATIN_MULTIPLIERS,
  LATIN_POINT, LATIN_ZERO } from './numbers.js';

/* ---------------------------------------------------------------- *
 * Word lists
 * ---------------------------------------------------------------- */

// Spoken number words -> value. Extra spellings (sat, ath, bis, adha...) are what
// Devanagari input becomes after transliteration (सात -> sat, आठ -> ath, बीस -> bis).
export const NUMBER_WORDS = {
  ek: 1, one: 1,
  do: 2, two: 2,
  teen: 3, tin: 3, three: 3,
  char: 4, chaar: 4, four: 4,
  paanch: 5, panch: 5, five: 5,
  chhe: 6, chah: 6, chhah: 6, chhai: 6, six: 6,
  saat: 7, sat: 7, seven: 7,
  aath: 8, ath: 8, eight: 8,
  nau: 9, nine: 9,
  das: 10, ten: 10,
  gyarah: 11, gyara: 11, eleven: 11,
  barah: 12, bara: 12, twelve: 12,
  pandrah: 15, pandra: 15, fifteen: 15,
  bees: 20, bis: 20, twenty: 20,
  aadha: 0.5, adha: 0.5, half: 0.5
};

// Unit words -> "pack" (a whole strip/bottle/box) or "tab" (single tablets/capsules).
export const UNIT_WORDS = {};
['patta', 'patte', 'patti', 'pattey', 'pata', 'strip', 'strips', 'pack', 'packs', 'packet', 'packets', 'box', 'boxes',
  'dabba', 'dabbe', 'dibba', 'dibbe', 'bottle', 'bottles', 'botal', 'tube', 'tubes', 'sachet', 'sachets']
  .forEach(w => { UNIT_WORDS[w] = 'pack'; });
['tablet', 'tablets', 'tab', 'tabs', 'goli', 'goliyan', 'capsule', 'capsules']
  .forEach(w => { UNIT_WORDS[w] = 'tab'; });

// Misheard quantity / unit words, fixed in normalize(): fast speech glues "ek strip" into "extrap" and turns
// "strip" into "strap". These are never medicine names. (Read with the order by parser/spot.js too.)
export const WORD_FIXES = {
  extrap: 'ek strip', extrip: 'ek strip', ekstrip: 'ek strip', ekstrap: 'ek strip', ekstrips: 'ek strip', xtrip: 'ek strip',
  xstrip: 'ek strip', exstrip: 'ek strip', estrip: 'ek strip', extrips: 'ek strip', ekpatta: 'ek patta', dopatte: 'do patte',
  dopatta: 'do patta', teenpatte: 'teen patte', ekgoli: 'ek goli', dogoli: 'do goli', teengoli: 'teen goli',
  strap: 'strip', straps: 'strip', strep: 'strip', streep: 'strip', istrip: 'strip', isstrip: 'strip', stripe: 'strip', stripes: 'strip',
  pate: 'patte', patey: 'patte', patty: 'patte', pattay: 'patte', pathe: 'patte', patthe: 'patte', pataa: 'patta',
  goliya: 'goli', goliyaan: 'goli', golee: 'goli', golia: 'goli', tablate: 'tablet', tablit: 'tablet',
  // Devanagari units as transliterated: पत्तों, टैबलेट, टेबलेट, स्ट्रिप्स, कैप्सूल, गोलियाँ
  patton: 'patte', patto: 'patte', pattom: 'patte', taiblet: 'tablet', taiblets: 'tablet', teblet: 'tablet', tebalet: 'tablet',
  taibalet: 'tablet', kaipsul: 'capsule', kaipsool: 'capsule', kepsul: 'capsule', goliyon: 'goli',
  sheeshi: 'bottle', shishi: 'bottle', sheesi: 'bottle', shisi: 'bottle', botel: 'bottle', bottal: 'bottle', dibbi: 'dabba', daba: 'dabba'
};
// Two heard words that are one quantity + unit ("x trip" = "ek strip").
export const PAIR_FIXES = { 'x trip': 'ek strip', 'x strip': 'ek strip', 'ex trip': 'ek strip', 'ek trip': 'ek strip', 'ex strip': 'ek strip',
  'eks trip': 'ek strip', 'eck strip': 'ek strip' };
function fixWords(words) {
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const pair = PAIR_FIXES[words[i] + ' ' + words[i + 1]];
    if (pair) { out.push(...pair.split(' ')); i++; continue; }
    const fix = Object.prototype.hasOwnProperty.call(WORD_FIXES, words[i]) ? WORD_FIXES[words[i]] : null;
    if (fix) out.push(...fix.split(' ')); else out.push(words[i]);
  }
  return out;
}

// Polite or linking words that carry no meaning for the bill.
// (vala/vali/chahie are how Devanagari वाला/वाली/चाहिए come out after transliteration.)
export const FILLER_WORDS = new Set(['ka', 'ki', 'ke', 'de', 'dena', 'dedo', 'dijiye', 'chahiye', 'chahie',
  'bhai', 'bhaiya', 'please', 'wala', 'wali', 'wale', 'vala', 'vali', 'vale', 'the', 'of', 'mg']);

// Words said around an order that are never part of a medicine's name ("dolo do patte sir", "bas", "jaldi").
// They are left out of the spoken name, never start a new item, and a segment made only of them has no name.
export const ORDER_NOISE = new Set(['sir', 'madam', 'mam', 'maam', 'bhi', 'lo', 'le', 'lena', 'lijiye', 'jaldi', 'zara', 'jara',
  'thoda', 'yaar', 'yar', 'boss', 'ji', 'haan', 'han', 'acha', 'accha', 'achha', 'ok', 'okay', 'hai', 'hain', 'ho', 'toh',
  'bas', 'abhi', 'aap', 'mujhe', 'muje', 'hume', 'humein', 'hamein', 'dawai', 'dawa', 'dawaai', 'davai', 'medicine', 'liye',
  'tak', 'bhej', 'bhejo', 'rakh', 'rakho', 'karo', 'kar', 'kardo', 'dijiye', 'dena', 'de', 'dedo', 'chahiye', 'chahie', 'wala',
  'wali', 'wale', 'vala', 'vali', 'vale', 'ek', 'aur', 'please', 'plz', 'bhaiya', 'bhai', 'uncle', 'aunty', 'didi']);

// Words that separate one medicine from the next ("और" becomes "aur" after transliteration).
export const SPLIT_WORDS = new Set(['aur', 'and', 'और', 'phir', 'fir', 'plus', 'saath']);

// Voice commands. Single words only count when they are the whole utterance.
export const COMMANDS = [
  ['removeLast', ['last item hatao', 'last hatao', 'pichla hatao', 'pichhla hatao', 'remove last', 'undo', 'galat hai', 'galat', 'galat ho gaya']],
  ['cancel', ['cancel', 'radd', 'rad karo', 'clear', 'sab hatao', 'naya bill', 'new bill']],
  // "sasta wala" -> swap the last line to the cheapest medicine with the same salt
  // "print karo" -> print the saved bill and dosage slip
  ['print', ['print karo', 'print kar do', 'print kijiye', 'print karein', 'bill print karo', 'print', 'printout', 'chhaap do', 'chhap do']],
  ['cheaper', ['sasta wala', 'sasta wali', 'sasta do', 'sasta dena', 'sasta wala do', 'sabse sasta', 'sasta', 'sasti',
    'cheaper', 'cheapest', 'cheaper one', 'cheapest one', 'something cheaper']],
  ['confirm', ['haan', 'han', 'haa', 'ha', 'ok', 'okay', 'confirm', 'theek hai', 'thik hai', 'sahi hai',
    'yes', 'done', 'save', 'bill karo', 'bana do']]
];

// Ordinal words used when picking from a list of options.
export const ORDINALS = {
  pehla: 0, pahla: 0, pehle: 0, pahle: 0, first: 0,
  doosra: 1, dusra: 1, doosre: 1, dusre: 1, second: 1,
  teesra: 2, tisra: 2, teesre: 2, tisre: 2, third: 2
};

// Pharma companies chemists name at the counter ("Cipla wala", "Sun Pharma ka", "Mankind ki dawai").
// name: shown and spoken. maker: how the catalogue's manufacturer name starts (the server filters on it).
// say: spoken forms; they are compared by sound, so "sipla", "seepla", "sipala" all mean Cipla.
export const COMPANIES = [
  ['Cipla', 'cipla', ['cipla']],
  ['Sun Pharma', 'sun pharma', ['sun pharma', 'sun']],
  ['Mankind', 'mankind', ['mankind']],
  ['Alkem', 'alkem', ['alkem']],
  ['Lupin', 'lupin', ['lupin']],
  ['Zydus', 'zydus', ['zydus']],
  ['Intas', 'intas', ['intas']],
  ['Torrent', 'torrent', ['torrent']],
  ['Abbott', 'abbott', ['abbott']],
  ['Glenmark', 'glenmark', ['glenmark']],
  ["Dr Reddy's", 'dr reddy', ['dr reddy', 'dr reddys', 'doctor reddy', 'doctor reddys']],
  ['Micro Labs', 'micro labs', ['micro labs']],
  ['Macleods', 'macleods', ['macleods']],
  ['Emcure', 'emcure', ['emcure']],
  ['Alembic', 'alembic', ['alembic']],
  ['Ipca', 'ipca', ['ipca']],
  ['Wockhardt', 'wockhardt', ['wockhardt']],
  ['Ajanta', 'ajanta', ['ajanta']],
  ['Aristo', 'aristo', ['aristo']],
  ['Leeford', 'leeford', ['leeford']],
  ['Cadila', 'cadila', ['cadila']],
  ['Pfizer', 'pfizer', ['pfizer']],
  ['GSK', 'glaxo', ['gsk', 'glaxo']],
  ['Sanofi', 'sanofi', ['sanofi']],
  ['Novartis', 'novartis', ['novartis']],
  ['Himalaya', 'himalaya', ['himalaya']]
].map(([name, maker, say]) => ({ name, maker, keys: say.map(x => ({ key: phon(x), words: x.split(' ').length })) }));

// Hindi endings that speech recognition glues onto a company name: "siplawala", "ciplaka", "sunwali".
export const GLUED_SUFFIX_RE = /^([a-z]{3,}?)(waala|waali|waale|wala|wali|wale|vala|vali|vale|ka|ki|ke)$/;

// Every number word that can be part of a spoken number like "six fifty" or "chhe sau pachaas".
// Several spellings per word: what people type, and what Devanagari becomes after
// transliteration (छह -> chhah, पच्चीस -> pachchis, हज़ार -> hazar).
export const NUMBER_VALUES = Object.assign({}, NUMBER_WORDS, {
  // English
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fourty: 40,
  fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, thousand: 1000,
  // Hindi / Hinglish
  terah: 13, tera: 13, chaudah: 14, chauda: 14, solah: 16, sola: 16, satrah: 17, satra: 17,
  atharah: 18, athara: 18, unnis: 19, unees: 19, unis: 19,
  ikkis: 21, bais: 22, baais: 22, teis: 23, tees: 30, tis: 30, chaubis: 24,
  pachchees: 25, pachees: 25, pachis: 25, pachchis: 25, paccis: 25,
  paintis: 35, chaalis: 40, chalis: 40, pachaas: 50, pachas: 50,
  saath: 60, sath: 60, sattar: 70, assi: 80, nabbe: 90, nabe: 90,
  sau: 100, hazaar: 1000, hazar: 1000
});
// Hindi words for small quantities ("ek patta", "do goli").
export const HINDI_QTY_WORDS = new Set(['ek', 'do', 'teen', 'tin', 'char', 'chaar', 'paanch', 'panch', 'chhe', 'chah', 'chhah', 'chhai',
  'saat', 'sat', 'aath', 'ath', 'nau', 'das']);
// "aadha" (0.5) is only ever a quantity, never part of a bigger number.
delete NUMBER_VALUES.aadha; delete NUMBER_VALUES.adha; delete NUMBER_VALUES.half;

/* ---------------------------------------------------------------- *
 * Devanagari -> Latin
 * ---------------------------------------------------------------- */

// Consonants (each carries a hidden "a" unless a matra or virama follows).
export const CONSONANTS = {
  'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'n',
  'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'n',
  'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n',
  'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
  'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm',
  'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v',
  'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h', 'ळ': 'l'
};
// A consonant followed by the nukta dot (़) changes sound: ज़ -> z, फ़ -> f, ड़ -> r ...
export const NUKTA_FORMS = { 'क': 'q', 'ख': 'kh', 'ग': 'g', 'ज': 'z', 'ड': 'r', 'ढ': 'rh', 'फ': 'f', 'य': 'y' };
// Vowels written as their own letter (at the start of a word or after another vowel).
export const VOWELS = {
  'अ': 'a', 'आ': 'a', 'इ': 'i', 'ई': 'i', 'उ': 'u', 'ऊ': 'u', 'ऋ': 'ri',
  'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au', 'ऑ': 'o', 'ऍ': 'e'
};
// Vowel signs (matras) that attach to a consonant. ा is written "a" so पत्ता -> patta.
export const MATRAS = {
  'ा': 'a', 'ि': 'i', 'ी': 'i', 'ु': 'u', 'ू': 'u', 'ृ': 'ri',
  'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o', 'ॅ': 'e'
};
export const VIRAMA = '्';
export const NUKTA = '़';
export const NASALS = { 'ं': 'n', 'ँ': 'n', 'ः': 'h' };

// True when the text contains any Devanagari character.
export function hasDevanagari(text) {
  return /[ऀ-ॿ]/.test(text);
}

// Turn one Devanagari word into Latin letters.
// The hidden "a" of a consonant is dropped at the end of a word (डोलो -> dolo, not dolo-a)
// and in the middle when the next consonant has its own vowel sign (पिछला -> pichla).
export function transliterateWord(word) {
  const chars = Array.from(word);
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (CONSONANTS[c]) {
      let sound = CONSONANTS[c];
      let j = i + 1;
      if (chars[j] === NUKTA) { sound = NUKTA_FORMS[c] || sound; j++; }
      const next = chars[j];
      if (next === VIRAMA) { out += sound; i = j; continue; }          // half letter: no vowel
      if (MATRAS[next]) { out += sound + MATRAS[next]; i = j; continue; }
      // No vowel sign: decide whether the hidden "a" is spoken.
      const atEnd = j >= chars.length;
      const nextIsConsonant = CONSONANTS[next];
      let after = j + 1;
      if (chars[after] === NUKTA) after++;
      const nextHasMatra = nextIsConsonant && MATRAS[chars[after]];
      const dropInMiddle = i > 0 && nextHasMatra;
      out += sound + (atEnd || dropInMiddle ? '' : 'a');
      i = j - 1;
    } else if (VOWELS[c]) {
      out += VOWELS[c];
    } else if (MATRAS[c]) {
      out += MATRAS[c];                    // stray matra, keep its sound
    } else if (NASALS[c]) {
      out += NASALS[c];
    } else if (c === NUKTA || c === VIRAMA) {
      // nothing to add on its own
    } else {
      out += c;
    }
  }
  return out;
}

// Transliterate every Devanagari word in a text; Latin words and digits pass through.
export function transliterate(text) {
  return text
    .normalize('NFC')
    .replace(/[०-९]/g, d => String(d.charCodeAt(0) - 0x0966))   // Devanagari digits
    .replace(/[।॥]/g, '.')                                       // Devanagari full stop
    .replace(/[ऀ-ॿ]+/g, transliterateWord);
}

/* ---------------------------------------------------------------- *
 * 1. normalize
 * ---------------------------------------------------------------- */

// Clean up spoken text: Latin letters, lowercase, numbers split from words,
// "650mg" -> "650", hyphens -> spaces, and only , . ; kept as punctuation.
export function normalize(text) {
  let t = String(text == null ? '' : text);
  const deva = hasDevanagari(t);
  if (deva) t = transliterate(t);
  t = t.toLowerCase();
  // "एमजी" / "एम जी" / "मिलीग्राम" / "मि.ग्रा." -> mg, "एमएल" / "मिलीलीटर" -> ml (Devanagari units, transliterated).
  t = t.replace(/\b(?:em\s?ji|emaji|em\s?jee|mili\s?gra+m|mili\s?gram|milligra+m|mi\s*\.?\s*gra\s*\.?)(?=\s|$|[,.;])/g, 'mg')
       .replace(/\b(?:em\s?el|emal|mili\s?li+tar|mili\s?litre|mi\s*\.?\s*li\s*\.?)(?=\s|$|[,.;])/g, 'ml');
  t = t.replace(/[-–—_/]/g, ' ');                           // Pan-D -> pan d
  t = t.replace(/([a-z])(\d)/g, '$1 $2')                    // dolo650 -> dolo 650
       .replace(/(\d)([a-z])/g, '$1 $2');                   // 2strip -> 2 strip
  t = t.replace(/(\d)\s*(mg|mcg|ml|gm|g|iu)\b/g, '$1');     // 650 mg -> 650, 5 ml -> 5
  t = t.replace(/(\d)\s*%/g, '$1');                         // 1% -> 1
  t = t.replace(/[^a-z0-9,.;\s]/g, ' ');                    // drop other punctuation
  t = t.replace(/\.(?!\d)|(?<!\d)\./g, ' . ');              // a full stop, but not 0.5
  t = t.replace(/([,;])/g, ' $1 ');
  t = t.replace(/\s+/g, ' ').trim();
  return numbersToDigits(fixWords(splitGluedSuffixes(t.split(' ')))).join(' ');   // "extrap" -> "ek strip", "six fifty" -> 650
}

// "siplawala" -> "sipla wala", "ciplaka" -> "cipla ka", "sunwali" -> "sun wali".
// Only when what is left before the ending sounds (almost exactly) like a known company, so
// medicine names that happen to end in "ka" / "ki" / "ke" ("Intalka") are not cut.
export function splitGluedSuffixes(words) {
  const out = [];
  for (const w of words) {
    const m = GLUED_SUFFIX_RE.exec(w);
    const c = m && companyByKey(phon(m[1]));
    if (c && c.score >= 0.85) out.push(m[1], m[2]);
    else out.push(w);
  }
  return out;
}

/* ---------------------------------------------------------------- *
 * Spoken numbers -> digits
 * ---------------------------------------------------------------- */

// Read a spoken number that starts at words[start] — any number, Hindi or English or both:
//   "chhah sau pachas" / "six hundred fifty" / "six fifty" / "six sau fifty" / "6 sau 50" -> 650,
//   "ek hazaar do sau pachas" -> 1250, "do lakh" -> 200000, "chhah pachchis" / "six twenty five" -> 625,
//   "sadhe chhah sau" -> 650 (6.5 × 100), "sava sau" -> 125, "paune do" -> 1.75, "dedh sau" -> 150, "dhai" -> 2.5,
//   "zero point paanch" / "do dashamlav paanch" -> 0.5 / 2.5.
// opts.loose (parseNumber): the whole phrase is one number. Otherwise (an order) the quantity rules apply:
// it stops before a small number word followed by a unit ("... do patta" — that is the quantity), and a Hindi
// quantity word at the very end is the quantity ("Susten do sau ek" -> 200, qty 1).
// Returns { value, end, used } (end = index after the phrase, used = words read) or null.
export function readNumberPhrase(words, start, opts) {
  const loose = !!(opts && opts.loose);
  let total = 0, current = 0, used = 0, i = start, lastWasMultiplier = false, frac = null, numbers = 0;
  const valueAt = k => {
    const w = words[k];
    if (w === undefined) return undefined;
    if (NUMBER_VALUES[w] !== undefined && !(w in NUMBER_MULTIPLIERS)) return NUMBER_VALUES[w];
    if (w in NUMBER_HALVES) return NUMBER_HALVES[w];
    if (loose && HALF_WORDS.has(w)) return 0.5;                 // "aadha" alone (in an order it is a quantity word)
    // Digits inside a spoken number: "6 sau 50" (a digit before a multiplier, or after one).
    if (isDigits(w) && (loose ? true : (words[k + 1] in NUMBER_MULTIPLIERS || (lastWasMultiplier && parseFloat(w) < 100)))) return parseFloat(w);
    return undefined;
  };
  while (i < words.length) {
    const w = words[i];
    // "six hundred and fifty"
    if ((w === 'and' || w === 'aur') && used && lastWasMultiplier && valueAt(i + 1) !== undefined) { i++; continue; }
    // "sadhe / sava / paune" before a number or a multiplier
    if (w in NUMBER_FRACTIONS && frac === null && (valueAt(i + 1) !== undefined || words[i + 1] in NUMBER_MULTIPLIERS)) {
      if (current && !lastWasMultiplier) break;
      frac = NUMBER_FRACTIONS[w]; used++; i++; continue;
    }
    // "point / dashamlav" and single digits after it
    if (NUMBER_POINT.has(w) && numbers > 0) {
      let k = i + 1, digits = '';
      while (k < words.length) {
        const d = isDigits(words[k]) && /^\d+$/.test(words[k]) ? words[k] : (NUMBER_VALUES[words[k]] !== undefined && NUMBER_VALUES[words[k]] < 10 && Number.isInteger(NUMBER_VALUES[words[k]]) ? String(NUMBER_VALUES[words[k]]) : null);
        if (d === null) break;
        digits += d; k++;
      }
      if (!digits) break;
      current += parseFloat('0.' + digits);
      used += k - i; i = k;
      break;
    }
    if (w in NUMBER_MULTIPLIERS) {
      const m = NUMBER_MULTIPLIERS[w];
      let base = current || 1;
      if (frac !== null) { base = (current || 1) + frac; frac = null; }
      if (m === 100) current = base * 100;                       // "chhah sau" -> 600, "sadhe chhah sau" -> 650
      else { total += base * m; current = 0; }
      lastWasMultiplier = true; used++; i++;
      continue;
    }
    const v = valueAt(i);
    if (v === undefined) break;
    if (!loose) {
      if (used > 0 && v < 20 && words[i + 1] in UNIT_WORDS) break;   // "do" in "... do patta" is the quantity
      // "Susten do sau ek", "Diocef do sau pachaas ek": a Hindi quantity word after a number, at the end
      // of the order, is the quantity (200 / 250, qty 1). English "twenty one" stays 21.
      if (used > 0 && HINDI_QTY_WORDS.has(w) && (i + 1 >= words.length || /^[,.;]$/.test(words[i + 1]))) break;
      if (used === 0 && (w === 'saath' || w === 'sath')) break;    // alone, saath/साथ means "with"
    }
    let val = v;
    if (frac !== null) { val = v + frac; frac = null; }
    if (current === 0) {
      if (numbers > 0 && !lastWasMultiplier) break;              // "shunya ek": two numbers
      current = val;
    }
    else if (current < 10 && val >= 10 && val < 100 && !lastWasMultiplier) current = current * 100 + val;  // six | fifty -> 650
    else if (current % 100 === 0 && val < 100) current += val;                               // 600 + 50
    else if (current % 10 === 0 && current % 100 !== 0 && val < 10 && Number.isInteger(val)) current += val;  // 20 + 5, 620 + 5
    else break;                                                                              // "do teen": two numbers
    lastWasMultiplier = false;
    numbers++; used++; i++;
  }
  if (frac !== null) { used--; i--; }                              // a fraction word with nothing after it
  if (!used) return null;
  return { value: Math.round((total + current) * 1000) / 1000, end: i, used };
}

// The number a whole text says ("छह सौ पचास" -> 650, "साढ़े तीन" -> 3.5, "६५०" -> 650), or null.
export function parseNumber(text) {
  const words = normalizeWords(text);
  if (words.length === 1 && isDigits(words[0])) return parseFloat(words[0]);
  const phrase = readNumberPhrase(words, 0, { loose: true });
  return phrase && phrase.end === words.length ? phrase.value : null;
}
// Words of a text for number reading: lowercase Latin, no punctuation, numbers left as words.
function normalizeWords(text) {
  let t = String(text == null ? '' : text);
  if (hasDevanagari(t)) t = transliterate(t);
  return t.toLowerCase().replace(/[^a-z0-9.\s]/g, ' ').replace(/\.(?!\d)/g, ' ').split(/\s+/).filter(Boolean);
}

// Replace spoken number phrases with digits, but only where they are clearly a number
// (usually the strength). A phrase of two or more number words always becomes digits.
// A single number word becomes digits only when it comes right after a medicine name,
// is not followed by a unit, and is either 20 or more ("telma chalis") or not a
// quantity word. So "do patta", "ek strip" and "pan d ek" keep their quantity.
export function numbersToDigits(words) {
  const out = [];
  let i = 0;
  while (i < words.length) {
    const phrase = readNumberPhrase(words, i);
    if (!phrase) { out.push(words[i]); i++; continue; }
    let convert = phrase.used >= 2;
    if (!convert) {
      const w = words[i];
      const prev = out[out.length - 1];
      const afterName = !!prev && /^[a-z]/.test(prev) && isNameWord(prev) && NUMBER_VALUES[prev] === undefined;
      const beforeUnit = words[phrase.end] in UNIT_WORDS;
      // "Glimispica M do ek patta": after a name, the first of two small numbers is the strength.
      const nextIsQty = words[phrase.end] in NUMBER_WORDS &&
        (words[phrase.end + 1] in UNIT_WORDS || phrase.end + 1 >= words.length);
      convert = (afterName && !beforeUnit && (phrase.value >= 20 || !(w in NUMBER_WORDS) || nextIsQty)) ||
        (beforeUnit && !(w in NUMBER_WORDS));   // "sattar patte" -> "70 patte" (a quantity)
    }
    if (convert) out.push(String(phrase.value));
    else out.push.apply(out, words.slice(i, phrase.end));
    i = phrase.end;
  }
  return out;
}

/* ---------------------------------------------------------------- *
 * Small word helpers
 * ---------------------------------------------------------------- */

// True for a plain number such as "650" or "0.5".
export function isDigits(w) { return /^\d+(\.\d+)?$/.test(w); }

// True when a word names part of the medicine (not a number, unit or filler).
export function isNameWord(w) {
  return !!w && !isDigits(w) && !(w in NUMBER_WORDS) && !(w in UNIT_WORDS) && !FILLER_WORDS.has(w);
}

// True when a word can be part of a medicine's name in an order: not a number (word or digits, any
// spelling such as "tees" or "sau"), unit, filler or order noise ("sir", "jaldi", "bhi").
export function isOrderNameWord(w) {
  return isNameWord(w) && !ORDER_NOISE.has(w) && NUMBER_VALUES[w] === undefined;
}

// The value of a number word or digits, or null.
export function numberValue(w) {
  if (isDigits(w)) return parseFloat(w);
  return w in NUMBER_WORDS ? NUMBER_WORDS[w] : null;
}

/* ---------------------------------------------------------------- *
 * Every Hindi number word (parser/numbers.js), as transliterate() writes it, plus Hinglish romanizations
 * ---------------------------------------------------------------- */

// Multipliers, fractions said before a number, fractional numbers and the decimal point, by their Latin form.
export const NUMBER_MULTIPLIERS = Object.assign({}, LATIN_MULTIPLIERS);
export const NUMBER_FRACTIONS = Object.assign({}, LATIN_FRACTIONS);
export const NUMBER_HALVES = Object.assign({}, LATIN_HALVES);
export const NUMBER_POINT = new Set(LATIN_POINT);
const HALF_WORDS = new Set(['aadha', 'adha', 'adhi', 'adhe', 'aadhi', 'aadhe', 'half']);
(function addHindiNumbers() {
  const add = (map, dev, v) => { const w = transliterateWord(dev.normalize('NFC')); if (w && map[w] === undefined) map[w] = v; };
  HINDI_0_99.forEach((spellings, n) => spellings.forEach(dev => add(NUMBER_VALUES, dev, n)));
  Object.entries(LATIN_ZERO).forEach(([w, v]) => { if (NUMBER_VALUES[w] === undefined) NUMBER_VALUES[w] = v; });
  HINDI_MULTIPLIERS.forEach(([dev, v]) => add(NUMBER_MULTIPLIERS, dev, v));
  HINDI_FRACTIONS.forEach(([dev, v]) => add(NUMBER_FRACTIONS, dev, v));
  HINDI_HALVES.forEach(([dev, v]) => add(NUMBER_HALVES, dev, v));
  HINDI_POINT.forEach(dev => NUMBER_POINT.add(transliterateWord(dev.normalize('NFC'))));
  // Multipliers count as numbers for "is this a name word?" (sau, hazaar, lakh).
  Object.entries(NUMBER_MULTIPLIERS).forEach(([w, v]) => { if (NUMBER_VALUES[w] === undefined) NUMBER_VALUES[w] = v; });
  // aadha / dedh / dhai are quantities, never part of a name either (but not single number values in orders).
  delete NUMBER_HALVES.aadha; delete NUMBER_HALVES.adha; delete NUMBER_HALVES.adhi; delete NUMBER_HALVES.adhe;
})();
