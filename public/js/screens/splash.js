/*
 * screens/splash.js — start-up: the splash waits for the server (Retry after 10 s), then
 *   not signed in: the sign-in screen (screens/auth.js), then straight on (no morning message);
 *   signed in: the morning message (greeting, shop name, what needs attention today);
 *   first run only: 3 cards, each skippable — language · mic test with "Dolo 650" · shop name — then Counter.
 */
import * as P from '../parser/index.js';
import { LANGS, getLang, setLang, t } from '../i18n/index.js';
import { loadMe, requireSignIn } from './auth.js';
import { loadSettings, saveSettings } from './settings.js';
import { API, api } from '../services/api.js';
import { state, ui } from '../state/store.js';
import { Button, fill } from '../ui/components/index.js';
import { $, el } from '../ui/dom.js';
import { setBadge, setView } from '../ui/shell.js';
import { micCtl } from '../voice/mic.js';

const ONBOARDED = 'pharmi_onboarded';
const isOnboarded = () => { try { return localStorage.getItem(ONBOARDED) === '1'; } catch (e) { return true; } };
const markOnboarded = () => { try { localStorage.setItem(ONBOARDED, '1'); } catch (e) { /* private mode */ } };
const LANG_NAMES = { en: 'English', hinglish: 'Hinglish', hi: 'हिंदी' };

let bootRun = 0;
let goTimer = null;
let onDone = () => {};

// Wait for /api/health (up to 10 s, then the server-down message + Retry). Resolves true when the server is up.
export async function bootCheck() {
  const run = ++bootRun;
  $('splash').hidden = false;
  $('splash-loading').hidden = false;
  $('splash-error').hidden = true;
  const until = Date.now() + 10000;
  while (run === bootRun && Date.now() < until) {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), Math.max(500, until - Date.now())) : null;
    try {
      const res = await fetch(API + '/api/health', ctrl ? { signal: ctrl.signal } : undefined);
      clearTimeout(timer);
      if (res.ok && run === bootRun) return true;
    } catch (e) { clearTimeout(timer); }
    await new Promise(r => setTimeout(r, 800));
  }
  if (run !== bootRun) return false;
  $('splash-loading').hidden = true;
  $('splash-error').hidden = false;
  $('btn-retry').focus();
  return false;
}

// "Good morning, Shivam Pharma! Today: 2 expired, 3 expiring this month, 1 sold out."
function morningMessage(summary) {
  const h = new Date().getHours();
  const hello = t(h < 12 ? 'greetMorning' : h < 17 ? 'greetAfternoon' : 'greetEvening');
  const shop = state.settings && state.settings.shopName;
  const head = shop ? `${hello}, ${shop}!` : `${hello}!`;
  if (!summary) return head;
  const parts = [];
  if (summary.expired) parts.push(t('morningExpired', { n: summary.expired }));
  if (summary.soon) parts.push(t('morningSoon', { n: summary.soon }));
  if (summary.outOfStock) parts.push(t('morningOut', { n: summary.outOfStock }));
  return `${head} ${parts.length ? t('morningToday', { list: parts.join(', ') }) : t('morningAllGood')}`;
}

async function ready() {
  if (!(await loadMe())) {
    $('splash').hidden = true;
    await requireSignIn();
    await loadSettings();
    const sum = await api('/api/alerts/summary');
    if (sum.status === 200) setBadge(sum.data.badge);
    if (!isOnboarded()) return startOnboarding();
    return finish();
  }
  await loadSettings();
  const sum = await api('/api/alerts/summary');
  const summary = sum.status === 200 ? sum.data : null;
  if (summary) setBadge(summary.badge);
  $('splash-loading').hidden = true;
  const msg = $('splash-morning');
  msg.textContent = morningMessage(summary);
  msg.hidden = false;
  const go = $('btn-splash-go');
  go.hidden = false;
  go.focus();
  clearTimeout(goTimer);
  goTimer = setTimeout(leaveSplash, 2500);   // carries on by itself; Start goes at once
}

function leaveSplash() {
  clearTimeout(goTimer);
  if ($('splash').hidden) return;
  $('splash').hidden = true;
  if (!isOnboarded()) return startOnboarding();
  finish();
}

function finish() {
  $('onboarding').hidden = true;
  setView('counter');
  onDone();
}

/* ---------------- First run: 3 cards ---------------- */

let step = 0;

function startOnboarding() {
  step = 0;
  $('onboarding').hidden = false;
  drawStep();
}

function stepFrame(n, titleKey, textKey, body, primary) {
  const card = el('div', 'ob-card');
  card.appendChild(el('p', 'ob-step', t('obStep', { n, total: 3 })));
  const title = el('h2', 'ob-title', t(titleKey));
  title.id = 'ob-title';
  card.appendChild(title);
  if (textKey) card.appendChild(el('p', 'ob-text', t(textKey)));
  if (body) card.appendChild(body);
  const actions = el('div', 'action-row');
  actions.appendChild(Button({ label: t('skip'), variant: 'text', direct: true, onClick: () => nextStep() }));
  actions.appendChild(primary);
  card.appendChild(actions);
  const dots = el('div', 'ob-dots');
  dots.setAttribute('aria-hidden', 'true');
  for (let i = 1; i <= 3; i++) dots.appendChild(el('span', i === n ? 'on' : ''));
  card.appendChild(dots);
  return card;
}

function nextStep() {
  ui.micTest = null;
  if (micCtl) micCtl.stop('cancel');
  step++;
  if (step >= 3) { markOnboarded(); finish(); return; }
  drawStep();
}

function drawStep() {
  const box = $('onboarding');
  if (step === 0) {
    const langs = el('div', 'ob-langs');
    LANGS.forEach(l => {
      const b = Button({ label: LANG_NAMES[l], variant: 'secondary', block: true, direct: true, onClick: async () => { await setLang(l); drawStep(); } });
      b.setAttribute('aria-pressed', String(getLang() === l));
      if (l === 'hi') b.lang = 'hi';
      langs.appendChild(b);
    });
    fill(box, stepFrame(1, 'obLangTitle', 'obLangText', langs, Button({ label: t('next'), variant: 'primary', direct: true, onClick: nextStep })));
  } else if (step === 1) {
    const result = el('p', 'ob-result', '');
    result.setAttribute('aria-live', 'polite');
    const heard = el('p', 'ob-heard', '');
    const body = el('div', 'ob-mic');
    if (micCtl) {
      const mic = Button({ label: t('obMicTap'), icon: 'mic', variant: 'primary', block: true, direct: true, onClick: () => micCtl.toggle() });
      mic.classList.add('btn-xl');
      body.appendChild(mic);
      ui.micTest = {
        live: text => { heard.textContent = '“' + text + '”'; },
        final: text => {
          heard.textContent = '“' + text + '”';
          const seg = P.parse(text)[0];
          const ok = !!seg && P.similarity(P.phon(seg.spokenName || ''), P.phon('dolo')) >= 0.6 && seg.strength === '650';
          result.textContent = ok ? '✅ ' + t('obMicOk') : '❌ ' + t('obMicAgain');
          result.className = 'ob-result ' + (ok ? 'tone-ok' : 'tone-danger');
        }
      };
    } else {
      body.appendChild(el('p', 'notice notice-warn', t('micUnsupported')));
    }
    body.appendChild(heard);
    body.appendChild(result);
    fill(box, stepFrame(2, 'obMicTitle', 'obMicText', body, Button({ label: t('next'), variant: 'primary', direct: true, onClick: nextStep })));
  } else {
    const wrap = el('label', 'field');
    wrap.appendChild(el('span', 'field-label', t('setShopName')));
    const input = el('input');
    input.type = 'text'; input.maxLength = 60; input.autocomplete = 'organization'; input.id = 'ob-shop';
    input.value = (state.settings && state.settings.shopName) || '';
    wrap.appendChild(input);
    const save = Button({ label: t('obFinish'), variant: 'primary', direct: true, onClick: async () => {
      const name = input.value.trim();
      if (name && !(await saveSettings({ shopName: name }))) return;
      nextStep();
    } });
    input.addEventListener('keydown', e => { if (e.key === 'Enter') save.click(); });
    fill(box, stepFrame(3, 'obShopTitle', 'obShopText', wrap, save));
  }
  const first = box.querySelector('[aria-pressed="true"], input, .btn-primary');
  if (first) first.focus();
}

// Start-up: splash, then (first run) the cards, then `done` (main.js loads the tabs).
export async function startSplash(done) {
  onDone = done || onDone;
  $('btn-retry').addEventListener('click', async () => { if (await bootCheck()) ready(); });
  $('btn-splash-go').addEventListener('click', leaveSplash);
  if (await bootCheck()) await ready();
}
