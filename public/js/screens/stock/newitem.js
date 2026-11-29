/*
 * screens/stock/newitem.js — a medicine that is not in the list yet ("naya item …" or + Add new medicine): the form and saving it.
 */
import { t } from '../../i18n/index.js';
import { finishReply } from '../counter/order.js';
import { render } from '../counter/render.js';
import { addStockInLine } from './stockin.js';
import { api } from '../../services/api.js';
import { emit, state, ui } from '../../state/store.js';
import { showToast } from '../../ui/components/index.js';
import { $, clear, el } from '../../ui/dom.js';
import { formatQty, money } from '../../ui/format.js';
import { setView } from '../../ui/shell.js';
import { say } from '../../voice/reply.js';

/* ================================================================ *
 * New medicine (not in the list yet)
 * ================================================================ */

export const FORM_CHOICES = ['tablet', 'capsule', 'syrup', 'injection', 'cream', 'gel', 'drops', 'inhaler', 'spray', 'powder', 'solution', 'lotion', 'other'];
export const PACK_CHOICES = ['strip', 'box', 'bottle', 'tube', 'sachet', 'pack'];

// Empty values for the new-medicine form.
export function blankItem() {
  return { brand: '', strength: '', form: 'tablet', pack: 'strip', packSize: 10, price: '', stock: 0, batch: '', expiry: '', rx: null };
}

// Build the editable new-medicine form inside `box`. Every change is written back into `values`.
export function buildItemForm(box, values) {
  clear(box);
  const grid = el('div', 'form-grid');
  const field = (key, labelKey, type, extra) => {
    const wrap = el('label', 'field');
    wrap.appendChild(el('span', 'field-label', t(labelKey)));
    let input;
    if (type === 'select') {
      input = el('select');
      extra.forEach(([value, text]) => {
        const opt = el('option', '', text);
        opt.value = value;
        input.appendChild(opt);
      });
      input.value = values[key] === null ? '' : String(values[key]);
    } else {
      input = el('input');
      input.type = type;
      if (type === 'number') { input.min = '0'; input.step = 'any'; input.inputMode = 'decimal'; }
      if (extra) input.placeholder = extra;
      input.value = values[key] === null || values[key] === undefined ? '' : String(values[key]);
    }
    input.addEventListener('input', () => { values[key] = input.value; });
    input.addEventListener('change', () => { values[key] = input.value; });
    wrap.appendChild(input);
    grid.appendChild(wrap);
  };
  field('brand', 'fieldBrand', 'text', 'Sugar Free Gold');
  field('strength', 'fieldStrength', 'text', '500');
  field('form', 'fieldForm', 'select', FORM_CHOICES.map(f => [f, f]));
  field('pack', 'fieldPack', 'select', PACK_CHOICES.map(p => [p, p]));
  field('packSize', 'fieldPackSize', 'number');
  field('price', 'fieldPrice', 'number');
  field('stock', 'fieldStock', 'number');
  field('batch', 'fieldBatch', 'text');
  field('expiry', 'fieldExpiry', 'text', '2028-03');
  field('rx', 'fieldRx', 'select', [['', t('rxUnknown')], ['true', t('rxYes')], ['false', t('rxNo')]]);
  box.appendChild(grid);
}

// The form values as the API wants them.
export function itemPayload(v) {
  const num = x => (x === '' || x === null || x === undefined ? undefined : Number(x));
  return {
    brand: String(v.brand || '').trim(), strength: String(v.strength || '').trim(), form: v.form, pack: v.pack,
    packSize: num(v.packSize), price: num(v.price), stock: num(v.stock),
    batch: v.batch || undefined, expiry: v.expiry || undefined,
    rx: v.rx === true || v.rx === 'true' ? true : v.rx === false || v.rx === 'false' ? false : null
  };
}

// A voice "naya item ..." opens the new-medicine card, filled in and editable.
export function startNewItem(found) {
  state.info = null;
  setView('stock', { pane: 'list' });
  state.newItem = Object.assign(blankItem(), found, { existing: null });
  if (state.newItem.form === 'other' && found.form === undefined) state.newItem.form = 'tablet';
  state.newItemFormFor = null;
  render();
  const v = state.newItem;
  if (!v.brand || !(Number(v.price) > 0)) return say(t('newItemMissing'));
  const stock = Number(v.stock) > 0 ? `${formatQty(Number(v.stock))} ${v.pack}` : '';
  return say(t('newItemAsk', { name: [v.brand, v.strength].filter(Boolean).join(' '), price: money(Number(v.price)), stock }).replace(/, \./, '.'));
}

// Save the new medicine. If it already exists, offer to add stock to that one instead.
export async function confirmNewItem() {
  const v = state.newItem;
  if (v.existing) {                       // second "haan" after "Yeh item pehle se hai"
    const item = v.existing;
    const qty = Number(v.stock) > 0 ? Number(v.stock) : 1;
    state.newItem = null;
    addStockInLine(item, { qty, unit: 'pack', qtyMissing: false, batch: v.batch, expiry: v.expiry, price: Number(v.price) || null }, false);
    return finishReply();
  }
  const body = itemPayload(v);
  if (!body.brand || !(body.price > 0)) { render(); return say(t('newItemMissing')); }
  const res = await api('/api/items', { method: 'POST', body });
  if (res.status === 201) {
    state.newItem = null;
    ui.stockDirty = true; emit('stock');
    render();
    showToast(t('newItemDone', { name: res.data.name }), 'ok');
    return say(t('newItemDone', { name: res.data.name }));
  }
  if (res.status === 409) {
    v.existing = res.data.item;
    render();
    return say(t('itemExists', { name: res.data.item ? res.data.item.name : body.brand }));
  }
  showToast(res.data.error || t('error'), 'error');
  return say(res.data.error || t('error'));
}

// Draw the new-medicine card (the form is rebuilt only when a new card opens, so typing is not lost).
export function renderNewItem() {
  const card = $('newitem-card');
  if (!card) return;
  card.hidden = !state.newItem;
  if (!state.newItem) { state.newItemFormFor = null; return; }
  if (state.newItemFormFor !== state.newItem) {
    buildItemForm($('newitem-form'), state.newItem);
    state.newItemFormFor = state.newItem;
  }
  const exists = $('newitem-exists');
  exists.hidden = !state.newItem.existing;
  exists.textContent = state.newItem.existing ? t('itemExists', { name: state.newItem.existing.name }) : '';
  const label = $('btn-newitem-confirm').lastElementChild || $('btn-newitem-confirm');
  label.textContent = state.newItem.existing ? t('addStockToExisting') : t('addItem');
}
