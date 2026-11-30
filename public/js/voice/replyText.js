/*
 * voice/replyText.js — the short sentences Pharmi says back, and how they are SPOKEN (pure: no DOM, tested in Node).
 *
 * One short sentence per action, the medicine named once, by its catalogue brand + strength (no "Tablet",
 * "Capsule", "strip of 10"):
 *   added:   "डोलो 650, 2 पत्ते जोड़ दिए, कुल ₹66।"  ·  "Dolo 650, 2 patte jod diye, kul ₹66."  ·  "Added Dolo 650, 2 strips. Total ₹66."
 *   choose:  "कौन सा? डोलो 650 या डोलो 500?"         ·  "Kaun sa? Dolo 650 ya Dolo 500?"         ·  "Which one? Dolo 650 or Dolo 500?"
 *   confirm: "डोलो 650, यही?"                        ·  "Dolo 650, yahi?"                         ·  "Dolo 650, right?"
 *   total:   "कुल ₹66।"                              ·  "Kul ₹66."                                ·  "Total ₹66."
 * On screen the text stays as built (Hindi sentences keep the brand in Latin letters, as on the bill). For the voice,
 * speechFor() rewrites it: with a Hindi voice, Latin brand words become Devanagari (Dolo -> डोलो, Pan-D -> पैन डी);
 * without one, Hindi is spoken as Hinglish (Latin) by an English (India) voice instead of a voice that cannot read it.
 */

/* ---------------- Names ---------------- */

// Words never spoken in a reply: the form and the pack ("Tablet", "Capsule PR", "strip of 10", "Syrup").
const FORM_WORDS = /\b(?:tablets?|tabs?|capsules?|caps?|syrups?|suspension|injection|drops?|cream|gel|ointment|lotion|sachets?|pr|sr|er)\b\.?/gi;
const PACK_PHRASE = /\b(?:strip|bottle|tube|box|pack)\s+of\s+\d+\b/gi;
const DOSE_UNITS = /(\d)\s*(?:mg|mcg|ml|gm|g|iu)\b/gi;

// What to call a medicine aloud: brand + strength ("Dolo 650", "Pan-D", "Augmentin 625").
export function spokenName(item) {
  if (!item) return '';
  const brand = String(item.brand || item.name || '').replace(PACK_PHRASE, ' ').replace(FORM_WORDS, ' ').replace(DOSE_UNITS, '$1').replace(/\s+/g, ' ').trim();
  const strength = item.strength && !new RegExp('\\b' + String(item.strength).replace(/[.]/g, '\\.') + '\\b').test(brand) ? String(item.strength) : '';
  return [brand, strength].filter(Boolean).join(' ');
}

// Drop form / pack words from any text ("Dolo 650 Tablet, strip of 15" -> "Dolo 650").
export function dropFormWords(text) {
  return String(text || '').replace(PACK_PHRASE, ' ').replace(FORM_WORDS, ' ').replace(/\(\s*\)/g, ' ').replace(/\s+([,.;?!।])/g, '$1')
    .replace(/([,;])\s*([,;—–-])/g, '$1').replace(/\s+/g, ' ').trim();
}

/* ---------------- Sentences ---------------- */

const UNIT_WORDS = {
  hi: { strip: ['पत्ता', 'पत्ते'], tab: ['गोली', 'गोलियां'], bottle: ['बोतल', 'बोतल'], tube: ['ट्यूब', 'ट्यूब'], pack: ['पैक', 'पैक'] },
  hinglish: { strip: ['patta', 'patte'], tab: ['goli', 'goliyan'], bottle: ['bottle', 'bottle'], tube: ['tube', 'tube'], pack: ['pack', 'pack'] },
  en: { strip: ['strip', 'strips'], tab: ['tablet', 'tablets'], bottle: ['bottle', 'bottles'], tube: ['tube', 'tubes'], pack: ['pack', 'packs'] }
};
const L = lang => (lang === 'hi' || lang === 'hinglish' ? lang : 'en');
const fmtQty = n => String(Math.round(Number(n) * 100) / 100);
const rupees = n => '₹' + (Math.round(Number(n) * 100) % 100 ? (Math.round(Number(n) * 100) / 100).toFixed(2) : String(Math.round(Number(n))));

// "2 पत्ते", "1 strip", "10 goliyan". line: { item, qty, unit ('pack' | 'tab') }.
export function qtyPhrase(line, lang) {
  const words = UNIT_WORDS[L(lang)];
  const kind = line.unit === 'tab' ? 'tab' : (/^(strip|bottle|tube)$/.test(String(line.item && line.item.pack)) ? line.item.pack : 'pack');
  const [one, many] = words[kind];
  return fmtQty(line.qty) + ' ' + (Number(line.qty) === 1 ? one : many);
}

// Medicines just added (one sentence), with the bill total at the end when given.
export function addedSentence(lines, total, lang) {
  const l = L(lang);
  const list = (lines || []).map(x => spokenName(x.item) + ', ' + qtyPhrase(x, l));
  if (!list.length) return total === undefined ? '' : totalSentence(total, l);
  const tot = total === undefined ? '' : total;
  if (l === 'hi') return list.join('; ') + ' जोड़ ' + (list.length > 1 || lines[0].qty !== 1 ? 'दिए' : 'दिया') + (tot !== '' ? ', कुल ' + rupees(tot) : '') + '।';
  if (l === 'hinglish') return list.join('; ') + ' jod ' + (list.length > 1 || lines[0].qty !== 1 ? 'diye' : 'diya') + (tot !== '' ? ', kul ' + rupees(tot) : '') + '.';
  return 'Added ' + list.join('; ') + '.' + (tot !== '' ? ' Total ' + rupees(tot) + '.' : '');
}

export function totalSentence(total, lang) {
  const l = L(lang);
  return l === 'hi' ? 'कुल ' + rupees(total) + '।' : l === 'hinglish' ? 'Kul ' + rupees(total) + '.' : 'Total ' + rupees(total) + '.';
}

// "Kaun sa?" with up to 3 options, each named once.
export function chooseSentence(options, lang) {
  const l = L(lang);
  const names = [];
  for (const o of options || []) { const n = spokenName(o); if (n && !names.includes(n)) names.push(n); if (names.length === 3) break; }
  const or = l === 'hi' ? ' या ' : l === 'hinglish' ? ' ya ' : ' or ';
  const lead = l === 'hi' ? 'कौन सा?' : l === 'hinglish' ? 'Kaun sa?' : 'Which one?';
  return names.length ? lead + ' ' + names.join(or) + '?' : lead;
}

// An unsure match: "डोलो 650, यही?".
export function confirmSentence(item, lang) {
  const l = L(lang);
  return spokenName(item) + (l === 'hi' ? ', यही?' : l === 'hinglish' ? ', yahi?' : ', right?');
}

/* ---------------- Speaking: Latin -> Devanagari for a Hindi voice ---------------- */

const LETTER_NAMES = { a: 'ए', b: 'बी', c: 'सी', d: 'डी', e: 'ई', f: 'एफ', g: 'जी', h: 'एच', i: 'आई', j: 'जे', k: 'के', l: 'एल', m: 'एम',
  n: 'एन', o: 'ओ', p: 'पी', q: 'क्यू', r: 'आर', s: 'एस', t: 'टी', u: 'यू', v: 'वी', w: 'डब्ल्यू', x: 'एक्स', y: 'वाई', z: 'ज़ेड' };
// Common words said in replies and on packs, as Hindi speakers say them.
const WORDS = { tablet: 'टैबलेट', tablets: 'टैबलेट', capsule: 'कैप्सूल', capsules: 'कैप्सूल', syrup: 'सिरप', strip: 'स्ट्रिप', strips: 'स्ट्रिप',
  injection: 'इंजेक्शन', plus: 'प्लस', forte: 'फोर्टे', duo: 'डुओ', advance: 'एडवांस', cold: 'कोल्ड', gel: 'जेल', cream: 'क्रीम', drops: 'ड्रॉप्स',
  pan: 'पैन', bill: 'बिल', total: 'टोटल', ok: 'ओके', upi: 'यूपीआई', cash: 'कैश', card: 'कार्ड' };
const CONS = [['sh', 'श'], ['ch', 'च'], ['th', 'थ'], ['ph', 'फ़'], ['kh', 'ख'], ['gh', 'घ'], ['bh', 'भ'], ['dh', 'ध'], ['ck', 'क'], ['qu', 'क्व'],
  ['b', 'ब'], ['d', 'ड'], ['f', 'फ़'], ['g', 'ग'], ['h', 'ह'], ['j', 'ज'], ['k', 'क'], ['l', 'ल'], ['m', 'म'], ['n', 'न'], ['p', 'प'], ['q', 'क'],
  ['r', 'र'], ['s', 'स'], ['t', 'ट'], ['v', 'व'], ['w', 'व'], ['x', 'क्स'], ['y', 'य'], ['z', 'ज़']];
// [Latin, independent vowel, matra]
const VOW = [['aa', 'आ', 'ा'], ['ee', 'ई', 'ी'], ['oo', 'ऊ', 'ू'], ['ai', 'ऐ', 'ै'], ['ay', 'ए', 'े'], ['au', 'औ', 'ौ'], ['ou', 'औ', 'ौ'],
  ['ei', 'ई', 'ी'], ['ie', 'ई', 'ी'], ['a', 'अ', ''], ['e', 'ए', 'े'], ['i', 'इ', 'ि'], ['o', 'ओ', 'ो'], ['u', 'उ', 'ु']];
const VIRAMA = '्';

// One Latin word as a Hindi speaker would read it: "dolo" -> "डोलो", "crocin" -> "क्रोसिन", "telma" -> "टेल्मा".
// Short all-consonant words are letters: "d" -> "डी", "lc" -> "एलसी", "dsr" -> "डीएसआर".
export function latinWordToDevanagari(word) {
  const w = String(word || '').toLowerCase();
  if (!/^[a-z]+$/.test(w)) return word;
  if (WORDS[w]) return WORDS[w];
  if (w.length <= 4 && !/[aeiou]/.test(w)) return w.split('').map(c => LETTER_NAMES[c]).join('');
  // One closed syllable with "a" ("pan", "tab", "cap"): the English "a" is "ै".
  const short = /^[^aeiou]+a[^aeiou]+$/.test(w);
  let out = '', i = 0, pending = false;            // pending: a consonant written with no vowel yet
  while (i < w.length) {
    const v = VOW.find(([lat]) => w.startsWith(lat, i));
    if (v) {
      let [lat, indep, matra] = v;
      if (short && lat === 'a') { indep = 'ऐ'; matra = 'ै'; }
      if (lat === 'a' && pending && i === w.length - 1) matra = 'ा';   // final "a": "telma" -> टेल्मा
      out += pending ? matra : indep;
      pending = false;
      i += lat.length;
      continue;
    }
    // "y" after a consonant and before no vowel is a vowel: "benadryl" -> बेनाड्रिल, "allergy" -> एलर्जी.
    if (w[i] === 'y' && pending && !/[aeiou]/.test(w[i + 1] || '')) { out += i === w.length - 1 ? 'ी' : 'ि'; pending = false; i++; continue; }
    let c = CONS.find(([lat]) => w.startsWith(lat, i));
    let dev = c ? c[1] : '';
    if (w[i] === 'c') dev = /[eiy]/.test(w[i + 1] || '') ? 'स' : 'क';
    const len = c ? c[0].length : 1;
    if (pending) out += VIRAMA;                     // a consonant cluster: "telma" -> ल्म
    out += dev;
    pending = !!dev;
    i += len;
  }
  return out;
}

// Spoken Hindi: every Latin word in the text becomes Devanagari, form words and pack phrases go, numbers stay
// digits, "₹66" is said "66 रुपये", "Pan-D" is "पैन डी".
export function toHindiSpeech(text) {
  return dropFormWords(text)
    .replace(/₹\s?([\d,]+(?:\.\d+)?)/g, (m, n) => n.replace(/,/g, '') + ' रुपये')
    .replace(/([A-Za-z]+)-([A-Za-z]+)/g, '$1 $2')
    .replace(/[A-Za-z]+/g, w => latinWordToDevanagari(w))
    .replace(/\s+/g, ' ').trim();
}

// Spoken English / Hinglish: form words go, "₹66" is "66 rupees" / "66 rupaye".
export function toLatinSpeech(text, lang) {
  return dropFormWords(text).replace(/₹\s?([\d,]+(?:\.\d+)?)/g, (m, n) => n.replace(/,/g, '') + (lang === 'en' ? ' rupees' : ' rupaye'))
    .replace(/\s+/g, ' ').trim();
}

// What to say for a reply text, and with which voice language:
//   hi + a Hindi voice on the device -> Devanagari speech, 'hi-IN'
//   hi without one                   -> the same sentence as Hinglish (Latin), 'en-IN' (never a voice that cannot read it)
//   hinglish / en                    -> Latin speech, 'en-IN'
// hinglish: the same reply written in Hinglish (the sentence builders above give it); else transliterate
// (Devanagari -> Latin, parser/text.js) makes a rough one.
export function speechFor(text, lang, hasHindiVoice, transliterate, hinglish) {
  if (lang === 'hi' && hasHindiVoice) return { text: toHindiSpeech(text), lang: 'hi-IN' };
  if (lang === 'hi') {
    const latin = hinglish || (transliterate ? transliterate(String(text).replace(/।/g, '.')) : String(text));
    return { text: toLatinSpeech(latin, 'hinglish'), lang: 'en-IN' };
  }
  return { text: toLatinSpeech(text, lang), lang: 'en-IN' };
}

// A reply part for say(): the text in the chosen language and its Hinglish twin (spoken when the device has no
// Hindi voice). build: (lang) -> sentence.
export function replyPart(build, lang) {
  const text = build(lang);
  return lang === 'hi' ? { text, hinglish: build('hinglish') } : { text };
}
