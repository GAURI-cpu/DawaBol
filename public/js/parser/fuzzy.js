/*
 * parser/fuzzy.js — phonetic key, edit distance, companies, salt names, readNumber().
 * phon() and similarity() follow the same rules as the server's matcher (src/services/text.js).
 */
import { COMPANIES, FILLER_WORDS, NUMBER_VALUES, UNIT_WORDS, isDigits, normalize, numberValue, readNumberPhrase } from './text.js';

/* ---------------------------------------------------------------- *
 * Salt names (ingredients) — "parasitamol 650" means the salt, not a brand
 * ---------------------------------------------------------------- */

// Phonetic key, the same rules the server uses for brand matching (ph->f, z->j, c->s/k, au->o ...).
// ("au" sounds "o" in brands — Augmentin — and Devanagari writes it so: ऑगमेंटिन -> "ogmentin".)
export function phon(s) {
  let t = String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  t = t.replace(/ph/g, 'f').replace(/z/g, 'j').replace(/w/g, 'v').replace(/ck/g, 'k')
       .replace(/q/g, 'k').replace(/x/g, 'ks').replace(/th/g, 't').replace(/dh/g, 'd')
       .replace(/sh/g, 's').replace(/kh/g, 'k').replace(/ai/g, 'a').replace(/ee/g, 'i')
       .replace(/oo/g, 'u').replace(/aa/g, 'a').replace(/au/g, 'o').replace(/y/g, 'i')
       .replace(/c(?=[ei])/g, 's').replace(/c/g, 'k');
  return t.replace(/(.)\1+/g, '$1');
}

// Words of a company question: "stock", "kitna ... hai", "dawai", "products", "dikhao" ...
export const COMPANY_ASK_WORDS = new Set(['stock', 'stok', 'dawai', 'dawa', 'dawaiyan', 'davai', 'products', 'product', 'maal',
  'medicine', 'medicines', 'items', 'item', 'kitna', 'kitni', 'kitne', 'bacha', 'bache', 'bachi', 'list', 'dikhao', 'dikhaiye', 'show']);
export const COMPANY_QUERY_WORDS = new Set([...COMPANY_ASK_WORDS, 'hai', 'hain', 'he', 'h', 'kya', 'kaun', 'kaunsi', 'konsi', 'kaunsa',
  'sab', 'saari', 'sari', 'all', 'available', 'left', 'how', 'many', 'much', 'of', 'in', 'me', 'mein', 'se', 'ki', 'ka', 'ke']);

// Words that mark a company right after its name: "Cipla wala", "Cipla ka", "Sun Pharma ki".
export const COMPANY_MARKERS = new Set(['wala', 'wali', 'wale', 'waala', 'waali', 'waale', 'vala', 'vali', 'vale', 'ka', 'ki', 'ke']);

// The company whose spoken form sounds most like this phonetic key: { company, score } or null (score < 0.8).
// Short keys (4 letters or fewer: "sun", "ipca", "gsk") must match exactly.
// spanWords: how many spoken words the key came from; two words only match two-word names ("sun farma").
export function companyByKey(key, spanWords) {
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
export function findCompany(words, mode) {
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
export function matchCompany(text) {
  const f = findCompany(normalize(text).split(' '), 'loose');
  return f ? f.company : null;
}

// Edit distance between two strings.
export function levenshtein(a, b) {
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
export function similarity(a, b) {
  const max = Math.max(a.length, b.length);
  if (!max) return 0;
  let s = 1 - levenshtein(a, b) / max;
  if (a.length >= 3 && b.length >= 3 && (a.startsWith(b) || b.startsWith(a))) s += 0.1;
  return Math.min(1, s);
}

// Phonetic keys of the salt list are computed once per list.
export let saltCacheList = null, saltCacheKeys = null;

// Best-matching ingredient for a spoken name: { name, score } or null.
// A note in brackets ("vitamin b6 (pyridoxine)") is ignored when comparing.
export function matchSaltName(spokenName, saltNames) {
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
export function isSaltName(spokenName, saltNames) {
  const m = matchSaltName(spokenName, saltNames);
  return m && m.score >= 0.8 ? m.name : null;
}

// Return the first number in an answer ("do" -> 2, "5 patte" -> 5), or null.
// Number phrases work too: "pachchees" -> 25, "ek sau" -> 100.
export function readNumber(text) {
  const words = normalize(text).split(' ');
  for (let i = 0; i < words.length; i++) {
    const n = numberValue(words[i]);
    if (isDigits(words[i]) || (n !== null && NUMBER_VALUES[words[i]] === undefined)) return n;   // digits, aadha
    const phrase = readNumberPhrase(words, i);
    if (phrase) return phrase.value;
  }
  return null;
}
