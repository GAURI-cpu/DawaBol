/*
 * screens/alerts.js — the Alerts tab: what needs the chemist's attention, from GET /api/alerts.
 *   Expired · expiring within 30 days · 31–90 days · out of stock · low stock · returns per supplier ·
 *   to order (Clear has Undo) · MRP changes. The bell badge on the tab = expired + ≤30 days + sold out.
 * "Expiry batao" opens this tab and says the counts (sensitive: on screen only in Discreet mode).
 */
import { t } from '../i18n/index.js';
import { api } from '../services/api.js';
import { emit, state, subscribe } from '../state/store.js';
import { Badge, Button, Chip, EmptyState, ErrorCard, ListRow, RowList, Skeleton, fill, showToast, showUndo } from '../ui/components/index.js';
import { $, el, enqueue } from '../ui/dom.js';
import { displayName, formatQty, money, monthYear } from '../ui/format.js';
import { setBadge, setView } from '../ui/shell.js';
import { feedback, openShare } from '../voice/commands.js';
import { say } from '../voice/reply.js';

export let lastAlerts = null;
let loading = null;

// Just the badge (cheap enough to call after every sale or stock change).
export async function refreshBadge() {
  const res = await api('/api/alerts/summary');
  if (res.status === 200) setBadge(res.data.badge);
}

export async function loadAlerts() {
  const body = $('alerts-body');
  if (!lastAlerts) fill(body, Skeleton(5));
  if (loading) return loading;
  loading = (async () => {
    const res = await api('/api/alerts');
    loading = null;
    if (res.status !== 200) {
      fill(body, ErrorCard({ message: res.data.error || t('error'), retryLabel: t('retry'), onRetry: loadAlerts }));
      return null;
    }
    lastAlerts = res.data;
    setBadge(res.data.summary.badge);
    renderAlerts();
    return lastAlerts;
  })();
  return loading;
}

const expRow = x => ListRow({
  title: displayName(x),
  badges: [x.daysLeft < 0 ? Badge(t('alertsExpired'), 'danger') : x.daysLeft <= 30 ? Badge(t('daysLeft', { n: x.daysLeft }), 'warn') : Badge(t('daysLeft', { n: x.daysLeft }), 'low')],
  meta: [[x.batch ? `${t('batch')} ${x.batch}` : '', `${t('exp')} ${monthYear(x.expiry)}`].filter(Boolean).join(' · ')],
  value: formatQty(x.batchQty || x.stock), sub: x.pack
});

function section(id, title, tone, rows, empty) {
  const box = el('section', 'alert-section');
  box.id = 'alerts-' + id;
  const head = el('div', 'section-head');
  head.appendChild(el('h2', 'section-title', title));
  head.appendChild(Badge(String(rows.length), rows.length ? tone : 'neutral'));
  box.appendChild(head);
  box.appendChild(RowList(rows, EmptyState({ text: empty })));
  return box;
}

export function renderAlerts() {
  const a = lastAlerts;
  if (!a) return;
  const s = a.summary;
  // Summary chips: tap one to jump to its list.
  const chips = [
    ['expired', t('alertsExpired'), s.expired], ['soon', t('alertsSoon30'), s.soon], ['out', t('alertsOut'), s.outOfStock],
    ['low', t('alertsLow'), s.lowStock], ['returns', t('alertsReturns'), s.returns], ['reorder', t('toOrderTitle'), s.reorder]
  ].map(([id, label, n]) => Chip({ label: `${label} · ${n}`, className: n ? 'chip-alert' : '',
    onClick: () => { const target = $('alerts-' + id); if (target) target.scrollIntoView({ block: 'start' }); } }));
  fill($('alerts-summary'), chips);

  const reorderRows = a.reorder.slice(0, 50).map(x => ListRow({
    title: x.name, value: `× ${formatQty(x.qty)}`,
    meta: [[x.customer, new Date(x.time).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })].filter(Boolean).join(' · ')]
  }));
  const reorder = section('reorder', t('toOrderTitle'), 'info', reorderRows, t('toOrderNone'));
  if (a.reorder.length) {
    reorder.querySelector('.section-head').appendChild(Button({ label: t('clearList'), variant: 'text', size: 'sm', id: 'btn-reorder-clear', onClick: clearReorder }));
  }

  const returns = section('returns', t('alertsReturns'), 'warn', [], t('alertsReturnsNone'));
  const list = returns.querySelector('.rows');
  if (a.returns.length) {
    while (list.firstChild) list.removeChild(list.firstChild);
    a.returns.forEach(g => {
      const li = el('li', 'return-group');
      li.appendChild(el('p', 'return-supplier', `${g.supplier || t('supplierUnknown')} · ${t('itemsN', { n: g.items.length })} · ${money(g.value)}`));
      g.items.forEach(x => li.appendChild(expRow({ ...x, name: x.name, batchQty: x.qty, pack: '' })));
      list.appendChild(li);
    });
    returns.querySelector('.badge').textContent = String(s.returns);
  }

  const price = a.priceChanges.slice(0, 30).map(x => ListRow({
    title: x.name, meta: [new Date(x.time).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) + ' · ' + t(x.via === 'edit' ? 'viaEdit' : 'viaStockIn')],
    value: money(x.to), sub: `${t('was')} ${money(x.from)}`, valueTone: x.to > x.from ? 'danger' : 'ok'
  }));

  fill($('alerts-body'),
    section('expired', t('alertsExpired'), 'danger', a.expiry.expired.map(expRow), t('alertsNoneHere')),
    section('soon', t('alertsSoon30'), 'warn', a.expiry.soon.map(expRow), t('alertsNoneHere')),
    section('watch', t('alertsWatch'), 'low', a.expiry.watch.map(expRow), t('alertsNoneHere')),
    section('out', t('alertsOut'), 'danger', a.outOfStock.map(x => ListRow({ title: displayName(x), meta: [x.maker || ''], value: t('outOfStock'), valueTone: 'danger' })), t('alertsNoneHere')),
    section('low', t('alertsLow'), 'low', a.lowStock.map(x => ListRow({ title: displayName(x), meta: [x.maker || ''], value: formatQty(x.stock), sub: t('inStock'), valueTone: 'low' })), t('lowNone')),
    returns, reorder,
    section('price', t('alertsPrice'), 'info', price, t('alertsPriceNone')));
}

// "Clear" the to-order list: done at once, with Undo for 10 s (the old list is put back).
async function clearReorder() {
  const res = await api('/api/reorder', { method: 'DELETE' });
  if (res.status !== 200) { showToast(res.data.error || t('error'), 'error'); return; }
  const old = res.data.items || [];
  await loadAlerts();
  showUndo({ text: t('reorderCleared', { n: old.length }), onUndo: () => enqueue(async () => {
    await api('/api/reorder', { method: 'PUT', body: { items: old.slice().reverse() } });
    showToast(t('restored'), 'ok');
    await loadAlerts();
  }) });
}

// "Expiry batao": open the tab and say the counts (sensitive).
export async function openAlerts(speak) {
  setView('alerts');
  const a = await loadAlerts();
  if (speak && a) {
    const s = a.summary;
    say(t('alertsSay', { expired: s.expired, soon: s.soon + s.watch, low: s.lowStock + s.outOfStock }), false, true);
  }
}

// "Expiry report WhatsApp karo": the expiry lists as text on WhatsApp.
export async function shareExpiry() {
  feedback('💬 ' + t('whatsappPreparing'));
  const a = lastAlerts || await loadAlerts();
  if (!a) return;
  const lines = [t('expiryReportTitle') + ' — ' + new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }), ''];
  const add = (title, rows) => {
    if (!rows.length) return;
    lines.push(title);
    rows.forEach(x => lines.push(`• ${displayName(x)} ${x.batch ? '(' + x.batch + ') ' : ''}${monthYear(x.expiry)}`));
    lines.push('');
  };
  add(t('alertsExpired'), a.expiry.expired);
  add(t('alertsSoon'), a.expiry.soon.concat(a.expiry.watch));
  if (!a.expiry.expired.length && !a.expiry.soon.length && !a.expiry.watch.length) lines.push(t('alertsNone'));
  return openShare('https://wa.me/?text=' + encodeURIComponent(lines.join('\n').trim()));
}

export function setupAlerts() {
  $('btn-alerts-share').addEventListener('click', () => enqueue(shareExpiry));
  // Stock or sales changed somewhere: the badge follows; an open Alerts tab reloads.
  const changed = () => { if (state.view === 'alerts') loadAlerts(); else refreshBadge(); };
  subscribe('stock', changed);
  subscribe('sales', changed);
  document.addEventListener('pharmi:lang', () => { if (lastAlerts) renderAlerts(); });
  emit('alerts-ready');
}
