/*
 * parser/shop.js — customers and repeat orders, stock-in and new items, questions about the shop.
 */
import { COMPANY_ASK_WORDS, COMPANY_QUERY_WORDS, findCompany } from './fuzzy.js';
import { readSegment, split } from './order.js';
import { FILLER_WORDS, NUMBER_VALUES, NUMBER_WORDS, ORDINALS, SPLIT_WORDS, UNIT_WORDS, hasDevanagari, isDigits, isNameWord, normalize, transliterate } from './text.js';

/* ---------------------------------------------------------------- *
 * Customers, repeat orders and shop questions
 * ---------------------------------------------------------------- */

// Words that can never be part of a customer's name: ailments ("bukhar ke liye" = for fever),
// order words and question words.
export const NOT_A_NAME = new Set([
  'bukhar', 'bukhaar', 'dard', 'sar', 'sir', 'pet', 'khansi', 'khasi', 'sardi', 'jukam', 'zukam', 'ulti', 'dast',
  'acidity', 'gas', 'bp', 'sugar', 'allergy', 'infection', 'fever', 'cold', 'cough', 'pain', 'headache',
  'bachcha', 'bachche', 'baccha', 'bacche', 'baby', 'customer', 'grahak', 'bill', 'bil', 'dawai', 'dawa', 'order',
  'pichla', 'pichhla', 'pichli', 'last', 'previous', 'repeat', 'dobara', 'wahi', 'wala', 'wali', 'wale',
  'aaj', 'aj', 'kya', 'kaun', 'kaunsi', 'konsi', 'kaunsa', 'kitna', 'kitni', 'kitne', 'mera', 'meri', 'mere',
  'iske', 'uske', 'inke', 'unke', 'ye', 'yeh', 'woh', 'vo', 'ji', 'liye', 'lie', 'ka', 'ki', 'ke', 'for',
  'ne', 'likha', 'likhi', 'likhe', 'parchi', 'parcha', 'prescription', 'sahab', 'saheb', 'doctor', 'dr', 'daktar', 'doktar'
]);

// True for a word that could be (part of) a person's name.
export function isNameCandidate(w) {
  return /^[a-z][a-z.']*$/.test(w) && !NOT_A_NAME.has(w) && NUMBER_VALUES[w] === undefined &&
    !(w in UNIT_WORDS) && !FILLER_WORDS.has(w) && !SPLIT_WORDS.has(w) && !(w in ORDINALS);
}

// "sharma ji" -> "Sharma ji", "ramesh" -> "Ramesh"
export function titleName(words) {
  return words.map(w => (w === 'ji' ? 'ji' : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');
}

// Words of a text in two forms: as said (for the rest of the order) and cleaned (for matching).
export function wordForms(text) {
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
export function nameBefore(clean, end, from) {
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
export function detectCustomer(text) {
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
export function detectRepeat(text) {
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
export const STOCKIN_SRC = '\\b(?:(?:stock|stok|maal|mal)\\s+(?:aaya|aya|aa\\s*gaya|a\\s*gaya|agaya|aayi|ayi|aaye|aye)' +
  '|(?:stock|stok)\\s+add|add\\s+(?:stock|stok)|purchase|naya\\s+(?:stock|stok|maal|mal))\\b';
// "naya item", "new medicine", "nayi dawai", "new product"
export const NEWITEM_SRC = '\\b(?:naya|nayi|nai|new)\\s+(?:item|aitem|aaitem|medicine|dawai|dawa|product)\\b';

// Month words -> 1..12, by how they start (English, Hinglish, and Hindi after transliteration).
export const MONTHS = [[/^jan/, 1], [/^(feb|far|fer)/, 2], [/^mar/, 3], [/^(apr|apa|epr|aip)/, 4], [/^(may|mai|mei|mey)$/, 5],
  [/^(jun|joo?n)/, 6], [/^jul/, 7], [/^(aug|aga|ogas)/, 8], [/^(sep|sit|set)/, 9], [/^(oct|okt|akt)/, 10],
  [/^(nov|nav)/, 11], [/^(dec|dis|dic)/, 12]];

// "march" / "3" / "03" -> 3, or null.
export function monthNumber(w) {
  if (/^\d{1,2}$/.test(w)) { const n = +w; return n >= 1 && n <= 12 ? n : null; }
  const word = w.toLowerCase();
  if (word.length < 3) return null;
  const hit = MONTHS.find(([re]) => re.test(word));
  return hit ? hit[1] : null;
}

// Patterns for the extra details of a purchase line.
export const EXPIRY_RE = /\b(?:expiry|expiri|expire|expires|exp|ekspa[a-z]*|ekspi[a-z]*)\b(?:\s*date)?\s*[:\-]?\s*([a-z]+|\d{1,2})[\s/\-.]*(\d{4}|\d{2})\b/gi;
export const PRICE_RE = /(?:\bmrp\b|\brate\b|₹|\brs\b\.?)\s*[:\-]?\s*(\d+(?:\.\d+)?)/gi;
export const BATCH_RE = /\b(?:batch|baich|baech)(?:\s*(?:number|no\.?|num|nambar|nmbr))?\s*[:#\-]?\s*([a-z0-9][a-z0-9\-\/]*)/gi;

// Placeholder words that survive normalize(): "qzqaqzq", "qzqbqzq", ...
export const placeholder = i => 'qzq' + String.fromCharCode(97 + (i % 26)).repeat(1 + Math.floor(i / 26)) + 'qzq';
export const PLACEHOLDER_RE = /^qzq([a-z]+)qzq$/;
export const placeholderIndex = letters => (letters.length - 1) * 26 + (letters.charCodeAt(0) - 97);

// Take "expiry March 2028", "MRP 185" and "batch T234" out of the text and put placeholders
// in their place, so the medicine words around them can still be read normally.
export function markDetails(text) {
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
export function applyDetails(line, list) {
  list.forEach(d => Object.assign(line, d));
  return line;
}

// Text in Latin letters (Devanagari is transliterated), case kept for Latin input.
export function latin(text) {
  const t = String(text == null ? '' : text);
  return hasDevanagari(t) ? transliterate(t) : t;
}

// "Stock aaya: Telma 40 bees patte, batch T234, expiry March 2028, Dolo 650 pachaas patte"
// -> { lines: [{ spokenName: "telma", strength: "40", qty: 20, unit: "pack", batch: "T234", expiry: "2028-03" }, ...] }
// A detail said after an item belongs to that item. Returns null when this is not a stock-in.
export function detectStockIn(text) {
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
export const FORM_WORDS = {
  tablet: 'tablet', tablets: 'tablet', tab: 'tablet', tabs: 'tablet', goli: 'tablet',
  capsule: 'capsule', capsules: 'capsule', cap: 'capsule', caps: 'capsule',
  syrup: 'syrup', suspension: 'syrup', injection: 'injection', inj: 'injection',
  cream: 'cream', ointment: 'cream', gel: 'gel', drops: 'drops', drop: 'drops', inhaler: 'inhaler',
  spray: 'spray', powder: 'powder', lotion: 'lotion', solution: 'solution'
};
// Words that count what is inside one pack ("100 pellets", "10 tablet ka patta", "60 ml").
export const COUNT_WORDS = new Set(['tablet', 'tablets', 'tab', 'tabs', 'goli', 'goliyan', 'capsule', 'capsules', 'cap', 'caps',
  'pellet', 'pellets', 'ml', 'gm', 'g', 'sachets']);
// Pack words -> the pack name stored with the item.
export const PACK_NAMES = {
  patta: 'strip', patte: 'strip', patti: 'strip', pattey: 'strip', pata: 'strip', strip: 'strip', strips: 'strip',
  dabba: 'box', dabbe: 'box', dibba: 'box', dibbe: 'box', box: 'box', boxes: 'box',
  bottle: 'bottle', bottles: 'bottle', botal: 'bottle', tube: 'tube', tubes: 'tube',
  sachet: 'sachet', sachets: 'sachet', pack: 'pack', packs: 'pack', packet: 'pack', packets: 'pack'
};

// A number said as digits or a number word ("das", "pachaas"), or null.
export function anyNumber(w) {
  if (isDigits(w)) return parseFloat(w);
  if (w in NUMBER_WORDS) return NUMBER_WORDS[w];
  return NUMBER_VALUES[w] !== undefined && NUMBER_VALUES[w] < 100 ? NUMBER_VALUES[w] : null;
}

// "Naya item: Sugar Free Gold, 100 pellets, MRP 185, das dabbe"
// -> { brand: "Sugar Free Gold", strength: "", form: "other", packSize: 100, pack: "box", price: 185, stock: 10, ... }
// "new medicine Xyz 500 tablet, 10 tablet ka patta, MRP 85, 20 patte"
// -> { brand: "Xyz", strength: "500", form: "tablet", packSize: 10, pack: "strip", price: 85, stock: 20 }
// Returns null when this is not about a new item.
export function detectNewItem(text) {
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
export function detectQuery(text) {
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
