/*
 * Table — a wide table that scrolls sideways inside its card while the first column(s) stay in view.
 *
 *   const { wrap, table, head, body, foot } = Table({ columns: [{ key, label, className }], sticky: 2 });
 * The caller fills body / foot rows (cells can hold inputs). `sticky` = how many leading columns stay put.
 */
import { el } from '../dom.js';

export function Table({ columns, sticky = 1, className, id } = {}) {
  const wrap = el('div', 'table-wrap' + (className ? ' ' + className : ''));
  const table = el('table', 'table sticky-' + sticky);
  if (id) table.id = id;
  const thead = el('thead');
  const tr = el('tr');
  columns.forEach(c => {
    const th = el('th', c.className || '', c.label);
    th.scope = 'col';
    tr.appendChild(th);
  });
  thead.appendChild(tr);
  const body = el('tbody');
  const foot = el('tfoot');
  table.appendChild(thead);
  table.appendChild(body);
  table.appendChild(foot);
  wrap.appendChild(table);
  return { wrap, table, head: tr, body, foot };
}

// Relabel the header cells (language change).
export function setHeadLabels(headRow, labels) {
  [].forEach.call(headRow.children, (th, i) => { if (labels[i] !== undefined) th.textContent = labels[i]; });
}
