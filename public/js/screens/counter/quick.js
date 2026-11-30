/*
 * screens/counter/quick.js — "Kitna hua?": the big total while the chemist calculates. Sales save themselves as
 * quick sales (state/counter.js decides when); Undo or "Bill do" for 10 s in the Undo toast, 30 min on Today.
 */
import * as C from '../../state/counter.js';
import { getLang, t } from '../../i18n/index.js';
import { resetBill } from './flow.js';
import { clearInsights, finishReply, warningText } from './order.js';
import { render } from './render.js';
import { withUndo } from './undo.js';
import { showSavedPill } from '../panel.js';
import { api } from '../../services/api.js';
import { addLine, lineAmount, packsNeeded, removeLine } from '../../state/bill.js';
import { pref } from '../../state/prefs.js';
import { clearSaleScreen, createNextCustomer, restoreSale, snapshotSale } from '../../state/sale.js';
import { emit, sheetActive, state, ui } from '../../state/store.js';
import { Chip, EmptyState, fill, hideUndo, showToast, showUndo } from '../../ui/components/index.js';
import { $, button, clear, el, enqueue } from '../../ui/dom.js';
import { displayName, formatQty, money, shortName } from '../../ui/format.js';
import { setView } from '../../ui/shell.js';
import { confirmCtl, feedback } from '../../voice/commands.js';
import { say, stopSpeaking } from '../../voice/reply.js';
import { setCustomer } from './people.js';
import { setDoctor } from './checkout.js';

// The counter is the main screen unless Settings say "Bill"; a "Bill do" conversion uses the bill screens.
export const counterActive = () => pref('mainScreen') !== 'bill' && !sheetActive() && !state.saved &&
  state.step === 'bill' && !state.convertFrom && !state.check;

// Exact sum of the lines; the shown total (nearest ₹1, or paise with "none"); the rounded one (₹5 / ₹10).
export function counterTotals() {
  const exact = state.lines.reduce((a, l) => a + lineAmount(l), 0);
  const mode = pref('round');
  const shown = C.roundTotal(exact, mode === 'none' ? 'none' : '1');
  const rounded = C.roundTotal(exact, mode);
  return { exact, shown, rounded, approx: (mode === '5' || mode === '10') && rounded !== shown };
}
export const rupees = n => '₹' + (Number.isInteger(n) ? n.toLocaleString('en-IN') : n.toFixed(2));

// The total the counter shows (rounded as set), as a number.
export function counterAmount() {
  const tot = counterTotals();
  return tot.approx ? tot.rounded : Math.round(tot.shown);
}

// "₹267" on screen, "दो सौ सड़सठ" aloud (the total is not sensitive).
export function counterTotalPart() {
  const tot = counterTotals();
  const amount = tot.approx ? tot.rounded : Math.round(tot.shown);
  const lang = getLang();
  const words = C.numberWords(amount, lang === 'hinglish' ? 'hi' : lang);
  return { text: (tot.approx ? '≈ ' : '') + rupees(tot.approx ? tot.rounded : tot.shown), speech: lang === 'en' ? amount + ' rupees' : words };
}

// An item whose stock left is only expired: never auto-saved (the red warning waits for the chemist).
export function sellableOf(item) {
  const now = Date.now();
  const batches = Array.isArray(item.batches) ? item.batches : (item.stock > 0 ? [{ expiry: item.expiry, qty: item.stock }] : []);
  return batches.filter(b => {
    const m = /^(\d{4})-(\d{1,2})/.exec(b.expiry || '');
    return !m || new Date(+m[1], +m[2], 0).getTime() >= now - 86400000;
  }).reduce((a, b) => a + (Number(b.qty) || 0), 0);
}
export const expiredLines = () => state.lines.filter(l => packsNeeded(l) > sellableOf(l.item) + 1e-9 && l.item.stock >= packsNeeded(l));

// Saves a quick sale when the counter rules say so (state/counter.js).
export const autoSave = C.createAutoSave({
  settings: () => { const ms = Number(pref('autoSaveSec')) * 1000 || 60000; return { idleMs: ms, pendingMs: ms }; },
  status: () => ({ lines: counterActive() ? state.lines.length : 0, pending: state.questions.length, expired: expiredLines().length }),
  // From the inactivity timer the save waits its turn behind anything being said; otherwise it runs at once.
  save: opts => (opts.reason === 'idle' ? enqueue(() => saveQuick(opts)) : saveQuick(opts)),
  onBlocked: reason => { if (reason === 'expired') render(); }
});

export let lastLinesKey = '';
// Draw the counter: big total, small lines, red expired warning, top-seller chips.
export function renderCounter() {
  const card = $('counter-card');
  if (!card) return;
  renderModeLabels();
  const active = counterActive();
  const key = state.lines.map(l => l.item.id + ':' + l.qty + ':' + l.unit).join('|');
  if (active && key !== lastLinesKey) { if (state.lines.length) autoSave.changed(); }
  lastLinesKey = key;
  if (!active) return;
  const tot = counterTotals();
  $('counter-total').textContent = rupees(tot.shown);
  $('counter-approx').hidden = !tot.approx;
  $('counter-approx').textContent = '≈ ' + rupees(tot.rounded);
  const list = $('counter-lines');
  clear(list);
  const expired = expiredLines();
  state.lines.forEach(line => {
    const bad = expired.includes(line);
    const li = el('li', bad ? 'counter-line expired' : 'counter-line');
    li.appendChild(el('span', 'cl-name', displayName(line.item)));
    li.appendChild(el('span', 'cl-qty', '× ' + formatQty(line.qty) + (line.unit === 'tab' ? ' ' + t('tablet') : '')));
    li.appendChild(el('span', 'cl-amount', money(lineAmount(line))));
    const x = button('cl-remove', '×', () => { withUndo(t('removed', { name: displayName(line.item) }), () => removeLine(line.key)); return finishReply(); });
    x.setAttribute('aria-label', t('removeItem', { name: displayName(line.item) }));
    li.appendChild(x);
    list.appendChild(li);
  });
  const warn = $('counter-expired');
  warn.hidden = !expired.length;
  warn.textContent = expired.length ? '🔴 ' + t('counterExpired', { names: expired.map(l => shortName(l.item)).join(', ') }) : '';
  const dose = $('counter-warn');
  dose.hidden = !state.warnings.length || !state.lines.length;
  dose.textContent = state.warnings.length ? '⚠️ ' + state.warnings.map(warningText).join(' · ') : '';
  const empty = $('counter-empty');
  empty.hidden = state.lines.length > 0;
  if (!empty.firstChild) fill(empty, EmptyState({ icon: 'mic', title: t('counterHint') }));
  else empty.querySelector('.empty-title').textContent = t('counterHint');
  // Next customer also clears a counter that has only a question or a caption left on it.
  $('btn-counter-next').disabled = !state.lines.length && !state.questions.length && !hasCaption();
  $('btn-counter-bill').disabled = !state.lines.length;
}

// The big card's title: "Total" / "Kitna hua?" / "कितना हुआ?".
export function renderModeLabels() {
  const title = $('counter-title');
  if (title) title.textContent = t('tabCounter');
}

// Top sellers as one-tap chips (the server counts what sold most).
export async function loadTopSellers() {
  const box = $('counter-chips');
  if (!box) return;
  const res = await api('/api/top-sellers?limit=8');
  clear(box);
  (res.status === 200 ? res.data.items : []).forEach(({ item }) => {
    box.appendChild(Chip({ label: shortName(item), aria: t('addOne', { name: displayName(item) }),
      onClick: () => enqueue(() => { addLine(item, 1, 'pack'); feedback('+ ' + shortName(item)); return finishReply(); }) }));
  });
}

const hasCaption = () => { const h = $('heard'), r = $('reply'); return !!((h && h.dataset && h.dataset.filled === '1') || (r && r.textContent)); };

// The whole counter back to an empty sale: lines, questions (with their Skip cards), a waiting "haan?",
// the caption and "You said", the total, discount / customer / doctor, open rows. Nothing more is said.
export function resetCounter() {
  stopSpeaking();
  confirmCtl.cancel();
  resetBill();
  clearSaleScreen(document);
  lastLinesKey = '';
}

// "Agla" / "next" / "ho gaya" / the "Next customer" button: a sale with lines is saved once as a quick sale
// (a question left open is skipped with its item), then the counter is reset; an empty counter is only reset.
const nextCtl = createNextCustomer({
  stopSpeech: () => stopSpeaking(),
  hasLines: () => state.lines.length > 0,
  blocked: () => (expiredLines().length ? 'expired' : null),
  // An automatic save already running finishes first; then this sale (if any lines are left) is saved.
  save: async () => {
    if (saveInFlight) await saveInFlight;
    return state.lines.length ? saveQuick({ skipPending: true, reason: 'next' }) : false;
  },
  reset: () => resetCounter()
});
export async function counterNext() {
  const out = await nextCtl.run();
  if (out.blocked === 'expired') { render(); return say(t('counterExpired', { names: expiredLines().map(l => shortName(l.item)).join(', ') }), false, true); }
  return out;
}

// Save the counter as a quick sale (type "quick", cash, no customer bill). skipPending: an unanswered
// question is dropped with its item ("1 item skipped"). Resolves to the saved bill (truthy), or false.
let saveInFlight = null;
export function saveQuick(opts) {
  if (saveInFlight) return saveInFlight.then(() => false);   // one save at a time: never the same sale twice
  saveInFlight = saveQuickOnce(opts).finally(() => { saveInFlight = null; });
  return saveInFlight;
}
async function saveQuickOnce(opts) {
  if (!counterActive() || !state.lines.length) return false;
  const snap = snapshotSale(state);                          // Undo puts these lines back on screen
  let skipped = 0;
  if (opts && opts.skipPending && state.questions.length) {
    skipped = state.questions.length;
    const waiting = new Set(state.questions.filter(q => q.type === 'qty').map(q => q.lineKey));
    state.lines = state.lines.filter(l => !waiting.has(l.key));
    state.questions = [];
  }
  if (!state.lines.length) { render(); return false; }
  const body = { type: 'quick', lines: state.lines.map(l => ({ id: l.item.id, qty: l.qty, unit: l.unit })) };
  const res = await api('/api/bills', { method: 'POST', body });
  if (res.status === 201) {
    state.lines = [];
    state.questions = [];
    clearInsights();
    ui.expandedKey = ui.cheaperKey = ui.doseEditKey = null;
    ui.stockDirty = true; emit('stock');
    render();
    state.lastQuick = { bill: res.data, at: Date.now(), snap };
    showSaleToast(res.data, skipped, snap);
    showSavedPill(res.data.total);
    loadTopSellers();
    emit('sales');
    return res.data;
  }
  if (res.status === 409) { showToast(res.data.error, 'warn'); render(); return false; }
  showToast(t('saveFailed'), 'error');
  return false;
}

// "Saved ₹267 · Undo · Bill do" for 10 seconds (the Undo toast above the mic).
export function showSaleToast(bill, skipped, snap) {
  showUndo({
    text: t('saleSaved', { total: rupees(bill.total) }) + (skipped ? ' · ' + t('itemsSkipped', { n: skipped }) : ''),
    onUndo: () => enqueue(() => undoSale(bill, snap)),
    actions: [{ label: t('billDo'), onClick: () => enqueue(() => billFromSale(bill)) }]
  });
}

// Undo: the sale is deleted, its stock goes back, and (when the counter is still empty) its lines are back on screen.
export async function undoSale(bill, snap) {
  stopSpeaking();
  if (state.lastQuick && state.lastQuick.bill.billNo === bill.billNo) { snap = snap || state.lastQuick.snap; state.lastQuick = null; }
  const res = await api('/api/bills/' + encodeURIComponent(bill.billNo), { method: 'DELETE' });
  hideUndo();
  if (res.status !== 200) { showToast(res.data.error || t('error'), 'error'); return; }
  if (snap && !state.lines.length && !state.saved) {
    restoreSale(state, snap, { customer: setCustomer, doctor: setDoctor });
    autoSave.reset();
    render();
  }
  ui.stockDirty = true; emit('stock');
  showToast(t('saleUndone', { total: rupees(bill.total) }), 'ok');
  loadTopSellers();
  emit('sales');
}

// "Bill do": the saved quick sale opens in Checkout as a customer bill (same sale; stock is not taken twice).
export async function billFromSale(bill) {
  hideUndo();
  const items = await Promise.all(bill.lines.map(l => api('/api/stock/' + encodeURIComponent(l.id))));
  resetBill();
  bill.lines.forEach((l, i) => { if (items[i].status === 200) addLine(items[i].data, l.qty, l.unit || 'pack'); });
  if (!state.lines.length) return;
  state.convertFrom = bill.billNo;
  state.step = 'checkout';
  setView('counter');
  render();
}
