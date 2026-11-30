/*
 * screens/counter/order.js — one spoken order → bill lines: matching, salt requests, company lists, cheaper same-salt swaps, double-dose checks, the closing reply.
 */
import * as P from '../../parser/index.js';
import { t } from '../../i18n/index.js';
import { confirmBill } from './checkout.js';
import { resetBill } from './flow.js';
import { printBill } from './invoice.js';
import { promptFor } from './questions.js';
import { autoSave, counterActive, counterAmount, counterTotalPart } from './quick.js';
import { render } from './render.js';
import { withUndo } from './undo.js';
import { confirmNewItem } from '../stock/newitem.js';
import { cancelStockIn, confirmStockIn, stockInPrompt } from '../stock/stockin.js';
import { api } from '../../services/api.js';
import { addFromSegment, billTotal, lineAmount, removeLine } from '../../state/bill.js';
import { state, ui } from '../../state/store.js';
import { showToast } from '../../ui/components/index.js';
import { displayName, money, round2, shortName } from '../../ui/format.js';
import { confirmCtl } from '../../voice/commands.js';
import { say, secret } from '../../voice/reply.js';
import { takeSpots } from '../../voice/reading.js';
import { addedSentence, replyPart } from '../../voice/replyText.js';
import { getLang } from '../../i18n/index.js';

/* ================================================================ *
 * Matching spoken medicines
 * ================================================================ */

// Ask the server for the best matches for one spoken medicine. Returns the list, or null on error.
export async function fetchMatch(segment) {
  const qs = 'q=' + encodeURIComponent(segment.spokenName) + '&strength=' + encodeURIComponent(segment.strength || '');
  const res = await api('/api/match?' + qs);
  if (res.status !== 200) { showToast(res.data.error || t('error'), 'error'); return null; }
  return res.data.results || [];
}

// Use the match result for one segment: add a line, or ask a question.
// A spoken name that sounds more like an ingredient than any brand ("paracetamol 650")
// becomes a salt request: "Paracetamol 650 — kaunsa brand?".
export async function applyMatch(segment, candidates, saltNames) {
  const top = candidates && candidates[0];
  if (!(top && top.learned)) {
    const salt = P.matchSaltName(segment.spokenName, saltNames);
    const brandScore = top ? P.similarity(P.phon(segment.spokenName), P.phon(top.item.brand)) : 0;
    if (salt && salt.score >= 0.8 && salt.score >= brandScore) return askSalt(segment, salt.name);
  }
  if (!candidates) return;
  // A brand spotted only roughly by sound ("pandey" -> Pan-D): ask unless the shop stocks it; the words as
  // heard are matched too, so their own best medicine is one of the options.
  let heardCandidates = null;
  const spot = segment.spot;
  if (spot && !spot.alias && spot.score < 1 && spot.heard && P.normalize(spot.heard) !== segment.spokenName) {
    heardCandidates = await fetchMatch({ spokenName: spot.heard, strength: segment.strength });
  }
  let d = P.decideSpoken(candidates, segment, heardCandidates);

  // A tie where exactly one option is already on this bill: the chemist means that one.
  if (d.status === 'choose') {
    const onBill = d.options.filter(o => state.lines.some(l => l.item.id === o.id));
    if (onBill.length === 1) d = { status: 'ok', item: onBill[0] };
  }

  if (d.status === 'ok') {
    addFromSegment(d.item, segment, false);
  } else if (d.status === 'choose') {
    // unsure: the best guess first, added only on "haan" or a tap ("Dolo 650 — yahi?").
    // inStockIds: the options this shop has, marked "in stock" on the card (they come first).
    const inStockIds = (candidates || []).concat(heardCandidates || []).filter(c => c.inStock).map(c => c.item.id);
    state.questions.push({ id: ui.nextQuestionId++, saleId: state.saleId, type: 'choose', segment, options: d.options, unsure: !!d.unsure, inStockIds });
  } else {
    showToast(t('notFound', { name: segment.spokenName }), 'warn');
    if (d.options && d.options.length) {
      state.questions.push({ id: ui.nextQuestionId++, saleId: state.saleId, type: 'notfound', segment, options: d.options.slice(0, 3) });
    }
  }
}

// Match every spoken medicine at once, then add them in the order they were said.
export async function addSegments(segments) {
  state.focus = 'bill';
  state.step = 'bill';          // new medicines: show them on the Bill step
  // A new order: the "Kaun sa?" / "yahi?" cards still open from an earlier utterance are dropped (nothing was
  // added for them), so an old "Dozpanta Injection — yahi?" never lingers under the new medicines.
  state.questions = state.questions.filter(q => !((q.type === 'choose' || q.type === 'notfound') && !q.target));
  const spots = takeSpots();
  for (const sg of segments) { const sp = P.spotFor(sg, spots); if (sp) sg.spot = sp; }
  const [results, saltNames] = await Promise.all([
    Promise.all(segments.map(sg => (sg.spokenName && !sg.needName ? fetchMatch(sg) : null))), loadSaltNames()]);
  for (let i = 0; i < segments.length; i++) {
    const sg = segments[i];
    // "do patte" with no medicine: never matched from almost nothing — ask, keeping the quantity.
    if (sg.needName) { askName(sg); continue; }
    // "Cipla wala" with no medicine name: offer that company's medicines instead of "Could not find".
    if (!sg.spokenName) { if (sg.company) await companyQuestion(sg.company, sg.maker, true); continue; }
    await applyMatch(sg, results[i], saltNames);
  }
}

// "Kaunsi dawai? (quantity: 2 patte)": the answer gets this quantity.
export function askName(segment) {
  state.questions.push({ id: ui.nextQuestionId++, saleId: state.saleId, type: 'name', segment, options: [] });
}

/* ================================================================ *
 * Salt intelligence
 * ================================================================ */

export let saltNamesPromise = null;

// The list of ingredient names, fetched once and kept for this browser session.
export function loadSaltNames() {
  if (saltNamesPromise) return saltNamesPromise;
  saltNamesPromise = (async () => {
    try {
      const cached = JSON.parse(window.sessionStorage.getItem('pharmi_saltNames') || 'null');
      if (Array.isArray(cached) && cached.length) return cached;
    } catch (e) { /* storage blocked */ }
    const res = await api('/api/salts/names');
    const names = res.status === 200 && Array.isArray(res.data.names) ? res.data.names : [];
    if (names.length) {
      try { window.sessionStorage.setItem('pharmi_saltNames', JSON.stringify(names)); } catch (e) { /* ignore */ }
    } else {
      saltNamesPromise = null;   // try again next time
    }
    return names;
  })();
  return saltNamesPromise;
}

// "paracetamol" -> "Paracetamol"
export function titleCase(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }

// The cheapest option that is in stock (or the cheapest overall if none are).
export function cheapestOf(options) {
  const inStock = options.filter(o => o.stock > 0);
  return (inStock.length ? inStock : options).reduce((a, b) => (b.price < a.price ? b : a));
}

// Ask which brand, for a salt request like "Paracetamol 650".
// "Azithromycin 500 Cipla wala": only that company's brands (all brands if it has none).
export async function askSalt(segment, ingredient) {
  const strength = segment.strength || '';
  let label = titleCase(ingredient) + (strength ? ' ' + strength : '');
  const query = '/api/salt?q=' + encodeURIComponent(ingredient) + '&strength=' + encodeURIComponent(strength);
  let res = null;
  if (segment.maker) {
    res = await api(query + '&maker=' + encodeURIComponent(segment.maker));
    const mine = res.status === 200 ? res.data.items || [] : [];
    if (mine.length === 1) { addFromSegment(mine[0], segment, false); return; }   // just one: no need to ask
    if (mine.length) label += ' · ' + segment.company;
    else { showToast(t('companyBrandNone', { company: segment.company, salt: label }), 'warn'); res = null; }
  }
  if (!res) res = await api(query);
  const items = res.status === 200 ? res.data.items || [] : [];
  if (!items.length) { showToast(t('notFound', { name: label }), 'warn'); return; }
  state.questions.push({
    id: ui.nextQuestionId++, saleId: state.saleId, type: 'choose', segment, options: items.slice(0, 5),
    // "N brand hain" counts plain single-salt medicines, not every combination that contains it.
    salt: { name: ingredient, label, total: res.data.plainTotal || res.data.total || items.length }
  });
}

// A company's medicines in stock (top 20) as a choice question. bare = only the company was said
// ("Cipla wala" -> "Cipla ki dawai dikhaun?"); otherwise it was a stock question ("Cipla ka stock").
// Returns the question, or null when the company has nothing in stock.
export async function companyQuestion(name, maker, bare) {
  const res = await api('/api/company?maker=' + encodeURIComponent(maker) + '&limit=20');
  if (res.status !== 200) { showToast(res.data.error || t('error'), 'error'); return null; }
  if (!res.data.items.length) { say(t('companyNone', { name }), false, true); return null; }
  state.questions = state.questions.filter(q => !q.company);       // one company list at a time
  const q = {
    id: ui.nextQuestionId++, saleId: state.saleId, type: 'choose', options: res.data.items,
    company: { name, bare, inStock: res.data.inStock },
    segment: { spokenName: name, strength: '', qty: 1, unit: 'pack', qtyMissing: true, raw: name }
  };
  state.questions.unshift(q);
  return q;
}

// "Cipla ka stock" / "Cipla wala": show the list and say the question.
export async function showCompany(query) {
  if (state.saved) resetBill();
  state.info = null;
  state.focus = 'bill';
  state.step = 'bill';
  const q = await companyQuestion(query.company, query.maker, query.bare);
  render();
  if (q) say(spokenPrompt(q), false, !query.bare);   // "Cipla: 1988 medicines in stock" is a stock count
}

// What is said out loud for a question (salt questions also say how many brands and the cheapest).
export function spokenPrompt(q) {
  if (q.salt) {
    const c = cheapestOf(q.options);
    return t('saltSay', { salt: q.salt.label, n: q.salt.total, name: displayName(c), price: money(c.price) });
  }
  return promptFor(q);
}

// Load cheaper same-salt medicines for a line (once per item).
export async function loadSubs(line) {
  if (line.subsFor === line.item.id) return;
  line.subsFor = line.item.id;
  const res = await api('/api/substitutes/' + encodeURIComponent(line.item.id));
  line.subs = res.status === 200 ? (res.data.substitutes || []).filter(x => x.saves > 0) : [];
}

// Swap a line to its cheapest same-salt medicine ("sasta wala" or the Badlein button).
export async function swapToCheaper(line) {
  if (!line) return say(t('billEmpty'));
  await loadSubs(line);
  const sub = line.subs && line.subs[0];
  if (!sub) { render(); return say(t('noCheaper'), false, true); }
  const before = lineAmount(line);
  const { saves, per, saltKey, ...item } = sub;   // keep only the stock item fields
  // Keep the same number of tablets: 2 strips of 15 -> 3 strips of 10.
  const oldSize = line.item.packSize || 1, newSize = item.packSize || 1;
  if (line.unit === 'pack' && oldSize !== newSize) line.qty = round2(line.qty * oldSize / newSize);
  line.item = item;
  line.subs = null;
  line.subsFor = null;
  const saved = round2(before - lineAmount(line));
  // The cheaper medicine may already be on the bill with the same unit: join the two lines.
  const twin = state.lines.find(l => l !== line && l.item.id === item.id && l.unit === line.unit);
  if (twin) { twin.qty = round2(twin.qty + line.qty); removeLine(line.key); }
  await refreshInsights();
  render();
  return say(t('swapped', { name: displayName(item), saves: money(saved) }), false, true);
}

// After any change: load cheaper options for new lines and re-check for double doses.
export async function refreshInsights() {
  await Promise.all(state.lines.map(loadSubs));
  const ids = [...new Set(state.lines.map(l => l.item.id))];
  const key = ids.slice().sort().join(',');
  if (key === state.lastCheckKey) return;
  state.lastCheckKey = key;
  if (ids.length < 2) { state.warnings = []; return; }
  const res = await api('/api/check', { method: 'POST', body: { ids } });
  state.warnings = res.status === 200 ? res.data.warnings || [] : [];
}

// Forget warnings (new bill).
export function clearInsights() {
  state.warnings = [];
  state.spokenWarnings.clear();
  state.lastCheckKey = '';
}

// "Dhyan dein: Paracetamol 3 dawaiyon mein hai (Crocin Advance, Dolo 650, Combiflam)"
export function warningText(w) {
  const names = w.ids.map(id => {
    const line = state.lines.find(l => l.item.id === id);
    return line ? shortName(line.item) : id;
  });
  return t('doseWarning', { salt: titleCase(w.ingredient), n: names.length, names: names.join(', ') });
}

/* ================================================================ *
 * Commands and confirm
 * ================================================================ */

export async function runCommand(cmd) {
  if (cmd === 'confirm') {
    if (state.newItem) return confirmNewItem();
    if (state.stockIn.length && (state.focus === 'stockin' || !state.lines.length)) return confirmStockIn();
    return confirmBill();
  }
  if (cmd === 'cancel') {
    if (state.newItem) { state.newItem = null; render(); return say(t('cancelled')); }
    if (state.stockIn.length && (state.focus === 'stockin' || !state.lines.length)) { cancelStockIn(); return say(t('stockInCancelled')); }
    if (state.lines.length) { confirmCtl.ask({ action: 'newBill', destructive: true }); showToast('⚠️ ' + t('confirmAsk'), 'warn'); return say(t('confirmAsk')); }
    resetBill(); return say(t('cancelled'));
  }
  if (cmd === 'cheaper') return swapToCheaper(state.lines[state.lines.length - 1]);
  if (cmd === 'print') return printBill();
  if (cmd === 'removeLast') {
    const last = state.lines[state.lines.length - 1];
    if (!last) return say(t('billEmpty'));
    withUndo(t('removed', { name: displayName(last.item) }), () => removeLine(last.key));
    await refreshInsights();
    render();
    return say(t('removedLast'));
  }
}

// The closing reply: ask the next question, or read the total.
// A double-dose warning is spoken once per ingredient per bill; the banner stays on screen.
export async function finishReply(lead) {
  await refreshInsights();
  render();
  // "Crocin 500 expired hai — dusra batch dekhiye": said first, on every reply path, and shown as a toast.
  const expiry = (state.expiryNotes || []).map(item => t('expiredAdded', { name: shortName(item) }));
  state.expiryNotes = [];
  expiry.forEach(msg => showToast(msg, 'warn'));
  const expiryParts = expiry.map(text => ({ text }));
  // What was added since the last reply, merged per medicine: said once, in one sentence.
  const added = [];
  for (const a of state.justAdded || []) {
    const same = added.find(x => x.item.id === a.item.id && x.unit === a.unit);
    if (same) same.qty += a.qty; else added.push(Object.assign({}, a));
  }
  state.justAdded = [];
  const lang = getLang();
  let text = '', addedPart = null;
  if (state.questions.length) text = spokenPrompt(state.questions[0]);
  else if (state.stockIn.length && (state.focus === 'stockin' || !state.lines.length)) text = stockInPrompt();
  else if (state.lines.length && added.length) addedPart = replyPart(l => addedSentence(added, billTotal(), l), lang);
  else if (state.lines.length) {
    const n = state.lines.length;
    text = t(n === 1 ? 'summaryOne' : 'summary', { n, total: money(billTotal()) });
  }
  // The counter says only the total ("do sau sadsath"); questions are still asked.
  if (counterActive() && !state.questions.length) autoSave.questionsCleared();
  if (counterActive() && state.lines.length && !state.questions.length) {
    // "डोलो 650, 2 पत्ते जोड़ दिए, कुल ₹66।" — or only the total when nothing new was added.
    say(expiryParts.concat(added.length ? [replyPart(l => addedSentence(added, counterAmount(), l), lang)] : [counterTotalPart()]));
    autoSave.totalShown();
    return;
  }
  if (counterActive() && state.questions.length) autoSave.questionAsked();
  const fresh = state.warnings.filter(w => !state.spokenWarnings.has(w.ingredient));
  fresh.forEach(w => state.spokenWarnings.add(w.ingredient));
  // lead: text or parts (a doctor's name is sensitive); double-dose warnings are sensitive.
  const leadParts = Array.isArray(lead) ? lead : (typeof lead === 'string' && lead ? [{ text: lead }] : []);
  const parts = expiryParts.concat(leadParts, addedPart ? [addedPart] : text ? [{ text }] : [], fresh.map(w => secret(warningText(w))));
  say(parts, !parts.length);
}
