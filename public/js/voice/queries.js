/*
 * voice/queries.js — questions about the shop said aloud: stock left, today's sales, low stock, udhaar, expiry, batch, a customer's last bill.
 */
import * as P from '../parser/index.js';
import { t } from '../i18n/index.js';
import { answerBatch } from '../screens/counter/check.js';
import { resetBill } from '../screens/counter/flow.js';
import { refreshInsights, showCompany } from '../screens/counter/order.js';
import { setCustomer } from '../screens/counter/people.js';
import { render } from '../screens/counter/render.js';
import { api } from '../services/api.js';
import { addLine, billTotal, packsNeeded } from '../state/bill.js';
import { state } from '../state/store.js';
import { showToast } from '../ui/components/index.js';
import { displayName, formatQty, money, monthYear, qtyPhrase, shortName, unitWord } from '../ui/format.js';
import { say } from './reply.js';

// Load a customer's last bill into the current bill.
export async function repeatOrder(name) {
  const res = await api('/api/customers/last?name=' + encodeURIComponent(name));
  if (res.status === 404) return say(t('noLastBill', { name }), false, true);
  if (res.status !== 200) { showToast(res.data.error || t('error'), 'error'); return; }
  const bill = res.data;
  if (state.saved) resetBill();
  setCustomer(bill.customer || name);
  state.info = null;
  state.step = 'bill';
  const parts = [];
  const missing = [];
  for (const old of bill.lines) {
    if (!old.item) { missing.push(old.name); continue; }          // no longer in the stock list
    const line = addLine(old.item, old.qty, old.unit || 'pack');
    parts.push(`${shortName(line.item)} ${qtyPhrase(line.item, old.qty, line.unit)}`);
    if (packsNeeded(line) > line.item.stock) missing.push(shortName(line.item));
  }
  await refreshInsights();
  render();
  let text = t('repeatSay', { name: state.customer, list: parts.join(', '), total: money(billTotal()) });
  if (missing.length) text += ' ' + t('repeatOut', { names: missing.join(', ') });
  return say(text, false, true);                         // a customer's name and what they buy
}

// Answer a question about the shop out loud (and on screen).
export async function answerQuery(query) {
  if (query.type === 'batch') return answerBatch({ spokenName: query.name, strength: query.strength });
  if (query.type === 'company') return showCompany(query);
  if (query.type === 'stock') {
    const qs = 'q=' + encodeURIComponent(query.name) + '&strength=' + encodeURIComponent(query.strength || '');
    const res = await api('/api/match?' + qs);
    const results = res.status === 200 ? res.data.results || [] : [];
    const d = P.decide(results, query);
    const left = item => t('stockLeft', { name: shortName(item), n: formatQty(item.stock), unit: unitWord(item, 'pack', item.stock) });
    if (d.status === 'ok') return showInfo(null, [], left(d.item));
    if (d.status === 'notfound') return say(t('notFound', { name: query.name }));
    const items = d.options.slice(0, 3);   // several close matches: give the stock of each
    // Full names here: "Azithral 500 Tablet" and "Azithral 500mg Injection" share the short name.
    return showInfo(null, [], t('stockMany', { list: items.map(i => `${displayName(i)} — ${formatQty(i.stock)}`).join(', ') }));
  }
  if (query.type === 'sales') {
    const res = await api('/api/bills/today');
    if (res.status !== 200) { showToast(res.data.error || t('error'), 'error'); return; }
    return showInfo(null, [], t('salesSay', { total: money(res.data.total), n: res.data.count }));
  }
  if (query.type === 'lowstock') {
    const res = await api('/api/lowstock?limit=20');
    const items = res.status === 200 ? res.data.items || [] : [];
    if (!items.length) return showInfo(null, [], t('lowNone'));
    const row = i => `${shortName(i)} — ${formatQty(i.stock)}`;
    return showInfo(t('lowTitle'), items.map(row), t('lowSay', { list: items.slice(0, 5).map(row).join(', ') }));
  }
  if (query.type === 'udhaar') {
    if (!query.name) return say(t('askWhose'));
    const res = await api('/api/udhaar?name=' + encodeURIComponent(query.name));
    if (res.status !== 200) { showToast(res.data.error || t('error'), 'error'); return; }
    return showInfo(null, [], res.data.total > 0
      ? t('udhaarSay', { name: query.name, total: money(res.data.total), n: res.data.count })
      : t('udhaarNone', { name: query.name }));
  }
  if (query.type === 'expiry') {
    const res = await api('/api/expiring?days=90&limit=20');
    const items = res.status === 200 ? res.data.items || [] : [];
    if (!items.length) return showInfo(null, [], t('expiryNone'));
    const row = i => `${shortName(i)} — ${monthYear(i.expiry)}`;
    return showInfo(t('expiryTitle'), items.map(row), t('expirySay', { list: items.slice(0, 5).map(row).join(', ') }));
  }
}

// Speak an answer; a full list (if any) is shown in a panel above the bill.
// Answers about the shop (stock, sales, low stock, udhaar, expiry) are all sensitive.
export function showInfo(title, rows, spoken) {
  state.info = rows.length ? { title, rows } : null;
  render();
  say(spoken, false, true);
}
