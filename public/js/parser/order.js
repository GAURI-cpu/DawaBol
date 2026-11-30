/*
 * parser/order.js — one order sentence -> segments: split(), readSegment(), parse(), dosage, discount /
 * payment / doctor words, detectCommand(), decide() on /api/match results, pickOption().
 */
import { findCompany } from './fuzzy.js';
import { anyNumber, isNameCandidate, latin, titleName, wordForms } from './shop.js';
import { COMMANDS, FILLER_WORDS, NUMBER_VALUES, NUMBER_WORDS, ORDER_NOISE, ORDINALS, SPLIT_WORDS, UNIT_WORDS, isDigits, isNameWord, isOrderNameWord, normalize } from './text.js';

/* ---------------------------------------------------------------- *
 * 2. split
 * ---------------------------------------------------------------- */

// A strength said after the quantity: "dolo do patte 650", "dolo do patte chhe sau pachaas" (already "650").
const isStrengthNumber = w => /^\d{2,4}(\.\d+)?$/.test(w) && parseFloat(w) >= 10;
// A segment's strength: a number that is not a quantity before a unit ("5 goli") or a leading count ("2 dolo").
function hasStrength(words) {
  return words.some((w, i) => isDigits(w) && !(words[i + 1] in UNIT_WORDS) && !(i === 0 && parseFloat(w) <= 50 && isNameWord(words[1])));
}
// Name + quantity word: the item is complete, so a new medicine-like word starts the next one.
const isQtyWord = w => w in NUMBER_WORDS;
const isComplete = words => words.some(isOrderNameWord) && words.some(isQtyWord);

// Break an order into pieces, one per medicine, in the order they were said: [{ words, named }].
// Splits on , ; . and words like "aur"; right after a unit word ("dolo 650 do patta pan d ek strip");
// and in run-on speech when a new medicine-like word starts after a complete item (name + quantity):
// "dolo do patte 650 pan d ek azee teen" -> dolo do patte 650 | pan d ek | azee teen.
// A strength said after the unit ("dolo do patte 650") goes back to its medicine. A piece with no name
// ("do patte") joins the next piece ("do patte dolo 650"); one left over at the end has named: false.
export function splitPieces(text) {
  const words = normalize(text).split(' ').filter(Boolean);
  const pieces = [];
  let cur = [];
  const close = byUnit => { if (cur.length) pieces.push({ words: cur, byUnit }); cur = []; };
  words.forEach((w, k) => {
    if (w === ',' || w === ';' || w === '.' || SPLIT_WORDS.has(w)) { close(false); return; }
    // (Never inside a dosage: "din mein teen baar khane ke baad" is one phrase.)
    if (cur.length && isComplete(cur) && isOrderNameWord(w) && !isDoseCue(words, k) && !findCompanyAt(words, k) &&
        !cur.some((x, j) => isDoseCue(cur, j))) {
      // "do dolo teen crocin": a second quantity word right before the new name belongs to it.
      const moved = cur.filter(isQtyWord).length >= 2 && isQtyWord(cur[cur.length - 1]) ? [cur.pop()] : [];
      close(false);
      cur = moved;
    }
    cur.push(w);
    if (w in UNIT_WORDS) close(true);
  });
  close(false);

  // "dolo do patte | 650 pan d ek": the strength said after the unit belongs to the medicine before it,
  // when that one has no strength yet and the number is not itself a quantity ("... | 10 goli").
  for (let i = 1; i < pieces.length; i++) {
    const prev = pieces[i - 1], piece = pieces[i];
    if (!prev.byUnit || !prev.words.some(isOrderNameWord) || hasStrength(prev.words)) continue;
    if (isStrengthNumber(piece.words[0]) && !(piece.words[1] in UNIT_WORDS)) prev.words.push(piece.words.shift());
  }

  const out = [];
  let carry = [];
  for (const piece of pieces) {
    if (!piece.words.length) continue;
    const joined = carry.concat(piece.words);
    if (joined.some(isNameWord)) { out.push({ words: joined, named: true }); carry = []; }
    else carry = joined;
  }
  if (carry.length) out.push({ words: carry, named: false });
  return out;
}

// Is a company name ("Cipla wala") starting at words[k]? It is part of the item before it.
function findCompanyAt(words, k) {
  const found = findCompany(words.slice(k, k + 4), 'order');
  return !!found && found.start === 0;
}

// The medicines' word lists only (pieces with a name), as before.
export function split(text) {
  return splitPieces(text).filter(p => p.named).map(p => p.words);
}

/* ---------------------------------------------------------------- *
 * 3. readSegment
 * ---------------------------------------------------------------- */

// Read one medicine's words into { spokenName, strength, qty, unit, qtyMissing, raw }.
// Accepts a list of words (from split) or a plain string.
export function readSegment(tokens) {
  const all = Array.isArray(tokens) ? tokens : normalize(tokens).split(' ').filter(Boolean);
  // "Azithromycin 500 Cipla wala": the company is not part of the medicine's name.
  const found = findCompany(all, 'order');
  const kept = found ? all.slice(0, found.start).concat(all.slice(found.end)) : all;
  // "of" is a filler ("strip of Dolo") except right after a name and before its strength ("Afixim OF 200").
  const nameOf = (w, k) => w === 'of' && k > 0 && isNameWord(kept[k - 1]) &&
    (k + 1 >= kept.length || isDigits(kept[k + 1]) || kept[k + 1] in NUMBER_WORDS || kept[k + 1] in UNIT_WORDS);
  const words = kept.filter((w, k) => (nameOf(w, k) || !FILLER_WORDS.has(w)) && w !== ',' && w !== ';' && w !== '.');
  let qty = null, strength = '', unit = null, unitWord = '';
  const name = [];

  words.forEach((w, i) => {
    const next = words[i + 1];
    if (w in UNIT_WORDS) {
      if (!unit) { unit = UNIT_WORDS[w]; unitWord = w; }
    } else if (w in NUMBER_WORDS) {
      if (qty === null) qty = NUMBER_WORDS[w];               // first number word is the quantity
    } else if (NUMBER_VALUES[w] !== undefined) {
      if (qty === null) qty = NUMBER_VALUES[w];              // "tees": a number, never part of the name
    } else if (ORDER_NOISE.has(w)) {
      // "sir", "jaldi", "bhi": not part of the name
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

  // "Pan-D strip", "Ascoril bottle": a pack unit said with no number is one of it.
  const onePack = qty === null && unit === 'pack' && name.length > 0;
  const seg = {
    spokenName: name.join(' '),
    strength,
    qty: qty === null ? 1 : qty,
    unit: unit || 'pack',
    qtyMissing: qty === null && !onePack,
    raw: all.join(' ')
  };
  if (unitWord) seg.unitWord = unitWord;
  // "Keroxine injection", "Ascoril syrup": the kind of medicine said with the name.
  const formWord = name.find(w => FORM_WORDS.has(w));
  if (formWord) seg.formWord = formWord;
  if (found) { seg.company = found.company.name; seg.maker = found.company.maker; }
  return seg;
}

// Split an order and read every medicine in it. A dosage said after an item
// ("Dolo 650 do patta, din mein teen baar khane ke baad paanch din") is attached to that item
// as seg.dosage and never becomes a bill line of its own.
export function parse(text) {
  return parseOrder(text).filter(seg => !seg.needName);
}

// Fewer letters than this in the spoken name is "almost nothing": never matched.
export const MIN_NAME_LETTERS = 3;

// Like parse(), but a medicine whose name part is empty, shorter than 3 letters, or only number / unit /
// filler words ("do patte", "teen strip", "ek") is kept as { needName: true, qty, unit, raw }: it is never
// matched, and the app asks "Kaunsi dawai? (quantity: 2 patte)" keeping the quantity for the answer.
export function parseOrder(text) {
  const out = [];
  for (const piece of splitPieces(markDosePattern(latin(text)))) {
    const [orderPart, dosePart] = splitDosage(piece.words);
    if (!orderPart.some(isNameWord)) {                  // only a dosage: it belongs to the item before
      if (dosePart.length && out.length) addDose(out[out.length - 1], dosePart);
      else if (orderPart.some(w => isDigits(w) || NUMBER_VALUES[w] !== undefined || w === 'aadha' || w === 'adha' || w === 'half')) {
        const q = nameless(orderPart);                  // "do patte": a quantity with no medicine
        const prev = out[out.length - 1];
        // "Dolo 650, do patte": after a pause, the quantity of the medicine just said (it had none).
        if (prev && !prev.needName && prev.qtyMissing && !q.qtyMissing) Object.assign(prev, { qty: q.qty, unit: q.unit, qtyMissing: false });
        else out.push(q);
      }
      continue;
    }
    const seg = readSegment(orderPart);
    if (dosePart.length) addDose(seg, dosePart);
    const letters = seg.spokenName.replace(/[^a-z]/g, '').length;
    if (!seg.company && letters < MIN_NAME_LETTERS) {
      if (!seg.qtyMissing || seg.spokenName || seg.strength) out.push(Object.assign(seg, { needName: true, spokenName: '' }));
      continue;
    }
    out.push(seg);
  }
  return out;
}

// A quantity said with no medicine ("do patte", "teen strip").
function nameless(words) {
  const seg = readSegment(words);
  return Object.assign(seg, { needName: true, spokenName: '' });
}

/* ---------------------------------------------------------------- *
 * Dosage: "din mein teen baar khane ke baad paanch din", "subah khali pet", "1-0-1"
 * Only what the chemist says is recorded — nothing is ever suggested.
 * ---------------------------------------------------------------- */

// Times of day -> slot on the slip (Devanagari comes in as subah / dopahar / sham / rat).
export const DOSE_TIMES = {
  subah: 'morning', subha: 'morning', savere: 'morning', sawere: 'morning', morning: 'morning',
  dopahar: 'afternoon', dopehar: 'afternoon', dupahar: 'afternoon', afternoon: 'afternoon', noon: 'afternoon',
  shaam: 'night', sham: 'night', evening: 'night', raat: 'night', rat: 'night', night: 'night'
};
export const DAY_WORDS = ['din'];
export const WEEK_WORDS = ['hafta', 'hafte', 'haphta', 'haphte', 'week', 'weeks'];
export const MONTH_WORDS = ['mahina', 'mahine', 'mahinon', 'month', 'months'];
export const FOOD_WORDS = ['khane', 'khana', 'khaane', 'khaana', 'food', 'meal', 'meals', 'bhojan'];
export const IN_WORDS = ['mein', 'me', 'men', 'main'];
export const DOSE_FILLERS = ['ko', 'ke', 'ki', 'ka', 'se', 'me', 'mein', 'men', 'main', 'har', 'roz', 'rozana', 'roj', 'daily'];

// "1-0-1" -> a placeholder word ("qzdbabqzd") so normalize() does not break it into three numbers.
export const DOSE_PATTERN_RE = /^qzd([a-k])([a-k])([a-k])qzd$/;
export function markDosePattern(text) {
  return String(text).replace(/\b(\d)\s*-\s*(\d)\s*-\s*(\d)\b/g, (all, a, b, c) =>
    ' qzd' + [a, b, c].map(d => String.fromCharCode(97 + +d)).join('') + 'qzd ');
}

// Is the word at position i where a dosage starts?
export function isDoseCue(tokens, i) {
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
export function splitDosage(tokens) {
  const i = tokens.findIndex((w, k) => isDoseCue(tokens, k));
  if (i < 0) return [tokens, []];
  let start = i;
  const w = tokens[i];
  if ((DAY_WORDS.includes(w) || WEEK_WORDS.includes(w) || MONTH_WORDS.includes(w) || w === 'baar' || w === 'bar' || w === 'times') &&
      i > 0 && anyNumber(tokens[i - 1]) !== null) start = i - 1;
  return [tokens.slice(0, start), tokens.slice(start)];
}

// Add dosage words to a segment (more words can come in a later piece: "subah khali pet, das din").
export function addDose(seg, tokens) {
  seg.dosageText = ((seg.dosageText ? seg.dosageText + ' ' : '') + tokens.join(' ')).trim();
  seg.dosage = readDoseWords(seg.dosageText.split(' '));
}

// Read dosage words into { morning, afternoon, night, food, days, note }, or null if there is none.
export function readDoseWords(tokens) {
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
export function readDosage(text) {
  const tokens = normalize(markDosePattern(latin(text))).split(' ').filter(w => w && !/^[,.;]$/.test(w));
  const [, dose] = splitDosage(tokens);
  return dose.length ? readDoseWords(dose) : null;
}

// "Dolo ka dose: din mein do baar" -> { name: "dolo", dosage: {...} } for a line already on the bill.
export function detectDoseFor(text) {
  const m = /^(.+?)\s+(?:ka|ki|ke)\s+(?:dose|doz|doj|khurak|khuraak)\b[\s:,-]*(.*)$/i.exec(latin(text).trim());
  if (!m) return null;
  const dosage = readDosage(m[2]);
  return dosage ? { name: normalize(m[1]), dosage } : null;
}

/* ---------------------------------------------------------------- *
 * Discount, payment mode and doctor said inside an order
 * ---------------------------------------------------------------- */

// A number written as digits or one number word ("das", "bees", "pachchees").
export function wordNumber(w) {
  if (/^\d+(\.\d+)?$/.test(w)) return parseFloat(w);
  return NUMBER_VALUES[w] !== undefined ? NUMBER_VALUES[w] : null;
}

export const PERCENT_RE = /(?:\b(?:discount|chhoot|chhut|chut|off)\s+)?\b(\d+(?:\.\d+)?|[a-z]+)\s*(?:%|\s(?:percent|per\s+cent|pratishat|prtishat|parsent))(?:\s+(?:ka|ki|ke))?(?:\s+(?:discount|chhoot|chhut|chut|off|kam|kar\s+do|kar\s+dijiye|dena|de\s+do))*/i;
export const FLAT_RES = [
  /\b(?:discount|chhoot|chhut|chut)\s+(?:of\s+)?(?:₹\s*|rs\.?\s*)?(\d+(?:\.\d+)?|[a-z]+)(?:\s*(?:rupaye|rupaiye|rupees|rupee|rupay|rs)\b)?(?:\s+(?:ka|ki|kam|kar\s+do|de\s+do|dena))*/i,
  /\b(\d+(?:\.\d+)?|[a-z]+)\s*(?:rupaye|rupaiye|rupees|rupee|rupay|rs)\s+(?:ka\s+|ki\s+)?(?:kam|discount|chhoot|chhut|off)\b(?:\s+(?:kar\s+do|de\s+do|dena))?/i,
  /₹\s*(\d+(?:\.\d+)?)\s+(?:kam|discount|off|chhoot|chhut)\b/i
];

// "10 percent discount", "das percent chhoot", "discount 20 rupaye", "20 rupaye kam"
// -> { type: "percent"|"flat", value, rest } (rest = the text without the discount words), or null.
export function detectDiscount(text) {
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

export const PAYMENT_RES = [
  ['udhaar', /\b(?:udhaar|udhar|udhari|udhaari)\b(?:\s+(?:mein|me|men|pe|par|kar\s+do|likh\s+do|likho|likh\s+dijiye))*|\bkh(?:a|aa)te\s+(?:mein|me|men)(?:\s+likh\s*(?:do|dijiye|lo|dena))?|\bkhata\s+(?:mein|me|men)(?:\s+likh\s*(?:do|dijiye|lo))?/i],
  ['upi', /\b(?:upi|yupiai|gpay|google\s+pay|phonepe|phone\s+pe|paytm|online)\b(?:\s+(?:se|pe|par|payment|kiya|karenge|hai))*/i],
  ['card', /\b(?:card|kard)\b(?:\s+(?:se|pe|par|payment|hai))*/i],
  ['cash', /\b(?:cash|kaish|nakad|nagad|nakd)\b(?:\s+(?:se|mein|me|payment|diya|hai))*/i]
];

// "UPI se", "cash", "card se", "udhaar", "khate mein likh do" -> { mode, rest }, or null.
export function detectPayment(text) {
  const t = latin(text);
  for (const [mode, re] of PAYMENT_RES) {
    const m = re.exec(t);
    if (m) return { mode, rest: (t.slice(0, m.index) + ' ' + t.slice(m.index + m[0].length)).replace(/\s+/g, ' ').replace(/^[\s,;.]+|[\s,;.]+$/g, '') };
  }
  return null;
}

export const DOCTOR_WORDS = ['doctor', 'dr', 'daktar', 'doktar', 'dactor', 'docter', 'doctar'];

// "Doctor Mehta", "Dr Mehta ki parchi", "Mehta doctor ne likha" -> { name: "Dr. Mehta", rest }, or null.
export function detectDoctor(text) {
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
export function detectCommand(text) {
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
//
// Safety first: a medicine is added without a question only when the spoken name itself matched
// well (base >= SURE_MATCH, and score >= SURE_MATCH with the strength). A weaker match, a prefix
// guess ("dol") or a strength that differs comes back as { status: 'choose', unsure: true } with the
// best guess first: the app asks "Dolo 650 — yahi?" and adds it only on "haan" or a tap.
// Candidates are ranked by score + prior (what the shop really sells, from /api/match); the prior
// orders and separates similar names but never makes a weak match sure.
export const MATCH_MIN = 0.62;
export const SURE_MATCH = 0.8;
export const rankOf = c => (c.learned ? 10 : 0) + c.score + (c.prior || 0);
// Options on a "Kaun sa?" card: the best medicine the shop has (inStock, from /api/match) always first, then the
// others the shop has, then the rest; at most 3. The shop's medicine is put in if it was left out but matched.
export function stockFirst(options, list) {
  const items = options.slice();
  const held = (list || []).filter(c => c.inStock && c.score >= MATCH_MIN - 0.02).sort((a, b) => rankOf(b) - rankOf(a))[0];
  if (held && !items.some(it => it.id === held.item.id)) items.unshift(held.item);
  const has = new Set((list || []).filter(c => c.inStock).map(c => c.item.id));
  const sorted = items.filter(it => has.has(it.id)).concat(items.filter(it => !has.has(it.id)));
  if (held) { const k = sorted.findIndex(it => it.id === held.item.id); if (k > 0) sorted.unshift(sorted.splice(k, 1)[0]); }
  return sorted.slice(0, 3);
}

export function decide(candidates, segment) {
  const list = (Array.isArray(candidates) ? candidates : (candidates && candidates.results) || [])
    .slice().sort((a, b) => rankOf(b) - rankOf(a));
  if (!list.length) return { status: 'notfound', options: [] };
  const d = decideRanked(list, segment);
  if (d.options && d.status !== 'ok') d.options = stockFirst(d.options, list);
  return d;
}

// Stage 1 (the shop's own medicines, `local` on /api/match results): one that sounds at least this close is
// the answer ("kerosene" -> the shop's Crocin), unless the catalogue has one that sounds clearly more like it.
export const LOCAL_MIN = 0.55;
const LOCAL_GAP = 0.12;
const baseOf = c => (c.base === undefined ? c.score : c.base);

function decideRanked(list, segment) {
  if (list[0].learned) return { status: 'ok', item: list[0].item };
  // The unit said decides the kind: "strip / goli" -> tablets or capsules, "bottle / syrup" -> liquids,
  // "injection / vial" -> injections. A medicine of another kind is never offered.
  const fits = formFits(segment);
  const fitsOk = c => !fits || fits(c.item);
  list = list.filter(fitsOk);
  if (!list.length) return { status: 'notfound', options: [] };

  const local = decideLocal(list, segment);
  if (local) return local;

  const good = list.filter(c => c.score >= MATCH_MIN);
  if (!good.length) return { status: 'notfound', options: list.slice(0, 3).map(c => c.item) };

  const best = good[0];
  const close = good.filter(c => rankOf(best) - rankOf(c) <= 0.06 + 1e-9);
  const strength = segment && segment.strength ? String(segment.strength) : '';
  const hasStrength = c => strength && String(c.item.strength || '') === strength;
  const sure = c => c.score >= SURE_MATCH && (c.base === undefined ? c.score : c.base) >= SURE_MATCH;
  const unsure = first => ({ status: 'choose', unsure: true,
    options: [first].concat(good.filter(c => c !== first)).slice(0, 3).map(c => c.item) });

  // The chemist said a strength and exactly one good candidate has it: take it, no question.
  if (strength) {
    const same = good.filter(hasStrength);
    if (same.length === 1 && close.includes(same[0])) return sure(same[0]) ? { status: 'ok', item: same[0].item } : unsure(same[0]);
  }

  if (close.length >= 2) {
    // Options that match the spoken strength first, then tablets/capsules, then by rank.
    const oral = c => (c.item.form === 'tablet' || c.item.form === 'capsule' ? 1 : 0);
    const sorted = close.slice().sort((a, b) =>
      (hasStrength(b) ? 1 : 0) - (hasStrength(a) ? 1 : 0) || oral(b) - oral(a) || rankOf(b) - rankOf(a));
    return { status: 'choose', options: sorted.slice(0, 3).map(c => c.item) };
  }
  // "dol": an exact match for a rare brand (Dol 80) that is also the start of one the shop sells or a
  // common counter brand (Dolo 650) — the chemist may have dropped a letter: ask, never pick silently.
  // The same goes for a common brand family ("crocin" is exactly the rare Crocin 1000mg, but starts Crocin Advance).
  const rival = good.find(c => c !== best && c.prefix && ((c.prior || 0) > (best.prior || 0) ||
    ((c.prior || 0) > 0 && (c.prior || 0) >= (best.prior || 0) && !segment?.strength && sameFirstWord(c.item, best.item))));
  if (rival) return { status: 'choose', unsure: true,
    options: [best, rival].concat(good.filter(c => c !== best && c !== rival)).slice(0, 3).map(c => c.item) };
  // The shop's medicine won only on what it sells while another one sounds EXACTLY like what was said
  // ("pandi" is the real Pandi 40mg; the shop stocks Pan-D): ask, with the shop's one first.
  const baseOf = c => (c.base === undefined ? c.score : c.base);
  const exact = good.find(c => c !== best && baseOf(c) >= 0.99 && baseOf(best) < 0.99 && !c.inStock);
  if (exact && sure(best)) return { status: 'choose', unsure: true,
    options: [best, exact].concat(good.filter(c => c !== best && c !== exact)).slice(0, 3).map(c => c.item) };
  return sure(best) ? { status: 'ok', item: best.item } : unsure(best);
}

// Stage 1: the shop's own medicines decide when one sounds close enough and nothing in the catalogue sounds
// clearly more like what was said. null -> use the usual rules over everything.
function decideLocal(list, segment) {
  const locals = list.filter(c => c.local && baseOf(c) >= LOCAL_MIN).sort((a, b) => rankOf(b) - rankOf(a));
  if (!locals.length) return null;
  const top = locals[0];
  const second = locals[1];
  // Strength and variant letters as said, and more than the start of a short name ("dol" for Dolo is a guess).
  const clean = top.score >= baseOf(top) - 0.01 && !(top.prefix && baseOf(top) < 0.8);
  const clear = !second || top.score - second.score >= LOCAL_GAP;
  const rival = list.find(c => !c.local && c.score >= MATCH_MIN &&
    (baseOf(c) > baseOf(top) + 0.05 || (!clean && c.score >= baseOf(c) - 0.01 && baseOf(c) >= baseOf(top) - 0.05)));
  if (rival) return null;
  if (clean && clear) return { status: 'ok', item: top.item };
  const options = locals.slice(0, 3).map(c => c.item);
  return clean ? { status: 'choose', options } : { status: 'choose', unsure: true, options };
}

// The unit said tells the kind of medicine: strips / tablets -> tablet or capsule, bottle -> a liquid, tube -> a cream.
const ORAL_UNITS = new Set(['patta', 'patte', 'patti', 'pattey', 'pata', 'strip', 'strips', 'tablet', 'tablets', 'tab', 'tabs', 'goli', 'goliyan', 'capsule', 'capsules']);
const LIQUID_UNITS = new Set(['bottle', 'bottles', 'botal', 'syrup', 'syrups', 'sirap', 'sirup']);
const TUBE_UNITS = new Set(['tube', 'tubes']);
const INJECTION_UNITS = new Set(['injection', 'injections', 'inj', 'injekshan', 'vial', 'vials', 'ampoule', 'ampoules']);
// An item's kind: its form, or (form unknown / "other") what its pack says ("strip" -> oral).
function kindOf(it) {
  const f = String(it.form || '').toLowerCase();
  if (f === 'tablet' || f === 'capsule') return 'oral';
  if (/syrup|suspension|drops|solution|liquid/.test(f)) return 'liquid';
  if (/cream|gel|ointment|lotion/.test(f)) return 'topical';
  if (/injection|vial|infusion/.test(f)) return 'injection';
  const p = String(it.pack || '').toLowerCase();
  if (/strip|blister|tablet|capsule/.test(p)) return 'oral';
  if (/bottle|syrup/.test(p)) return 'liquid';
  if (/tube/.test(p)) return 'topical';
  if (/vial|ampoule|injection/.test(p)) return 'injection';
  return '';
}
// Kind words said as part of the name ("Ascoril syrup", "Keroxine injection").
const FORM_WORDS = new Set(['syrup', 'syrups', 'sirap', 'sirup', 'injection', 'injections', 'inj', 'injekshan', 'vial', 'vials',
  'ampoule', 'ampoules', 'tablet', 'tablets', 'capsule', 'capsules', 'cream', 'gel', 'ointment']);
function formFits(segment) {
  const kindWant = w => (ORAL_UNITS.has(w) || /^(tablet|tablets|capsule|capsules)$/.test(w) ? 'oral' : LIQUID_UNITS.has(w) ? 'liquid'
    : TUBE_UNITS.has(w) || /^(cream|gel|ointment)$/.test(w) ? 'topical' : INJECTION_UNITS.has(w) ? 'injection' : '');
  const want = (segment && segment.formWord && kindWant(segment.formWord)) || (segment && segment.unitWord && kindWant(segment.unitWord)) || '';
  if (!want) return null;
  return it => { const k = kindOf(it); return !k || k === want; };
}
const firstWord = it => normalize(String(it.brand || it.name || '')).split(' ')[0];
const sameFirstWord = (a, b) => firstWord(a) === firstWord(b);

// decide() for a medicine whose name was spotted by sound (parser/spot.js). A brand heard only roughly
// ("pandey" for Pan-D, score < 1) is added without a question only when the shop itself stocks or sells it
// (tier 0) and the sound was close (>= 0.85); otherwise the best guess is asked first ("Pan-D — yahi?"),
// with what the heard words match themselves (heardCandidates) as the other options.
export function decideSpoken(candidates, segment, heardCandidates) {
  const d = decide(candidates, segment);
  const spot = segment && segment.spot;
  if (!spot || spot.alias || spot.score >= 1 || d.status !== 'ok') return d;
  const list = Array.isArray(candidates) ? candidates : [];
  if (list[0] && list[0].learned) return d;
  // A real brand that sounds exactly like the heard words ("pandi" = Pandi 40mg) makes the spot a guess,
  // even for a medicine the shop stocks.
  const heardExact = (heardCandidates || []).some(c => c.item.id !== d.item.id && !c.inStock &&
    (c.base === undefined ? c.score : c.base) >= 0.99);
  if (spot.tier === 0 && spot.score >= 0.85 && !heardExact) return d;
  const all = list.concat(heardCandidates || []);
  const others = all.filter(c => c.score >= MATCH_MIN && c.item.id !== d.item.id)
    .sort((a, b) => rankOf(b) - rankOf(a)).map(c => c.item);
  const options = [d.item];
  for (const it of others) if (!options.some(o => o.id === it.id)) options.push(it);
  return { status: 'choose', unsure: true, options: stockFirst(options, all) };
}

// Is everything the shop has of this item past its expiry? ("2026-01" is good until the end of January 2026.)
// An item with batches is expired only when no batch with packs left is still good. now: a Date.
export function expiredStock(item, now) {
  if (!item) return false;
  const today = now instanceof Date ? now : new Date();
  const ym = today.getFullYear() * 12 + today.getMonth();
  const past = exp => { const m = /^(\d{4})-(\d{1,2})/.exec(String(exp || '')); return !!m && (+m[1]) * 12 + (+m[2] - 1) < ym; };
  const batches = Array.isArray(item.batches) ? item.batches.filter(b => Number(b.qty) > 0) : [];
  if (batches.length) return batches.every(b => past(b.expiry));
  return past(item.expiry);
}

// How sure one spoken medicine's match is, 0..1 (used to compare readings of the same speech).
export function matchConfidence(candidates, segment) {
  if (!segment || segment.needName) return 0.2;
  if (!segment.spokenName) return segment.company ? 0.5 : 0.2;
  const list = (Array.isArray(candidates) ? candidates : []).slice().sort((a, b) => rankOf(b) - rankOf(a));
  if (!list.length) return 0;
  if (list[0].learned) return 1;
  const d = decide(list, segment);
  const top = Math.min(1, Math.max(...list.map(c => Math.min(c.score, c.base === undefined ? c.score : c.base + 0.15))));
  const conf = d.status === 'ok' ? top : d.status === 'choose' ? top * (d.unsure ? 0.8 : 0.9) : top * 0.5;
  // A quantity heard and a medicine the shop sells make a reading more plausible.
  return conf + (segment.qtyMissing ? 0 : 0.06) + 0.5 * (list[0].prior || 0);
}

/* ---------------------------------------------------------------- *
 * 6. pickOption
 * ---------------------------------------------------------------- */

// Work out which option the shopkeeper chose: by strength ("500"), by position
// ("doosra" = the 2nd one) or by name ("tablet", "injection"). Returns the option or null.
// Options may be stock items or { item, score } entries.
export function pickOption(text, options) {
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
