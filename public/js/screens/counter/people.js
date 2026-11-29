/*
 * screens/counter/people.js — customer and doctor on the bill: the Checkout rows and the answers to "whose account?" / "doctor's name?".
 */
import * as P from '../../parser/index.js';
import { t } from '../../i18n/index.js';
import { confirmBill, setDoctor } from './checkout.js';
import { dropQuestion } from './questions.js';
import { state } from '../../state/store.js';
import { $, CHEVRON, el, svgIcon } from '../../ui/dom.js';

/* ================================================================ *
 * Customer name, repeat order, shop questions
 * ================================================================ */

// Set (or clear) the customer name for this bill (Checkout row + the grey line under "Bill").
export function setCustomer(name) {
  state.customer = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const input = $('customer-input');
  if (input) input.value = state.customer;
  showPersonChip('customer');
  renderPeople();
}

// "Sharma ji · Dr. Mehta" under the "Bill" title (only when one of them is set).
export function renderPeople() {
  const line = $('bill-people');
  if (!line) return;
  const text = [state.customer, state.doctor].filter(Boolean).join(' · ');
  line.textContent = text;
  line.hidden = !text;
}

// A Checkout row: "Customer ........ Sharma ji ›" — tap it to open an inline editor below.
// Returns { wrap, head, value, editor }. The row is open while wrap.dataset.editing is "1".
export function coRow(id, labelKey) {
  const wrap = el('div', 'co-row');
  wrap.id = id + '-chip';
  const head = el('button', 'co-row-btn');
  head.type = 'button';
  head.id = id + '-add';
  head.setAttribute('aria-expanded', 'false');
  const label = el('span', 'co-label', t(labelKey));
  label.dataset.i18n = labelKey;
  const value = el('span', 'co-value');
  value.id = id + '-value';
  head.appendChild(label);
  head.appendChild(value);
  head.appendChild(svgIcon(CHEVRON, 'co-chev'));
  const editor = el('div', 'co-editor');
  editor.id = id + '-editor';
  wrap.appendChild(head);
  wrap.appendChild(editor);
  return { wrap, head, value, editor };
}

// The "Customer" and "Doctor" rows on Checkout (built once). Voice still fills them through
// setCustomer / setDoctor. Ids kept: customer-input, customer-clear, doctor-input, doctor-clear.
export function buildCustomerRow() {
  if ($('customer-input')) return;
  const box = $('bill-money');
  box.appendChild(personChip('customer', 40, v => { state.customer = v; }));
  box.appendChild(personChip('doctor', 60, v => { state.doctor = v; }));
  showPersonChip('customer');
  showPersonChip('doctor');
}

// One row: label + value (or "Add"); open it to type the name, × clears it.
export function personChip(kind, maxLength, store) {
  const label = kind + 'Label';                                  // customerLabel / doctorLabel
  const clearKey = kind === 'customer' ? 'clearCustomer' : 'clearDoctor';
  const { wrap, head, editor } = coRow(kind, label);

  const input = el('input', 'co-input');
  input.id = kind + '-input';
  input.type = 'text';
  input.maxLength = maxLength;
  input.autocomplete = 'off';
  input.placeholder = t(kind + 'Placeholder');
  input.dataset.i18nPlaceholder = kind + 'Placeholder';
  input.setAttribute('aria-label', t(label));
  input.dataset.i18nAria = label;

  const clearBtn = el('button', 'co-clear', '×');
  clearBtn.id = kind + '-clear';
  clearBtn.type = 'button';
  clearBtn.setAttribute('aria-label', t(clearKey));
  clearBtn.dataset.i18nAria = clearKey;

  head.addEventListener('click', () => {
    wrap.dataset.editing = wrap.dataset.editing === '1' ? '' : '1';
    showPersonChip(kind);
    if (wrap.dataset.editing === '1') input.focus();
  });
  input.addEventListener('input', () => {
    store(input.value.replace(/\s+/g, ' ').trim().slice(0, maxLength));
    renderPeople();
  });
  input.addEventListener('blur', () => { wrap.dataset.editing = ''; showPersonChip(kind); });
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } });
  clearBtn.addEventListener('pointerdown', e => e.preventDefault());   // keep the input open while clearing
  clearBtn.addEventListener('click', () => {
    if (kind === 'customer') setCustomer(''); else setDoctor('');
    input.focus();
  });

  editor.appendChild(input);
  editor.appendChild(clearBtn);
  return wrap;
}

// Show a row's value ("Sharma ji" or "Add") and open / close its editor.
// The Doctor row is shown only when the bill has an Rx medicine or a doctor is already set.
export function showPersonChip(kind) {
  const wrap = $(kind + '-chip');
  if (!wrap || !wrap.dataset) return;
  const val = kind === 'customer' ? state.customer : state.doctor;
  const editing = wrap.dataset.editing === '1';
  const value = $(kind + '-value');
  value.textContent = val || t('add');
  value.classList.toggle('empty', !val);
  $(kind + '-add').setAttribute('aria-expanded', String(editing));
  $(kind + '-editor').hidden = !editing;
  $(kind + '-clear').hidden = !val;
  wrap.classList.toggle('filled', !!val);
  wrap.classList.toggle('open', editing);
  if (kind === 'doctor') wrap.hidden = !(val || editing || state.lines.some(l => l.item.rx === true));
}

// Answer "Doctor ka naam?" / "Kis ke khate mein?" and then carry on saving the bill.
export async function answerPersonQuestion(q, text) {
  const norm = P.normalize(text);
  const skip = /^(skip|chhodo|chodo|chhodein|nahi|nahin|no|pata nahi|rehne do)$/.test(norm);
  if (q.type === 'doctor') {
    if (!skip) {
      const d = P.detectDoctor(text);
      const words = norm.replace(/[,.;]/g, ' ').split(' ').filter(w => w && !['dr', 'doctor', 'ji', 'sahab'].includes(w));
      if (d) setDoctor(d.name);
      else if (words.length && words.length <= 3 && !P.parse(text).some(sg => sg.strength)) setDoctor('Dr. ' + words.map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' '));
      else return false;
    }
  } else {
    if (skip) return false;
    const c = P.detectCustomer(text + ' ke liye');
    if (!c) return false;
    setCustomer(c.name);
  }
  dropQuestion(q);
  if (q.thenConfirm) { await confirmBill(); return 'done'; }
  return true;
}
