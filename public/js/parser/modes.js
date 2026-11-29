/*
 * parser/modes.js — the "Kitna hua?" counter words, voice privacy phrases and the parchi check.
 */
import { phon } from './fuzzy.js';
import { titleName } from './shop.js';
import { normalize } from './text.js';

/* ---------------------------------------------------------------- *
 * "Kitna hua?" counter: "agla", "aur Pan-D", "Dolo hatao"
 * ---------------------------------------------------------------- */

export const COUNTER_NEXT = new Set(['agla', 'agla customer', 'agle', 'agle customer', 'agla wala', 'next', 'next customer',
  'ho gaya', 'hogaya', 'ho gya', 'bas ho gaya', 'aage', 'aage badho']);
export const COUNTER_ADD_RE = /^(?:aur|or|and|plus|also|ek aur|aur ek|bhi)\s+(.+)$/;
export const COUNTER_REMOVE_RE = /^(.+?)\s+(?:hatao|hata do|hata dijiye|hatana|nikalo|nikal do|cancel karo|remove karo|remove)$|^(?:remove|hatao)\s+(.+)$/;

// { type: "next" } (save this sale, next customer) | { type: "add", rest } ("aur Pan-D ek") |
// { type: "remove", name } ("Dolo hatao") | null. "galat" / "last hatao" stay the removeLast command.
export function detectCounter(text) {
  const t = normalize(text).replace(/[,.;]/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^(?:ji|bhai|bhaiya|please)\s+/, '').replace(/\s+(?:ji|please)$/, '');
  if (!t) return null;
  if (COUNTER_NEXT.has(t)) return { type: 'next' };
  const add = COUNTER_ADD_RE.exec(t);
  if (add) return { type: 'add', rest: add[1] };
  const rm = COUNTER_REMOVE_RE.exec(t);
  if (rm) {
    const name = (rm[1] || rm[2]).trim();
    if (name && !/^(?:last|last item|pichla|pichhla|sab|ye|yeh|isko|galat|item)$/.test(name)) return { type: 'remove', name };
  }
  return null;
}

/* ---------------------------------------------------------------- *
 * Voice privacy: "chup raho", "dheere bolo", "awaaz chalu"
 * ---------------------------------------------------------------- */

export const VOICE_MODE_PHRASES = [
  ['silent', ['chup raho', 'chup', 'chup ho jao', 'silent mode', 'silent', 'awaaz band', 'awaz band', 'aawaz band', 'mute', 'awaaz band karo', 'bolna band karo']],
  ['discreet', ['dheere bolo', 'dhire bolo', 'dheere', 'discreet mode', 'discreet', 'private mode', 'privacy mode', 'dheere se bolo']],
  ['normal', ['bolna shuru karo', 'awaaz chalu', 'awaz chalu', 'aawaz chalu', 'awaaz chalu karo', 'normal mode', 'awaaz on', 'bolo']]
].map(([mode, phrases]) => [mode, phrases.map(x => phon(x))]);

// The voice-reply mode asked for ("normal" | "discreet" | "silent"), or null. The whole utterance
// must be the phrase (compared by sound, so "आवाज़ बंद" and "awaaz band" both count): never an order.
export function detectVoiceMode(text) {
  const key = phon(normalize(text).replace(/[,.;]/g, ' ').split(' ').filter(w => w && !['please', 'ji', 'bhai', 'ab', 'zara', 'jara'].includes(w)).join(' '));
  if (!key) return null;
  for (const [mode, keys] of VOICE_MODE_PHRASES) if (keys.includes(key)) return mode;
  return null;
}

/* ---------------------------------------------------------------- *
 * Parchi check: "parchi check", "bas", "bill bana do", "Dolo mat do"
 * ---------------------------------------------------------------- */

export const CHECK_START_RE = /^(?:(?:parchi|parchee|parchiyan|prescription|parcha)\s+(?:check|chek|chaik|dekho|dekhiye|dekh\s+lo|check\s+karo|chek\s+karo)|check\s+parchi|(?:stock\s+|stok\s+)?(?:check|chek)\s+karo|kya\s+kya\s+hai|kya\s+kya\s+he)\b/;
export const CHECK_END = new Set(['bas', 'bas ho gaya', 'ho gaya', 'hogaya', 'ho gya', 'done', 'bas itna', 'itna hi', 'bas itni', 'khatam', 'that is all', 'thats all']);
export const CHECK_TO_BILL_RE = /\b(?:bill\s+(?:bana\s+do|banao|bana\s+dijiye|bana\s+de|kar\s+do|karo)|sab\s+(?:de\s+do|dedo|de\s+dijiye|de\s+dena)|make\s+(?:the\s+)?bill)\b/;
export const CHECK_REMOVE_RE = /^(.+?)\s+(?:mat|mt|nahi|nahin)\s+(?:do|dena|dijiye|dalo|daalo|chahiye)$|^(.+?)\s+(?:hatao|hata\s+do|hata\s+dijiye|nikalo|nikal\s+do)$/;

// { type: "start", rest } | { type: "end" } | { type: "toBill" } | { type: "remove", name } | null.
// "start" works any time; the others only mean something while a check is open (the app decides).
export function detectCheck(text) {
  const t = normalize(text).replace(/[,.;]/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^(?:ji|bhai|bhaiya|zara|jara|please)\s+/, '').replace(/\s+(?:ji|please|zara|jara)$/, '');
  if (!t) return null;
  const start = CHECK_START_RE.exec(t);
  if (start) {
    // The rest keeps its commas ("parchi check Azee 500, Pan D") so the medicines stay apart.
    let skip = start[0].split(' ').length;
    const rest = normalize(text).split(' ').filter(w => {
      if (skip > 0 && !/^[,.;]$/.test(w)) { skip--; return false; }
      return skip <= 0;
    }).join(' ').replace(/^[\s,.;]+/, '');
    return { type: 'start', rest };
  }
  if (CHECK_END.has(t)) return { type: 'end' };
  if (CHECK_TO_BILL_RE.test(t)) return { type: 'toBill' };
  const rm = CHECK_REMOVE_RE.exec(t);
  if (rm) {
    const name = (rm[1] || rm[2]).trim();
    if (name && !/^(last|pichla|pichhla|sab)$/.test(name)) return { type: 'remove', name };
  }
  return null;
}

// "Bill bana do": what goes on the bill and what goes on the "to order" list.
// rows: [{ spokenName, qty, unit, availability: { id, name, sellable } | null, chosenAlt: { id, name } | null, status }]
// A chosen same-salt alternative is billed instead; an item that cannot be given goes to "to order";
// when more is asked than can be given, the rest is ordered. Rows still waiting for a choice are left out.
export function planCheckToBill(rows) {
  const bill = [], order = [], unresolved = [];
  (rows || []).forEach(r => {
    const qty = Number(r.qty) > 0 ? Number(r.qty) : 1;
    const unit = r.unit === 'tab' ? 'tab' : 'pack';
    if (r.status === 'choose' && !r.availability) { unresolved.push(r); return; }
    if (r.chosenAlt) { bill.push({ id: r.chosenAlt.id, name: r.chosenAlt.name, qty, unit }); return; }
    const a = r.availability;
    const can = a ? Number(a.sellable) || 0 : 0;
    const packsWanted = unit === 'tab' && a && a.packSize ? qty / a.packSize : qty;
    if (a && can > 0) {
      if (packsWanted <= can + 1e-9) bill.push({ id: a.id, name: a.name, qty, unit });
      else {
        bill.push({ id: a.id, name: a.name, qty: Math.floor(can * 100) / 100, unit: 'pack' });
        order.push({ id: a.id, name: a.name, qty: Math.round((packsWanted - can) * 100) / 100 });
      }
    } else {
      order.push({ id: a ? a.id : '', name: a ? a.name : titleName(String(r.spokenName || '').split(' ')), qty });
    }
  });
  return { bill, order, unresolved };
}
