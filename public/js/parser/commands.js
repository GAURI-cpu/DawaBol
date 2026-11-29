/*
 * parser/commands.js — the one voice-command table, the router, the help list, "haan" confirmation, share links.
 */
import { levenshtein, phon } from './fuzzy.js';
import { detectDiscount, detectDoctor, detectPayment, parse } from './order.js';
import { detectCustomer, detectQuery, detectStockIn } from './shop.js';
import { normalize } from './text.js';

/* ---------------------------------------------------------------- *
 * Voice commands: one table, one router
 * ---------------------------------------------------------------- */

// Every whole-utterance command, in Hinglish / English / Hindi (Devanagari is transliterated first).
// Matched by sound, so small recognition errors still work ("bil banao", "prent karo", "watsapp bhejo").
// group: how the help sheet groups them. destructive: asks "Pakka? Haan bolo" first. global: works on
// every screen, also while a question is open, a check is running or the Sheet tab is shown.
export const VOICE_COMMANDS = [
  { action: 'total', group: 'sale', say: ['kitna hua', 'kitna hua total', 'total kitna', 'total kitna hua', 'total batao', 'kitne hue', 'kitna bana', 'how much', 'total', 'कितना हुआ'] },
  { action: 'bill', group: 'sale', say: ['bill banao', 'bill bana do', 'bill do', 'bill chahiye', 'bill dijiye', 'make bill', 'make the bill', 'बिल बनाओ', 'बिल दो'] },
  { action: 'save', group: 'sale', say: ['save karo', 'save kar do', 'save', 'haan', 'han', 'haa', 'haan ji', 'ho gaya', 'hogaya', 'theek hai', 'हाँ', 'हो गया'] },
  { action: 'next', group: 'sale', say: ['agla customer', 'agle customer', 'agla', 'next', 'next customer', 'अगला ग्राहक'] },
  { action: 'undo', group: 'sale', say: ['undo', 'galat', 'galat hai', 'wapas karo', 'wapas', 'galti', 'वापस करो', 'गलत'] },
  { action: 'newBill', group: 'sale', destructive: true, say: ['naya bill', 'new bill', 'sab hatao', 'sab hata do', 'clear', 'cancel', 'radd karo', 'bill radd karo', 'नया बिल', 'सब हटाओ'] },
  { action: 'print', group: 'share', say: ['print karo', 'print nikalo', 'print kar do', 'print', 'printout nikalo', 'print kijiye', 'प्रिंट करो'] },
  { action: 'whatsapp', group: 'share', say: ['whatsapp bhejo', 'whatsapp karo', 'whatsapp par bhejo', 'whatsapp kar do', 'share karo', 'whatsapp', 'व्हाट्सएप भेजो'] },
  { action: 'expiryShare', group: 'share', global: true, say: ['expiry report whatsapp karo', 'expiry report bhejo', 'expiry whatsapp karo', 'expiry report share karo'] },
  { action: 'expiry', group: 'stock', global: true, say: ['expiry batao', 'kya expire ho raha hai', 'expiry dikhao', 'expiry alert', 'alerts dikhao', 'alert dikhao', 'एक्सपायरी बताओ'] },
  { action: 'today', group: 'stock', global: true, say: ['aaj ka hisaab', 'aaj ka hisab', 'aaj ki sale', 'aaj ki bikri', 'today summary', 'today sales', 'आज का हिसाब'] },
  { action: 'check', group: 'stock', global: true, say: ['parchi check', 'parchi check karo', 'parchi dekho', 'stock check karo', 'kya kya hai', 'पर्ची चेक'] },
  { action: 'scanBill', group: 'stock', global: true, say: ['purchase bill scan karo', 'bill ki photo lo', 'purchase bill scan', 'bill scan karo', 'invoice scan karo', 'purchase bill ki photo lo'] },
  { action: 'camera', group: 'camera', global: true, say: ['photo lo', 'photo khicho', 'scan karo', 'snap', 'parchi scan karo', 'band karo', 'camera kholo'] },
  { action: 'reset', group: 'screens', global: true, destructive: true, say: ['reset', 'reset karo', 'demo data reset karo', 'data reset karo'] },
  { action: 'signOut', group: 'screens', global: true, destructive: true, say: ['sign out karo', 'sign out', 'sign out kar do', 'logout karo', 'log out karo', 'logout', 'log out', 'साइन आउट करो'] },
  { action: 'tab', view: 'counter', group: 'screens', global: true, say: ['bill tab', 'bill kholo', 'total kholo', 'kitna hua kholo', 'counter kholo', 'बिल खोलो'] },
  { action: 'tab', view: 'stock', group: 'screens', global: true, say: ['stock kholo', 'stock tab', 'stock dikhao', 'स्टॉक खोलो'] },
  { action: 'tab', view: 'alerts', group: 'screens', global: true, say: ['alerts kholo', 'alert kholo', 'alerts tab', 'alert tab', 'अलर्ट खोलो'] },
  { action: 'tab', view: 'today', group: 'screens', global: true, say: ['aaj kholo', 'today kholo', 'aaj tab', 'today tab', 'आज खोलो'] },
  { action: 'tab', view: 'sheet', group: 'screens', global: true, say: ['sheet kholo', 'sheet tab', 'शीट खोलो'] },
  { action: 'tab', view: 'settings', group: 'screens', global: true, say: ['settings kholo', 'setting kholo', 'settings', 'सेटिंग्स खोलो'] },
  { action: 'mode', mode: 'silent', group: 'voice', global: true, say: ['chup raho', 'silent', 'silent mode', 'awaaz band'] },
  { action: 'mode', mode: 'discreet', group: 'voice', global: true, say: ['dheere bolo', 'discreet', 'discreet mode', 'private mode'] },
  { action: 'mode', mode: 'normal', group: 'voice', global: true, say: ['bolna shuru karo', 'normal', 'normal mode', 'awaaz chalu'] },
  { action: 'theme', theme: 'dark', group: 'voice', global: true, say: ['dark mode', 'dark theme', 'andhera mode', 'night mode'] },
  { action: 'theme', theme: 'light', group: 'voice', global: true, say: ['light mode', 'light theme', 'roshni mode', 'day mode'] },
  { action: 'theme', theme: 'auto', group: 'voice', global: true, say: ['auto theme', 'auto mode', 'theme auto karo'] },
  { action: 'help', group: 'help', global: true, say: ['kya kya bol sakte hain', 'kya kya bol sakte hai', 'help', 'madad', 'commands', 'kya bolun', 'मदद'] }
].map(c => Object.assign({}, c, { keys: c.say.map(x => phon(normalize(x))) }));

// Commands with something to fill in. They are recognised only when nothing else is said;
// mixed into an order ("Sharma ji ke liye Dolo do") the order handles them (customer + Dolo).
export const ARG_COMMANDS = [
  { action: 'customer', group: 'people', example: 'Sharma ji ke liye' },
  { action: 'doctor', group: 'people', example: 'Dr Mehta ki parchi' },
  { action: 'payment', group: 'people', example: 'UPI se' },
  { action: 'discount', group: 'people', example: '10 percent discount' },
  { action: 'stockQuery', group: 'stock', example: 'Dolo 650 kitna bacha hai' },
  { action: 'stockIn', group: 'stock', example: 'Stock aaya: Telma 40 bees patte' }
];
export const ROUTE_FILLERS = new Set(['please', 'plz', 'ji', 'bhai', 'bhaiya', 'zara', 'jara', 'ab', 'abhi', 'jaldi', 'ok']);

// The command a whole utterance asks for: { action, view?, mode?, global, destructive, score, ...args } or null.
// Orders are never commands: the whole utterance has to sound like one command phrase, and an
// order with a customer / doctor / payment / discount in it is left to the order.
export function routeCommand(text) {
  const words = normalize(text).replace(/[,.;!?]/g, ' ').split(' ').filter(w => w && !ROUTE_FILLERS.has(w));
  if (!words.length) return null;
  const key = phon(words.join(' '));
  let best = null, bestScore = 0;
  for (const c of VOICE_COMMANDS) {
    for (const k of c.keys) {
      // Plain edit distance (no "starts with" bonus): brands like "Normalip" or "Kansel-B" must not
      // pass for "normal" or "cancel".
      const score = k === key ? 1 : (k.length >= 6 && key.length >= 6 && k[0] === key[0]
        ? 1 - levenshtein(key, k) / Math.max(key.length, k.length) : 0);
      if (score > bestScore) { best = c; bestScore = score; }
    }
  }
  if (best && bestScore >= 0.87) {
    const out = { action: best.action, global: !!best.global, destructive: !!best.destructive, score: Math.round(bestScore * 100) / 100 };
    if (best.view) out.view = best.view;
    if (best.mode) out.mode = best.mode;
    if (best.theme) out.theme = best.theme;
    return out;
  }
  // Only a customer / doctor / payment / discount said on its own.
  const only = (found, rest) => found && !parse(rest).length && !detectDiscount(rest) && !detectPayment(rest) && !detectDoctor(rest);
  const pay = detectPayment(text);
  if (only(pay, pay && pay.rest)) return { action: 'payment', mode: pay.mode, global: false, destructive: false, score: 1 };
  const disc = detectDiscount(text);
  if (only(disc, disc && disc.rest)) return { action: 'discount', type: disc.type, value: disc.value, global: false, destructive: false, score: 1 };
  const doc = detectDoctor(text);
  if (only(doc, doc && doc.rest)) return { action: 'doctor', name: doc.name, global: false, destructive: false, score: 1 };
  const cust = detectCustomer(text);
  if (only(cust, cust && cust.rest)) return { action: 'customer', name: cust.name, global: false, destructive: false, score: 1 };
  const q = detectQuery(text);
  if (q && q.type === 'stock') return { action: 'stockQuery', name: q.name, strength: q.strength, global: false, destructive: false, score: 1 };
  if (detectStockIn(text)) return { action: 'stockIn', global: false, destructive: false, score: 1 };
  return null;
}

// The help sheet: every command, grouped, with an example to say (or tap).
export const HELP_GROUPS = ['sale', 'people', 'share', 'stock', 'screens', 'voice', 'camera', 'help'];
export function helpGroups() {
  const items = VOICE_COMMANDS.map(c => ({ action: c.action, view: c.view, mode: c.mode, theme: c.theme, group: c.group, example: c.say[0], also: c.say.slice(1, 3) }))
    .concat(ARG_COMMANDS.map(c => ({ action: c.action, group: c.group, example: c.example, also: [] })));
  return HELP_GROUPS.map(group => ({ group, items: items.filter(x => x.group === group) })).filter(g => g.items.length);
}

// "Pakka? Haan bolo": a destructive command waits up to 10 s for "haan"; anything else cancels it.
export const YES_WORDS = new Set(['haan', 'han', 'haa', 'ha', 'haan ji', 'ji haan', 'yes', 'pakka', 'haan pakka', 'ok', 'okay', 'theek hai', 'thik hai']);
export function createConfirm(opts) {
  const now = (opts && opts.now) || (() => Date.now());
  const ms = (opts && opts.ms) || 10000;
  let waiting = null;
  return {
    ask(command) { waiting = { command, at: now() }; },
    // The command still waiting (null when none, or after 10 s).
    pending() { return waiting && now() - waiting.at <= ms ? waiting.command : null; },
    // { result: "yes" | "no" | "expired", command } or null when nothing was waiting.
    answer(text) {
      if (!waiting) return null;
      const { command, at } = waiting;
      waiting = null;
      if (now() - at > ms) return { result: 'expired', command };
      const said = normalize(text).replace(/[,.;!?]/g, ' ').replace(/\s+/g, ' ').trim();
      return { result: YES_WORDS.has(said) ? 'yes' : 'no', command };
    },
    cancel() { waiting = null; }
  };
}

// WhatsApp: open the link in this tab (location.assign); when that is not possible (installed app,
// blocked) the app shows a big "Send on WhatsApp" button instead. Returns "opened" or "button".
export function shareLink(url, env) {
  if (!url || (env && env.standalone)) return 'button';
  try { env.assign(url); return 'opened'; } catch (e) { return 'button'; }
}
