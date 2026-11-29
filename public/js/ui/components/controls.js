/*
 * Input components: SegmentedControl, SearchField, NumberPad.
 */
import { el } from '../dom.js';
import { Icon } from './icon.js';

// SegmentedControl({ label, options: [{ value, label, i18n? }], value, onChange }) — one of a few (payment, Stock pane)
export function SegmentedControl({ label, options, value, onChange, id, className } = {}) {
  const box = el('div', 'segmented' + (className ? ' ' + className : ''));
  box.setAttribute('role', 'group');
  if (label) box.setAttribute('aria-label', label);
  if (id) box.id = id;
  options.forEach(o => {
    const b = el('button', 'seg');
    b.type = 'button';
    b.dataset.value = o.value;
    const span = el('span', '', o.label);
    if (o.i18n) span.dataset.i18n = o.i18n;
    b.appendChild(span);
    b.addEventListener('click', () => { setSegment(box, o.value); if (onChange) onChange(o.value); });
    box.appendChild(b);
  });
  setSegment(box, value);
  return box;
}
export function setSegment(box, value) {
  [].forEach.call(box.children, b => b.setAttribute('aria-pressed', String(b.dataset.value === String(value))));
}

// SearchField({ id, label, placeholder, onInput, debounce }) — a labelled search box with an icon
export function SearchField({ id, label, labelI18n, placeholder, placeholderI18n, onInput, debounce = 250 } = {}) {
  const wrap = el('div', 'search');
  wrap.appendChild(Icon('search', 'search-icon'));
  const lab = el('label', 'visually-hidden', label);
  lab.htmlFor = id;
  if (labelI18n) lab.dataset.i18n = labelI18n;
  const input = el('input');
  input.id = id;
  input.type = 'search';
  input.autocomplete = 'off';
  input.enterKeyHint = 'search';
  if (placeholder) input.placeholder = placeholder;
  if (placeholderI18n) input.dataset.i18nPlaceholder = placeholderI18n;
  let timer = null;
  if (onInput) input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => onInput(input.value), debounce); });
  wrap.appendChild(lab);
  wrap.appendChild(input);
  return wrap;
}

// NumberPad({ values, onPick, label }) — big number keys for "how many?" (1 2 3 5 10)
export function NumberPad({ values = [1, 2, 3, 5, 10], onPick, label } = {}) {
  const pad = el('div', 'numpad');
  pad.setAttribute('role', 'group');
  if (label) pad.setAttribute('aria-label', label);
  values.forEach(n => {
    const b = el('button', 'numpad-key', String(n));
    b.type = 'button';
    b.addEventListener('click', () => onPick(n));
    pad.appendChild(b);
  });
  return pad;
}
