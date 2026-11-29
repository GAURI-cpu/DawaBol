/*
 * screens/counter/checkout.js — Checkout: payment buttons, customer / doctor / discount rows, tax details, saving the bill, WhatsApp text.
 */
import { t } from '../../i18n/index.js';
import { dosageText } from './dosage.js';
import { printBill, showSavedInvoice } from './invoice.js';
import { clearInsights, finishReply, spokenPrompt } from './order.js';
import { buildCustomerRow, coRow, renderPeople, showPersonChip } from './people.js';
import { render } from './render.js';
import { showSavedPill } from '../panel.js';
import { api } from '../../services/api.js';
import { computeTotals } from '../../state/bill.js';
import { emit, state, ui } from '../../state/store.js';
import { showToast } from '../../ui/components/index.js';
import { $, CHEVRON_DOWN, button, clear, el, enqueue, svgIcon } from '../../ui/dom.js';
import { formatQty, money, round2 } from '../../ui/format.js';
import { shareBill } from '../../voice/commands.js';
import { say, secret } from '../../voice/reply.js';

// Save the bill on the server, then show the "saved" card with a WhatsApp link.
export async function confirmBill() {
  if (!state.lines.length) { render(); return say(t('billEmpty')); }
  if (state.questions.length) { render(); return say(spokenPrompt(state.questions[0])); }
  // Udhaar is written against a person: ask whose account if there is no name.
  if (state.paymentMode === 'udhaar' && !state.customer) {
    state.questions.unshift({ id: ui.nextQuestionId++, saleId: state.saleId, type: 'customer', thenConfirm: true });
    render();
    return say(t('askCustomer'));
  }
  // An Rx medicine and no doctor: ask once. "Skip" (or any answer) carries on with saving.
  if (!state.doctor && !state.askedDoctor && state.lines.some(l => l.item.rx === true)) {
    state.askedDoctor = true;
    state.questions.unshift({ id: ui.nextQuestionId++, saleId: state.saleId, type: 'doctor', thenConfirm: true });
    render();
    return say(t('askDoctor'));
  }

  const body = {
    lines: state.lines.map(l => ({ id: l.item.id, qty: l.qty, unit: l.unit, dosage: l.dosage || null })),
    customer: state.customer, doctor: state.doctor, paymentMode: state.paymentMode, discount: state.discount
  };
  // "Bill do" on a quick sale: the same sale becomes this bill (the server gives its stock back first).
  const res = state.convertFrom
    ? await api('/api/bills/' + encodeURIComponent(state.convertFrom) + '/convert', { method: 'POST', body })
    : await api('/api/bills', { method: 'POST', body });

  if (res.status === 201 || (state.convertFrom && res.status === 200)) {
    const bill = res.data;
    state.convertFrom = null;
    state.saved = bill;
    showSavedPill(bill.total);
    state.lines = [];
    state.questions = [];
    clearInsights();
    state.step = 'bill';
    render();
    $('saved-billno').textContent = `#${bill.billNo} · ${money(bill.total)} · ${t('pay_' + bill.paymentMode)}`;
    $('btn-whatsapp').href = 'https://wa.me/?text=' + encodeURIComponent(whatsappText(bill));
    showSavedInvoice(bill);
    ui.stockDirty = true; emit('stock');
    say([t('savedSay', { total: money(bill.total) }) + (bill.paymentMode === 'udhaar' ? '.' : '')]
      .concat(bill.paymentMode === 'udhaar' ? [secret(t('udhaarWritten', { name: bill.customer }))] : []));
    const after = state.afterSave;
    state.afterSave = null;
    if (after === 'print') printBill();
    else if (after === 'whatsapp') shareBill();
    return;
  }
  if (res.status === 409) {
    // Not enough stock: say what the server said and keep the bill so it can be fixed.
    showToast(res.data.error, 'warn');
    return say(res.data.error, false, true);                 // says how much stock is left
  }
  // Any other failure: the bill stays exactly as it is, so nothing is lost.
  showToast(t('saveFailed'), 'error');
  render();
  return say(t('saveFailed'));
}

// Plain-text bill for WhatsApp.
export function whatsappText(bill) {
  const when = new Date(bill.time).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
  const rows = ['Pharmi', `Bill #${bill.billNo}`, when].concat(bill.customer ? [bill.customer] : [], ['']);
  if (bill.doctor) rows.splice(rows.length - 1, 0, bill.doctor);
  bill.lines.forEach(l => {
    rows.push(`${l.name} × ${formatQty(l.qty)}${l.unit === 'tab' ? ' ' + t('tablet') : ''} = ${money(l.amount)}`);
    if (l.dosage) rows.push('   ' + dosageText(l.dosage));
  });
  rows.push('');
  if (bill.subtotal !== undefined) {
    rows.push(`${t('subtotal')}: ${money(bill.subtotal)}`);
    if (bill.discountAmount) rows.push(`${t('discount')}: -${money(bill.discountAmount)}`);
    rows.push(`GST (CGST ${money(bill.cgst)} + SGST ${money(bill.sgst)})`);
    if (bill.roundOff) rows.push(`${t('roundOff')}: ${money(bill.roundOff)}`);
  }
  rows.push(`${t('total')}: ${money(bill.total)}`);
  if (bill.paymentMode) rows.push(`${t('payment')}: ${t('pay_' + bill.paymentMode)}`);
  if (bill.lines.some(l => l.dosage)) rows.push('', t('asAdvised'));
  return rows.join('\n');
}

/* ================================================================ *
 * Discount, payment, doctor
 * ================================================================ */

// Set the discount: percent 0..30, or a flat amount up to the subtotal. Returns false if not allowed.
export function setDiscount(type, value) {
  const v = Number(value);
  if (!(v >= 0) || !Number.isFinite(v)) return false;
  if (type === 'percent' && v > 30) return false;
  if (type === 'flat' && v > computeTotals().subtotal + 1e-9 && state.lines.length) return false;
  state.discount = v ? { type, value: round2(v) } : null;
  return true;
}

// "10%" or "₹20"
export function discountLabel() {
  if (!state.discount) return '';
  return state.discount.type === 'percent' ? `${formatQty(state.discount.value)}%` : money(state.discount.value);
}

// Set or clear the doctor's name ("Dr. Mehta") and show it in the box on the bill.
export function setDoctor(name) {
  state.doctor = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const input = $('doctor-input');
  if (input) input.value = state.doctor;
  showPersonChip('doctor');
  renderPeople();
}

/* ================================================================ *
 * Checkout: payment buttons, Discount row, tax details (+ the shop-details reminder on Today)
 * ================================================================ */

// Build the Checkout controls once, inside #bill-money:
// 4 big payment buttons, then the Customer / Doctor rows (buildCustomerRow), the Discount row
// (opens into % / ₹ + amount) and "Tax details ▾" with the GST breakdown (folded by default).
export function buildMoneyControls() {
  if ($('discount-chip')) return;
  const box = $('bill-money');

  const pay = el('div', 'payment-row');
  pay.id = 'payment-row';
  pay.setAttribute('role', 'group');
  pay.setAttribute('aria-label', t('payment'));
  pay.dataset.i18nAria = 'payment';
  ['cash', 'upi', 'card', 'udhaar'].forEach(mode => {
    const b = button('pay-btn', null, () => { state.paymentMode = mode; render(); });
    const key = mode === 'udhaar' ? 'payBtnUdhaar' : 'pay_' + mode;   // short label on the button
    const label = el('span', '', t(key));
    label.dataset.i18n = key;
    b.appendChild(label);
    b.dataset.mode = mode;
    pay.appendChild(b);
  });
  box.appendChild(pay);

  buildCustomerRow();

  const { wrap: disc, head: chip, editor, value: discText } = coRow('discount', 'discount');
  discText.id = 'discount-value-text';     // 'discount-value' is the amount input
  chip.id = 'discount-btn';
  const label = el('label', 'visually-hidden', t('discount'));
  label.setAttribute('for', 'discount-value');
  label.dataset.i18n = 'discount';
  const type = el('select', 'discount-type');
  type.id = 'discount-type';
  type.setAttribute('aria-label', t('discountType'));
  type.dataset.i18nAria = 'discountType';
  [['percent', '%'], ['flat', '₹']].forEach(([v, txt]) => { const o = el('option', '', txt); o.value = v; type.appendChild(o); });
  const value = el('input', 'discount-value');
  value.id = 'discount-value';
  value.type = 'number'; value.min = '0'; value.step = 'any'; value.inputMode = 'decimal'; value.placeholder = '0';
  const apply = () => enqueue(() => {
    if (!setDiscount(type.value, value.value === '' ? 0 : Number(value.value))) { showToast(t('discountBad'), 'warn'); return; }
    return finishReply();
  });
  value.addEventListener('change', apply);
  type.addEventListener('change', apply);
  value.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); value.blur(); } });
  chip.addEventListener('click', () => {
    disc.dataset.editing = disc.dataset.editing === '1' ? '' : '1';
    showDiscountChip();
    if (disc.dataset.editing === '1') value.focus();
  });
  // Close the editor when focus leaves both the % / ₹ box and the amount (not when it moves to the row itself).
  editor.addEventListener('focusout', e => {
    if (e.relatedTarget && disc.contains(e.relatedTarget)) return;
    disc.dataset.editing = '';
    showDiscountChip();
  });
  editor.appendChild(label); editor.appendChild(type); editor.appendChild(value);
  box.appendChild(disc);

  // "Tax details ▾" -> Subtotal, Discount, Taxable value, CGST, SGST, Round off
  const toggle = el('button', 'tax-toggle');
  toggle.type = 'button';
  toggle.id = 'tax-toggle';
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-controls', 'bill-breakdown');
  const tl = el('span', '', t('taxDetails'));
  tl.dataset.i18n = 'taxDetails';
  toggle.appendChild(tl);
  toggle.appendChild(svgIcon(CHEVRON_DOWN, 'tax-chev'));
  toggle.addEventListener('click', () => { ui.taxOpen = !ui.taxOpen; renderMoney(); });
  box.appendChild(toggle);

  const breakdown = el('dl', 'breakdown');
  breakdown.id = 'bill-breakdown';
  box.appendChild(breakdown);

  // Today tab: "Add shop details" card -> Settings
  const go = $('btn-shop-settings');
  if (go) go.addEventListener('click', () => {
    const s = $('settings-card');
    if (s && s.scrollIntoView) s.scrollIntoView({ block: 'start' });
    const first = $('set-shopName');
    if (first) first.focus({ preventScroll: true });
  });
}

// The Discount row: "Discount ...... 10%" or "Add" — or the open % / ₹ editor under it.
export function showDiscountChip() {
  const disc = $('discount-chip');
  if (!disc || !disc.dataset) return;
  const editing = disc.dataset.editing === '1';
  const value = $('discount-value-text');
  value.textContent = state.discount ? `−${discountLabel()}` : t('add');
  value.classList.toggle('empty', !state.discount);
  $('discount-btn').setAttribute('aria-expanded', String(editing));
  $('discount-editor').hidden = !editing;
  disc.classList.toggle('filled', !!state.discount);
  disc.classList.toggle('open', editing);
}

// Fill in the Checkout money block and the Today reminder (called on every render).
export function renderMoney() {
  const box = $('bill-breakdown');
  if (!box || !box.appendChild) return;
  const tot = computeTotals();
  clear(box);
  const row = (label, value, cls) => {
    box.appendChild(el('dt', cls || '', label));
    box.appendChild(el('dd', cls || '', value));
  };
  if (state.lines.length) {
    row(t('subtotal'), money(tot.subtotal));
    row(state.discount ? `${t('discount')} (${discountLabel()})` : t('discount'), tot.discountAmount ? '−' + money(tot.discountAmount) : money(0), 'disc');
    row(t('taxable'), money(tot.taxable));
    row('CGST', money(tot.cgst));
    row('SGST', money(tot.sgst));
    row(t('roundOff'), money(tot.roundOff));
  }
  box.hidden = !ui.taxOpen;
  const toggle = $('tax-toggle');
  if (toggle) {
    toggle.setAttribute('aria-expanded', String(ui.taxOpen));
    toggle.classList.toggle('open', ui.taxOpen);
  }
  const total = $('checkout-total');
  if (total) total.textContent = money(tot.total);
  const type = $('discount-type'), value = $('discount-value');
  if (type && value && document.activeElement !== value) {
    type.value = state.discount ? state.discount.type : 'percent';
    value.value = state.discount ? String(state.discount.value) : '';
  }
  showDiscountChip();
  showPersonChip('customer');
  showPersonChip('doctor');
  const pay = $('payment-row');
  if (pay && pay.children) {
    [].forEach.call(pay.children, b => b.setAttribute && b.setAttribute('aria-pressed', String(b.dataset.mode === state.paymentMode)));
  }
  // "Add shop details": a card on Today and a dot on the Today tab, until a shop name is saved.
  const needShop = !(state.settings && state.settings.shopName);
  const note = $('shop-note');
  if (note) note.hidden = !needShop;
  const dot = $('today-dot');
  if (dot) dot.hidden = !needShop;
}
