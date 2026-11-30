/*
 * voice/reading.js — which reading of an order to use: the speech alternatives (up to 5 per final result)
 * and re-splits of run-together words ("dolodo patte 650" -> "dolo do patte 650"), scored by how well
 * their medicines match (parser/reading.js). Only orders are re-read: commands, answers to an open
 * question, stock-in, the sheet and the parchi check keep exactly what was heard.
 * The chosen text goes into the caption; the other readings are logged to the console only.
 */
import * as P from '../parser/index.js';
import { api } from '../services/api.js';
import { sheetActive, state } from '../state/store.js';

let wordsPromise = null;

// Brand words for re-splitting (common counter brands + what the shop receives and sells), and the lexicon
// for sound-based spotting (shop stock first, then common brands, then this shop's aliases), once a session.
// -> { known: Set, lexicon }
export function loadKnownWords() {
  if (wordsPromise) return wordsPromise;
  wordsPromise = (async () => {
    const res = await api('/api/match/words');
    const data = res.status === 200 && res.data ? res.data : {};
    const words = Array.isArray(data.words) ? data.words : [];
    if (!words.length) wordsPromise = null;   // try again next time
    const lexicon = P.buildLexicon({ brands: data.brands || [], aliases: data.aliases || [] });
    return { known: new Set(words), lexicon };
  })().catch(() => { wordsPromise = null; return { known: new Set(), lexicon: null }; });
  return wordsPromise;
}
// A new alias was taught: fetch the lexicon again next time, so the phrase is spotted from now on.
export function forgetKnownWords() { wordsPromise = null; }

// Debug logging (raw alternatives + chosen parse): on localhost, or with localStorage pharmiDebug = 1.
function debugOn() {
  try { return /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) || localStorage.getItem('pharmiDebug') === '1'; }
  catch (e) { return false; }
}

// What the last chosen reading spotted by sound ([{ say, heard, score, tier, alias }]): the order flow reads it
// once (takeSpots) to ask when a brand was only roughly heard and to learn the heard phrase as an alias.
let lastSpots = [];
export function takeSpots() { const s = lastSpots; lastSpots = []; return s; }

async function matchMany(queries) {
  const res = await api('/api/match/batch', { method: 'POST', body: { queries } });
  if (res.status !== 200) throw new Error(res.data && res.data.error || 'match');
  return res.data.results || [];
}

// Is this (part of an) utterance a plain order that the normal flow would match?
export function orderLike(text) {
  if (!text || state.scan || sheetActive() || state.check || state.newItem) return false;
  const q = state.questions[0];
  if (q && q.type !== 'name') return false;            // "doosra", "teen", "haan" answer the question
  if (P.detectVoiceMode(text) || P.detectCommand(text) || P.detectQuery(text) || P.detectRepeat(text) ||
      P.detectStockIn(text) || P.detectNewItem(text) || P.detectCheck(text) || P.detectDoseFor(text)) return false;
  const route = P.routeCommand(text);
  if (route && !['customer', 'doctor', 'payment', 'discount'].includes(route.action)) return false;
  if (P.detectCounter(text)) return false;
  return P.parseOrder(text).length > 0;
}

// The text to handle. alts: per final result [{ transcript, confidence }] (from voice/recognition.js), or none.
export async function pickReading(text, alts) {
  const heard = String(text == null ? '' : text).trim();
  lastSpots = [];
  try {
    if (!orderLike(heard)) return heard;
    const chunks = Array.isArray(alts) && alts.length ? alts : [[{ transcript: heard, confidence: 1 }]];
    const { known, lexicon } = await loadKnownWords();
    const parts = [];
    const spots = [];
    let changed = false;
    for (const chunk of chunks) {
      const list = (chunk || []).filter(a => a && a.transcript);
      if (!list.length) continue;
      const first = list[0].transcript;
      // Commands said in the same breath ("... haan") stay as heard.
      if (!orderLike(first)) { parts.push(first); continue; }
      const best = await P.chooseReading(list, { known, lexicon, matchMany });
      if (debugOn()) console.debug('[reading] alternatives', JSON.stringify(list), '-> chose', JSON.stringify(best.text),
        'parse', JSON.stringify(P.parseOrder(best.text).map(s => [s.spokenName, s.strength, s.qty, s.unit])), 'spots', JSON.stringify(best.spots), best.candidates);
      if (best.text !== first) changed = true;
      parts.push(best.text || first);
      spots.push(...(best.spots || []));
    }
    lastSpots = spots;
    return changed ? parts.join(' ').trim() : heard;
  } catch (e) {
    if (debugOn()) console.debug('[reading] kept what was heard:', e && e.message);
    return heard;
  }
}
