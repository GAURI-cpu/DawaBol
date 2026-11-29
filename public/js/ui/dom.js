/*
 * ui/dom.js — tiny DOM helpers (no innerHTML anywhere: all text goes in with textContent),
 * and the one queue that taps and utterances run through, so two of them never overlap.
 */
import { t } from '../i18n/index.js';
import { state } from '../state/store.js';
import { showToast } from './components/index.js';

export const $ = id => document.getElementById(id);

// Create an element with an optional class and text.
export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

// Create a button that runs `onClick` in the same queue as spoken input.
export function button(className, text, onClick) {
  const b = el('button', className, text);
  b.type = 'button';
  if (onClick) b.addEventListener('click', () => enqueue(onClick));
  return b;
}

// Remove all children of an element.
export function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }

// Run tasks one after another so two utterances (or a tap and an utterance) never overlap.
export function enqueue(task) {
  const run = state.queue.then(task).catch(err => {
    console.error(err);
    showToast(t('error'), 'error');
  });
  state.queue = run;
  return run;
}

// A small chevron (›) for rows that open.
export const SVG_NS = 'http://www.w3.org/2000/svg';
export function svgIcon(d, cls) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'icon ' + (cls || ''));
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', d);
  svg.appendChild(path);
  return svg;
}
export const CHEVRON = 'M9 6l6 6-6 6';
export const CHEVRON_DOWN = 'M6 9l6 6 6-6';
export const WARN_ICON = 'M12 4l9 16H3zM12 10v4.5M12 17.5v.01';
