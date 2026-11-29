/*
 * screens/counter/check.js — parchi check: read a prescription aloud, see stock, the batch to give (FEFO) and same-salt options, then bill it.
 */
import * as P from '../../parser/index.js';
import { t } from '../../i18n/index.js';
import { resetBill } from './flow.js';
import { finishReply, spokenPrompt, titleCase } from './order.js';
import { dropQuestion } from './questions.js';
import { render } from './render.js';
import { renderSheet, scheduleSheetSave, sheetReadback } from '../stock/sheet.js';
import { api } from '../../services/api.js';
import { addLine } from '../../state/bill.js';
import { state, ui } from '../../state/store.js';
import { showToast } from '../../ui/components/index.js';
import { $, button, clear, el } from '../../ui/dom.js';
import { formatQty, money, monthYear, monthYearLong, numberWord, shortName, unitWord } from '../../ui/format.js';
import { say, secret } from '../../voice/reply.js';

/* ================================================================ *
 * Parchi check: read a prescription, see what is in stock, then bill it
 * ================================================================ */

// state.check = { reading, rows: [{ key, spokenName, strength, qty, unit, status, availability, chosenAlt }] }
export let nextCheckKey = 1;

export async function startCheck(rest) {
  if (state.saved) resetBill();
  state.check = { reading: true, rows: [] };
  state.questions = state.questions.filter(q => q.target !== 'check');
  state.info = null;
  state.step = 'bill';
  if (rest) return addCheckItems(rest);
  render();
  return say(t('checkStartSay'));
}

// One utterance while reading: every medicine in it goes on the check list (not the bill).
export async function addCheckItems(text) {
  const segs = P.parse(text).filter(sg => sg.spokenName);
  if (!segs.length) return say(t('notUnderstood'));
  const res = await api('/api/check-availability', { method: 'POST', body: { items: segs.map(sg => ({
    spokenName: sg.spokenName, strength: sg.strength, maker: sg.maker || '', company: sg.company || '',
    qty: sg.qtyMissing ? null : sg.qty, unit: sg.unit })) } });
  if (res.status !== 200) { showToast(res.data.error || t('error'), 'error'); return; }
  res.data.results.forEach((r, i) => {
    const sg = segs[i];
    const row = { key: nextCheckKey++, spokenName: sg.spokenName, strength: sg.strength, qty: sg.qtyMissing ? null : sg.qty,
      unit: sg.unit, status: r.status, availability: r.availability || null, chosenAlt: null };
    state.check.rows.push(row);
    if (r.status === 'choose') {
      const q = { id: ui.nextQuestionId++, saleId: state.saleId, type: 'choose', target: 'check', rowKey: row.key, segment: sg, options: r.options, unsure: !!r.unsure };
      if (r.salt) q.salt = { name: r.salt, label: titleCase(r.salt) + (sg.strength ? ' ' + sg.strength : ''), total: r.options.length };
      state.questions.push(q);
    }
  });
  render();
  if (state.questions.length) return say(spokenPrompt(state.questions[0]));
  return say(t('checkAddedSay', { n: segs.length }));
}

// A choice was made for a row: look its availability up by id.
export async function resolveCheckRow(key, id) {
  const row = state.check && state.check.rows.find(r => r.key === key);
  if (!row) return;
  const res = await api('/api/check-availability', { method: 'POST', body: { items: [{ id, qty: row.qty }] } });
  if (res.status === 200 && res.data.results[0]) {
    row.status = 'ok';
    row.availability = res.data.results[0].availability;
  }
}

// Skip a check / sheet question: the row stays "not found" (check) or becomes a new item (sheet).
export async function skipQuestion(q) {
  dropQuestion(q);
  if (q.target === 'sheet') {
    const row = state.sheet.rows.find(r => r.key === q.rowKey);
    if (row) { row.isNew = true; row.itemId = ''; }
    renderSheet();
    scheduleSheetSave();
    render();
    return say(row ? sheetReadback(row) : t('sheetNext'));
  }
  const row = state.check && state.check.rows.find(r => r.key === q.rowKey);
  if (row) row.status = 'notfound';
  render();
  return checkReply();
}

// After a choice: the next question, "next medicine?", or the summary once reading has ended.
export function checkReply() {
  render();
  const next = state.questions.find(q => q.target === 'check');
  if (next) { say(spokenPrompt(next)); return 'done'; }
  if (state.check && state.check.reading) { say(t('checkNextSay')); return 'done'; }
  sayCheckSummary();
  return 'done';
}

// "Bas" / "ho gaya": reading is over; show and say the summary.
export function endCheck() {
  state.check.reading = false;
  render();
  const next = state.questions.find(q => q.target === 'check');
  if (next) return say(spokenPrompt(next));
  return sayCheckSummary();
}

export const canGive = r => !!(r.availability && r.availability.sellable > 0);
export function checkCounts() {
  const rows = state.check ? state.check.rows : [];
  const avail = rows.filter(canGive);
  const soon = avail.filter(r => r.availability.give && r.availability.give.status === 'soon');
  const out = rows.filter(r => !canGive(r) && r.status !== 'choose');
  return { n: rows.length, ok: avail.length, soon: soon.length, out: out.length, avail, soonRows: soon, outRows: out };
}
export const rowName = r => (r.availability ? shortName(r.availability) : titleCase(r.spokenName || ''));

// "Teen dawai hain. Pan-D ka batch 18 din mein expire hoga, wahi pehle dijiye. Ascoril khatam hai; same salt mein Ascoril Plus hai."
// The count is neutral; expiry, out-of-stock and same-salt details are sensitive.
export function sayCheckSummary() {
  const c = checkCounts();
  const parts = [{ text: t('sayAvail', { n: numberWord(c.ok) }) }];
  c.soonRows.forEach(r => parts.push(secret(t('sayExpSoon', { name: rowName(r), days: r.availability.give.daysLeft }))));
  c.outRows.forEach(r => {
    parts.push(secret(t(r.status === 'notfound' ? 'sayNotFound' : 'sayOut', { name: rowName(r) })));
    const alt = r.availability && r.availability.alternatives[0];
    if (alt) parts.push(secret(t('sayAlt', { alt: alt.name })));
  });
  return say(parts);
}

// "Dolo mat do": take one medicine off the check. Returns true when one was removed.
export function removeCheckRow(name) {
  const key = P.phon(name);
  let best = null, bestScore = 0.7;
  state.check.rows.forEach(r => {
    const sc = Math.max(P.similarity(key, P.phon(r.spokenName || '')), r.availability ? P.similarity(key, P.phon(r.availability.brand || '')) : 0);
    if (sc > bestScore) { best = r; bestScore = sc; }
  });
  if (!best) return false;
  state.check.rows = state.check.rows.filter(r => r !== best);
  state.questions = state.questions.filter(q => !(q.target === 'check' && q.rowKey === best.key));
  render();
  say(t('checkRemoved', { name: rowName(best) }));
  return true;
}

// "Bill bana do" / "sab de do": what can be given goes on the bill (the server takes the
// first-expiring batch); chosen same-salt medicines replace their row; the rest goes to "to order".
export async function checkToBill() {
  const pending = state.questions.find(q => q.target === 'check');
  if (pending) { render(); return say(spokenPrompt(pending)); }
  const plan = P.planCheckToBill(state.check.rows);
  let added = 0;
  for (const b of plan.bill) {
    const res = await api('/api/stock/' + encodeURIComponent(b.id));
    if (res.status === 200) { addLine(res.data, b.qty, b.unit); added++; }
  }
  if (plan.order.length) {
    await api('/api/reorder', { method: 'POST', body: { items: plan.order.map(o => ({ ...o, customer: state.customer })) } });
  }
  state.check = null;
  state.questions = state.questions.filter(q => q.target !== 'check');
  const lead = [{ text: t('checkBilled', { n: added }) }];
  if (plan.order.length) lead.push(secret(t('checkOrdered', { n: plan.order.length })));
  return finishReply(lead);
}

// "Pan-D kaunsa batch pehle dena hai?" -> "Batch PD552, December 2026 expiry, pehle wahi dijiye."
export async function answerBatch(x) {
  const res = await api('/api/check-availability', { method: 'POST', body: { items: [x] } });
  if (res.status !== 200) { showToast(res.data.error || t('error'), 'error'); return; }
  const r = res.data.results[0];
  if (r.status === 'choose') {
    const q = { id: ui.nextQuestionId++, saleId: state.saleId, type: 'choose', target: 'batch', segment: { spokenName: x.spokenName, strength: x.strength || '' }, options: r.options };
    state.questions.unshift(q);
    render();
    return say(spokenPrompt(q));
  }
  if (r.status !== 'ok') return say(t('notFound', { name: x.spokenName }));
  const a = r.availability;
  render();
  if (!a.give) return say(t(a.status === 'expired' ? 'batchExpiredOnly' : 'batchNone', { name: shortName(a) }), false, true);
  if (!a.give.expiry && !a.give.batch) return say(t('batchUnknown', { name: shortName(a) }), false, true);
  const exp = a.give.expiry ? monthYearLong(a.give.expiry) : '';
  return say(a.give.batch ? t('batchSay', { batch: a.give.batch, exp }) : t('batchSayNoCode', { exp }), false, true);
}

export const EXP_MARK = { expired: '🔴', soon: '🟠', watch: '🟡', ok: '✅', unknown: '' };

// The check card: summary, one row per medicine, same-salt alternatives, "Make bill".
export function renderCheck() {
  const card = $('check-card');
  if (!card) return;
  card.hidden = !state.check;
  if (!state.check) return;
  const c = checkCounts();
  $('check-summary').textContent = t('checkSummary', { n: c.n, ok: c.ok, soon: c.soon, out: c.out });
  $('check-hint').hidden = !state.check.reading;
  const list = $('check-list');
  clear(list);
  state.check.rows.forEach(r => {
    const a = r.availability;
    const level = r.status === 'choose' && !a ? 'choose' : r.status === 'notfound' && !a ? 'notfound' : a.status;
    const li = el('li', 'check-row check-' + level);
    const top = el('div', 'check-top');
    const name = el('div', 'check-name');
    name.appendChild(el('span', 'check-title', a ? a.name : titleCase(r.spokenName || '')));
    if (a && a.rx === true) { const rx = el('span', 'rx-tag', 'Rx'); rx.title = t('rxNeeded'); name.appendChild(rx); }
    if (a && a.company) name.appendChild(el('span', 'check-company', a.company));
    top.appendChild(name);
    const unit = a ? unitWord(a, 'pack', a.sellable) : '';
    const pill = level === 'in' ? `✅ ${formatQty(a.sellable)} ${unit}`
      : level === 'low' ? `⚠️ ${t('statusLow', { n: formatQty(a.sellable) })}`
      : level === 'expired' ? `❌ ${t('statusExpired')}`
      : level === 'out' ? `❌ ${t('statusOut')}`
      : level === 'choose' ? `… ${t('statusChoose')}` : `❓ ${t('statusNotFound')}`;
    top.appendChild(el('span', 'status-pill pill-' + level, pill));
    const rm = button('check-remove', '×', () => { removeCheckRow(r.spokenName || (a && a.brand) || ''); });
    rm.setAttribute('aria-label', t('removeItem', { name: a ? a.name : r.spokenName }));
    top.appendChild(rm);
    li.appendChild(top);
    if (a) {
      const meta = el('div', 'check-meta');
      if (a.give && (a.give.batch || a.give.expiry)) {
        const g = a.give;
        const days = g.daysLeft !== null ? ` (${t('daysLeft', { n: g.daysLeft })})` : '';
        const text = (g.batch ? t('giveBatch', { batch: g.batch }) : t('giveNext')) + (g.expiry ? ` · ${t('exp')} ${monthYear(g.expiry)}${days}` : '');
        meta.appendChild(el('span', 'give exp-' + g.status, `${EXP_MARK[g.status] || ''} ${text}`.trim()));
      }
      meta.appendChild(el('span', 'check-price', money(a.price)));
      if (r.qty) meta.appendChild(el('span', 'check-qty', `× ${formatQty(r.qty)}`));
      li.appendChild(meta);
      const expired = a.batches.filter(b => b.status === 'expired');
      if (expired.length) {
        li.appendChild(el('div', 'check-expired', `🔴 ${t('expiredBatches')}: ` +
          expired.map(b => `${b.batch || '—'} (${monthYear(b.expiry)}, ${formatQty(b.qty)})`).join(', ')));
      }
      if ((level === 'out' || level === 'expired') && a.alternatives.length) {
        const alts = el('div', 'check-alts');
        alts.appendChild(el('span', 'alts-label', t('sameSaltInStock')));
        a.alternatives.forEach(alt => {
          const chosen = r.chosenAlt && r.chosenAlt.id === alt.id;
          const b = button('alt-chip' + (chosen ? ' chosen' : ''), null, () => {
            r.chosenAlt = chosen ? null : alt;
            render();
          });
          b.setAttribute('aria-pressed', String(chosen));
          b.appendChild(el('span', 'alt-name', alt.name));
          b.appendChild(el('span', 'alt-meta', `${t('sameSalt')} · ${formatQty(alt.stock)} ${t('inStock')} · ${money(alt.price)}`));
          alts.appendChild(b);
        });
        if (r.chosenAlt) alts.appendChild(el('span', 'alt-note', t('sameSaltChosen', { name: r.chosenAlt.name })));
        li.appendChild(alts);
      }
    }
    list.appendChild(li);
  });
  $('btn-check-bill').disabled = !state.check.rows.length;
}
