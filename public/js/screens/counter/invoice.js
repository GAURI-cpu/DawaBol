/*
 * screens/counter/invoice.js — the GST invoice and the large-print Hindi dosage slip (saved card and printing), UPI link + lazy-loaded QR.
 */
import { t } from '../../i18n/index.js';
import { icon } from './dosage.js';
import { state } from '../../state/store.js';
import { $, clear, el } from '../../ui/dom.js';
import { formatQty, money } from '../../ui/format.js';
import { micCtl } from '../../voice/mic.js';
import { say } from '../../voice/reply.js';

/* ================================================================ *
 * Invoice + dosage slip (screen after saving, and printing)
 * ================================================================ */

// The GST invoice as page elements.
export function buildInvoice(bill) {
  const st = state.settings || {};
  const inv = el('div', 'invoice');
  const head = el('div', 'inv-head');
  head.appendChild(el('div', 'inv-shop', st.shopName || 'Pharmi'));
  [st.address, st.phone ? `${t('phone')}: ${st.phone}` : '', st.drugLicenceNo ? `${t('dlNo')}: ${st.drugLicenceNo}` : '',
    st.gstin ? `GSTIN: ${st.gstin}` : ''].filter(Boolean).forEach(x => head.appendChild(el('div', 'inv-line', x)));
  head.appendChild(el('div', 'inv-title', t('taxInvoice')));
  inv.appendChild(head);

  const when = new Date(bill.time).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
  const meta = el('div', 'inv-meta');
  [[t('billNo'), '#' + bill.billNo], [t('date'), when], [t('customerLabel'), bill.customer || '—'],
    [t('doctorLabel'), bill.doctor || '—'], [t('payment'), t('pay_' + (bill.paymentMode || 'cash'))]]
    .forEach(([k, v]) => { const d = el('div'); d.appendChild(el('span', 'k', k + ': ')); d.appendChild(el('strong', '', v)); meta.appendChild(d); });
  inv.appendChild(meta);

  const table = el('table', 'inv-table');
  const thead = el('thead');
  const hr = el('tr');
  [t('item'), t('batch'), t('exp'), t('qty'), 'MRP', 'GST%', t('amount')].forEach(h => hr.appendChild(el('th', '', h)));
  thead.appendChild(hr);
  table.appendChild(thead);
  const tbody = el('tbody');
  bill.lines.forEach(l => {
    const tr = el('tr');
    [l.name, l.batch || '—', l.expiry || '—', `${formatQty(l.qty)}${l.unit === 'tab' ? ' ' + t('tablet') : ''}`,
      money(l.price), `${l.gstRate === undefined ? '' : l.gstRate}%`, money(l.amount)].forEach((c, i) => tr.appendChild(el('td', i >= 3 ? 'num' : '', c)));
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);
  inv.appendChild(table);

  const sums = el('dl', 'inv-sums');
  const sum = (k, v, cls) => { sums.appendChild(el('dt', cls || '', k)); sums.appendChild(el('dd', cls || '', v)); };
  if (bill.subtotal !== undefined) {
    sum(t('subtotal'), money(bill.subtotal));
    if (bill.discountAmount) sum(`${t('discount')}${bill.discount && bill.discount.type === 'percent' ? ` (${bill.discount.value}%)` : ''}`, '−' + money(bill.discountAmount));
    sum(t('taxable'), money(bill.taxable));
    sum('CGST', money(bill.cgst));
    sum('SGST', money(bill.sgst));
    sum(t('roundOff'), money(bill.roundOff || 0));
  }
  sum(t('total'), money(bill.total), 'grand');
  inv.appendChild(sums);
  inv.appendChild(el('p', 'inv-thanks', t('thankYou')));
  return inv;
}

// "Dawai kaise lein" slip in Hindi + simple English: one row per medicine that has a dosage.
// Large text for elderly patients. Returns null if no line has a dosage.
export function buildSlip(bill) {
  const lines = bill.lines.filter(l => l.dosage);
  if (!lines.length) return null;
  const slip = el('div', 'slip');
  slip.appendChild(el('div', 'slip-title', 'दवाई कैसे लें · How to take your medicines'));
  if (bill.customer) slip.appendChild(el('div', 'slip-for', bill.customer));
  lines.forEach(l => {
    const d = l.dosage;
    const row = el('div', 'slip-row');
    row.appendChild(el('div', 'slip-name', l.name));
    const times = el('div', 'slip-times');
    [['morning', 'सुबह', 'Morning', d.morning], ['afternoon', 'दोपहर', 'Afternoon', d.afternoon], ['night', 'रात', 'Night', d.night]]
      .forEach(([kind, hi, en, n]) => {
        const cell = el('div', n ? 'slip-time' : 'slip-time off');
        cell.appendChild(icon(kind, 34));
        cell.appendChild(el('div', 'slip-count', n ? formatQty(n) : '—'));
        cell.appendChild(el('div', 'slip-label', `${hi} / ${en}`));
        times.appendChild(cell);
      });
    row.appendChild(times);
    const food = { before: 'खाने से पहले · Before food', after: 'खाने के बाद · After food', empty: 'खाली पेट · Empty stomach' };
    const extra = el('div', 'slip-extra');
    if (d.food) { const f = el('span', 'slip-food'); f.appendChild(icon('food', 26)); f.appendChild(el('span', '', food[d.food])); extra.appendChild(f); }
    if (d.days) extra.appendChild(el('span', 'slip-days', `${d.days} दिन · ${d.days} days`));
    if (d.note) extra.appendChild(el('span', 'slip-note', d.note));
    row.appendChild(extra);
    slip.appendChild(row);
  });
  slip.appendChild(el('p', 'slip-advice', 'डॉक्टर की सलाह के अनुसार · As advised by your doctor'));
  return slip;
}

// Show the invoice, the dosage slip and (for UPI) the pay link + QR in the "saved" card.
export function showSavedInvoice(bill) {
  const box = $('saved-invoice');
  if (!box) return;
  clear(box);
  box.appendChild(buildInvoice(bill));
  const slip = buildSlip(bill);
  if (slip) box.appendChild(slip);
  const upi = $('upi-box');
  if (upi) {
    clear(upi);
    const st = state.settings || {};
    upi.hidden = !(bill.paymentMode === 'upi' && st.upiId);
    if (!upi.hidden) {
      const link = upiLink(bill);
      const a = el('a', 'btn btn-primary upi-link', t('payUpi'));
      a.href = link;
      upi.appendChild(a);
      upi.appendChild(el('p', 'upi-id', `UPI: ${st.upiId}`));
      loadQrLibrary().then(() => { const qr = qrCanvas(link); if (qr && !upi.hidden) upi.appendChild(qr); });
    }
  }
}

// upi://pay?pa=<upiId>&pn=<shopName>&am=<total>&cu=INR&tn=Bill <no>
export function upiLink(bill) {
  const st = state.settings || {};
  const q = [['pa', st.upiId], ['pn', st.shopName || 'Pharmi'], ['am', bill.total.toFixed(2)], ['cu', 'INR'], ['tn', `Bill ${bill.billNo}`]]
    .map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
  return 'upi://pay?' + q;
}

// Draw a QR code for a link on a <canvas> (vendored qrcode-generator; no network). null if unavailable.
// The QR code generator (vendor/qrcode-generator.js, 56 KB) is loaded only when a UPI bill is shown.
let qrLoading = null;
export function loadQrLibrary() {
  if (typeof window.qrcode === 'function') return Promise.resolve(true);
  if (!qrLoading) {
    qrLoading = new Promise(resolve => {
      const s = document.createElement('script');
      s.src = '/vendor/qrcode-generator.js';
      s.onload = () => resolve(true);
      s.onerror = () => { qrLoading = null; resolve(false); };
      document.head.appendChild(s);
    });
  }
  return qrLoading;
}

export function qrCanvas(text) {
  if (typeof window.qrcode !== 'function') return null;
  try {
    const qr = window.qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount(), scale = 5, pad = 4;
    const canvas = el('canvas', 'upi-qr');
    canvas.width = canvas.height = (n + pad * 2) * scale;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', t('upiQr'));
    const g = canvas.getContext && canvas.getContext('2d');
    if (!g) return null;
    g.fillStyle = '#fff'; g.fillRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = '#000';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) g.fillRect((c + pad) * scale, (r + pad) * scale, scale, scale);
    return canvas;
  } catch (e) { return null; }
}

// Print the saved bill (invoice + dosage slip) on A5 or 80 mm paper.
export function printBill() {
  if (!state.saved) return say(state.lines.length ? t('printNeedsSave') : t('billEmpty'));
  const area = $('print-area');
  clear(area);
  area.className = 'print-area paper-' + ((state.settings && state.settings.paper) === '80mm' ? '80mm' : 'a5');
  area.appendChild(buildInvoice(state.saved));
  const slip = buildSlip(state.saved);
  if (slip) area.appendChild(slip);
  if (micCtl) micCtl.stop('dialog');
  if (typeof window.print === 'function') window.print();
  return say(t('printing'), true);
}
