/*
 * screens/counter/render.js — draws the Counter tab from the state: steps, bill lines, warnings, questions
 * (questions about a stock-in show on the Stock tab, sheet questions in the sheet pane).
 */
import { t } from '../../i18n/index.js';
import { renderCheck, skipQuestion, startCheck } from './check.js';
import { confirmBill, renderMoney } from './checkout.js';
import { dosageRow, doseEditor, openDoseEditor } from './dosage.js';
import { renderSteps } from './flow.js';
import { cheapestOf, finishReply, swapToCheaper, titleCase, warningText } from './order.js';
import { renderPeople } from './people.js';
import { chooseOption, dropQuestion, promptFor } from './questions.js';
import { renderCounter } from './quick.js';
import { withUndo } from './undo.js';
import { renderNewItem } from '../stock/newitem.js';
import { newSheetConfirmCard } from '../stock/sheet.js';
import { renderStockIn } from '../stock/stockin.js';
import { billTotal, findLine, lineAmount, packsNeeded, removeLine, setQty } from '../../state/bill.js';
import { dropStaleQuestions } from '../../state/sale.js';
import { state, ui } from '../../state/store.js';
import { Button, Chip, EmptyState, NumberPad, fill } from '../../ui/components/index.js';
import { $, CHEVRON_DOWN, WARN_ICON, button, clear, el, enqueue, svgIcon } from '../../ui/dom.js';
import { displayName, formatQty, money, packLabel, unitWord } from '../../ui/format.js';
import { measureLayout } from '../../ui/shell.js';
import { handleText } from '../../voice/commands.js';

/* ================================================================ *
 * Drawing the bill and questions
 * ================================================================ */

export let shownQuestions = 0;

export function render() {
  dropStaleQuestions(state);     // a question of a sale already saved / cancelled is never shown again
  renderSteps();
  renderBill();
  renderQuestions();
  renderStockIn();
  renderNewItem();
  renderCheck();
  renderCounter();
  renderPeople();
  // A new question appeared: bring it into view.
  const box = $('questions');
  if (state.questions.length > shownQuestions && typeof box.scrollIntoView === 'function') {
    const calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    box.scrollIntoView({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' });
  }
  shownQuestions = state.questions.length;
  measureLayout();
}

// Grey line under a bill line's name: "2 strips · ₹34.27/strip"
export function lineMetaText(line) {
  const item = line.item;
  return `${formatQty(line.qty)} ${unitWord(item, line.unit, line.qty)} · ${money(item.price)}/${item.pack || t('pack')}`;
}

// Draw the bill lines. Each line is one clean row (name, grey meta line, ×qty, amount);
// tapping it opens − qty +, "+ Dose", the dose summary and "Remove" (one row open at a time).
// A cheaper same-salt medicine shows as a small "₹ sasta" pill that opens a one-line Switch card.
export function renderBill() {
  const list = $('bill-lines');
  clear(list);
  const has = state.lines.length > 0;
  const empty = $('bill-empty');
  empty.hidden = has;
  if (!has) renderEmptyBill(empty);
  // Nothing on the screen yet (no lines, questions, answers or cards): the centred empty look.
  const view = $('view-counter');
  if (view && view.dataset) {
    view.dataset.empty = !has && !state.questions.length && !state.info && !state.stockIn.length &&
      !state.newItem && !state.saved && !state.check ? '1' : '';
  }
  $('bill-foot').hidden = !has;
  const keys = new Set(state.lines.map(l => l.key));
  if (!keys.has(ui.expandedKey)) ui.expandedKey = null;
  if (!keys.has(ui.cheaperKey)) ui.cheaperKey = null;

  state.lines.forEach(line => {
    const item = line.item;
    const name = displayName(item);
    const short = packsNeeded(line) > item.stock;                 // not enough in stock for this line
    const open = ui.expandedKey === line.key;
    const sub = line.subs && line.subs[0];
    const li = el('li', 'bill-line bill-row' + (short ? ' line-out' : '') + (open ? ' expanded' : '') + (sub ? ' has-pill' : ''));
    li.dataset.key = String(line.key);

    // The row itself is one button that opens / closes the details.
    const main = el('button', 'line-main');
    main.type = 'button';
    main.setAttribute('aria-expanded', String(open));
    main.setAttribute('aria-controls', 'line-more-' + line.key);
    const top = el('span', 'line-top');
    top.appendChild(el('span', 'line-name', name));
    if (item.rx === true) {
      const rx = el('span', 'rx-tag', 'Rx');
      rx.title = t('rxNeeded');
      top.appendChild(rx);
    }
    main.appendChild(top);
    main.appendChild(el('span', 'line-qty', '×' + formatQty(line.qty)));
    main.appendChild(el('span', 'line-amount', money(lineAmount(line))));
    main.appendChild(el('span', 'line-meta', lineMetaText(line)));
    main.addEventListener('click', () => {
      ui.expandedKey = open ? null : line.key;
      if (ui.doseEditKey !== null && ui.doseEditKey !== ui.expandedKey) ui.doseEditKey = null;
      render();
    });
    li.appendChild(main);

    // "₹ sasta" pill on the row
    if (sub) {
      const pill = el('button', 'sasta-pill');
      pill.appendChild(el('span', '', t('sastaPill')));
      pill.type = 'button';
      pill.setAttribute('aria-expanded', String(ui.cheaperKey === line.key));
      pill.setAttribute('aria-label', `${t('sastaPill')}: ${name}`);
      pill.addEventListener('click', () => { ui.cheaperKey = ui.cheaperKey === line.key ? null : line.key; render(); });
      li.appendChild(pill);
    }

    if (short) {
      li.appendChild(el('div', 'line-stock-note',
        item.stock > 0 ? t('onlyLeft', { n: formatQty(item.stock), unit: unitWord(item, 'pack', item.stock) }) : t('outOfStock')));
    }

    // "Alice 650mg Tablet — ₹1.95/tablet cheaper  [Switch]"
    if (sub && ui.cheaperKey === line.key) {
      const chip = el('div', 'cheaper-chip');
      chip.appendChild(el('span', 'cheaper-text',
        t(sub.per === 'pack' ? 'cheaperLine' : 'cheaperLineUnit', { saves: money(sub.saves), name: displayName(sub) })));
      chip.appendChild(button('chip-btn', t('switchBtn'), () => { ui.cheaperKey = null; return swapToCheaper(line); }));
      li.appendChild(chip);
    }

    // Opened row: − qty +, + Dose, Remove; then the dose summary and the dose editor.
    if (open) {
      const more = el('div', 'line-more');
      more.id = 'line-more-' + line.key;
      const actions = el('div', 'line-actions');
      const stepper = el('div', 'stepper');
      const minus = button('step-btn', '−', () => { setQty(line, line.qty - 1); return finishReply(); });
      minus.setAttribute('aria-label', t('decrease', { name }));
      const plus = button('step-btn', '+', () => { setQty(line, line.qty + 1); return finishReply(); });
      plus.setAttribute('aria-label', t('increase', { name }));
      stepper.appendChild(minus);
      stepper.appendChild(el('span', 'qty-val', formatQty(line.qty)));
      stepper.appendChild(plus);
      actions.appendChild(stepper);
      const dose = button('dose-edit', line.dosage ? t('editDose') : t('addDose'), () => { openDoseEditor(line); });
      dose.setAttribute('aria-label', `${line.dosage ? t('editDose') : t('addDose')}: ${name}`);
      dose.setAttribute('aria-expanded', String(ui.doseEditKey === line.key));
      actions.appendChild(dose);
      const remove = button('line-remove', t('removeBtn'), () => { withUndo(t('removed', { name }), () => removeLine(line.key)); return finishReply(); });
      remove.setAttribute('aria-label', t('removeItem', { name }));
      actions.appendChild(remove);
      more.appendChild(actions);
      const doseRow = dosageRow(line);
      if (doseRow) more.appendChild(doseRow);
      if (ui.doseEditKey === line.key) more.appendChild(doseEditor(line));
      li.appendChild(more);
    }
    list.appendChild(li);
  });

  $('bill-total').textContent = money(billTotal());
  renderMoney();
  renderWarnings();
}

// Double-dose warning: one compact line above the total; tap it for the details.
export function renderWarnings() {
  const box = $('dose-warning');
  if (!box) return;
  clear(box);
  const show = state.warnings.length > 0 && state.lines.length > 0;
  box.hidden = !show;
  if (!show) { ui.warnOpen = false; return; }
  const head = el('button', 'warn-line');
  head.type = 'button';
  head.setAttribute('aria-expanded', String(ui.warnOpen));
  head.appendChild(svgIcon(WARN_ICON, 'warn-icon'));
  const salts = [...new Set(state.warnings.map(w => titleCase(w.ingredient)))];
  head.appendChild(el('span', 'warn-text', t('doseWarnShort', { salt: salts.join(', ') })));
  head.appendChild(svgIcon(CHEVRON_DOWN, 'warn-chev'));
  head.addEventListener('click', () => { ui.warnOpen = !ui.warnOpen; renderWarnings(); });
  box.appendChild(head);
  box.classList.toggle('open', ui.warnOpen);
  if (ui.warnOpen) {
    const details = el('div', 'warn-details');
    state.warnings.forEach(w => details.appendChild(el('p', '', warningText(w))));
    box.appendChild(details);
  }
}

// Draw the pending questions as big tappable buttons.
export function renderQuestions() {
  const box = $('questions');
  clear(box);
  const stockBox = $('stock-questions');
  if (stockBox) clear(stockBox);
  const sheetBox = $('sheet-questions');
  if (sheetBox) clear(sheetBox);
  if (sheetBox && state.sheetConfirmNew) sheetBox.appendChild(newSheetConfirmCard());
  if (state.info) {
    const card = el('div', 'card info-card');
    const head = el('div', 'card-head');
    head.appendChild(el('p', 'card-title', state.info.title));
    const close = button('icon-btn', '×', () => { state.info = null; render(); });
    close.setAttribute('aria-label', t('close'));
    head.appendChild(close);
    card.appendChild(head);
    const list = el('ul', 'info-list');
    state.info.rows.forEach(r => list.appendChild(el('li', '', r)));
    card.appendChild(list);
    box.appendChild(card);
  }
  state.questions.concat(state.sheetQuestions).forEach(q => {
    const card = el('div', 'question');
    const into = q.target === 'sheet' && sheetBox ? sheetBox : q.target === 'stockin' && stockBox ? stockBox : box;
    card.appendChild(el('p', 'question-text', promptFor(q)));
    const opts = el('div', 'question-options');

    if (q.type === 'doctor') {
      opts.appendChild(button('choice choice-skip', t('skip'), async () => {
        dropQuestion(q);
        if (q.thenConfirm) return confirmBill();
        return finishReply();
      }));
    } else if (q.type === 'customer') {
      opts.appendChild(button('choice', t('pay_cash'), async () => {
        dropQuestion(q);
        state.paymentMode = 'cash';
        if (q.thenConfirm) return confirmBill();
        return finishReply();
      }));
    } else if (q.type === 'qty') {
      opts.appendChild(NumberPad({ label: promptFor(q), onPick: n => enqueue(() => {
        const line = findLine(q.lineKey);
        if (line) setQty(line, n);
        return finishReply();
      }) }));
    } else {
      q.options.forEach(item => {
        const b = button('choice choice-item', null, async () => {
          const done = await chooseOption(q, item);
          if (done !== 'done') return finishReply();
        });
        b.appendChild(el('span', 'choice-name', displayName(item)));
        const details = (q.company || q.target === 'check'
          ? [packLabel(item), money(item.price), item.stock > 0 ? `${formatQty(item.stock)} ${t('inStock')}` : t('outOfStock')]
          : q.salt
          ? [packLabel(item), money(item.price),
             item.stock > 0 ? `${formatQty(item.stock)} ${t('inStock')}` : t('outOfStock'),
             item === cheapestOf(q.options) ? t('cheapestTag') : '']
          : [(q.inStockIds || []).includes(item.id) ? t('inStock') : '', item.strength, packLabel(item), money(item.price)]).filter(Boolean).join(' · ');
        b.appendChild(el('span', 'choice-meta', details));
        opts.appendChild(b);
      });
      opts.appendChild(button('choice choice-skip', t('skip'), () => {
        if (q.target === 'check' || q.target === 'sheet') return skipQuestion(q);
        dropQuestion(q);
        return finishReply();
      }));
    }
    card.appendChild(opts);
    into.appendChild(card);
  });
}

// The empty bill: centred between the header and the mic. Each example runs as if it was spoken.
const EXAMPLES = ['Dolo 650 do patta, Pan-D ek strip', 'Paracetamol 650 sasta wala', 'Telma 40 kitna bacha hai?'];
function renderEmptyBill(box) {
  const examples = el('div', 'chips chips-stack');
  EXAMPLES.forEach(x => examples.appendChild(Chip({ label: x, icon: 'M4 5.5h16v10H9l-4 3.5v-3.5H4zM8.5 10.5h7', onClick: () => handleText(x) })));
  const parchi = Button({ label: t('checkParchi'), icon: 'parchi', variant: 'secondary', id: 'btn-check', onClick: () => startCheck('') });
  const wrap = el('div', 'empty-bill');
  wrap.appendChild(EmptyState({ icon: 'mic', title: t('emptyBill'), text: t('trySaying') }));
  wrap.appendChild(examples);
  wrap.appendChild(parchi);
  fill(box, wrap);
}
