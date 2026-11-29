/*
 * screens/stock/scan.js — Stock › Scan purchase bill: photo (camera with 3-2-1, or upload) or PDF → read on this
 * device (pdf.js text, else Tesseract OCR) → rows matched to the medicine list → a review the chemist must check
 * → Save: every row becomes a stock batch (POST /api/purchase-bills). Optional AI reading when the server has a key.
 *
 * Voice while the review is open: "teesri row expiry March 2028", "row 5 hatao", "row 4 free 2", "haan" (save).
 */
import * as P from '../../parser/index.js';
import { t } from '../../i18n/index.js';
import { api } from '../../services/api.js';
import { emit, state } from '../../state/store.js';
import { Badge, Button, Table, closeSheets, confirmSheet, fill, openSheet, showToast } from '../../ui/components/index.js';
import { $, el, enqueue } from '../../ui/dom.js';
import { formatQty, money } from '../../ui/format.js';
import { setView } from '../../ui/shell.js';
import { feedback } from '../../voice/commands.js';
import { say } from '../../voice/reply.js';

const GST = [0, 5, 12, 18, 28];
let nextKey = 1;
let stream = null, countdown = null;
let aiAvailable = false;

/* ---------------- Opening and reading ---------------- */

export function openScan() {
  setView('stock', { pane: 'list' });
  $('scan-options').hidden = false;
  $('scan-camera').hidden = true;
  $('scan-progress-box').hidden = true;
  openSheet('scan-sheet');
  feedback('📷 ' + t('scanTitle'));
}

function progress(fraction, text) {
  $('scan-options').hidden = true;
  $('scan-camera').hidden = true;
  $('scan-progress-box').hidden = false;
  $('scan-progress').value = Math.max(0, Math.min(1, fraction || 0));
  if (text) $('scan-progress-text').textContent = text;
}

function stopCamera() {
  clearInterval(countdown); countdown = null;
  if (stream) { stream.getTracks().forEach(tr => tr.stop()); stream = null; }
  const v = $('scan-video'); if (v) v.srcObject = null;
  $('scan-count').textContent = '';
}

// Rear camera on phones, the webcam on a laptop; the photo is taken after 3, 2, 1 (or at once with the button).
async function startCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { showToast(t('scanNoCamera'), 'warn'); return; }
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
  } catch (e) { showToast(t('scanNoCamera'), 'warn'); return; }
  const video = $('scan-video');
  video.srcObject = stream;
  await video.play().catch(() => {});
  $('scan-options').hidden = true;
  $('scan-camera').hidden = false;
  let n = 3;
  $('scan-count').textContent = String(n);
  countdown = setInterval(() => {
    n--;
    if (n > 0) { $('scan-count').textContent = String(n); return; }
    capture();
  }, 1000);
}

function capture() {
  const video = $('scan-video');
  if (!stream || !video.videoWidth) return;
  const shot = document.createElement('canvas');
  shot.width = video.videoWidth; shot.height = video.videoHeight;
  shot.getContext('2d').drawImage(video, 0, 0);
  stopCamera();
  return enqueue(() => safely(() => readImage(shot, 'photo')));
}

// A read that fails (a broken file, the reader not loading) says so and goes back to the choices — never a dead end.
async function safely(task) {
  try { await task(); }
  catch (err) {
    console.error('[scan]', err);
    $('scan-progress-box').hidden = true;
    $('scan-camera').hidden = true;
    $('scan-options').hidden = false;
    showToast(t('scanFailed'), 'error');
    say(t('scanFailed'));
  }
}

async function readImage(source, how) {
  progress(0.02, t('scanLoadingOcr'));
  const { ocrCanvas, preprocess } = await import('../../services/ocr.js');
  const canvas = preprocess(source);
  const lines = await ocrCanvas(canvas, (p, status) => progress(p, /recogniz/i.test(status || '') ? t('scanReading') : t('scanLoadingOcr')));
  return review(P.linesFromOcr(lines), how, lines.map(l => l.text).join('\n'));
}

async function readPhotoFile(file) {
  if (!file) return;
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    await readImage(img, 'photo');
  } finally { URL.revokeObjectURL(url); }
}

async function readPdfFile(file) {
  if (!file) return;
  progress(0.02, t('scanReadingPdf'));
  const { readPdf } = await import('../../services/pdf.js');
  const out = await readPdf(file, p => progress(p, t('scanReadingPdf')));
  if (out.lines.length) return review(out.lines, 'pdf', out.lines.map(l => l.text).join('\n'));
  // A scanned PDF: OCR every page picture.
  const { ocrCanvas, preprocess } = await import('../../services/ocr.js');
  const all = [];
  for (let i = 0; i < out.scanned.length; i++) {
    const lines = await ocrCanvas(preprocess(out.scanned[i]), p => progress((i + p) / out.scanned.length, t('scanReading')));
    all.push(...P.linesFromOcr(lines));
  }
  return review(all, 'scanpdf', all.map(l => l.text).join('\n'));
}

/* ---------------- From text to the review ---------------- */

async function review(lines, how, rawText) {
  const parsed = P.parseInvoice(lines);
  closeSheets();
  if (!parsed.rows.length) {
    showToast(t('scanNothing'), 'warn');
    say(t('scanNothing'));
    state.scan = { supplier: parsed.supplier, invoiceNo: parsed.invoiceNo, invoiceDate: parsed.invoiceDate, billTotal: parsed.billTotal, rows: [], how, rawText };
    renderScan();
    return;
  }
  state.scan = { supplier: parsed.supplier, invoiceNo: parsed.invoiceNo, invoiceDate: parsed.invoiceDate, billTotal: parsed.billTotal,
    rows: parsed.rows.map(r => ({ ...r, key: nextKey++, unclear: new Set(r.unclear), itemId: '', options: [], isNew: false })), how, rawText, duplicate: null };
  await matchRows(state.scan.rows);
  await checkDuplicate();
  renderScan();
  const unclear = state.scan.rows.filter(r => r.unclear.size || !(r.itemId || r.isNew)).length;
  say(t('scanReadSay', { n: state.scan.rows.length, unclear }));
  feedback('🧾 ' + t('scanReadSay', { n: state.scan.rows.length, unclear }));
}

// Match each product name to the medicine list: sure → chosen; unsure → choices; nothing → "New item".
async function matchRows(rows) {
  if (!rows.length) return;
  const res = await api('/api/purchase-bills/match', { method: 'POST', body: { names: rows.map(r => r.name) } });
  if (res.status !== 200) { showToast(res.data.error || t('error'), 'error'); return; }
  res.data.results.forEach((m, i) => {
    const r = rows[i];
    r.options = [m.matched, ...m.options].filter(Boolean).filter((o, j, a) => a.findIndex(x => x.id === o.id) === j);
    if (m.matched) { r.itemId = m.matched.id; r.company = r.company || m.matched.maker || ''; r.unclear.delete('name'); }
    else if (!r.options.length) { r.isNew = true; }
    else r.unclear.add('name');
  });
}

async function checkDuplicate() {
  const sc = state.scan;
  sc.duplicate = null;
  if (!sc.supplier || !sc.invoiceNo) return;
  const res = await api('/api/purchase-bills/check?supplier=' + encodeURIComponent(sc.supplier) + '&invoiceNo=' + encodeURIComponent(sc.invoiceNo));
  if (res.status === 200) sc.duplicate = res.data.duplicate;
}

/* ---------------- The review card ---------------- */

const COLS = [['name', 'colMedicine'], ['batch', 'colBatch'], ['expiry', 'colExpiry'], ['qty', 'colQty'], ['free', 'colFree'],
  ['mrp', 'colMrp'], ['rate', 'colRate'], ['gst', 'colGst'], ['amount', 'colAmount'], ['del', '']];

const expiryText = ym => { const m = /^(\d{4})-(\d{2})$/.exec(ym || ''); return m ? new Date(+m[1], +m[2] - 1, 1).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }) : ''; };
const rowAmount = r => (r.amount > 0 ? r.amount : (r.qty > 0 && r.rate > 0 ? Math.round(r.qty * r.rate * (1 + (r.gst || 0) / 100) * 100) / 100 : 0));

function headField(key, labelKey, value, type) {
  const wrap = el('label', 'field');
  wrap.appendChild(el('span', 'field-label', t(labelKey)));
  const input = el('input');
  input.type = type || 'text';
  input.value = value || '';
  input.id = 'scan-' + key;
  input.addEventListener('change', () => enqueue(async () => {
    const sc = state.scan;
    sc[key] = key === 'billTotal' ? (Number(input.value) || null) : input.value.trim();
    if (key === 'supplier' || key === 'invoiceNo') await checkDuplicate();
    renderScan();
  }));
  wrap.appendChild(input);
  return wrap;
}

function medicineCell(r, i) {
  const td = el('td', 'col-name' + (r.unclear.has('name') || !(r.itemId || r.isNew) ? ' missing' : ''));
  const select = el('select', 'cell');
  select.setAttribute('aria-label', `${t('colMedicine')} ${i + 1}`);
  const add = (value, text) => { const o = el('option', '', text); o.value = value; select.appendChild(o); };
  if (!r.itemId && !r.isNew) add('', t('csvChoose'));
  r.options.forEach(o => add(o.id, o.name + (o.maker ? ' · ' + o.maker : '')));
  add('__new', t('scanNewItem', { name: r.name }));
  select.value = r.isNew ? '__new' : r.itemId;
  select.addEventListener('change', () => {
    r.isNew = select.value === '__new';
    r.itemId = r.isNew ? '' : select.value;
    const o = r.options.find(x => x.id === r.itemId);
    if (o && o.maker) r.company = o.maker;
    r.unclear.delete('name');
    renderScan();
  });
  td.appendChild(select);
  td.appendChild(el('span', 'scan-read', [r.name, r.pack, r.company].filter(Boolean).join(' · ')));
  return td;
}

function valueCell(r, i, field) {
  const td = el('td', 'col-' + field + (r.unclear.has(field) ? ' missing' : ''));
  if (field === 'amount') { td.textContent = rowAmount(r) ? money(rowAmount(r)) : '—'; td.classList.add('num'); return td; }
  let input;
  if (field === 'gst') {
    input = el('select', 'cell');
    [['', '—'], ...GST.map(g => [String(g), g + '%'])].forEach(([v, txt]) => { const o = el('option', '', txt); o.value = v; input.appendChild(o); });
    input.value = r.gst === null || r.gst === undefined ? '' : String(r.gst);
  } else {
    input = el('input', 'cell');
    input.type = 'text';
    if (field !== 'batch' && field !== 'expiry') input.inputMode = 'decimal';
    input.value = field === 'expiry' ? expiryText(r.expiry) : r[field] === null || r[field] === undefined ? '' : String(r[field]);
    if (field === 'expiry') input.placeholder = 'Mar 2028';
  }
  input.setAttribute('aria-label', `${t(COLS.find(c => c[0] === field)[1])} ${i + 1}`);
  input.addEventListener('change', () => {
    const v = input.value.trim();
    if (field === 'expiry') {
      const e = v ? (P.normalizeExpiry(v) || P.parseExpiry(v)) : '';
      if (v && !e) { showToast(t('badExpiry'), 'warn'); return; }
      r.expiry = e;
    } else if (field === 'batch') r.batch = v.toUpperCase();
    else if (field === 'gst') r.gst = v === '' ? null : Number(v);
    else { const n = P.readAmount(v); r[field] = v === '' ? (field === 'free' ? 0 : null) : n; }
    if (field === 'qty' || field === 'rate' || field === 'gst') r.amount = null;   // worked out again from qty × rate
    r.unclear.delete(field);
    renderScan();
  });
  td.appendChild(input);
  return td;
}

export function renderScan() {
  const card = $('scan-card');
  const sc = state.scan;
  card.hidden = !sc;
  if (!sc) { fill(card); return; }
  const head = el('div', 'card-head');
  const title = el('h2', 'card-title', t('scanReviewTitle'));
  title.id = 'scan-card-title';
  head.appendChild(title);
  head.appendChild(Badge(t('scanSource_' + (sc.how || 'photo')), 'info'));

  const meta = el('div', 'form-grid');
  meta.appendChild(headField('supplier', 'supplierLabel', sc.supplier));
  meta.appendChild(headField('invoiceNo', 'scanInvoiceNo', sc.invoiceNo));
  meta.appendChild(headField('invoiceDate', 'date', sc.invoiceDate, 'date'));

  const nodes = [head, meta];
  if (sc.duplicate) nodes.push(el('p', 'notice notice-danger', t('scanDuplicate', { no: sc.duplicate })));
  if (!sc.rows.length) nodes.push(el('p', 'notice hint-banner', t('scanNothing')));
  else {
    nodes.push(el('p', 'hint', t('scanReviewHint')));
    const tbl = Table({ columns: COLS.map(([k, key]) => ({ label: key ? t(key) : '', className: 'col-' + k })), sticky: 2, id: 'scan-table' });
    sc.rows.forEach((r, i) => {
      const tr = el('tr');
      tr.appendChild(el('td', 'col-no', String(i + 1)));
      tr.appendChild(medicineCell(r, i));
      ['batch', 'expiry', 'qty', 'free', 'mrp', 'rate', 'gst', 'amount'].forEach(f => tr.appendChild(valueCell(r, i, f)));
      const del = el('td', 'col-del');
      const x = el('button', 'row-del', '×');
      x.type = 'button';
      x.setAttribute('aria-label', t('removeItem', { name: r.name || String(i + 1) }));
      x.addEventListener('click', () => removeRow(i + 1));
      del.appendChild(x);
      tr.appendChild(del);
      tbl.body.appendChild(tr);
    });
    // The first header column is "#"
    tbl.head.insertBefore(el('th', 'col-no', '#'), tbl.head.firstChild);
    nodes.push(tbl.wrap);
    // Rows total vs the bill's total
    const total = P.rowsTotal(sc.rows.map(r => ({ ...r, amount: rowAmount(r) })));
    const ok = P.totalsMatch(sc.rows.map(r => ({ ...r, amount: rowAmount(r) })), sc.billTotal);
    const line = el('div', 'scan-totals');
    line.appendChild(el('span', '', `${t('scanRowsTotal')}: ${money(total)}`));
    line.appendChild(headField('billTotal', 'scanBillTotal', sc.billTotal === null ? '' : String(sc.billTotal), 'text'));
    line.appendChild(ok === null ? Badge(t('scanNoBillTotal'), 'neutral') : ok ? Badge(t('scanTotalsMatch'), 'ok') : Badge(t('scanTotalsDiffer', { diff: money(Math.abs(total - sc.billTotal)) }), 'warn'));
    nodes.push(line);
  }
  const actions = el('div', 'tool-row');
  actions.appendChild(Button({ label: t('scanSave'), variant: 'primary', id: 'scan-save', disabled: !sc.rows.length || !!sc.duplicate, onClick: saveScan }));
  if (aiAvailable && sc.rawText) actions.appendChild(Button({ label: t('scanAi'), variant: 'secondary', id: 'scan-ai', onClick: aiRead }));
  actions.appendChild(Button({ label: t('cancel'), variant: 'text', id: 'scan-cancel', onClick: cancelScan }));
  nodes.push(actions);
  fill(card, nodes);
}

/* ---------------- Edits, voice, save ---------------- */

function removeRow(n) {
  const sc = state.scan;
  const r = sc && sc.rows[n - 1];
  if (!r) { say(t('sheetNoRow')); return; }
  sc.rows.splice(n - 1, 1);
  renderScan();
  feedback(t('removed', { name: r.name || String(n) }));
}

// An utterance while the review is open. Returns true when it was for the review.
export async function processScanVoice(text) {
  const sc = state.scan;
  if (!sc) return false;
  const cmd = P.detectSheetCommand(text);
  if (cmd && cmd.type === 'removeRow') { removeRow(cmd.row); say(t('sheetRemoved')); return true; }
  if (cmd && cmd.type === 'removeLast') { removeRow(sc.rows.length); say(t('sheetRemoved')); return true; }
  if (cmd && cmd.type === 'edit') {
    const i = cmd.row ? cmd.row - 1 : sc.rows.length - 1;
    const r = sc.rows[i];
    if (!r) { say(t('sheetNoRow')); return true; }
    const f = cmd.fields;
    ['qty', 'free', 'gst', 'expiry', 'mrp', 'rate', 'batch', 'company'].forEach(k => { if (f[k] !== undefined) { r[k] = f[k]; r.unclear.delete(k); } });
    if (f.qty !== undefined || f.rate !== undefined || f.gst !== undefined) r.amount = null;
    renderScan();
    say(t('sheetEdited', { n: i + 1 }));
    return true;
  }
  if (P.detectCommand(text) === 'confirm' || (P.routeCommand(text) || {}).action === 'save') { await saveScan(); return true; }
  return false;
}

async function saveScan() {
  const sc = state.scan;
  if (!sc) return;
  const missing = sc.rows.findIndex(r => !(r.itemId || r.isNew) || !(r.qty > 0) || (r.isNew && !(r.mrp > 0)));
  if (missing >= 0) { showToast(t('scanFixRow', { n: missing + 1 }), 'warn'); say(t('scanFixRow', { n: missing + 1 })); return; }
  if (!sc.supplier || !sc.invoiceNo) { showToast(t('scanNeedInvoice'), 'warn'); say(t('scanNeedInvoice')); return; }
  const body = { supplier: sc.supplier, invoiceNo: sc.invoiceNo, invoiceDate: sc.invoiceDate || undefined, billTotal: sc.billTotal || undefined,
    rows: sc.rows.map(r => ({ itemId: r.itemId || undefined, isNew: r.isNew, name: r.name, company: r.company, batch: r.batch, expiry: r.expiry,
      qty: r.qty, free: r.free || 0, mrp: r.mrp, rate: r.rate, gst: r.gst })) };
  const res = await api('/api/purchase-bills', { method: 'POST', body });
  if (res.status === 409) { sc.duplicate = res.data.purchaseNo; renderScan(); showToast(res.data.error, 'error'); say(t('scanDuplicate', { no: res.data.purchaseNo })); return; }
  if (res.status !== 201) { showToast(res.data.error || t('error'), 'error'); return; }
  const packs = sc.rows.reduce((a, r) => a + (r.qty || 0) + (r.free || 0), 0);
  state.scan = null;
  renderScan();
  emit('stock');
  const text = t('scanSaved', { n: res.data.purchase.lines.length, packs: formatQty(packs), no: res.data.purchase.purchaseNo });
  showToast(text + (res.data.created.length ? ' · ' + t('scanCreated', { n: res.data.created.length }) : ''), 'ok');
  say(text);
}

async function cancelScan() {
  const ok = await confirmSheet({ title: t('scanCancelTitle'), text: t('scanCancelText'), confirmLabel: t('scanDiscard'), danger: true });
  if (!ok) return;
  state.scan = null;
  renderScan();
}

// Optional: ask the server's AI (only when GEMINI_API_KEY is set) to read the same text again.
async function aiRead() {
  const sc = state.scan;
  const res = await api('/api/purchase-bills/ai', { method: 'POST', body: { text: sc.rawText }, timeout: 45000 });
  if (res.status !== 200) { showToast(res.data.error || t('error'), 'error'); return; }
  const d = res.data;
  const rows = (Array.isArray(d.rows) ? d.rows : []).map(r => ({
    name: String(r.name || ''), pack: String(r.pack || ''), company: '', batch: String(r.batch || '').toUpperCase(),
    expiry: P.normalizeExpiry(r.expiry) || (/^\d{4}-\d{2}$/.test(r.expiry || '') ? r.expiry : ''),
    qty: Number(r.qty) || null, free: Number(r.free) || 0, mrp: Number(r.mrp) || null, rate: Number(r.rate) || null,
    gst: GST.includes(Number(r.gst)) ? Number(r.gst) : null, amount: Number(r.amount) || null,
    key: nextKey++, unclear: new Set(), itemId: '', options: [], isNew: false }));
  rows.forEach(r => { ['batch', 'expiry', 'qty', 'mrp', 'rate'].forEach(k => { if (!r[k]) r.unclear.add(k); }); });
  Object.assign(sc, { supplier: d.supplier || sc.supplier, invoiceNo: d.invoiceNo || sc.invoiceNo, invoiceDate: d.invoiceDate || sc.invoiceDate,
    billTotal: Number(d.billTotal) || sc.billTotal, rows, how: 'ai' });
  await matchRows(sc.rows);
  await checkDuplicate();
  renderScan();
}

export function setupScan() {
  $('btn-scan-bill').addEventListener('click', openScan);
  $('scan-camera-btn').addEventListener('click', () => startCamera());
  $('scan-capture').addEventListener('click', () => capture());
  $('scan-camera-cancel').addEventListener('click', () => { stopCamera(); $('scan-camera').hidden = true; $('scan-options').hidden = false; });
  $('scan-photo-input').addEventListener('change', e => { const f = e.target.files && e.target.files[0]; e.target.value = ''; enqueue(() => safely(() => readPhotoFile(f))); });
  $('scan-pdf-input').addEventListener('change', e => { const f = e.target.files && e.target.files[0]; e.target.value = ''; enqueue(() => safely(() => readPdfFile(f))); });
  // Closing the sheet (×, Escape, backdrop) turns the camera off.
  document.addEventListener('click', e => { if (e.target.closest && e.target.closest('#scan-sheet .sheet-close, #sheet-backdrop')) stopCamera(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') stopCamera(); });
  document.addEventListener('pharmi:lang', () => { if (state.scan) renderScan(); });
  api('/api/health').then(r => { aiAvailable = r.status === 200 && !!r.data.ai; });
}
