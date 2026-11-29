/*
 * screens/counter/undo.js — every destructive tap on the sale can be taken back for 10 seconds:
 * removing a line, cancelling the bill, closing a parchi check, cancelling a stock-in.
 *
 *   withUndo(t('removed', { name }), () => removeLine(line.key));
 */
import { t } from '../../i18n/index.js';
import { setDoctor } from './checkout.js';
import { refreshInsights } from './order.js';
import { setCustomer } from './people.js';
import { render } from './render.js';
import { state } from '../../state/store.js';
import { showUndo } from '../../ui/components/index.js';
import { enqueue } from '../../ui/dom.js';
import { feedback } from '../../voice/commands.js';
import { stopSpeaking } from '../../voice/reply.js';

const KEYS = ['questions', 'discount', 'paymentMode', 'askedDoctor', 'step', 'convertFrom', 'focus', 'newItem', 'info'];

function snapshot() {
  const s = { lines: state.lines.map(l => ({ ...l })), stockIn: state.stockIn.map(l => ({ ...l })),
    customer: state.customer, doctor: state.doctor,
    check: state.check ? { ...state.check, rows: state.check.rows.map(r => ({ ...r })) } : null };
  KEYS.forEach(k => { s[k] = Array.isArray(state[k]) ? state[k].slice() : state[k]; });
  return s;
}

function restore(s) {
  state.lines = s.lines;
  state.stockIn = s.stockIn;
  state.check = s.check;
  KEYS.forEach(k => { state[k] = s[k]; });
  // The sale got a new id when it was cleared: its questions belong to the restored sale again.
  state.questions.forEach(q => { if (q.saleId !== undefined) q.saleId = state.saleId; });
  setCustomer(s.customer);
  setDoctor(s.doctor);
}

// Run `change` now; offer Undo (10 s) that puts the sale back exactly as it was.
export function withUndo(label, change) {
  const snap = snapshot();
  const out = change();
  feedback(label);
  showUndo({ text: label, onUndo: () => enqueue(async () => {
    stopSpeaking();
    restore(snap);
    await refreshInsights();
    render();
    feedback(t('restored'));
  }) });
  return out;
}
