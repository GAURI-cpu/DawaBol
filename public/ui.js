/*
 * ui.js — screen behaviour only: tabs, UI language, toasts.
 * No voice or billing logic here (that lives in app.js).
 *
 * Exposes window.DawaUI = { t(key, vars), showToast(text, type), setView(name), getLang(), setLang(lang) }.
 * Fires events app.js can listen to:
 *   document 'dawa:view'  { detail: { view } }   when a tab is opened
 *   document 'dawa:lang'  { detail: { lang } }   when the UI language changes
 */
(function () {
  'use strict';

  /* ---------------- Text in three languages ---------------- */
  // Every visible label. Elements use data-i18n="key" (text), data-i18n-placeholder (placeholder)
  // and data-i18n-aria (aria-label). app.js can use t() for its own messages; {name} is filled in.
  const STRINGS = {
    en: {
      speechLang: 'Speech',
      tabBill: 'Bill', tabStock: 'Stock', tabToday: 'Today',
      youSaid: 'You said', heardEmpty: '…',
      billTitle: 'Bill', emptyBill: 'Hold the mic and say your order',
      total: 'Total', confirm: 'Confirm bill', cancel: 'Cancel',
      savedTitle: 'Bill saved', billNo: 'Bill no.', whatsapp: 'Share on WhatsApp', newBill: 'New bill',
      typeLabel: 'Type your order', typePlaceholder: 'Or type: Dolo 650 do patta', add: 'Add',
      holdToSpeak: 'Hold to speak', listening: 'Listening… release to stop',
      micUnsupported: 'Voice input is not available in this browser. Please type your order, or use Chrome.',
      stockSearchLabel: 'Search medicines', stockSearch: 'Search name or salt',
      stockEmpty: 'No medicines found', stockHint: 'Type at least 2 letters to search',
      inStock: 'in stock', outOfStock: 'Out of stock', lowStock: 'Low stock',
      todayTitle: "Today's sales", todayTotal: 'Total sales', todayCount: 'Bills', todayEmpty: 'No bills yet today',
      reset: 'Reset demo data', resetConfirm: 'Reset stock and delete all bills?', resetDone: 'Demo data reset',
      choose: 'Which {name}?', notFound: 'Could not find "{name}"', howMany: 'How many {name}?',
      added: 'Added {name}', removed: 'Removed {name}', billEmpty: 'The bill is empty',
      saved: 'Bill {no} saved', cancelled: 'Bill cancelled', notEnough: 'Not enough stock', error: 'Something went wrong',
      pack: 'pack', tab: 'tab', rxNeeded: 'Prescription needed'
    },
    hinglish: {
      speechLang: 'Awaaz',
      tabBill: 'Bill', tabStock: 'Stock', tabToday: 'Aaj',
      youSaid: 'Aapne kaha', heardEmpty: '…',
      billTitle: 'Bill', emptyBill: 'Mic dabakar order boliye',
      total: 'Kul', confirm: 'Bill confirm karein', cancel: 'Radd karein',
      savedTitle: 'Bill save ho gaya', billNo: 'Bill no.', whatsapp: 'WhatsApp par bhejein', newBill: 'Naya bill',
      typeLabel: 'Order type karein', typePlaceholder: 'Ya type karein: Dolo 650 do patta', add: 'Jodein',
      holdToSpeak: 'Bolne ke liye dabayein', listening: 'Sun raha hoon… chhodne par band',
      micUnsupported: 'Is browser mein awaaz nahi chalti. Order type karein ya Chrome use karein.',
      stockSearchLabel: 'Dawai khojein', stockSearch: 'Naam ya salt khojein',
      stockEmpty: 'Koi dawai nahi mili', stockHint: 'Khojne ke liye kam se kam 2 akshar likhein',
      inStock: 'stock mein', outOfStock: 'Stock khatam', lowStock: 'Stock kam',
      todayTitle: 'Aaj ki bikri', todayTotal: 'Kul bikri', todayCount: 'Bill', todayEmpty: 'Aaj abhi koi bill nahi',
      reset: 'Demo data reset karein', resetConfirm: 'Stock reset karke saare bill hata dein?', resetDone: 'Demo data reset ho gaya',
      choose: 'Kaun sa {name}?', notFound: '"{name}" nahi mila', howMany: '{name} kitne?',
      added: '{name} jod diya', removed: '{name} hata diya', billEmpty: 'Bill khaali hai',
      saved: 'Bill {no} save ho gaya', cancelled: 'Bill radd ho gaya', notEnough: 'Stock kam hai', error: 'Kuch gadbad ho gayi',
      pack: 'patta', tab: 'goli', rxNeeded: 'Parchi zaroori'
    },
    hi: {
      speechLang: 'आवाज़',
      tabBill: 'बिल', tabStock: 'स्टॉक', tabToday: 'आज',
      youSaid: 'आपने कहा', heardEmpty: '…',
      billTitle: 'बिल', emptyBill: 'माइक दबाकर ऑर्डर बोलिए',
      total: 'कुल', confirm: 'बिल कन्फर्म करें', cancel: 'रद्द करें',
      savedTitle: 'बिल सेव हो गया', billNo: 'बिल नं.', whatsapp: 'WhatsApp पर भेजें', newBill: 'नया बिल',
      typeLabel: 'ऑर्डर टाइप करें', typePlaceholder: 'या टाइप करें: Dolo 650 do patta', add: 'जोड़ें',
      holdToSpeak: 'बोलने के लिए दबाकर रखें', listening: 'सुन रहा हूँ… छोड़ने पर बंद',
      micUnsupported: 'इस ब्राउज़र में आवाज़ नहीं चलती। ऑर्डर टाइप करें या Chrome इस्तेमाल करें।',
      stockSearchLabel: 'दवाई खोजें', stockSearch: 'नाम या सॉल्ट खोजें',
      stockEmpty: 'कोई दवाई नहीं मिली', stockHint: 'खोजने के लिए कम से कम 2 अक्षर लिखें',
      inStock: 'स्टॉक में', outOfStock: 'स्टॉक खत्म', lowStock: 'स्टॉक कम',
      todayTitle: 'आज की बिक्री', todayTotal: 'कुल बिक्री', todayCount: 'बिल', todayEmpty: 'आज अभी कोई बिल नहीं',
      reset: 'डेमो डेटा रीसेट करें', resetConfirm: 'स्टॉक रीसेट करके सारे बिल हटा दें?', resetDone: 'डेमो डेटा रीसेट हो गया',
      choose: 'कौन सा {name}?', notFound: '"{name}" नहीं मिला', howMany: '{name} कितने?',
      added: '{name} जोड़ दिया', removed: '{name} हटा दिया', billEmpty: 'बिल खाली है',
      saved: 'बिल {no} सेव हो गया', cancelled: 'बिल रद्द हो गया', notEnough: 'स्टॉक कम है', error: 'कुछ गड़बड़ हो गई',
      pack: 'पत्ता', tab: 'गोली', rxNeeded: 'पर्ची ज़रूरी'
    }
  };

  const LANGS = ['en', 'hinglish', 'hi'];
  const HTML_LANG = { en: 'en', hinglish: 'hi-Latn', hi: 'hi' };
  const VIEWS = ['bill', 'stock', 'today'];

  let lang = 'en';
  let toastTimer = null;

  /* ---------------- Saved settings (localStorage may be blocked) ---------------- */

  // Read a saved setting, or null if storage is not available.
  function load(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }

  // Save a setting; quietly do nothing if storage is not available.
  function store(key, value) {
    try { localStorage.setItem(key, value); } catch (e) { /* private mode etc. */ }
  }

  /* ---------------- Language ---------------- */

  // Look up a label in the current language (falls back to English, then the key itself).
  // vars fills {placeholders}: t('saved', { no: 1001 }) -> "Bill 1001 saved".
  function t(key, vars) {
    let s = (STRINGS[lang] && STRINGS[lang][key]) || STRINGS.en[key] || key;
    if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m));
    return s;
  }

  // Put every translated label on the page. Uses textContent / attributes only.
  function applyLang() {
    document.documentElement.lang = HTML_LANG[lang];
    document.querySelectorAll('[data-i18n]').forEach(el => {
      // The "You said" box keeps live speech once app.js has written into it.
      if (el.id === 'heard' && el.dataset.filled === '1') return;
      el.textContent = t(el.dataset.i18n);
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
      el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder));
    });
    document.querySelectorAll('[data-i18n-aria]').forEach(el => {
      el.setAttribute('aria-label', t(el.dataset.i18nAria));
    });
    document.querySelectorAll('#lang-switch [data-lang]').forEach(btn => {
      btn.setAttribute('aria-pressed', String(btn.dataset.lang === lang));
    });
  }

  // Switch the UI language, remember it, and tell app.js.
  function setLang(next) {
    if (!LANGS.includes(next)) return;
    lang = next;
    store('dawabol.lang', lang);
    applyLang();
    document.dispatchEvent(new CustomEvent('dawa:lang', { detail: { lang } }));
  }

  /* ---------------- Views (tabs) ---------------- */

  // Show one view ("bill", "stock" or "today"), hide the others, and mark its tab.
  function setView(name) {
    if (!VIEWS.includes(name)) return;
    VIEWS.forEach(v => {
      const view = document.getElementById('view-' + v);
      const tab = document.getElementById('tab-' + v);
      if (view) view.hidden = v !== name;
      if (tab) {
        if (v === name) tab.setAttribute('aria-current', 'page');
        else tab.removeAttribute('aria-current');
      }
    });
    window.scrollTo(0, 0);
    document.dispatchEvent(new CustomEvent('dawa:view', { detail: { view: name } }));
  }

  /* ---------------- Toast ---------------- */

  // Show a short message at the bottom. type: "info" (default), "ok", "warn" or "error".
  // Errors stay a little longer. Plain text only.
  function showToast(text, type) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.className = 'toast' + (type && type !== 'info' ? ' toast-' + type : '');
    el.textContent = String(text == null ? '' : text);
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, type === 'error' ? 6000 : 3500);
  }

  /* ---------------- Start-up ---------------- */

  // Wire up the buttons and apply saved settings.
  function init() {
    const saved = load('dawabol.lang');
    lang = LANGS.includes(saved) ? saved : 'en';
    applyLang();

    document.querySelectorAll('#lang-switch [data-lang]').forEach(btn => {
      btn.addEventListener('click', () => setLang(btn.dataset.lang));
    });

    document.querySelectorAll('.bottom-nav [data-view]').forEach(btn => {
      btn.addEventListener('click', () => setView(btn.dataset.view));
    });

    // Remember the speech language too, so the mic uses the same one next time.
    const speech = document.getElementById('speech-lang');
    if (speech) {
      const savedSpeech = load('dawabol.speechLang');
      if (savedSpeech && [...speech.options].some(o => o.value === savedSpeech)) speech.value = savedSpeech;
      speech.addEventListener('change', () => store('dawabol.speechLang', speech.value));
    }

    // Tap the toast to dismiss it.
    const toast = document.getElementById('toast');
    if (toast) toast.addEventListener('click', () => { toast.hidden = true; });

    // The typing form must not reload the page, even before app.js handles it.
    const form = document.getElementById('type-form');
    if (form) form.addEventListener('submit', e => e.preventDefault());
  }

  window.DawaUI = { t, showToast, setView, getLang: () => lang, setLang };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
