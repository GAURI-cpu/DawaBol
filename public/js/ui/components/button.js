/*
 * Button — the one button style family: primary / secondary / text / danger (size "sm" for list rows).
 *
 *   Button({ label: t('save'), variant: 'primary', icon: 'check', onClick, block: true })
 * onClick runs in the app's queue (after any utterance in progress) unless direct: true.
 */
import { el, enqueue } from '../dom.js';
import { Icon } from './icon.js';

export function Button({ label, variant = 'secondary', size, icon, onClick, block, id, i18n, aria, direct, disabled, type, className } = {}) {
  const b = el('button', ['btn', 'btn-' + variant, size ? 'btn-' + size : '', block ? 'btn-block' : '', className || ''].filter(Boolean).join(' '));
  b.type = type || 'button';
  if (id) b.id = id;
  if (icon) b.appendChild(Icon(icon));
  if (label !== undefined && label !== null) {
    const span = el('span', '', label);
    if (i18n) span.dataset.i18n = i18n;
    b.appendChild(span);
  }
  if (aria) b.setAttribute('aria-label', aria);
  if (disabled) b.disabled = true;
  if (onClick) b.addEventListener('click', e => (direct ? onClick(e) : enqueue(() => onClick(e))));
  return b;
}

// Change a button's label (keeps its icon).
export function setLabel(b, text) {
  const span = b && b.querySelector('span:last-child');
  if (span) span.textContent = text; else if (b) b.textContent = text;
}
