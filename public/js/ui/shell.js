/*
 * ui/shell.js — the app frame: 4 tabs (Counter, Stock, Alerts, Today), the same header on every tab,
 * the bell badge, the language menu, and keeping the main area clear of the header and the mic dock.
 *
 *   setView('alerts')            also accepts the old names: 'bill' -> counter, 'sheet' -> Stock › Sheet, 'settings'
 * Fires document 'pharmi:view' { view, pane? } after a tab opens.
 */
import { applyLang, setLang, t } from '../i18n/index.js';

export const VIEWS = ['counter', 'stock', 'alerts', 'today'];
const TITLE_KEY = { counter: 'tabCounter', stock: 'tabStock', alerts: 'tabAlerts', today: 'tabToday' };
let current = 'counter';

export function setView(name, opts) {
  let view = name, pane = opts && opts.pane;
  if (name === 'bill') view = 'counter';
  if (name === 'sheet') { view = 'stock'; pane = 'sheet'; }
  if (name === 'settings') { view = 'today'; pane = 'settings'; }
  if (!VIEWS.includes(view)) return;
  current = view;
  VIEWS.forEach(v => {
    const section = document.getElementById('view-' + v);
    const tab = document.getElementById('tab-' + v);
    if (section) section.hidden = v !== view;
    if (tab) { if (v === view) tab.setAttribute('aria-current', 'page'); else tab.removeAttribute('aria-current'); }
  });
  const shell = document.getElementById('app-shell');
  if (shell) shell.dataset.view = view;
  renderTitle();
  const main = document.getElementById('main');
  if (main) main.scrollTop = 0;   // the page never scrolls; each tab starts at the top of the main area
  document.dispatchEvent(new CustomEvent('pharmi:view', { detail: { view, pane } }));
}

function renderTitle() {
  const title = document.getElementById('page-title');
  if (title) title.textContent = t(TITLE_KEY[current]);
}

// The number on the Alerts tab bell (expired + expiring within 30 days + sold out). 0 hides it.
export function setBadge(n) {
  const badge = document.getElementById('alerts-badge');
  const tab = document.getElementById('tab-alerts');
  if (!badge) return;
  badge.hidden = !(n > 0);
  badge.textContent = n > 99 ? '99+' : String(n || 0);
  if (tab) tab.setAttribute('aria-label', n > 0 ? `${t('tabAlerts')}: ${t('alertsBadge', { n })}` : t('tabAlerts'));
}

// Tell the CSS how tall the header, the floating mic dock and the bottom tabs really are (they change with
// language, the caption and the typing line): main is padded by the dock height + 24 px, so nothing stays behind the mic.
export function measureLayout() {
  const root = document.documentElement;
  const header = document.querySelector('.topbar');
  const dock = document.querySelector('.mic-dock');
  const nav = document.querySelector('.bottom-nav');
  if (header && header.offsetHeight) root.style.setProperty('--topbar-h', header.offsetHeight + 'px');
  if (dock && dock.offsetHeight) root.style.setProperty('--dock-h', dock.offsetHeight + 'px');
  // The tabs sit under the dock on phones and tablets; on desktop they are in the sidebar.
  const wide = window.matchMedia && window.matchMedia('(min-width: 1024px)').matches;
  root.style.setProperty('--nav-h', (!wide && nav ? nav.offsetHeight : 0) + 'px');
}

// Phones: the keyboard must never cover the mic or the "Type or dictate" box. iPhone Safari (and Android Chrome
// since v108) keep the page's height when the keyboard opens and only shrink the visual viewport: while it is open,
// the app is sized to the visible part (--vvh) and moved with it (--vvtop), and the tabs make room (.kb-open).
export function trackKeyboard() {
  const vv = window.visualViewport;
  if (!vv) return;
  const root = document.documentElement;
  const update = () => {
    const kb = Math.round(window.innerHeight - vv.height - vv.offsetTop);
    const open = kb > 80 && !(window.matchMedia && window.matchMedia('(min-width: 1024px)').matches);
    root.classList.toggle('kb-open', open);
    root.style.setProperty('--vvh', Math.round(vv.height) + 'px');
    root.style.setProperty('--vvtop', Math.round(vv.offsetTop) + 'px');
    measureLayout();
  };
  vv.addEventListener('resize', update);
  vv.addEventListener('scroll', update);
  update();
}

// A small menu under a header button (language, voice mode): open / close, outside tap and Escape close it.
export function menu(btn, box, onOpen) {
  const set = open => {
    box.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
    if (open) { if (onOpen) onOpen(); const cur = box.querySelector('[aria-pressed="true"]') || box.querySelector('button'); if (cur) cur.focus(); }
  };
  document.addEventListener('pointerdown', e => { if (!box.hidden && !box.contains(e.target) && !btn.contains(e.target)) set(false); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !box.hidden) { set(false); btn.focus(); } });
  return set;
}

export function setupShell() {
  applyLang();
  renderTitle();
  const langBtn = document.getElementById('lang-btn');
  const langBox = document.getElementById('lang-menu');
  const setLangMenu = menu(langBtn, langBox);
  langBtn.addEventListener('click', () => setLangMenu(langBox.hidden));
  langBox.querySelectorAll('[data-lang]').forEach(b => b.addEventListener('click', () => {
    setLang(b.dataset.lang);
    setLangMenu(false);
    langBtn.focus();
  }));
  document.querySelectorAll('.sidebar-tools [data-lang]').forEach(b => b.addEventListener('click', () => setLang(b.dataset.lang)));
  document.querySelectorAll('.bottom-nav [data-view]').forEach(b => b.addEventListener('click', () => {
    document.dispatchEvent(new CustomEvent('pharmi:tab', { detail: b.dataset.view }));   // the mic is released (voice/mic.js)
    setView(b.dataset.view);
  }));
  document.getElementById('toast').addEventListener('click', e => { e.currentTarget.hidden = true; });
  document.addEventListener('pharmi:lang', () => { renderTitle(); measureLayout(); });
  window.addEventListener('resize', measureLayout);
  trackKeyboard();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(measureLayout);
  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(measureLayout);
    [document.querySelector('.topbar'), document.querySelector('.mic-dock'), document.querySelector('.bottom-nav')].forEach(n => { if (n) ro.observe(n); });
  }
  measureLayout();
}
