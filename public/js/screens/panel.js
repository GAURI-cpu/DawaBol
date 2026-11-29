/*
 * screens/panel.js — the desktop right panel (≥ 1024 px): today's sales and the top 3 alerts, plus the
 * shop name and the "Saved ₹…" pill in the desktop header. Loads only while the panel is on screen.
 */
import { t } from '../i18n/index.js';
import { api } from '../services/api.js';
import { account, onAccount } from '../services/session.js';
import { state, subscribe } from '../state/store.js';
import { Badge, fill } from '../ui/components/index.js';
import { $, el } from '../ui/dom.js';
import { displayName, money, monthYear } from '../ui/format.js';
import { setView } from '../ui/shell.js';

const wide = typeof window.matchMedia === 'function' ? window.matchMedia('(min-width: 1024px)') : { matches: false };
let lastSaved = null;

export async function loadPanel() {
  if (!wide.matches || !account) return;       // desktop only, and only once signed in
  const [today, alerts] = await Promise.all([api('/api/bills/today'), api('/api/alerts')]);
  if (today.status === 200) {
    const d = today.data;
    $('panel-today-total').textContent = money(d.total);
    $('panel-today-line').textContent = t('panelTodayLine', { n: d.count, bills: d.billCount || 0, quick: d.quickCount || 0 });
  }
  if (alerts.status === 200) {
    const a = alerts.data;
    const top = [
      ...a.expiry.expired.map(x => [x, Badge(t('alertsExpired'), 'danger')]),
      ...a.expiry.soon.map(x => [x, Badge(t('daysLeft', { n: x.daysLeft }), 'warn')]),
      ...a.outOfStock.map(x => [x, Badge(t('alertsOut'), 'danger')]),
      ...a.expiry.watch.map(x => [x, Badge(t('daysLeft', { n: x.daysLeft }), 'low')])
    ].slice(0, 3);
    const rows = top.map(([x, badge]) => {
      const li = el('li', 'panel-alert');
      const text = el('span', 'panel-alert-text');
      text.appendChild(el('span', 'row-title', displayName(x)));
      text.appendChild(el('span', 'row-meta', [x.batch, x.expiry ? monthYear(x.expiry) : ''].filter(Boolean).join(' · ')));
      li.appendChild(text);
      li.appendChild(badge);
      return li;
    });
    if (!rows.length) rows.push(el('li', 'panel-alert hint', t('morningAllGood')));
    fill($('panel-alerts'), rows);
  }
}

// "Saved ₹265" in the desktop header (Counter tab) after a quick sale or a bill.
export function showSavedPill(total) {
  lastSaved = total;
  const pill = $('saved-pill');
  pill.textContent = t('saleSaved', { total: money(total) });
  pill.hidden = false;
}

// The signed-in shop's name in the header and the sidebar (the name on its bill, else its account name).
function renderShopLine() {
  const name = (state.settings && state.settings.shopName) || (account && account.shopName) || '';
  $('shop-line').textContent = name;
  const side = $('sidebar-shop');
  if (side) side.textContent = name;
}

export function setupPanel() {
  $('panel-alerts-all').addEventListener('click', () => setView('alerts'));
  const reload = () => loadPanel();
  subscribe('sales', reload);
  subscribe('stock', reload);
  subscribe('settings', renderShopLine);
  onAccount(renderShopLine);
  document.addEventListener('pharmi:lang', () => { reload(); if (lastSaved !== null) showSavedPill(lastSaved); });
  if (wide.addEventListener) wide.addEventListener('change', reload);
}
