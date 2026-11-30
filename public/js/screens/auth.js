/*
 * screens/auth.js — the sign-in and sign-up screens (same look as the first-run cards), and signing out.
 *
 *   loadMe()          the signed-in shop from /api/auth/me (null when not signed in)
 *   requireSignIn()   shows "Sign in to your shop"; resolves with the account once signed in (or signed up)
 *   signOut()         asks first, then signs out and starts again at the sign-in screen
 *   setupAuth({ refresh })   any 401 later opens the sign-in screen; the sale on screen stays in memory and,
 *                     for the same shop, is still there after signing in (refresh() reloads the tabs' data)
 */
import { t } from '../i18n/index.js';
import { api } from '../services/api.js';
import { account, onAuthLost, setAccount } from '../services/session.js';
import { restoreSale, snapshotSale } from '../state/sale.js';
import { state } from '../state/store.js';
import { Button, closeSheets, confirmSheet, fill } from '../ui/components/index.js';
import { $, el } from '../ui/dom.js';
import { micCtl } from '../voice/mic.js';

let config = null;            // { demo: { username, password } | null, claimable, claimShopName }
let waiters = [];             // resolve functions of requireSignIn()
let refreshData = () => {};
const AUTH_WAIT = 20000;      // sign-in / sign-up may take up to 20 s on a slow server

export async function loadMe() {
  const res = await api('/api/auth/me');
  if (res.status === 200) { setAccount(res.data); return res.data; }
  return null;
}

async function loadConfig() {
  if (config) return config;
  const res = await api('/api/auth/config');
  config = res.status === 200 ? res.data : { demo: null, claimable: false };
  return config;
}

export function requireSignIn() {
  return new Promise(resolve => {
    waiters.push(resolve);
    if (waiters.length === 1) show('signin');
  });
}

function signedIn(acc) {
  setAccount(acc);
  $('auth').hidden = true;
  const list = waiters;
  waiters = [];
  list.forEach(fn => fn(acc));
}

/* ---------------- Drawing ---------------- */

const LOGO = 'M88 46a20 20 0 0 1 0 28M98 36a34 34 0 0 1 0 48';
function logo() {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 120 120');
  svg.setAttribute('class', 'logo auth-logo');
  svg.setAttribute('aria-hidden', 'true');
  const add = (tag, attrs) => { const n = document.createElementNS(NS, tag); Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, v)); svg.appendChild(n); };
  add('circle', { class: 'logo-bg', cx: 60, cy: 60, r: 60 });
  add('rect', { class: 'logo-fg', x: 40, y: 30, width: 20, height: 60, rx: 5 });
  add('rect', { class: 'logo-fg', x: 20, y: 50, width: 60, height: 20, rx: 5 });
  add('path', { class: 'logo-wave', d: LOGO });
  return svg;
}

function field(id, labelKey, type, attrs, hintKey) {
  const wrap = el('label', 'field');
  wrap.appendChild(el('span', 'field-label', t(labelKey)));
  const input = el('input');
  input.id = id; input.type = type;
  Object.assign(input, attrs || {});
  wrap.appendChild(input);
  if (hintKey) wrap.appendChild(el('small', 'hint', t(hintKey)));
  return wrap;
}

function checkbox(id, label, checked) {
  const row = el('label', 'checkbox-row');
  const box = el('input');
  box.type = 'checkbox'; box.id = id; box.checked = !!checked;
  row.appendChild(box);
  row.appendChild(el('span', '', label));
  return row;
}

// The friendly message under the form (the server's text, or ours).
function showError(text) {
  const box = $('auth-error');
  box.textContent = text || '';
  box.hidden = !text;
}

async function busy(btn, task) {
  if (btn.disabled) return;
  btn.disabled = true;
  showError('');
  try { await task(); } finally { btn.disabled = false; }
}

async function show(mode, message) {
  if (micCtl) micCtl.reset('signin');      // abort + forget the recognizer: the first tap after signing in starts fresh
  closeSheets();
  const box = $('auth');
  box.hidden = false;
  const cfg = await loadConfig();
  const card = el('form', 'ob-card auth-card');
  card.noValidate = true;
  card.appendChild(logo());
  const title = el('h2', 'ob-title', t(mode === 'signup' ? 'authSignUpTitle' : 'authSignInTitle'));
  title.id = 'auth-title';
  card.appendChild(title);
  if (message) card.appendChild(el('p', 'notice notice-warn', message));
  const err = el('p', 'auth-error', '');
  err.id = 'auth-error'; err.hidden = true;
  err.setAttribute('role', 'alert');
  if (mode === 'signup') drawSignUp(card, cfg, err); else drawSignIn(card, cfg, err);
  fill(box, card);
  const first = card.querySelector('input');
  if (first) first.focus();
}

function drawSignIn(card, cfg, err) {
  card.appendChild(field('auth-username', 'authUsername', 'text', { autocomplete: 'username', autocapitalize: 'none', maxLength: 40, spellcheck: false }));
  card.appendChild(field('auth-password', 'authPassword', 'password', { autocomplete: 'current-password', maxLength: 200 }));
  card.appendChild(checkbox('auth-remember', t('authRemember'), true));
  card.appendChild(err);
  const go = Button({ label: t('authSignIn'), variant: 'primary', block: true, type: 'submit', id: 'btn-auth-signin' });
  card.appendChild(go);
  card.addEventListener('submit', e => {
    e.preventDefault();
    busy(go, async () => {
      const username = $('auth-username').value.trim(), password = $('auth-password').value;
      if (!username || !password) return showError(t('authNeedBoth'));
      const res = await api('/api/auth/signin', { method: 'POST', body: { username, password, remember: $('auth-remember').checked }, timeout: AUTH_WAIT });
      if (res.status === 200) return signedIn(res.data);
      showError(res.data.error || t('error'));
      $('auth-password').select();
    });
  });
  card.appendChild(Button({ label: t('authCreateLink'), variant: 'text', block: true, id: 'btn-auth-to-signup', direct: true, onClick: () => show('signup') }));
  if (cfg.demo) {
    const demo = el('div', 'auth-demo');
    const tryBtn = Button({ label: t('authTryDemo'), variant: 'secondary', block: true, id: 'btn-auth-demo', direct: true });
    tryBtn.addEventListener('click', () => busy(tryBtn, async () => {
      const res = await api('/api/auth/demo', { method: 'POST', body: { remember: $('auth-remember').checked }, timeout: AUTH_WAIT });
      if (res.status === 200) return signedIn(res.data);
      showError(res.data.error || t('error'));
    }));
    demo.appendChild(tryBtn);
    demo.appendChild(el('p', 'hint auth-demo-login', t('authDemoLogin', cfg.demo)));
    card.appendChild(demo);
  }
}

function drawSignUp(card, cfg, err) {
  card.appendChild(field('auth-shop', 'authShopName', 'text', { autocomplete: 'organization', maxLength: 60 }));
  card.appendChild(field('auth-new-username', 'authUsername', 'text', { autocomplete: 'username', autocapitalize: 'none', maxLength: 40, spellcheck: false }));
  card.appendChild(field('auth-new-password', 'authPassword', 'password', { autocomplete: 'new-password', maxLength: 200 }, 'authPasswordHint'));
  card.appendChild(field('auth-new-confirm', 'authConfirm', 'password', { autocomplete: 'new-password', maxLength: 200 }));
  let claim = null, code = null;
  if (cfg.claimable) {
    claim = checkbox('auth-claim', t('authClaim', { name: cfg.claimShopName || '' }), true);
    code = field('auth-setup-code', 'authSetupCode', 'text', { autocapitalize: 'characters', autocomplete: 'off', maxLength: 12, spellcheck: false });
    card.appendChild(claim);
    card.appendChild(code);
    const box = claim.querySelector('input');
    box.addEventListener('change', () => { code.hidden = !box.checked; });
    const shop = card.querySelector('#auth-shop');
    if (cfg.claimShopName) shop.value = cfg.claimShopName;
  }
  card.appendChild(err);
  const go = Button({ label: t('authCreate'), variant: 'primary', block: true, type: 'submit', id: 'btn-auth-create' });
  card.appendChild(go);
  card.addEventListener('submit', e => {
    e.preventDefault();
    busy(go, async () => {
      const password = $('auth-new-password').value;
      if (password !== $('auth-new-confirm').value) return showError(t('authMismatch'));
      const claiming = !!(claim && claim.querySelector('input').checked);
      const body = { shopName: $('auth-shop').value.trim(), username: $('auth-new-username').value.trim(), password, remember: true,
        claimExisting: claiming, setupCode: claiming ? $('auth-setup-code').value.trim() : undefined };
      const res = await api('/api/auth/signup', { method: 'POST', body, timeout: AUTH_WAIT });
      if (res.status === 201) { config = null; return signedIn(res.data); }
      // No answer in time: the account may have been made anyway. Sign in with the same details before giving up.
      if (res.status === 0) {
        const again = await api('/api/auth/signin', { method: 'POST', body: { username: body.username, password, remember: true }, timeout: AUTH_WAIT });
        if (again.status === 200) { config = null; return signedIn(again.data); }
      }
      showError(res.data.error || t('error'));
    });
  });
  card.appendChild(Button({ label: t('authBackToSignIn'), variant: 'text', block: true, id: 'btn-auth-to-signin', direct: true, onClick: () => show('signin') }));
}

/* ---------------- Signing out, and a session that ended ---------------- */

// Settings / sidebar "Sign out" and the voice command (after its "haan"): asks first unless already confirmed.
export async function signOut(confirmed) {
  if (!confirmed) {
    const ok = await confirmSheet({ title: t('signOutTitle', { name: (account && account.shopName) || '' }), text: t('signOutText'),
      confirmLabel: t('signOut'), danger: true });
    if (!ok) return false;
  }
  if (micCtl) micCtl.reset('signout');
  await api('/api/auth/signout', { method: 'POST' });
  setAccount(null);
  // Start again from the sign-in screen with nothing of this shop left in memory.
  window.location.reload();
  return true;
}

export function setupAuth(opts) {
  refreshData = (opts && opts.refresh) || refreshData;
  // A 401 while working: sign in again; the sale stays (same shop) and the tabs reload their data.
  onAuthLost(() => {
    if (waiters.length || !$('auth').hidden || !account) return;
    const before = account;
    const sale = snapshotSale(state);
    waiters.push(acc => {
      if (!acc || acc.shopId !== before.shopId) { window.location.reload(); return; }   // another shop: start clean
      if (!state.lines.length && sale.lines.length) restoreSale(state, sale);
      refreshData();
    });
    show('signin', t('authExpired'));
  });
}
