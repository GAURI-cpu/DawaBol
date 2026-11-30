/*
 * parser/reading.js — choose what was really said: speech alternatives and re-splits of run-together words.
 *
 * Speech recognition hears fast orders as "dolodo patte 650" (dolo do), "do lo do" (dolo do), "pandi ek"
 * (pan d ek), "azeeteen" (azee teen). respell() offers the re-split readings; chooseReading() parses every
 * alternative × reading, matches all their medicines in one call, and keeps the reading whose medicines
 * match best (match confidence × alternative confidence). Nothing here adds a medicine: the chosen text
 * goes through the normal order flow, where decide() still asks when unsure.
 *
 *   const best = await chooseReading([{ transcript, confidence }, ...], { known, matchMany })
 *     known:     Set of brand words ("dolo", "azee", "pan" ... from GET /api/match/words)
 *     matchMany: async ([{ q, strength }]) -> [[candidates], ...]   (POST /api/match/batch)
 *     -> { text, score, candidates: [{ text, score, confidence, variant }] }
 */
import { decide, matchConfidence, parseOrder, rankOf } from './order.js';
import { FILLER_WORDS, NUMBER_WORDS, UNIT_WORDS, normalize } from './text.js';
import { spotReading } from './spot.js';

// Variant letters said after a brand, as speech writes them: "pan di" / "pandi" -> "pan d".
const LETTER_SUFFIX = { d: 'd', di: 'd', dee: 'd', m: 'm', em: 'm', h: 'h', ech: 'h', l: 'l', el: 'l', p: 'p', pi: 'p',
  lc: 'lc', elsi: 'lc', ls: 'ls', dsr: 'dsr', sr: 'sr', mr: 'mr', emar: 'mr', cv: 'cv', sivi: 'cv', av: 'av', xt: 'xt', plus: 'plus' };
// Quantity words long enough to find glued to a name ("dolodo", "azeeteen", "panek").
const QTY_SUFFIXES = Object.keys(NUMBER_WORDS).filter(w => w.length >= 2 && /^[a-z]+$/.test(w)).sort((a, b) => b.length - a.length);

const isPlainWord = w => /^[a-z]+$/.test(w) && !(w in NUMBER_WORDS) && !(w in UNIT_WORDS) && !FILLER_WORDS.has(w);
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Ways to read one word that may be two: [{ to, kind }]. known: Set of brand words.
// kind "qty": a quantity word glued to the name — the commonest fast-speech merge.
function splitsOf(w, known) {
  const out = [];
  if (!isPlainWord(w) || w.length < 4 || known.has(w)) return out;
  // name + quantity: "dolodo" -> "dolo do", "azeeteen" -> "azee teen" (any name part of 3+ letters)
  for (const q of QTY_SUFFIXES) {
    const p = w.slice(0, -q.length);
    if (w.endsWith(q) && p.length >= 3) out.push({ to: p + ' ' + q, kind: 'qty' });
  }
  for (let cut = 3; cut <= w.length - 1; cut++) {
    const p = w.slice(0, cut), s = w.slice(cut);
    if (!known.has(p)) continue;
    if (LETTER_SUFFIX[s]) out.push({ to: p + ' ' + LETTER_SUFFIX[s], kind: 'letter' });   // "pandi" -> "pan d"
    else if (known.has(s)) out.push({ to: p + ' ' + s, kind: 'brand' });                   // "doloazee" -> "dolo azee"
  }
  return out;
}

// Readings of one utterance: the text itself first, then re-splits ("dolodo" -> "dolo do") and joins
// ("do lo do" -> "dolo do"). Each change alone, then all of them together. At most `max` readings.
export function respell(text, known, max) {
  return readings(text, known, max).map(r => r.text);
}

// The same as [{ text, kind }]: kind "" for the text as heard, "qty" when only quantity words were
// split off ("dolodo" -> "dolo do"), "other" for letter / brand re-splits and joins.
export function readings(text, known, max) {
  const limit = max || 6;
  const knownSet = known instanceof Set ? known : new Set(known || []);
  const original = String(text == null ? '' : text);
  const words = normalize(original).split(' ').filter(Boolean);
  const changes = [];   // { start, end, to: 'dolo do', kind }
  words.forEach((w, i) => splitsOf(w, knownSet).forEach(c => changes.push({ start: i, end: i + 1, to: c.to, kind: c.kind })));
  for (let i = 0; i + 1 < words.length; i++) {
    const a = words[i], b = words[i + 1];
    if (/^[a-z]+$/.test(a) && /^[a-z]+$/.test(b) && knownSet.has(a + b) && !knownSet.has(a)) changes.push({ start: i, end: i + 2, to: a + b, kind: 'join' });
  }
  const apply = list => {
    // Rewrite inside the original text when the words are there as said (keeps "10%" and other marks);
    // otherwise (Devanagari, "dolo650") use the normalized words.
    let raw = original, ok = true;
    for (const c of list) {
      const re = new RegExp('(^|[^a-z0-9])' + words.slice(c.start, c.end).map(escapeRe).join('\\s+') + '(?![a-z0-9])', 'i');
      if (!re.test(raw)) { ok = false; break; }
      raw = raw.replace(re, (m, lead) => lead + c.to);
    }
    if (!ok) {
      const out = words.slice();
      list.slice().sort((x, y) => y.start - x.start).forEach(c => out.splice(c.start, c.end - c.start, c.to));
      raw = out.join(' ');
    }
    return { text: raw, kind: list.every(c => c.kind === 'qty') ? 'qty' : 'other' };
  };
  const out = [{ text: original, kind: '' }];
  for (const c of changes) out.push(apply([c]));
  // All changes that do not overlap (the first way for each word).
  const together = [];
  changes.forEach(c => { if (!together.some(t => c.start < t.end && t.start < c.end)) together.push(c); });
  if (together.length > 1) out.push(apply(together));
  const seen = new Set();
  return out.filter(r => { const k = normalize(r.text); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, limit);
}

// How well one reading's medicines match: the mean match confidence of its segments (0 without any).
export function scoreReading(segments, resultsFor) {
  if (!segments.length) return 0;
  const sum = segments.reduce((a, seg) => a + matchConfidence(seg.needName || !seg.spokenName ? [] : resultsFor(seg), seg), 0);
  return sum / segments.length;
}

// Every medicine in the reading would be added without a question.
function allSure(segments, resultsFor) {
  return segments.length > 0 && segments.every(seg => !seg.needName && seg.spokenName && decide(resultsFor(seg), seg).status === 'ok');
}

const queryKey = seg => seg.spokenName + '|' + (seg.strength || '');
// A re-split reading must beat what was heard: a glued quantity word ("dolodo") costs a little,
// other re-splits and joins more.
// A sound-spotted reading (parser/spot.js) and the heard text without the recognizer's punctuation cost nothing:
// they are the same words, read by meaning instead of by commas.
const PENALTY = { '': 0, plain: 0, spot: 0, qty: 0.02, other: 0.05 };
// Punctuation from the recognizer means nothing ("Pan, D Extrap."): the same words without it.
const unpunctuated = t => String(t).replace(/[,.;:!?।]+(?!\d)/g, ' ').replace(/\s+/g, ' ').trim();

// Pick the best reading of one stretch of speech. alternatives: [{ transcript, confidence }] (best first).
// Safety: a re-split is only tried when the text as heard did not already match every medicine surely,
// so a real brand that happens to end like a number word ("...do") is never re-read as something else.
export async function chooseReading(alternatives, opts) {
  const o = opts || {};
  const known = o.known instanceof Set ? o.known : new Set(o.known || []);
  const alts = (alternatives || []).filter(a => a && String(a.transcript || '').trim());
  if (!alts.length) return { text: '', score: 0, candidates: [] };
  const candidates = [];
  const seen = new Set();
  alts.forEach((alt, k) => {
    // Browsers often give 0 for the confidence of later alternatives: fall back to their order.
    const confidence = alt.confidence > 0 ? alt.confidence : Math.max(0.5, 0.9 - 0.1 * k);
    const push = (text, kind, variant, spots) => {
      const key = normalize(text);
      if (!text.trim()) return;
      if (seen.has(key)) {
        // The same words found another way ("pandi" re-split to "pan d"): keep what the spotter knows about them,
        // so a brand heard only roughly is still asked about.
        const same = spots && spots.length ? candidates.find(c => normalize(c.text) === key) : null;
        if (same && !same.spots.length) same.spots = spots;
        return;
      }
      seen.add(key);
      candidates.push({ text: text.trim(), confidence, alt: k, kind, variant, spots: spots || [], segments: parseOrder(text), score: 0 });
    };
    readings(alt.transcript, known).forEach((r, v) => push(r.text, r.kind, v > 0));
    push(unpunctuated(alt.transcript), 'plain', true);
    const spot = o.lexicon ? spotReading(alt.transcript, o.lexicon) : null;
    if (spot) push(spot.text, 'spot', true, spot.spots);
  });
  // Interim (unfinished) text is the least sure: its alternatives come last.
  const pack = (best, list) => ({ text: best.text, score: best.score, spots: best.spots || [],
    candidates: list.map(({ text, score, confidence, variant, kind }) => ({ text, score, confidence, variant, kind })) });
  if (candidates.length === 1 || !o.matchMany) return pack(Object.assign(candidates[0], { score: 1 }), candidates);

  const queries = [];
  const index = new Map();
  candidates.forEach(c => c.segments.forEach(seg => {
    if (seg.needName || !seg.spokenName) return;
    const key = queryKey(seg);
    if (!index.has(key)) { index.set(key, queries.length); queries.push({ q: seg.spokenName, strength: seg.strength || '' }); }
  }));
  let results = [];
  if (queries.length) {
    try { results = (await o.matchMany(queries)) || []; }
    catch (e) { return pack(candidates[0], candidates); }   // offline: keep what was heard
  }
  const resultsFor = seg => results[index.get(queryKey(seg))] || [];
  // A heard reading that matched every medicine surely is kept, unless a re-split names medicines the shop
  // really sells (higher prior): "azeeteen" sounds exactly like the rare Azitin, but the shop sells Azee.
  const priorSum = c => c.segments.reduce((a, seg) => {
    if (seg.needName || !seg.spokenName) return a;
    const list = resultsFor(seg).slice().sort((x, y) => rankOf(y) - rankOf(x));
    return a + (list[0] && list[0].prior || 0);
  }, 0);
  // (A loose match among the shop's own medicines — "dolodo" ~ Dolo — does not settle it: a re-split may be exact.)
  const exactAll = c => c.segments.every(seg => seg.needName || !seg.spokenName ||
    resultsFor(seg).some(r => r.learned || (r.base === undefined ? r.score : r.base) >= 0.99));
  const settled = new Map(candidates.filter(c => !c.variant && allSure(c.segments, resultsFor) && exactAll(c)).map(c => [c.alt, priorSum(c)]));
  const usable = candidates.filter(c => !c.variant || !settled.has(c.alt) || priorSum(c) > settled.get(c.alt) + 1e-9);
  for (const c of usable) c.score = scoreReading(c.segments, resultsFor) * c.confidence - PENALTY[c.kind];
  let best = usable[0];
  for (const c of usable) if (c.score > best.score + 1e-9) best = c;
  return pack(best, usable);
}

// The medicines one reading would add, with their decide() result (for tests and debugging).
export function readingDecisions(text, resultsFor) {
  return parseOrder(text).map(seg => ({ seg, d: seg.needName ? { status: 'needName' } : decide(resultsFor(seg), seg) }));
}
