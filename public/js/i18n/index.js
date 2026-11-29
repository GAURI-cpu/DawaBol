/*
 * i18n/index.js — the UI language (English / Hinglish / हिंदी) and every label.
 *
 *   t('saved', { no: 1001 })   -> "Bill 1001 saved"   (current language, then English, then the key)
 *   setLang('hi')              -> loads hi.js if needed, remembers it, relabels the page, fires document 'pharmi:lang'
 * English is always loaded (the fallback); Hinglish and Hindi are loaded only when chosen (smaller first load).
 * Elements use data-i18n="key" (text), data-i18n-placeholder and data-i18n-aria (aria-label).
 */
import en from './en.js';

export const STRINGS = { en };
export const LANGS = ['en', 'hinglish', 'hi'];
const HTML_LANG = { en: 'en', hinglish: 'hi-Latn', hi: 'hi' };
const SHORT = { en: 'EN', hinglish: 'Hi', hi: 'हि' };
const SPEECH = { en: 'en-IN', hinglish: 'en-IN', hi: 'hi-IN' };   // speech follows the UI language unless Settings pick one

const load = key => { try { return localStorage.getItem(key); } catch (e) { return null; } };
const store = (key, value) => { try { localStorage.setItem(key, value); } catch (e) { /* private mode */ } };

let lang = 'en';

// Load a language's labels (once). Resolves to true when they are there.
async function loadDict(l) {
  if (STRINGS[l]) return true;
  try { STRINGS[l] = (await import('./' + l + '.js')).default; return true; } catch (e) { return false; }
}

// Start-up: the saved language (falls back to English when it cannot be loaded).
export async function initLang() {
  const saved = load('pharmi_lang');
  if (LANGS.includes(saved) && await loadDict(saved)) lang = saved;
  applyLang();
}

export const getLang = () => lang;

export function t(key, vars) {
  let s = (STRINGS[lang] && STRINGS[lang][key]) || en[key] || key;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m));
  return s;
}

// The speech-recognition language: the Settings override if one is picked, else from the UI language.
export function getSpeechLang() {
  const v = load('pharmi_speechLang');
  return v === 'hi-IN' || v === 'en-IN' ? v : SPEECH[lang];
}
export function setSpeechLang(v) { store('pharmi_speechLang', v === 'hi-IN' || v === 'en-IN' ? v : ''); }

// Put every translated label on the page (textContent / attributes only).
export function applyLang(root) {
  const doc = root || document;
  document.documentElement.lang = HTML_LANG[lang];
  doc.querySelectorAll('[data-i18n]').forEach(el => {
    if (el.id === 'heard' && el.dataset.filled === '1') return;   // the caption keeps live speech
    el.textContent = t(el.dataset.i18n);
  });
  doc.querySelectorAll('[data-i18n-placeholder]').forEach(el => el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder)));
  doc.querySelectorAll('[data-i18n-aria]').forEach(el => el.setAttribute('aria-label', t(el.dataset.i18nAria)));
  doc.querySelectorAll('[data-lang]').forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.lang === lang)));
  const langBtn = document.getElementById('lang-btn');
  if (langBtn) langBtn.textContent = SHORT[lang];
}

export async function setLang(next) {
  if (!LANGS.includes(next) || !(await loadDict(next))) return;
  lang = next;
  store('pharmi_lang', lang);
  applyLang();
  document.dispatchEvent(new CustomEvent('pharmi:lang', { detail: { lang } }));
}
