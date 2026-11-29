/*
 * screens/stock/sheet.js — voice sheet (Stock › Sheet): speak purchase rows, fix any cell, download Excel / CSV, add everything to stock once.
 */
import * as P from '../../parser/index.js';
import { t } from '../../i18n/index.js';
import { spokenPrompt, titleCase } from '../counter/order.js';
import { answerQuestion } from '../counter/questions.js';
import { render } from '../counter/render.js';
import { API, api } from '../../services/api.js';
import { emit, state, ui } from '../../state/store.js';
import { EmptyState, Table, fill, showToast, showUndo } from '../../ui/components/index.js';
import { $, button, clear, el, enqueue } from '../../ui/dom.js';
import { displayName, formatQty, money, monthYear, monthYearLong } from '../../ui/format.js';
import { say } from '../../voice/reply.js';

/* ================================================================ *
 * Voice sheet: speak purchase rows, download Excel, add to stock
 * ================================================================ */

// state.sheet = { id, title, supplier, rows: [row], addedToStock }; one row:
// { key, spoken, name, strength, itemId, isNew, company, maker, batch, expiry, qty, unit, unitWord, mrp, rate }
export let nextRowKey = 1;

export let sheetSaving = Promise.resolve();
export const SHEET_KEY = 'pharmi_sheetId';
export const TAB_UNIT_RE = /^(tab|tabs|tablet|tablets|goli|goliyan|capsule|capsules|cap)$/;

export function blankSheet() {
  const date = new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  return { id: '', title: t('purchaseTitle', { date }), supplier: '', rows: [], addedToStock: null };
}
export function withKeys(sheet) {
  sheet.rows = (sheet.rows || []).map(r => ({ ...r, key: nextRowKey++, spoken: r.spoken || r.name }));
  return sheet;
}

export async function loadSheet() {
  let id = null;
  try { id = window.localStorage.getItem(SHEET_KEY); } catch (e) { /* storage blocked */ }
  state.sheet = blankSheet();
  if (id) {
    const res = await api('/api/sheets/' + encodeURIComponent(id));
    if (res.status === 200) state.sheet = withKeys(res.data);
  }
  renderSheet();
}

export function scheduleSheetSave() {
  clearTimeout(ui.sheetTimer);
  ui.sheetTimer = setTimeout(() => { saveSheetNow(); }, 800);
}
// Save the sheet (one save at a time, so a new sheet never gets two ids). Resolves to true when saved.
export function saveSheetNow() {
  clearTimeout(ui.sheetTimer);
  sheetSaving = sheetSaving.then(async () => {
    const sh = state.sheet;
    if (sh.addedToStock) return true;
    if (!sh.id && !sh.rows.length && !sh.supplier) return false;
    const res = await api('/api/sheets', { method: 'POST', body: { id: sh.id || undefined, title: sh.title, supplier: sh.supplier, rows: sh.rows } });
    if (res.status === 200) {
      if (state.sheet === sh) sh.id = res.data.id;
      try { window.localStorage.setItem(SHEET_KEY, res.data.id); } catch (e) { /* storage blocked */ }
      return true;
    }
    showToast(res.data.error || t('error'), 'error');
    return false;
  });
  return sheetSaving;
}

// "telma" + "40" -> "Telma 40"
export const titleSpoken = (name, strength) => [titleCase(String(name || '').replace(/\b([a-z])/g, c => c.toUpperCase())), strength].filter(Boolean).join(' ');

// One utterance on the Sheet tab.
export async function processSheet(text) {
  if (state.sheetConfirmNew) {
    state.sheetConfirmNew = false;
    if (P.detectCommand(text) === 'confirm') return newSheet();
    render();
  }
  const pending = state.sheetQuestions[0];
  if (pending) {
    const answered = await answerQuestion(pending, text);
    if (answered) return;
  }
  const cmd = P.detectSheetCommand(text);
  if (cmd) return runSheetCommand(cmd);
  if (state.sheet.addedToStock) return say(t('sheetAlready'));
  const r = P.parseSheetRow(text);
  if (!r.name) return say(t('sheetNotUnderstood'));
  const row = { key: nextRowKey++, spoken: r.name, name: titleSpoken(r.name, r.strength), strength: r.strength, itemId: '', isNew: false,
    company: r.company, maker: r.maker, batch: r.batch, expiry: r.expiry, qty: r.qty, unit: r.unit, unitWord: r.unitWord, mrp: r.mrp, rate: r.rate };
  state.sheet.rows.push(row);
  const q = await matchSheetRow(row);
  renderSheet();
  render();
  scheduleSheetSave();
  if (q) return say(spokenPrompt(q));
  return say(sheetReadback(row));
}

// Match a row's medicine against stock (only the spoken company's medicines when it has any).
// Returns a choose question when unsure; a row nothing matches becomes a "new item".
export async function matchSheetRow(row) {
  const res = await api('/api/match?q=' + encodeURIComponent(row.spoken) + '&strength=' + encodeURIComponent(row.strength || ''));
  let results = res.status === 200 ? res.data.results || [] : [];
  if (row.maker) {
    const mine = results.filter(x => String(x.item.maker || '').toLowerCase().startsWith(row.maker));
    if (mine.length) results = mine;
  }
  const d = P.decide(results, { strength: row.strength });
  if (d.status === 'ok') { fillSheetRow(row, d.item); return null; }
  if (d.status === 'choose') {
    const q = { id: ui.nextQuestionId++, type: 'choose', target: 'sheet', rowKey: row.key,
      segment: { spokenName: row.spoken, strength: row.strength || '' }, options: d.options, unsure: !!d.unsure };
    state.sheetQuestions.push(q);
    return q;
  }
  row.itemId = '';
  row.isNew = true;
  return null;
}

// A matched medicine fills the name, the company and (when not said) the MRP.
export function fillSheetRow(row, item) {
  row.itemId = item.id;
  row.isNew = false;
  row.name = displayName(item);
  if (!row.company) row.company = item.maker || '';
  if (!(row.mrp > 0)) row.mrp = item.price;
  if (!row.unitWord) row.unitWord = item.pack || '';
}

export async function chooseSheetItem(key, item) {
  const row = state.sheet.rows.find(r => r.key === key);
  if (!row) return;
  fillSheetRow(row, item);
  renderSheet();
  render();
  scheduleSheetSave();
  say(sheetReadback(row));
}

// "Telma 40, 20 patte, March 2028. Agla item boliye." (no purchase rate: that is sensitive)
export function sheetReadback(row) {
  const bits = [row.name];
  if (row.qty > 0) bits.push(`${formatQty(row.qty)} ${sheetUnitWord(row)}`.trim());
  if (row.expiry) bits.push(monthYearLong(row.expiry));
  if (row.isNew && !row.itemId) bits.push(t('newItemTag'));
  return `${bits.join(', ')}. ${t('sheetNext')}`;
}
export function sheetUnitWord(row) {
  const w = String(row.unitWord || '').toLowerCase();
  const many = !(row.qty === 1);
  if (/^(patta|patte|patti|pattey|pata|strip|strips)$/.test(w)) return t(many ? 'unitStripN' : 'unitStrip1');
  if (TAB_UNIT_RE.test(w)) return t(many ? 'unitTabN' : 'unitTab1');
  return row.unitWord || '';
}

export async function runSheetCommand(cmd) {
  const rows = state.sheet.rows;
  if (cmd.type === 'newSheet') {
    if (!rows.length) return newSheet();
    state.sheetConfirmNew = true;
    render();
    return say(t('sheetNewConfirm'));
  }
  if (cmd.type === 'export') {
    if (!rows.length) return say(t('sheetEmptyErr'));
    await downloadSheet('xlsx');
    return say(t('sheetDownloaded'));
  }
  if (cmd.type === 'addToStock') return sheetToStock();
  if (state.sheet.addedToStock) return say(t('sheetAlready'));
  if (cmd.type === 'removeRow') {
    const gone = rows[cmd.row - 1];
    if (!gone) return say(t('sheetNoRow'));
    rows.splice(cmd.row - 1, 1);
    state.sheetQuestions = state.sheetQuestions.filter(q => q.rowKey !== gone.key);
    renderSheet(); render(); scheduleSheetSave();
    return say(t('sheetRemoved'));
  }
  if (cmd.type === 'removeLast') {
    const last = rows.pop();
    if (!last) return say(t('sheetEmptyErr'));
    state.sheetQuestions = state.sheetQuestions.filter(q => q.rowKey !== last.key);
    renderSheet(); render(); scheduleSheetSave();
    return say(t('sheetRemoved'));
  }
  if (cmd.type === 'edit') {
    const index = cmd.row ? cmd.row - 1 : rows.length - 1;
    const row = rows[index];
    if (!row) return say(t('sheetNoRow'));
    const f = cmd.fields;
    ['qty', 'expiry', 'mrp', 'rate', 'batch', 'company', 'maker'].forEach(k => { if (f[k] !== undefined) row[k] = f[k]; });
    renderSheet(); scheduleSheetSave();
    return say(t('sheetEdited', { n: index + 1 }) + ' ' + sheetReadback(row).replace(/\.\s[^.]*$/, '.'));
  }
}

export function newSheet() {
  state.sheetConfirmNew = false;
  state.sheet = blankSheet();
  state.sheetQuestions = [];
  try { window.localStorage.removeItem(SHEET_KEY); } catch (e) { /* storage blocked */ }
  renderSheet();
  render();
  return say(t('sheetNewDone'));
}

export function newSheetConfirmCard() {
  const card = el('div', 'question');
  card.appendChild(el('p', 'question-text', t('sheetNewConfirm')));
  const opts = el('div', 'question-options');
  opts.appendChild(button('choice', t('yes'), () => newSheet()));
  opts.appendChild(button('choice choice-skip', t('cancel'), () => { state.sheetConfirmNew = false; render(); }));
  card.appendChild(opts);
  return card;
}

// Download the saved sheet as .xlsx or .csv (the server builds the file).
export async function downloadSheet(kind) {
  const ok = await saveSheetNow();
  if (!ok || !state.sheet.id) { showToast(t('sheetEmptyErr'), 'warn'); return; }
  const a = document.createElement('a');
  a.href = API + '/api/sheets/' + encodeURIComponent(state.sheet.id) + '/export.' + kind;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// WhatsApp summary: title, supplier, item count, total, the first 10 rows.
export function sheetWhatsappText() {
  const sh = state.sheet;
  const total = sh.rows.reduce((a, r) => a + (r.qty > 0 && r.rate > 0 ? r.qty * r.rate : 0), 0);
  const lines = [sh.title];
  if (sh.supplier) lines.push(`${t('supplierLabel')}: ${sh.supplier}`);
  lines.push(`${t('sheetItems', { n: sh.rows.length })} · ${t('total')} ${money(total)}`, '');
  sh.rows.slice(0, 10).forEach((r, i) => {
    lines.push(`${i + 1}. ${r.name}` + (r.qty ? ` — ${formatQty(r.qty)} ${r.unitWord || ''}`.trimEnd() : '') +
      (r.expiry ? ` · ${t('exp')} ${monthYear(r.expiry)}` : '') + (r.rate ? ` · ${money(r.rate)}` : ''));
  });
  if (sh.rows.length > 10) lines.push('…');
  return lines.join('\n');
}

// "Add to stock": the server adds every row through stock-in (creating new items) — only once.
export async function sheetToStock() {
  const sh = state.sheet;
  if (sh.addedToStock) return say(t('sheetAlready'));
  if (!sh.rows.length) return say(t('sheetEmptyErr'));
  const missing = sh.rows.findIndex(r => !(r.qty > 0) || (!r.itemId && !r.isNew));
  if (missing >= 0) { renderSheet(); return say(t('sheetFixRow', { n: missing + 1 })); }
  const saved = await saveSheetNow();
  if (!saved) return;
  const res = await api('/api/sheets/' + encodeURIComponent(sh.id) + '/stock-in', { method: 'POST', body: {} });
  if (res.status !== 201) { showToast(res.data.error || t('error'), 'error'); return say(res.data.error || t('error')); }
  state.sheet = withKeys(res.data.sheet);
  ui.stockDirty = true; emit('stock');
  renderSheet();
  showToast(t('sheetStockDone', { n: sh.rows.length }), 'ok');
  return say(t('sheetStockDone', { n: sh.rows.length }));
}

// "2028-03" -> "Mar 2028" for the expiry cell.
export function expiryCell(expiry) {
  const m = /^(\d{4})-(\d{2})$/.exec(expiry || '');
  return m ? new Date(+m[1], +m[2] - 1, 1).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }) : '';
}

export const SHEET_COLS = [
  ['name', 'colMedicine', 'text'], ['company', 'colCompany', 'text'], ['batch', 'colBatch', 'text'],
  ['expiry', 'colExpiry', 'text'], ['qty', 'colQty', 'num'], ['unitWord', 'colUnit', 'text'],
  ['mrp', 'colMrp', 'num'], ['rate', 'colRate', 'num']
];
export const rowAmount = r => (r.qty > 0 && r.rate > 0 ? Math.round(r.qty * r.rate * 100) / 100 : null);

// Draw the sheet: title, supplier, the table (every cell editable), totals and buttons.
// The table (built once): # and Medicine stay in view while the rest scrolls sideways.
function ensureTable() {
  if ($('sheet-rows')) return;
  const tbl = Table({ columns: [], sticky: 2, id: 'sheet-table' });
  tbl.head.id = 'sheet-head-row';
  tbl.body.id = 'sheet-rows';
  tbl.foot.id = 'sheet-foot';
  fill($('sheet-scroll'), tbl.wrap);
}

export function renderSheet() {
  const sh = state.sheet;
  if (!sh) return;
  ensureTable();
  const empty = $('sheet-empty');
  fill(empty, EmptyState({ icon: 'sheet', title: t('sheetEmptyTitle'), text: t('sheetEmptyExample') }));
  const locked = !!sh.addedToStock;
  const title = $('sheet-title'), supplier = $('sheet-supplier');
  if (document.activeElement !== title) title.value = sh.title;
  if (document.activeElement !== supplier) supplier.value = sh.supplier;
  title.disabled = supplier.disabled = locked;
  $('sheet-status').hidden = !locked;
  $('sheet-empty').hidden = sh.rows.length > 0;
  $('sheet-scroll').hidden = !sh.rows.length;
  const head = $('sheet-head-row');
  clear(head);
  head.appendChild(el('th', 'col-no', '#'));
  SHEET_COLS.forEach(([field, key]) => head.appendChild(el('th', 'col-' + field, t(key))));
  head.appendChild(el('th', 'col-amount', t('colAmount')));
  head.appendChild(el('th', 'col-del', ''));
  const body = $('sheet-rows');
  clear(body);
  sh.rows.forEach((r, i) => body.appendChild(sheetRowView(r, i, locked)));
  renderSheetFoot();
  const has = sh.rows.length > 0;
  $('btn-sheet-xlsx').disabled = $('btn-sheet-csv').disabled = !has;
  $('btn-sheet-stock').disabled = !has || locked;
  const wa = $('btn-sheet-wa');
  wa.href = 'https://wa.me/?text=' + encodeURIComponent(sheetWhatsappText());
  wa.classList.toggle('is-disabled', !has);
}

export function sheetRowView(r, i, locked) {
  const tr = el('tr', '');
  tr.appendChild(el('td', 'col-no', String(i + 1)));
  SHEET_COLS.forEach(([field, , kind]) => {
    const td = el('td', 'col-' + field);
    const input = el('input', 'cell');
    input.type = 'text';
    if (kind === 'num') input.inputMode = 'decimal';
    input.value = field === 'expiry' ? expiryCell(r.expiry) : r[field] === null || r[field] === undefined ? '' : String(r[field]);
    input.disabled = locked;
    input.setAttribute('aria-label', `${t(SHEET_COLS.find(c => c[0] === field)[1])} ${i + 1}`);
    if (field === 'expiry') input.placeholder = 'Mar 2028';
    input.addEventListener('change', () => enqueue(() => editSheetCell(r, field, input, tr)));
    input.addEventListener('keydown', e => { if (e.key === 'Enter') input.blur(); });
    td.appendChild(input);
    if (field === 'name' && r.isNew && !r.itemId) td.appendChild(el('span', 'new-tag', t('newItemTag')));
    tr.appendChild(td);
  });
  tr.appendChild(el('td', 'col-amount num', ''));
  const del = el('td', 'col-del');
  if (!locked) {
    const x = button('row-del', '×', () => {
      const before = state.sheet.rows.slice(), sheet = state.sheet;
      state.sheet.rows = state.sheet.rows.filter(x => x !== r);
      state.sheetQuestions = state.sheetQuestions.filter(q => q.rowKey !== r.key);
      renderSheet(); render(); scheduleSheetSave();
      showUndo({ text: t('removed', { name: r.name || String(i + 1) }), onUndo: () => enqueue(() => {
        if (state.sheet !== sheet || sheet.addedToStock) return;
        sheet.rows = before;
        renderSheet(); scheduleSheetSave();
      }) });
    });
    x.setAttribute('aria-label', t('removeItem', { name: r.name || String(i + 1) }));
    del.appendChild(x);
  }
  tr.appendChild(del);
  updateSheetRowView(tr, r);
  return tr;
}

// Amount and the orange "missing" marks of one row (no redraw, so typing keeps its place).
export function updateSheetRowView(tr, r) {
  const amount = rowAmount(r);
  tr.querySelector('.col-amount').textContent = amount === null ? '' : money(amount);
  tr.querySelector('td.col-name').classList.toggle('missing', !r.name);
  tr.querySelector('td.col-qty').classList.toggle('missing', !(r.qty > 0));
}

export function renderSheetFoot() {
  const foot = $('sheet-foot');
  clear(foot);
  const rows = state.sheet.rows;
  if (!rows.length) return;
  const tr = el('tr', '');
  tr.appendChild(el('td', 'col-no', ''));
  tr.appendChild(el('td', 'col-name', t('total')));
  ['company', 'batch', 'expiry'].forEach(() => tr.appendChild(el('td', '', '')));
  tr.appendChild(el('td', 'col-qty num', formatQty(rows.reduce((a, r) => a + (r.qty > 0 ? r.qty : 0), 0))));
  ['unit', 'mrp', 'rate'].forEach(() => tr.appendChild(el('td', '', '')));
  tr.appendChild(el('td', 'col-amount num', money(rows.reduce((a, r) => a + (rowAmount(r) || 0), 0))));
  tr.appendChild(el('td', '', ''));
  foot.appendChild(tr);
  const wa = $('btn-sheet-wa');
  if (wa) wa.href = 'https://wa.me/?text=' + encodeURIComponent(sheetWhatsappText());
}

// A tapped cell was changed: store it; a new medicine name is matched again.
export async function editSheetCell(r, field, input, tr) {
  const v = input.value.trim();
  if (field === 'qty' || field === 'mrp' || field === 'rate') {
    const n = v === '' ? null : Number(v.replace(/[^\d.]/g, ''));
    r[field] = n > 0 ? n : null;
    input.value = r[field] === null ? '' : String(r[field]);
  } else if (field === 'expiry') {
    const e = v ? P.parseExpiry(v) : '';
    if (v && !e) { showToast(t('badExpiry'), 'warn'); input.value = expiryCell(r.expiry); return; }
    r.expiry = e;
    input.value = expiryCell(e);
  } else if (field === 'unitWord') {
    r.unitWord = v;
    r.unit = TAB_UNIT_RE.test(v.toLowerCase()) ? 'tab' : 'pack';
  } else if (field === 'batch') {
    r.batch = v.toUpperCase();
    input.value = r.batch;
  } else if (field === 'name') {
    r.name = v;
    const seg = P.parse(v)[0];
    r.spoken = seg ? seg.spokenName : v;
    r.strength = seg ? seg.strength : '';
    r.itemId = '';
    r.isNew = false;
    if (r.spoken) {
      const q = await matchSheetRow(r);
      if (r.itemId) r.name = r.name || v;
      renderSheet(); render();
      scheduleSheetSave();
      if (q) say(spokenPrompt(q));
      return;
    }
  } else {
    r[field] = v;
  }
  updateSheetRowView(tr, r);
  renderSheetFoot();
  scheduleSheetSave();
}
