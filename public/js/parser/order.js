/*
 * parser/order.js — one order sentence -> segments: split(), readSegment(), parse(), dosage, discount /
 * payment / doctor words, detectCommand(), decide() on /api/match results, pickOption().
 */
import { findCompany } from './fuzzy.js';
import { anyNumber, isNameCandidate, latin, titleName, wordForms } from './shop.js';
import { COMMANDS, FILLER_WORDS, NUMBER_VALUES, NUMBER_WORDS, ORDINALS, SPLIT_WORDS, UNIT_WORDS, isDigits, isNameWord, normalize } from './text.js';

/* ---------------------------------------------------------------- *
 * 2. split
 * ---------------------------------------------------------------- */

// Break an order into one list of words per medicine.
// Splits on , ; . and words like "aur", and also right after a unit word
// ("dolo 650 do patta pan d ek strip" -> two medicines).
export function split(text) {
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
export function readSegment(tokens) {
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
export function parse(text) {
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
export function decide(candidates, segment) {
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
