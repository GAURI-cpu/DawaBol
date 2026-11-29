/*
 * screens/counter/dosage.js — dosage on a bill line (only what the chemist says; the app never suggests a dose): text, icons, editor.
 */
import { t } from '../../i18n/index.js';
import { finishReply } from './order.js';
import { render } from './render.js';
import { ui } from '../../state/store.js';
import { SVG_NS, button, el } from '../../ui/dom.js';
import { formatQty } from '../../ui/format.js';

/* ================================================================ *
 * Dosage (only what the chemist says — the app never suggests a dose)
 * ================================================================ */

// "Subah 1 · Dopahar 1 · Raat 1 · khane ke baad · 5 din"
export function dosageText(d) {
  if (!d) return '';
  const parts = [];
  if (d.morning) parts.push(`${t('doseMorning')} ${formatQty(d.morning)}`);
  if (d.afternoon) parts.push(`${t('doseAfternoon')} ${formatQty(d.afternoon)}`);
  if (d.night) parts.push(`${t('doseNight')} ${formatQty(d.night)}`);
  if (d.food) parts.push(t('food_' + d.food));
  if (d.days) parts.push(t('doseDays', { n: d.days }));
  if (d.note) parts.push(d.note);
  return parts.join(' · ');
}

// Small inline SVG icons: sun (morning), high sun (afternoon), moon (night), plate (food).
export function icon(kind, size) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size || 18));
  svg.setAttribute('height', String(size || 18));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'dose-icon dose-' + kind);
  const add = (tag, attrs) => {
    const n = document.createElementNS(SVG_NS, tag);
    Object.keys(attrs).forEach(k => n.setAttribute(k, attrs[k]));
    svg.appendChild(n);
  };
  const stroke = { fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round' };
  if (kind === 'morning') {          // sun rising over a line
    add('path', Object.assign({ d: 'M3 18h18M6.5 18a5.5 5.5 0 0 1 11 0M12 6v2.5M5.2 9.2l1.7 1.7M18.8 9.2l-1.7 1.7' }, stroke));
  } else if (kind === 'afternoon') { // full sun high up
    add('circle', Object.assign({ cx: '12', cy: '12', r: '4' }, stroke));
    add('path', Object.assign({ d: 'M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8' }, stroke));
  } else if (kind === 'night') {     // moon
    add('path', Object.assign({ d: 'M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z' }, stroke));
  } else {                           // plate with spoon (food)
    add('circle', Object.assign({ cx: '11', cy: '12', r: '7' }, stroke));
    add('circle', Object.assign({ cx: '11', cy: '12', r: '3.5' }, stroke));
    add('path', Object.assign({ d: 'M21 5v14' }, stroke));
  }
  return svg;
}

// In an opened bill row: icons + text for the dosage (null if there is none).
export function dosageRow(line) {
  const row = el('div', 'dose-row');
  const d = line.dosage;
  if (!d) return null;
  {
    [['morning', d.morning], ['afternoon', d.afternoon], ['night', d.night]].forEach(([kind, n]) => {
      if (!n) return;
      const chip = el('span', 'dose-chip');
      chip.appendChild(icon(kind));
      chip.appendChild(el('span', '', formatQty(n)));
      chip.setAttribute('title', t('dose' + kind.charAt(0).toUpperCase() + kind.slice(1)));
      row.appendChild(chip);
    });
    const extra = [d.food ? t('food_' + d.food) : '', d.days ? t('doseDays', { n: d.days }) : '', d.note || ''].filter(Boolean).join(' · ');
    if (extra) row.appendChild(el('span', 'dose-text', extra));
  }
  return row;
}

// Inline editor for one line's dosage. Fields start from what the chemist said (or empty).

export function openDoseEditor(line) {
  ui.doseEditKey = ui.doseEditKey === line.key ? null : line.key;
  render();
}
export function doseEditor(line) {
  const v = Object.assign({ morning: 0, afternoon: 0, night: 0, food: '', days: '', note: '' }, line.dosage || {});
  const box = el('div', 'edit-form dose-editor');
  const grid = el('div', 'form-grid');
  const field = (key, labelKey, type, choices) => {
    const wrap = el('label', 'field');
    wrap.appendChild(el('span', 'field-label', t(labelKey)));
    let input;
    if (choices) {
      input = el('select');
      choices.forEach(([value, text]) => { const o = el('option', '', text); o.value = value; input.appendChild(o); });
    } else {
      input = el('input');
      input.type = type;
      if (type === 'number') { input.min = '0'; input.step = '0.5'; input.inputMode = 'decimal'; }
    }
    input.value = v[key] === null || v[key] === undefined ? '' : String(v[key]);
    const set = () => { v[key] = input.value; };
    input.addEventListener('input', set);
    input.addEventListener('change', set);
    wrap.appendChild(input);
    grid.appendChild(wrap);
  };
  field('morning', 'doseMorning', 'number');
  field('afternoon', 'doseAfternoon', 'number');
  field('night', 'doseNight', 'number');
  field('food', 'doseFood', null, [['', '—'], ['before', t('food_before')], ['after', t('food_after')], ['empty', t('food_empty')]]);
  field('days', 'doseDaysLabel', 'number');
  field('note', 'doseNote', 'text');
  box.appendChild(grid);
  const actions = el('div', 'form-actions');
  actions.appendChild(button('btn btn-ghost', t('removeDose'), () => { line.dosage = null; ui.doseEditKey = null; return finishReply(); }));
  actions.appendChild(button('btn btn-primary', t('save'), () => {
    const n = x => (Number(x) >= 0 ? Number(x) : 0);
    const d = { morning: n(v.morning), afternoon: n(v.afternoon), night: n(v.night), food: v.food || null,
      days: Number(v.days) >= 1 ? Math.round(Number(v.days)) : null, note: String(v.note || '').trim().slice(0, 100) };
    line.dosage = d.morning || d.afternoon || d.night || d.food || d.days || d.note ? d : null;
    ui.doseEditKey = null;
    return finishReply();
  }));
  box.appendChild(actions);
  return box;
}
