/*
 * parser.js — turns what the shopkeeper says into bill lines.
 *
 * Works in the browser (window.PharmiParser) and in Node (require('./public/parser.js')).
 * No dependencies. It does NOT search the stock: the app sends each spokenName
 * (plus strength) to GET /api/match and then calls decide() on the result.
 *
 * Typical use:
 *   const segments = PharmiParser.parse('Dolo 650 do patta, Pan-D ek strip');
 *   // -> [{ spokenName: 'dolo', strength: '650', qty: 2, unit: 'pack', ... },
 *   //     { spokenName: 'pan d', strength: '',  qty: 1, unit: 'pack', ... }]
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.PharmiParser = api;
  else if (root) root.PharmiParser = api;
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
  ['patta', 'patte', 'patti', 'pattey', 'pata', 'strip', 'strips', 'pack', 'packs', 'packet', 'packets', 'box', 'boxes',
    'dabba', 'dabbe', 'dibba', 'dibbe', 'bottle', 'bottles', 'botal', 'tube', 'tubes', 'sachet', 'sachets']
    .forEach(w => { UNIT_WORDS[w] = 'pack'; });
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
  const ORDINALS = {
    pehla: 0, pahla: 0, pehle: 0, pahle: 0, first: 0,
    doosra: 1, dusra: 1, doosre: 1, dusre: 1, second: 1,
    teesra: 2, tisra: 2, teesre: 2, tisre: 2, third: 2
  };

  // Pharma companies chemists name at the counter ("Cipla wala", "Sun Pharma ka", "Mankind ki dawai").
  // name: shown and spoken. maker: how the catalogue's manufacturer name starts (the server filters on it).
  // say: spoken forms; they are compared by sound, so "sipla", "seepla", "sipala" all mean Cipla.
  const COMPANIES = [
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
  const GLUED_SUFFIX_RE = /^([a-z]{3,}?)(waala|waali|waale|wala|wali|wale|vala|vali|vale|ka|ki|ke)$/;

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
  // Hindi words for small quantities ("ek patta", "do goli").
  const HINDI_QTY_WORDS = new Set(['ek', 'do', 'teen', 'tin', 'char', 'chaar', 'paanch', 'panch', 'chhe', 'chah', 'chhah', 'chhai',
    'saat', 'sat', 'aath', 'ath', 'nau', 'das']);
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
    return numbersToDigits(splitGluedSuffixes(t.split(' '))).join(' ');   // "six fifty" -> 650
  }

  // "siplawala" -> "sipla wala", "ciplaka" -> "cipla ka", "sunwali" -> "sun wali".
  // Only when what is left before the ending sounds (almost exactly) like a known company, so
  // medicine names that happen to end in "ka" / "ki" / "ke" ("Intalka") are not cut.
  function splitGluedSuffixes(words) {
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
      // "Susten do sau ek", "Diocef do sau pachaas ek": a Hindi quantity word after a number, at the end
      // of the order, is the quantity (200 / 250, qty 1). English "twenty one" stays 21.
      if (used > 0 && HINDI_QTY_WORDS.has(w) && (i + 1 >= words.length || /^[,.;]$/.test(words[i + 1]))) break;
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
    // "Azithromycin 500 Cipla wala": the company is not part of the medicine's name.
    const found = findCompany(all, 'order');
    const kept = found ? all.slice(0, found.start).concat(all.slice(found.end)) : all;
    // "of" is a filler ("strip of Dolo") except right after a name and before its strength ("Afixim OF 200").
    const nameOf = (w, k) => w === 'of' && k > 0 && isNameWord(kept[k - 1]) &&
      (k + 1 >= kept.length || isDigits(kept[k + 1]) || kept[k + 1] in NUMBER_WORDS || kept[k + 1] in UNIT_WORDS);
    const words = kept.filter((w, k) => (nameOf(w, k) || !FILLER_WORDS.has(w)) && w !== ',' && w !== ';' && w !== '.');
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

    const seg = {
      spokenName: name.join(' '),
      strength,
      qty: qty === null ? 1 : qty,
      unit: unit || 'pack',
      qtyMissing: qty === null,
      raw: all.join(' ')
    };
    if (found) { seg.company = found.company.name; seg.maker = found.company.maker; }
    return seg;
  }

  // Split an order and read every medicine in it. A dosage said after an item
  // ("Dolo 650 do patta, din mein teen baar khane ke baad paanch din") is attached to that item
  // as seg.dosage and never becomes a bill line of its own.
  function parse(text) {
    const out = [];
    for (const tokens of split(markDosePattern(latin(text)))) {
      const [orderPart, dosePart] = splitDosage(tokens);
      if (!orderPart.some(isNameWord)) {                  // only a dosage: it belongs to the item before
        if (dosePart.length && out.length) addDose(out[out.length - 1], dosePart);
        continue;
      }
      const seg = readSegment(orderPart);
      if (dosePart.length) addDose(seg, dosePart);
      out.push(seg);
    }
    return out;
  }

  /* ---------------------------------------------------------------- *
   * Dosage: "din mein teen baar khane ke baad paanch din", "subah khali pet", "1-0-1"
   * Only what the chemist says is recorded — nothing is ever suggested.
   * ---------------------------------------------------------------- */

  // Times of day -> slot on the slip (Devanagari comes in as subah / dopahar / sham / rat).
  const DOSE_TIMES = {
    subah: 'morning', subha: 'morning', savere: 'morning', sawere: 'morning', morning: 'morning',
    dopahar: 'afternoon', dopehar: 'afternoon', dupahar: 'afternoon', afternoon: 'afternoon', noon: 'afternoon',
    shaam: 'night', sham: 'night', evening: 'night', raat: 'night', rat: 'night', night: 'night'
  };
  const DAY_WORDS = ['din'];
  const WEEK_WORDS = ['hafta', 'hafte', 'haphta', 'haphte', 'week', 'weeks'];
  const MONTH_WORDS = ['mahina', 'mahine', 'mahinon', 'month', 'months'];
  const FOOD_WORDS = ['khane', 'khana', 'khaane', 'khaana', 'food', 'meal', 'meals', 'bhojan'];
  const IN_WORDS = ['mein', 'me', 'men', 'main'];
  const DOSE_FILLERS = ['ko', 'ke', 'ki', 'ka', 'se', 'me', 'mein', 'men', 'main', 'har', 'roz', 'rozana', 'roj', 'daily'];

  // "1-0-1" -> a placeholder word ("qzdbabqzd") so normalize() does not break it into three numbers.
  const DOSE_PATTERN_RE = /^qzd([a-k])([a-k])([a-k])qzd$/;
  function markDosePattern(text) {
    return String(text).replace(/\b(\d)\s*-\s*(\d)\s*-\s*(\d)\b/g, (all, a, b, c) =>
      ' qzd' + [a, b, c].map(d => String.fromCharCode(97 + +d)).join('') + 'qzd ');
  }

  // Is the word at position i where a dosage starts?
  function isDoseCue(tokens, i) {
    const w = tokens[i];
    if (DOSE_PATTERN_RE.test(w) || w in DOSE_TIMES) return true;
    if (['roz', 'rozana', 'roj', 'daily', 'khali', 'empty', 'sone'].includes(w)) return true;
    if (FOOD_WORDS.includes(w)) return true;
    if (w === 'baar' || w === 'bar' || w === 'times') return anyNumber(tokens[i - 1] || '') !== null;
    if (DAY_WORDS.includes(w)) return IN_WORDS.includes(tokens[i + 1]) || anyNumber(tokens[i - 1] || '') !== null;
    if (WEEK_WORDS.includes(w) || MONTH_WORDS.includes(w)) return true;
    return false;
  }

  // Split one segment's words into [order words, dosage words] at the first dosage word.
  // A number just before "din"/"baar"/"hafte" belongs to the dosage ("paanch din").
  function splitDosage(tokens) {
    const i = tokens.findIndex((w, k) => isDoseCue(tokens, k));
    if (i < 0) return [tokens, []];
    let start = i;
    const w = tokens[i];
    if ((DAY_WORDS.includes(w) || WEEK_WORDS.includes(w) || MONTH_WORDS.includes(w) || w === 'baar' || w === 'bar' || w === 'times') &&
        i > 0 && anyNumber(tokens[i - 1]) !== null) start = i - 1;
    return [tokens.slice(0, start), tokens.slice(start)];
  }

  // Add dosage words to a segment (more words can come in a later piece: "subah khali pet, das din").
  function addDose(seg, tokens) {
    seg.dosageText = ((seg.dosageText ? seg.dosageText + ' ' : '') + tokens.join(' ')).trim();
    seg.dosage = readDoseWords(seg.dosageText.split(' '));
  }

  // Read dosage words into { morning, afternoon, night, food, days, note }, or null if there is none.
  function readDoseWords(tokens) {
    const d = { morning: 0, afternoon: 0, night: 0, food: null, days: null, note: '' };
    const used = new Set();
    let any = false, perDay = null;
    const num = i => (i >= 0 && i < tokens.length ? anyNumber(tokens[i]) : null);
    const near = (i, words) => tokens.slice(i + 1, i + 4).some(w => words.includes(w));

    for (let i = 0; i < tokens.length; i++) {
      const w = tokens[i];
      const pat = DOSE_PATTERN_RE.exec(w);
      if (pat) {                                              // "1-0-1"
        d.morning = pat[1].charCodeAt(0) - 97; d.afternoon = pat[2].charCodeAt(0) - 97; d.night = pat[3].charCodeAt(0) - 97;
        any = true; continue;
      }
      if (w in DOSE_TIMES) {                                  // "raat ko ek", "subah do"
        let j = i + 1;
        while (j < tokens.length && DOSE_FILLERS.includes(tokens[j])) j++;
        let count = 1;
        const n = num(j);
        const after = tokens[j + 1];
        if (n !== null && !DAY_WORDS.includes(after) && !WEEK_WORDS.includes(after) && after !== 'baar') { count = n; used.add(j); }
        d[DOSE_TIMES[w]] = Math.max(d[DOSE_TIMES[w]], count);
        any = true; continue;
      }
      if ((w === 'baar' || w === 'bar' || w === 'times') && num(i - 1) !== null) { perDay = num(i - 1); used.add(i - 1); any = true; continue; }
      if (DAY_WORDS.includes(w) && num(i - 1) !== null && !used.has(i - 1) && !IN_WORDS.includes(tokens[i + 1])) {
        d.days = num(i - 1); used.add(i - 1); any = true; continue;
      }
      if (WEEK_WORDS.includes(w)) { d.days = 7 * (num(i - 1) !== null ? num(i - 1) : 1); used.add(i - 1); any = true; continue; }
      if (MONTH_WORDS.includes(w)) { d.days = 30 * (num(i - 1) !== null ? num(i - 1) : 1); used.add(i - 1); any = true; continue; }
      if (FOOD_WORDS.includes(w) || w === 'after' || w === 'before') {
        if (near(i - 1, ['baad', 'bad', 'after'])) { d.food = 'after'; any = true; }
        else if (near(i - 1, ['pehle', 'pahle', 'pehele', 'before'])) { d.food = 'before'; any = true; }
        continue;
      }
      if ((w === 'khali' && tokens[i + 1] === 'pet') || (w === 'empty' && tokens[i + 1] === 'stomach')) { d.food = 'empty'; any = true; i++; continue; }
      if (w === 'sone' && near(i, ['pehle', 'pahle'])) { d.night = Math.max(d.night, 1); any = true; continue; }
      if (['roz', 'rozana', 'roj', 'daily'].includes(w)) any = true;
    }
    // "din mein teen baar": 2 -> morning + night, 3 -> morning + afternoon + night (no slot was named).
    if (perDay && !d.morning && !d.afternoon && !d.night) {
      if (perDay === 2) { d.morning = 1; d.night = 1; }
      else if (perDay === 3) { d.morning = 1; d.afternoon = 1; d.night = 1; }
      else d.note = `Din mein ${perDay} baar`;               // once / 4 times: say it, do not guess the times
    }
    return any ? d : null;
  }

  // The dosage in a piece of text, or null. "Telma 40 roz raat ko ek" -> { night: 1, ... }.
  function readDosage(text) {
    const tokens = normalize(markDosePattern(latin(text))).split(' ').filter(w => w && !/^[,.;]$/.test(w));
    const [, dose] = splitDosage(tokens);
    return dose.length ? readDoseWords(dose) : null;
  }

  // "Dolo ka dose: din mein do baar" -> { name: "dolo", dosage: {...} } for a line already on the bill.
  function detectDoseFor(text) {
    const m = /^(.+?)\s+(?:ka|ki|ke)\s+(?:dose|doz|doj|khurak|khuraak)\b[\s:,-]*(.*)$/i.exec(latin(text).trim());
    if (!m) return null;
    const dosage = readDosage(m[2]);
    return dosage ? { name: normalize(m[1]), dosage } : null;
  }

  /* ---------------------------------------------------------------- *
   * Discount, payment mode and doctor said inside an order
   * ---------------------------------------------------------------- */

  // A number written as digits or one number word ("das", "bees", "pachchees").
  function wordNumber(w) {
    if (/^\d+(\.\d+)?$/.test(w)) return parseFloat(w);
    return NUMBER_VALUES[w] !== undefined ? NUMBER_VALUES[w] : null;
  }

  const PERCENT_RE = /(?:\b(?:discount|chhoot|chhut|chut|off)\s+)?\b(\d+(?:\.\d+)?|[a-z]+)\s*(?:%|\s(?:percent|per\s+cent|pratishat|prtishat|parsent))(?:\s+(?:ka|ki|ke))?(?:\s+(?:discount|chhoot|chhut|chut|off|kam|kar\s+do|kar\s+dijiye|dena|de\s+do))*/i;
  const FLAT_RES = [
    /\b(?:discount|chhoot|chhut|chut)\s+(?:of\s+)?(?:₹\s*|rs\.?\s*)?(\d+(?:\.\d+)?|[a-z]+)(?:\s*(?:rupaye|rupaiye|rupees|rupee|rupay|rs)\b)?(?:\s+(?:ka|ki|kam|kar\s+do|de\s+do|dena))*/i,
    /\b(\d+(?:\.\d+)?|[a-z]+)\s*(?:rupaye|rupaiye|rupees|rupee|rupay|rs)\s+(?:ka\s+|ki\s+)?(?:kam|discount|chhoot|chhut|off)\b(?:\s+(?:kar\s+do|de\s+do|dena))?/i,
    /₹\s*(\d+(?:\.\d+)?)\s+(?:kam|discount|off|chhoot|chhut)\b/i
  ];

  // "10 percent discount", "das percent chhoot", "discount 20 rupaye", "20 rupaye kam"
  // -> { type: "percent"|"flat", value, rest } (rest = the text without the discount words), or null.
  function detectDiscount(text) {
    const t = latin(text);
    const tryRe = (re, type) => {
      const m = re.exec(t);
      if (!m) return null;
      const value = wordNumber(m[1].toLowerCase());
      if (value === null) return null;
      return { type, value, rest: (t.slice(0, m.index) + ' ' + t.slice(m.index + m[0].length)).replace(/\s+/g, ' ').replace(/^[\s,;.]+|[\s,;.]+$/g, '') };
    };
    return tryRe(PERCENT_RE, 'percent') || FLAT_RES.reduce((found, re) => found || tryRe(re, 'flat'), null);
  }

  const PAYMENT_RES = [
    ['udhaar', /\b(?:udhaar|udhar|udhari|udhaari)\b(?:\s+(?:mein|me|men|pe|par|kar\s+do|likh\s+do|likho|likh\s+dijiye))*|\bkh(?:a|aa)te\s+(?:mein|me|men)(?:\s+likh\s*(?:do|dijiye|lo|dena))?|\bkhata\s+(?:mein|me|men)(?:\s+likh\s*(?:do|dijiye|lo))?/i],
    ['upi', /\b(?:upi|yupiai|gpay|google\s+pay|phonepe|phone\s+pe|paytm|online)\b(?:\s+(?:se|pe|par|payment|kiya|karenge|hai))*/i],
    ['card', /\b(?:card|kard)\b(?:\s+(?:se|pe|par|payment|hai))*/i],
    ['cash', /\b(?:cash|kaish|nakad|nagad|nakd)\b(?:\s+(?:se|mein|me|payment|diya|hai))*/i]
  ];

  // "UPI se", "cash", "card se", "udhaar", "khate mein likh do" -> { mode, rest }, or null.
  function detectPayment(text) {
    const t = latin(text);
    for (const [mode, re] of PAYMENT_RES) {
      const m = re.exec(t);
      if (m) return { mode, rest: (t.slice(0, m.index) + ' ' + t.slice(m.index + m[0].length)).replace(/\s+/g, ' ').replace(/^[\s,;.]+|[\s,;.]+$/g, '') };
    }
    return null;
  }

  const DOCTOR_WORDS = ['doctor', 'dr', 'daktar', 'doktar', 'dactor', 'docter', 'doctar'];

  // "Doctor Mehta", "Dr Mehta ki parchi", "Mehta doctor ne likha" -> { name: "Dr. Mehta", rest }, or null.
  function detectDoctor(text) {
    const { raw, clean } = wordForms(text);
    const k = clean.findIndex(w => DOCTOR_WORDS.includes(w));
    if (k < 0) return null;
    const tail = ['ki', 'ka', 'ke', 'ne', 'sahab', 'saheb', 'ji', undefined];
    let from, to, words;
    if (k > 0 && isNameCandidate(clean[k - 1]) && ['ne', 'sahab', 'saheb'].includes(clean[k + 1])) {   // "Mehta doctor ne likha"
      words = [clean[k - 1]];
      from = k - 1; to = k + 1;
    } else if (isNameCandidate(clean[k + 1] || '')) {                // "Dr Mehta ..."
      words = [clean[k + 1]];
      from = k; to = k + 2;
      if (isNameCandidate(clean[k + 2] || '') && tail.includes(clean[k + 3]) && !/,$/.test(raw[k + 1])) { words.push(clean[k + 2]); to++; }
    } else if (k > 0 && isNameCandidate(clean[k - 1]) && tail.includes(clean[k + 1])) {   // "Mehta doctor ne likha"
      words = [clean[k - 1]];
      from = k - 1; to = k + 1;
    } else return null;
    // Swallow "sahab", "ki parchi", "ne likha" that belong to the doctor phrase.
    if (['sahab', 'saheb', 'ji'].includes(clean[to])) to++;
    if (['ki', 'ka', 'ke'].includes(clean[to]) && ['parchi', 'parcha', 'prescription', 'likhi', 'likha'].includes(clean[to + 1])) to += 2;
    if (clean[to] === 'ne' && ['likha', 'likhi', 'likhe', 'diya', 'di'].includes(clean[to + 1])) to += 2;
    const rest = raw.filter((w, i) => i < from || i >= to).join(' ').replace(/^[\s,;.]+|[\s,;.]+$/g, '').replace(/\s+([,;.])/g, '$1');
    return { name: 'Dr. ' + titleName(words), rest };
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
   * Customers, repeat orders and shop questions
   * ---------------------------------------------------------------- */

  // Words that can never be part of a customer's name: ailments ("bukhar ke liye" = for fever),
  // order words and question words.
  const NOT_A_NAME = new Set([
    'bukhar', 'bukhaar', 'dard', 'sar', 'sir', 'pet', 'khansi', 'khasi', 'sardi', 'jukam', 'zukam', 'ulti', 'dast',
    'acidity', 'gas', 'bp', 'sugar', 'allergy', 'infection', 'fever', 'cold', 'cough', 'pain', 'headache',
    'bachcha', 'bachche', 'baccha', 'bacche', 'baby', 'customer', 'grahak', 'bill', 'bil', 'dawai', 'dawa', 'order',
    'pichla', 'pichhla', 'pichli', 'last', 'previous', 'repeat', 'dobara', 'wahi', 'wala', 'wali', 'wale',
    'aaj', 'aj', 'kya', 'kaun', 'kaunsi', 'konsi', 'kaunsa', 'kitna', 'kitni', 'kitne', 'mera', 'meri', 'mere',
    'iske', 'uske', 'inke', 'unke', 'ye', 'yeh', 'woh', 'vo', 'ji', 'liye', 'lie', 'ka', 'ki', 'ke', 'for',
    'ne', 'likha', 'likhi', 'likhe', 'parchi', 'parcha', 'prescription', 'sahab', 'saheb', 'doctor', 'dr', 'daktar', 'doktar'
  ]);

  // True for a word that could be (part of) a person's name.
  function isNameCandidate(w) {
    return /^[a-z][a-z.']*$/.test(w) && !NOT_A_NAME.has(w) && NUMBER_VALUES[w] === undefined &&
      !(w in UNIT_WORDS) && !FILLER_WORDS.has(w) && !SPLIT_WORDS.has(w) && !(w in ORDINALS);
  }

  // "sharma ji" -> "Sharma ji", "ramesh" -> "Ramesh"
  function titleName(words) {
    return words.map(w => (w === 'ji' ? 'ji' : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');
  }

  // Words of a text in two forms: as said (for the rest of the order) and cleaned (for matching).
  function wordForms(text) {
    let t = String(text == null ? '' : text);
    if (hasDevanagari(t)) t = transliterate(t);
    const raw = t.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
    const clean = raw.map(w => w.toLowerCase().replace(/[^a-z0-9]/g, ''));
    return { raw, clean };
  }

  // Read a name that ends just before position `end` (optionally followed by "ji").
  // Returns { words, start } or null. A second name word is only taken at the very start
  // ("Ramesh Sharma ji ke liye ..."), so "dolo sharma ji ke liye" gives just "Sharma ji".
  // "Sharmaji" (one word) is understood as "Sharma ji".
  function nameBefore(clean, end, from) {
    let i = end;
    let ji = false;
    if (clean[i - 1] === 'ji') { ji = true; i--; }
    const last = clean[i - 1];
    if (!last) return null;
    if (!ji && /^(.{3,})ji$/.test(last) && isNameCandidate(last.slice(0, -2))) {
      return { words: [last.slice(0, -2), 'ji'], start: i - 1 };
    }
    if (!isNameCandidate(last)) return null;
    const words = [last];
    let start = i - 1;
    if (ji && start - 1 === (from || 0) && isNameCandidate(clean[start - 1])) { words.unshift(clean[start - 1]); start--; }
    if (ji) words.push('ji');
    return { words, start };
  }

  // Find a customer name in an order. Understands:
  //   "Sharma ji ke liye Telma 40 ek patta", "Telma 40 ek patta Sharma ke liye",
  //   "customer Sharma ji ...", "Sharma ji ka bill ...".
  // Returns { name: "Sharma ji", rest: "Telma 40 ek patta" } or null.
  function detectCustomer(text) {
    const { raw, clean } = wordForms(text);
    let found = null;   // { name words, from, to } — the words to cut out of the order

    for (let k = 0; k < clean.length && !found; k++) {
      // "... ke liye" / "... ki liye"
      if ((clean[k] === 'ke' || clean[k] === 'ki') && (clean[k + 1] === 'liye' || clean[k + 1] === 'lie')) {
        const n = nameBefore(clean, k);
        if (n) found = { words: n.words, from: n.start, to: k + 2 };
      }
      // "... ka bill" (but not "ka pichla/last bill", that is a repeat)
      if ((clean[k] === 'ka' || clean[k] === 'ki' || clean[k] === 'ke') && (clean[k + 1] === 'bill' || clean[k + 1] === 'bil')) {
        const n = nameBefore(clean, k);
        if (n) found = { words: n.words, from: n.start, to: k + 2 };
      }
      // "customer Sharma ji" / "grahak Sharma"
      if ((clean[k] === 'customer' || clean[k] === 'grahak') && isNameCandidate(clean[k + 1] || '')) {
        const words = [clean[k + 1]];
        let to = k + 2;
        if (clean[to] !== 'ji' && clean[to + 1] === 'ji' && isNameCandidate(clean[to] || '')) { words.push(clean[to]); to++; }
        if (clean[to] === 'ji') { words.push('ji'); to++; }
        found = { words, from: k, to };
      }
    }
    if (!found) return null;
    const rest = raw.filter((w, i) => i < found.from || i >= found.to).join(' ')
      .replace(/^[\s,;.]+|[\s,;.]+$/g, '').replace(/\s+([,;.])/g, '$1');
    return { name: titleName(found.words), rest };
  }

  // "Sharma ji wala pichla bill", "Sharma ji ka last bill", "Sharma ji ki dawai repeat karo",
  // "repeat Sharma ji" -> "Sharma ji". Returns the name, or null when it is not a repeat request.
  function detectRepeat(text) {
    const { clean } = wordForms(text);
    const has = words => clean.some(w => words.includes(w));
    if (!has(['pichla', 'pichhla', 'pichli', 'pichhli', 'last', 'previous', 'repeat', 'dobara', 'wahi'])) return null;
    if (!has(['bill', 'bil', 'dawai', 'dawa', 'dawaiyan', 'order', 'repeat', 'parchi'])) return null;   // बिल -> "bil"

    // "repeat Sharma ji ..."
    if (clean[0] === 'repeat' && isNameCandidate(clean[1] || '')) {
      const words = [clean[1]];
      if (clean[2] === 'ji') words.push('ji');
      else if (/^(.{3,})ji$/.test(clean[1])) return titleName([clean[1].slice(0, -2), 'ji']);
      return titleName(words);
    }
    // "<name> [ji] wala/ka/ki/ke ..."
    const k = clean.findIndex(w => ['wala', 'wali', 'wale', 'ka', 'ki', 'ke'].includes(w));
    if (k > 0 && k <= 3) {
      const n = nameBefore(clean, k, 0);
      if (n && n.start === 0) return titleName(n.words);
    }
    return null;
  }

  /* ---------------------------------------------------------------- *
   * Stock-in (purchase entry) and new items
   * ---------------------------------------------------------------- */

  // "stock aaya", "maal aa gaya", "stock add", "add stock", "purchase", "naya stock" (also स्टॉक आया -> "stok aya").
  const STOCKIN_SRC = '\\b(?:(?:stock|stok|maal|mal)\\s+(?:aaya|aya|aa\\s*gaya|a\\s*gaya|agaya|aayi|ayi|aaye|aye)' +
    '|(?:stock|stok)\\s+add|add\\s+(?:stock|stok)|purchase|naya\\s+(?:stock|stok|maal|mal))\\b';
  // "naya item", "new medicine", "nayi dawai", "new product"
  const NEWITEM_SRC = '\\b(?:naya|nayi|nai|new)\\s+(?:item|aitem|aaitem|medicine|dawai|dawa|product)\\b';

  // Month words -> 1..12, by how they start (English, Hinglish, and Hindi after transliteration).
  const MONTHS = [[/^jan/, 1], [/^(feb|far|fer)/, 2], [/^mar/, 3], [/^(apr|apa|epr|aip)/, 4], [/^(may|mai|mei|mey)$/, 5],
    [/^(jun|joo?n)/, 6], [/^jul/, 7], [/^(aug|aga|ogas)/, 8], [/^(sep|sit|set)/, 9], [/^(oct|okt|akt)/, 10],
    [/^(nov|nav)/, 11], [/^(dec|dis|dic)/, 12]];

  // "march" / "3" / "03" -> 3, or null.
  function monthNumber(w) {
    if (/^\d{1,2}$/.test(w)) { const n = +w; return n >= 1 && n <= 12 ? n : null; }
    const word = w.toLowerCase();
    if (word.length < 3) return null;
    const hit = MONTHS.find(([re]) => re.test(word));
    return hit ? hit[1] : null;
  }

  // Patterns for the extra details of a purchase line.
  const EXPIRY_RE = /\b(?:expiry|expiri|expire|expires|exp|ekspa[a-z]*|ekspi[a-z]*)\b(?:\s*date)?\s*[:\-]?\s*([a-z]+|\d{1,2})[\s/\-.]*(\d{4}|\d{2})\b/gi;
  const PRICE_RE = /(?:\bmrp\b|\brate\b|₹|\brs\b\.?)\s*[:\-]?\s*(\d+(?:\.\d+)?)/gi;
  const BATCH_RE = /\b(?:batch|baich|baech)(?:\s*(?:number|no\.?|num|nambar|nmbr))?\s*[:#\-]?\s*([a-z0-9][a-z0-9\-\/]*)/gi;

  // Placeholder words that survive normalize(): "qzqaqzq", "qzqbqzq", ...
  const placeholder = i => 'qzq' + String.fromCharCode(97 + (i % 26)).repeat(1 + Math.floor(i / 26)) + 'qzq';
  const PLACEHOLDER_RE = /^qzq([a-z]+)qzq$/;
  const placeholderIndex = letters => (letters.length - 1) * 26 + (letters.charCodeAt(0) - 97);

  // Take "expiry March 2028", "MRP 185" and "batch T234" out of the text and put placeholders
  // in their place, so the medicine words around them can still be read normally.
  function markDetails(text) {
    const details = [];
    const put = detail => { details.push(detail); return ' ' + placeholder(details.length - 1) + ' '; };
    let t = text.replace(EXPIRY_RE, (all, mon, yr) => {
      const m = monthNumber(mon);
      if (!m) return all;
      const year = yr.length === 2 ? 2000 + +yr : +yr;
      return put({ expiry: `${year}-${String(m).padStart(2, '0')}` });
    });
    t = t.replace(PRICE_RE, (all, n) => put({ price: parseFloat(n) }));
    t = t.replace(BATCH_RE, (all, code) => put({ batch: code.toUpperCase() }));
    return { text: t, details };
  }

  // Copy batch / expiry / price details onto a line.
  function applyDetails(line, list) {
    list.forEach(d => Object.assign(line, d));
    return line;
  }

  // Text in Latin letters (Devanagari is transliterated), case kept for Latin input.
  function latin(text) {
    const t = String(text == null ? '' : text);
    return hasDevanagari(t) ? transliterate(t) : t;
  }

  // "Stock aaya: Telma 40 bees patte, batch T234, expiry March 2028, Dolo 650 pachaas patte"
  // -> { lines: [{ spokenName: "telma", strength: "40", qty: 20, unit: "pack", batch: "T234", expiry: "2028-03" }, ...] }
  // A detail said after an item belongs to that item. Returns null when this is not a stock-in.
  function detectStockIn(text) {
    let t = latin(text);
    if (!new RegExp(STOCKIN_SRC, 'i').test(t)) return null;
    t = t.replace(new RegExp(STOCKIN_SRC, 'gi'), ' , ');
    const { text: marked, details } = markDetails(t);
    const lines = [];
    let waiting = [];   // details said before any item
    for (const tokens of split(marked)) {
      const before = [], after = [], words = [];
      let seenName = false;
      for (const w of tokens) {
        const m = PLACEHOLDER_RE.exec(w);
        if (m) { (seenName ? after : before).push(details[placeholderIndex(m[1])]); continue; }
        if (isNameWord(w)) seenName = true;
        words.push(w);
      }
      if (!words.some(isNameWord)) {                 // only details: they belong to the item before
        if (lines.length) applyDetails(lines[lines.length - 1], before.concat(after));
        else waiting = waiting.concat(before, after);
        continue;
      }
      if (before.length && lines.length) applyDetails(lines[lines.length - 1], before);
      else waiting = waiting.concat(before);
      lines.push(applyDetails(readSegment(words), waiting.concat(after)));
      waiting = [];
    }
    return { lines };
  }

  // Words that name a medicine's form, and what they mean.
  const FORM_WORDS = {
    tablet: 'tablet', tablets: 'tablet', tab: 'tablet', tabs: 'tablet', goli: 'tablet',
    capsule: 'capsule', capsules: 'capsule', cap: 'capsule', caps: 'capsule',
    syrup: 'syrup', suspension: 'syrup', injection: 'injection', inj: 'injection',
    cream: 'cream', ointment: 'cream', gel: 'gel', drops: 'drops', drop: 'drops', inhaler: 'inhaler',
    spray: 'spray', powder: 'powder', lotion: 'lotion', solution: 'solution'
  };
  // Words that count what is inside one pack ("100 pellets", "10 tablet ka patta", "60 ml").
  const COUNT_WORDS = new Set(['tablet', 'tablets', 'tab', 'tabs', 'goli', 'goliyan', 'capsule', 'capsules', 'cap', 'caps',
    'pellet', 'pellets', 'ml', 'gm', 'g', 'sachets']);
  // Pack words -> the pack name stored with the item.
  const PACK_NAMES = {
    patta: 'strip', patte: 'strip', patti: 'strip', pattey: 'strip', pata: 'strip', strip: 'strip', strips: 'strip',
    dabba: 'box', dabbe: 'box', dibba: 'box', dibbe: 'box', box: 'box', boxes: 'box',
    bottle: 'bottle', bottles: 'bottle', botal: 'bottle', tube: 'tube', tubes: 'tube',
    sachet: 'sachet', sachets: 'sachet', pack: 'pack', packs: 'pack', packet: 'pack', packets: 'pack'
  };

  // A number said as digits or a number word ("das", "pachaas"), or null.
  function anyNumber(w) {
    if (isDigits(w)) return parseFloat(w);
    if (w in NUMBER_WORDS) return NUMBER_WORDS[w];
    return NUMBER_VALUES[w] !== undefined && NUMBER_VALUES[w] < 100 ? NUMBER_VALUES[w] : null;
  }

  // "Naya item: Sugar Free Gold, 100 pellets, MRP 185, das dabbe"
  // -> { brand: "Sugar Free Gold", strength: "", form: "other", packSize: 100, pack: "box", price: 185, stock: 10, ... }
  // "new medicine Xyz 500 tablet, 10 tablet ka patta, MRP 85, 20 patte"
  // -> { brand: "Xyz", strength: "500", form: "tablet", packSize: 10, pack: "strip", price: 85, stock: 20 }
  // Returns null when this is not about a new item.
  function detectNewItem(text) {
    const original = latin(text);
    const found = new RegExp(NEWITEM_SRC, 'i').exec(original);
    if (!found) return null;
    const rest = original.slice(0, found.index) + ' ' + original.slice(found.index + found[0].length);
    const { text: marked, details } = markDetails(rest);
    const words = normalize(marked).split(' ').filter(w => w && !/^[,.;]$/.test(w));
    const out = { brand: '', strength: '', form: 'other', packSize: 1, pack: 'pack', price: null, stock: 0, batch: '', expiry: '' };

    const isBrandWord = w => isNameWord(w) && !PLACEHOLDER_RE.test(w) && !(w in FORM_WORDS) && !COUNT_WORDS.has(w);
    const brandWords = [];
    let i = 0;
    while (i < words.length && (PLACEHOLDER_RE.test(words[i]) || isBrandWord(words[i]))) {
      if (!PLACEHOLDER_RE.test(words[i])) brandWords.push(words[i]);
      i++;
    }
    for (; i < words.length; i++) {
      const w = words[i], next = words[i + 1];
      const n = anyNumber(w);
      if (n === null) {
        if (w in FORM_WORDS && out.form === 'other') out.form = FORM_WORDS[w];
        continue;
      }
      if (UNIT_WORDS[next] === 'pack') {                                   // "das dabbe", "20 patte": the stock
        out.stock = n; out.pack = PACK_NAMES[next] || 'pack'; i++;
      } else if (COUNT_WORDS.has(next) && ['ka', 'ki', 'ke'].includes(words[i + 2]) && UNIT_WORDS[words[i + 3]] === 'pack') {
        out.packSize = n; out.pack = PACK_NAMES[words[i + 3]] || 'pack';   // "10 tablet ka patta"
        if (next in FORM_WORDS && out.form === 'other') out.form = FORM_WORDS[next];
        i += 3;
      } else if (COUNT_WORDS.has(next) && (!(next in FORM_WORDS) || out.strength)) {
        out.packSize = n; i++;                                             // "100 pellets", "60 ml"
      } else if (!out.strength) {
        out.strength = String(n);                                          // "Xyz 500 tablet"
        if (next in FORM_WORDS) { out.form = FORM_WORDS[next]; i++; }
      } else if (!out.stock) {
        out.stock = n;
      }
    }
    details.forEach(d => Object.assign(out, d));

    // Keep the brand as it was written ("Sugar Free Gold"); capitalise it if it was all lowercase.
    if (brandWords.length) {
      const re = new RegExp('\\b' + brandWords.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s\\-]+') + '\\b', 'i');
      const asWritten = (re.exec(original) || [brandWords.join(' ')])[0];
      out.brand = /[A-Z]/.test(asWritten) ? asWritten : asWritten.replace(/\b([a-z])/g, c => c.toUpperCase());
    }
    return out;
  }

  // Questions about the shop, answered aloud instead of being added to the bill:
  //   { type: "stock", name, strength }  "Dolo 650 kitna bacha hai", "how many Dolo 650", "Dolo 650 stock"
  //   { type: "sales" }                  "aaj kitni sale hui", "today sales"
  //   { type: "lowstock" }               "kya khatam ho raha hai", "kaunsi dawai kam hai", "low stock"
  //   { type: "expiry" }                 "kya expire ho raha hai", "expiry"
  // Returns null for an ordinary order ("Dolo 650 do patta").
  function detectQuery(text) {
    // "Stock aaya ..." / "naya item ..." contain the word "stock" but are not questions.
    const l = latin(text);
    if (new RegExp(STOCKIN_SRC, 'i').test(l) || new RegExp(NEWITEM_SRC, 'i').test(l)) return null;
    const t = ' ' + normalize(text).replace(/[,.;]/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
    const has = re => re.test(t);
    if (t.trim() === '') return null;

    // "Sharma ji ka kitna udhaar hai" / "Sharma ji ka kitna baaki hai"
    if (has(/ (udhaar|udhar|baaki|baki|bakaya|bakaaya) /) && has(/ (kitna|kitni|kitne|how|total|kya) /)) {
      const { clean } = wordForms(text);
      const k = clean.findIndex(w => ['ka', 'ki', 'ke'].includes(w));
      const n = k > 0 ? nameBefore(clean, k, 0) : null;
      return { type: 'udhaar', name: n && n.start === 0 ? titleName(n.words) : null };
    }
    // "Pan-D kaunsa batch pehle dena hai?" -> the batch to give first (FEFO)
    if (has(/ (batch|baich|baech) /) && (has(/ (kaunsa|konsa|kaunsi|konsi|kon|kaun|which) /) || has(/ (pehle|pahle|first) /))) {
      const words = t.trim().split(' ').filter(w => !['kaunsa', 'konsa', 'kaunsi', 'konsi', 'kon', 'kaun', 'sa', 'which', 'batch', 'baich',
        'baech', 'pehle', 'pahle', 'first', 'dena', 'dene', 'de', 'du', 'doon', 'dun', 'hai', 'he', 'h', 'give', 'should', 'i', 'we',
        'ka', 'ki', 'ke', 'ko', 'kya', 'kis', 'me', 'mein', 'se', 'wala', 'wali'].includes(w));
      const seg = readSegment(words);
      if (seg.spokenName) return { type: 'batch', name: seg.spokenName, strength: seg.strength };
    }
    if (has(/ (expire|expires|expiring|expiry|ekspayar|ekspayari|ekspaiyar) /)) return { type: 'expiry' };
    if (has(/ (sale|sales|sel|bikri|bikree|kamai|collection|galla) /) &&
        has(/ (aaj|aj|today|kitni|kitna|kitne|how|total|ki|hui|ka) /)) return { type: 'sales' };
    if (has(/ low stock /) || has(/ stock (kam|khatam) /) ||
        (has(/ khatam /) && has(/ (kya|kaun|kaunsi|konsi|kaunsa|raha|rahi|rahe|hone) /)) ||
        (has(/ kam /) && has(/ (kaunsi|konsi|kaun|kya|kaunsa) /) && has(/ (dawai|dawa|dawaiyan|medicine|medicines|cheez|stock|hai) /))) {
      return { type: 'lowstock' };
    }

    // A company on its own, or with stock words: "Cipla wala stock", "Cipla ka stock", "Cipla ki dawai",
    // "Cipla ke products", "Cipla wala". Only when nothing else names a medicine.
    const tw = t.trim().split(' ');
    const comp = findCompany(tw, 'query');
    if (comp) {
      const rest = tw.slice(0, comp.start).concat(tw.slice(comp.end)).filter(w => !COMPANY_QUERY_WORDS.has(w) &&
        !FILLER_WORDS.has(w) && !(w in UNIT_WORDS) && !(w in NUMBER_WORDS) && !isDigits(w));
      if (!rest.length) {
        const asked = tw.some(w => COMPANY_ASK_WORDS.has(w));
        return { type: 'company', company: comp.company.name, maker: comp.company.maker, bare: !asked };
      }
    }

    // Stock of one medicine: a question word plus a medicine name.
    if (has(/ (kitna|kitne|kitni|bacha|bache|bachi|stock|available|left) /) || has(/ how (many|much) /)) {
      const words = t.trim().split(' ').filter(w =>
        !['kitna', 'kitne', 'kitni', 'bacha', 'bache', 'bachi', 'stock', 'available', 'left', 'how', 'many', 'much',
          'hai', 'hain', 'he', 'h', 'ho', 'kya', 'mein', 'me', 'is', 'are', 'there', 'do', 'we', 'have', 'in', 'of'].includes(w) &&
        !(w in UNIT_WORDS));   // "kitne patte hain": "patte" is part of the question, so 650 stays the strength
      const seg = readSegment(words);
      if (seg.spokenName) return { type: 'stock', name: seg.spokenName, strength: seg.strength };
    }
    return null;
  }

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

  // Words of a company question: "stock", "kitna ... hai", "dawai", "products", "dikhao" ...
  const COMPANY_ASK_WORDS = new Set(['stock', 'stok', 'dawai', 'dawa', 'dawaiyan', 'davai', 'products', 'product', 'maal',
    'medicine', 'medicines', 'items', 'item', 'kitna', 'kitni', 'kitne', 'bacha', 'bache', 'bachi', 'list', 'dikhao', 'dikhaiye', 'show']);
  const COMPANY_QUERY_WORDS = new Set([...COMPANY_ASK_WORDS, 'hai', 'hain', 'he', 'h', 'kya', 'kaun', 'kaunsi', 'konsi', 'kaunsa',
    'sab', 'saari', 'sari', 'all', 'available', 'left', 'how', 'many', 'much', 'of', 'in', 'me', 'mein', 'se', 'ki', 'ka', 'ke']);

  // Words that mark a company right after its name: "Cipla wala", "Cipla ka", "Sun Pharma ki".
  const COMPANY_MARKERS = new Set(['wala', 'wali', 'wale', 'waala', 'waali', 'waale', 'vala', 'vali', 'vale', 'ka', 'ki', 'ke']);

  // The company whose spoken form sounds most like this phonetic key: { company, score } or null (score < 0.8).
  // Short keys (4 letters or fewer: "sun", "ipca", "gsk") must match exactly.
  // spanWords: how many spoken words the key came from; two words only match two-word names ("sun farma").
  function companyByKey(key, spanWords) {
    if (!key || key.length < 3) return null;
    let best = null, bestScore = 0;
    for (const c of COMPANIES) {
      for (const { key: k, words } of c.keys) {
        if ((spanWords || 1) > words) continue;
        const score = k.length <= 4 || key.length <= 4 ? (k === key ? 1 : 0) : (k === key ? 1 : similarity(key, k));
        if (score > bestScore) { best = c; bestScore = score; }
      }
    }
    return bestScore >= 0.8 ? { company: best, score: bestScore } : null;
  }

  // Find a company in a list of words (one or two words: "cipla", "sun farma", "dr reddy").
  // Many real brands sound close to a company ("Ciplar", "Olkem", "Zinus"), so how sure we must be
  // depends on where the words come from:
  //   "loose": any match of 0.8 or more (matchCompany)
  //   "query": an exact sound match, or a close one followed by wala / ka / ki / ke ("sipala wala stock")
  //   "order": followed by wala / ka / ki / ke ("Azithromycin 500 sipla wala"), or an exact two-word name ("sun pharma")
  // Returns { company: { name, maker }, start, end } or null.
  function findCompany(words, mode) {
    for (let i = 0; i < words.length; i++) {
      if (!/^[a-z]/.test(words[i] || '')) continue;
      for (const len of [2, 1]) {
        const span = words.slice(i, i + len);
        if (span.length < len || span.some(w => !/^[a-z]+$/.test(w) || FILLER_WORDS.has(w) || w in UNIT_WORDS || w in NUMBER_VALUES)) continue;
        const m = companyByKey(phon(span.join('')), len);
        if (!m) continue;
        const marked = COMPANY_MARKERS.has(words[i + len]);
        const ok = mode === 'loose' ? true
          : mode === 'query' ? m.score === 1 || marked
          : marked || (len === 2 && m.score === 1);
        if (ok) return { company: { name: m.company.name, maker: m.company.maker }, start: i, end: i + len };
      }
    }
    return null;
  }

  // The company named in some text ("sipla", "seepla", "sipala" -> { name: "Cipla", maker: "cipla" }), or null.
  function matchCompany(text) {
    const f = findCompany(normalize(text).split(' '), 'loose');
    return f ? f.company : null;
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

  /* ---------------------------------------------------------------- *
   * "Kitna hua?" counter: "agla", "aur Pan-D", "Dolo hatao"
   * ---------------------------------------------------------------- */

  const COUNTER_NEXT = new Set(['agla', 'agla customer', 'agle', 'agle customer', 'agla wala', 'next', 'next customer',
    'ho gaya', 'hogaya', 'ho gya', 'bas ho gaya', 'aage', 'aage badho']);
  const COUNTER_ADD_RE = /^(?:aur|or|and|plus|also|ek aur|aur ek|bhi)\s+(.+)$/;
  const COUNTER_REMOVE_RE = /^(.+?)\s+(?:hatao|hata do|hata dijiye|hatana|nikalo|nikal do|cancel karo|remove karo|remove)$|^(?:remove|hatao)\s+(.+)$/;

  // { type: "next" } (save this sale, next customer) | { type: "add", rest } ("aur Pan-D ek") |
  // { type: "remove", name } ("Dolo hatao") | null. "galat" / "last hatao" stay the removeLast command.
  function detectCounter(text) {
    const t = normalize(text).replace(/[,.;]/g, ' ').replace(/\s+/g, ' ').trim()
      .replace(/^(?:ji|bhai|bhaiya|please)\s+/, '').replace(/\s+(?:ji|please)$/, '');
    if (!t) return null;
    if (COUNTER_NEXT.has(t)) return { type: 'next' };
    const add = COUNTER_ADD_RE.exec(t);
    if (add) return { type: 'add', rest: add[1] };
    const rm = COUNTER_REMOVE_RE.exec(t);
    if (rm) {
      const name = (rm[1] || rm[2]).trim();
      if (name && !/^(?:last|last item|pichla|pichhla|sab|ye|yeh|isko|galat|item)$/.test(name)) return { type: 'remove', name };
    }
    return null;
  }

  /* ---------------------------------------------------------------- *
   * Voice privacy: "chup raho", "dheere bolo", "awaaz chalu"
   * ---------------------------------------------------------------- */

  const VOICE_MODE_PHRASES = [
    ['silent', ['chup raho', 'chup', 'chup ho jao', 'silent mode', 'silent', 'awaaz band', 'awaz band', 'aawaz band', 'mute', 'awaaz band karo', 'bolna band karo']],
    ['discreet', ['dheere bolo', 'dhire bolo', 'dheere', 'discreet mode', 'discreet', 'private mode', 'privacy mode', 'dheere se bolo']],
    ['normal', ['bolna shuru karo', 'awaaz chalu', 'awaz chalu', 'aawaz chalu', 'awaaz chalu karo', 'normal mode', 'awaaz on', 'bolo']]
  ].map(([mode, phrases]) => [mode, phrases.map(x => phon(x))]);

  // The voice-reply mode asked for ("normal" | "discreet" | "silent"), or null. The whole utterance
  // must be the phrase (compared by sound, so "आवाज़ बंद" and "awaaz band" both count): never an order.
  function detectVoiceMode(text) {
    const key = phon(normalize(text).replace(/[,.;]/g, ' ').split(' ').filter(w => w && !['please', 'ji', 'bhai', 'ab', 'zara', 'jara'].includes(w)).join(' '));
    if (!key) return null;
    for (const [mode, keys] of VOICE_MODE_PHRASES) if (keys.includes(key)) return mode;
    return null;
  }

  /* ---------------------------------------------------------------- *
   * Parchi check: "parchi check", "bas", "bill bana do", "Dolo mat do"
   * ---------------------------------------------------------------- */

  const CHECK_START_RE = /^(?:(?:parchi|parchee|parchiyan|prescription|parcha)\s+(?:check|chek|chaik|dekho|dekhiye|dekh\s+lo|check\s+karo|chek\s+karo)|check\s+parchi|(?:stock\s+|stok\s+)?(?:check|chek)\s+karo|kya\s+kya\s+hai|kya\s+kya\s+he)\b/;
  const CHECK_END = new Set(['bas', 'bas ho gaya', 'ho gaya', 'hogaya', 'ho gya', 'done', 'bas itna', 'itna hi', 'bas itni', 'khatam', 'that is all', 'thats all']);
  const CHECK_TO_BILL_RE = /\b(?:bill\s+(?:bana\s+do|banao|bana\s+dijiye|bana\s+de|kar\s+do|karo)|sab\s+(?:de\s+do|dedo|de\s+dijiye|de\s+dena)|make\s+(?:the\s+)?bill)\b/;
  const CHECK_REMOVE_RE = /^(.+?)\s+(?:mat|mt|nahi|nahin)\s+(?:do|dena|dijiye|dalo|daalo|chahiye)$|^(.+?)\s+(?:hatao|hata\s+do|hata\s+dijiye|nikalo|nikal\s+do)$/;

  // { type: "start", rest } | { type: "end" } | { type: "toBill" } | { type: "remove", name } | null.
  // "start" works any time; the others only mean something while a check is open (the app decides).
  function detectCheck(text) {
    const t = normalize(text).replace(/[,.;]/g, ' ').replace(/\s+/g, ' ').trim()
      .replace(/^(?:ji|bhai|bhaiya|zara|jara|please)\s+/, '').replace(/\s+(?:ji|please|zara|jara)$/, '');
    if (!t) return null;
    const start = CHECK_START_RE.exec(t);
    if (start) {
      // The rest keeps its commas ("parchi check Azee 500, Pan D") so the medicines stay apart.
      let skip = start[0].split(' ').length;
      const rest = normalize(text).split(' ').filter(w => {
        if (skip > 0 && !/^[,.;]$/.test(w)) { skip--; return false; }
        return skip <= 0;
      }).join(' ').replace(/^[\s,.;]+/, '');
      return { type: 'start', rest };
    }
    if (CHECK_END.has(t)) return { type: 'end' };
    if (CHECK_TO_BILL_RE.test(t)) return { type: 'toBill' };
    const rm = CHECK_REMOVE_RE.exec(t);
    if (rm) {
      const name = (rm[1] || rm[2]).trim();
      if (name && !/^(last|pichla|pichhla|sab)$/.test(name)) return { type: 'remove', name };
    }
    return null;
  }

  // "Bill bana do": what goes on the bill and what goes on the "to order" list.
  // rows: [{ spokenName, qty, unit, availability: { id, name, sellable } | null, chosenAlt: { id, name } | null, status }]
  // A chosen same-salt alternative is billed instead; an item that cannot be given goes to "to order";
  // when more is asked than can be given, the rest is ordered. Rows still waiting for a choice are left out.
  function planCheckToBill(rows) {
    const bill = [], order = [], unresolved = [];
    (rows || []).forEach(r => {
      const qty = Number(r.qty) > 0 ? Number(r.qty) : 1;
      const unit = r.unit === 'tab' ? 'tab' : 'pack';
      if (r.status === 'choose' && !r.availability) { unresolved.push(r); return; }
      if (r.chosenAlt) { bill.push({ id: r.chosenAlt.id, name: r.chosenAlt.name, qty, unit }); return; }
      const a = r.availability;
      const can = a ? Number(a.sellable) || 0 : 0;
      const packsWanted = unit === 'tab' && a && a.packSize ? qty / a.packSize : qty;
      if (a && can > 0) {
        if (packsWanted <= can + 1e-9) bill.push({ id: a.id, name: a.name, qty, unit });
        else {
          bill.push({ id: a.id, name: a.name, qty: Math.floor(can * 100) / 100, unit: 'pack' });
          order.push({ id: a.id, name: a.name, qty: Math.round((packsWanted - can) * 100) / 100 });
        }
      } else {
        order.push({ id: a ? a.id : '', name: a ? a.name : titleName(String(r.spokenName || '').split(' ')), qty });
      }
    });
    return { bill, order, unresolved };
  }

  /* ---------------------------------------------------------------- *
   * Voice sheet: one utterance = one purchase row
   * ---------------------------------------------------------------- */

  const SHEET_MRP_RE = /\b(?:mrp|m\s*r\s*p|em\s*a{0,2}r\s*(?:pi|pee)|printed\s+price|maximum\s+retail\s+price)\b\s*(?:rs\.?|₹|rupaye|rupees|rupye)?\s*[:\-]?\s*₹?\s*(\d+(?:\.\d+)?)/gi;
  const SHEET_RATE_RE = /\b(?:purchase(?:\s+(?:rate|price))?|kharid(?:\s+(?:rate|daam|dam|ka))?|lene\s+ka|lene\s+ki|net\s+rate|ptr|rate|ret|reit)\b\s*(?:rs\.?|₹|rupaye|rupees|rupye)?\s*[:\-]?\s*₹?\s*(\d+(?:\.\d+)?)/gi;

  // "Telma 40, Glenmark, batch T234, expiry March 2028, bees patte, MRP 180, rate 120" ->
  // { name: "telma", strength: "40", company: "Glenmark", maker, batch: "T234", expiry: "2028-03",
  //   qty: 20, unit: "pack", unitWord: "patte", mrp: 180, rate: 120 }. Any order; missing fields stay empty.
  function parseSheetRow(text) {
    const out = { name: '', strength: '', company: '', maker: '', batch: '', expiry: '', qty: null, unit: 'pack', unitWord: '', mrp: null, rate: null };
    let t = ' ' + latin(text) + ' ';
    t = t.replace(EXPIRY_RE, (all, mon, yr) => {
      const m = monthNumber(mon);
      if (!m) return all;
      out.expiry = `${yr.length === 2 ? 2000 + +yr : +yr}-${String(m).padStart(2, '0')}`;
      return ' , ';
    });
    t = t.replace(SHEET_MRP_RE, (all, n) => { out.mrp = parseFloat(n); return ' , '; });
    t = t.replace(SHEET_RATE_RE, (all, n) => { out.rate = parseFloat(n); return ' , '; });
    t = t.replace(BATCH_RE, (all, code) => { out.batch = code.toUpperCase(); return ' , '; });
    let words = normalize(t).split(' ').filter(Boolean);
    const comp = findCompany(words, 'query');
    if (comp) {
      out.company = comp.company.name;
      out.maker = comp.company.maker;
      words = words.slice(0, comp.start).concat(words.slice(comp.end + (COMPANY_MARKERS.has(words[comp.end]) ? 1 : 0)));
    }
    const unitWord = words.find(w => w in UNIT_WORDS);
    if (unitWord) out.unitWord = unitWord;
    const seg = readSegment(words);
    out.name = seg.spokenName;
    out.strength = seg.strength;
    out.qty = seg.qtyMissing ? null : seg.qty;
    out.unit = seg.unit;
    return out;
  }

  // An expiry typed or said on its own: "Mar 2028", "march 28", "3/28", "03 2028", "2028-03" -> "2028-03", or "".
  function parseExpiry(text) {
    const s = String(text || '').trim();
    const iso = /^(\d{4})-(\d{1,2})$/.exec(s);
    if (iso && +iso[2] >= 1 && +iso[2] <= 12) return `${iso[1]}-${iso[2].padStart(2, '0')}`;
    let out = '';
    ('expiry ' + latin(s)).replace(EXPIRY_RE, (all, mon, yr) => {
      const m = monthNumber(mon);
      if (m && !out) out = `${yr.length === 2 ? 2000 + +yr : +yr}-${String(m).padStart(2, '0')}`;
      return all;
    });
    return out;
  }

  const ROW_ORDINALS = { pehli: 1, pahli: 1, pehla: 1, first: 1, doosri: 2, dusri: 2, doosra: 2, second: 2, teesri: 3, tisri: 3,
    teesra: 3, third: 3, chauthi: 4, chautha: 4, fourth: 4, paanchvi: 5, panchvi: 5, paanchvin: 5, fifth: 5, chhathi: 6, chhati: 6,
    sixth: 6, saatvi: 7, satvi: 7, seventh: 7, aathvi: 8, athvi: 8, eighth: 8, nauvi: 9, ninth: 9, dasvi: 10, tenth: 10 };
  const QTY_FIELD_RE = /\b(?:qty|quantity|kwantiti|kwantity|matra|maatra|ginti|sankhya|nag)\b\s*(?:ko\s+)?(.+)$/;
  const EDIT_VERB_RE = /\s+(?:karo|kar\s+do|kar\s+dijiye|kijiye|kardo|badlo|badal\s+do|change\s+karo|change\s+kar\s+do|set\s+karo|likho|likh\s+do|rakho|rakh\s+do)$/;

  // Commands on the Sheet screen: { type: "removeLast" } | { type: "export" } | { type: "addToStock" } | { type: "newSheet" }
  // | { type: "edit", row: 3 | null (null = the last row), fields: { qty?, expiry?, mrp?, rate?, batch?, company? } } | null.
  function detectSheetCommand(text) {
    const raw = latin(text).toLowerCase().replace(/[,.;!?]/g, ' ').replace(/\s+/g, ' ').trim();
    const t = normalize(text).replace(/[,.;]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!t) return null;
    if (/^(?:pichli|pichhli|pichla|pichhla|last|aakhri|akhri|aakhiri)\s+(?:row|line|item|entry|wali\s+row)\s+(?:hatao|hata\s+do|hata\s+dijiye|delete(?:\s+karo)?|remove(?:\s+karo)?|mitao|mita\s+do|kaato|kato|kaat\s+do)$/.test(t) ||
        /^(?:delete|remove)\s+(?:the\s+)?last\s+(?:row|line)$/.test(t)) return { type: 'removeLast' };
    if (/^(?:sheet\s+(?:save|seve)\s+(?:karo|kar\s+do|kijiye)|excel\s+(?:banao|bana\s+do|banaiye|bana\s+dijiye|download(?:\s+karo)?|bhejo|nikalo)|download\s+(?:karo|excel|kar\s+do)|(?:save|download)\s+(?:the\s+)?(?:sheet|excel))$/.test(t)) return { type: 'export' };
    if (/\bstock\s+(?:mein|me|main|men)\s+(?:daal|dal|daalo|dalo|add|jodo|jod)\s*(?:do|dijiye|karo|kar\s+do|de|dena)?$/.test(t) ||
        /^(?:add\s+(?:it\s+|all\s+|sheet\s+)?to\s+stock|stock\s+in\s+(?:karo|kar\s+do))$/.test(t)) return { type: 'addToStock' };
    if (/^(?:naya|nayi|nai|new)\s+(?:sheet|shit|seet|shiit)(?:\s+(?:banao|shuru\s+karo|kholo))?$/.test(t)) return { type: 'newSheet' };

    // Edits end with "karo" ("expiry April 2028 karo", "teesri row ki quantity tees karo") or name a row ("row 3 qty 30").
    let body = raw;
    const hasVerb = EDIT_VERB_RE.test(body);
    body = body.replace(EDIT_VERB_RE, '');
    let row = null;
    const byNumber = /^(?:row|line|entry|number|no|nambar)\s*(\d{1,3})\s*(?:ki|ka|ke|mein|me|wali)?\s+/.exec(body);
    const byOrdinal = /^([a-z]+)\s+(?:row|line|entry)\s*(?:ki|ka|ke|mein|me|wali)?\s+/.exec(body);
    if (byNumber) { row = +byNumber[1]; body = body.slice(byNumber[0].length); }
    else if (byOrdinal && ROW_ORDINALS[byOrdinal[1]]) { row = ROW_ORDINALS[byOrdinal[1]]; body = body.slice(byOrdinal[0].length); }
    if (!hasVerb && row === null) return null;
    const fields = {};
    const q = QTY_FIELD_RE.exec(body);
    if (q) { const n = readNumber(q[1]); if (n > 0) fields.qty = n; body = body.slice(0, q.index); }
    const r = parseSheetRow(body);
    ['expiry', 'mrp', 'rate', 'batch', 'company'].forEach(k => { if (r[k]) fields[k] = r[k]; });
    if (fields.company) fields.maker = r.maker;
    if (!Object.keys(fields).length) return null;
    return { type: 'edit', row, fields };
  }

  /* ---------------------------------------------------------------- *
   * Voice commands: one table, one router
   * ---------------------------------------------------------------- */

  // Every whole-utterance command, in Hinglish / English / Hindi (Devanagari is transliterated first).
  // Matched by sound, so small recognition errors still work ("bil banao", "prent karo", "watsapp bhejo").
  // group: how the help sheet groups them. destructive: asks "Pakka? Haan bolo" first. global: works on
  // every screen, also while a question is open, a check is running or the Sheet tab is shown.
  const VOICE_COMMANDS = [
    { action: 'total', group: 'sale', say: ['kitna hua', 'kitna hua total', 'total kitna', 'total kitna hua', 'total batao', 'kitne hue', 'kitna bana', 'how much', 'total', 'कितना हुआ'] },
    { action: 'bill', group: 'sale', say: ['bill banao', 'bill bana do', 'bill do', 'bill chahiye', 'bill dijiye', 'make bill', 'make the bill', 'बिल बनाओ', 'बिल दो'] },
    { action: 'save', group: 'sale', say: ['save karo', 'save kar do', 'save', 'haan', 'han', 'haa', 'haan ji', 'ho gaya', 'hogaya', 'theek hai', 'हाँ', 'हो गया'] },
    { action: 'next', group: 'sale', say: ['agla customer', 'agle customer', 'agla', 'next', 'next customer', 'अगला ग्राहक'] },
    { action: 'undo', group: 'sale', say: ['undo', 'galat', 'galat hai', 'wapas karo', 'wapas', 'galti', 'वापस करो', 'गलत'] },
    { action: 'newBill', group: 'sale', destructive: true, say: ['naya bill', 'new bill', 'sab hatao', 'sab hata do', 'clear', 'cancel', 'radd karo', 'bill radd karo', 'नया बिल', 'सब हटाओ'] },
    { action: 'print', group: 'share', say: ['print karo', 'print nikalo', 'print kar do', 'print', 'printout nikalo', 'print kijiye', 'प्रिंट करो'] },
    { action: 'whatsapp', group: 'share', say: ['whatsapp bhejo', 'whatsapp karo', 'whatsapp par bhejo', 'whatsapp kar do', 'share karo', 'whatsapp', 'व्हाट्सएप भेजो'] },
    { action: 'expiryShare', group: 'share', global: true, say: ['expiry report whatsapp karo', 'expiry report bhejo', 'expiry whatsapp karo', 'expiry report share karo'] },
    { action: 'expiry', group: 'stock', global: true, say: ['expiry batao', 'kya expire ho raha hai', 'expiry dikhao', 'expiry alert', 'alerts dikhao', 'alert dikhao', 'एक्सपायरी बताओ'] },
    { action: 'today', group: 'stock', global: true, say: ['aaj ka hisaab', 'aaj ka hisab', 'aaj ki sale', 'aaj ki bikri', 'today summary', 'today sales', 'आज का हिसाब'] },
    { action: 'check', group: 'stock', global: true, say: ['parchi check', 'parchi check karo', 'parchi dekho', 'stock check karo', 'kya kya hai', 'पर्ची चेक'] },
    { action: 'camera', group: 'camera', global: true, say: ['photo lo', 'photo khicho', 'scan karo', 'snap', 'parchi scan karo', 'band karo', 'camera kholo'] },
    { action: 'reset', group: 'screens', global: true, destructive: true, say: ['reset', 'reset karo', 'demo data reset karo', 'data reset karo'] },
    { action: 'tab', view: 'bill', group: 'screens', global: true, say: ['bill tab', 'bill kholo', 'total kholo', 'kitna hua kholo', 'counter kholo', 'बिल खोलो'] },
    { action: 'tab', view: 'stock', group: 'screens', global: true, say: ['stock kholo', 'stock tab', 'stock dikhao', 'स्टॉक खोलो'] },
    { action: 'tab', view: 'today', group: 'screens', global: true, say: ['aaj kholo', 'today kholo', 'aaj tab', 'today tab', 'आज खोलो'] },
    { action: 'tab', view: 'sheet', group: 'screens', global: true, say: ['sheet kholo', 'sheet tab', 'शीट खोलो'] },
    { action: 'tab', view: 'settings', group: 'screens', global: true, say: ['settings kholo', 'setting kholo', 'settings', 'सेटिंग्स खोलो'] },
    { action: 'mode', mode: 'silent', group: 'voice', global: true, say: ['chup raho', 'silent', 'silent mode', 'awaaz band'] },
    { action: 'mode', mode: 'discreet', group: 'voice', global: true, say: ['dheere bolo', 'discreet', 'discreet mode', 'private mode'] },
    { action: 'mode', mode: 'normal', group: 'voice', global: true, say: ['bolna shuru karo', 'normal', 'normal mode', 'awaaz chalu'] },
    { action: 'help', group: 'help', global: true, say: ['kya kya bol sakte hain', 'kya kya bol sakte hai', 'help', 'madad', 'commands', 'kya bolun', 'मदद'] }
  ].map(c => Object.assign({}, c, { keys: c.say.map(x => phon(normalize(x))) }));

  // Commands with something to fill in. They are recognised only when nothing else is said;
  // mixed into an order ("Sharma ji ke liye Dolo do") the order handles them (customer + Dolo).
  const ARG_COMMANDS = [
    { action: 'customer', group: 'people', example: 'Sharma ji ke liye' },
    { action: 'doctor', group: 'people', example: 'Dr Mehta ki parchi' },
    { action: 'payment', group: 'people', example: 'UPI se' },
    { action: 'discount', group: 'people', example: '10 percent discount' },
    { action: 'stockQuery', group: 'stock', example: 'Dolo 650 kitna bacha hai' },
    { action: 'stockIn', group: 'stock', example: 'Stock aaya: Telma 40 bees patte' }
  ];
  const ROUTE_FILLERS = new Set(['please', 'plz', 'ji', 'bhai', 'bhaiya', 'zara', 'jara', 'ab', 'abhi', 'jaldi', 'ok']);

  // The command a whole utterance asks for: { action, view?, mode?, global, destructive, score, ...args } or null.
  // Orders are never commands: the whole utterance has to sound like one command phrase, and an
  // order with a customer / doctor / payment / discount in it is left to the order.
  function routeCommand(text) {
    const words = normalize(text).replace(/[,.;!?]/g, ' ').split(' ').filter(w => w && !ROUTE_FILLERS.has(w));
    if (!words.length) return null;
    const key = phon(words.join(' '));
    let best = null, bestScore = 0;
    for (const c of VOICE_COMMANDS) {
      for (const k of c.keys) {
        // Plain edit distance (no "starts with" bonus): brands like "Normalip" or "Kansel-B" must not
        // pass for "normal" or "cancel".
        const score = k === key ? 1 : (k.length >= 6 && key.length >= 6 && k[0] === key[0]
          ? 1 - levenshtein(key, k) / Math.max(key.length, k.length) : 0);
        if (score > bestScore) { best = c; bestScore = score; }
      }
    }
    if (best && bestScore >= 0.87) {
      const out = { action: best.action, global: !!best.global, destructive: !!best.destructive, score: Math.round(bestScore * 100) / 100 };
      if (best.view) out.view = best.view;
      if (best.mode) out.mode = best.mode;
      return out;
    }
    // Only a customer / doctor / payment / discount said on its own.
    const only = (found, rest) => found && !parse(rest).length && !detectDiscount(rest) && !detectPayment(rest) && !detectDoctor(rest);
    const pay = detectPayment(text);
    if (only(pay, pay && pay.rest)) return { action: 'payment', mode: pay.mode, global: false, destructive: false, score: 1 };
    const disc = detectDiscount(text);
    if (only(disc, disc && disc.rest)) return { action: 'discount', type: disc.type, value: disc.value, global: false, destructive: false, score: 1 };
    const doc = detectDoctor(text);
    if (only(doc, doc && doc.rest)) return { action: 'doctor', name: doc.name, global: false, destructive: false, score: 1 };
    const cust = detectCustomer(text);
    if (only(cust, cust && cust.rest)) return { action: 'customer', name: cust.name, global: false, destructive: false, score: 1 };
    const q = detectQuery(text);
    if (q && q.type === 'stock') return { action: 'stockQuery', name: q.name, strength: q.strength, global: false, destructive: false, score: 1 };
    if (detectStockIn(text)) return { action: 'stockIn', global: false, destructive: false, score: 1 };
    return null;
  }

  // The help sheet: every command, grouped, with an example to say (or tap).
  const HELP_GROUPS = ['sale', 'people', 'share', 'stock', 'screens', 'voice', 'camera', 'help'];
  function helpGroups() {
    const items = VOICE_COMMANDS.map(c => ({ action: c.action, view: c.view, mode: c.mode, group: c.group, example: c.say[0], also: c.say.slice(1, 3) }))
      .concat(ARG_COMMANDS.map(c => ({ action: c.action, group: c.group, example: c.example, also: [] })));
    return HELP_GROUPS.map(group => ({ group, items: items.filter(x => x.group === group) })).filter(g => g.items.length);
  }

  // "Pakka? Haan bolo": a destructive command waits up to 10 s for "haan"; anything else cancels it.
  const YES_WORDS = new Set(['haan', 'han', 'haa', 'ha', 'haan ji', 'ji haan', 'yes', 'pakka', 'haan pakka', 'ok', 'okay', 'theek hai', 'thik hai']);
  function createConfirm(opts) {
    const now = (opts && opts.now) || (() => Date.now());
    const ms = (opts && opts.ms) || 10000;
    let waiting = null;
    return {
      ask(command) { waiting = { command, at: now() }; },
      // The command still waiting (null when none, or after 10 s).
      pending() { return waiting && now() - waiting.at <= ms ? waiting.command : null; },
      // { result: "yes" | "no" | "expired", command } or null when nothing was waiting.
      answer(text) {
        if (!waiting) return null;
        const { command, at } = waiting;
        waiting = null;
        if (now() - at > ms) return { result: 'expired', command };
        const said = normalize(text).replace(/[,.;!?]/g, ' ').replace(/\s+/g, ' ').trim();
        return { result: YES_WORDS.has(said) ? 'yes' : 'no', command };
      },
      cancel() { waiting = null; }
    };
  }

  // WhatsApp: open the link in this tab (location.assign); when that is not possible (installed app,
  // blocked) the app shows a big "Send on WhatsApp" button instead. Returns "opened" or "button".
  function shareLink(url, env) {
    if (!url || (env && env.standalone)) return 'button';
    try { env.assign(url); return 'opened'; } catch (e) { return 'button'; }
  }

  return { normalize, split, readSegment, parse, detectCommand, decide, pickOption, readNumber, transliterate,
    detectVoiceMode, detectCheck, planCheckToBill, detectCounter, parseSheetRow, parseExpiry, detectSheetCommand,
    phon, similarity, matchSaltName, isSaltName, detectCustomer, detectRepeat, detectQuery, detectStockIn, detectNewItem,
    readDosage, detectDoseFor, detectDiscount, detectPayment, detectDoctor, matchCompany,
    routeCommand, helpGroups, createConfirm, shareLink, VOICE_COMMANDS, ARG_COMMANDS };
});
