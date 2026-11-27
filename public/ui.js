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
      holdToSpeak: 'Hold to speak', listening: 'Listening…',
      micUnsupported: 'Voice works in Chrome or Edge on localhost or https. You can type instead.',
      stockSearchLabel: 'Search medicines', stockSearch: 'Search name or salt',
      stockEmpty: 'No medicines found', stockHint: 'Type at least 2 letters to search',
      inStock: 'in stock', outOfStock: 'Out of stock', lowStock: 'Low stock',
      todayTitle: "Today's sales", todayTotal: 'Total sales', todayCount: 'Bills', todayEmpty: 'No bills yet today',
      reset: 'Reset demo data', resetConfirm: 'Reset stock and delete all bills?', resetDone: 'Demo data reset',
      choose: 'Which {name}?', notFound: 'Could not find ‘{name}’', howMany: 'How many {name}?',
      added: 'Added {name}', removed: 'Removed {name}', billEmpty: 'The bill is empty',
      saved: 'Bill {no} saved', cancelled: 'Bill cancelled', notEnough: 'Not enough stock', error: 'Something went wrong',
      pack: 'pack', tab: 'tab', rxNeeded: 'Prescription needed',
      // Step 4 (app.js) replies and labels
      summary: '{n} items, total {total}. Confirm?', summaryOne: '1 item, total {total}. Confirm?',
      askQty: '{name} — how many?', askQtyStrip: '{name} — how many strips?', askQtyTab: '{name} — how many tablets?',
      chooseStrength: '{name} {list}?', or: ' or ',
      notFoundPick: 'Could not find ‘{name}’. One of these?', skip: 'Skip',
      learned: 'Remembered: {spoken} → {name}',
      noSpeech: 'Could not hear clearly, please say it again',
      micDenied: 'The microphone is blocked. Allow mic access from the icon in the address bar, then try again.',
      micError: 'Voice error: {code}', notUnderstood: 'Sorry, I did not understand. Say a medicine name.',
      removedLast: 'Removed the last item', savedSay: 'Bill saved. Total {total}',
      tapAgainReset: 'Tap again to reset', tablet: 'tablet',
      decrease: 'Less {name}', increase: 'More {name}', removeItem: 'Remove {name}',
      batch: 'Batch', exp: 'Exp', networkError: 'Cannot reach the server',
      // Step 4.5 — salt intelligence
      saltChoose: '{salt} — which brand?',
      saltSay: '{salt}: {n} brands. Cheapest is {name}, {price}. Which one?',
      cheapestTag: 'Cheapest',
      cheaperChip: 'Same salt, {saves} cheaper: {name}',
      cheaperChipUnit: 'Same salt, {saves} cheaper per tablet: {name}',
      switchBtn: 'Switch', swapped: 'Switched to {name}, saves {saves}',
      noCheaper: 'No cheaper medicine with the same salt',
      doseWarning: 'Caution: {salt} is in {n} medicines ({names})',
      // Step 4.6 — customers, repeat orders, shop questions
      customerLabel: 'Customer', customerPlaceholder: 'Name (optional)', clearCustomer: 'Remove customer name',
      customerSet: 'Bill for {name}',
      repeatSay: "{name}'s last bill: {list}. Total {total}. Confirm?",
      repeatOut: 'Not enough stock: {names}.', noLastBill: 'No earlier bill found for {name}',
      unitStrip1: 'strip', unitStripN: 'strips', unitTab1: 'tablet', unitTabN: 'tablets',
      stockLeft: '{name}: {n} {unit} left', stockMany: 'Stock: {list}', onlyLeft: 'Only {n} {unit} left',
      salesSay: "Today's sales {total}, {n} bills",
      lowTitle: 'Low stock', lowSay: 'Low stock: {list}', lowNone: 'Nothing is running low',
      expiryTitle: 'Expiring soon', expirySay: 'Expiring soon: {list}', expiryNone: 'Nothing expires in the next 90 days',
      close: 'Close'
    },
    hinglish: {
      speechLang: 'Awaaz',
      tabBill: 'Bill', tabStock: 'Stock', tabToday: 'Aaj',
      youSaid: 'Aapne kaha', heardEmpty: '…',
      billTitle: 'Bill', emptyBill: 'Mic dabakar order boliye',
      total: 'Kul', confirm: 'Bill confirm karein', cancel: 'Radd karein',
      savedTitle: 'Bill save ho gaya', billNo: 'Bill no.', whatsapp: 'WhatsApp par bhejein', newBill: 'Naya bill',
      typeLabel: 'Order type karein', typePlaceholder: 'Ya type karein: Dolo 650 do patta', add: 'Jodein',
      holdToSpeak: 'Bolne ke liye dabayein', listening: 'Sun raha hoon…',
      micUnsupported: 'Awaaz Chrome ya Edge mein localhost ya https par chalti hai. Aap type bhi kar sakte hain.',
      stockSearchLabel: 'Dawai khojein', stockSearch: 'Naam ya salt khojein',
      stockEmpty: 'Koi dawai nahi mili', stockHint: 'Khojne ke liye kam se kam 2 akshar likhein',
      inStock: 'stock mein', outOfStock: 'Stock khatam', lowStock: 'Stock kam',
      todayTitle: 'Aaj ki bikri', todayTotal: 'Kul bikri', todayCount: 'Bill', todayEmpty: 'Aaj abhi koi bill nahi',
      reset: 'Demo data reset karein', resetConfirm: 'Stock reset karke saare bill hata dein?', resetDone: 'Demo data reset ho gaya',
      choose: 'Kaun sa {name}?', notFound: '‘{name}’ nahi mila', howMany: '{name} kitne?',
      added: '{name} jod diya', removed: '{name} hata diya', billEmpty: 'Bill khaali hai',
      saved: 'Bill {no} save ho gaya', cancelled: 'Bill radd ho gaya', notEnough: 'Stock kam hai', error: 'Kuch gadbad ho gayi',
      pack: 'patta', tab: 'goli', rxNeeded: 'Parchi zaroori',
      summary: '{n} item, kul {total}. Confirm karein?', summaryOne: '1 item, kul {total}. Confirm karein?',
      askQty: '{name} — kitne?', askQtyStrip: '{name} — kitne patte?', askQtyTab: '{name} — kitni goli?',
      chooseStrength: '{name} {list}?', or: ' ya ',
      notFoundPick: '‘{name}’ nahi mila. Inme se koi?', skip: 'Chhodein',
      learned: 'Yaad rakh liya: {spoken} → {name}',
      noSpeech: 'Awaaz saaf nahi aayi, dobara boliye',
      micDenied: 'Mic band hai. Address bar ke icon se mic ki permission dein, phir dobara try karein.',
      micError: 'Awaaz mein dikkat: {code}', notUnderstood: 'Samajh nahi aaya. Dawai ka naam boliye.',
      removedLast: 'Last item hata diya', savedSay: 'Bill save ho gaya. Total {total}',
      tapAgainReset: 'Reset ke liye phir dabayein', tablet: 'goli',
      decrease: '{name} kam karein', increase: '{name} badhayein', removeItem: '{name} hatayein',
      batch: 'Batch', exp: 'Exp', networkError: 'Server se connect nahi ho pa raha',
      saltChoose: '{salt} — kaunsa brand?',
      saltSay: '{salt} ke {n} brand hain. Sabse sasta {name}, {price}. Kaunsa dena hai?',
      cheapestTag: 'Sabse sasta',
      cheaperChip: 'Same salt, {saves} sasta: {name}',
      cheaperChipUnit: 'Same salt, {saves}/goli sasta: {name}',
      switchBtn: 'Badlein', swapped: 'Badal diya: {name}, {saves} bachat',
      noCheaper: 'Isi salt ki koi sasti dawai nahi hai',
      doseWarning: 'Dhyan dein: {salt} {n} dawaiyon mein hai ({names})',
      customerLabel: 'Customer', customerPlaceholder: 'Naam (zaroori nahi)', clearCustomer: 'Customer ka naam hatayein',
      customerSet: '{name} ka bill',
      repeatSay: '{name} ka pichla bill: {list}. Kul {total}. Confirm karein?',
      repeatOut: '{names} ka stock kam hai.', noLastBill: '{name} ka koi pichla bill nahi mila',
      unitStrip1: 'patta', unitStripN: 'patte', unitTab1: 'goli', unitTabN: 'goli',
      stockLeft: '{name}: {n} {unit} bache hain', stockMany: 'Stock: {list}', onlyLeft: 'Sirf {n} {unit} bache hain',
      salesSay: 'Aaj ki sale {total}, {n} bill',
      lowTitle: 'Kam stock', lowSay: 'Kam stock: {list}', lowNone: 'Koi dawai kam nahi hai',
      expiryTitle: 'Jaldi expire', expirySay: 'Jaldi expire: {list}', expiryNone: 'Koi dawai jaldi expire nahi ho rahi',
      close: 'Band karein'
    },
    hi: {
      speechLang: 'आवाज़',
      tabBill: 'बिल', tabStock: 'स्टॉक', tabToday: 'आज',
      youSaid: 'आपने कहा', heardEmpty: '…',
      billTitle: 'बिल', emptyBill: 'माइक दबाकर ऑर्डर बोलिए',
      total: 'कुल', confirm: 'बिल कन्फर्म करें', cancel: 'रद्द करें',
      savedTitle: 'बिल सेव हो गया', billNo: 'बिल नं.', whatsapp: 'WhatsApp पर भेजें', newBill: 'नया बिल',
      typeLabel: 'ऑर्डर टाइप करें', typePlaceholder: 'या टाइप करें: Dolo 650 do patta', add: 'जोड़ें',
      holdToSpeak: 'बोलने के लिए दबाकर रखें', listening: 'सुन रहा हूँ…',
      micUnsupported: 'आवाज़ Chrome या Edge में localhost या https पर चलती है। आप टाइप भी कर सकते हैं।',
      stockSearchLabel: 'दवाई खोजें', stockSearch: 'नाम या सॉल्ट खोजें',
      stockEmpty: 'कोई दवाई नहीं मिली', stockHint: 'खोजने के लिए कम से कम 2 अक्षर लिखें',
      inStock: 'स्टॉक में', outOfStock: 'स्टॉक खत्म', lowStock: 'स्टॉक कम',
      todayTitle: 'आज की बिक्री', todayTotal: 'कुल बिक्री', todayCount: 'बिल', todayEmpty: 'आज अभी कोई बिल नहीं',
      reset: 'डेमो डेटा रीसेट करें', resetConfirm: 'स्टॉक रीसेट करके सारे बिल हटा दें?', resetDone: 'डेमो डेटा रीसेट हो गया',
      choose: 'कौन सा {name}?', notFound: '‘{name}’ नहीं मिला', howMany: '{name} कितने?',
      added: '{name} जोड़ दिया', removed: '{name} हटा दिया', billEmpty: 'बिल खाली है',
      saved: 'बिल {no} सेव हो गया', cancelled: 'बिल रद्द हो गया', notEnough: 'स्टॉक कम है', error: 'कुछ गड़बड़ हो गई',
      pack: 'पत्ता', tab: 'गोली', rxNeeded: 'पर्ची ज़रूरी',
      summary: '{n} आइटम, कुल {total}। कन्फर्म करें?', summaryOne: '1 आइटम, कुल {total}। कन्फर्म करें?',
      askQty: '{name} — कितने?', askQtyStrip: '{name} — कितने पत्ते?', askQtyTab: '{name} — कितनी गोली?',
      chooseStrength: '{name} {list}?', or: ' या ',
      notFoundPick: '‘{name}’ नहीं मिला। इनमें से कोई?', skip: 'छोड़ें',
      learned: 'याद रख लिया: {spoken} → {name}',
      noSpeech: 'आवाज़ साफ़ नहीं आई, दोबारा बोलिए',
      micDenied: 'माइक बंद है। एड्रेस बार के आइकन से माइक की अनुमति दें, फिर दोबारा कोशिश करें।',
      micError: 'आवाज़ में दिक्कत: {code}', notUnderstood: 'समझ नहीं आया। दवाई का नाम बोलिए।',
      removedLast: 'आखिरी आइटम हटा दिया', savedSay: 'बिल सेव हो गया। कुल {total}',
      tapAgainReset: 'रीसेट के लिए फिर दबाएँ', tablet: 'गोली',
      decrease: '{name} कम करें', increase: '{name} बढ़ाएँ', removeItem: '{name} हटाएँ',
      batch: 'बैच', exp: 'एक्सपायरी', networkError: 'सर्वर से कनेक्ट नहीं हो पा रहा',
      saltChoose: '{salt} — कौन सा ब्रांड?',
      saltSay: '{salt} के {n} ब्रांड हैं। सबसे सस्ता {name}, {price}। कौन सा देना है?',
      cheapestTag: 'सबसे सस्ता',
      cheaperChip: 'वही सॉल्ट, {saves} सस्ता: {name}',
      cheaperChipUnit: 'वही सॉल्ट, {saves}/गोली सस्ता: {name}',
      switchBtn: 'बदलें', swapped: 'बदल दिया: {name}, {saves} बचत',
      noCheaper: 'इसी सॉल्ट की कोई सस्ती दवाई नहीं है',
      doseWarning: 'ध्यान दें: {salt} {n} दवाइयों में है ({names})',
      customerLabel: 'ग्राहक', customerPlaceholder: 'नाम (ज़रूरी नहीं)', clearCustomer: 'ग्राहक का नाम हटाएँ',
      customerSet: '{name} का बिल',
      repeatSay: '{name} का पिछला बिल: {list}। कुल {total}। कन्फर्म करें?',
      repeatOut: '{names} का स्टॉक कम है।', noLastBill: '{name} का कोई पिछला बिल नहीं मिला',
      unitStrip1: 'पत्ता', unitStripN: 'पत्ते', unitTab1: 'गोली', unitTabN: 'गोली',
      stockLeft: '{name}: {n} {unit} बचे हैं', stockMany: 'स्टॉक: {list}', onlyLeft: 'सिर्फ़ {n} {unit} बचे हैं',
      salesSay: 'आज की बिक्री {total}, {n} बिल',
      lowTitle: 'कम स्टॉक', lowSay: 'कम स्टॉक: {list}', lowNone: 'कोई दवाई कम नहीं है',
      expiryTitle: 'जल्दी एक्सपायर', expirySay: 'जल्दी एक्सपायर: {list}', expiryNone: 'कोई दवाई जल्दी एक्सपायर नहीं हो रही',
      close: 'बंद करें'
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
