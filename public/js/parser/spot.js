/*
 * parser/spot.js — sound-based brand spotting for fast counter speech.
 *
 * Speech recognition breaks and glues fast orders in odd places: "Pan-D ek strip" comes back as
 * "Pan, D Extrap.", "Pandey ek strip" or "pandi ek strip"; "Montair LC" as "montairlc"; "Cipla wala" as
 * "siplawala". Reading such text word by word (and trusting its commas) splits "Pan" from "D" and matches
 * "D Extrap" to the wrong medicine. spotReading() instead:
 *   1. drops the recognizer's punctuation and casing,
 *   2. fixes misheard quantity / unit words ("extrap" -> "ek strip", "strap" -> "strip", "a strip" -> "ek strip"),
 *   3. slides over the words and finds spans that SOUND like a brand the shop knows (phon() + edit distance),
 *      allowing merged and split words ("pandey" = "pan d", "montairlc" = "montair lc"),
 *   4. joins stray variant letters (D, LC, CV, H, XL, SR, MR, DSR...) to the name on their left,
 *   5. puts an explicit "aur" between two medicines, giving each its quantity / unit / strength
 *      in any order ("dolo 650 do patte pan d ek strip" -> "dolo 650 do patte aur pan d ek strip").
 * It returns a canonical reading; chooseReading() (parser/reading.js) scores it with the real matcher
 * against the readings as heard, so a spot never adds anything by itself. Each spotted span is reported
 * ({ say, heard, score, tier }) so the app can ask when a brand was only fuzzily heard, and learn the
 * heard phrase as a shop alias when the chemist picks an option.
 *
 *   const lex = buildLexicon({ brands: [{ say: 'pan d', tier: 1 }, ...], aliases: ['pande'] });
 *   spotReading('Pan, D Extrap.', lex)
 *   // -> { text: 'pan d ek strip', spots: [{ say: 'pan d', heard: 'pan d', score: 1, tier: 1 }], changed: true }
 *
 * Tiers (lower wins a tie): 0 = the shop's own stock / top sellers, 1 = common counter brands, alias = a
 * phrase this shop taught (kept as heard, so the server's alias lookup finds it).
 */
import { phon, similarity } from './fuzzy.js';
import { FILLER_WORDS, NUMBER_WORDS, ORDER_NOISE, SPLIT_WORDS, UNIT_WORDS, isDigits, normalize } from './text.js';
import { isDoseCue } from './order.js';

/* ---------------------------------------------------------------- *
 * Quantity / unit mishears — these words are never matched as brands
 * ---------------------------------------------------------------- */

// (Glued and misheard units — "extrap", "strap", "x trip" — are fixed in normalize(): text.js WORD_FIXES.)
// Words heard for a quantity, but only when a unit follows ("a strip", "to patte", "tree goli").
const QTY_BEFORE_UNIT = { a: 'ek', an: 'ek', van: 'ek', won: 'ek', to: 'do', too: 'do', tu: 'do', doo: 'do', tree: 'teen',
  free: 'teen', tin: 'teen', for: 'char', fore: 'char', chaar: 'char' };
// Extra words that separate two medicines ("then", "phir").
const EXTRA_SPLIT = new Set(['then', 'phir', 'fir', 'aur', 'and', 'plus']);

// Variant letters as speech writes them -> the letters ("di" -> "d", "elsi" -> "lc", "sivi" -> "cv").
export const VARIANT_LETTERS = { d: 'd', di: 'd', dee: 'd', m: 'm', em: 'm', h: 'h', ech: 'h', aich: 'h', l: 'l', el: 'l', p: 'p', pi: 'p',
  lc: 'lc', elsi: 'lc', ls: 'ls', eles: 'ls', dsr: 'dsr', sr: 'sr', esar: 'sr', mr: 'mr', emar: 'mr', cv: 'cv', sivi: 'cv', civi: 'cv',
  av: 'av', xt: 'xt', xl: 'xl', exel: 'xl', sp: 'sp', espi: 'sp', ds: 'ds', od: 'od', er: 'er', cr: 'cr', tz: 'tz', dt: 'dt', kt: 'kt',
  am: 'am', ln: 'ln', mf: 'mf', g: 'g', gm: 'gm', bm: 'bm', fe: 'fe', z: 'z', c: 'c', s: 's', t: 't', n: 'n', k: 'k', v: 'v', b: 'b', f: 'f' };
// Two letter-name words that make one variant: "el si" -> "lc", "si vi" -> "cv", "di es ar" -> "dsr".
const LETTER_PAIRS = { 'el si': 'lc', 'el c': 'lc', 'l c': 'lc', 'si vi': 'cv', 'c v': 'cv', 'em ar': 'mr', 'm r': 'mr', 'es ar': 'sr',
  's r': 'sr', 'ex el': 'xl', 'x l': 'xl', 'l s': 'ls', 'el es': 'ls', 'd s r': 'dsr', 'di es ar': 'dsr', 's p': 'sp', 'es pi': 'sp' };

const isLetterToken = w => w in VARIANT_LETTERS && w.length <= 4;

// How speech writes a variant letter said after a brand word ("Pan-D" -> "pan die" / "pan dee" / "pan the").
// Used only when brand + letters is a brand the shop knows, so "the" or "de" elsewhere stay as they are.
const LETTER_ALIKES = {
  d: ['d', 'die', 'dee', 'di', 'de', 'the', 'dy', 'dhi', 'thee', 'dii'], h: ['h', 'aitch', 'aich', 'ech', 'edge'],
  m: ['m', 'em', 'am'], p: ['p', 'pee', 'pi'], l: ['l', 'el', 'ell'], c: ['c', 'see', 'si', 'sea', 'she'], v: ['v', 'vee', 'vi', 'we', 'wee'],
  s: ['s', 'es', 'ess'], r: ['r', 'ar', 'are'], x: ['x', 'ex', 'eks'], t: ['t', 'tee', 'ti'], z: ['z', 'zed', 'jed']
};
const LETTER_OF = new Map();
for (const [letter, forms] of Object.entries(LETTER_ALIKES)) forms.forEach(f => { if (!LETTER_OF.has(f)) LETTER_OF.set(f, letter); });
// Letter names glued into one word: "elsee" -> "lc", "seevee" -> "cv".
const GLUED_LETTERS = { elsee: 'lc', elsi: 'lc', elc: 'lc', seevee: 'cv', sivi: 'cv', sivee: 'cv', civi: 'cv', emar: 'mr', esar: 'sr',
  exel: 'xl', eles: 'ls', diesar: 'dsr', deesar: 'dsr', espee: 'sp', espi: 'sp' };

// After a name word, letter sound-alikes become the letters when brand + letters is a known brand:
// "pan die" -> "pan d", "montair el see" -> "montair lc", "moxikind see vee" -> "moxikind cv", "telma aitch" -> "telma h".
function lettersAfterNames(words, lex) {
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const prev = out[out.length - 1];
    if (prev && /^[a-z]{2,}$/.test(prev) && !(prev in NUMBER_WORDS) && !(prev in UNIT_WORDS)) {
      let done = false;
      for (const n of [3, 2, 1]) {
        const span = words.slice(i, i + n);
        if (span.length < n) continue;
        const letters = n === 1 && GLUED_LETTERS[span[0]] ? GLUED_LETTERS[span[0]]
          : span.every(w => LETTER_OF.has(w)) ? span.map(w => LETTER_OF.get(w)).join('') : null;
        if (!letters || (n === 1 && span[0] === letters)) continue;
        const found = lookup(lex, spotKey(prev + letters));
        if (found && found.score >= 0.9 && found.entry.say && found.entry.say.endsWith(' ' + letters)) {
          out.push(letters);
          i += n - 1;
          done = true;
          break;
        }
      }
      if (done) continue;
    }
    out.push(words[i]);
  }
  return out;
}

/* ---------------------------------------------------------------- *
 * Lexicon
 * ---------------------------------------------------------------- */

// Brand words as said: lowercase letters / digits, the dose and pack words left out ("Pan-D" -> "pan d").
export function sayOf(brand) {
  return String(brand || '').toLowerCase()
    .replace(/\b\d+(\.\d+)?\s*(mg|mcg|ml|gm|g|iu|%)\b/g, ' ')
    .replace(/\b(tablets?|tab|capsules?|cap|syrup|suspension|injection|drops?|cream|gel|ointment|sachet|strip)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

// How variant letters sound when said: "pan d" is heard as "pandi", "pandey", "pandee"; "montair lc" as "montair elsi".
const LETTER_SOUNDS = { a: 'e', b: 'bi', c: 'si', d: 'di', e: 'i', f: 'ef', g: 'ji', h: 'ech', i: 'ai', j: 'je', k: 'ke', l: 'el', m: 'em',
  n: 'en', o: 'o', p: 'pi', q: 'kyu', r: 'ar', s: 'es', t: 'ti', u: 'yu', v: 'vi', w: 'dablu', x: 'eks', y: 'vai', z: 'jed' };
const isLetters = w => /^[a-z]{1,3}$/.test(w) && !/[aeiou]/.test(w.slice(1)) && w !== 'plus';
// The sound key used for spotting: phon(), with a final "ey" / "ay" / "ee" heard as "i" ("pandey" = "pandee" = "pandi").
export function spotKey(s) {
  return phon(s).replace(/(?:ei|ai|e)$/, m => (m === 'e' ? 'e' : 'i'));
}

// Build the lexicon once: { entries: [{ say, key, tier, alias, words }], byFirst: Map(firstChar -> entries) }.
// brands: [{ say, tier }] or strings (tier 1). aliases: phonetic keys the shop taught ("pande").
export function buildLexicon(src) {
  const s = src || {};
  const seen = new Map();
  const add = (say, tier, alias) => {
    // Numbers are the strength, said separately: "pan 40" spots as "pan". Brands need 3+ sound letters.
    const words = sayOf(say).split(' ').filter(w => w && !isDigits(w));
    const put = (key, sound) => {
      if (!key || key.length < 3) return;
      const prev = seen.get(key);
      if (prev && !alias && (prev.alias || prev.tier < tier || (prev.tier === tier && !prev.sound))) return;
      seen.set(key, { say: alias ? null : words.join(' '), key, tier, alias: !!alias, sound: !!sound, words: alias ? 0 : words.length });
    };
    if (alias) return put(spotKey(String(say)), false);   // a phon() key as the server saved it
    put(spotKey(words.join('')), false);
    // Variant letters said as letter names: "pan d" -> "pandi", "montair lc" -> "montairelsi".
    if (words.length > 1 && isLetters(words[words.length - 1])) {
      const spoken = words.slice(0, -1).join('') + words[words.length - 1].split('').map(c => LETTER_SOUNDS[c] || c).join('');
      put(spotKey(spoken), true);
    }
  };
  for (const b of s.brands || []) {
    if (typeof b === 'string') add(b, 1, false);
    else if (b && b.say) add(b.say, Number.isFinite(b.tier) ? b.tier : 1, false);
  }
  for (const k of s.aliases || []) if (k) add(String(k).split('|')[0], 0, true);
  const entries = [...seen.values()];
  const byFirst = new Map();
  for (const e of entries) {
    const c = e.key[0];
    if (!byFirst.has(c)) byFirst.set(c, []);
    byFirst.get(c).push(e);
  }
  return { entries, byFirst, size: entries.length };
}

// The best lexicon entry for a phonetic key: { entry, score } or null.
// Short keys (3 letters, or a 3-letter brand) must match exactly: "pan" is never "pen".
// The tier breaks ties: the shop's own stock before common brands; a taught alias before both.
const vowelFold = k => k.replace(/u/g, 'o').replace(/e/g, 'i');

export function lookup(lex, key) {
  if (!lex || !key || key.length < 3) return null;
  let best = null;
  const tierRank = e => (e.alias ? -1 : e.tier);
  for (const e of lex.byFirst.get(key[0]) || []) {
    const short = e.key.length <= 3 || key.length <= 3;
    let score = short ? (e.key === key ? 1 : 0) : similarity(key, e.key);
    // Hindi spellings blur o / u and e / i ("डोलू" for Dolo): the same consonants with
    // those vowels folded count as close (0.95, so a brand the shop does not stock is still asked about).
    if (score < 0.95 && !short && e.key !== key && vowelFold(e.key) === vowelFold(key)) score = 0.95;
    // A heard word that only starts like a longer brand ("pan" in "pantop") is not that brand.
    if (!short && e.key.length > key.length + 2) score = Math.min(score, 0.75);
    if (score < 0.8) continue;
    if (!best || score > best.score + 1e-9 || (Math.abs(score - best.score) < 1e-9 && tierRank(e) < tierRank(best.entry))) best = { entry: e, score };
  }
  return best;
}

/* ---------------------------------------------------------------- *
 * Tokens
 * ---------------------------------------------------------------- */

// Words of an utterance with punctuation and casing gone and quantity / unit mishears fixed ("a strip" -> "ek strip").
export function cleanWords(text) {
  const raw = normalize(text).split(' ').filter(w => w && !/^[,.;]$/.test(w));
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    const w = raw[i];
    if (QTY_BEFORE_UNIT[w] && raw[i + 1] in UNIT_WORDS) { out.push(QTY_BEFORE_UNIT[w]); continue; }
    out.push(w);
  }
  return out;
}

// Kind of one clean word: split | qty | unit | num | noise | name.
function kindOf(words, i) {
  const w = words[i];
  if (SPLIT_WORDS.has(w) || EXTRA_SPLIT.has(w)) return w === 'plus' ? 'name' : 'split';   // "plus" may be "Calpol Plus"
  if (w in UNIT_WORDS) return 'unit';
  if (isDigits(w)) return 'num';
  if (w in NUMBER_WORDS) return 'qty';
  if (FILLER_WORDS.has(w) || ORDER_NOISE.has(w) || isDoseCue(words, i)) return 'noise';
  return /^[a-z]+$/.test(w) ? 'name' : 'noise';
}

/* ---------------------------------------------------------------- *
 * Spotting inside a run of name words
 * ---------------------------------------------------------------- */

const MAX_SPAN = 4;
const tierBonus = e => (e.alias ? 1 : e.tier === 0 ? 0.5 : 0.2);

// Cover a run of name words with brand spans and unknown words, best total first (dynamic programming).
// Returns [{ start, end, entry?, score? }] in order; a part without entry is an unknown word.
function coverRun(words, lex) {
  const n = words.length;
  const best = new Array(n + 1).fill(null);
  best[n] = { value: 0, parts: [] };
  for (let i = n - 1; i >= 0; i--) {
    // An unknown word.
    let pick = { value: best[i + 1].value, parts: [{ start: i, end: i + 1 }].concat(best[i + 1].parts) };
    for (let j = i + 1; j <= Math.min(n, i + MAX_SPAN); j++) {
      const span = words.slice(i, j);
      // A span never starts with a stray letter ("d pan") or with "plus".
      if (isLetterToken(span[0]) && span[0].length <= 2 || span[0] === 'plus') break;
      const found = lookup(lex, spotKey(span.join('')));
      if (!found) continue;
      // Letter names glued into one word ("pandey", "pandi"): close, but a real brand may sound just like it
      // (Pandi 40) — never sure. Said apart ("pan di", "montair el si") they are the brand's letters.
      if (found.entry.sound && span.length === 1) found.score = Math.min(found.score, 0.95);
      const value = best[j].value + found.score * found.entry.key.length + tierBonus(found.entry) + (found.score === 1 ? 0.3 : 0);
      if (value > pick.value + 1e-9) pick = { value, parts: [{ start: i, end: j, entry: found.entry, score: found.score }].concat(best[j].parts) };
    }
    best[i] = pick;
  }
  return best[0].parts;
}

/* ---------------------------------------------------------------- *
 * spotReading
 * ---------------------------------------------------------------- */

// Read one utterance by sound. Returns { text, spots, changed } (text: the canonical reading), or null
// when nothing in it sounds like a known brand (the readings as heard are then all there is).
export function spotReading(text, lex) {
  if (!lex || !lex.size) return null;
  const words = lettersAfterNames(cleanWords(text), lex);
  if (!words.length) return null;

  // 1) Tokens with their kinds; runs of name words become brand spans / unknown words / variant letters.
  const kinds = words.map((w, i) => kindOf(words, i));
  const elems = [];   // { type: 'brand'|'unknown'|'attr'|'split'|'noise', words: [...], kind?, spot? }
  for (let i = 0; i < words.length;) {
    if (kinds[i] !== 'name') {
      const type = kinds[i] === 'split' ? 'split' : kinds[i] === 'noise' ? 'noise' : 'attr';
      elems.push({ type, words: [words[i]], kind: kinds[i] });
      i++;
      continue;
    }
    let j = i;
    while (j < words.length && kinds[j] === 'name') j++;
    const run = words.slice(i, j);
    for (const part of coverRun(run, lex)) {
      const heard = run.slice(part.start, part.end);
      if (part.entry) elems.push({ type: 'brand', words: part.entry.alias ? heard : part.entry.say.split(' '), heard, spot: part });
      else elems.push({ type: 'unknown', words: heard, heard });
    }
    i = j;
  }

  // 2) Stray letters and unknown words right after a name join it: "pan" + "d" (if not spotted together),
  //    "montair" + "lc", "telma" + "h". A "plus" that is not part of a brand separates two medicines.
  const joined = [];
  for (let k = 0; k < elems.length; k++) {
    const e = elems[k];
    const prev = joined[joined.length - 1];
    const isName = x => x && (x.type === 'brand' || x.type === 'unknown');
    if (e.type === 'unknown' && e.words.length === 1 && e.words[0] === 'plus') {
      // "calpol plus": part of the name right before it, unless a spotted brand follows ("dolo plus crocin")
      const next = elems[k + 1];
      if (isName(prev) && !(next && next.type === 'brand')) { prev.words = prev.words.concat('plus'); prev.heard = prev.heard.concat('plus'); continue; }
      joined.push({ type: 'split', words: ['aur'] });
      continue;
    }
    if (e.type === 'unknown' && isName(prev)) {
      // Pairs of letter names ("el si" -> "lc") first.
      const letters = e.words.map(w => VARIANT_LETTERS[w] || w).join(' ');
      if (e.words.every(isLetterToken) || e.words.length === 1) {
        const fixed = LETTER_PAIRS[e.words.join(' ')] || (e.words.every(isLetterToken) ? letters : e.words.join(' '));
        prev.words = prev.words.concat(fixed.split(' '));
        prev.heard = prev.heard.concat(e.heard);
        if (prev.type === 'brand') prev.extended = true;
        continue;
      }
    }
    if (e.type === 'unknown' && prev && prev.type === 'unknown') { prev.words = prev.words.concat(e.words); prev.heard = prev.heard.concat(e.heard); continue; }
    joined.push(e);
  }

  // 3) Items: every spotted brand starts one; attributes between two names are shared out in order:
  //    the first name takes a strength, a quantity and a unit it does not have yet, and from the first one
  //    it cannot take, the rest belong to the next name ("do dolo teen crocin": teen is Crocin's).
  const spots = joined.filter(e => e.type === 'brand');
  if (!spots.length) return null;
  const out = [];
  const freshSlots = () => ({ strength: false, qty: false, unit: false });
  let slots = freshSlots(), hasName = false, taking = true;
  let pend = [];   // attributes since the last name that it did not take: { at (index in out), slot }
  const slotOf = (e, k) => {
    const w = e.words[0];
    const nextW = (joined[k + 1] && joined[k + 1].words[0]) || '';
    if (e.kind === 'unit') return 'unit';
    if (e.kind === 'num') return nextW in UNIT_WORDS || (parseFloat(w) < 10 && slots.strength) ? 'qty' : 'strength';
    return 'qty';
  };
  for (let k = 0; k < joined.length; k++) {
    const e = joined[k];
    if (e.type === 'split') { out.push('aur'); slots = freshSlots(); hasName = false; taking = true; pend = []; continue; }
    if (e.type === 'noise') { out.push(...e.words); continue; }
    if (e.type === 'attr') {
      const slot = slotOf(e, k);
      if (hasName && taking && !slots[slot]) slots[slot] = true;
      else { taking = false; pend.push({ at: out.length, slot }); }
      out.push(e.words[0]);
      continue;
    }
    // A name. A spotted brand after another name starts a new medicine, taking the attributes left over.
    if (hasName && (e.type === 'brand' || pend.length)) {
      if (e.type === 'brand') out.splice(pend.length ? pend[0].at : out.length, 0, 'aur');
      slots = freshSlots();
    } else if (!hasName) slots = freshSlots();
    for (const p of pend) slots[p.slot] = true;
    pend = [];
    out.push(...e.words);
    hasName = true; taking = true;
  }
  const canonical = out.join(' ').replace(/\s+/g, ' ').replace(/^(aur )+| aur$/g, '').replace(/( aur)+ /g, ' aur ').trim();
  return {
    text: canonical,
    changed: canonical !== normalize(text).split(' ').filter(w => w && !/^[,.;]$/.test(w)).join(' '),
    spots: spots.map(e => ({ say: e.words.join(' '), heard: e.heard.join(' '), score: Math.round(e.spot.score * 1000) / 1000,
      tier: e.spot.entry.alias ? 'alias' : e.spot.entry.tier, alias: e.spot.entry.alias }))
  };
}

// The spot for one parsed medicine: the reported span whose canonical words are its spoken name
// (or its start: "pan d" for "pan d dsr"). null when the name was not spotted.
export function spotFor(seg, spots) {
  if (!seg || !seg.spokenName || !Array.isArray(spots)) return null;
  const name = seg.spokenName;
  return spots.find(s => s.say === name) || spots.find(s => name.startsWith(s.say + ' ')) || null;
}
