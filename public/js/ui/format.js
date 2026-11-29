/*
 * ui/format.js — formatting for screen and speech: money, quantities, names, pack words, months, Hindi / Hinglish number words.
 */
import { getLang, t } from '../i18n/index.js';

export const round2 = n => Math.round(n * 100) / 100;

// Money as "₹1,234.50" in Indian formatting.
export const moneyFormat = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 });
export function money(n) { return moneyFormat.format(round2(Number(n) || 0)); }

// Quantities: "2", "0.5" — no long decimals.
export function formatQty(n) { return String(round2(n)); }

// Short name used in questions: "Dolo 650", "Pan-D".
export function shortName(item) {
  return [item.brand, item.strength].filter(Boolean).join(' ') || item.name || item.id;
}

// Full name used on the bill: "Dolo 650 Tablet" (falls back to the short name).
export function displayName(item) { return item.name || shortName(item); }

// Pack description: "strip of 15", "bottle".
export function packLabel(item) {
  return item.packSize > 1 ? `${item.pack} of ${item.packSize}` : (item.pack || t('pack'));
}

// Number words for speaking quantities: "ek patta", "do patte", "one strip".
export const SPOKEN_NUMBERS = {
  hinglish: ['', 'ek', 'do', 'teen', 'char', 'paanch', 'chhe', 'saat', 'aath', 'nau', 'das'],
  hi: ['', 'एक', 'दो', 'तीन', 'चार', 'पाँच', 'छह', 'सात', 'आठ', 'नौ', 'दस']
};

// "strip"/"strips", "patta"/"patte", "पत्ता"/"पत्ते", "goli", or the pack word (bottle, tube).
export function unitWord(item, unit, n) {
  const many = n !== 1;
  if (unit === 'tab') return t(many ? 'unitTabN' : 'unitTab1');
  if (item.pack === 'strip') return t(many ? 'unitStripN' : 'unitStrip1');
  const pack = item.pack || t('pack');
  return getLang() === 'en' && many ? pack + 's' : pack;
}

// "Telma 40 ek patta", "Ecosprin 75 do patte", "Dolo 650: 2 strips"
export function qtyPhrase(item, qty, unit) {
  const words = SPOKEN_NUMBERS[getLang()];
  const n = words && Number.isInteger(qty) && qty >= 1 && qty <= 10 ? words[qty] : formatQty(qty);
  return `${n} ${unitWord(item, unit, qty)}`;
}

// "2026-01" -> "Jan 2026" (Hindi month names when the UI is in Hindi).
export function monthYear(expiry) {
  const m = /^(\d{4})-(\d{1,2})/.exec(expiry || '');
  if (!m) return expiry || '';
  return new Date(+m[1], +m[2] - 1, 1).toLocaleDateString(getLang() === 'hi' ? 'hi-IN' : 'en-IN', { month: 'short', year: 'numeric' });
}

// "ek", "do", "teen" in Hinglish / Hindi; digits in English.
export function numberWord(n) {
  const words = SPOKEN_NUMBERS[getLang()];
  const w = words && n >= 1 && n <= 10 ? words[n] : String(n);
  return w.charAt(0).toUpperCase() + w.slice(1);
}

// "2026-12" -> "December 2026" (Hindi month names in Hindi).
export function monthYearLong(expiry) {
  const m = /^(\d{4})-(\d{1,2})/.exec(expiry || '');
  if (!m) return expiry || '';
  return new Date(+m[1], +m[2] - 1, 1).toLocaleDateString(getLang() === 'hi' ? 'hi-IN' : 'en-IN', { month: 'long', year: 'numeric' });
}
