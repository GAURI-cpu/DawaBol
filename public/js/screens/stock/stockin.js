/*
 * screens/stock/stockin.js — voice stock-in ("Stock aaya: Telma 40 bees patte …"): the green card on the Stock tab, confirm with "haan".
 */
import * as P from '../../parser/index.js';
import { getLang, t } from '../../i18n/index.js';
import { fetchMatch, finishReply, spokenPrompt } from '../counter/order.js';
import { askQty } from '../counter/questions.js';
import { render } from '../counter/render.js';
import { withUndo } from '../counter/undo.js';
import { api } from '../../services/api.js';
import { removeLine } from '../../state/bill.js';
import { emit, state, ui } from '../../state/store.js';
import { showToast } from '../../ui/components/index.js';
import { $, button, clear, el } from '../../ui/dom.js';
import { SPOKEN_NUMBERS, displayName, formatQty, money, shortName, unitWord } from '../../ui/format.js';
import { setView } from '../../ui/shell.js';
import { say } from '../../voice/reply.js';

/* ================================================================ *
 * Stock-in (purchase entry)
 * ================================================================ */

// Match every spoken item, then fill the green "Stock aaya" card (questions if unsure).
export async function startStockIn(segments) {
  state.info = null;
  state.focus = 'stockin';
  setView('stock', { pane: 'list' });
  const named = segments.filter(sg => sg.spokenName);
  if (!named.length) return say(t('notUnderstood'));
  const results = await Promise.all(named.map(fetchMatch));
  named.forEach((segment, i) => {
    const candidates = results[i];
    if (!candidates) return;
    const d = P.decide(candidates, segment);
    if (d.status === 'ok') addStockInLine(d.item, segment, false);
    else if (d.status === 'choose') state.questions.push({ id: ui.nextQuestionId++, type: 'choose', target: 'stockin', segment, options: d.options, unsure: !!d.unsure });
    else {
      showToast(t('notFound', { name: segment.spokenName }), 'warn');
      if (d.options && d.options.length) {
        state.questions.push({ id: ui.nextQuestionId++, type: 'notfound', target: 'stockin', segment, options: d.options.slice(0, 3) });
      }
    }
  });
  return finishReply();
}

// Put one bought item on the stock-in card (with its batch / expiry / price if said).
export function addStockInLine(item, segment, first) {
  state.focus = 'stockin';
  const line = {
    key: state.nextKey++, item, qty: segment.qtyMissing ? 1 : segment.qty, unit: segment.unit || 'pack',
    batch: segment.batch || '', expiry: segment.expiry || '', price: segment.price || null
  };
  state.stockIn.push(line);
  if (segment.qtyMissing) askQty(line, first);
  return line;
}

// "Teen item ka stock. Confirm karein?"
export function stockInPrompt() {
  const n = state.stockIn.length;
  const words = SPOKEN_NUMBERS[getLang()];
  const word = words && n <= 10 ? words[n] : String(n);
  return t('stockInAsk', { n: word.charAt(0).toUpperCase() + word.slice(1) });
}

export function cancelStockIn() {
  state.stockIn = [];
  state.focus = 'bill';
  state.questions = state.questions.filter(q => q.target !== 'stockin');
  render();
}

// Save the stock-in card on the server and say the new stock of up to 3 items.
export async function confirmStockIn() {
  if (state.questions.length) { render(); return say(spokenPrompt(state.questions[0])); }
  const lines = state.stockIn.map(l => {
    const line = { id: l.item.id, qty: l.qty, unit: l.unit };
    if (l.batch) line.batch = l.batch;
    if (l.expiry) line.expiry = l.expiry;
    if (l.price) line.price = l.price;
    return line;
  });
  const res = await api('/api/stock-in', { method: 'POST', body: { lines } });
  if (res.status !== 201) { showToast(res.data.error || t('error'), 'error'); return say(res.data.error || t('error')); }
  const now = res.data.stockNow || {};
  // Keep the bill's copies of these items up to date (stock, and price/batch/expiry if changed).
  state.stockIn.forEach(l => {
    state.lines.filter(b => b.item.id === l.item.id).forEach(b => {
      b.item = Object.assign({}, b.item, { stock: now[l.item.id] }, l.price ? { price: l.price } : {});
    });
  });
  const said = state.stockIn.slice(0, 3).map(l => t('stockNowItem', {
    name: shortName(l.item), n: formatQty(now[l.item.id]), unit: unitWord(l.item, 'pack', now[l.item.id])
  }));
  state.stockIn = [];
  state.focus = 'bill';
  ui.stockDirty = true; emit('stock');
  render();
  showToast(t('stockInSaved', { no: res.data.purchaseNo }), 'ok');
  return say(t('stockInDone', { list: said.join(', ') }), false, true);   // stock counts
}

// Draw the green stock-in card: item, +qty, batch, expiry, price, remove.
export function renderStockIn() {
  const card = $('stockin-card');
  const list = $('stockin-lines');
  if (!card || !list) return;
  card.hidden = !state.stockIn.length;
  clear(list);
  state.stockIn.forEach(line => {
    const li = el('li', 'bill-line stockin-line');
    const top = el('div', 'line-top');
    top.appendChild(el('span', 'line-name', displayName(line.item)));
    li.appendChild(top);
    li.appendChild(el('span', 'line-amount stockin-qty', `+${formatQty(line.qty)} ${unitWord(line.item, line.unit, line.qty)}`));
    const remove = button('line-remove', '×', () => { withUndo(t('removed', { name: displayName(line.item) }), () => removeLine(line.key)); return finishReply(); });
    remove.setAttribute('aria-label', t('removeItem', { name: displayName(line.item) }));
    li.appendChild(remove);
    const meta = el('div', 'line-meta');
    const bits = [];
    if (line.batch) bits.push(`${t('batch')} ${line.batch}`);
    if (line.expiry) bits.push(`${t('exp')} ${line.expiry}`);
    bits.push(`MRP ${money(line.price || line.item.price)}`);
    bits.push(`${t('inStock')}: ${formatQty(line.item.stock)}`);
    meta.appendChild(el('span', 'unit-price', bits.join(' · ')));
    li.appendChild(meta);
    list.appendChild(li);
  });
}
