/*
 * parser/sheet.js — voice sheet: one utterance = one purchase row; sheet commands.
 */
import { COMPANY_MARKERS, findCompany, readNumber } from './fuzzy.js';
import { readSegment } from './order.js';
import { BATCH_RE, EXPIRY_RE, latin, monthNumber } from './shop.js';
import { UNIT_WORDS, normalize } from './text.js';

/* ---------------------------------------------------------------- *
 * Voice sheet: one utterance = one purchase row
 * ---------------------------------------------------------------- */

export const SHEET_MRP_RE = /\b(?:mrp|m\s*r\s*p|em\s*a{0,2}r\s*(?:pi|pee)|printed\s+price|maximum\s+retail\s+price)\b\s*(?:rs\.?|₹|rupaye|rupees|rupye)?\s*[:\-]?\s*₹?\s*(\d+(?:\.\d+)?)/gi;
export const SHEET_RATE_RE = /\b(?:purchase(?:\s+(?:rate|price))?|kharid(?:\s+(?:rate|daam|dam|ka))?|lene\s+ka|lene\s+ki|net\s+rate|ptr|rate|ret|reit)\b\s*(?:rs\.?|₹|rupaye|rupees|rupye)?\s*[:\-]?\s*₹?\s*(\d+(?:\.\d+)?)/gi;

// "Telma 40, Glenmark, batch T234, expiry March 2028, bees patte, MRP 180, rate 120" ->
// { name: "telma", strength: "40", company: "Glenmark", maker, batch: "T234", expiry: "2028-03",
//   qty: 20, unit: "pack", unitWord: "patte", mrp: 180, rate: 120 }. Any order; missing fields stay empty.
export function parseSheetRow(text) {
  const out = { name: '', strength: '', company: '', maker: '', batch: '', expiry: '', qty: null, unit: 'pack', unitWord: '', mrp: null, rate: null };
  let t = ' ' + latin(text) + ' ';
  t = t.replace(EXPIRY_RE, (all, mon, yr) => {
    const m = monthNumber(mon);
    if (!m) return all;
    out.expiry = `${yr.length === 2 ? 2000 + +yr : +yr}-${String(m).padStart(2, '0')}`;
    return ' , ';
  });
  t = t.replace(SHEET_MRP_RE, (all, n) => { out.mrp = parseFloat(n); return ' , '; });
  t = t.replace(SHEET_RATE_RE, (all, n) => { out.rate = parseFloat(n); return ' , '; });
  t = t.replace(BATCH_RE, (all, code) => { out.batch = code.toUpperCase(); return ' , '; });
  let words = normalize(t).split(' ').filter(Boolean);
  const comp = findCompany(words, 'query');
  if (comp) {
    out.company = comp.company.name;
    out.maker = comp.company.maker;
    words = words.slice(0, comp.start).concat(words.slice(comp.end + (COMPANY_MARKERS.has(words[comp.end]) ? 1 : 0)));
  }
  const unitWord = words.find(w => w in UNIT_WORDS);
  if (unitWord) out.unitWord = unitWord;
  const seg = readSegment(words);
  out.name = seg.spokenName;
  out.strength = seg.strength;
  out.qty = seg.qtyMissing ? null : seg.qty;
  out.unit = seg.unit;
  return out;
}

// An expiry typed or said on its own: "Mar 2028", "march 28", "3/28", "03 2028", "2028-03" -> "2028-03", or "".
export function parseExpiry(text) {
  const s = String(text || '').trim();
  const iso = /^(\d{4})-(\d{1,2})$/.exec(s);
  if (iso && +iso[2] >= 1 && +iso[2] <= 12) return `${iso[1]}-${iso[2].padStart(2, '0')}`;
  let out = '';
  ('expiry ' + latin(s)).replace(EXPIRY_RE, (all, mon, yr) => {
    const m = monthNumber(mon);
    if (m && !out) out = `${yr.length === 2 ? 2000 + +yr : +yr}-${String(m).padStart(2, '0')}`;
    return all;
  });
  return out;
}

export const ROW_ORDINALS = { pehli: 1, pahli: 1, pehla: 1, first: 1, doosri: 2, dusri: 2, doosra: 2, second: 2, teesri: 3, tisri: 3,
  teesra: 3, third: 3, chauthi: 4, chautha: 4, fourth: 4, paanchvi: 5, panchvi: 5, paanchvin: 5, fifth: 5, chhathi: 6, chhati: 6,
  sixth: 6, saatvi: 7, satvi: 7, seventh: 7, aathvi: 8, athvi: 8, eighth: 8, nauvi: 9, ninth: 9, dasvi: 10, tenth: 10 };
export const QTY_FIELD_RE = /\b(?:qty|quantity|kwantiti|kwantity|matra|maatra|ginti|sankhya|nag)\b\s*(?:ko\s+)?(.+)$/;
export const FREE_FIELD_RE = /\b(?:free|fri|muft|scheme|skim|bonus)\b\s*(?:ko\s+)?([a-z0-9.]+)/;
export const GST_FIELD_RE = /\b(?:gst|tax|jiesti)\b\s*(?:ko\s+)?([a-z0-9.]+)\s*(?:%|percent|pratishat)?/;
export const EDIT_VERB_RE = /\s+(?:karo|kar\s+do|kar\s+dijiye|kijiye|kardo|badlo|badal\s+do|change\s+karo|change\s+kar\s+do|set\s+karo|likho|likh\s+do|rakho|rakh\s+do)$/;

// Commands on the Sheet screen: { type: "removeLast" } | { type: "export" } | { type: "addToStock" } | { type: "newSheet" }
// | { type: "removeRow", row: 5 } | { type: "edit", row: 3 | null (null = the last row),
//   fields: { qty?, free?, gst?, expiry?, mrp?, rate?, batch?, company? } } | null.
export function detectSheetCommand(text) {
  const raw = latin(text).toLowerCase().replace(/[,.;!?]/g, ' ').replace(/\s+/g, ' ').trim();
  const t = normalize(text).replace(/[,.;]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  if (/^(?:pichli|pichhli|pichla|pichhla|last|aakhri|akhri|aakhiri)\s+(?:row|line|item|entry|wali\s+row)\s+(?:hatao|hata\s+do|hata\s+dijiye|delete(?:\s+karo)?|remove(?:\s+karo)?|mitao|mita\s+do|kaato|kato|kaat\s+do)$/.test(t) ||
      /^(?:delete|remove)\s+(?:the\s+)?last\s+(?:row|line)$/.test(t)) return { type: 'removeLast' };
  if (/^(?:sheet\s+(?:save|seve)\s+(?:karo|kar\s+do|kijiye)|excel\s+(?:banao|bana\s+do|banaiye|bana\s+dijiye|download(?:\s+karo)?|bhejo|nikalo)|download\s+(?:karo|excel|kar\s+do)|(?:save|download)\s+(?:the\s+)?(?:sheet|excel))$/.test(t)) return { type: 'export' };
  if (/\bstock\s+(?:mein|me|main|men)\s+(?:daal|dal|daalo|dalo|add|jodo|jod)\s*(?:do|dijiye|karo|kar\s+do|de|dena)?$/.test(t) ||
      /^(?:add\s+(?:it\s+|all\s+|sheet\s+)?to\s+stock|stock\s+in\s+(?:karo|kar\s+do))$/.test(t)) return { type: 'addToStock' };
  if (/^(?:naya|nayi|nai|new)\s+(?:sheet|shit|seet|shiit)(?:\s+(?:banao|shuru\s+karo|kholo))?$/.test(t)) return { type: 'newSheet' };
  // "row 5 hatao", "paanchvi row hatao", "delete row 5"
  const REMOVE = '(?:hatao|hata\\s+do|hata\\s+dijiye|delete(?:\\s+karo)?|remove(?:\\s+karo)?|mitao|mita\\s+do|kaato|kato|kaat\\s+do)';
  const rmNum = new RegExp('^(?:row|line|entry)\\s*(?:number|no|nambar)?\\s*(\\d{1,3})\\s+(?:ko\\s+)?' + REMOVE + '$').exec(t) ||
    /^(?:delete|remove)\s+(?:row|line)\s*(\d{1,3})$/.exec(t);
  if (rmNum) return { type: 'removeRow', row: +rmNum[1] };
  const rmOrd = new RegExp('^([a-z]+)\\s+(?:row|line|entry)\\s+(?:ko\\s+)?' + REMOVE + '$').exec(t);
  if (rmOrd && ROW_ORDINALS[rmOrd[1]]) return { type: 'removeRow', row: ROW_ORDINALS[rmOrd[1]] };

  // Edits end with "karo" ("expiry April 2028 karo", "teesri row ki quantity tees karo") or name a row ("row 3 qty 30").
  let body = raw;
  const hasVerb = EDIT_VERB_RE.test(body);
  body = body.replace(EDIT_VERB_RE, '');
  let row = null;
  const byNumber = /^(?:row|line|entry|number|no|nambar)\s*(\d{1,3})\s*(?:ki|ka|ke|mein|me|wali)?\s+/.exec(body);
  const byOrdinal = /^([a-z]+)\s+(?:row|line|entry)\s*(?:ki|ka|ke|mein|me|wali)?\s+/.exec(body);
  if (byNumber) { row = +byNumber[1]; body = body.slice(byNumber[0].length); }
  else if (byOrdinal && ROW_ORDINALS[byOrdinal[1]]) { row = ROW_ORDINALS[byOrdinal[1]]; body = body.slice(byOrdinal[0].length); }
  if (!hasVerb && row === null) return null;
  const fields = {};
  // "free 2" / "scheme do" (free packs) and "gst 12" (the GST %) — the purchase-bill review uses these.
  const fr = FREE_FIELD_RE.exec(body);
  if (fr) { const n = readNumber(fr[1]); if (n >= 0) fields.free = n; body = body.slice(0, fr.index) + ' ' + body.slice(fr.index + fr[0].length); }
  const g = GST_FIELD_RE.exec(body);
  if (g) { const n = readNumber(g[1]); if ([0, 5, 12, 18, 28].includes(n)) fields.gst = n; body = body.slice(0, g.index) + ' ' + body.slice(g.index + g[0].length); }
  const q = QTY_FIELD_RE.exec(body);
  if (q) { const n = readNumber(q[1]); if (n > 0) fields.qty = n; body = body.slice(0, q.index); }
  const r = parseSheetRow(body);
  ['expiry', 'mrp', 'rate', 'batch', 'company'].forEach(k => { if (r[k]) fields[k] = r[k]; });
  if (fields.company) fields.maker = r.maker;
  if (!Object.keys(fields).length) return null;
  return { type: 'edit', row, fields };
}
