/*
 * ListRow — one row of every list (stock, sales, alerts, purchases, to-order):
 *
 *   ┌──────────────────────────────────────┐
 *   │ Title  [badge]               value   │
 *   │ meta · meta                  sub     │
 *   │ [action] [action]                    │
 *   └──────────────────────────────────────┘
 *   ListRow({ title, badges: [Badge(...)], meta: ['strip of 15', 'Exp 2027-08'], value: '₹33', sub: '12 in stock',
 *             subTone: 'low', actions: [Button(...)], onClick, extra: node })
 */
import { el } from '../dom.js';

export function ListRow({ title, badges, meta, value, valueTone, sub, subTone, actions, extra, onClick, className, tag } = {}) {
  const li = el(tag || 'li', 'row' + (className ? ' ' + className : ''));
  const main = el(onClick ? 'button' : 'div', 'row-main');
  if (onClick) { main.type = 'button'; main.addEventListener('click', onClick); }
  const head = el('span', 'row-head');
  head.appendChild(el('span', 'row-title', title));
  (badges || []).filter(Boolean).forEach(b => head.appendChild(b));
  main.appendChild(head);
  const metas = (Array.isArray(meta) ? meta : [meta]).filter(x => x !== undefined && x !== null && x !== '');
  metas.forEach(m => main.appendChild(typeof m === 'string' ? el('span', 'row-meta', m) : m));
  if (value !== undefined || sub !== undefined) {
    const side = el('span', 'row-side');
    if (value !== undefined) side.appendChild(el('span', 'row-value' + (valueTone ? ' tone-' + valueTone : ''), value));
    if (sub !== undefined) side.appendChild(el('span', 'row-sub' + (subTone ? ' tone-' + subTone : ''), sub));
    main.appendChild(side);
  }
  li.appendChild(main);
  if (actions && actions.length) {
    const box = el('div', 'row-actions');
    actions.filter(Boolean).forEach(a => box.appendChild(a));
    li.appendChild(box);
  }
  if (extra) li.appendChild(extra);
  return li;
}

// A <ul class="rows"> with ListRows (or an empty-state node when there are none).
export function RowList(rows, empty) {
  const ul = el('ul', 'rows');
  if (!rows.length && empty) { const li = el('li', 'rows-empty'); li.appendChild(empty); ul.appendChild(li); }
  rows.forEach(r => ul.appendChild(r));
  return ul;
}
