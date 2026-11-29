/*
 * parser/invoice.js — a distributor's purchase invoice (text from pdf.js or OCR) → supplier, invoice no., date,
 * and one row per product: name, pack, batch, expiry (YYYY-MM), qty, free, MRP, rate, GST %, amount.
 *
 *   parseInvoice(lines)   lines: a string (one row per line) or [{ text, cells?: [{ x, w, text }] }]
 *                         cells (x / width of each word) come from pdf.js or Tesseract and give exact columns;
 *                         without them the columns are worked out from the order of the header.
 *   → { supplier, invoiceNo, invoiceDate, billTotal, rows: [{ ..., unclear: ['expiry', ...] }], rowsTotal, header }
 *
 * Pure functions, no DOM: the browser (Stock › Bill scan) and tests/invoice.test.js use the same code.
 */
/* ---------------- Small readers ---------------- */

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

// OCR mistakes inside numbers: O → 0, l / I / | → 1, S → 5, B → 8 (only in tokens that are mostly digits).
function fixDigits(tok) {
  const s = String(tok);
  const digits = (s.match(/\d/g) || []).length;
  if (!digits || digits < s.replace(/[.,\-\/+%]/g, '').length / 2) return s;
  return s.replace(/[Oo]/g, '0').replace(/[lI|]/g, '1').replace(/S/g, '5').replace(/B/g, '8');
}

// "1,234.50" / "Rs.33" / "12%" / "33.0O" → number, or null.
export function readAmount(tok) {
  if (tok === null || tok === undefined) return null;
  let s = fixDigits(String(tok).trim()).replace(/^(?:rs\.?|inr|₹)/i, '').replace(/[%₹]/g, '').replace(/,(?=\d{2,3}\b)/g, '');
  if (!/^-?\d+(?:\.\d+)?$/.test(s)) return null;
  return Math.round(parseFloat(s) * 100) / 100;
}

// Expiry as YYYY-MM from what invoices print: 03/27, 3/27, 03-2027, 03.27, Mar-27, MAR 2027, MAR27, 31/03/2027, 2027-03.
export function normalizeExpiry(text) {
  let s = fixDigits(String(text || '').trim()).toLowerCase().replace(/\s+/g, ' ');
  if (!s) return '';
  const year = y => { let n = +y; if (y.length <= 2) n += 2000; return n >= 2000 && n <= 2099 ? n : null; };
  const out = (y, m) => { const yy = year(y); const mm = +m; return yy && mm >= 1 && mm <= 12 ? `${yy}-${String(mm).padStart(2, '0')}` : ''; };
  let m;
  if ((m = /^(\d{4})[-/.](\d{1,2})$/.exec(s))) return out(m[1], m[2]);                          // 2027-03
  if ((m = /^\d{1,2}[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(s))) return out(m[2], m[1]);       // 31/03/2027
  if ((m = /^(\d{1,2})[-/.](\d{2}|\d{4})$/.exec(s))) return out(m[2], m[1]);                   // 03/27, 03-2027
  if ((m = /^([a-z]{3,9})[\s\-/.']*(\d{2}|\d{4})$/.exec(s))) {                                  // Mar-27, MAR 2027, MAR27, March'27
    const mon = MONTHS[m[1].slice(0, 4)] || MONTHS[m[1].slice(0, 3)];
    return mon ? out(m[2], mon) : '';
  }
  return '';
}
// Does a token look like an expiry (not just any number)?
const isExpiryToken = tok => /[/.\-a-z]/i.test(tok) && !!normalizeExpiry(tok) && !/^\d+\.\d+$/.test(tok);

// "Inv. Date: 12/11/2026" → 2026-11-12
function readDate(text) {
  const m = /(\d{1,2})[\/\-.]([a-z]{3}|\d{1,2})[\/\-.](\d{2,4})/i.exec(text);
  if (!m) return '';
  const mon = /^\d+$/.test(m[2]) ? +m[2] : MONTHS[m[2].toLowerCase()];
  let y = +m[3]; if (m[3].length === 2) y += 2000;
  if (!(mon >= 1 && mon <= 12) || +m[1] < 1 || +m[1] > 31 || y < 2000 || y > 2099) return '';
  return `${y}-${String(mon).padStart(2, '0')}-${String(+m[1]).padStart(2, '0')}`;
}

/* ---------------- Columns ---------------- */

// Header words → column kind. Unknown header words join the column before them ("Product Name", "Exp. Date").
const KINDS = [
  ['sno', /^(?:s\.?\s?no\.?|sr\.?|sl\.?|#|sno)$/],
  ['product', /^(?:products?|items?|description|particulars|medicines?|name)$/],
  ['company', /^(?:mfg|mfr|mfgr|company|co\.?|make|mkt)$/],
  ['hsn', /^(?:hsn(?:\/sac)?|hsn\/sac|sac)$/],
  ['pack', /^(?:pack|pkg|packing|pck|size)$/],
  ['batch', /^(?:batch|b\.?\s?no\.?|bno|lot|batch\s?no)$/],
  ['expiry', /^(?:exp\.?|expiry|exp\.?\s?dt\.?|expdt|exp\/dt)$/],
  ['qty', /^(?:qty\.?|quantity|qnty|nos|qty\.?\s?\(?strips?\)?)$/],
  ['free', /^(?:free|fr\.?|sch\.?|scheme|bonus|f\.?qty)$/],
  ['mrp', /^m\.?r\.?p\.?$/],
  ['rate', /^(?:rate|ptr|pts|p\.?rate|price|pur\.?\s?rate)$/],
  ['disc', /^(?:disc\.?|dis\.?|discount|cd|disc%)$/],
  ['gst', /^(?:gst\.?%?|igst|cgst|sgst|tax%?|gst\s?%|tax)$/],
  ['amount', /^(?:amount|amt\.?|value|net\.?\s?amt|total|taxable|net)$/]
];
const NUMERIC = new Set(['qty', 'free', 'mrp', 'rate', 'disc', 'gst', 'amount', 'hsn', 'sno']);
const kindOf = word => { const w = word.toLowerCase().replace(/[:()]/g, ''); for (const [k, re] of KINDS) if (re.test(w)) return k; return null; };

// The header line: the one with the most column names (at least 3, one of them product / qty / batch).
function findHeader(lines) {
  let best = -1, bestScore = 0;
  lines.forEach((l, i) => {
    const kinds = new Set(words(l).map(w => kindOf(w.text)).filter(Boolean));
    const score = kinds.size + (kinds.has('product') ? 1 : 0);
    if (kinds.size >= 3 && (kinds.has('product') || kinds.has('qty') || kinds.has('batch')) && score > bestScore) { best = i; bestScore = score; }
  });
  return best;
}

// The words of a line, with positions when known.
function words(line) {
  if (line.cells && line.cells.length) {
    return line.cells.flatMap(c => {
      const parts = String(c.text).trim().split(/\s+/).filter(Boolean);
      if (parts.length <= 1) return parts.map(p => ({ text: p, x: c.x, w: c.w || 0 }));
      const per = (c.w || 0) / String(c.text).length;   // spread a multi-word cell across its width
      let pos = c.x;
      return parts.map(p => { const w = { text: p, x: pos, w: p.length * per }; pos += (p.length + 1) * per; return w; });
    });
  }
  return line.text.split(/\s+/).filter(Boolean).map(text => ({ text }));
}

// Header kinds in order, with the x range of each column when positions are known.
function headerColumns(line) {
  const cols = [];
  words(line).forEach(w => {
    const k = kindOf(w.text);
    const last = cols[cols.length - 1];
    if (k && !(last && last.kind === k)) cols.push({ kind: k, x0: w.x, x1: w.x + (w.w || 0) });
    else if (last) last.x1 = Math.max(last.x1, w.x + (w.w || 0));
    else if (!k) cols.push({ kind: 'skip', x0: w.x, x1: w.x + (w.w || 0) });
  });
  return cols;
}

/* ---------------- Rows ---------------- */

const STOP_RE = /\b(?:grand\s*total|sub\s*total|net\s*(?:amount|amt|payable|total)|total\s*(?:amount|amt|qty|items)?|amount\s*in\s*words|rupees|taxable\s*value|e\s*&\s*o\s*e|terms|declaration|bank\s*details|round\s*off)\b/i;
const PACK_RE = /^(?:\d+\s*['’`]?\s*s|\d+\s*[x*×]\s*\d+|\d+(?:tabs?|caps?|ml|gm|g|nos|n|strips?|t|c))$/i;

// With positions: every word goes to the header column it overlaps most (else the nearest one).
function splitByPosition(line, cols) {
  const out = cols.map(() => []);
  words(line).forEach(w => {
    let best = -1, bestOverlap = 0, bestDist = Infinity;
    const a = w.x, b = w.x + (w.w || 0), c = (a + b) / 2;
    cols.forEach((col, i) => {
      const next = cols[i + 1];
      // A column reaches to the start of the next one (numbers are often right-aligned under their header).
      const lo = col.x0 - 4, hi = next ? Math.max(col.x1, next.x0) : Infinity;
      const overlap = Math.min(b, hi) - Math.max(a, lo);
      const dist = Math.abs(c - (col.x0 + col.x1) / 2);
      if (overlap > bestOverlap || (bestOverlap <= 0 && overlap <= 0 && dist < bestDist)) { best = i; bestOverlap = Math.max(overlap, 0); bestDist = dist; }
    });
    if (best >= 0) out[best].push(w.text);
  });
  const cells = {};
  cols.forEach((col, i) => { if (out[i].length) cells[col.kind] = (cells[col.kind] ? cells[col.kind] + ' ' : '') + out[i].join(' '); });
  return cells;
}

// Without positions: the expiry is the anchor; numbers after it follow the header's order (blank columns —
// usually Free or Disc — are found by checking qty × rate against the amount); before it come the batch and the name.
function splitByOrder(line, cols) {
  const order = cols.map(c => c.kind);
  let toks = words(line).map(w => w.text.replace(/^\|+|\|+$/g, '')).filter(Boolean);
  const cells = {};
  if (order[0] === 'sno' && /^\d{1,3}\.?$/.test(toks[0])) toks = toks.slice(1);
  const e = toks.findIndex((t, i) => i > 0 && isExpiryToken(t));
  const iExp = order.indexOf('expiry'), iBatch = order.indexOf('batch');
  let before = e >= 0 ? toks.slice(0, e) : toks.slice();
  let after = e >= 0 ? toks.slice(e + 1) : [];
  if (e >= 0) cells.expiry = toks[e];
  // Batch right before the expiry (or right after it when the header says so).
  if (iBatch >= 0 && e >= 0) {
    if (iBatch > iExp && after.length && /[a-z]/i.test(after[0])) cells.batch = after.shift();
    else if (before.length > 1) cells.batch = before.pop();
  }
  // Numbers after the expiry, in header order.
  const numKinds = order.slice((iExp >= 0 ? iExp : Math.max(iBatch, 0)) + 1).filter(k => NUMERIC.has(k) && k !== 'hsn' && k !== 'sno');
  const isNum = t => /^[\dOoIlS.,+%]+$/.test(t) && /\d/.test(t);
  if (e < 0) {
    // No readable expiry: the numbers at the end of the line are the numeric columns; the batch is the last
    // word with a digit before them (anything unreadable in between is the expiry the review will ask for).
    let k = toks.length;
    while (k > 0 && isNum(toks[k - 1].replace(/[,|]/g, ''))) k--;
    after = toks.slice(k);
    before = toks.slice(0, k);
    while (before.length && !/[a-z0-9]/i.test(before[before.length - 1])) before.pop();
    if (iBatch >= 0 && before.length > 1 && /\d/.test(before[before.length - 1]) && /[a-z]/i.test(before[before.length - 1])) cells.batch = before.pop();
  }
  const nums = after.map(t => t.replace(/[,|]/g, '')).filter(isNum);
  assignNumbers(nums, numKinds.slice(-Math.max(nums.length, numKinds.length)), cells);
  // Before the batch: HSN (4–8 digits), pack ("15's", "1x10", "10 TAB"), and the name.
  if (order.includes('hsn')) { const h = before.findIndex(t => /^\d{4,8}$/.test(t)); if (h > 0) before.splice(h, 1); }
  if (order.includes('pack')) {
    const p = before.length > 1 ? before.length - 1 : -1;
    if (p > 0 && PACK_RE.test(before[p])) cells.pack = before.splice(p, 1)[0];
    else if (p > 1 && /^\d+$/.test(before[p - 1]) && /^(?:tabs?|caps?|ml|gm|strips?|'s|s)$/i.test(before[p])) cells.pack = before.splice(p - 1, 2).join(' ');
  }
  if (before.length) cells.product = before.join(' ');
  return cells;
}

// Put n numbers into the k numeric columns. When fewer numbers than columns, leave out optional columns
// (free, disc, gst) choosing the combination where qty × rate best explains the amount.
function assignNumbers(nums, kinds, cells) {
  if (!nums.length) return;
  if (nums.length >= kinds.length) {
    kinds.forEach((k, i) => { cells[k] = nums[i]; });
    if (nums.length > kinds.length && !kinds.includes('amount')) cells.amount = nums[nums.length - 1];
    return;
  }
  const optional = kinds.filter(k => k === 'free' || k === 'disc' || k === 'gst');
  const drop = kinds.length - nums.length;
  let best = null, bestScore = Infinity;
  const combos = (arr, n, start = 0, pick = []) => (n === 0 ? [pick] : arr.slice(start).flatMap((x, i) => combos(arr, n - 1, start + i + 1, pick.concat(x))));
  for (const skip of drop <= optional.length ? combos(optional, drop) : [[]]) {
    const use = kinds.filter(k => !skip.includes(k)).slice(-nums.length);
    const trial = {};
    use.forEach((k, i) => { trial[k] = readAmount(nums[i]); });
    const score = consistency(trial);
    if (score < bestScore) { best = use; bestScore = score; }
  }
  best.forEach((k, i) => { cells[k] = nums[i]; });
}

// How far the numbers of a row are from agreeing (0 = qty × rate explains the amount, with or without GST).
function consistency(r) {
  const qty = r.qty, rate = r.rate, amt = r.amount;
  let score = 0;
  if (!(qty > 0)) score += 5;
  if (r.mrp > 0 && rate > 0 && rate > r.mrp * 1.02) score += 3;
  if (r.gst !== undefined && r.gst !== null && ![0, 5, 12, 18, 28].includes(r.gst)) score += 2;
  if (qty > 0 && rate > 0 && amt > 0) {
    const base = qty * rate;
    const fits = [base, base * (1 + (r.gst || 0) / 100), base * (1 - (r.disc || 0) / 100), base * (1 - (r.disc || 0) / 100) * (1 + (r.gst || 0) / 100)];
    score += Math.min(...fits.map(v => Math.abs(v - amt) / amt));
  }
  return score;
}

// One row from its cells, with the cells that need a look marked unclear.
function buildRow(cells) {
  const row = {
    name: String(cells.product || '').replace(/\s+/g, ' ').replace(/^[^A-Za-z0-9]+/, '').trim(),
    company: String(cells.company || '').trim(),
    pack: String(cells.pack || '').trim(),
    batch: String(cells.batch || '').replace(/[^A-Za-z0-9\-\/]/g, '').toUpperCase(),
    expiry: normalizeExpiry(cells.expiry),
    qty: null, free: 0, mrp: readAmount(cells.mrp), rate: readAmount(cells.rate),
    gst: readAmount(cells.gst), amount: readAmount(cells.amount), unclear: []
  };
  // "10+2" in the Qty column = 10 bought + 2 free
  const q = String(cells.qty || '').replace(/\s/g, '');
  const plus = /^(\d+)\+(\d+)$/.exec(fixDigits(q));
  if (plus) { row.qty = +plus[1]; row.free = +plus[2]; } else row.qty = readAmount(q);
  if (cells.free !== undefined && cells.free !== '') { const f = readAmount(cells.free); if (f !== null) row.free = f; else row.unclear.push('free'); }
  if (row.gst !== null && ![0, 5, 12, 18, 28].includes(row.gst)) { row.unclear.push('gst'); }
  if (!row.name) row.unclear.push('name');
  if (!row.batch) row.unclear.push('batch');
  if (!row.expiry) row.unclear.push('expiry');
  if (!(row.qty > 0)) row.unclear.push('qty');
  if (!(row.mrp > 0)) row.unclear.push('mrp');
  if (!(row.rate > 0)) row.unclear.push('rate');
  if (row.mrp > 0 && row.rate > 0 && row.rate > row.mrp * 1.02) row.unclear.push('rate', 'mrp');
  if (row.qty > 0 && row.rate > 0 && row.amount > 0 && consistency(row) > 0.03) row.unclear.push('amount');
  row.unclear = [...new Set(row.unclear)];
  return row;
}

const hasNumbers = text => (String(text).match(/\d+(?:\.\d+)?/g) || []).length;

/* ---------------- The whole invoice ---------------- */

export function parseInvoice(input) {
  const lines = (typeof input === 'string' ? input.split(/\r?\n/).map(text => ({ text })) : input)
    .map(l => ({ ...l, text: String(l.text || '').replace(/\|/g, ' ').replace(/\s+/g, ' ').trim() }))
    .filter(l => l.text);
  const h = findHeader(lines);
  const cols = h >= 0 ? headerColumns(lines[h]) : [];
  const positional = h >= 0 && !!(lines[h].cells && lines[h].cells.length) && cols.every(c => Number.isFinite(c.x0));
  const result = { supplier: '', invoiceNo: '', invoiceDate: '', billTotal: null, rows: [], rowsTotal: 0, header: cols.map(c => c.kind) };

  // Supplier, invoice no., date: from the lines above the table (date / number may also sit beside it).
  const top = h >= 0 ? lines.slice(0, h) : lines.slice(0, 12);
  const BUYER = /\b(?:bill\s*to|buyer|ship\s*to|consignee|party|customer|sold\s*to|m\/s)\b/i;
  const SELLER = /\b(?:pharma\w*|medical|medicos?|distribut\w*|agenc\w*|enterprises?|traders?|drugs?|health\s*care|healthcare|chemists?|surgicals?|& co|pvt|ltd|llp|associates|marketing)\b/i;
  let buyerSeen = false;
  for (const l of top) {
    if (BUYER.test(l.text)) buyerSeen = true;
    if (!result.supplier && !buyerSeen && SELLER.test(l.text) && !/\b(?:invoice|gstin|d\.?\s?l\.?\s?no|phone|ph\.?|mob|email|date)\b/i.test(l.text)) {
      result.supplier = l.text.replace(/^(?:from|supplier|seller)\s*[:\-]\s*/i, '').slice(0, 80);
    }
    if (!result.invoiceNo) {
      const m = /\b(?:[il1|]nvoice|inv|bill)\s*(?:no|number|#)\.?\s*[:\-]?\s*([A-Z0-9][A-Z0-9\/\-]{1,24})/i.exec(l.text);
      if (m && /\d/.test(m[1])) result.invoiceNo = m[1].toUpperCase();
    }
    if (!result.invoiceDate && /\b(?:date|dt|dated)\b/i.test(l.text)) result.invoiceDate = readDate(l.text.replace(/.*?\b(?:date|dt|dated)\b/i, ''));
  }
  if (!result.supplier) {
    const first = top.find(l => /[a-z]{3}/i.test(l.text) && !/\b(?:tax\s*invoice|invoice|gst\s*invoice|bill\s*of\s*supply|original|duplicate|copy)\b/i.test(l.text));
    if (first) result.supplier = first.text.slice(0, 80);
  }
  if (!result.invoiceDate) { const d = top.map(l => readDate(l.text)).find(Boolean); if (d) result.invoiceDate = d; }

  // The rows: until a total / footer line. A line with no numbers continues the previous product's name.
  let pendingName = '';
  for (let i = h + 1; h >= 0 && i < lines.length; i++) {
    const l = lines[i];
    if (STOP_RE.test(l.text)) {
      if (/\b(?:grand\s*total|net\s*(?:amount|payable)|amount\s*in\s*words)\b/i.test(l.text)) break;
      continue;
    }
    const cells = positional ? splitByPosition(l, cols) : splitByOrder(l, cols);
    const looksLikeRow = (cells.qty || cells.amount || cells.rate || cells.mrp) && (cells.expiry || cells.batch || hasNumbers(l.text) >= 3);
    if (!looksLikeRow) {
      const extra = (positional ? cells.product || '' : l.text).trim();
      if (/[a-z]{2}/i.test(extra) && hasNumbers(extra) <= 1) {
        const prev = result.rows[result.rows.length - 1];
        if (prev && !pendingName) prev.name = (prev.name + ' ' + extra).trim();
        else pendingName = (pendingName + ' ' + extra).trim();
      }
      continue;
    }
    const row = buildRow(cells);
    if (pendingName) { row.name = (pendingName + ' ' + row.name).trim(); pendingName = ''; row.unclear = row.unclear.filter(u => u !== 'name'); }
    result.rows.push(row);
  }
  // The bill total below the table: Grand total / Net amount / Invoice total beat a plain "Total";
  // Sub total, Total qty and Taxable value are never the bill total.
  const TOTALS = [/\b(?:grand\s*total|net\s*(?:amount|amt|payable|total)|invoice\s*(?:total|amount|value)|bill\s*(?:amount|total))\b/i,
    /\btotal\s*(?:amount|amt|value)\b/i, /\btotal\b/i];
  let bestLevel = TOTALS.length;
  for (let i = Math.max(h + 1, 0); i < lines.length; i++) {
    const text = lines[i].text;
    if (/\b(?:sub\s*total|total\s*(?:qty|quantity|items)|taxable)\b/i.test(text)) continue;
    const level = TOTALS.findIndex(re => re.test(text));
    const nums = text.match(/\d[\d,]*\.\d{2}\b|\d[\d,]{2,}\b/g);
    if (level >= 0 && level < bestLevel && nums) { result.billTotal = readAmount(nums[nums.length - 1].replace(/,/g, '')); bestLevel = level; }
  }
  // A pack size left at the end of a name ("… TABLETS 10'S", OCR "Tab l5's") goes to Pack.
  const packFix = t => t.replace(/^[lI|](?=\d)/, '1').replace(/(\d)[Oo]/g, '$10');
  result.rows.forEach(row => {
    const tail = /\s+(\S+)$/.exec(row.name);
    if (tail && !row.pack && PACK_RE.test(packFix(tail[1]))) { row.pack = packFix(tail[1]).toUpperCase(); row.name = row.name.slice(0, tail.index).trim(); }
  });
  result.rowsTotal = rowsTotal(result.rows);
  return result;
}

// What the rows add up to: their amounts, or qty × rate (+ GST) when a row has no amount.
export function rowsTotal(rows) {
  const sum = rows.reduce((a, r) => a + (r.amount > 0 ? r.amount : (r.qty > 0 && r.rate > 0 ? r.qty * r.rate * (1 + (r.gst || 0) / 100) : 0)), 0);
  return Math.round(sum * 100) / 100;
}

// Do the rows explain the bill total? (within ₹1 or 1 %, to allow round off and discounts shown as one line)
export function totalsMatch(rows, billTotal) {
  if (!(billTotal > 0)) return null;
  const t = rowsTotal(rows);
  return Math.abs(t - billTotal) <= Math.max(1, billTotal * 0.01);
}

// Text items from pdf.js (str + transform) → lines with cells, top to bottom, left to right.
export function linesFromPdfItems(items) {
  const pts = items.filter(it => it.str && it.str.trim()).map(it => ({ text: it.str, x: it.transform[4], y: it.transform[5], w: it.width || it.str.length * 5, h: Math.abs(it.transform[3]) || 10 }));
  pts.sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  for (const p of pts) {
    const line = lines.find(l => Math.abs(l.y - p.y) <= Math.max(2, p.h * 0.4));
    if (line) line.cells.push(p); else lines.push({ y: p.y, cells: [p] });
  }
  return lines.map(l => {
    l.cells.sort((a, b) => a.x - b.x);
    // Glue pieces of one word that pdf.js split (gap smaller than ~ a space).
    const cells = [];
    l.cells.forEach(c => {
      const last = cells[cells.length - 1];
      const space = (c.w / Math.max(1, c.text.length)) * 0.6;
      if (last && c.x - (last.x + last.w) < space) { last.text += c.text; last.w = c.x + c.w - last.x; }
      else cells.push({ text: c.text, x: c.x, w: c.w });
    });
    return { text: cells.map(c => c.text).join(' '), cells };
  });
}

// Tesseract's output (lines of words with bbox) → lines with cells.
export function linesFromOcr(ocrLines) {
  return ocrLines.map(l => {
    const cells = (l.words || []).filter(w => w.text && w.text.trim()).map(w => ({ text: w.text, x: w.bbox.x0, w: w.bbox.x1 - w.bbox.x0, conf: w.confidence }));
    return { text: cells.map(c => c.text).join(' ') || l.text || '', cells };
  });
}
