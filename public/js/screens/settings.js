/*
 * screens/settings.js — Settings, at the bottom of the Today tab ("settings kholo" scrolls here):
 *   shop details (printed on every bill) · theme (dark / light / auto) · voice and mic (kept on this device) · your data
 *   (export all data as JSON, import it back, automatic daily backups, reset demo data) · the shop account (sign out).
 */
import { applyLang, getSpeechLang, setSpeechLang, t } from '../i18n/index.js';
import { resetBill } from './counter/flow.js';
import { autoSave } from './counter/quick.js';
import { render } from './counter/render.js';
import { signOut } from './auth.js';
import { api, download } from '../services/api.js';
import { account, onAccount } from '../services/session.js';
import { pref, setPref } from '../state/prefs.js';
import { emit, state } from '../state/store.js';
import { Button, Card, confirmSheet, fill, showToast } from '../ui/components/index.js';
import { $, el, enqueue } from '../ui/dom.js';
import { getThemePref, setTheme } from '../ui/theme.js';
import { feedback } from '../voice/commands.js';
import { micCtl, micMode, setMicUI } from '../voice/mic.js';

export const SETTING_FIELDS = ['shopName', 'address', 'phone', 'drugLicenceNo', 'gstin', 'upiId', 'defaultGstRate', 'paper'];
// "Load demo shop details": only name and address (the signed-in shop's name); licence, GSTIN and UPI stay for the shop to fill.
export const demoShopDetails = () => ({ shopName: (account && account.shopName) || 'Demo Pharmacy', address: 'Tohana, Haryana' });

export async function loadSettings() {
  const res = await api('/api/settings');
  if (res.status === 200) state.settings = res.data;
  emit('settings');
  SETTING_FIELDS.forEach(k => { const input = $('set-' + k); if (input) input.value = state.settings[k] === undefined ? '' : String(state.settings[k]); });
  render();
}

export async function saveSettings(body) {
  if (!body) {
    body = {};
    SETTING_FIELDS.forEach(k => { const input = $('set-' + k); if (input) body[k] = input.value; });
    body.defaultGstRate = Number(body.defaultGstRate);
  }
  const res = await api('/api/settings', { method: 'PUT', body });
  if (res.status !== 200) { showToast(res.data.error || t('error'), 'error'); return false; }
  state.settings = res.data;
  emit('settings');
  showToast(t('settingsSaved'), 'ok');
  render();
  return true;
}

/* ---------------- Building the screen ---------------- */

const field = (key, labelKey, input, wide) => {
  const wrap = el('label', 'field' + (wide ? ' field-wide' : ''));
  const label = el('span', 'field-label', t(labelKey));
  label.dataset.i18n = labelKey;
  wrap.appendChild(label);
  wrap.appendChild(input);
  return wrap;
};
const input = (id, type, max, extra) => { const i = el('input'); i.id = id; i.type = type; if (max) i.maxLength = max; Object.assign(i, extra || {}); return i; };
const select = (id, options) => {
  const s = el('select'); s.id = id;
  options.forEach(([value, text, i18n]) => { const o = el('option', '', text); o.value = value; if (i18n) o.dataset.i18n = i18n; s.appendChild(o); });
  return s;
};
const radios = (name, labelKey, options) => {
  const fs = el('fieldset', 'radio-set');
  const legend = el('legend', 'field-label', t(labelKey));
  legend.dataset.i18n = labelKey;
  fs.appendChild(legend);
  options.forEach(([value, titleKey, hintKey, prefix]) => {
    const row = el('label', 'radio-row');
    const r = el('input'); r.type = 'radio'; r.name = name; r.value = value;
    const text = el('span');
    const strong = el('strong');
    if (prefix) strong.appendChild(document.createTextNode(prefix + ' '));
    const title = el('span', '', t(titleKey)); title.dataset.i18n = titleKey;
    strong.appendChild(title);
    const hint = el('small', '', t(hintKey)); hint.dataset.i18n = hintKey;
    text.appendChild(strong); text.appendChild(hint);
    row.appendChild(r); row.appendChild(text);
    fs.appendChild(row);
  });
  return fs;
};
const note = key => { const p = el('p', 'hint', t(key)); p.dataset.i18n = key; return p; };

function buildSettings() {
  const grid = el('div', 'form-grid');
  grid.appendChild(field('shopName', 'setShopName', input('set-shopName', 'text', 60, { autocomplete: 'organization' }), true));
  grid.appendChild(field('address', 'setAddress', input('set-address', 'text', 200, { autocomplete: 'street-address' }), true));
  grid.appendChild(field('phone', 'setPhone', input('set-phone', 'tel', 20, { autocomplete: 'tel' })));
  grid.appendChild(field('dl', 'setDl', input('set-drugLicenceNo', 'text', 60)));
  grid.appendChild(field('gstin', 'setGstin', input('set-gstin', 'text', 15, { autocapitalize: 'characters' })));
  grid.appendChild(field('upi', 'setUpi', input('set-upiId', 'text', 60, { placeholder: 'shop@okaxis' })));
  grid.appendChild(field('gst', 'setDefaultGst', select('set-defaultGstRate', [['0', '0%'], ['5', '5%'], ['12', '12%'], ['18', '18%'], ['28', '28%']])));
  grid.appendChild(field('paper', 'setPaper', select('set-paper', [['A5', 'A5'], ['80mm', '80 mm']])));
  const shop = Card({ title: t('settingsTitle'), id: 'settings-card', className: 'settings-card', children: [
    Button({ label: t('demoShop'), i18n: 'demoShop', variant: 'secondary', size: 'sm', id: 'btn-demo-shop', direct: true, onClick: () => {
      const details = demoShopDetails();
      Object.keys(details).forEach(k => { const i = $('set-' + k); if (i) i.value = details[k]; });
      showToast(t('demoShopDone'), 'ok');
    } }),
    grid, note('gstNote'),
    Button({ label: t('saveSettings'), i18n: 'saveSettings', variant: 'primary', block: true, id: 'btn-settings-save', onClick: () => saveSettings() })
  ] });
  shop.querySelector('.card-title').dataset.i18n = 'settingsTitle';

  const speech = select('speech-lang', [['', t('speechAuto'), 'speechAuto'], ['hi-IN', 'हिंदी (hi-IN)'], ['en-IN', 'English (en-IN)']]);
  const beepRow = el('label', 'checkbox-row');
  const beep = el('input'); beep.type = 'checkbox'; beep.id = 'set-beep'; beep.checked = true;
  const beepText = el('span', '', t('beepOnActions')); beepText.dataset.i18n = 'beepOnActions';
  beepRow.appendChild(beep); beepRow.appendChild(beepText);
  const counterGrid = el('div', 'form-grid');
  counterGrid.appendChild(field('autosave', 'autoSaveLabel', select('set-autosave', [['30', '30 s'], ['60', '60 s'], ['90', '90 s'], ['120', '120 s']])));
  counterGrid.appendChild(field('round', 'roundLabel', select('set-round', [['none', t('roundNone'), 'roundNone'], ['1', '₹1'], ['5', '₹5'], ['10', '₹10']])));
  const micGrid = el('div', 'form-grid');
  micGrid.appendChild(field('silence', 'micSilenceLabel', select('set-mic-silence', [['5', '5 s'], ['10', '10 s'], ['15', '15 s']])));
  micGrid.appendChild(field('limit', 'micLimitLabel', select('set-mic-limit', [['30', '30 s'], ['60', '60 s'], ['90', '90 s']])));
  const look = Card({ title: t('themeLabel'), children: [
    radios('theme', 'themeLabel', [['dark', 'theme_dark', 'themeHint_dark', '🌙'], ['light', 'theme_light', 'themeHint_light', '☀️'], ['auto', 'theme_auto', 'themeHint_auto', '🌗']])
  ] });
  look.querySelector('.card-title').dataset.i18n = 'themeLabel';

  const voice = Card({ title: t('voiceAndMic'), children: [
    field('speech', 'speechLangLabel', speech),
    radios('voice-mode', 'voiceReplies', [['normal', 'mode_normal', 'modeHint_normal', '🔊'], ['discreet', 'mode_discreet', 'modeHint_discreet', '🤫'], ['silent', 'mode_silent', 'modeHint_silent', '🔇']]),
    beepRow,
    radios('main-screen', 'mainScreenLabel', [['counter', 'mainCounter', 'mainCounterHint'], ['bill', 'mainBill', 'mainBillHint']]),
    counterGrid,
    radios('mic-mode', 'micModeLabel', [['tap', 'micTap', 'micTapHint'], ['hold', 'micHold', 'micHoldHint']]),
    micGrid,
    note('listenNote')
  ] });
  voice.querySelector('.card-title').dataset.i18n = 'voiceAndMic';

  const file = el('input'); file.type = 'file'; file.accept = '.json,application/json'; file.id = 'import-input'; file.className = 'visually-hidden';
  const importLabel = el('label', 'btn btn-secondary btn-block file-btn');
  const importText = el('span', '', t('importData')); importText.dataset.i18n = 'importData';
  importLabel.appendChild(importText); importLabel.appendChild(file);
  file.addEventListener('change', () => enqueue(() => importFile(file)));
  const data = Card({ title: t('yourData'), children: [
    note('backupNote'),
    Button({ label: t('exportData'), i18n: 'exportData', icon: 'download', variant: 'secondary', block: true, id: 'btn-export', direct: true,
      onClick: () => { feedback('⬇️ ' + t('exportData')); download('/api/export'); } }),
    importLabel,
    Button({ label: t('reset'), i18n: 'reset', icon: 'reset', variant: 'danger', block: true, id: 'btn-reset', onClick: resetDemo }),
    note('demoNote')
  ] });
  data.querySelector('.card-title').dataset.i18n = 'yourData';

  // The signed-in shop, and Sign out (on every screen size; the desktop sidebar has one too).
  const who = el('p', 'hint', '');
  who.id = 'account-line';
  const accountCard = Card({ title: t('shopAccount'), id: 'account-card', children: [
    who,
    Button({ label: t('signOut'), i18n: 'signOut', variant: 'secondary', block: true, id: 'btn-signout', direct: true, onClick: () => signOut() })
  ] });
  accountCard.querySelector('.card-title').dataset.i18n = 'shopAccount';

  const about = el('p', 'hint about');
  about.textContent = t('aboutText');
  about.dataset.i18n = 'aboutText';
  fill($('settings-root'), shop, look, voice, data, accountCard, about);
  renderAccount();
}

// "Gupta Medical · signed in as 98765…", and in the demo shop the reset button says "Reset demo shop".
function renderAccount() {
  const line = $('account-line');
  if (line) line.textContent = account ? t('shopAccountLine', { name: account.shopName, username: account.username }) : '';
  const reset = $('btn-reset');
  if (reset) {
    const span = reset.querySelector('span:last-child');
    if (span) { span.dataset.i18n = account && account.demo ? 'resetDemoShop' : 'reset'; span.textContent = t(span.dataset.i18n); }
  }
}

async function importFile(input) {
  const f = input.files && input.files[0];
  input.value = '';
  if (!f) return;
  let data;
  try { data = JSON.parse(await f.text()); } catch (e) { showToast(t('importBad'), 'error'); return; }
  const ok = await confirmSheet({ title: t('importTitle'), text: t('importText', { n: Array.isArray(data.bills) ? data.bills.length : 0 }),
    confirmLabel: t('importData'), danger: true });
  if (!ok) return;
  const res = await api('/api/import', { method: 'POST', body: data, timeout: 120000 });
  if (res.status !== 200) { showToast(res.data.error || t('error'), 'error'); return; }
  showToast(t('importDone', { n: res.data.billCount }), 'ok');
  resetBill();
  await loadSettings();
  emit('stock'); emit('sales');
}

// Reset demo data: asks first (it deletes every bill). The daily backup is the way back.
async function resetDemo() {
  const demo = !!(account && account.demo);
  const label = t(demo ? 'resetDemoShop' : 'reset');
  const ok = await confirmSheet({ title: label, text: t(demo ? 'resetDemoConfirm' : 'resetConfirm'), confirmLabel: label, danger: true });
  if (!ok) return;
  const res = await api('/api/reset', { method: 'POST' });
  if (res.status !== 200) { showToast(res.data.error || t('error'), 'error'); return; }
  resetBill();
  if (res.data.demo) await loadSettings();     // the demo shop's name and details are back too
  showToast(t('resetDone'), 'ok');
  emit('stock'); emit('sales');
}

// Settings kept on this device: main screen, auto-save, rounding, mic mode, silence and time limit, speech language.
export function setupCounterSettings() {
  document.querySelectorAll('input[name="main-screen"]').forEach(r => {
    r.checked = r.value === pref('mainScreen');
    r.addEventListener('change', () => { if (r.checked) { setPref('mainScreen', r.value); autoSave.reset(); render(); } });
  });
  document.querySelectorAll('input[name="mic-mode"]').forEach(r => {
    r.checked = r.value === micMode();
    r.addEventListener('change', () => { if (r.checked) { if (micCtl) micCtl.stop('cancel'); setPref('micMode', r.value); setMicUI(false); } });
  });
  [['set-autosave', 'autoSaveSec'], ['set-round', 'round'], ['set-mic-silence', 'micSilence'], ['set-mic-limit', 'micLimit']].forEach(([id, key]) => {
    const sel = $(id);
    sel.value = pref(key);
    sel.addEventListener('change', () => { setPref(key, sel.value); render(); });
  });
  document.querySelectorAll('input[name="theme"]').forEach(r => {
    r.checked = r.value === getThemePref();
    r.addEventListener('change', () => { if (r.checked) { setTheme(r.value); feedback(t('theme_' + r.value)); } });
  });
  const speech = $('speech-lang');
  const saved = (() => { try { return localStorage.getItem('pharmi_speechLang') || ''; } catch (e) { return ''; } })();
  speech.value = saved === 'hi-IN' || saved === 'en-IN' ? saved : '';
  speech.addEventListener('change', () => { setSpeechLang(speech.value); feedback('🎙️ ' + getSpeechLang()); });
}

export function setupSettings() {
  onAccount(renderAccount);
  document.addEventListener('pharmi:lang', renderAccount);
  buildSettings();
  applyLang($('settings-root'));
  setupCounterSettings();
}
