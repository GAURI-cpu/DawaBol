/*
 * screens/counter/flow.js — the Counter tab's steps: Kitna hua? / Bill → Checkout → Saved, and a fresh bill.
 */
import { t } from '../../i18n/index.js';
import { setDoctor } from './checkout.js';
import { clearInsights, spokenPrompt } from './order.js';
import { setCustomer } from './people.js';
import { autoSave, counterActive } from './quick.js';
import { render } from './render.js';
import { startSale } from '../../state/sale.js';
import { state, ui } from '../../state/store.js';
import { $ } from '../../ui/dom.js';
import { say } from '../../voice/reply.js';

// Start a fresh, empty bill (used by Cancel, New bill and "naya bill").
export function resetBill() {
  startSale(state);              // a new sale id: nothing pending from this one can come back
  state.lines = [];
  state.questions = [];
  state.saved = null;
  state.info = null;
  state.discount = null;
  state.paymentMode = 'cash';
  state.askedDoctor = false;
  setDoctor('');
  setCustomer('');
  clearInsights();
  state.step = 'bill';
  state.convertFrom = null;
  ui.expandedKey = ui.cheaperKey = ui.doseEditKey = null;
  ui.warnOpen = false;
  if (autoSave) autoSave.reset();
  render();
}

// Step 1 -> 2: "Next" opens Checkout (pending questions are asked first).
export function goCheckout() {
  if (!state.lines.length) { render(); return say(t('billEmpty')); }
  if (state.questions.length) { render(); return say(spokenPrompt(state.questions[0])); }
  state.step = 'checkout';
  ui.expandedKey = ui.cheaperKey = ui.doseEditKey = null;
  render();
  const main = $('main');
  if (main) main.scrollTop = 0;
}

// Step 2 -> 1: "‹ Bill"
export function goBill() {
  state.step = 'bill';
  render();
}

// Show the right step: Bill, Checkout, or the "saved" card.
export function renderSteps() {
  if (!state.lines.length && state.step === 'checkout') state.step = 'bill';
  const saved = !!state.saved;
  const counter = counterActive();
  $('counter-card').hidden = saved || !counter;
  $('bill-card').hidden = saved || state.step !== 'bill' || counter;
  $('checkout').hidden = saved || state.step !== 'checkout';
  $('saved').hidden = !saved;
  const view = $('view-counter');
  if (view && view.dataset) view.dataset.step = saved ? 'saved' : state.step;
}
