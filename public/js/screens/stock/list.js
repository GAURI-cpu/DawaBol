/*
 * screens/stock/list.js — the Stock tab: the List / Voice sheet switch, search, the medicine rows (Edit opens
 * the inline form, screens/stock/tools.js), and what came in today.
 */
import { t } from '../../i18n/index.js';
import { renderSheet, saveSheetNow } from './sheet.js';
import { openEdit } from './tools.js';
import { api } from '../../services/api.js';
import { state, subscribe, ui } from '../../state/store.js';
import { Badge, Button, EmptyState, ErrorCard, ListRow, RowList, SearchField, SegmentedControl, Skeleton, fill, setSegment } from '../../ui/components/index.js';
import { $ } from '../../ui/dom.js';
import { displayName, formatQty, money, packLabel } from '../../ui/format.js';

export let stockRequest = 0;

// How many days until an expiry like "2027-08" (end of that month). null if unknown.
export function daysToExpiry(expiry) {
  const m = /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/.exec(expiry || '');
  if (!m) return null;
  const end = m[3] ? new Date(+m[1], +m[2] - 1, +m[3], 23, 59, 59, 999) : new Date(+m[1], +m[2], 0, 23, 59, 59, 999);
  return Math.floor((end - new Date()) / 86400000);
}

function stockRow(item) {
  const days = item.expiry ? daysToExpiry(item.expiry) : null;
  const tone = item.stock <= 0 ? 'danger' : item.stock < 10 ? 'low' : '';
  let row = null;
  const edit = Button({ label: t('edit'), variant: 'secondary', size: 'sm', aria: `${t('edit')}: ${displayName(item)}`, onClick: () => openEdit(row, item) });
  row = ListRow({
    title: displayName(item),
    badges: [item.rx === true ? Badge('Rx', 'danger') : null, days !== null && days < 0 ? Badge(t('statusExpired'), 'danger') : days !== null && days <= 90 ? Badge(t('daysLeft', { n: days }), 'warn') : null],
    meta: [item.salt || '', [packLabel(item), item.batch ? `${t('batch')} ${item.batch}` : '', item.expiry ? `${t('exp')} ${item.expiry}` : ''].filter(Boolean).join(' · ')],
    value: money(item.price), sub: item.stock <= 0 ? t('outOfStock') : `${formatQty(item.stock)} ${t('inStock')}`, subTone: tone,
    actions: [edit]
  });
  return row;
}

// Fetch and draw the stock list for the current search text.
export async function loadStock() {
  const q = $('stock-search').value.trim();
  const mine = ++stockRequest;
  const list = $('stock-list');
  if (!list.firstChild) fill(list, Skeleton(6));
  const res = await api('/api/stock?q=' + encodeURIComponent(q) + '&limit=50');
  if (mine !== stockRequest) return;          // a newer search has started
  if (res.status !== 200) { fill(list, ErrorCard({ message: res.data.error || t('error'), retryLabel: t('retry'), onRetry: loadStock })); return; }
  ui.stockDirty = false;
  fill(list, RowList(res.data.items.map(stockRow), EmptyState({ icon: 'search', title: t('stockEmpty'), text: q ? t('stockEmptyHint') : '' })));
}

// "Stock in today": today's purchases (voice stock-in, CSV, voice sheet).
export async function loadPurchases() {
  const list = $('today-purchases');
  const res = await api('/api/purchases/today');
  if (res.status !== 200) { fill(list, ErrorCard({ message: res.data.error || t('error'), retryLabel: t('retry'), onRetry: loadPurchases })); return; }
  const rows = res.data.purchases.map(p => {
    const time = new Date(p.time).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
    return ListRow({ title: `#${p.purchaseNo} · ${time}${p.supplier ? ' · ' + p.supplier : ''}`,
      meta: [p.lines.map(l => `${l.name} +${formatQty(l.qty)}${l.unit === 'tab' ? ' ' + t('tablet') : ''}`).join(', ')],
      value: String(p.lines.length), sub: t('itemsShort') });
  });
  fill(list, RowList(rows, EmptyState({ icon: 'box', text: t('purchasesNone') })));
}

// List or Voice sheet.
export function setStockPane(pane) {
  state.stockPane = pane === 'sheet' ? 'sheet' : 'list';
  $('stock-pane-list').hidden = state.stockPane !== 'list';
  $('stock-pane-sheet').hidden = state.stockPane !== 'sheet';
  const sw = $('stock-pane-switch').firstChild;
  if (sw) setSegment(sw, state.stockPane);
  if (state.stockPane === 'sheet') renderSheet();
  else { saveSheetNow(); if (ui.stockDirty) loadStock(); loadPurchases(); }
}

export function setupStock() {
  fill($('stock-pane-switch'), SegmentedControl({ label: t('tabStock'), value: 'list', onChange: setStockPane,
    options: [{ value: 'list', label: t('paneList'), i18n: 'paneList' }, { value: 'sheet', label: t('tabSheet'), i18n: 'tabSheet' }] }));
  fill($('stock-search-box'), SearchField({ id: 'stock-search', label: t('stockSearchLabel'), labelI18n: 'stockSearchLabel',
    placeholder: t('stockSearch'), placeholderI18n: 'stockSearch', onInput: () => loadStock() }));
  subscribe('stock', () => { ui.stockDirty = true; if (state.view === 'stock' && state.stockPane === 'list') { loadStock(); loadPurchases(); } });
}
