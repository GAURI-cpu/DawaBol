/*
 * main.js — Pharmi in the browser: native ES modules, no build step, no libraries.
 *
 *   splash (waits for the server, morning message) → first run: language · mic test · shop name → Counter.
 *   4 tabs: Counter · Stock · Alerts · Today (Settings at the bottom). One global mic and command router.
 * For tests and debugging: window.PharmiApp = { handleText, getBill, setTheme }.
 */
import { initLang, t } from './i18n/index.js';
import { loadAlerts, refreshBadge, setupAlerts } from './screens/alerts.js';
import { checkToBill, startCheck } from './screens/counter/check.js';
import { buildMoneyControls, confirmBill } from './screens/counter/checkout.js';
import { goBill, goCheckout, resetBill } from './screens/counter/flow.js';
import { printBill } from './screens/counter/invoice.js';
import { loadSaltNames } from './screens/counter/order.js';
import { autoSave, counterNext, loadTopSellers, renderCounter, renderModeLabels } from './screens/counter/quick.js';
import { render } from './screens/counter/render.js';
import { getBill } from './screens/counter/snapshot.js';
import { withUndo } from './screens/counter/undo.js';
import { loadPanel, setupPanel } from './screens/panel.js';
import { setupAuth, signOut } from './screens/auth.js';
import { loadSettings, setupSettings } from './screens/settings.js';
import { startSplash } from './screens/splash.js';
import { loadPurchases, loadStock, setStockPane, setupStock } from './screens/stock/list.js';
import { confirmNewItem } from './screens/stock/newitem.js';
import { setupScan } from './screens/stock/scan.js';
import { blankSheet, downloadSheet, loadSheet, renderSheet, runSheetCommand, saveSheetNow, scheduleSheetSave, sheetToStock } from './screens/stock/sheet.js';
import { cancelStockIn, confirmStockIn } from './screens/stock/stockin.js';
import { addCsvRows, cancelCsv, onCsvFile, saveAddForm, toggleAddForm } from './screens/stock/tools.js';
import { loadToday, setupToday } from './screens/today.js';
import { API } from './services/api.js';
import { emit, state, ui } from './state/store.js';
import { closeSheets, setSheetHook, setupSheets } from './ui/components/index.js';
import { $, enqueue } from './ui/dom.js';
import { setView, setupShell } from './ui/shell.js';
import { setTheme, setupTheme } from './ui/theme.js';
import { handleText, undoCmd } from './voice/commands.js';
import { openHelp } from './voice/help.js';
import { micCtl, setMicUI, setupMic } from './voice/mic.js';
import { renderVoiceControls, setupVoiceControls } from './voice/mode.js';
import { say, showHeard, stopSpeaking } from './voice/reply.js';
import { setTyping, setupTyping } from './voice/typing.js';

const on = (id, fn) => $(id).addEventListener('click', fn);
const queued = fn => () => enqueue(fn);

function wireCounter() {
  on('btn-next', queued(goCheckout));
  on('btn-back', () => goBill());
  on('btn-confirm', queued(confirmBill));
  on('btn-cancel', queued(() => { stopSpeaking(); withUndo(t('billCleared'), resetBill); say('', true); }));
  on('btn-new', queued(() => { resetBill(); say('', true); showHeard(''); }));
  on('btn-print', queued(printBill));
  on('btn-check-close', queued(() => {
    withUndo(t('checkClosed'), () => { state.check = null; state.questions = state.questions.filter(q => q.target !== 'check'); });
    render(); say('', true);
  }));
  on('btn-check-bill', queued(checkToBill));
  on('btn-counter-next', queued(counterNext));
  on('btn-counter-bill', queued(() => { if (state.lines.length) { autoSave.reset(); state.step = 'checkout'; render(); } }));
  on('btn-counter-check', queued(() => startCheck('')));
  on('btn-counter-undo', queued(undoCmd));
  on('btn-type-instead', () => setTyping(true));
  buildMoneyControls();          // Checkout: payment, Customer / Doctor / Discount rows, tax details
}

function wireStock() {
  setupStock();
  on('btn-stockin-confirm', queued(confirmStockIn));
  on('btn-stockin-cancel', queued(() => { withUndo(t('stockInCancelled'), cancelStockIn); say('', true); }));
  on('btn-newitem-confirm', queued(confirmNewItem));
  on('btn-newitem-cancel', queued(() => { state.newItem = null; render(); say('', true); }));
  on('btn-add-item', () => toggleAddForm($('item-form-wrap').hidden));
  on('btn-item-cancel', () => toggleAddForm(false));
  on('btn-item-save', queued(saveAddForm));
  $('csv-input').addEventListener('change', e => enqueue(() => onCsvFile(e.target.files && e.target.files[0])));
  on('btn-csv-add', queued(addCsvRows));
  on('btn-csv-cancel', cancelCsv);
  // Voice sheet
  $('sheet-title').addEventListener('change', () => { state.sheet.title = $('sheet-title').value.trim() || blankSheet().title; scheduleSheetSave(); renderSheet(); });
  $('sheet-supplier').addEventListener('change', () => { state.sheet.supplier = $('sheet-supplier').value.trim(); scheduleSheetSave(); renderSheet(); });
  on('btn-sheet-xlsx', queued(() => downloadSheet('xlsx')));
  on('btn-sheet-csv', queued(() => downloadSheet('csv')));
  $('btn-sheet-wa').addEventListener('click', e => { if (!state.sheet.rows.length) e.preventDefault(); });
  on('btn-sheet-stock', queued(sheetToStock));
  on('btn-sheet-new', queued(() => runSheetCommand({ type: 'newSheet' })));
}

// Each tab loads its data when it opens.
function onView(e) {
  const { view, pane } = e.detail || {};
  state.view = view || 'counter';
  if (view === 'stock') setStockPane(pane || state.stockPane);
  else if (ui.sheetTimer) saveSheetNow();
  if (view === 'alerts') loadAlerts();
  if (view === 'today') {
    loadToday();
    if (pane === 'settings') setTimeout(() => { const card = $('settings-card'); if (card) card.scrollIntoView({ block: 'start' }); }, 50);
  }
  if (view === 'counter') render();
}

// Redraw everything that was built in JavaScript in the new language.
function onLang() {
  render();
  renderSheet();
  renderVoiceControls();
  setMicUI(state.listening);
  renderModeLabels();
  renderCounter();
  if (state.view === 'alerts') loadAlerts();
  if (state.view === 'today') loadToday();
  if (state.view === 'stock' && state.stockPane === 'list') { loadStock(); loadPurchases(); }
}

async function init() {
  await initLang();
  setupTheme();
  setupShell();
  setupSheets();
  setSheetHook(() => { if (micCtl) micCtl.stop('dialog'); });   // a dialog is open: stop listening
  $('share-link').addEventListener('click', () => setTimeout(closeSheets, 300));
  on('btn-help', () => openHelp());
  setupTyping();
  setupMic();
  setupVoiceControls();
  wireCounter();
  wireStock();
  setupAlerts();
  setupToday();
  setupSettings();
  setupPanel();
  setupScan();
  // A session that ends while working: sign in again, the sale stays, the tabs reload their data.
  setupAuth({ refresh: () => { loadSettings(); loadTopSellers(); loadSaltNames(); loadSheet(); refreshBadge(); loadPanel(); emit('stock'); emit('sales'); } });
  on('btn-signout-side', () => signOut());
  document.addEventListener('pharmi:view', onView);
  document.addEventListener('pharmi:lang', onLang);
  render();

  startSplash(() => {
    loadTopSellers();
    loadSaltNames();
    loadSheet();
    refreshBadge();
    loadPanel();
    setView('counter');
  });
}

// Nothing typed into the sheet is lost on refresh: save it as the page goes away.
window.addEventListener('pagehide', () => {
  const sh = state.sheet;
  if (!sh || sh.addedToStock || (!sh.rows.length && !sh.id) || !navigator.sendBeacon) return;
  try {
    navigator.sendBeacon(API + '/api/sheets', new Blob([JSON.stringify({ id: sh.id || undefined, title: sh.title, supplier: sh.supplier, rows: sh.rows })], { type: 'application/json' }));
  } catch (e) { /* best effort */ }
});

window.PharmiApp = { handleText, getBill, setTheme };

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
