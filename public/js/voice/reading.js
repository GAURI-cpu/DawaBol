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

// Brand words for re-splitting (common counter brands + what the shop receives and sells), once a session.
export function loadKnownWords() {
  if (wordsPromise) return wordsPromise;
  wordsPromise = (async () => {
    const res = await api('/api/match/words');
    const words = res.status === 200 && Array.isArray(res.data.words) ? res.data.words : [];
    if (!words.length) wordsPromise = null;   // try again next time
    return new Set(words);
  })().catch(() => { wordsPromise = null; return new Set(); });
  return wordsPromise;
}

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
  try {
    if (!orderLike(heard)) return heard;
    const chunks = Array.isArray(alts) && alts.length ? alts : [[{ transcript: heard, confidence: 1 }]];
    const known = await loadKnownWords();
    const parts = [];
    let changed = false;
    for (const chunk of chunks) {
      const list = (chunk || []).filter(a => a && a.transcript);
      if (!list.length) continue;
      const first = list[0].transcript;
      // Commands said in the same breath ("... haan") stay as heard.
      if (list.length === 1 && P.respell(first, known).length === 1) { parts.push(first); continue; }
      if (!orderLike(first)) { parts.push(first); continue; }
      const best = await P.chooseReading(list, { known, matchMany });
      if (best.candidates.length > 1) console.debug('[reading] chose', JSON.stringify(best.text), 'from', best.candidates);
      if (best.text !== first) changed = true;
      parts.push(best.text || first);
    }
    return changed ? parts.join(' ').trim() : heard;
  } catch (e) {
    console.debug('[reading] kept what was heard:', e && e.message);
    return heard;
  }
}
