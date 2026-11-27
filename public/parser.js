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
    // "sasta wala" -> swap the last line to the cheapest medicine with the same salt
    ['cheaper', ['sasta wala', 'sasta wali', 'sasta do', 'sasta dena', 'sasta wala do', 'sabse sasta', 'sasta', 'sasti',
      'cheaper', 'cheapest', 'cheaper one', 'cheapest one', 'something cheaper']],
    ['confirm', ['haan', 'han', 'haa', 'ha', 'ok', 'okay', 'confirm', 'theek hai', 'thik hai', 'sahi hai',
      'yes', 'done', 'save', 'bill karo', 'bana do']]
  ];

  // Ordinal words used when picking from a list of options.
  const ORDINALS = {
    pehla: 0, pahla: 0, pehle: 0, pahle: 0, first: 0,
    doosra: 1, dusra: 1, doosre: 1, dusre: 1, second: 1,
    teesra: 2, tisra: 2, teesre: 2, tisre: 2, third: 2
  };

  // Every number word that can be part of a spoken number like "six fifty" or "chhe sau pachaas".
  // Several spellings per word: what people type, and what Devanagari becomes after
  // transliteration (छह -> chhah, पच्चीस -> pachchis, हज़ार -> hazar).
  const NUMBER_VALUES = Object.assign({}, NUMBER_WORDS, {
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
  // "aadha" (0.5) is only ever a quantity, never part of a bigger number.
  delete NUMBER_VALUES.aadha; delete NUMBER_VALUES.adha; delete NUMBER_VALUES.half;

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
    t = t.replace(/\s+/g, ' ').trim();
    return numbersToDigits(t.split(' ')).join(' ');           // "six fifty" -> 650
  }

  /* ---------------------------------------------------------------- *
   * Spoken numbers -> digits
   * ---------------------------------------------------------------- */

  // Read a spoken number that starts at words[start]. Understands
  //   "six hundred fifty", "chhe sau pachaas" (600 + 50), "six fifty", "one twenty" (6|50, 1|20),
  //   "six twenty five" (6|25), "twenty five" (20 + 5), "ek hazaar".
  // Stops before a small number word (under 20) that is followed by a unit ("... do patta"):
  // that one is the quantity. "paanch sau goli" and "ek sau bees goli" stay whole (500, 120).
  // Returns { value, end, used } (end = index after the phrase, used = number words read) or null.
  function readNumberPhrase(words, start) {
    let total = 0, current = 0, used = 0, i = start, lastWasMultiplier = false;
    while (i < words.length) {
      const w = words[i];
      // "six hundred and fifty"
      if ((w === 'and' || w === 'aur') && used && lastWasMultiplier && NUMBER_VALUES[words[i + 1]] !== undefined) { i++; continue; }
      const v = NUMBER_VALUES[w];
      if (v === undefined) break;
      if (used > 0 && v < 20 && words[i + 1] in UNIT_WORDS) break;  // "do" in "... do patta" is the quantity
      if (used === 0 && (w === 'saath' || w === 'sath')) break;    // alone, saath/साथ means "with"
      if (v === 100) { current = (current || 1) * 100; lastWasMultiplier = true; }
      else if (v === 1000) { total += (current || 1) * 1000; current = 0; lastWasMultiplier = true; }
      else {
        lastWasMultiplier = false;
        if (current === 0) current = v;
        else if (current < 10 && v >= 10) current = current * 100 + v;                // six | fifty -> 650
        else if (current % 100 === 0 && v < 100) current += v;                          // 600 + 50
        else if (current % 10 === 0 && current % 100 !== 0 && v < 10) current += v;     // 20 + 5, 620 + 5
        else break;                                                                     // "do teen": two numbers
      }
      used++;
      i++;
    }
    return used ? { value: total + current, end: i, used } : null;
  }

  // Replace spoken number phrases with digits, but only where they are clearly a number
  // (usually the strength). A phrase of two or more number words always becomes digits.
  // A single number word becomes digits only when it comes right after a medicine name,
  // is not followed by a unit, and is either 20 or more ("telma chalis") or not a
  // quantity word. So "do patta", "ek strip" and "pan d ek" keep their quantity.
  function numbersToDigits(words) {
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
        convert = afterName && !beforeUnit && (phrase.value >= 20 || !(w in NUMBER_WORDS));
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
        // "cheaper" must be the whole utterance too, so "paracetamol sasta wala do patta" stays an order.
        const wholeOnly = command === 'cheaper' || !phrase.includes(' ');
        if (wholeOnly ? t === phrase : padded.includes(' ' + phrase + ' ')) return command;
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
    const strength = segment && segment.strength ? String(segment.strength) : '';
    const hasStrength = c => strength && String(c.item.strength || '') === strength;

    // The chemist said a strength and exactly one good candidate has it: take it, no question.
    if (strength) {
      const same = list.filter(c => c.score >= 0.62 && hasStrength(c));
      if (same.length === 1 && close.includes(same[0])) return { status: 'ok', item: same[0].item };
    }

    if (close.length >= 2) {
      // Options that match the spoken strength first, then tablets/capsules, then by score.
      const oral = c => (c.item.form === 'tablet' || c.item.form === 'capsule' ? 1 : 0);
      const sorted = close.slice().sort((a, b) =>
        (hasStrength(b) ? 1 : 0) - (hasStrength(a) ? 1 : 0) || oral(b) - oral(a) || b.score - a.score);
      return { status: 'choose', options: sorted.slice(0, 3).map(c => c.item) };
    }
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

  /* ---------------------------------------------------------------- *
   * Salt names (ingredients) — "parasitamol 650" means the salt, not a brand
   * ---------------------------------------------------------------- */

  // Phonetic key, the same rules the server uses for brand matching (ph->f, z->j, c->s/k ...).
  function phon(s) {
    let t = String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    t = t.replace(/ph/g, 'f').replace(/z/g, 'j').replace(/w/g, 'v').replace(/ck/g, 'k')
         .replace(/q/g, 'k').replace(/x/g, 'ks').replace(/th/g, 't').replace(/dh/g, 'd')
         .replace(/sh/g, 's').replace(/kh/g, 'k').replace(/ai/g, 'a').replace(/ee/g, 'i')
         .replace(/oo/g, 'u').replace(/aa/g, 'a').replace(/y/g, 'i')
         .replace(/c(?=[ei])/g, 's').replace(/c/g, 'k');
    return t.replace(/(.)\1+/g, '$1');
  }

  // Edit distance between two strings.
  function levenshtein(a, b) {
    if (a === b) return 0;
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    let prev = [];
    for (let j = 0; j <= b.length; j++) prev[j] = j;
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      for (let j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      prev = cur;
    }
    return prev[b.length];
  }

  // 0..1, how alike two phonetic keys are (+0.1 when one starts with the other), same as the server.
  function similarity(a, b) {
    const max = Math.max(a.length, b.length);
    if (!max) return 0;
    let s = 1 - levenshtein(a, b) / max;
    if (a.length >= 3 && b.length >= 3 && (a.startsWith(b) || b.startsWith(a))) s += 0.1;
    return Math.min(1, s);
  }

  // Phonetic keys of the salt list are computed once per list.
  let saltCacheList = null, saltCacheKeys = null;

  // Best-matching ingredient for a spoken name: { name, score } or null.
  // A note in brackets ("vitamin b6 (pyridoxine)") is ignored when comparing.
  function matchSaltName(spokenName, saltNames) {
    const q = phon(spokenName);
    if (q.length < 4 || !Array.isArray(saltNames) || !saltNames.length) return null;
    if (saltCacheList !== saltNames) {
      saltCacheList = saltNames;
      saltCacheKeys = saltNames.map(n => phon(String(n).replace(/\(.*?\)/g, ' ')));
    }
    let best = null;
    saltCacheKeys.forEach((key, i) => {
      if (!key) return;
      const score = similarity(q, key);
      if (!best || score > best.score) best = { name: saltNames[i], score };
    });
    return best;
  }

  // The ingredient the shopkeeper said ("parasitamol" -> "paracetamol"), or null if it is
  // not close enough (score below 0.8).
  function isSaltName(spokenName, saltNames) {
    const m = matchSaltName(spokenName, saltNames);
    return m && m.score >= 0.8 ? m.name : null;
  }

  // Return the first number in an answer ("do" -> 2, "5 patte" -> 5), or null.
  // Number phrases work too: "pachchees" -> 25, "ek sau" -> 100.
  function readNumber(text) {
    const words = normalize(text).split(' ');
    for (let i = 0; i < words.length; i++) {
      const n = numberValue(words[i]);
      if (isDigits(words[i]) || (n !== null && NUMBER_VALUES[words[i]] === undefined)) return n;   // digits, aadha
      const phrase = readNumberPhrase(words, i);
      if (phrase) return phrase.value;
    }
    return null;
  }

  return { normalize, split, readSegment, parse, detectCommand, decide, pickOption, readNumber, transliterate,
    phon, similarity, matchSaltName, isSaltName };
});
