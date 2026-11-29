/*
 * screens/today.js — the Today tab: sales summary, today's sales (Undo / "Bill do" for 30 minutes),
 * the day's sales as CSV for the accountant, and Settings at the bottom (screens/settings.js).
 */
import { t } from '../i18n/index.js';
import { billFromSale, rupees, undoSale } from './counter/quick.js';
import { api, download } from '../services/api.js';
import { state, subscribe } from '../state/store.js';
import { Badge, Button, EmptyState, ErrorCard, ListRow, RowList, Skeleton, confirmSheet, fill } from '../ui/components/index.js';
import { $, enqueue } from '../ui/dom.js';
import { formatQty, money } from '../ui/format.js';
import { feedback } from '../voice/commands.js';

let loadedOnce = false;

export async function loadToday() {
  const list = $('today-list');
  if (!loadedOnce) fill(list, Skeleton(4));
  const res = await api('/api/bills/today');
  if (res.status !== 200) {
    fill(list, ErrorCard({ message: res.data.error || t('error'), retryLabel: t('retry'), onRetry: loadToday }));
    return;
  }
  loadedOnce = true;
  const d = res.data;
  $('today-total').textContent = money(d.total);
  $('today-count').textContent = String(d.count);
  $('today-split').textContent = t('todaySplit', { quick: d.quickCount || 0, bills: d.billCount || 0 });
  const undoMs = (d.undoMinutes || 30) * 60000;
  const rows = d.bills.map(bill => {
    const time = new Date(bill.time).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
    const quick = bill.type === 'quick';
    const actions = [];
    if (Date.now() - new Date(bill.time).getTime() < undoMs) {
      actions.push(Button({ label: t('undo'), variant: 'text', size: 'sm', icon: 'undo', onClick: () => confirmUndo(bill) }));
      if (quick) actions.push(Button({ label: t('billDo'), variant: 'secondary', size: 'sm', onClick: () => billFromSale(bill) }));
    }
    return ListRow({
      title: `#${bill.billNo} · ${time}${bill.customer ? ' · ' + bill.customer : ''}`,
      badges: [Badge(t(quick ? 'saleQuick' : 'saleBill'), quick ? 'low' : 'ok'), bill.paymentMode === 'udhaar' ? Badge(t('payBtnUdhaar'), 'warn') : null],
      meta: [bill.lines.map(l => `${l.name} × ${formatQty(l.qty)}${l.unit === 'tab' ? ' ' + t('tablet') : ''}`).join(', ')],
      value: money(bill.total), actions
    });
  });
  fill(list, RowList(rows, EmptyState({ icon: 'receipt', title: t('todayEmpty'), text: t('todayEmptyHint') })));
  $('btn-export-day').disabled = !d.bills.length;
}

// Undo from the list is a bigger step than the 10-second toast: ask first.
async function confirmUndo(bill) {
  const ok = await confirmSheet({ title: t('undoSaleTitle', { no: bill.billNo }), text: t('undoSaleText', { total: rupees(bill.total) }),
    confirmLabel: t('undo'), danger: true });
  if (ok) await enqueue(() => undoSale(bill));
}

export function setupToday() {
  $('btn-export-day').addEventListener('click', () => { feedback('⬇️ ' + t('exportDay')); download('/api/export/sales.csv'); });
  $('btn-shop-settings').addEventListener('click', () => {
    const s = $('settings-card');
    if (s) s.scrollIntoView({ block: 'start' });
    const first = $('set-shopName');
    if (first) first.focus({ preventScroll: true });
  });
  subscribe('sales', () => { if (state.view === 'today') loadToday(); });
}
