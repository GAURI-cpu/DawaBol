/*
 * counter.js — the "Kitna hua?" counter: when a quick sale is saved by itself, rounding, and the total
 * said as Hindi / Hinglish words ("₹267" -> "दो सौ सड़सठ").
 *
 * A quick sale is saved (type "quick", cash, no customer bill) when the chemist:
 *   - starts a new order 6 s or more after the total was shown (anything that is not "aur …" / a removal),
 *   - says "agla" / "next" / "ho gaya" or taps "Agla customer",
 *   - does nothing for N seconds after the last change (setting, default 60 s).
 * Never while a question is open ("Azithral 250 ya 500?") — after N seconds it saves without that item —
 * and never with an expired-only item on it. Each sale is saved exactly once.
 *
 * Works in the browser (window.PharmiCounter) and in Node (require('./public/counter.js')) for tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.PharmiCounter = api;
  else if (root) root.PharmiCounter = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULTS = { idleMs: 60000, newOrderMs: 6000, pendingMs: 60000 };

  // env: { now, setTimeout, clearTimeout, settings(), status() -> { lines, pending, expired },
  //        save({ skipPending, reason }) -> Promise<boolean>, onBlocked(reason) }
  function createAutoSave(env) {
    const now = env.now || (() => Date.now());
    const setT = env.setTimeout || ((f, ms) => setTimeout(f, ms));
    const clearT = env.clearTimeout || (id => clearTimeout(id));
    const opts = () => Object.assign({}, DEFAULTS, env.settings ? env.settings() : {});
    let totalAt = null;        // when the total was last shown / spoken
    let pendingSince = null;   // when the first open question was asked
    let timer = null;
    let saving = null;         // the save in progress (so two triggers never save twice)

    function arm(ms) {
      clearT(timer);
      timer = setT(() => { timer = null; trySave('idle'); }, ms);
    }

    // Save if allowed. Resolves to true when a sale was saved by this call.
    function trySave(reason) {
      if (saving) return saving.then(() => false);
      const st = env.status();
      if (!st.lines) return Promise.resolve(false);
      if (st.expired) { if (env.onBlocked) env.onBlocked('expired'); return Promise.resolve(false); }
      let skipPending = false;
      if (st.pending) {
        const waited = pendingSince === null ? 0 : now() - pendingSince;
        if (reason === 'idle' && waited >= opts().pendingMs) skipPending = true;     // give up on the question
        else {
          if (env.onBlocked) env.onBlocked('pending');
          if (reason === 'idle' && pendingSince !== null) arm(Math.max(0, opts().pendingMs - waited));
          return Promise.resolve(false);
        }
      }
      clearT(timer);
      timer = null;
      saving = Promise.resolve(env.save({ skipPending, reason })).then(ok => {
        saving = null;
        if (ok) { totalAt = null; pendingSince = null; }
        return !!ok;
      }, err => { saving = null; throw err; });
      return saving;
    }

    return {
      // The lines changed: the inactivity clock starts again.
      changed() { arm(opts().idleMs); },
      // The total was shown / spoken.
      totalShown() { totalAt = now(); },
      // A question opened (the first one starts the 60 s clock) / all questions are answered.
      questionAsked() { if (pendingSince === null) pendingSince = now(); },
      questionsCleared() { pendingSince = null; },
      // A new utterance is about to be handled. isAddition: "aur …", a removal or a correction.
      // A new order 6 s or more after the total: the current sale is saved first. Resolves to true if it saved.
      beforeOrder(isAddition) {
        if (isAddition || totalAt === null || now() - totalAt < opts().newOrderMs) return Promise.resolve(false);
        return trySave('newOrder');
      },
      // "Agla" / "next" / "ho gaya" / the "Agla customer" button.
      next() { return trySave('next'); },
      // Forget everything (new bill, undo).
      reset() { clearT(timer); timer = null; totalAt = null; pendingSince = null; },
      isSaving: () => !!saving
    };
  }

  // Round a total: "none" (paise kept), "1" (nearest rupee), "5", "10".
  function roundTotal(amount, mode) {
    const n = Number(amount) || 0;
    if (mode === 'none') return Math.round(n * 100) / 100;
    const step = mode === '5' ? 5 : mode === '10' ? 10 : 1;
    return Math.round(n / step) * step;
  }

  // 1..99 in Hindi (Devanagari) and Hinglish. Hindi numbers below 100 are each their own word.
  const HI = ('एक दो तीन चार पाँच छह सात आठ नौ दस ग्यारह बारह तेरह चौदह पंद्रह सोलह सत्रह अठारह उन्नीस बीस ' +
    'इक्कीस बाईस तेईस चौबीस पच्चीस छब्बीस सत्ताईस अट्ठाईस उनतीस तीस इकतीस बत्तीस तैंतीस चौंतीस पैंतीस छत्तीस सैंतीस अड़तीस उनतालीस चालीस ' +
    'इकतालीस बयालीस तैंतालीस चवालीस पैंतालीस छियालीस सैंतालीस अड़तालीस उनचास पचास इक्यावन बावन तिरपन चौवन पचपन छप्पन सत्तावन अट्ठावन उनसठ साठ ' +
    'इकसठ बासठ तिरसठ चौंसठ पैंसठ छियासठ सड़सठ अड़सठ उनहत्तर सत्तर इकहत्तर बहत्तर तिहत्तर चौहत्तर पचहत्तर छिहत्तर सतहत्तर अठहत्तर उन्यासी अस्सी ' +
    'इक्यासी बयासी तिरासी चौरासी पचासी छियासी सत्तासी अट्ठासी नवासी नब्बे इक्यानवे बानवे तिरानवे चौरानवे पचानवे छियानवे सत्तानवे अट्ठानवे निन्यानवे').split(' ');
  const HL = ('ek do teen chaar paanch chhah saat aath nau das gyarah barah terah chaudah pandrah solah satrah atharah unnees bees ' +
    'ikkees baees teis chaubees pachchees chhabbees sattaees atthaees untees tees ikattees battees taintees chauntees paintees chhattees saintees adtees untaalees chaalees ' +
    'iktaalees bayaalees taintaalees chavaalees paintaalees chhiyaalees saintaalees adtaalees unchaas pachaas ikyaavan baavan tirpan chauvan pachpan chhappan sattaavan atthaavan unsath saath ' +
    'iksath baasath tirsath chausath painsath chhiyaasath sadsath adsath unhattar sattar ikhattar bahattar tihattar chauhattar pachhattar chhihattar sathattar athhattar unaasi assi ' +
    'ikyaasi bayaasi tiraasi chauraasi pachaasi chhiyaasi sattaasi atthaasi navaasi nabbe ikyaanave baanave tiraanave chauraanave pachaanave chhiyaanave sattaanave atthaanave ninyaanave').split(' ');
  const BIG = { hi: { sau: 'सौ', hazaar: 'हज़ार', lakh: 'लाख', zero: 'शून्य' }, hinglish: { sau: 'sau', hazaar: 'hazaar', lakh: 'laakh', zero: 'shunya' } };

  // 267 -> "दो सौ सड़सठ" (hi) / "do sau sadsath" (hinglish) / "267" (en). Whole rupees; up to 99,99,999.
  function numberWords(value, lang) {
    let n = Math.round(Math.abs(Number(value) || 0));
    if (lang !== 'hi' && lang !== 'hinglish') return String(n);
    const words = lang === 'hi' ? HI : HL, big = BIG[lang];
    if (!n) return big.zero;
    const out = [];
    const lakh = Math.floor(n / 100000); n %= 100000;
    const hazaar = Math.floor(n / 1000); n %= 1000;
    const sau = Math.floor(n / 100); n %= 100;
    if (lakh) out.push(words[lakh - 1] || String(lakh), big.lakh);
    if (hazaar) out.push(words[hazaar - 1], big.hazaar);
    if (sau) out.push(words[sau - 1], big.sau);
    if (n) out.push(words[n - 1]);
    return out.join(' ');
  }

  return { createAutoSave, roundTotal, numberWords, DEFAULTS };
});
