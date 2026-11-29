/*
 * voice/commands.js — the one command router for every tab: an utterance → voice command, question answer, order, check or sheet row.
 */
import * as P from '../parser/index.js';
import { t } from '../i18n/index.js';
import { openAlerts, shareExpiry } from '../screens/alerts.js';
import { signOut } from '../screens/auth.js';
import { addCheckItems, checkToBill, endCheck, removeCheckRow, startCheck } from '../screens/counter/check.js';
import { confirmBill, discountLabel, setDiscount, setDoctor } from '../screens/counter/checkout.js';
import { goCheckout, resetBill } from '../screens/counter/flow.js';
import { printBill } from '../screens/counter/invoice.js';
import { addSegments, finishReply, runCommand, spokenPrompt } from '../screens/counter/order.js';
import { setCustomer } from '../screens/counter/people.js';
import { answerQuestion } from '../screens/counter/questions.js';
import { autoSave, billFromSale, counterActive, counterNext, counterTotalPart, rupees, undoSale } from '../screens/counter/quick.js';
import { render } from '../screens/counter/render.js';
import { withUndo } from '../screens/counter/undo.js';
import { startNewItem } from '../screens/stock/newitem.js';
import { openScan, processScanVoice } from '../screens/stock/scan.js';
import { processSheet } from '../screens/stock/sheet.js';
import { startStockIn } from '../screens/stock/stockin.js';
import { api } from '../services/api.js';
import { billTotal, lineByName, removeLine } from '../state/bill.js';
import { dropStaleQuestions } from '../state/sale.js';
import { emit, sheetActive, state } from '../state/store.js';
import { openSheet, showToast } from '../ui/components/index.js';
import { $, enqueue } from '../ui/dom.js';
import { displayName, money } from '../ui/format.js';
import { setView } from '../ui/shell.js';
import { setTheme } from '../ui/theme.js';
import { openHelp } from './help.js';
import { setVoiceMode } from './mode.js';
import { answerQuery, repeatOrder } from './queries.js';
import { pickReading } from './reading.js';
import { say, secret, showHeard } from './reply.js';

/* ================================================================ *
 * The one path for voice and typing
 * ================================================================ */

// Handle one utterance (spoken or typed). Returns a promise that resolves when done.
// alts: the speech alternatives per final result; an order is re-read from them (voice/reading.js).
export function handleText(text, alts) {
  return enqueue(async () => processText(await pickReading(text, alts)));
}

export async function processText(raw) {
  let text = String(raw == null ? '' : raw).trim();
  if (!text) return;
  dropStaleQuestions(state);
  showHeard(text);

  // "chup raho" / "dheere bolo" / "awaaz chalu": voice-reply mode, never an order.
  const voiceMode = P.detectVoiceMode(text);
  if (voiceMode) return setVoiceMode(voiceMode, 'voice');
  // A scanned purchase bill under review takes its own edits first ("row 5 hatao", "teesri row expiry March 2028", "haan").
  if (state.scan && state.view === 'stock' && await processScanVoice(text)) return;

  // A destructive command waits for "haan" (10 s); anything else cancels it and is handled as usual.
  const answer = confirmCtl.answer(text);
  if (answer) {
    if (answer.result === 'yes') return runConfirmed(answer.command);
    showToast(t('confirmCancelled'), 'info');
    if (/^(nahi|nahin|no|mat|rehne do|cancel|na)$/.test(P.normalize(text))) return say(t('confirmCancelled'));
  }

  // One command table for the whole app. Commands that change the sale wait while a question is open,
  // a parchi check runs or the Sheet tab is shown (those have their own words); screens, help, alerts,
  // voice modes and today's summary work everywhere.
  const route = P.routeCommand(text);
  if (route && !PASS_THROUGH.has(route.action)) {
    // With a question open only 'haan' / 'ho gaya' (save) and 'agla' (next) may be answers; other commands still run.
    const busy = sheetActive() || !!state.check || (state.questions.length > 0 && (route.action === 'save' || route.action === 'next'));
    if (route.global || !busy) return runVoiceCommand(route);
  }
  // An order said on the Stock or Today tab goes to the Bill tab.
  if (state.view !== 'counter' && !sheetActive()) setView('counter');

  // On the Sheet tab every utterance is a purchase row or a sheet command.
  if (sheetActive()) return processSheet(text);

  // Parchi check: start any time; while a check is open, its own commands and the medicines read out.
  const check = P.detectCheck(text);
  if (check && check.type === 'start') return startCheck(check.rest);
  if (state.check) {
    const pendingCheck = state.questions[0] && state.questions[0].target === 'check' ? state.questions[0] : null;
    if (check && check.type === 'end') return endCheck();
    if (check && check.type === 'toBill') return checkToBill();
    if (check && check.type === 'remove' && removeCheckRow(check.name)) return;
    if (pendingCheck) {
      const answered = await answerQuestion(pendingCheck, text);
      if (answered) return;
    }
    if (state.check.reading && !P.detectCommand(text) && !P.detectQuery(text)) return addCheckItems(text);
  }

  // "Kitna hua?" counter: "agla" saves this sale; "Dolo hatao" removes a line; "aur …" adds to it;
  // a new order 6 s or more after the total first saves the current sale (no confirm step).
  if (counterActive()) {
    const cc = P.detectCounter(text);
    if (cc && cc.type === 'next') return counterNext();
    // "haan" with an unsure match open confirms that medicine (below), it does not save the sale.
    if (P.detectCommand(text) === 'confirm' && !(state.questions[0] && state.questions[0].unsure)) return counterNext();
    if (cc && cc.type === 'remove') {
      const line = lineByName(cc.name);
      if (!line) return say(t('notFound', { name: cc.name }));
      withUndo(t('removed', { name: displayName(line.item) }), () => removeLine(line.key));
      return finishReply();
    }
    if (cc && cc.type === 'add') text = cc.rest;
    const newOrder = !cc && !P.detectCommand(text) && !P.detectQuery(text) && !P.detectRepeat(text) &&
      !P.detectStockIn(text) && !P.detectNewItem(text) && P.parse(text).length > 0;
    if (newOrder) await autoSave.beforeOrder(false);
  }

  const cmd = P.detectCommand(text);
  const repeatName = cmd ? null : P.detectRepeat(text);
  const query = cmd || repeatName ? null : P.detectQuery(text);
  const newItem = cmd || repeatName || query ? null : P.detectNewItem(text);
  const stockIn = cmd || repeatName || query || newItem ? null : P.detectStockIn(text);
  const special = repeatName || query || newItem || stockIn;   // not an answer to a pending question

  // A new order after a saved bill starts a fresh bill (a question about the shop does not).
  if (state.saved && !cmd && !query && !newItem && !stockIn) resetBill();

  // 1) A pending question gets the first chance (unless this is clearly a repeat or a shop question).
  const q = state.questions[0];
  // "din mein teen baar ..." on its own: the dosage of the last medicine, never a new line or a quantity.
  if (!cmd && !special && state.lines.length && !P.parse(text).length && P.readDosage(text) && (!q || q.type === 'qty')) {
    state.lines[state.lines.length - 1].dosage = P.readDosage(text);
    return finishReply();
  }
  if (q && !special) {
    const answered = await answerQuestion(q, text);
    if (answered === 'done') return;            // the answer already saved the bill and spoke
    if (answered) return finishReply();
  }

  // 2) Commands: haan / naya bill / last hatao / sasta wala.
  if (cmd) { await runCommand(cmd); return; }

  // 3) "Sharma ji wala pichla bill"
  if (repeatName) return repeatOrder(repeatName);

  // 4) "Dolo 650 kitna bacha hai", "aaj kitni sale hui" ...
  if (query) return answerQuery(query);

  // 5) "Naya item: Sugar Free Gold, 100 pellets, MRP 185, das dabbe"
  if (newItem) return startNewItem(newItem);

  // 6) "Stock aaya: Telma 40 bees patte, batch T234, expiry March 2028"
  if (stockIn) return startStockIn(stockIn.lines);

  // 5) A new order, maybe with a customer name: "Sharma ji ke liye Telma 40 ek patta".
  state.info = null;
  let orderText = text;
  // "Dolo ka dose: din mein do baar ..." -> the dosage of that line on the bill
  const doseFor = P.detectDoseFor(text);
  if (doseFor) {
    const line = lineByName(doseFor.name) || state.lines[state.lines.length - 1];
    if (!line) return say(t('billEmpty'));
    line.dosage = doseFor.dosage;
    return finishReply();
  }
  // Doctor, discount and payment can be said anywhere in the order; take them out first.
  const notes = [];                                   // reply parts; a doctor's name is sensitive
  const doctor = P.detectDoctor(orderText);
  if (doctor) { setDoctor(doctor.name); orderText = doctor.rest; notes.push(secret(doctor.name + '.')); }
  const discount = P.detectDiscount(orderText);
  if (discount) {
    orderText = discount.rest;
    const ok = setDiscount(discount.type, discount.value);
    notes.push({ text: (ok ? t('discountSet', { text: discountLabel() }) : t('discountBad')) + '.' });
  }
  const payment = P.detectPayment(orderText);
  if (payment) { state.paymentMode = payment.mode; orderText = payment.rest; notes.push({ text: t('pay_' + payment.mode) + '.' }); }
  const customer = P.detectCustomer(orderText);
  if (customer) {
    setCustomer(customer.name);
    orderText = customer.rest;
    if (!P.parse(orderText).length && !notes.length) { render(); return say(t('customerSet', { name: customer.name }), false, true); }
  }
  // parseOrder keeps a quantity said without a medicine ("do patte"): it becomes a question, never a match.
  const segments = P.parseOrder(orderText);
  // Only a doctor / discount / payment was said: confirm it and read the new total.
  if (!segments.length && notes.length) return finishReply(notes);
  if (!segments.length) {
    // Not understood: repeat the pending question, or say so.
    return say(q ? spokenPrompt(q) : t('notUnderstood'));
  }
  const before = state.lines.map(l => l.key + ':' + l.qty).join(',') + '|' + state.questions.length;
  await addSegments(segments);
  const changed = state.lines.map(l => l.key + ':' + l.qty).join(',') + '|' + state.questions.length;
  if (changed === before && !notes.length) { render(); return say(t('notUnderstood')); }   // no command, no medicine
  await finishReply(notes);
}

/* ================================================================ *
 * Voice commands: one router for the whole app (table in parser.js)
 * ================================================================ */

// Destructive commands ("naya bill", "sab hatao", "reset") wait 10 s for "haan".
export const confirmCtl = P.createConfirm({ ms: 10000 });
// Commands with something to fill in: the order flow below already handles them.
export const PASS_THROUGH = new Set(['customer', 'doctor', 'payment', 'discount', 'stockQuery', 'stockIn']);
// Tests can stand in for location.assign (it cannot be replaced in a browser).
export const assignUrl = url => (window.PharmiTestHooks && window.PharmiTestHooks.assign ? window.PharmiTestHooks.assign(url) : window.location.assign(url));
export const isStandalone = () => !!((window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone);

// An instant on-screen confirmation for every command.
export const feedback = text => showToast(text, 'info');

// Run one recognised command. Returns after the reply.
export async function runVoiceCommand(r) {
  const a = r.action;
  if (a === 'mode') return setVoiceMode(r.mode, 'voice');
  if (a === 'theme') { setTheme(r.theme); const msg = t('theme_' + r.theme); feedback((r.theme === 'light' ? '☀️ ' : r.theme === 'dark' ? '🌙 ' : '🌗 ') + msg); return say(msg, true); }
  if (a === 'help') { openHelp(); return say(t('helpSay')); }
  if (a === 'tab') return openTab(r.view);
  if (a === 'scanBill') return openScan();
  if (a === 'camera') { feedback('📷 ' + t('cameraMissing')); return say(t('cameraMissing')); }
  if (r.destructive) {
    if (a === 'newBill' && !state.lines.length) { resetBill(); feedback(t('newBill')); return say(t('newBill')); }
    confirmCtl.ask(r);
    const ask = t(a === 'signOut' ? 'signOutAsk' : 'confirmAsk');     // "sign out karo" -> "Sign out karein? Haan bolo."
    showToast('⚠️ ' + ask, 'warn');
    return say(ask);
  }
  if (a === 'expiry') { feedback('🔔 ' + t('alertsTitle')); return openAlerts(true); }
  if (a === 'expiryShare') return shareExpiry();
  if (a === 'today') { feedback('📊 ' + t('cmd_today')); return todayCmd(); }
  if (a === 'check') { setView('counter'); return startCheck(''); }
  // "Haan" with a stock-in or new-medicine card open confirms that card (it is on the Stock tab).
  if (a === 'save' && (state.newItem || (state.stockIn.length && (state.focus === 'stockin' || !state.lines.length)))) {
    feedback('💾 ' + t('cmdSaving'));
    return runCommand('confirm');
  }
  setView('counter');
  if (a === 'total') return sayTotal();
  if (a === 'bill') return openBillCmd();
  if (a === 'save') { feedback('💾 ' + t('cmdSaving')); return counterActive() ? counterNext() : saveBillCmd(); }
  if (a === 'next') {
    if (counterActive()) return counterNext();
    if (state.saved) { resetBill(); feedback(t('newBill')); return say(t('newBill')); }
    return saveBillCmd();
  }
  if (a === 'undo') return undoCmd();
  if (a === 'print') { feedback('🖨️ ' + t('printing')); return afterSaving('print'); }
  if (a === 'whatsapp') { feedback('💬 ' + t('whatsappPreparing')); return afterSaving('whatsapp'); }
}

// A destructive command after "haan".
export async function runConfirmed(r) {
  if (r.action === 'signOut') { feedback(t('signOut')); return signOut(true); }
  if (r.action === 'newBill') { resetBill(); feedback(t('cancelled')); return say(t('cancelled')); }
  if (r.action === 'reset') {
    const res = await api('/api/reset', { method: 'POST' });
    if (res.status !== 200) { showToast(res.data.error || t('error'), 'error'); return; }
    resetBill();
    emit('stock'); emit('sales');
    showToast(t('resetDone'), 'ok');
    return say(t('resetDone'));
  }
}

export function sayTotal() {
  if (!state.lines.length) return say(t('billEmpty'));
  if (counterActive()) { const part = counterTotalPart(); feedback(t('totalSay', { total: part.text })); return say([part]); }
  const text = t('totalSay', { total: money(billTotal()) });
  feedback(text);
  return say(text);
}

// "Bill banao": Checkout for the current sale, or for the quick sale just saved.
export async function openBillCmd() {
  if (state.lines.length) {
    if (counterActive()) { autoSave.reset(); state.step = 'checkout'; render(); }
    else if (state.step !== 'checkout') await goCheckout();
    feedback('🧾 ' + t('cmdBillOpen'));
    return say(t('cmdBillOpen'));
  }
  if (state.lastQuick && Date.now() - state.lastQuick.at < 30 * 60000) {
    await billFromSale(state.lastQuick.bill);
    feedback('🧾 ' + t('cmdBillOpen'));
    return say(t('cmdBillOpen'));
  }
  return say(t('billEmpty'));
}

export function saveBillCmd() {
  if (state.saved) return say(t('alreadySaved'));
  if (!state.lines.length) return say(t('billEmpty'));
  return confirmBill();
}

// "Undo": the quick sale saved in the last 10 s, else the last line added.
export async function undoCmd() {
  if (state.lastQuick && Date.now() - state.lastQuick.at <= 10000) {
    const sale = state.lastQuick.bill, snap = state.lastQuick.snap;
    state.lastQuick = null;
    await undoSale(sale, snap);
    return say(t('saleUndone', { total: rupees(sale.total) }));
  }
  if (state.lines.length) return runCommand('removeLast');
  return say(t('nothingToUndo'));
}

// "Print karo" / "WhatsApp bhejo": save first when needed (questions are asked as usual), then act.
export async function afterSaving(action) {
  if (state.saved) return action === 'print' ? printBill() : shareBill();
  state.afterSave = action;
  if (state.lines.length) return confirmBill();
  if (state.lastQuick && Date.now() - state.lastQuick.at < 30 * 60000) {
    await billFromSale(state.lastQuick.bill);
    return confirmBill();
  }
  state.afterSave = null;
  return say(t('billEmpty'));
}

// The bill on WhatsApp: open the link here; an installed app (or a blocked link) gets a big button.
export function shareBill() {
  return openShare($('btn-whatsapp').href);
}
export function openShare(url) {
  const how = P.shareLink(url, { standalone: isStandalone(), assign: assignUrl });
  if (how === 'opened') { feedback('💬 ' + t('whatsappReady')); return; }
  $('share-link').href = url;
  openSheet('share-sheet');
  say(t('pressButton'));
}

// Today's summary (sensitive: sales).
export async function todayCmd() {
  const res = await api('/api/bills/today');
  if (res.status !== 200) { showToast(res.data.error || t('error'), 'error'); return; }
  setView('today');
  const d = res.data;
  return say(t('todaySay', { total: money(d.total), n: d.count, quick: d.quickCount || 0 }), false, true);
}

// "Stock kholo", "alerts kholo", "sheet kholo", "settings kholo" ... (setView knows sheet = Stock › Sheet, settings = Today › Settings)
export function openTab(view) {
  setView(view);
  const names = { counter: t('tabCounter'), stock: t('tabStock'), alerts: t('tabAlerts'), today: t('tabToday'), sheet: t('tabSheet'), settings: t('settingsTitle') };
  feedback(names[view] || view);
}
