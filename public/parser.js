/*
 * parser.js — turns what the shopkeeper says into bill lines.
 *
 * Works in the browser (window.DawaParser) and in Node (require('./public/parser.js')).
 * No dependencies. It does NOT search the stock: the app sends each spokenName
 * (plus strength) to GET /api/match and then calls decide() on the result.
 *
 * Typical use:
 *   const segments = DawaParser.parse('Dolo 650 do patta, Pan-D ek strip');
 *   // -> [{ spokenName: 'dolo', strength: '650', qty: 2, unit: 'pack', ... },
 *   //     { spokenName: 'pan d', strength: '',  qty: 1, unit: 'pack', ... }]
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.DawaParser = api;
  else if (root) root.DawaParser = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ---------------------------------------------------------------- *
   * Word lists
   * ---------------------------------------------------------------- */

  // Spoken number words -> value. Extra spellings (sat, ath, bis, adha...) are what
  // Devanagari input becomes after transliteration (सात -> sat, आठ -> ath, बीस -> bis).
  const NUMBER_WORDS = {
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
  const UNIT_WORDS = {};
  ['patta', 'patte', 'patti', 'pattey', 'pata', 'strip', 'strips', 'pack', 'packet', 'box',
    'dabba', 'dibba', 'bottle', 'botal', 'tube', 'sachet'].forEach(w => { UNIT_WORDS[w] = 'pack'; });
  ['tablet', 'tablets', 'tab', 'tabs', 'goli', 'goliyan', 'capsule', 'capsules']
    .forEach(w => { UNIT_WORDS[w] = 'tab'; });

  // Polite or linking words that carry no meaning for the bill.
  // (vala/vali/chahie are how Devanagari वाला/वाली/चाहिए come out after transliteration.)
  const FILLER_WORDS = new Set(['ka', 'ki', 'ke', 'de', 'dena', 'dedo', 'dijiye', 'chahiye', 'chahie',
    'bhai', 'bhaiya', 'please', 'wala', 'wali', 'wale', 'vala', 'vali', 'vale', 'the', 'of', 'mg']);

  // Words that separate one medicine from the next ("और" becomes "aur" after transliteration).
  const SPLIT_WORDS = new Set(['aur', 'and', 'और', 'phir', 'fir', 'plus', 'saath']);

  // Voice commands. Single words only count when they are the whole utterance.
  const COMMANDS = [
    ['removeLast', ['last item hatao', 'last hatao', 'pichla hatao', 'pichhla hatao', 'remove last', 'undo', 'galat hai']],
    ['cancel', ['cancel', 'radd', 'rad karo', 'clear', 'sab hatao', 'naya bill', 'new bill']],
    ['confirm', ['haan', 'han', 'haa', 'ha', 'ok', 'okay', 'confirm', 'theek hai', 'thik hai', 'sahi hai',
      'yes', 'done', 'save', 'bill karo', 'bana do']]
  ];

  // Ordinal words used when picking from a list of options.
  const ORDINALS = {
    pehla: 0, pahla: 0, pehle: 0, pahle: 0, first: 0,
    doosra: 1, dusra: 1, doosre: 1, dusre: 1, second: 1,
    teesra: 2, tisra: 2, teesre: 2, tisre: 2, third: 2
  };

  /* ---------------------------------------------------------------- *
   * Devanagari -> Latin
   * ---------------------------------------------------------------- */

  // Consonants (each carries a hidden "a" unless a matra or virama follows).
  const CONSONANTS = {
    'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'n',
    'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'n',
    'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n',
    'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
    'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm',
    'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v',
    'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h', 'ळ': 'l'
  };
  // A consonant followed by the nukta dot (़) changes sound: ज़ -> z, फ़ -> f, ड़ -> r ...
  const NUKTA_FORMS = { 'क': 'q', 'ख': 'kh', 'ग': 'g', 'ज': 'z', 'ड': 'r', 'ढ': 'rh', 'फ': 'f', 'य': 'y' };
  // Vowels written as their own letter (at the start of a word or after another vowel).
  const VOWELS = {
    'अ': 'a', 'आ': 'a', 'इ': 'i', 'ई': 'i', 'उ': 'u', 'ऊ': 'u', 'ऋ': 'ri',
    'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au', 'ऑ': 'o', 'ऍ': 'e'
  };
  // Vowel signs (matras) that attach to a consonant. ा is written "a" so पत्ता -> patta.
  const MATRAS = {
    'ा': 'a', 'ि': 'i', 'ी': 'i', 'ु': 'u', 'ू': 'u', 'ृ': 'ri',
    'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o', 'ॅ': 'e'
  };
  const VIRAMA = '्';
  const NUKTA = '़';
  const NASALS = { 'ं': 'n', 'ँ': 'n', 'ः': 'h' };

  // True when the text contains any Devanagari character.
  function hasDevanagari(text) {
    return /[ऀ-ॿ]/.test(text);
  }

  // Turn one Devanagari word into Latin letters.
  // The hidden "a" of a consonant is dropped at the end of a word (डोलो -> dolo, not dolo-a)
  // and in the middle when the next consonant has its own vowel sign (पिछला -> pichla).
  function transliterateWord(word) {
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
  function transliterate(text) {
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
  function normalize(text) {
    let t = String(text == null ? '' : text);
    if (hasDevanagari(t)) t = transliterate(t);
    t = t.toLowerCase();
    t = t.replace(/[-–—_/]/g, ' ');                           // Pan-D -> pan d
    t = t.replace(/([a-z])(\d)/g, '$1 $2')                    // dolo650 -> dolo 650
         .replace(/(\d)([a-z])/g, '$1 $2');                   // 2strip -> 2 strip
    t = t.replace(/(\d)\s*(mg|mcg|ml|gm|g|iu)\b/g, '$1');     // 650 mg -> 650, 5 ml -> 5
    t = t.replace(/(\d)\s*%/g, '$1');                         // 1% -> 1
    t = t.replace(/[^a-z0-9,.;\s]/g, ' ');                    // drop other punctuation
    t = t.replace(/\.(?!\d)|(?<!\d)\./g, ' . ');              // a full stop, but not 0.5
    t = t.replace(/([,;])/g, ' $1 ');
    return t.replace(/\s+/g, ' ').trim();
  }

  /* ---------------------------------------------------------------- *
   * Small word helpers
   * ---------------------------------------------------------------- */

  // True for a plain number such as "650" or "0.5".
  function isDigits(w) { return /^\d+(\.\d+)?$/.test(w); }

  // True when a word names part of the medicine (not a number, unit or filler).
  function isNameWord(w) {
    return !!w && !isDigits(w) && !(w in NUMBER_WORDS) && !(w in UNIT_WORDS) && !FILLER_WORDS.has(w);
  }

  // The value of a number word or digits, or null.
  function numberValue(w) {
    if (isDigits(w)) return parseFloat(w);
    return w in NUMBER_WORDS ? NUMBER_WORDS[w] : null;
  }

  /* ---------------------------------------------------------------- *
   * 2. split
   * ---------------------------------------------------------------- */

  // Break an order into one list of words per medicine.
  // Splits on , ; . and words like "aur", and also right after a unit word
  // ("dolo 650 do patta pan d ek strip" -> two medicines).
  function split(text) {
    const words = normalize(text).split(' ').filter(Boolean);
    const pieces = [];
    let cur = [];
    const close = () => { if (cur.length) pieces.push(cur); cur = []; };
    for (const w of words) {
      if (w === ',' || w === ';' || w === '.' || SPLIT_WORDS.has(w)) { close(); continue; }
      cur.push(w);
      if (w in UNIT_WORDS) close();
    }
    close();

    // A piece like "do patta" (quantity said before the name) has no name words:
    // join it to the following piece instead of losing it.
    const segments = [];
    let carry = [];
    for (const piece of pieces) {
      const words = carry.concat(piece);
      if (words.some(isNameWord)) { segments.push(words); carry = []; }
      else carry = words;
    }
    return segments;   // leftover words with no name are dropped
  }

  /* ---------------------------------------------------------------- *
   * 3. readSegment
   * ---------------------------------------------------------------- */

  // Read one medicine's words into { spokenName, strength, qty, unit, qtyMissing, raw }.
  // Accepts a list of words (from split) or a plain string.
  function readSegment(tokens) {
    const all = Array.isArray(tokens) ? tokens : normalize(tokens).split(' ').filter(Boolean);
    const words = all.filter(w => !FILLER_WORDS.has(w) && w !== ',' && w !== ';' && w !== '.');
    let qty = null, strength = '', unit = null;
    const name = [];

    words.forEach((w, i) => {
      const next = words[i + 1];
      if (w in UNIT_WORDS) {
        if (!unit) unit = UNIT_WORDS[w];
      } else if (w in NUMBER_WORDS) {
        if (qty === null) qty = NUMBER_WORDS[w];               // first number word is the quantity
      } else if (isDigits(w)) {
        const n = parseFloat(w);
        const beforeUnit = next in UNIT_WORDS;                    // "5 goli"
        const leadingCount = i === 0 && n <= 50 && isNameWord(next); // "2 dolo 650"
        if (qty === null && (beforeUnit || leadingCount)) qty = n;
        else if (!strength) strength = w;                         // "dolo 650"
        else if (qty === null) qty = n;                           // "dolo 650 3": second number
      } else {
        name.push(w);
      }
    });

    return {
      spokenName: name.join(' '),
      strength,
      qty: qty === null ? 1 : qty,
      unit: unit || 'pack',
      qtyMissing: qty === null,
      raw: all.join(' ')
    };
  }

  // Convenience: split an order and read every medicine in it.
  function parse(text) {
    return split(text).map(readSegment);
  }

  /* ---------------------------------------------------------------- *
   * 4. detectCommand
   * ---------------------------------------------------------------- */

  // Spot a voice command such as "haan" (confirm), "naya bill" (cancel) or "last hatao".
  // A one-word command must be the whole utterance, so the "do" in "dolo 650 do patta"
  // is never mistaken for one. Returns "confirm", "cancel", "removeLast" or null.
  function detectCommand(text) {
    const t = normalize(text).replace(/[,.;]/g, ' ')
      .split(' ').filter(w => w && !['ji', 'bhai', 'bhaiya', 'please'].includes(w)).join(' ');
    if (!t) return null;
    const padded = ' ' + t + ' ';
    for (const [command, phrases] of COMMANDS) {
      for (const phrase of phrases) {
        if (phrase.includes(' ') ? padded.includes(' ' + phrase + ' ') : t === phrase) return command;
      }
    }
    return null;
  }

  /* ---------------------------------------------------------------- *
   * 5. decide
   * ---------------------------------------------------------------- */

  // Look at the /api/match results for one medicine and decide what to do:
  //   ok       -> one clear winner (or a match the shopkeeper taught us)
  //   choose   -> two or more almost equal matches, ask which one
  //   notfound -> nothing close enough, show the nearest few
  // `segment` (from readSegment) is accepted so later rules can use qty/unit.
  function decide(candidates, segment) {
    const list = (Array.isArray(candidates) ? candidates : (candidates && candidates.results) || [])
      .slice().sort((a, b) => (b.learned ? 1 : 0) - (a.learned ? 1 : 0) || b.score - a.score);
    if (!list.length) return { status: 'notfound', options: [] };

    const best = list[0];
    if (best.learned) return { status: 'ok', item: best.item };
    if (best.score < 0.62) return { status: 'notfound', options: list.slice(0, 3).map(c => c.item) };

    const close = list.filter(c => c.score >= 0.62 && best.score - c.score <= 0.06 + 1e-9);
    if (close.length >= 2) return { status: 'choose', options: close.slice(0, 3).map(c => c.item) };
    return { status: 'ok', item: best.item };
  }

  /* ---------------------------------------------------------------- *
   * 6. pickOption
   * ---------------------------------------------------------------- */

  // Work out which option the shopkeeper chose: by strength ("500"), by position
  // ("doosra" = the 2nd one) or by name ("tablet", "injection"). Returns the option or null.
  // Options may be stock items or { item, score } entries.
  function pickOption(text, options) {
    if (!Array.isArray(options) || !options.length) return null;
    const itemOf = o => (o && o.item) || o;
    const words = normalize(text).replace(/[,.;]/g, ' ').split(' ').filter(Boolean);
    if (!words.length) return null;

    // 1) Position words: pehla / doosra / teesra.
    for (const w of words) {
      if (w in ORDINALS && options[ORDINALS[w]]) return options[ORDINALS[w]];
    }

    // 2) A strength number that matches exactly one option.
    const digits = words.filter(isDigits);
    for (const d of digits) {
      const same = options.filter(o => String(itemOf(o).strength) === d);
      if (same.length === 1) return same[0];
      if (same.length > 1) { options = same; break; }   // narrow down, then use the name below
    }

    // 3) Name words: the option whose name shares the most words with what was said.
    const said = words.filter(w => isNameWord(w) || w in UNIT_WORDS);
    if (said.length) {
      let bestOpt = null, bestHits = 0, tie = false;
      for (const o of options) {
        const nameWords = normalize(itemOf(o).name || itemOf(o).brand || '').split(' ');
        const hits = said.filter(w => nameWords.some(n => n === w || (w.length >= 3 && n.startsWith(w)))).length;
        if (hits > bestHits) { bestOpt = o; bestHits = hits; tie = false; }
        else if (hits === bestHits && hits > 0) tie = true;
      }
      if (bestOpt && !tie) return bestOpt;
    }

    // 4) A small number with no matching strength: treat "2" as "the 2nd one".
    if (options.length === 1 && digits.length === 0 && said.length === 0) return null;
    for (const d of digits) {
      const n = parseInt(d, 10);
      if (n >= 1 && n <= options.length && !options.some(o => String(itemOf(o).strength) === d)) return options[n - 1];
    }
    return null;
  }

  /* ---------------------------------------------------------------- *
   * 7. readNumber
   * ---------------------------------------------------------------- */

  // Return the first number in an answer ("do" -> 2, "5 patte" -> 5), or null.
  function readNumber(text) {
    for (const w of normalize(text).split(' ')) {
      const n = numberValue(w);
      if (n !== null) return n;
    }
    return null;
  }

  return { normalize, split, readSegment, parse, detectCommand, decide, pickOption, readNumber, transliterate };
});
