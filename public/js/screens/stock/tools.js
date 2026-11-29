/*
 * screens/stock/tools.js — Stock tab tools: the inline item editor (stock, MRP, batch, expiry, Rx, GST), new medicine form, CSV purchase list.
 */
import { t } from '../../i18n/index.js';
import { render } from '../counter/render.js';
import { loadStock } from './list.js';
import { blankItem, buildItemForm, itemPayload } from './newitem.js';
import { api } from '../../services/api.js';
import { state } from '../../state/store.js';
import { showToast } from '../../ui/components/index.js';
import { $, button, clear, el } from '../../ui/dom.js';
import { formatQty, money } from '../../ui/format.js';

/* ================================================================ *
 * Stock tab tools: edit, add new medicine, CSV purchase list
 * ================================================================ */

// Inline edit form under a stock row: stock, price, batch, expiry, Rx.
export function openEdit(li, item) {
  if (li.lastElementChild && li.lastElementChild.className === 'edit-form') { li.removeChild(li.lastElementChild); return; }
  const v = { stock: item.stock, price: item.price, batch: item.batch || '', expiry: item.expiry || '', rx: item.rx === null ? '' : String(item.rx),
    gstRate: item.gstRate === null || item.gstRate === undefined ? '' : String(item.gstRate) };
  const form = el('div', 'edit-form');
  const grid = el('div', 'form-grid');
  const field = (key, labelKey, type, choices) => {
    const wrap = el('label', 'field');
    wrap.appendChild(el('span', 'field-label', t(labelKey)));
    let input;
    if (choices) {
      input = el('select');
      choices.forEach(([value, text]) => { const o = el('option', '', text); o.value = value; input.appendChild(o); });
    } else {
      input = el('input');
      input.type = type;
      if (type === 'number') { input.min = '0'; input.step = 'any'; input.inputMode = 'decimal'; }
      if (key === 'expiry') input.placeholder = '2028-03';
    }
    input.value = String(v[key]);
    input.addEventListener('input', () => { v[key] = input.value; });
    input.addEventListener('change', () => { v[key] = input.value; });
    wrap.appendChild(input);
    grid.appendChild(wrap);
  };
  field('stock', 'fieldStock', 'number');
  field('price', 'fieldPrice', 'number');
  field('batch', 'fieldBatch', 'text');
  field('expiry', 'fieldExpiry', 'text');
  field('rx', 'fieldRx', null, [['', t('rxUnknown')], ['true', t('rxYes')], ['false', t('rxNo')]]);
  field('gstRate', 'fieldGst', null, [['', t('gstDefault', { n: state.settings.defaultGstRate })], ['0', '0%'], ['5', '5%'], ['12', '12%'], ['18', '18%'], ['28', '28%']]);
  form.appendChild(grid);
  form.appendChild(el('p', 'item-meta', t('gstNote')));
  const actions = el('div', 'form-actions');
  actions.appendChild(button('btn btn-ghost', t('cancel'), () => { li.removeChild(form); }));
  actions.appendChild(button('btn btn-primary', t('save'), async () => {
    const body = {
      stock: Number(v.stock), price: Number(v.price), batch: v.batch, expiry: v.expiry,
      rx: v.rx === 'true' ? true : v.rx === 'false' ? false : null,
      gstRate: v.gstRate === '' ? null : Number(v.gstRate)
    };
    const res = await api('/api/stock/' + encodeURIComponent(item.id), { method: 'PATCH', body });
    if (res.status !== 200) { showToast(res.data.error || t('error'), 'error'); return; }
    showToast(t('savedItem'), 'ok');
    state.lines.filter(l => l.item.id === item.id).forEach(l => { l.item = res.data; });
    render();
    await loadStock();
  }));
  form.appendChild(actions);
  li.appendChild(form);
}

// "+ Add new medicine" on the Stock tab.
export let addFormValues = null;
export function toggleAddForm(show) {
  const wrap = $('item-form-wrap');
  wrap.hidden = !show;
  if (show) { addFormValues = blankItem(); buildItemForm($('item-form'), addFormValues); }
}
export async function saveAddForm() {
  const body = itemPayload(addFormValues || {});
  if (!body.brand || !(body.price > 0)) { showToast(t('newItemMissing'), 'warn'); return; }
  const res = await api('/api/items', { method: 'POST', body });
  if (res.status === 201) { showToast(t('newItemDone', { name: res.data.name }), 'ok'); toggleAddForm(false); await loadStock(); return; }
  if (res.status === 409) { showToast(t('itemExists', { name: res.data.item ? res.data.item.name : body.brand }), 'warn'); return; }
  showToast(res.data.error || t('error'), 'error');
}

// CSV purchase list: read the file, get a preview with matches, let the chemist fix unsure rows.
export let csvRows = [];
export async function onCsvFile(file) {
  if (!file) return;
  if (file.size > 2 * 1024 * 1024) { showToast(t('csvTooBig'), 'error'); return; }
  const text = await file.text();
  const res = await api('/api/stock-in/csv', { method: 'POST', text });
  if (res.status !== 200) { showToast(res.data.error || t('error'), 'error'); return; }
  csvRows = res.data.rows.map(r => Object.assign(r, { chosen: !r.problems && r.matched ? r.matched.id : '' }));
  renderCsvPreview();
}

export function renderCsvPreview() {
  const wrap = $('csv-preview');
  const list = $('csv-rows');
  clear(list);
  wrap.hidden = !csvRows.length;
  const sure = csvRows.filter(r => r.matched && !r.problems).length;
  $('csv-summary').textContent = t('csvSummary', { n: csvRows.length, ok: sure, unsure: csvRows.length - sure });
  csvRows.forEach(r => {
    const li = el('li', r.matched && !r.problems ? 'csv-row' : 'csv-row csv-unsure');
    li.appendChild(el('div', 'item-name', `${r.row}. ${r.name || '—'}`));
    const meta = [r.qty ? `+${formatQty(r.qty)} ${r.unit === 'tab' ? t('tablet') : t('pack')}` : '',
      r.batch ? `${t('batch')} ${r.batch}` : '', r.expiry ? `${t('exp')} ${r.expiry}` : '', r.price ? `MRP ${money(r.price)}` : '']
      .filter(Boolean).join(' · ');
    li.appendChild(el('div', 'item-meta', meta));
    if (r.problems) li.appendChild(el('div', 'item-meta out', r.problems.join(', ')));
    const select = el('select', 'csv-select');
    select.setAttribute('aria-label', t('csvPickFor', { name: r.name }));
    const add = (value, text) => { const o = el('option', '', text); o.value = value; select.appendChild(o); };
    add('', r.matched ? t('skip') : t('csvChoose'));
    const seen = new Set();
    [].concat(r.matched ? [r.matched] : [], r.options || []).forEach(o => {
      if (seen.has(o.id)) return;
      seen.add(o.id);
      add(o.id, o.name);
    });
    select.value = r.chosen;
    select.disabled = !!r.problems;
    select.addEventListener('change', () => { r.chosen = select.value; });
    li.appendChild(select);
    list.appendChild(li);
  });
}

export async function addCsvRows() {
  const lines = csvRows.filter(r => r.chosen && !r.problems).map(r => {
    const line = { id: r.chosen, qty: r.qty, unit: r.unit };
    if (r.batch) line.batch = r.batch;
    if (r.expiry) line.expiry = r.expiry;
    if (r.price) line.price = r.price;
    return line;
  });
  if (!lines.length) { showToast(t('csvNothing'), 'warn'); return; }
  const res = await api('/api/stock-in', { method: 'POST', body: { lines, supplier: 'CSV' } });
  if (res.status !== 201) { showToast(res.data.error || t('error'), 'error'); return; }
  showToast(t('csvDone', { n: lines.length }), 'ok');
  csvRows = [];
  renderCsvPreview();
  $('csv-input').value = '';
  await loadStock();
}

// Cancel the CSV preview (nothing was added).
export function cancelCsv() {
  csvRows = [];
  renderCsvPreview();
  $('csv-input').value = '';
}
