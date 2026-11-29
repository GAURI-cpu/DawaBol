/*
 * Small display components: Badge / Pill, Chip, Card, EmptyState, Skeleton, ErrorCard.
 * Each returns a DOM element; all text goes in with textContent.
 */
import { el } from '../dom.js';
import { Icon } from './icon.js';
import { Button } from './button.js';

// Badge({ text, tone }) — tone: ok | low | warn | danger | info | neutral
export function Badge(text, tone) {
  return el('span', 'badge badge-' + (tone || 'neutral'), text);
}

// Chip({ label, onClick, pressed, icon }) — a rounded tappable choice (top sellers, examples, alternatives)
export function Chip({ label, meta, onClick, pressed, icon, aria, className } = {}) {
  const c = el('button', 'chip' + (className ? ' ' + className : ''));
  c.type = 'button';
  if (icon) c.appendChild(Icon(icon, 'chip-icon'));
  const text = el('span', 'chip-text');
  text.appendChild(el('span', 'chip-label', label));
  if (meta) text.appendChild(el('span', 'chip-meta', meta));
  c.appendChild(text);
  if (pressed !== undefined) c.setAttribute('aria-pressed', String(!!pressed));
  if (aria) c.setAttribute('aria-label', aria);
  if (onClick) c.addEventListener('click', onClick);
  return c;
}

// Card({ title, tone, children }) — tone: default | ok | warn | accent
export function Card({ title, tone, children, className, id } = {}) {
  const c = el('section', 'card' + (tone ? ' card-' + tone : '') + (className ? ' ' + className : ''));
  if (id) c.id = id;
  if (title) c.appendChild(el('h2', 'card-title', title));
  (children || []).filter(Boolean).forEach(x => c.appendChild(x));
  return c;
}

// EmptyState({ icon, title, text, action }) — the same calm "nothing here yet" everywhere
export function EmptyState({ icon, title, text, action } = {}) {
  const box = el('div', 'empty');
  if (icon) { const i = el('span', 'empty-icon'); i.appendChild(Icon(icon)); box.appendChild(i); }
  if (title) box.appendChild(el('p', 'empty-title', title));
  if (text) box.appendChild(el('p', 'empty-text', text));
  if (action) box.appendChild(action);
  return box;
}

// Skeleton(n) — grey placeholder rows while a list loads
export function Skeleton(n) {
  const box = el('div', 'skeleton');
  box.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < (n || 3); i++) box.appendChild(el('div', 'skeleton-row'));
  return box;
}

// ErrorCard({ message, retryLabel, onRetry }) — a failed load, with a way out
export function ErrorCard({ message, retryLabel, onRetry } = {}) {
  const box = el('div', 'error-card');
  box.setAttribute('role', 'alert');
  box.appendChild(Icon('warn'));
  box.appendChild(el('p', 'error-text', message));
  if (onRetry) box.appendChild(Button({ label: retryLabel, variant: 'secondary', size: 'sm', onClick: onRetry }));
  return box;
}

// Put one of the above (or a list of nodes) into a container, replacing what was there.
export function fill(container, ...nodes) {
  while (container.firstChild) container.removeChild(container.firstChild);
  nodes.flat().filter(Boolean).forEach(n => container.appendChild(n));
  return container;
}
