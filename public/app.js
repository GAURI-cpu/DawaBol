/*
 * app.js — Pharmi voice billing logic (Step 4).
 *
 * Needs (loaded before this file): parser.js -> window.PharmiParser, ui.js -> window.PharmiUI.
 * Plain browser JavaScript, no libraries. All text goes in with textContent (never innerHTML).
 *
 * The single entry point is handleText(text): the mic and the typing box both call it,
 * so speaking and typing behave exactly the same.
 * For testing: window.PharmiApp = { handleText, getBill }.
 */
(function () {
  'use strict';

  const P = window.PharmiParser;
  const UI = window.PharmiUI || { t: k => k, showToast: () => {}, setView: () => {}, getLang: () => 'en' };
  const t = (key, vars) => UI.t(key, vars);
  const $ = id => document.getElementById(id);

  // The API lives on the same server. PHARMI_API_BASE lets a test run this file against another host.
  const API = window.PHARMI_API_BASE || '';

  /* ================================================================ *
   * State
   * ================================================================ */

  const state = {
    lines: [],          // [{ key, item, qty, unit }]   unit = "pack" | "tab"
    questions: [],      // [{ id, type: "choose"|"qty"|"notfound", ... }] — the first one is asked
    saved: null,        // the last saved bill (from the server), while the "saved" card is shown
    listening: false,
    recognition: null,
    nextKey: 1,
    discount: null,            // { type: "percent"|"flat", value } or null
    paymentMode: 'cash',       // cash | upi | card | udhaar
    doctor: '',                // "Dr. Mehta"
    askedDoctor: false,        // the Rx doctor question is asked only once per bill
    settings: { defaultGstRate: 5, paper: 'A5' },   // shop details (loaded from the server)
    stockIn: [],               // purchase lines waiting for confirm: [{ key, item, qty, unit, batch, expiry, price }]
    newItem: null,             // new-medicine card values (or null)
    focus: 'bill',             // what the chemist worked on last: "bill" or "stockin" (for replies and "haan")
    customer: '',              // optional customer name for this bill ("Sharma ji")
    info: null,                // answer panel for shop questions: { title, rows: [text] }
    warnings: [],              // double-dose warnings from /api/check
    spokenWarnings: new Set(), // ingredients already warned about out loud (once per bill)
    lastCheckKey: '',          // ids last sent to /api/check
    step: 'bill',              // "bill" (lines + total + Next) or "checkout" (payment, customer, tax, Save)
    view: 'bill',              // the open tab: bill | stock | today | sheet
    check: null,               // parchi check in progress: { reading, rows }
    sheet: null,               // the voice sheet (Sheet tab)
    sheetConfirmNew: false,    // "naya sheet" waits for a yes
    sheetQuestions: [],        // "which Telma?" for sheet rows (kept apart from the bill's questions)
    convertFrom: null,         // "Bill do": the quick sale (bill number) being turned into a customer bill
    afterSave: null,           // "print karo" / "WhatsApp bhejo" said before saving: done right after the save
    lastQuick: null,           // the quick sale saved last: { bill, at } ("undo" within 10 s, "bill banao")
    queue: Promise.resolve()   // makes sure one utterance is finished before the next starts
  };

  // Screen-only state (what is unfolded): one bill row, one cheaper card, the dose warning, tax details.
  let expandedKey = null;
  let cheaperKey = null;
  let warnOpen = false;
  let taxOpen = false;

  /* ================================================================ *
   * Small helpers
   * ================================================================ */

  const round2 = n => Math.round(n * 100) / 100;

  // Money as "₹1,234.50" in Indian formatting.
  const moneyFormat = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 });
  function money(n) { return moneyFormat.format(round2(Number(n) || 0)); }

  // Quantities: "2", "0.5" — no long decimals.
  function formatQty(n) { return String(round2(n)); }

  // Short name used in questions: "Dolo 650", "Pan-D".
  function shortName(item) {
    return [item.brand, item.strength].filter(Boolean).join(' ') || item.name || item.id;
  }

  // Full name used on the bill: "Dolo 650 Tablet" (falls back to the short name).
  function displayName(item) { return item.name || shortName(item); }

  // Pack description: "strip of 15", "bottle".
  function packLabel(item) {
    return item.packSize > 1 ? `${item.pack} of ${item.packSize}` : (item.pack || t('pack'));
  }

  // Line amount: packs × price, or tablets ÷ pack size × price.
  function lineAmount(line) {
    const packs = line.unit === 'tab' ? line.qty / (line.item.packSize || 1) : line.qty;
    return round2(packs * line.item.price);
  }

  // GST % of an item: its own rate, else the shop's default.
  function gstRateOf(item) {
    if (item.gstRate !== null && item.gstRate !== undefined && item.gstRate !== '') return Number(item.gstRate);
    const d = Number(state.settings.defaultGstRate);
    return Number.isFinite(d) ? d : 5;
  }

  // Subtotal, discount, taxable value, CGST, SGST, round off and total for the current bill.
  // MRP already includes GST. Worked in paise so the parts add up; the server does the same sum.
  function computeTotals() {
    const amounts = state.lines.map(l => Math.round(lineAmount(l) * 100));
    const subtotal = amounts.reduce((a, b) => a + b, 0);
    let off = 0;
    if (state.discount) off = state.discount.type === 'percent' ? Math.round(subtotal * state.discount.value / 100) : Math.round(state.discount.value * 100);
    off = Math.min(off, subtotal);
    let given = 0, taxable = 0, cgst = 0, sgst = 0;
    amounts.forEach((amt, i) => {
      const share = i === amounts.length - 1 ? off - given : (subtotal ? Math.round(off * amt / subtotal) : 0);
      given += share;
      const net = amt - share;
      const tx = Math.round(net / (1 + gstRateOf(state.lines[i].item) / 100));
      const c = Math.round((net - tx) / 2);
      taxable += tx; cgst += c; sgst += net - tx - c;
    });
    const net = subtotal - off;
    const total = Math.round(net / 100) * 100;
    return { subtotal: subtotal / 100, discountAmount: off / 100, taxable: taxable / 100, cgst: cgst / 100, sgst: sgst / 100,
      roundOff: (total - net) / 100, total: total / 100 };
  }

  function billTotal() { return computeTotals().total; }

  // Create an element with an optional class and text.
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  // Create a button that runs `onClick` in the same queue as spoken input.
  function button(className, text, onClick) {
    const b = el('button', className, text);
    b.type = 'button';
    if (onClick) b.addEventListener('click', () => enqueue(onClick));
    return b;
  }

  // Remove all children of an element.
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }

  // Run tasks one after another so two utterances (or a tap and an utterance) never overlap.
  function enqueue(task) {
    const run = state.queue.then(task).catch(err => {
      console.error(err);
      UI.showToast(t('error'), 'error');
    });
    state.queue = run;
    return run;
  }

  // Call the server. Always resolves to { status, data }; status 0 means the network failed.
  async function api(path, options) {
    const opts = { method: (options && options.method) || 'GET', headers: {} };
    if (options && options.body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(options.body);
    } else if (options && options.text !== undefined) {
      opts.headers['Content-Type'] = 'text/csv; charset=utf-8';
      opts.body = options.text;
    }
    let res;
    try { res = await fetch(API + path, opts); }
    catch (e) { return { status: 0, data: { error: t('networkError') } }; }
    let data = {};
    try { data = await res.json(); } catch (e) { /* empty or non-JSON body */ }
    if (!data || typeof data !== 'object') data = {};
    // Only short, readable messages reach the screen: server faults and odd bodies become t('error').
    if (res.status >= 500 || (data.error !== undefined && typeof data.error !== 'string')) data.error = t('error');
    else if (res.status >= 400 && !data.error) data.error = t('error');
    return { status: res.status, data };
  }

  /* ================================================================ *
   * Speaking (speechSynthesis)
   * ================================================================ */

  let ttsVoice = null;

  // Prefer a Hindi (India) voice, then English (India), else the browser default.
  function pickVoice() {
    if (!window.speechSynthesis) return;
    const voices = window.speechSynthesis.getVoices() || [];
    const byLang = code => voices.find(v => (v.lang || '').replace('_', '-').toLowerCase() === code);
    ttsVoice = byLang('hi-in') || voices.find(v => /^hi/i.test(v.lang || '')) || byLang('en-in') || null;
  }
  if (window.speechSynthesis) {
    pickVoice();
    if (typeof window.speechSynthesis.addEventListener === 'function') {
      window.speechSynthesis.addEventListener('voiceschanged', pickVoice);
    }
  }

  // Every spoken reply goes through one speaker (voice.js) with three modes: Normal speaks everything,
  // Discreet keeps sensitive replies on screen only (with a beep), Silent speaks nothing.
  const voiceOut = (window.PharmiVoice ? window.PharmiVoice : {
    createVoice: () => ({ speak: () => ({}), beep: () => false, setMode: m => m, getMode: () => 'normal', setBeep: b => b, getBeep: () => true })
  }).createVoice({
    synth: window.speechSynthesis || null,
    Utterance: window.SpeechSynthesisUtterance || null,
    AudioContext: window.AudioContext || window.webkitAudioContext || null,
    vibrate: navigator && typeof navigator.vibrate === 'function' ? ms => navigator.vibrate(ms) : null,
    storage: (() => { try { return window.localStorage; } catch (e) { return null; } })(),
    onSensitive: text => UI.showToast(text, 'private'),
    isListening: () => state.listening,
    // "₹267.54" is read better as "267.54 rupaye".
    prepare: text => text.replace(/₹\s?([\d,]+(\.\d+)?)/g, (m, n) => n.replace(/,/g, '') + (UI.getLang() === 'en' ? ' rupees' : ' rupaye')),
    configure: u => { if (ttsVoice) { u.voice = ttsVoice; u.lang = ttsVoice.lang; } else u.lang = 'hi-IN'; u.rate = 1.0; }
  });

  // A reply part that must not be spoken in Discreet mode (expiry, udhaar, stock counts, same-salt
  // suggestions, sales, rates, double-dose warnings, customer and doctor names).
  const secret = text => ({ text, sensitive: true });

  // Show a reply in the caption above the mic and speak it (quiet = show only).
  // input: text, or a list of parts ("text" or { text, sensitive }). sensitive: the whole text is sensitive.
  function say(input, quiet, sensitive) {
    const parts = (Array.isArray(input) ? input : [{ text: input, sensitive: !!sensitive }])
      .map(x => (typeof x === 'string' ? { text: x } : x)).filter(x => x && x.text);
    $('reply').textContent = parts.map(x => x.text).join(' ');
    showCaption();
    if (!quiet && parts.length) voiceOut.speak(parts);
  }

  // Show what was heard (live or final) in the caption above the mic.
  function showHeard(text) {
    const heard = $('heard');
    heard.textContent = text || '…';
    heard.dataset.filled = text ? '1' : '';
    heard.title = text || '';          // the caption shows 2 lines at most; the full text is in the tooltip
    showCaption();
  }

  // The caption bubble: visible while there is something to show, fades 6 s after the last change
  // (it stays while the mic is listening).
  let captionTimer = null;
  function showCaption() {
    const cap = $('caption');
    if (!cap || !cap.classList) return;
    clearTimeout(captionTimer);
    const hasText = $('heard').dataset.filled === '1' || !!$('reply').textContent;
    if (!hasText) { cap.classList.remove('show'); cap.hidden = true; return; }
    cap.hidden = false;
    void cap.offsetWidth;                // start the fade-in from the hidden state
    cap.classList.add('show');
    if (!state.listening) captionTimer = setTimeout(hideCaption, 6000);
  }
  function hideCaption() {
    const cap = $('caption');
    if (!cap || !cap.classList) return;
    cap.classList.remove('show');
    captionTimer = setTimeout(() => { if (!cap.classList.contains('show')) cap.hidden = true; }, 300);
  }

  /* ================================================================ *
   * Bill lines
   * ================================================================ */

  // Add an item to the bill; if the same item with the same unit is there, add to its quantity.
  function addLine(item, qty, unit) {
    const existing = state.lines.find(l => l.item.id === item.id && l.unit === unit);
    if (existing) { existing.qty = round2(existing.qty + qty); return existing; }
    const line = { key: state.nextKey++, item, qty, unit };
    state.lines.push(line);
    return line;
  }

  // Add the item a spoken segment asked for. If no quantity was said, add 1 (or keep the
  // existing line as it is) and ask "kitne patte?".  `first` puts that question at the front.
  function addFromSegment(item, segment, first) {
    const unit = segment.unit || 'pack';
    if (!segment.qtyMissing) {
      const added = addLine(item, segment.qty, unit);
      if (segment.dosage) added.dosage = segment.dosage;
      return added;
    }
    const existing = state.lines.find(l => l.item.id === item.id && l.unit === unit);
    const line = existing || addLine(item, 1, unit);
    if (segment.dosage) line.dosage = segment.dosage;
    askQty(line, first);
    return line;
  }

  // Set a line's quantity (removes the line at 0) and drop its pending quantity question.
  function setQty(line, qty) {
    if (!(qty > 0)) return removeLine(line.key);
    line.qty = round2(qty);
    state.questions = state.questions.filter(q => !(q.type === 'qty' && q.lineKey === line.key));
  }

  // Remove a line and any question about it.
  function removeLine(key) {
    state.lines = state.lines.filter(l => l.key !== key);
    state.stockIn = state.stockIn.filter(l => l.key !== key);
    state.questions = state.questions.filter(q => !(q.type === 'qty' && q.lineKey === key));
  }

  // A line by key, on the bill or on the stock-in card.
  function findLine(key) {
    return state.lines.find(l => l.key === key) || state.stockIn.find(l => l.key === key);
  }

  // Start a fresh, empty bill (used by Cancel, New bill and "naya bill").
  function resetBill() {
    state.lines = [];
    state.questions = [];
    state.saved = null;
    state.info = null;
    state.discount = null;
    state.paymentMode = 'cash';
    state.askedDoctor = false;
    setDoctor('');
    setCustomer('');
    clearInsights();
    state.step = 'bill';
    state.convertFrom = null;
    expandedKey = cheaperKey = doseEditKey = null;
    warnOpen = false;
    if (autoSave) autoSave.reset();
    render();
  }

  // Step 1 -> 2: "Next" opens Checkout (pending questions are asked first).
  function goCheckout() {
    if (!state.lines.length) { render(); return say(t('billEmpty')); }
    if (state.questions.length) { render(); return say(spokenPrompt(state.questions[0])); }
    state.step = 'checkout';
    expandedKey = cheaperKey = doseEditKey = null;
    render();
    const main = $('main');
    if (main) main.scrollTop = 0;
  }

  // Step 2 -> 1: "‹ Bill"
  function goBill() {
    state.step = 'bill';
    render();
  }

  // Show the right step: Bill, Checkout, or the "saved" card.
  function renderSteps() {
    if (!state.lines.length && state.step === 'checkout') state.step = 'bill';
    const saved = !!state.saved;
    const counter = counterActive();
    $('counter-card').hidden = saved || !counter;
    $('bill-card').hidden = saved || state.step !== 'bill' || counter;
    $('checkout').hidden = saved || state.step !== 'checkout';
    $('saved').hidden = !saved;
    const view = $('view-bill');
    if (view && view.dataset) view.dataset.step = saved ? 'saved' : state.step;
  }

  /* ================================================================ *
   * Questions
   * ================================================================ */

  let nextQuestionId = 1;

  // Ask how many of a line (unless already asked).
  function askQty(line, first) {
    if (state.questions.some(q => q.type === 'qty' && q.lineKey === line.key)) return;
    const q = { id: nextQuestionId++, type: 'qty', lineKey: line.key };
    if (first) state.questions.unshift(q); else state.questions.push(q);
  }

  // The text of a question, built in the current UI language.
  function promptFor(q) {
    if (q.type === 'qty') {
      const line = findLine(q.lineKey);
      if (!line) return '';
      const name = shortName(line.item);
      if (line.unit === 'tab') return t('askQtyTab', { name });
      if (line.item.pack === 'strip') return t('askQtyStrip', { name });
      return t('askQty', { name });
    }
    if (q.company) return t(q.company.bare ? 'companyAsk' : 'companyStock', { name: q.company.name, n: q.company.inStock });
    if (q.salt) return t('saltChoose', { salt: q.salt.label });
    if (q.type === 'choose') {
      // "Azithral 250 or 500?" when the options differ only by strength; else "Which Azithral?".
      const brand = q.options[0].brand;
      const sameBrand = q.options.every(o => (o.brand || '').toLowerCase() === (brand || '').toLowerCase());
      const strengths = q.options.map(o => o.strength);
      const distinct = strengths.every(Boolean) && new Set(strengths).size === strengths.length;
      if (sameBrand && distinct) return t('chooseStrength', { name: brand, list: strengths.join(t('or')) });
      return t('choose', { name: brand });
    }
    if (q.type === 'doctor') return t('askDoctor');
    if (q.type === 'customer') return t('askCustomer');
    return t('notFoundPick', { name: q.segment.spokenName });
  }

  // Remove one question.
  function dropQuestion(q) {
    state.questions = state.questions.filter(x => x.id !== q.id);
    state.sheetQuestions = state.sheetQuestions.filter(x => x.id !== q.id);
  }

  // The chemist chose an option (by voice or by tapping): add it and learn the spoken name.
  async function chooseOption(q, item) {
    dropQuestion(q);
    if (q.target === 'stockin') return addStockInLine(item, q.segment, true);
    if (q.target === 'check') { await resolveCheckRow(q.rowKey, item.id); await learnAlias(q.segment, item); return checkReply(); }
    if (q.target === 'sheet') { await chooseSheetItem(q.rowKey, item); await learnAlias(q.segment, item); return 'done'; }
    if (q.target === 'batch') { await answerBatch({ id: item.id }); return 'done'; }
    addFromSegment(item, q.segment, true);
    if (!q.salt && !q.company) await learnAlias(q.segment, item);   // a salt or company is not a nickname for one brand
  }

  // Remember "ajithral" -> Azithral 500 on the server, when the spoken name was not the brand itself.
  async function learnAlias(segment, item) {
    const spoken = segment && segment.spokenName;
    if (!spoken || P.normalize(spoken) === P.normalize(item.brand || '')) return;
    const res = await api('/api/aliases', { method: 'POST', body: { spoken, strength: segment.strength || '', id: item.id } });
    if (res.status === 201) UI.showToast(t('learned', { spoken, name: shortName(item) }), 'ok');
  }

  // Try to answer the first pending question with what was said. Returns true if it was answered.
  async function answerQuestion(q, text) {
    if (q.type === 'qty') {
      // "Pan D ek strip" is a new order, not an answer, even though it contains "ek".
      if (P.parse(text).some(s => s.spokenName)) return false;
      const n = P.readNumber(text);
      const line = findLine(q.lineKey);
      if (!(n > 0) || !line) return false;
      // "5 goli" also changes the unit to tablets; "2 patte" changes it back to packs.
      const said = P.readSegment(text);
      if (said.unit === 'tab') line.unit = 'tab';
      else if (line.unit === 'tab' && /patt|pata|strip|pack|box|dabb|dibb|bot|tube|sachet/.test(P.normalize(text))) line.unit = 'pack';
      setQty(line, n);
      return true;
    }
    if (q.type === 'doctor' || q.type === 'customer') return answerPersonQuestion(q, text);
    // choose / notfound
    if (/^(skip|chhodo|chodo|chhodein|chhodiye|rehne do|jane do)$/.test(P.normalize(text))) {
      if (q.target === 'check' || q.target === 'sheet') { await skipQuestion(q); return 'done'; }
      dropQuestion(q);
      return true;
    }
    const wantsCheapest = /\b(sasta|sasti|saste|cheap|cheaper|cheapest)\b/.test(P.normalize(text));
    const pick = wantsCheapest ? cheapestOf(q.options) : P.pickOption(text, q.options);
    if (!pick) return false;
    const done = await chooseOption(q, pick);
    return done === 'done' ? 'done' : true;
  }

  /* ================================================================ *
   * Matching spoken medicines
   * ================================================================ */

  // Ask the server for the best matches for one spoken medicine. Returns the list, or null on error.
  async function fetchMatch(segment) {
    const qs = 'q=' + encodeURIComponent(segment.spokenName) + '&strength=' + encodeURIComponent(segment.strength || '');
    const res = await api('/api/match?' + qs);
    if (res.status !== 200) { UI.showToast(res.data.error || t('error'), 'error'); return null; }
    return res.data.results || [];
  }

  // Use the match result for one segment: add a line, or ask a question.
  // A spoken name that sounds more like an ingredient than any brand ("paracetamol 650")
  // becomes a salt request: "Paracetamol 650 — kaunsa brand?".
  async function applyMatch(segment, candidates, saltNames) {
    const top = candidates && candidates[0];
    if (!(top && top.learned)) {
      const salt = P.matchSaltName(segment.spokenName, saltNames);
      const brandScore = top ? P.similarity(P.phon(segment.spokenName), P.phon(top.item.brand)) : 0;
      if (salt && salt.score >= 0.8 && salt.score >= brandScore) return askSalt(segment, salt.name);
    }
    if (!candidates) return;
    let d = P.decide(candidates, segment);

    // A tie where exactly one option is already on this bill: the chemist means that one.
    if (d.status === 'choose') {
      const onBill = d.options.filter(o => state.lines.some(l => l.item.id === o.id));
      if (onBill.length === 1) d = { status: 'ok', item: onBill[0] };
    }

    if (d.status === 'ok') {
      addFromSegment(d.item, segment, false);
    } else if (d.status === 'choose') {
      state.questions.push({ id: nextQuestionId++, type: 'choose', segment, options: d.options });
    } else {
      UI.showToast(t('notFound', { name: segment.spokenName }), 'warn');
      if (d.options && d.options.length) {
        state.questions.push({ id: nextQuestionId++, type: 'notfound', segment, options: d.options.slice(0, 3) });
      }
    }
  }

  // Match every spoken medicine at once, then add them in the order they were said.
  async function addSegments(segments) {
    state.focus = 'bill';
    state.step = 'bill';          // new medicines: show them on the Bill step
    const [results, saltNames] = await Promise.all([
      Promise.all(segments.map(sg => (sg.spokenName ? fetchMatch(sg) : null))), loadSaltNames()]);
    for (let i = 0; i < segments.length; i++) {
      const sg = segments[i];
      // "Cipla wala" with no medicine name: offer that company's medicines instead of "Could not find".
      if (!sg.spokenName) { if (sg.company) await companyQuestion(sg.company, sg.maker, true); continue; }
      await applyMatch(sg, results[i], saltNames);
    }
  }

  /* ================================================================ *
   * Salt intelligence
   * ================================================================ */

  let saltNamesPromise = null;

  // The list of ingredient names, fetched once and kept for this browser session.
  function loadSaltNames() {
    if (saltNamesPromise) return saltNamesPromise;
    saltNamesPromise = (async () => {
      try {
        const cached = JSON.parse(window.sessionStorage.getItem('pharmi_saltNames') || 'null');
        if (Array.isArray(cached) && cached.length) return cached;
      } catch (e) { /* storage blocked */ }
      const res = await api('/api/salts/names');
      const names = res.status === 200 && Array.isArray(res.data.names) ? res.data.names : [];
      if (names.length) {
        try { window.sessionStorage.setItem('pharmi_saltNames', JSON.stringify(names)); } catch (e) { /* ignore */ }
      } else {
        saltNamesPromise = null;   // try again next time
      }
      return names;
    })();
    return saltNamesPromise;
  }

  // "paracetamol" -> "Paracetamol"
  function titleCase(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }

  // The cheapest option that is in stock (or the cheapest overall if none are).
  function cheapestOf(options) {
    const inStock = options.filter(o => o.stock > 0);
    return (inStock.length ? inStock : options).reduce((a, b) => (b.price < a.price ? b : a));
  }

  // Ask which brand, for a salt request like "Paracetamol 650".
  // "Azithromycin 500 Cipla wala": only that company's brands (all brands if it has none).
  async function askSalt(segment, ingredient) {
    const strength = segment.strength || '';
    let label = titleCase(ingredient) + (strength ? ' ' + strength : '');
    const query = '/api/salt?q=' + encodeURIComponent(ingredient) + '&strength=' + encodeURIComponent(strength);
    let res = null;
    if (segment.maker) {
      res = await api(query + '&maker=' + encodeURIComponent(segment.maker));
      const mine = res.status === 200 ? res.data.items || [] : [];
      if (mine.length === 1) { addFromSegment(mine[0], segment, false); return; }   // just one: no need to ask
      if (mine.length) label += ' · ' + segment.company;
      else { UI.showToast(t('companyBrandNone', { company: segment.company, salt: label }), 'warn'); res = null; }
    }
    if (!res) res = await api(query);
    const items = res.status === 200 ? res.data.items || [] : [];
    if (!items.length) { UI.showToast(t('notFound', { name: label }), 'warn'); return; }
    state.questions.push({
      id: nextQuestionId++, type: 'choose', segment, options: items.slice(0, 5),
      // "N brand hain" counts plain single-salt medicines, not every combination that contains it.
      salt: { name: ingredient, label, total: res.data.plainTotal || res.data.total || items.length }
    });
  }

  // A company's medicines in stock (top 20) as a choice question. bare = only the company was said
  // ("Cipla wala" -> "Cipla ki dawai dikhaun?"); otherwise it was a stock question ("Cipla ka stock").
  // Returns the question, or null when the company has nothing in stock.
  async function companyQuestion(name, maker, bare) {
    const res = await api('/api/company?maker=' + encodeURIComponent(maker) + '&limit=20');
    if (res.status !== 200) { UI.showToast(res.data.error || t('error'), 'error'); return null; }
    if (!res.data.items.length) { say(t('companyNone', { name }), false, true); return null; }
    state.questions = state.questions.filter(q => !q.company);       // one company list at a time
    const q = {
      id: nextQuestionId++, type: 'choose', options: res.data.items,
      company: { name, bare, inStock: res.data.inStock },
      segment: { spokenName: name, strength: '', qty: 1, unit: 'pack', qtyMissing: true, raw: name }
    };
    state.questions.unshift(q);
    return q;
  }

  // "Cipla ka stock" / "Cipla wala": show the list and say the question.
  async function showCompany(query) {
    if (state.saved) resetBill();
    state.info = null;
    state.focus = 'bill';
    state.step = 'bill';
    const q = await companyQuestion(query.company, query.maker, query.bare);
    render();
    if (q) say(spokenPrompt(q), false, !query.bare);   // "Cipla: 1988 medicines in stock" is a stock count
  }

  // What is said out loud for a question (salt questions also say how many brands and the cheapest).
  function spokenPrompt(q) {
    if (q.salt) {
      const c = cheapestOf(q.options);
      return t('saltSay', { salt: q.salt.label, n: q.salt.total, name: displayName(c), price: money(c.price) });
    }
    return promptFor(q);
  }

  // Load cheaper same-salt medicines for a line (once per item).
  async function loadSubs(line) {
    if (line.subsFor === line.item.id) return;
    line.subsFor = line.item.id;
    const res = await api('/api/substitutes/' + encodeURIComponent(line.item.id));
    line.subs = res.status === 200 ? (res.data.substitutes || []).filter(x => x.saves > 0) : [];
  }

  // Swap a line to its cheapest same-salt medicine ("sasta wala" or the Badlein button).
  async function swapToCheaper(line) {
    if (!line) return say(t('billEmpty'));
    await loadSubs(line);
    const sub = line.subs && line.subs[0];
    if (!sub) { render(); return say(t('noCheaper'), false, true); }
    const before = lineAmount(line);
    const { saves, per, saltKey, ...item } = sub;   // keep only the stock item fields
    // Keep the same number of tablets: 2 strips of 15 -> 3 strips of 10.
    const oldSize = line.item.packSize || 1, newSize = item.packSize || 1;
    if (line.unit === 'pack' && oldSize !== newSize) line.qty = round2(line.qty * oldSize / newSize);
    line.item = item;
    line.subs = null;
    line.subsFor = null;
    const saved = round2(before - lineAmount(line));
    // The cheaper medicine may already be on the bill with the same unit: join the two lines.
    const twin = state.lines.find(l => l !== line && l.item.id === item.id && l.unit === line.unit);
    if (twin) { twin.qty = round2(twin.qty + line.qty); removeLine(line.key); }
    await refreshInsights();
    render();
    return say(t('swapped', { name: displayName(item), saves: money(saved) }), false, true);
  }

  // After any change: load cheaper options for new lines and re-check for double doses.
  async function refreshInsights() {
    await Promise.all(state.lines.map(loadSubs));
    const ids = [...new Set(state.lines.map(l => l.item.id))];
    const key = ids.slice().sort().join(',');
    if (key === state.lastCheckKey) return;
    state.lastCheckKey = key;
    if (ids.length < 2) { state.warnings = []; return; }
    const res = await api('/api/check', { method: 'POST', body: { ids } });
    state.warnings = res.status === 200 ? res.data.warnings || [] : [];
  }

  // Forget warnings (new bill).
  function clearInsights() {
    state.warnings = [];
    state.spokenWarnings.clear();
    state.lastCheckKey = '';
  }

  // "Dhyan dein: Paracetamol 3 dawaiyon mein hai (Crocin Advance, Dolo 650, Combiflam)"
  function warningText(w) {
    const names = w.ids.map(id => {
      const line = state.lines.find(l => l.item.id === id);
      return line ? shortName(line.item) : id;
    });
    return t('doseWarning', { salt: titleCase(w.ingredient), n: names.length, names: names.join(', ') });
  }

  /* ================================================================ *
   * Commands and confirm
   * ================================================================ */

  async function runCommand(cmd) {
    if (cmd === 'confirm') {
      if (state.newItem) return confirmNewItem();
      if (state.stockIn.length && (state.focus === 'stockin' || !state.lines.length)) return confirmStockIn();
      return confirmBill();
    }
    if (cmd === 'cancel') {
      if (state.newItem) { state.newItem = null; render(); return say(t('cancelled')); }
      if (state.stockIn.length && (state.focus === 'stockin' || !state.lines.length)) { cancelStockIn(); return say(t('stockInCancelled')); }
      if (state.lines.length) { confirmCtl.ask({ action: 'newBill', destructive: true }); UI.showToast('⚠️ ' + t('confirmAsk'), 'warn'); return say(t('confirmAsk')); }
      resetBill(); return say(t('cancelled'));
    }
    if (cmd === 'cheaper') return swapToCheaper(state.lines[state.lines.length - 1]);
    if (cmd === 'print') return printBill();
    if (cmd === 'removeLast') {
      const last = state.lines[state.lines.length - 1];
      if (!last) return say(t('billEmpty'));
      removeLine(last.key);
      await refreshInsights();
      render();
      return say(t('removedLast'));
    }
  }

  // Save the bill on the server, then show the "saved" card with a WhatsApp link.
  async function confirmBill() {
    if (!state.lines.length) { render(); return say(t('billEmpty')); }
    if (state.questions.length) { render(); return say(spokenPrompt(state.questions[0])); }
    // Udhaar is written against a person: ask whose account if there is no name.
    if (state.paymentMode === 'udhaar' && !state.customer) {
      state.questions.unshift({ id: nextQuestionId++, type: 'customer', thenConfirm: true });
      render();
      return say(t('askCustomer'));
    }
    // An Rx medicine and no doctor: ask once. "Skip" (or any answer) carries on with saving.
    if (!state.doctor && !state.askedDoctor && state.lines.some(l => l.item.rx === true)) {
      state.askedDoctor = true;
      state.questions.unshift({ id: nextQuestionId++, type: 'doctor', thenConfirm: true });
      render();
      return say(t('askDoctor'));
    }

    const body = {
      lines: state.lines.map(l => ({ id: l.item.id, qty: l.qty, unit: l.unit, dosage: l.dosage || null })),
      customer: state.customer, doctor: state.doctor, paymentMode: state.paymentMode, discount: state.discount
    };
    // "Bill do" on a quick sale: the same sale becomes this bill (the server gives its stock back first).
    const res = state.convertFrom
      ? await api('/api/bills/' + encodeURIComponent(state.convertFrom) + '/convert', { method: 'POST', body })
      : await api('/api/bills', { method: 'POST', body });

    if (res.status === 201 || (state.convertFrom && res.status === 200)) {
      const bill = res.data;
      state.convertFrom = null;
      state.saved = bill;
      state.lines = [];
      state.questions = [];
      clearInsights();
      state.step = 'bill';
      render();
      $('saved-billno').textContent = `#${bill.billNo} · ${money(bill.total)} · ${t('pay_' + bill.paymentMode)}`;
      $('btn-whatsapp').href = 'https://wa.me/?text=' + encodeURIComponent(whatsappText(bill));
      showSavedInvoice(bill);
      stockDirty = true;
      say([t('savedSay', { total: money(bill.total) }) + (bill.paymentMode === 'udhaar' ? '.' : '')]
        .concat(bill.paymentMode === 'udhaar' ? [secret(t('udhaarWritten', { name: bill.customer }))] : []));
      const after = state.afterSave;
      state.afterSave = null;
      if (after === 'print') printBill();
      else if (after === 'whatsapp') shareBill();
      return;
    }
    if (res.status === 409) {
      // Not enough stock: say what the server said and keep the bill so it can be fixed.
      UI.showToast(res.data.error, 'warn');
      return say(res.data.error, false, true);                 // says how much stock is left
    }
    // Any other failure: the bill stays exactly as it is, so nothing is lost.
    UI.showToast(t('saveFailed'), 'error');
    render();
    return say(t('saveFailed'));
  }

  // Plain-text bill for WhatsApp.
  function whatsappText(bill) {
    const when = new Date(bill.time).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
    const rows = ['Pharmi', `Bill #${bill.billNo}`, when].concat(bill.customer ? [bill.customer] : [], ['']);
    if (bill.doctor) rows.splice(rows.length - 1, 0, bill.doctor);
    bill.lines.forEach(l => {
      rows.push(`${l.name} × ${formatQty(l.qty)}${l.unit === 'tab' ? ' ' + t('tablet') : ''} = ${money(l.amount)}`);
      if (l.dosage) rows.push('   ' + dosageText(l.dosage));
    });
    rows.push('');
    if (bill.subtotal !== undefined) {
      rows.push(`${t('subtotal')}: ${money(bill.subtotal)}`);
      if (bill.discountAmount) rows.push(`${t('discount')}: -${money(bill.discountAmount)}`);
      rows.push(`GST (CGST ${money(bill.cgst)} + SGST ${money(bill.sgst)})`);
      if (bill.roundOff) rows.push(`${t('roundOff')}: ${money(bill.roundOff)}`);
    }
    rows.push(`${t('total')}: ${money(bill.total)}`);
    if (bill.paymentMode) rows.push(`${t('payment')}: ${t('pay_' + bill.paymentMode)}`);
    if (bill.lines.some(l => l.dosage)) rows.push('', t('asAdvised'));
    return rows.join('\n');
  }

  // The closing reply: ask the next question, or read the total.
  // A double-dose warning is spoken once per ingredient per bill; the banner stays on screen.
  async function finishReply(lead) {
    await refreshInsights();
    render();
    let text = '';
    if (state.questions.length) text = spokenPrompt(state.questions[0]);
    else if (state.stockIn.length && (state.focus === 'stockin' || !state.lines.length)) text = stockInPrompt();
    else if (state.lines.length) {
      const n = state.lines.length;
      text = t(n === 1 ? 'summaryOne' : 'summary', { n, total: money(billTotal()) });
    }
    // The counter says only the total ("do sau sadsath"); questions are still asked.
    if (counterActive() && !state.questions.length) autoSave.questionsCleared();
    if (counterActive() && state.lines.length && !state.questions.length) {
      say([counterTotalPart()]);
      autoSave.totalShown();
      return;
    }
    if (counterActive() && state.questions.length) autoSave.questionAsked();
    const fresh = state.warnings.filter(w => !state.spokenWarnings.has(w.ingredient));
    fresh.forEach(w => state.spokenWarnings.add(w.ingredient));
    // lead: text or parts (a doctor's name is sensitive); double-dose warnings are sensitive.
    const leadParts = Array.isArray(lead) ? lead : (typeof lead === 'string' && lead ? [{ text: lead }] : []);
    const parts = leadParts.concat(text ? [{ text }] : [], fresh.map(w => secret(warningText(w))));
    say(parts, !parts.length);
  }

  /* ================================================================ *
   * The one path for voice and typing
   * ================================================================ */

  // Handle one utterance (spoken or typed). Returns a promise that resolves when done.
  function handleText(text) {
    return enqueue(() => processText(text));
  }

  async function processText(raw) {
    let text = String(raw == null ? '' : raw).trim();
    if (!text) return;
    showHeard(text);

    // "chup raho" / "dheere bolo" / "awaaz chalu": voice-reply mode, never an order.
    const voiceMode = P.detectVoiceMode(text);
    if (voiceMode) return setVoiceMode(voiceMode, 'voice');

    // A destructive command waits for "haan" (10 s); anything else cancels it and is handled as usual.
    const answer = confirmCtl.answer(text);
    if (answer) {
      if (answer.result === 'yes') return runConfirmed(answer.command);
      UI.showToast(t('confirmCancelled'), 'info');
      if (/^(nahi|nahin|no|mat|rehne do|cancel|na)$/.test(P.normalize(text))) return say(t('confirmCancelled'));
    }

    // One command table for the whole app. Commands that change the sale wait while a question is open,
    // a parchi check runs or the Sheet tab is shown (those have their own words); screens, help, alerts,
    // voice modes and today's summary work everywhere.
    const route = P.routeCommand(text);
    if (route && !PASS_THROUGH.has(route.action)) {
      // With a question open only 'haan' / 'ho gaya' (save) and 'agla' (next) may be answers; other commands still run.
      const busy = state.view === 'sheet' || !!state.check || (state.questions.length > 0 && (route.action === 'save' || route.action === 'next'));
      if (route.global || !busy) return runVoiceCommand(route);
    }
    // An order said on the Stock or Today tab goes to the Bill tab.
    if (state.view === 'stock' || state.view === 'today') UI.setView('bill');

    // On the Sheet tab every utterance is a purchase row or a sheet command.
    if (state.view === 'sheet') return processSheet(text);

    // Parchi check: start any time; while a check is open, its own commands and the medicines read out.
    const check = P.detectCheck(text);
    if (check && check.type === 'start') return startCheck(check.rest);
    if (state.check) {
      const pendingCheck = state.questions[0] && state.questions[0].target === 'check' ? state.questions[0] : null;
      if (check && check.type === 'end') return endCheck();
      if (check && check.type === 'toBill') return checkToBill();
      if (check && check.type === 'remove' && removeCheckRow(check.name)) return;
      if (pendingCheck) {
        const answered = await answerQuestion(pendingCheck, text);
        if (answered) return;
      }
      if (state.check.reading && !P.detectCommand(text) && !P.detectQuery(text)) return addCheckItems(text);
    }

    // "Kitna hua?" counter: "agla" saves this sale; "Dolo hatao" removes a line; "aur …" adds to it;
    // a new order 6 s or more after the total first saves the current sale (no confirm step).
    if (counterActive()) {
      const cc = P.detectCounter(text);
      if (cc && cc.type === 'next') return counterNext();
      if (P.detectCommand(text) === 'confirm') return counterNext();
      if (cc && cc.type === 'remove') {
        const line = lineByName(cc.name);
        if (!line) return say(t('notFound', { name: cc.name }));
        removeLine(line.key);
        return finishReply();
      }
      if (cc && cc.type === 'add') text = cc.rest;
      const newOrder = !cc && !P.detectCommand(text) && !P.detectQuery(text) && !P.detectRepeat(text) &&
        !P.detectStockIn(text) && !P.detectNewItem(text) && P.parse(text).length > 0;
      if (newOrder) await autoSave.beforeOrder(false);
    }

    const cmd = P.detectCommand(text);
    const repeatName = cmd ? null : P.detectRepeat(text);
    const query = cmd || repeatName ? null : P.detectQuery(text);
    const newItem = cmd || repeatName || query ? null : P.detectNewItem(text);
    const stockIn = cmd || repeatName || query || newItem ? null : P.detectStockIn(text);
    const special = repeatName || query || newItem || stockIn;   // not an answer to a pending question

    // A new order after a saved bill starts a fresh bill (a question about the shop does not).
    if (state.saved && !cmd && !query && !newItem && !stockIn) resetBill();

    // 1) A pending question gets the first chance (unless this is clearly a repeat or a shop question).
    const q = state.questions[0];
    // "din mein teen baar ..." on its own: the dosage of the last medicine, never a new line or a quantity.
    if (!cmd && !special && state.lines.length && !P.parse(text).length && P.readDosage(text) && (!q || q.type === 'qty')) {
      state.lines[state.lines.length - 1].dosage = P.readDosage(text);
      return finishReply();
    }
    if (q && !special) {
      const answered = await answerQuestion(q, text);
      if (answered === 'done') return;            // the answer already saved the bill and spoke
      if (answered) return finishReply();
    }

    // 2) Commands: haan / naya bill / last hatao / sasta wala.
    if (cmd) { await runCommand(cmd); return; }

    // 3) "Sharma ji wala pichla bill"
    if (repeatName) return repeatOrder(repeatName);

    // 4) "Dolo 650 kitna bacha hai", "aaj kitni sale hui" ...
    if (query) return answerQuery(query);

    // 5) "Naya item: Sugar Free Gold, 100 pellets, MRP 185, das dabbe"
    if (newItem) return startNewItem(newItem);

    // 6) "Stock aaya: Telma 40 bees patte, batch T234, expiry March 2028"
    if (stockIn) return startStockIn(stockIn.lines);

    // 5) A new order, maybe with a customer name: "Sharma ji ke liye Telma 40 ek patta".
    state.info = null;
    let orderText = text;
    // "Dolo ka dose: din mein do baar ..." -> the dosage of that line on the bill
    const doseFor = P.detectDoseFor(text);
    if (doseFor) {
      const line = lineByName(doseFor.name) || state.lines[state.lines.length - 1];
      if (!line) return say(t('billEmpty'));
      line.dosage = doseFor.dosage;
      return finishReply();
    }
    // Doctor, discount and payment can be said anywhere in the order; take them out first.
    const notes = [];                                   // reply parts; a doctor's name is sensitive
    const doctor = P.detectDoctor(orderText);
    if (doctor) { setDoctor(doctor.name); orderText = doctor.rest; notes.push(secret(doctor.name + '.')); }
    const discount = P.detectDiscount(orderText);
    if (discount) {
      orderText = discount.rest;
      const ok = setDiscount(discount.type, discount.value);
      notes.push({ text: (ok ? t('discountSet', { text: discountLabel() }) : t('discountBad')) + '.' });
    }
    const payment = P.detectPayment(orderText);
    if (payment) { state.paymentMode = payment.mode; orderText = payment.rest; notes.push({ text: t('pay_' + payment.mode) + '.' }); }
    const customer = P.detectCustomer(orderText);
    if (customer) {
      setCustomer(customer.name);
      orderText = customer.rest;
      if (!P.parse(orderText).length && !notes.length) { render(); return say(t('customerSet', { name: customer.name }), false, true); }
    }
    const segments = P.parse(orderText);
    // Only a doctor / discount / payment was said: confirm it and read the new total.
    if (!segments.length && notes.length) return finishReply(notes);
    if (!segments.length) {
      // Not understood: repeat the pending question, or say so.
      return say(q ? spokenPrompt(q) : t('notUnderstood'));
    }
    const before = state.lines.map(l => l.key + ':' + l.qty).join(',') + '|' + state.questions.length;
    await addSegments(segments);
    const changed = state.lines.map(l => l.key + ':' + l.qty).join(',') + '|' + state.questions.length;
    if (changed === before && !notes.length) { render(); return say(t('notUnderstood')); }   // no command, no medicine
    await finishReply(notes);
  }

  /* ================================================================ *
   * Customer name, repeat order, shop questions
   * ================================================================ */

  // Set (or clear) the customer name for this bill (Checkout row + the grey line under "Bill").
  function setCustomer(name) {
    state.customer = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    const input = $('customer-input');
    if (input) input.value = state.customer;
    showPersonChip('customer');
    renderPeople();
  }

  // "Sharma ji · Dr. Mehta" under the "Bill" title (only when one of them is set).
  function renderPeople() {
    const line = $('bill-people');
    if (!line) return;
    const text = [state.customer, state.doctor].filter(Boolean).join(' · ');
    line.textContent = text;
    line.hidden = !text;
  }

  // A small chevron (›) for rows that open.
  const SVG_NS = 'http://www.w3.org/2000/svg';
  function svgIcon(d, cls) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'icon ' + (cls || ''));
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
    return svg;
  }
  const CHEVRON = 'M9 6l6 6-6 6';
  const CHEVRON_DOWN = 'M6 9l6 6 6-6';
  const WARN_ICON = 'M12 4l9 16H3zM12 10v4.5M12 17.5v.01';

  // A Checkout row: "Customer ........ Sharma ji ›" — tap it to open an inline editor below.
  // Returns { wrap, head, value, editor }. The row is open while wrap.dataset.editing is "1".
  function coRow(id, labelKey) {
    const wrap = el('div', 'co-row');
    wrap.id = id + '-chip';
    const head = el('button', 'co-row-btn');
    head.type = 'button';
    head.id = id + '-add';
    head.setAttribute('aria-expanded', 'false');
    const label = el('span', 'co-label', t(labelKey));
    label.dataset.i18n = labelKey;
    const value = el('span', 'co-value');
    value.id = id + '-value';
    head.appendChild(label);
    head.appendChild(value);
    head.appendChild(svgIcon(CHEVRON, 'co-chev'));
    const editor = el('div', 'co-editor');
    editor.id = id + '-editor';
    wrap.appendChild(head);
    wrap.appendChild(editor);
    return { wrap, head, value, editor };
  }

  // The "Customer" and "Doctor" rows on Checkout (built once). Voice still fills them through
  // setCustomer / setDoctor. Ids kept: customer-input, customer-clear, doctor-input, doctor-clear.
  function buildCustomerRow() {
    if ($('customer-input')) return;
    const box = $('bill-money');
    box.appendChild(personChip('customer', 40, v => { state.customer = v; }));
    box.appendChild(personChip('doctor', 60, v => { state.doctor = v; }));
    showPersonChip('customer');
    showPersonChip('doctor');
  }

  // One row: label + value (or "Add"); open it to type the name, × clears it.
  function personChip(kind, maxLength, store) {
    const label = kind + 'Label';                                  // customerLabel / doctorLabel
    const clearKey = kind === 'customer' ? 'clearCustomer' : 'clearDoctor';
    const { wrap, head, editor } = coRow(kind, label);

    const input = el('input', 'co-input');
    input.id = kind + '-input';
    input.type = 'text';
    input.maxLength = maxLength;
    input.autocomplete = 'off';
    input.placeholder = t(kind + 'Placeholder');
    input.dataset.i18nPlaceholder = kind + 'Placeholder';
    input.setAttribute('aria-label', t(label));
    input.dataset.i18nAria = label;

    const clearBtn = el('button', 'co-clear', '×');
    clearBtn.id = kind + '-clear';
    clearBtn.type = 'button';
    clearBtn.setAttribute('aria-label', t(clearKey));
    clearBtn.dataset.i18nAria = clearKey;

    head.addEventListener('click', () => {
      wrap.dataset.editing = wrap.dataset.editing === '1' ? '' : '1';
      showPersonChip(kind);
      if (wrap.dataset.editing === '1') input.focus();
    });
    input.addEventListener('input', () => {
      store(input.value.replace(/\s+/g, ' ').trim().slice(0, maxLength));
      renderPeople();
    });
    input.addEventListener('blur', () => { wrap.dataset.editing = ''; showPersonChip(kind); });
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } });
    clearBtn.addEventListener('pointerdown', e => e.preventDefault());   // keep the input open while clearing
    clearBtn.addEventListener('click', () => {
      if (kind === 'customer') setCustomer(''); else setDoctor('');
      input.focus();
    });

    editor.appendChild(input);
    editor.appendChild(clearBtn);
    return wrap;
  }

  // Show a row's value ("Sharma ji" or "Add") and open / close its editor.
  // The Doctor row is shown only when the bill has an Rx medicine or a doctor is already set.
  function showPersonChip(kind) {
    const wrap = $(kind + '-chip');
    if (!wrap || !wrap.dataset) return;
    const val = kind === 'customer' ? state.customer : state.doctor;
    const editing = wrap.dataset.editing === '1';
    const value = $(kind + '-value');
    value.textContent = val || t('add');
    value.classList.toggle('empty', !val);
    $(kind + '-add').setAttribute('aria-expanded', String(editing));
    $(kind + '-editor').hidden = !editing;
    $(kind + '-clear').hidden = !val;
    wrap.classList.toggle('filled', !!val);
    wrap.classList.toggle('open', editing);
    if (kind === 'doctor') wrap.hidden = !(val || editing || state.lines.some(l => l.item.rx === true));
  }

  // Number words for speaking quantities: "ek patta", "do patte", "one strip".
  const SPOKEN_NUMBERS = {
    hinglish: ['', 'ek', 'do', 'teen', 'char', 'paanch', 'chhe', 'saat', 'aath', 'nau', 'das'],
    hi: ['', 'एक', 'दो', 'तीन', 'चार', 'पाँच', 'छह', 'सात', 'आठ', 'नौ', 'दस']
  };

  // "strip"/"strips", "patta"/"patte", "पत्ता"/"पत्ते", "goli", or the pack word (bottle, tube).
  function unitWord(item, unit, n) {
    const many = n !== 1;
    if (unit === 'tab') return t(many ? 'unitTabN' : 'unitTab1');
    if (item.pack === 'strip') return t(many ? 'unitStripN' : 'unitStrip1');
    const pack = item.pack || t('pack');
    return UI.getLang() === 'en' && many ? pack + 's' : pack;
  }

  // "Telma 40 ek patta", "Ecosprin 75 do patte", "Dolo 650: 2 strips"
  function qtyPhrase(item, qty, unit) {
    const words = SPOKEN_NUMBERS[UI.getLang()];
    const n = words && Number.isInteger(qty) && qty >= 1 && qty <= 10 ? words[qty] : formatQty(qty);
    return `${n} ${unitWord(item, unit, qty)}`;
  }

  // Load a customer's last bill into the current bill.
  async function repeatOrder(name) {
    const res = await api('/api/customers/last?name=' + encodeURIComponent(name));
    if (res.status === 404) return say(t('noLastBill', { name }), false, true);
    if (res.status !== 200) { UI.showToast(res.data.error || t('error'), 'error'); return; }
    const bill = res.data;
    if (state.saved) resetBill();
    setCustomer(bill.customer || name);
    state.info = null;
    state.step = 'bill';
    const parts = [];
    const missing = [];
    for (const old of bill.lines) {
      if (!old.item) { missing.push(old.name); continue; }          // no longer in the stock list
      const line = addLine(old.item, old.qty, old.unit || 'pack');
      parts.push(`${shortName(line.item)} ${qtyPhrase(line.item, old.qty, line.unit)}`);
      if (packsNeeded(line) > line.item.stock) missing.push(shortName(line.item));
    }
    await refreshInsights();
    render();
    let text = t('repeatSay', { name: state.customer, list: parts.join(', '), total: money(billTotal()) });
    if (missing.length) text += ' ' + t('repeatOut', { names: missing.join(', ') });
    return say(text, false, true);                         // a customer's name and what they buy
  }

  // Answer a question about the shop out loud (and on screen).
  async function answerQuery(query) {
    if (query.type === 'batch') return answerBatch({ spokenName: query.name, strength: query.strength });
    if (query.type === 'company') return showCompany(query);
    if (query.type === 'stock') {
      const qs = 'q=' + encodeURIComponent(query.name) + '&strength=' + encodeURIComponent(query.strength || '');
      const res = await api('/api/match?' + qs);
      const results = res.status === 200 ? res.data.results || [] : [];
      const d = P.decide(results, query);
      const left = item => t('stockLeft', { name: shortName(item), n: formatQty(item.stock), unit: unitWord(item, 'pack', item.stock) });
      if (d.status === 'ok') return showInfo(null, [], left(d.item));
      if (d.status === 'notfound') return say(t('notFound', { name: query.name }));
      const items = d.options.slice(0, 3);   // several close matches: give the stock of each
      // Full names here: "Azithral 500 Tablet" and "Azithral 500mg Injection" share the short name.
      return showInfo(null, [], t('stockMany', { list: items.map(i => `${displayName(i)} — ${formatQty(i.stock)}`).join(', ') }));
    }
    if (query.type === 'sales') {
      const res = await api('/api/bills/today');
      if (res.status !== 200) { UI.showToast(res.data.error || t('error'), 'error'); return; }
      return showInfo(null, [], t('salesSay', { total: money(res.data.total), n: res.data.count }));
    }
    if (query.type === 'lowstock') {
      const res = await api('/api/lowstock?limit=20');
      const items = res.status === 200 ? res.data.items || [] : [];
      if (!items.length) return showInfo(null, [], t('lowNone'));
      const row = i => `${shortName(i)} — ${formatQty(i.stock)}`;
      return showInfo(t('lowTitle'), items.map(row), t('lowSay', { list: items.slice(0, 5).map(row).join(', ') }));
    }
    if (query.type === 'udhaar') {
      if (!query.name) return say(t('askWhose'));
      const res = await api('/api/udhaar?name=' + encodeURIComponent(query.name));
      if (res.status !== 200) { UI.showToast(res.data.error || t('error'), 'error'); return; }
      return showInfo(null, [], res.data.total > 0
        ? t('udhaarSay', { name: query.name, total: money(res.data.total), n: res.data.count })
        : t('udhaarNone', { name: query.name }));
    }
    if (query.type === 'expiry') {
      const res = await api('/api/expiring?days=90&limit=20');
      const items = res.status === 200 ? res.data.items || [] : [];
      if (!items.length) return showInfo(null, [], t('expiryNone'));
      const row = i => `${shortName(i)} — ${monthYear(i.expiry)}`;
      return showInfo(t('expiryTitle'), items.map(row), t('expirySay', { list: items.slice(0, 5).map(row).join(', ') }));
    }
  }

  // "2026-01" -> "Jan 2026" (Hindi month names when the UI is in Hindi).
  function monthYear(expiry) {
    const m = /^(\d{4})-(\d{1,2})/.exec(expiry || '');
    if (!m) return expiry || '';
    return new Date(+m[1], +m[2] - 1, 1).toLocaleDateString(UI.getLang() === 'hi' ? 'hi-IN' : 'en-IN', { month: 'short', year: 'numeric' });
  }

  // Speak an answer; a full list (if any) is shown in a panel above the bill.
  // Answers about the shop (stock, sales, low stock, udhaar, expiry) are all sensitive.
  function showInfo(title, rows, spoken) {
    state.info = rows.length ? { title, rows } : null;
    render();
    say(spoken, false, true);
  }

  // Packs a line takes from stock (tablets are converted to packs).
  function packsNeeded(line) {
    return line.unit === 'tab' ? line.qty / (line.item.packSize || 1) : line.qty;
  }

  /* ================================================================ *
   * Stock-in (purchase entry)
   * ================================================================ */

  // Match every spoken item, then fill the green "Stock aaya" card (questions if unsure).
  async function startStockIn(segments) {
    state.info = null;
    state.focus = 'stockin';
    const named = segments.filter(sg => sg.spokenName);
    if (!named.length) return say(t('notUnderstood'));
    const results = await Promise.all(named.map(fetchMatch));
    named.forEach((segment, i) => {
      const candidates = results[i];
      if (!candidates) return;
      const d = P.decide(candidates, segment);
      if (d.status === 'ok') addStockInLine(d.item, segment, false);
      else if (d.status === 'choose') state.questions.push({ id: nextQuestionId++, type: 'choose', target: 'stockin', segment, options: d.options });
      else {
        UI.showToast(t('notFound', { name: segment.spokenName }), 'warn');
        if (d.options && d.options.length) {
          state.questions.push({ id: nextQuestionId++, type: 'notfound', target: 'stockin', segment, options: d.options.slice(0, 3) });
        }
      }
    });
    return finishReply();
  }

  // Put one bought item on the stock-in card (with its batch / expiry / price if said).
  function addStockInLine(item, segment, first) {
    state.focus = 'stockin';
    const line = {
      key: state.nextKey++, item, qty: segment.qtyMissing ? 1 : segment.qty, unit: segment.unit || 'pack',
      batch: segment.batch || '', expiry: segment.expiry || '', price: segment.price || null
    };
    state.stockIn.push(line);
    if (segment.qtyMissing) askQty(line, first);
    return line;
  }

  // "Teen item ka stock. Confirm karein?"
  function stockInPrompt() {
    const n = state.stockIn.length;
    const words = SPOKEN_NUMBERS[UI.getLang()];
    const word = words && n <= 10 ? words[n] : String(n);
    return t('stockInAsk', { n: word.charAt(0).toUpperCase() + word.slice(1) });
  }

  function cancelStockIn() {
    state.stockIn = [];
    state.focus = 'bill';
    state.questions = state.questions.filter(q => q.target !== 'stockin');
    render();
  }

  // Save the stock-in card on the server and say the new stock of up to 3 items.
  async function confirmStockIn() {
    if (state.questions.length) { render(); return say(spokenPrompt(state.questions[0])); }
    const lines = state.stockIn.map(l => {
      const line = { id: l.item.id, qty: l.qty, unit: l.unit };
      if (l.batch) line.batch = l.batch;
      if (l.expiry) line.expiry = l.expiry;
      if (l.price) line.price = l.price;
      return line;
    });
    const res = await api('/api/stock-in', { method: 'POST', body: { lines } });
    if (res.status !== 201) { UI.showToast(res.data.error || t('error'), 'error'); return say(res.data.error || t('error')); }
    const now = res.data.stockNow || {};
    // Keep the bill's copies of these items up to date (stock, and price/batch/expiry if changed).
    state.stockIn.forEach(l => {
      state.lines.filter(b => b.item.id === l.item.id).forEach(b => {
        b.item = Object.assign({}, b.item, { stock: now[l.item.id] }, l.price ? { price: l.price } : {});
      });
    });
    const said = state.stockIn.slice(0, 3).map(l => t('stockNowItem', {
      name: shortName(l.item), n: formatQty(now[l.item.id]), unit: unitWord(l.item, 'pack', now[l.item.id])
    }));
    state.stockIn = [];
    state.focus = 'bill';
    stockDirty = true;
    render();
    UI.showToast(t('stockInSaved', { no: res.data.purchaseNo }), 'ok');
    return say(t('stockInDone', { list: said.join(', ') }), false, true);   // stock counts
  }

  // Draw the green stock-in card: item, +qty, batch, expiry, price, remove.
  function renderStockIn() {
    const card = $('stockin-card');
    const list = $('stockin-lines');
    if (!card || !list) return;
    card.hidden = !state.stockIn.length;
    clear(list);
    state.stockIn.forEach(line => {
      const li = el('li', 'bill-line stockin-line');
      const top = el('div', 'line-top');
      top.appendChild(el('span', 'line-name', displayName(line.item)));
      li.appendChild(top);
      li.appendChild(el('span', 'line-amount stockin-qty', `+${formatQty(line.qty)} ${unitWord(line.item, line.unit, line.qty)}`));
      const remove = button('line-remove', '×', () => { removeLine(line.key); return finishReply(); });
      remove.setAttribute('aria-label', t('removeItem', { name: displayName(line.item) }));
      li.appendChild(remove);
      const meta = el('div', 'line-meta');
      const bits = [];
      if (line.batch) bits.push(`${t('batch')} ${line.batch}`);
      if (line.expiry) bits.push(`${t('exp')} ${line.expiry}`);
      bits.push(`MRP ${money(line.price || line.item.price)}`);
      bits.push(`${t('inStock')}: ${formatQty(line.item.stock)}`);
      meta.appendChild(el('span', 'unit-price', bits.join(' · ')));
      li.appendChild(meta);
      list.appendChild(li);
    });
  }

  /* ================================================================ *
   * New medicine (not in the list yet)
   * ================================================================ */

  const FORM_CHOICES = ['tablet', 'capsule', 'syrup', 'injection', 'cream', 'gel', 'drops', 'inhaler', 'spray', 'powder', 'solution', 'lotion', 'other'];
  const PACK_CHOICES = ['strip', 'box', 'bottle', 'tube', 'sachet', 'pack'];

  // Empty values for the new-medicine form.
  function blankItem() {
    return { brand: '', strength: '', form: 'tablet', pack: 'strip', packSize: 10, price: '', stock: 0, batch: '', expiry: '', rx: null };
  }

  // Build the editable new-medicine form inside `box`. Every change is written back into `values`.
  function buildItemForm(box, values) {
    clear(box);
    const grid = el('div', 'form-grid');
    const field = (key, labelKey, type, extra) => {
      const wrap = el('label', 'field');
      wrap.appendChild(el('span', 'field-label', t(labelKey)));
      let input;
      if (type === 'select') {
        input = el('select');
        extra.forEach(([value, text]) => {
          const opt = el('option', '', text);
          opt.value = value;
          input.appendChild(opt);
        });
        input.value = values[key] === null ? '' : String(values[key]);
      } else {
        input = el('input');
        input.type = type;
        if (type === 'number') { input.min = '0'; input.step = 'any'; input.inputMode = 'decimal'; }
        if (extra) input.placeholder = extra;
        input.value = values[key] === null || values[key] === undefined ? '' : String(values[key]);
      }
      input.addEventListener('input', () => { values[key] = input.value; });
      input.addEventListener('change', () => { values[key] = input.value; });
      wrap.appendChild(input);
      grid.appendChild(wrap);
    };
    field('brand', 'fieldBrand', 'text', 'Sugar Free Gold');
    field('strength', 'fieldStrength', 'text', '500');
    field('form', 'fieldForm', 'select', FORM_CHOICES.map(f => [f, f]));
    field('pack', 'fieldPack', 'select', PACK_CHOICES.map(p => [p, p]));
    field('packSize', 'fieldPackSize', 'number');
    field('price', 'fieldPrice', 'number');
    field('stock', 'fieldStock', 'number');
    field('batch', 'fieldBatch', 'text');
    field('expiry', 'fieldExpiry', 'text', '2028-03');
    field('rx', 'fieldRx', 'select', [['', t('rxUnknown')], ['true', t('rxYes')], ['false', t('rxNo')]]);
    box.appendChild(grid);
  }

  // The form values as the API wants them.
  function itemPayload(v) {
    const num = x => (x === '' || x === null || x === undefined ? undefined : Number(x));
    return {
      brand: String(v.brand || '').trim(), strength: String(v.strength || '').trim(), form: v.form, pack: v.pack,
      packSize: num(v.packSize), price: num(v.price), stock: num(v.stock),
      batch: v.batch || undefined, expiry: v.expiry || undefined,
      rx: v.rx === true || v.rx === 'true' ? true : v.rx === false || v.rx === 'false' ? false : null
    };
  }

  // A voice "naya item ..." opens the new-medicine card, filled in and editable.
  function startNewItem(found) {
    state.info = null;
    state.newItem = Object.assign(blankItem(), found, { existing: null });
    if (state.newItem.form === 'other' && found.form === undefined) state.newItem.form = 'tablet';
    state.newItemFormFor = null;
    render();
    const v = state.newItem;
    if (!v.brand || !(Number(v.price) > 0)) return say(t('newItemMissing'));
    const stock = Number(v.stock) > 0 ? `${formatQty(Number(v.stock))} ${v.pack}` : '';
    return say(t('newItemAsk', { name: [v.brand, v.strength].filter(Boolean).join(' '), price: money(Number(v.price)), stock }).replace(/, \./, '.'));
  }

  // Save the new medicine. If it already exists, offer to add stock to that one instead.
  async function confirmNewItem() {
    const v = state.newItem;
    if (v.existing) {                       // second "haan" after "Yeh item pehle se hai"
      const item = v.existing;
      const qty = Number(v.stock) > 0 ? Number(v.stock) : 1;
      state.newItem = null;
      addStockInLine(item, { qty, unit: 'pack', qtyMissing: false, batch: v.batch, expiry: v.expiry, price: Number(v.price) || null }, false);
      return finishReply();
    }
    const body = itemPayload(v);
    if (!body.brand || !(body.price > 0)) { render(); return say(t('newItemMissing')); }
    const res = await api('/api/items', { method: 'POST', body });
    if (res.status === 201) {
      state.newItem = null;
      stockDirty = true;
      render();
      UI.showToast(t('newItemDone', { name: res.data.name }), 'ok');
      return say(t('newItemDone', { name: res.data.name }));
    }
    if (res.status === 409) {
      v.existing = res.data.item;
      render();
      return say(t('itemExists', { name: res.data.item ? res.data.item.name : body.brand }));
    }
    UI.showToast(res.data.error || t('error'), 'error');
    return say(res.data.error || t('error'));
  }

  // Draw the new-medicine card (the form is rebuilt only when a new card opens, so typing is not lost).
  function renderNewItem() {
    const card = $('newitem-card');
    if (!card) return;
    card.hidden = !state.newItem;
    if (!state.newItem) { state.newItemFormFor = null; return; }
    if (state.newItemFormFor !== state.newItem) {
      buildItemForm($('newitem-form'), state.newItem);
      state.newItemFormFor = state.newItem;
    }
    const exists = $('newitem-exists');
    exists.hidden = !state.newItem.existing;
    exists.textContent = state.newItem.existing ? t('itemExists', { name: state.newItem.existing.name }) : '';
    const label = $('btn-newitem-confirm').lastElementChild || $('btn-newitem-confirm');
    label.textContent = state.newItem.existing ? t('addStockToExisting') : t('addItem');
  }

  /* ================================================================ *
   * Stock tab tools: edit, add new medicine, CSV purchase list
   * ================================================================ */

  // Inline edit form under a stock row: stock, price, batch, expiry, Rx.
  function openEdit(li, item) {
    if (li.lastElementChild && li.lastElementChild.className === 'edit-form') { li.removeChild(li.lastElementChild); return; }
    const v = { stock: item.stock, price: item.price, batch: item.batch || '', expiry: item.expiry || '', rx: item.rx === null ? '' : String(item.rx),
      gstRate: item.gstRate === null || item.gstRate === undefined ? '' : String(item.gstRate) };
    const form = el('div', 'edit-form');
    const grid = el('div', 'form-grid');
    const field = (key, labelKey, type, choices) => {
      const wrap = el('label', 'field');
      wrap.appendChild(el('span', 'field-label', t(labelKey)));
      let input;
      if (choices) {
        input = el('select');
        choices.forEach(([value, text]) => { const o = el('option', '', text); o.value = value; input.appendChild(o); });
      } else {
        input = el('input');
        input.type = type;
        if (type === 'number') { input.min = '0'; input.step = 'any'; input.inputMode = 'decimal'; }
        if (key === 'expiry') input.placeholder = '2028-03';
      }
      input.value = String(v[key]);
      input.addEventListener('input', () => { v[key] = input.value; });
      input.addEventListener('change', () => { v[key] = input.value; });
      wrap.appendChild(input);
      grid.appendChild(wrap);
    };
    field('stock', 'fieldStock', 'number');
    field('price', 'fieldPrice', 'number');
    field('batch', 'fieldBatch', 'text');
    field('expiry', 'fieldExpiry', 'text');
    field('rx', 'fieldRx', null, [['', t('rxUnknown')], ['true', t('rxYes')], ['false', t('rxNo')]]);
    field('gstRate', 'fieldGst', null, [['', t('gstDefault', { n: state.settings.defaultGstRate })], ['0', '0%'], ['5', '5%'], ['12', '12%'], ['18', '18%'], ['28', '28%']]);
    form.appendChild(grid);
    form.appendChild(el('p', 'item-meta', t('gstNote')));
    const actions = el('div', 'form-actions');
    actions.appendChild(button('btn btn-ghost', t('cancel'), () => { li.removeChild(form); }));
    actions.appendChild(button('btn btn-primary', t('save'), async () => {
      const body = {
        stock: Number(v.stock), price: Number(v.price), batch: v.batch, expiry: v.expiry,
        rx: v.rx === 'true' ? true : v.rx === 'false' ? false : null,
        gstRate: v.gstRate === '' ? null : Number(v.gstRate)
      };
      const res = await api('/api/stock/' + encodeURIComponent(item.id), { method: 'PATCH', body });
      if (res.status !== 200) { UI.showToast(res.data.error || t('error'), 'error'); return; }
      UI.showToast(t('savedItem'), 'ok');
      state.lines.filter(l => l.item.id === item.id).forEach(l => { l.item = res.data; });
      render();
      await loadStock();
    }));
    form.appendChild(actions);
    li.appendChild(form);
  }

  // "+ Add new medicine" on the Stock tab.
  let addFormValues = null;
  function toggleAddForm(show) {
    const wrap = $('item-form-wrap');
    wrap.hidden = !show;
    if (show) { addFormValues = blankItem(); buildItemForm($('item-form'), addFormValues); }
  }
  async function saveAddForm() {
    const body = itemPayload(addFormValues || {});
    if (!body.brand || !(body.price > 0)) { UI.showToast(t('newItemMissing'), 'warn'); return; }
    const res = await api('/api/items', { method: 'POST', body });
    if (res.status === 201) { UI.showToast(t('newItemDone', { name: res.data.name }), 'ok'); toggleAddForm(false); await loadStock(); return; }
    if (res.status === 409) { UI.showToast(t('itemExists', { name: res.data.item ? res.data.item.name : body.brand }), 'warn'); return; }
    UI.showToast(res.data.error || t('error'), 'error');
  }

  // CSV purchase list: read the file, get a preview with matches, let the chemist fix unsure rows.
  let csvRows = [];
  async function onCsvFile(file) {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { UI.showToast(t('csvTooBig'), 'error'); return; }
    const text = await file.text();
    const res = await api('/api/stock-in/csv', { method: 'POST', text });
    if (res.status !== 200) { UI.showToast(res.data.error || t('error'), 'error'); return; }
    csvRows = res.data.rows.map(r => Object.assign(r, { chosen: !r.problems && r.matched ? r.matched.id : '' }));
    renderCsvPreview();
  }

  function renderCsvPreview() {
    const wrap = $('csv-preview');
    const list = $('csv-rows');
    clear(list);
    wrap.hidden = !csvRows.length;
    const sure = csvRows.filter(r => r.matched && !r.problems).length;
    $('csv-summary').textContent = t('csvSummary', { n: csvRows.length, ok: sure, unsure: csvRows.length - sure });
    csvRows.forEach(r => {
      const li = el('li', r.matched && !r.problems ? 'csv-row' : 'csv-row csv-unsure');
      li.appendChild(el('div', 'item-name', `${r.row}. ${r.name || '—'}`));
      const meta = [r.qty ? `+${formatQty(r.qty)} ${r.unit === 'tab' ? t('tablet') : t('pack')}` : '',
        r.batch ? `${t('batch')} ${r.batch}` : '', r.expiry ? `${t('exp')} ${r.expiry}` : '', r.price ? `MRP ${money(r.price)}` : '']
        .filter(Boolean).join(' · ');
      li.appendChild(el('div', 'item-meta', meta));
      if (r.problems) li.appendChild(el('div', 'item-meta out', r.problems.join(', ')));
      const select = el('select', 'csv-select');
      select.setAttribute('aria-label', t('csvPickFor', { name: r.name }));
      const add = (value, text) => { const o = el('option', '', text); o.value = value; select.appendChild(o); };
      add('', r.matched ? t('skip') : t('csvChoose'));
      const seen = new Set();
      [].concat(r.matched ? [r.matched] : [], r.options || []).forEach(o => {
        if (seen.has(o.id)) return;
        seen.add(o.id);
        add(o.id, o.name);
      });
      select.value = r.chosen;
      select.disabled = !!r.problems;
      select.addEventListener('change', () => { r.chosen = select.value; });
      li.appendChild(select);
      list.appendChild(li);
    });
  }

  async function addCsvRows() {
    const lines = csvRows.filter(r => r.chosen && !r.problems).map(r => {
      const line = { id: r.chosen, qty: r.qty, unit: r.unit };
      if (r.batch) line.batch = r.batch;
      if (r.expiry) line.expiry = r.expiry;
      if (r.price) line.price = r.price;
      return line;
    });
    if (!lines.length) { UI.showToast(t('csvNothing'), 'warn'); return; }
    const res = await api('/api/stock-in', { method: 'POST', body: { lines, supplier: 'CSV' } });
    if (res.status !== 201) { UI.showToast(res.data.error || t('error'), 'error'); return; }
    UI.showToast(t('csvDone', { n: lines.length }), 'ok');
    csvRows = [];
    renderCsvPreview();
    $('csv-input').value = '';
    await loadStock();
  }

  /* ================================================================ *
   * Discount, payment, doctor
   * ================================================================ */

  // Set the discount: percent 0..30, or a flat amount up to the subtotal. Returns false if not allowed.
  function setDiscount(type, value) {
    const v = Number(value);
    if (!(v >= 0) || !Number.isFinite(v)) return false;
    if (type === 'percent' && v > 30) return false;
    if (type === 'flat' && v > computeTotals().subtotal + 1e-9 && state.lines.length) return false;
    state.discount = v ? { type, value: round2(v) } : null;
    return true;
  }

  // "10%" or "₹20"
  function discountLabel() {
    if (!state.discount) return '';
    return state.discount.type === 'percent' ? `${formatQty(state.discount.value)}%` : money(state.discount.value);
  }

  // Set or clear the doctor's name ("Dr. Mehta") and show it in the box on the bill.
  function setDoctor(name) {
    state.doctor = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const input = $('doctor-input');
    if (input) input.value = state.doctor;
    showPersonChip('doctor');
    renderPeople();
  }

  // The bill line whose brand sounds like a spoken name ("dolo" -> Dolo 650 Tablet).
  function lineByName(name) {
    const key = P.phon(name);
    let best = null, bestScore = 0.7;
    state.lines.forEach(l => {
      const s = P.similarity(key, P.phon(l.item.brand || l.item.name));
      if (s > bestScore) { best = l; bestScore = s; }
    });
    return best;
  }

  // Answer "Doctor ka naam?" / "Kis ke khate mein?" and then carry on saving the bill.
  async function answerPersonQuestion(q, text) {
    const norm = P.normalize(text);
    const skip = /^(skip|chhodo|chodo|chhodein|nahi|nahin|no|pata nahi|rehne do)$/.test(norm);
    if (q.type === 'doctor') {
      if (!skip) {
        const d = P.detectDoctor(text);
        const words = norm.replace(/[,.;]/g, ' ').split(' ').filter(w => w && !['dr', 'doctor', 'ji', 'sahab'].includes(w));
        if (d) setDoctor(d.name);
        else if (words.length && words.length <= 3 && !P.parse(text).some(sg => sg.strength)) setDoctor('Dr. ' + words.map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' '));
        else return false;
      }
    } else {
      if (skip) return false;
      const c = P.detectCustomer(text + ' ke liye');
      if (!c) return false;
      setCustomer(c.name);
    }
    dropQuestion(q);
    if (q.thenConfirm) { await confirmBill(); return 'done'; }
    return true;
  }

  /* ================================================================ *
   * Dosage (only what the chemist says — the app never suggests a dose)
   * ================================================================ */

  // "Subah 1 · Dopahar 1 · Raat 1 · khane ke baad · 5 din"
  function dosageText(d) {
    if (!d) return '';
    const parts = [];
    if (d.morning) parts.push(`${t('doseMorning')} ${formatQty(d.morning)}`);
    if (d.afternoon) parts.push(`${t('doseAfternoon')} ${formatQty(d.afternoon)}`);
    if (d.night) parts.push(`${t('doseNight')} ${formatQty(d.night)}`);
    if (d.food) parts.push(t('food_' + d.food));
    if (d.days) parts.push(t('doseDays', { n: d.days }));
    if (d.note) parts.push(d.note);
    return parts.join(' · ');
  }

  // Small inline SVG icons: sun (morning), high sun (afternoon), moon (night), plate (food).
  function icon(kind, size) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size || 18));
    svg.setAttribute('height', String(size || 18));
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'dose-icon dose-' + kind);
    const add = (tag, attrs) => {
      const n = document.createElementNS(SVG_NS, tag);
      Object.keys(attrs).forEach(k => n.setAttribute(k, attrs[k]));
      svg.appendChild(n);
    };
    const stroke = { fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round' };
    if (kind === 'morning') {          // sun rising over a line
      add('path', Object.assign({ d: 'M3 18h18M6.5 18a5.5 5.5 0 0 1 11 0M12 6v2.5M5.2 9.2l1.7 1.7M18.8 9.2l-1.7 1.7' }, stroke));
    } else if (kind === 'afternoon') { // full sun high up
      add('circle', Object.assign({ cx: '12', cy: '12', r: '4' }, stroke));
      add('path', Object.assign({ d: 'M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8' }, stroke));
    } else if (kind === 'night') {     // moon
      add('path', Object.assign({ d: 'M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z' }, stroke));
    } else {                           // plate with spoon (food)
      add('circle', Object.assign({ cx: '11', cy: '12', r: '7' }, stroke));
      add('circle', Object.assign({ cx: '11', cy: '12', r: '3.5' }, stroke));
      add('path', Object.assign({ d: 'M21 5v14' }, stroke));
    }
    return svg;
  }

  // In an opened bill row: icons + text for the dosage (null if there is none).
  function dosageRow(line) {
    const row = el('div', 'dose-row');
    const d = line.dosage;
    if (!d) return null;
    {
      [['morning', d.morning], ['afternoon', d.afternoon], ['night', d.night]].forEach(([kind, n]) => {
        if (!n) return;
        const chip = el('span', 'dose-chip');
        chip.appendChild(icon(kind));
        chip.appendChild(el('span', '', formatQty(n)));
        chip.setAttribute('title', t('dose' + kind.charAt(0).toUpperCase() + kind.slice(1)));
        row.appendChild(chip);
      });
      const extra = [d.food ? t('food_' + d.food) : '', d.days ? t('doseDays', { n: d.days }) : '', d.note || ''].filter(Boolean).join(' · ');
      if (extra) row.appendChild(el('span', 'dose-text', extra));
    }
    return row;
  }

  // Inline editor for one line's dosage. Fields start from what the chemist said (or empty).
  let doseEditKey = null;
  function openDoseEditor(line) {
    doseEditKey = doseEditKey === line.key ? null : line.key;
    render();
  }
  function doseEditor(line) {
    const v = Object.assign({ morning: 0, afternoon: 0, night: 0, food: '', days: '', note: '' }, line.dosage || {});
    const box = el('div', 'edit-form dose-editor');
    const grid = el('div', 'form-grid');
    const field = (key, labelKey, type, choices) => {
      const wrap = el('label', 'field');
      wrap.appendChild(el('span', 'field-label', t(labelKey)));
      let input;
      if (choices) {
        input = el('select');
        choices.forEach(([value, text]) => { const o = el('option', '', text); o.value = value; input.appendChild(o); });
      } else {
        input = el('input');
        input.type = type;
        if (type === 'number') { input.min = '0'; input.step = '0.5'; input.inputMode = 'decimal'; }
      }
      input.value = v[key] === null || v[key] === undefined ? '' : String(v[key]);
      const set = () => { v[key] = input.value; };
      input.addEventListener('input', set);
      input.addEventListener('change', set);
      wrap.appendChild(input);
      grid.appendChild(wrap);
    };
    field('morning', 'doseMorning', 'number');
    field('afternoon', 'doseAfternoon', 'number');
    field('night', 'doseNight', 'number');
    field('food', 'doseFood', null, [['', '—'], ['before', t('food_before')], ['after', t('food_after')], ['empty', t('food_empty')]]);
    field('days', 'doseDaysLabel', 'number');
    field('note', 'doseNote', 'text');
    box.appendChild(grid);
    const actions = el('div', 'form-actions');
    actions.appendChild(button('btn btn-ghost', t('removeDose'), () => { line.dosage = null; doseEditKey = null; return finishReply(); }));
    actions.appendChild(button('btn btn-primary', t('save'), () => {
      const n = x => (Number(x) >= 0 ? Number(x) : 0);
      const d = { morning: n(v.morning), afternoon: n(v.afternoon), night: n(v.night), food: v.food || null,
        days: Number(v.days) >= 1 ? Math.round(Number(v.days)) : null, note: String(v.note || '').trim().slice(0, 100) };
      line.dosage = d.morning || d.afternoon || d.night || d.food || d.days || d.note ? d : null;
      doseEditKey = null;
      return finishReply();
    }));
    box.appendChild(actions);
    return box;
  }

  /* ================================================================ *
   * Checkout: payment buttons, Discount row, tax details (+ the shop-details reminder on Today)
   * ================================================================ */

  // Build the Checkout controls once, inside #bill-money:
  // 4 big payment buttons, then the Customer / Doctor rows (buildCustomerRow), the Discount row
  // (opens into % / ₹ + amount) and "Tax details ▾" with the GST breakdown (folded by default).
  function buildMoneyControls() {
    if ($('discount-chip')) return;
    const box = $('bill-money');

    const pay = el('div', 'payment-row');
    pay.id = 'payment-row';
    pay.setAttribute('role', 'group');
    pay.setAttribute('aria-label', t('payment'));
    pay.dataset.i18nAria = 'payment';
    ['cash', 'upi', 'card', 'udhaar'].forEach(mode => {
      const b = button('pay-btn', null, () => { state.paymentMode = mode; render(); });
      const key = mode === 'udhaar' ? 'payBtnUdhaar' : 'pay_' + mode;   // short label on the button
      const label = el('span', '', t(key));
      label.dataset.i18n = key;
      b.appendChild(label);
      b.dataset.mode = mode;
      pay.appendChild(b);
    });
    box.appendChild(pay);

    buildCustomerRow();

    const { wrap: disc, head: chip, editor, value: discText } = coRow('discount', 'discount');
    discText.id = 'discount-value-text';     // 'discount-value' is the amount input
    chip.id = 'discount-btn';
    const label = el('label', 'visually-hidden', t('discount'));
    label.setAttribute('for', 'discount-value');
    label.dataset.i18n = 'discount';
    const type = el('select', 'discount-type');
    type.id = 'discount-type';
    type.setAttribute('aria-label', t('discountType'));
    type.dataset.i18nAria = 'discountType';
    [['percent', '%'], ['flat', '₹']].forEach(([v, txt]) => { const o = el('option', '', txt); o.value = v; type.appendChild(o); });
    const value = el('input', 'discount-value');
    value.id = 'discount-value';
    value.type = 'number'; value.min = '0'; value.step = 'any'; value.inputMode = 'decimal'; value.placeholder = '0';
    const apply = () => enqueue(() => {
      if (!setDiscount(type.value, value.value === '' ? 0 : Number(value.value))) { UI.showToast(t('discountBad'), 'warn'); return; }
      return finishReply();
    });
    value.addEventListener('change', apply);
    type.addEventListener('change', apply);
    value.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); value.blur(); } });
    chip.addEventListener('click', () => {
      disc.dataset.editing = disc.dataset.editing === '1' ? '' : '1';
      showDiscountChip();
      if (disc.dataset.editing === '1') value.focus();
    });
    // Close the editor when focus leaves both the % / ₹ box and the amount (not when it moves to the row itself).
    editor.addEventListener('focusout', e => {
      if (e.relatedTarget && disc.contains(e.relatedTarget)) return;
      disc.dataset.editing = '';
      showDiscountChip();
    });
    editor.appendChild(label); editor.appendChild(type); editor.appendChild(value);
    box.appendChild(disc);

    // "Tax details ▾" -> Subtotal, Discount, Taxable value, CGST, SGST, Round off
    const toggle = el('button', 'tax-toggle');
    toggle.type = 'button';
    toggle.id = 'tax-toggle';
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-controls', 'bill-breakdown');
    const tl = el('span', '', t('taxDetails'));
    tl.dataset.i18n = 'taxDetails';
    toggle.appendChild(tl);
    toggle.appendChild(svgIcon(CHEVRON_DOWN, 'tax-chev'));
    toggle.addEventListener('click', () => { taxOpen = !taxOpen; renderMoney(); });
    box.appendChild(toggle);

    const breakdown = el('dl', 'breakdown');
    breakdown.id = 'bill-breakdown';
    box.appendChild(breakdown);

    // Today tab: "Add shop details" card -> Settings
    const go = $('btn-shop-settings');
    if (go) go.addEventListener('click', () => {
      const s = $('settings-card');
      if (s && s.scrollIntoView) s.scrollIntoView({ block: 'start' });
      const first = $('set-shopName');
      if (first) first.focus({ preventScroll: true });
    });
  }

  // The Discount row: "Discount ...... 10%" or "Add" — or the open % / ₹ editor under it.
  function showDiscountChip() {
    const disc = $('discount-chip');
    if (!disc || !disc.dataset) return;
    const editing = disc.dataset.editing === '1';
    const value = $('discount-value-text');
    value.textContent = state.discount ? `−${discountLabel()}` : t('add');
    value.classList.toggle('empty', !state.discount);
    $('discount-btn').setAttribute('aria-expanded', String(editing));
    $('discount-editor').hidden = !editing;
    disc.classList.toggle('filled', !!state.discount);
    disc.classList.toggle('open', editing);
  }

  // Fill in the Checkout money block and the Today reminder (called on every render).
  function renderMoney() {
    const box = $('bill-breakdown');
    if (!box || !box.appendChild) return;
    const tot = computeTotals();
    clear(box);
    const row = (label, value, cls) => {
      box.appendChild(el('dt', cls || '', label));
      box.appendChild(el('dd', cls || '', value));
    };
    if (state.lines.length) {
      row(t('subtotal'), money(tot.subtotal));
      row(state.discount ? `${t('discount')} (${discountLabel()})` : t('discount'), tot.discountAmount ? '−' + money(tot.discountAmount) : money(0), 'disc');
      row(t('taxable'), money(tot.taxable));
      row('CGST', money(tot.cgst));
      row('SGST', money(tot.sgst));
      row(t('roundOff'), money(tot.roundOff));
    }
    box.hidden = !taxOpen;
    const toggle = $('tax-toggle');
    if (toggle) {
      toggle.setAttribute('aria-expanded', String(taxOpen));
      toggle.classList.toggle('open', taxOpen);
    }
    const total = $('checkout-total');
    if (total) total.textContent = money(tot.total);
    const type = $('discount-type'), value = $('discount-value');
    if (type && value && document.activeElement !== value) {
      type.value = state.discount ? state.discount.type : 'percent';
      value.value = state.discount ? String(state.discount.value) : '';
    }
    showDiscountChip();
    showPersonChip('customer');
    showPersonChip('doctor');
    const pay = $('payment-row');
    if (pay && pay.children) {
      [].forEach.call(pay.children, b => b.setAttribute && b.setAttribute('aria-pressed', String(b.dataset.mode === state.paymentMode)));
    }
    // "Add shop details": a card on Today and a dot on the Today tab, until a shop name is saved.
    const needShop = !(state.settings && state.settings.shopName);
    const note = $('shop-note');
    if (note) note.hidden = !needShop;
    const dot = $('today-dot');
    if (dot) dot.hidden = !needShop;
  }

  /* ================================================================ *
   * Invoice + dosage slip (screen after saving, and printing)
   * ================================================================ */

  // The GST invoice as page elements.
  function buildInvoice(bill) {
    const st = state.settings || {};
    const inv = el('div', 'invoice');
    const head = el('div', 'inv-head');
    head.appendChild(el('div', 'inv-shop', st.shopName || 'Pharmi'));
    [st.address, st.phone ? `${t('phone')}: ${st.phone}` : '', st.drugLicenceNo ? `${t('dlNo')}: ${st.drugLicenceNo}` : '',
      st.gstin ? `GSTIN: ${st.gstin}` : ''].filter(Boolean).forEach(x => head.appendChild(el('div', 'inv-line', x)));
    head.appendChild(el('div', 'inv-title', t('taxInvoice')));
    inv.appendChild(head);

    const when = new Date(bill.time).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
    const meta = el('div', 'inv-meta');
    [[t('billNo'), '#' + bill.billNo], [t('date'), when], [t('customerLabel'), bill.customer || '—'],
      [t('doctorLabel'), bill.doctor || '—'], [t('payment'), t('pay_' + (bill.paymentMode || 'cash'))]]
      .forEach(([k, v]) => { const d = el('div'); d.appendChild(el('span', 'k', k + ': ')); d.appendChild(el('strong', '', v)); meta.appendChild(d); });
    inv.appendChild(meta);

    const table = el('table', 'inv-table');
    const thead = el('thead');
    const hr = el('tr');
    [t('item'), t('batch'), t('exp'), t('qty'), 'MRP', 'GST%', t('amount')].forEach(h => hr.appendChild(el('th', '', h)));
    thead.appendChild(hr);
    table.appendChild(thead);
    const tbody = el('tbody');
    bill.lines.forEach(l => {
      const tr = el('tr');
      [l.name, l.batch || '—', l.expiry || '—', `${formatQty(l.qty)}${l.unit === 'tab' ? ' ' + t('tablet') : ''}`,
        money(l.price), `${l.gstRate === undefined ? '' : l.gstRate}%`, money(l.amount)].forEach((c, i) => tr.appendChild(el('td', i >= 3 ? 'num' : '', c)));
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    inv.appendChild(table);

    const sums = el('dl', 'inv-sums');
    const sum = (k, v, cls) => { sums.appendChild(el('dt', cls || '', k)); sums.appendChild(el('dd', cls || '', v)); };
    if (bill.subtotal !== undefined) {
      sum(t('subtotal'), money(bill.subtotal));
      if (bill.discountAmount) sum(`${t('discount')}${bill.discount && bill.discount.type === 'percent' ? ` (${bill.discount.value}%)` : ''}`, '−' + money(bill.discountAmount));
      sum(t('taxable'), money(bill.taxable));
      sum('CGST', money(bill.cgst));
      sum('SGST', money(bill.sgst));
      sum(t('roundOff'), money(bill.roundOff || 0));
    }
    sum(t('total'), money(bill.total), 'grand');
    inv.appendChild(sums);
    inv.appendChild(el('p', 'inv-thanks', t('thankYou')));
    return inv;
  }

  // "Dawai kaise lein" slip in Hindi + simple English: one row per medicine that has a dosage.
  // Large text for elderly patients. Returns null if no line has a dosage.
  function buildSlip(bill) {
    const lines = bill.lines.filter(l => l.dosage);
    if (!lines.length) return null;
    const slip = el('div', 'slip');
    slip.appendChild(el('div', 'slip-title', 'दवाई कैसे लें · How to take your medicines'));
    if (bill.customer) slip.appendChild(el('div', 'slip-for', bill.customer));
    lines.forEach(l => {
      const d = l.dosage;
      const row = el('div', 'slip-row');
      row.appendChild(el('div', 'slip-name', l.name));
      const times = el('div', 'slip-times');
      [['morning', 'सुबह', 'Morning', d.morning], ['afternoon', 'दोपहर', 'Afternoon', d.afternoon], ['night', 'रात', 'Night', d.night]]
        .forEach(([kind, hi, en, n]) => {
          const cell = el('div', n ? 'slip-time' : 'slip-time off');
          cell.appendChild(icon(kind, 34));
          cell.appendChild(el('div', 'slip-count', n ? formatQty(n) : '—'));
          cell.appendChild(el('div', 'slip-label', `${hi} / ${en}`));
          times.appendChild(cell);
        });
      row.appendChild(times);
      const food = { before: 'खाने से पहले · Before food', after: 'खाने के बाद · After food', empty: 'खाली पेट · Empty stomach' };
      const extra = el('div', 'slip-extra');
      if (d.food) { const f = el('span', 'slip-food'); f.appendChild(icon('food', 26)); f.appendChild(el('span', '', food[d.food])); extra.appendChild(f); }
      if (d.days) extra.appendChild(el('span', 'slip-days', `${d.days} दिन · ${d.days} days`));
      if (d.note) extra.appendChild(el('span', 'slip-note', d.note));
      row.appendChild(extra);
      slip.appendChild(row);
    });
    slip.appendChild(el('p', 'slip-advice', 'डॉक्टर की सलाह के अनुसार · As advised by your doctor'));
    return slip;
  }

  // Show the invoice, the dosage slip and (for UPI) the pay link + QR in the "saved" card.
  function showSavedInvoice(bill) {
    const box = $('saved-invoice');
    if (!box) return;
    clear(box);
    box.appendChild(buildInvoice(bill));
    const slip = buildSlip(bill);
    if (slip) box.appendChild(slip);
    const upi = $('upi-box');
    if (upi) {
      clear(upi);
      const st = state.settings || {};
      upi.hidden = !(bill.paymentMode === 'upi' && st.upiId);
      if (!upi.hidden) {
        const link = upiLink(bill);
        const a = el('a', 'btn btn-primary upi-link', t('payUpi'));
        a.href = link;
        upi.appendChild(a);
        upi.appendChild(el('p', 'upi-id', `UPI: ${st.upiId}`));
        const qr = qrCanvas(link);
        if (qr) upi.appendChild(qr);
      }
    }
  }

  // upi://pay?pa=<upiId>&pn=<shopName>&am=<total>&cu=INR&tn=Bill <no>
  function upiLink(bill) {
    const st = state.settings || {};
    const q = [['pa', st.upiId], ['pn', st.shopName || 'Pharmi'], ['am', bill.total.toFixed(2)], ['cu', 'INR'], ['tn', `Bill ${bill.billNo}`]]
      .map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
    return 'upi://pay?' + q;
  }

  // Draw a QR code for a link on a <canvas> (vendored qrcode-generator; no network). null if unavailable.
  function qrCanvas(text) {
    if (typeof window.qrcode !== 'function') return null;
    try {
      const qr = window.qrcode(0, 'M');
      qr.addData(text);
      qr.make();
      const n = qr.getModuleCount(), scale = 5, pad = 4;
      const canvas = el('canvas', 'upi-qr');
      canvas.width = canvas.height = (n + pad * 2) * scale;
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', t('upiQr'));
      const g = canvas.getContext && canvas.getContext('2d');
      if (!g) return null;
      g.fillStyle = '#fff'; g.fillRect(0, 0, canvas.width, canvas.height);
      g.fillStyle = '#000';
      for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) g.fillRect((c + pad) * scale, (r + pad) * scale, scale, scale);
      return canvas;
    } catch (e) { return null; }
  }

  // Print the saved bill (invoice + dosage slip) on A5 or 80 mm paper.
  function printBill() {
    if (!state.saved) return say(state.lines.length ? t('printNeedsSave') : t('billEmpty'));
    const area = $('print-area');
    clear(area);
    area.className = 'print-area paper-' + ((state.settings && state.settings.paper) === '80mm' ? '80mm' : 'a5');
    area.appendChild(buildInvoice(state.saved));
    const slip = buildSlip(state.saved);
    if (slip) area.appendChild(slip);
    if (micCtl) micCtl.stop('dialog');
    if (typeof window.print === 'function') window.print();
    return say(t('printing'), true);
  }

  /* ================================================================ *
   * Shop settings (Today tab)
   * ================================================================ */

  const SETTING_FIELDS = ['shopName', 'address', 'phone', 'drugLicenceNo', 'gstin', 'upiId', 'defaultGstRate', 'paper'];

  async function loadSettings() {
    const res = await api('/api/settings');
    if (res.status === 200) state.settings = res.data;
    SETTING_FIELDS.forEach(k => { const input = $('set-' + k); if (input) input.value = state.settings[k] === undefined ? '' : String(state.settings[k]); });
    render();
  }

  async function saveSettings() {
    const body = {};
    SETTING_FIELDS.forEach(k => { const input = $('set-' + k); if (input) body[k] = input.value; });
    body.defaultGstRate = Number(body.defaultGstRate);
    const res = await api('/api/settings', { method: 'PUT', body });
    if (res.status !== 200) { UI.showToast(res.data.error || t('error'), 'error'); return; }
    state.settings = res.data;
    UI.showToast(t('settingsSaved'), 'ok');
    render();
  }

  // A snapshot of the bill for tests and debugging.
  function getBill() {
    return {
      lines: state.lines.map(l => ({
        id: l.item.id, name: displayName(l.item), qty: l.qty, unit: l.unit, price: l.item.price, amount: lineAmount(l)
      })),
      total: billTotal(),
      questions: state.questions.map(q => ({
        type: q.type, prompt: promptFor(q), options: (q.options || []).map(o => `${displayName(o)} (${o.id})`)
      })),
      saved: state.saved ? { billNo: state.saved.billNo, total: state.saved.total } : null,
      cheaper: state.lines.filter(l => l.subs && l.subs.length)
        .map(l => `${displayName(l.item)} -> ${displayName(l.subs[0])} saves ${money(l.subs[0].saves)}/${l.subs[0].per}`),
      warnings: state.warnings.map(warningText),
      reply: $('reply').textContent,
      doctor: state.doctor, paymentMode: state.paymentMode, discount: state.discount,
      totals: state.lines.length ? computeTotals() : null,
      dosages: state.lines.filter(l => l.dosage).map(l => `${displayName(l.item)}: ${dosageText(l.dosage)}`),
      customer: state.customer,
      stockIn: state.stockIn.map(l => ({ id: l.item.id, name: displayName(l.item), qty: l.qty, unit: l.unit, batch: l.batch, expiry: l.expiry, price: l.price })),
      newItem: state.newItem ? Object.assign({}, state.newItem, { existing: state.newItem.existing ? state.newItem.existing.id : null }) : null,
      info: state.info,
      outOfStock: state.lines.filter(l => packsNeeded(l) > l.item.stock).map(l => displayName(l.item)),
      voiceMode: voiceOut.getMode(),
      check: state.check ? { reading: state.check.reading, rows: state.check.rows.map(r => ({ spoken: r.spokenName, status: r.status,
        name: r.availability && r.availability.name, level: r.availability && r.availability.status,
        give: r.availability && r.availability.give, alternatives: r.availability ? r.availability.alternatives.map(a => a.name) : [],
        chosenAlt: r.chosenAlt && r.chosenAlt.name })) } : null,
      sheet: state.sheet ? { id: state.sheet.id, title: state.sheet.title, addedToStock: state.sheet.addedToStock,
        rows: state.sheet.rows.map(({ key, ...r }) => r) } : null
    };
  }

  /* ================================================================ *
   * Drawing the bill and questions
   * ================================================================ */

  let shownQuestions = 0;

  function render() {
    renderSteps();
    renderBill();
    renderQuestions();
    renderStockIn();
    renderNewItem();
    renderCheck();
    renderCounter();
    renderPeople();
    // A new question appeared: bring it into view.
    const box = $('questions');
    if (state.questions.length > shownQuestions && typeof box.scrollIntoView === 'function') {
      const calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      box.scrollIntoView({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' });
    }
    shownQuestions = state.questions.length;
    measureLayout();
  }

  // Tell the CSS how tall the top bar and the bottom dock really are
  // (they change with language, the caption and the typing line), so nothing hides behind them.
  function measureLayout() {
    const root = document.documentElement;
    if (!root || !root.style || typeof root.style.setProperty !== 'function') return;
    const header = document.querySelector('.topbar');
    const dock = document.querySelector('.app-dock');
    if (header && header.offsetHeight) root.style.setProperty('--topbar-h', header.offsetHeight + 'px');
    if (dock && dock.offsetHeight) root.style.setProperty('--dock-h', dock.offsetHeight + 'px');
  }

  // Grey line under a bill line's name: "2 strips · ₹34.27/strip"
  function lineMetaText(line) {
    const item = line.item;
    return `${formatQty(line.qty)} ${unitWord(item, line.unit, line.qty)} · ${money(item.price)}/${item.pack || t('pack')}`;
  }

  // Draw the bill lines. Each line is one clean row (name, grey meta line, ×qty, amount);
  // tapping it opens − qty +, "+ Dose", the dose summary and "Remove" (one row open at a time).
  // A cheaper same-salt medicine shows as a small "₹ sasta" pill that opens a one-line Switch card.
  function renderBill() {
    const list = $('bill-lines');
    clear(list);
    const has = state.lines.length > 0;
    $('bill-empty').hidden = has;
    // Nothing on the screen yet (no lines, questions, answers or cards): the centred empty look.
    const view = $('view-bill');
    if (view && view.dataset) {
      view.dataset.empty = !has && !state.questions.length && !state.info && !state.stockIn.length &&
        !state.newItem && !state.saved && !state.check ? '1' : '';
    }
    $('bill-foot').hidden = !has;
    const keys = new Set(state.lines.map(l => l.key));
    if (!keys.has(expandedKey)) expandedKey = null;
    if (!keys.has(cheaperKey)) cheaperKey = null;

    state.lines.forEach(line => {
      const item = line.item;
      const name = displayName(item);
      const short = packsNeeded(line) > item.stock;                 // not enough in stock for this line
      const open = expandedKey === line.key;
      const sub = line.subs && line.subs[0];
      const li = el('li', 'bill-line bill-row' + (short ? ' line-out' : '') + (open ? ' expanded' : '') + (sub ? ' has-pill' : ''));
      li.dataset.key = String(line.key);

      // The row itself is one button that opens / closes the details.
      const main = el('button', 'line-main');
      main.type = 'button';
      main.setAttribute('aria-expanded', String(open));
      main.setAttribute('aria-controls', 'line-more-' + line.key);
      const top = el('span', 'line-top');
      top.appendChild(el('span', 'line-name', name));
      if (item.rx === true) {
        const rx = el('span', 'rx-tag', 'Rx');
        rx.title = t('rxNeeded');
        top.appendChild(rx);
      }
      main.appendChild(top);
      main.appendChild(el('span', 'line-qty', '×' + formatQty(line.qty)));
      main.appendChild(el('span', 'line-amount', money(lineAmount(line))));
      main.appendChild(el('span', 'line-meta', lineMetaText(line)));
      main.addEventListener('click', () => {
        expandedKey = open ? null : line.key;
        if (doseEditKey !== null && doseEditKey !== expandedKey) doseEditKey = null;
        render();
      });
      li.appendChild(main);

      // "₹ sasta" pill on the row
      if (sub) {
        const pill = el('button', 'sasta-pill', t('sastaPill'));
        pill.type = 'button';
        pill.setAttribute('aria-expanded', String(cheaperKey === line.key));
        pill.setAttribute('aria-label', `${t('sastaPill')}: ${name}`);
        pill.addEventListener('click', () => { cheaperKey = cheaperKey === line.key ? null : line.key; render(); });
        li.appendChild(pill);
      }

      if (short) {
        li.appendChild(el('div', 'line-stock-note',
          item.stock > 0 ? t('onlyLeft', { n: formatQty(item.stock), unit: unitWord(item, 'pack', item.stock) }) : t('outOfStock')));
      }

      // "Alice 650mg Tablet — ₹1.95/tablet cheaper  [Switch]"
      if (sub && cheaperKey === line.key) {
        const chip = el('div', 'cheaper-chip');
        chip.appendChild(el('span', 'cheaper-text',
          t(sub.per === 'pack' ? 'cheaperLine' : 'cheaperLineUnit', { saves: money(sub.saves), name: displayName(sub) })));
        chip.appendChild(button('chip-btn', t('switchBtn'), () => { cheaperKey = null; return swapToCheaper(line); }));
        li.appendChild(chip);
      }

      // Opened row: − qty +, + Dose, Remove; then the dose summary and the dose editor.
      if (open) {
        const more = el('div', 'line-more');
        more.id = 'line-more-' + line.key;
        const actions = el('div', 'line-actions');
        const stepper = el('div', 'stepper');
        const minus = button('step-btn', '−', () => { setQty(line, line.qty - 1); return finishReply(); });
        minus.setAttribute('aria-label', t('decrease', { name }));
        const plus = button('step-btn', '+', () => { setQty(line, line.qty + 1); return finishReply(); });
        plus.setAttribute('aria-label', t('increase', { name }));
        stepper.appendChild(minus);
        stepper.appendChild(el('span', 'qty-val', formatQty(line.qty)));
        stepper.appendChild(plus);
        actions.appendChild(stepper);
        const dose = button('dose-edit', line.dosage ? t('editDose') : t('addDose'), () => { openDoseEditor(line); });
        dose.setAttribute('aria-label', `${line.dosage ? t('editDose') : t('addDose')}: ${name}`);
        dose.setAttribute('aria-expanded', String(doseEditKey === line.key));
        actions.appendChild(dose);
        const remove = button('line-remove', t('removeBtn'), () => { removeLine(line.key); return finishReply(); });
        remove.setAttribute('aria-label', t('removeItem', { name }));
        actions.appendChild(remove);
        more.appendChild(actions);
        const doseRow = dosageRow(line);
        if (doseRow) more.appendChild(doseRow);
        if (doseEditKey === line.key) more.appendChild(doseEditor(line));
        li.appendChild(more);
      }
      list.appendChild(li);
    });

    $('bill-total').textContent = money(billTotal());
    renderMoney();
    renderWarnings();
  }

  // Double-dose warning: one compact line above the total; tap it for the details.
  function renderWarnings() {
    const box = $('dose-warning');
    if (!box) return;
    clear(box);
    const show = state.warnings.length > 0 && state.lines.length > 0;
    box.hidden = !show;
    if (!show) { warnOpen = false; return; }
    const head = el('button', 'warn-line');
    head.type = 'button';
    head.setAttribute('aria-expanded', String(warnOpen));
    head.appendChild(svgIcon(WARN_ICON, 'warn-icon'));
    const salts = [...new Set(state.warnings.map(w => titleCase(w.ingredient)))];
    head.appendChild(el('span', 'warn-text', t('doseWarnShort', { salt: salts.join(', ') })));
    head.appendChild(svgIcon(CHEVRON_DOWN, 'warn-chev'));
    head.addEventListener('click', () => { warnOpen = !warnOpen; renderWarnings(); });
    box.appendChild(head);
    box.classList.toggle('open', warnOpen);
    if (warnOpen) {
      const details = el('div', 'warn-details');
      state.warnings.forEach(w => details.appendChild(el('p', '', warningText(w))));
      box.appendChild(details);
    }
  }

  // Draw the pending questions as big tappable buttons.
  function renderQuestions() {
    const box = $('questions');
    clear(box);
    const sheetBox = $('sheet-questions');
    if (sheetBox) clear(sheetBox);
    if (sheetBox && state.sheetConfirmNew) sheetBox.appendChild(newSheetConfirmCard());
    if (state.info) {
      const card = el('div', 'info-card');
      const head = el('div', 'info-head');
      head.appendChild(el('p', 'info-title', state.info.title));
      const close = button('info-close', '×', () => { state.info = null; render(); });
      close.setAttribute('aria-label', t('close'));
      head.appendChild(close);
      card.appendChild(head);
      const list = el('ul', 'info-list');
      state.info.rows.forEach(r => list.appendChild(el('li', '', r)));
      card.appendChild(list);
      box.appendChild(card);
    }
    state.questions.concat(state.sheetQuestions).forEach(q => {
      const card = el('div', 'question');
      const into = q.target === 'sheet' && sheetBox ? sheetBox : box;
      card.appendChild(el('p', 'question-text', promptFor(q)));
      const opts = el('div', 'question-options');

      if (q.type === 'doctor') {
        opts.appendChild(button('choice choice-skip', t('skip'), async () => {
          dropQuestion(q);
          if (q.thenConfirm) return confirmBill();
          return finishReply();
        }));
      } else if (q.type === 'customer') {
        opts.appendChild(button('choice', t('pay_cash'), async () => {
          dropQuestion(q);
          state.paymentMode = 'cash';
          if (q.thenConfirm) return confirmBill();
          return finishReply();
        }));
      } else if (q.type === 'qty') {
        [1, 2, 3, 5, 10].forEach(n => {
          opts.appendChild(button('choice q-quick', String(n), () => {
            const line = findLine(q.lineKey);
            if (line) setQty(line, n);
            return finishReply();
          }));
        });
      } else {
        q.options.forEach(item => {
          const b = button('choice choice-item', null, async () => {
            const done = await chooseOption(q, item);
            if (done !== 'done') return finishReply();
          });
          b.appendChild(el('span', 'choice-name', displayName(item)));
          const details = (q.company || q.target === 'check'
            ? [packLabel(item), money(item.price), item.stock > 0 ? `${formatQty(item.stock)} ${t('inStock')}` : t('outOfStock')]
            : q.salt
            ? [packLabel(item), money(item.price),
               item.stock > 0 ? `${formatQty(item.stock)} ${t('inStock')}` : t('outOfStock'),
               item === cheapestOf(q.options) ? t('cheapestTag') : '']
            : [item.strength, packLabel(item), money(item.price)]).filter(Boolean).join(' · ');
          b.appendChild(el('span', 'choice-meta', details));
          opts.appendChild(b);
        });
        opts.appendChild(button('choice choice-skip', t('skip'), () => {
          if (q.target === 'check' || q.target === 'sheet') return skipQuestion(q);
          dropQuestion(q);
          return finishReply();
        }));
      }
      card.appendChild(opts);
      into.appendChild(card);
    });
  }

  /* ================================================================ *
   * Microphone: tap to start, tap to stop (or hold to talk) — mic.js does the timing
   * ================================================================ */

  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  const micMode = () => (pref('micMode', 'tap') === 'hold' ? 'hold' : 'tap');

  // Listening only after a tap (or while held); stops by itself after a silence or the time limit.
  const micCtl = window.PharmiMic && SpeechRec ? window.PharmiMic.createMic({
    SpeechRec,
    settings: () => ({ mode: micMode(), silenceMs: Number(pref('micSilence', '10')) * 1000, limitMs: Number(pref('micLimit', '60')) * 1000 }),
    lang: () => (UI.getSpeechLang ? UI.getSpeechLang() : 'hi-IN'),
    beforeStart: () => { if (window.speechSynthesis) window.speechSynthesis.cancel(); },   // never talk over the chemist
    onLive: text => showHeard(text),
    onState: st => {
      state.listening = st.on;
      setMicUI(st.on, st.limitMs);
      if (st.on) { $('mic-blocked').hidden = true; voiceOut.beep('start'); }
      else { voiceOut.beep('stop'); showCaption(); }
    },
    onText: text => handleText(text),
    onError: code => {
      if (code === 'no-speech') return say(t('noSpeech'));
      if (code === 'not-allowed' || code === 'service-not-allowed') { $('mic-blocked').hidden = false; return; }
      if (code !== 'aborted') UI.showToast(t('micError', { code }), 'error');
    }
  }) : null;

  // The listening look: pulsing ring, "Listening… tap to stop", and a thin ring counting down to the limit.
  function setMicUI(on, limitMs) {
    const mic = $('mic');
    const tap = micMode() === 'tap';
    mic.classList.toggle('listening', !!on);
    const label = on ? t(tap ? 'listeningTap' : 'listening') : t(tap ? 'tapToSpeak' : 'holdToSpeak');
    $('mic-label').textContent = label;
    mic.setAttribute('aria-label', label);
    mic.setAttribute('aria-pressed', String(!!on));
    const ring = $('mic-ring');
    if (ring) {
      ring.classList.remove('counting');
      if (on) {
        ring.style.setProperty('--limit', (limitMs || 60000) + 'ms');
        void ring.getBoundingClientRect();          // restart the countdown animation
        ring.classList.add('counting');
      }
    }
  }

  // Wire up the mic button and the keys, or explain why voice is not available.
  function setupMic() {
    const mic = $('mic');
    if (!micCtl || !window.isSecureContext) {
      mic.hidden = true;
      $('mic-label').hidden = true;
      $('mic-unsupported').hidden = false;
      typeSticky = true;            // no mic: the typing line stays open
      setTyping(true, false);
      return;
    }
    setMicUI(false);
    mic.addEventListener('pointerdown', e => {
      if (e.button !== undefined && e.button !== 0) return;   // left button / touch only
      e.preventDefault();                                     // no text selection or focus jump
      if (micMode() === 'hold') micCtl.press();
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(type => mic.addEventListener(type, () => { if (micMode() === 'hold') micCtl.release(); }));
    // Tap mode: one click toggles (a tap, a screen reader, or Space / Enter on the focused mic button).
    mic.addEventListener('click', () => { if (micMode() === 'tap') micCtl.toggle(); });
    mic.addEventListener('contextmenu', e => e.preventDefault());   // no long-press menu on mobile
    mic.addEventListener('selectstart', e => e.preventDefault());

    // Space / Enter (when nothing else wants them) and Bluetooth remote keys toggle the mic on the Bill and Sheet tabs.
    const typing = el => !!el && el !== document.body && el !== mic &&
      (/^(INPUT|TEXTAREA|SELECT|BUTTON|A|SUMMARY)$/.test(el.tagName) || el.isContentEditable);
    const handleKey = phase => e => {
      if (state.view !== 'bill' && state.view !== 'sheet') return;
      if (!window.PharmiMic.isToggleKey(e)) return;
      if (!window.PharmiMic.isRemoteKey(e) && typing(document.activeElement)) return;
      // Space / Enter on the focused mic button in tap mode: its own click toggles (no double toggle).
      if (micMode() === 'tap' && document.activeElement === mic && !window.PharmiMic.isRemoteKey(e)) return;
      if (micCtl.key(e, phase)) e.preventDefault();
    };
    document.addEventListener('keydown', handleKey('down'));
    document.addEventListener('keyup', handleKey('up'));

    // Privacy: stop when the app goes to the background, a dialog opens or the window loses focus.
    document.addEventListener('visibilitychange', () => { if (document.hidden) micCtl.stop('hidden'); });
    window.addEventListener('blur', () => micCtl.stop('dialog'));
    ['lang-btn', 'voice-btn'].forEach(id => { const b = $(id); if (b) b.addEventListener('click', () => micCtl.stop('dialog')); });
  }

  /* ================================================================ *
   * "Kitna hua?" counter: the total while the chemist calculates; sales save themselves
   * ================================================================ */

  // Settings kept on this device (Settings card): main screen, auto-save seconds, rounding, mic.
  const PREFS = { mainScreen: 'counter', autoSaveSec: '60', round: '1', micMode: 'tap', micSilence: '10', micLimit: '60' };
  function pref(key, fallback) {
    try { const v = window.localStorage.getItem('pharmi_' + key); return v === null ? (fallback !== undefined ? fallback : PREFS[key]) : v; }
    catch (e) { return fallback !== undefined ? fallback : PREFS[key]; }
  }
  function setPref(key, value) { try { window.localStorage.setItem('pharmi_' + key, String(value)); } catch (e) { /* storage blocked */ } }

  // The counter is the main screen unless Settings say "Bill"; a "Bill do" conversion uses the bill screens.
  const counterActive = () => pref('mainScreen') !== 'bill' && state.view !== 'sheet' && !state.saved &&
    state.step === 'bill' && !state.convertFrom && !state.check;

  // Exact sum of the lines; the shown total (nearest ₹1, or paise with "none"); the rounded one (₹5 / ₹10).
  function counterTotals() {
    const exact = state.lines.reduce((a, l) => a + lineAmount(l), 0);
    const mode = pref('round');
    const C = window.PharmiCounter;
    const shown = C ? C.roundTotal(exact, mode === 'none' ? 'none' : '1') : exact;
    const rounded = C ? C.roundTotal(exact, mode) : exact;
    return { exact, shown, rounded, approx: (mode === '5' || mode === '10') && rounded !== shown };
  }
  const rupees = n => '₹' + (Number.isInteger(n) ? n.toLocaleString('en-IN') : n.toFixed(2));

  // "₹267" on screen, "दो सौ सड़सठ" aloud (the total is not sensitive).
  function counterTotalPart() {
    const tot = counterTotals();
    const amount = tot.approx ? tot.rounded : Math.round(tot.shown);
    const lang = UI.getLang();
    const words = window.PharmiCounter ? window.PharmiCounter.numberWords(amount, lang === 'hinglish' ? 'hi' : lang) : String(amount);
    return { text: (tot.approx ? '≈ ' : '') + rupees(tot.approx ? tot.rounded : tot.shown), speech: lang === 'en' ? amount + ' rupees' : words };
  }

  // An item whose stock left is only expired: never auto-saved (the red warning waits for the chemist).
  function sellableOf(item) {
    const now = Date.now();
    const batches = Array.isArray(item.batches) ? item.batches : (item.stock > 0 ? [{ expiry: item.expiry, qty: item.stock }] : []);
    return batches.filter(b => {
      const m = /^(\d{4})-(\d{1,2})/.exec(b.expiry || '');
      return !m || new Date(+m[1], +m[2], 0).getTime() >= now - 86400000;
    }).reduce((a, b) => a + (Number(b.qty) || 0), 0);
  }
  const expiredLines = () => state.lines.filter(l => packsNeeded(l) > sellableOf(l.item) + 1e-9 && l.item.stock >= packsNeeded(l));

  // Saves a quick sale when the counter rules say so (public/counter.js).
  const autoSave = window.PharmiCounter ? window.PharmiCounter.createAutoSave({
    settings: () => { const ms = Number(pref('autoSaveSec')) * 1000 || 60000; return { idleMs: ms, pendingMs: ms }; },
    status: () => ({ lines: counterActive() ? state.lines.length : 0, pending: state.questions.length, expired: expiredLines().length }),
    // From the inactivity timer the save waits its turn behind anything being said; otherwise it runs at once.
    save: opts => (opts.reason === 'idle' ? enqueue(() => saveQuick(opts)) : saveQuick(opts)),
    onBlocked: reason => { if (reason === 'expired') render(); }
  }) : null;

  let lastLinesKey = '';
  // Draw the counter: big total, small lines, red expired warning, top-seller chips.
  function renderCounter() {
    const card = $('counter-card');
    if (!card) return;
    renderModeLabels();
    const active = counterActive();
    const key = state.lines.map(l => l.item.id + ':' + l.qty + ':' + l.unit).join('|');
    if (active && autoSave && key !== lastLinesKey) { if (state.lines.length) autoSave.changed(); }
    lastLinesKey = key;
    if (!active) return;
    const tot = counterTotals();
    $('counter-total').textContent = rupees(tot.shown);
    $('counter-approx').hidden = !tot.approx;
    $('counter-approx').textContent = '≈ ' + rupees(tot.rounded);
    const list = $('counter-lines');
    clear(list);
    const expired = expiredLines();
    state.lines.forEach(line => {
      const bad = expired.includes(line);
      const li = el('li', bad ? 'counter-line expired' : 'counter-line');
      li.appendChild(el('span', 'cl-name', displayName(line.item)));
      li.appendChild(el('span', 'cl-qty', '× ' + formatQty(line.qty) + (line.unit === 'tab' ? ' ' + t('tablet') : '')));
      li.appendChild(el('span', 'cl-amount', money(lineAmount(line))));
      const x = button('cl-remove', '×', () => { removeLine(line.key); return finishReply(); });
      x.setAttribute('aria-label', t('removeItem', { name: displayName(line.item) }));
      li.appendChild(x);
      list.appendChild(li);
    });
    const warn = $('counter-expired');
    warn.hidden = !expired.length;
    warn.textContent = expired.length ? '🔴 ' + t('counterExpired', { names: expired.map(l => shortName(l.item)).join(', ') }) : '';
    const dose = $('counter-warn');
    dose.hidden = !state.warnings.length || !state.lines.length;
    dose.textContent = state.warnings.length ? '⚠️ ' + state.warnings.map(warningText).join(' · ') : '';
    $('counter-empty').hidden = state.lines.length > 0;
    $('btn-counter-next').disabled = !state.lines.length;
    $('btn-counter-bill').disabled = !state.lines.length;
  }

  // First tab and screen title: "Total" / "Kitna hua?" / "कितना हुआ?" on the counter, else "Bill".
  function renderModeLabels() {
    const tab = $('tab-bill-label');
    if (tab) tab.textContent = t(pref('mainScreen') === 'bill' ? 'tabBill' : 'tabCounter');
    const title = $('counter-title');
    if (title) title.textContent = t('tabCounter');
  }

  // Top sellers as one-tap chips (the server counts what sold most).
  async function loadTopSellers() {
    const box = $('counter-chips');
    if (!box) return;
    const res = await api('/api/top-sellers?limit=8');
    clear(box);
    (res.status === 200 ? res.data.items : []).forEach(({ item }) => {
      const b = button('top-chip', shortName(item), () => { addLine(item, 1, 'pack'); return finishReply(); });
      b.setAttribute('aria-label', t('addOne', { name: displayName(item) }));
      box.appendChild(b);
    });
  }

  // "Agla" / "next" / "ho gaya" / the "Agla customer" button: save this sale now.
  async function counterNext() {
    if (!state.lines.length) { render(); return say(t('counterNothing')); }
    if (state.questions.length) { render(); return say(spokenPrompt(state.questions[0])); }
    if (expiredLines().length) { render(); return say(t('counterExpired', { names: expiredLines().map(l => shortName(l.item)).join(', ') }), false, true); }
    await autoSave.next();
  }

  // Save the counter as a quick sale (type "quick", cash, no customer bill). skipPending: an unanswered
  // question is dropped with its item ("1 item skipped"). Resolves to true when saved.
  async function saveQuick(opts) {
    if (!counterActive() || !state.lines.length) return false;
    let skipped = 0;
    if (opts && opts.skipPending && state.questions.length) {
      skipped = state.questions.length;
      const waiting = new Set(state.questions.filter(q => q.type === 'qty').map(q => q.lineKey));
      state.lines = state.lines.filter(l => !waiting.has(l.key));
      state.questions = [];
    }
    if (!state.lines.length) { render(); return false; }
    const body = { type: 'quick', lines: state.lines.map(l => ({ id: l.item.id, qty: l.qty, unit: l.unit })) };
    const res = await api('/api/bills', { method: 'POST', body });
    if (res.status === 201) {
      state.lines = [];
      state.questions = [];
      clearInsights();
      expandedKey = cheaperKey = doseEditKey = null;
      stockDirty = true;
      render();
      state.lastQuick = { bill: res.data, at: Date.now() };
      showSaleToast(res.data, skipped);
      loadTopSellers();
      if (state.view === 'today') loadToday();
      return true;
    }
    if (res.status === 409) { UI.showToast(res.data.error, 'warn'); render(); return false; }
    UI.showToast(t('saveFailed'), 'error');
    return false;
  }

  // "Saved ₹267 · Undo · Bill do" for 10 seconds.
  let saleToastTimer = null;
  function showSaleToast(bill, skipped) {
    const box = $('sale-toast');
    clear(box);
    box.appendChild(el('span', 'sale-text', t('saleSaved', { total: rupees(bill.total) }) + (skipped ? ' · ' + t('itemsSkipped', { n: skipped }) : '')));
    box.appendChild(button('sale-btn', t('undo'), () => undoSale(bill)));
    box.appendChild(button('sale-btn', t('billDo'), () => billFromSale(bill)));
    box.hidden = false;
    clearTimeout(saleToastTimer);
    saleToastTimer = setTimeout(() => { box.hidden = true; }, 10000);
  }

  // Undo: the sale is deleted and its stock goes back.
  async function undoSale(bill) {
    if (state.lastQuick && state.lastQuick.bill.billNo === bill.billNo) state.lastQuick = null;
    const res = await api('/api/bills/' + encodeURIComponent(bill.billNo), { method: 'DELETE' });
    $('sale-toast').hidden = true;
    if (res.status !== 200) { UI.showToast(res.data.error || t('error'), 'error'); return; }
    stockDirty = true;
    UI.showToast(t('saleUndone', { total: rupees(bill.total) }), 'ok');
    loadTopSellers();
    if (state.view === 'today') loadToday();
  }

  // "Bill do": the saved quick sale opens in Checkout as a customer bill (same sale; stock is not taken twice).
  async function billFromSale(bill) {
    $('sale-toast').hidden = true;
    const items = await Promise.all(bill.lines.map(l => api('/api/stock/' + encodeURIComponent(l.id))));
    resetBill();
    bill.lines.forEach((l, i) => { if (items[i].status === 200) addLine(items[i].data, l.qty, l.unit || 'pack'); });
    if (!state.lines.length) return;
    state.convertFrom = bill.billNo;
    state.step = 'checkout';
    UI.setView('bill');
    render();
  }

  // Settings: main screen, auto-save, rounding, mic mode, silence and time limit.
  function setupCounterSettings() {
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
      if (!sel) return;
      sel.value = pref(key);
      sel.addEventListener('change', () => { setPref(key, sel.value); render(); });
    });
  }

  /* ================================================================ *
   * Voice commands: one router for the whole app (table in parser.js)
   * ================================================================ */

  // Destructive commands ("naya bill", "sab hatao", "reset") wait 10 s for "haan".
  const confirmCtl = P.createConfirm({ ms: 10000 });
  // Commands with something to fill in: the order flow below already handles them.
  const PASS_THROUGH = new Set(['customer', 'doctor', 'payment', 'discount', 'stockQuery', 'stockIn']);
  // Tests can stand in for location.assign (it cannot be replaced in a browser).
  const assignUrl = url => (window.PharmiTestHooks && window.PharmiTestHooks.assign ? window.PharmiTestHooks.assign(url) : window.location.assign(url));
  const isStandalone = () => !!((window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone);

  // An instant on-screen confirmation for every command.
  const feedback = text => UI.showToast(text, 'info');

  // Run one recognised command. Returns after the reply.
  async function runVoiceCommand(r) {
    const a = r.action;
    if (a === 'mode') return setVoiceMode(r.mode, 'voice');
    if (a === 'help') { openHelp(); return say(t('helpSay')); }
    if (a === 'tab') return openTab(r.view);
    if (a === 'camera') { feedback('📷 ' + t('cameraMissing')); return say(t('cameraMissing')); }
    if (r.destructive) {
      if (a === 'newBill' && !state.lines.length) { resetBill(); feedback(t('newBill')); return say(t('newBill')); }
      confirmCtl.ask(r);
      UI.showToast('⚠️ ' + t('confirmAsk'), 'warn');
      return say(t('confirmAsk'));
    }
    if (a === 'expiry') { feedback('🔔 ' + t('alertsTitle')); return openAlerts(true); }
    if (a === 'expiryShare') return shareExpiry();
    if (a === 'today') { feedback('📊 ' + t('cmd_today')); return todayCmd(); }
    if (a === 'check') { UI.setView('bill'); return startCheck(''); }
    UI.setView('bill');
    if (a === 'total') return sayTotal();
    if (a === 'bill') return openBillCmd();
    if (a === 'save') { feedback('💾 ' + t('cmdSaving')); return counterActive() ? counterNext() : saveBillCmd(); }
    if (a === 'next') {
      if (counterActive()) return counterNext();
      if (state.saved) { resetBill(); feedback(t('newBill')); return say(t('newBill')); }
      return saveBillCmd();
    }
    if (a === 'undo') return undoCmd();
    if (a === 'print') { feedback('🖨️ ' + t('printing')); return afterSaving('print'); }
    if (a === 'whatsapp') { feedback('💬 ' + t('whatsappPreparing')); return afterSaving('whatsapp'); }
  }

  // A destructive command after "haan".
  async function runConfirmed(r) {
    if (r.action === 'newBill') { resetBill(); feedback(t('cancelled')); return say(t('cancelled')); }
    if (r.action === 'reset') {
      const res = await api('/api/reset', { method: 'POST' });
      if (res.status !== 200) { UI.showToast(res.data.error || t('error'), 'error'); return; }
      resetBill();
      stockDirty = true;
      if (state.view === 'today') loadToday();
      UI.showToast(t('resetDone'), 'ok');
      return say(t('resetDone'));
    }
  }

  function sayTotal() {
    if (!state.lines.length) return say(t('billEmpty'));
    if (counterActive()) { const part = counterTotalPart(); feedback(t('totalSay', { total: part.text })); return say([part]); }
    const text = t('totalSay', { total: money(billTotal()) });
    feedback(text);
    return say(text);
  }

  // "Bill banao": Checkout for the current sale, or for the quick sale just saved.
  async function openBillCmd() {
    if (state.lines.length) {
      if (counterActive()) { autoSave.reset(); state.step = 'checkout'; render(); }
      else if (state.step !== 'checkout') await goCheckout();
      feedback('🧾 ' + t('cmdBillOpen'));
      return say(t('cmdBillOpen'));
    }
    if (state.lastQuick && Date.now() - state.lastQuick.at < 30 * 60000) {
      await billFromSale(state.lastQuick.bill);
      feedback('🧾 ' + t('cmdBillOpen'));
      return say(t('cmdBillOpen'));
    }
    return say(t('billEmpty'));
  }

  function saveBillCmd() {
    if (state.saved) return say(t('alreadySaved'));
    if (!state.lines.length) return say(t('billEmpty'));
    return confirmBill();
  }

  // "Undo": the quick sale saved in the last 10 s, else the last line added.
  async function undoCmd() {
    if (state.lastQuick && Date.now() - state.lastQuick.at <= 10000) {
      const sale = state.lastQuick.bill;
      state.lastQuick = null;
      await undoSale(sale);
      return say(t('saleUndone', { total: rupees(sale.total) }));
    }
    if (state.lines.length) return runCommand('removeLast');
    return say(t('nothingToUndo'));
  }

  // "Print karo" / "WhatsApp bhejo": save first when needed (questions are asked as usual), then act.
  async function afterSaving(action) {
    if (state.saved) return action === 'print' ? printBill() : shareBill();
    state.afterSave = action;
    if (state.lines.length) return confirmBill();
    if (state.lastQuick && Date.now() - state.lastQuick.at < 30 * 60000) {
      await billFromSale(state.lastQuick.bill);
      return confirmBill();
    }
    state.afterSave = null;
    return say(t('billEmpty'));
  }

  // The bill on WhatsApp: open the link here; an installed app (or a blocked link) gets a big button.
  function shareBill() {
    return openShare($('btn-whatsapp').href);
  }
  function openShare(url) {
    const how = P.shareLink(url, { standalone: isStandalone(), assign: assignUrl });
    if (how === 'opened') { feedback('💬 ' + t('whatsappReady')); return; }
    $('share-link').href = url;
    openModal('share-sheet');
    say(t('pressButton'));
  }

  // Today's summary (sensitive: sales).
  async function todayCmd() {
    const res = await api('/api/bills/today');
    if (res.status !== 200) { UI.showToast(res.data.error || t('error'), 'error'); return; }
    UI.setView('today');
    const d = res.data;
    return say(t('todaySay', { total: money(d.total), n: d.count, quick: d.quickCount || 0 }), false, true);
  }

  // "Stock kholo", "aaj kholo", "settings kholo" ...
  function openTab(view) {
    const target = view === 'settings' ? 'today' : view;
    UI.setView(target);
    const names = { bill: pref('mainScreen') === 'bill' ? t('tabBill') : t('tabCounter'), stock: t('tabStock'), today: t('tabToday'), sheet: t('tabSheet'), settings: t('settingsTitle') };
    feedback(names[view] || view);
    if (view === 'settings') {
      const card = $('settings-card');
      if (card && card.scrollIntoView) setTimeout(() => card.scrollIntoView({ block: 'start' }), 50);
    }
  }

  // ---- Sheets (help, alerts, share): one open at a time; opening one stops the mic (a dialog) ----
  function openModal(id) {
    ['help-sheet', 'alerts-sheet', 'share-sheet'].forEach(x => { $(x).hidden = x !== id; });
    $('modal-backdrop').hidden = false;
    if (micCtl) micCtl.stop('dialog');
    const close = $(id).querySelector('.modal-close');
    if (close) close.focus();
  }
  function closeModals() {
    ['help-sheet', 'alerts-sheet', 'share-sheet'].forEach(x => { $(x).hidden = true; });
    $('modal-backdrop').hidden = true;
  }

  // The "Voice commands" sheet: every command, grouped; tap one to run it.
  function openHelp() {
    const box = $('help-list');
    clear(box);
    P.helpGroups().forEach(g => {
      box.appendChild(el('h3', 'help-group', t('helpGroup_' + g.group)));
      const list = el('div', 'help-items');
      g.items.forEach(item => {
        const label = t('cmd_' + item.action) +
          (item.view ? ': ' + (item.view === 'settings' ? t('settingsTitle') : item.view === 'bill' ? t('tabCounter') : t('tab' + item.view.charAt(0).toUpperCase() + item.view.slice(1))) : '') +
          (item.mode ? ': ' + t('mode_' + item.mode) : '');
        const b = button('help-item', null, () => { closeModals(); return processText(item.example); });
        b.appendChild(el('span', 'help-say', '“' + item.example + '”'));
        b.appendChild(el('span', 'help-what', label));
        list.appendChild(b);
      });
      box.appendChild(list);
    });
    openModal('help-sheet');
  }

  // The alert centre: expired and expiring batches (90 days) and low stock. The summary is sensitive.
  let lastAlerts = null;
  async function openAlerts(speak) {
    const [exp, low] = await Promise.all([api('/api/expiring?days=90&limit=50'), api('/api/lowstock?limit=30')]);
    const items = exp.status === 200 ? exp.data.items : [];
    const lows = low.status === 200 ? low.data.items : [];
    const expired = items.filter(x => x.daysLeft < 0), soon = items.filter(x => x.daysLeft >= 0);
    lastAlerts = { expired, soon, lows };
    const box = $('alerts-body');
    clear(box);
    const section = (title, rows, line) => {
      box.appendChild(el('h3', 'help-group', `${title} (${rows.length})`));
      const ul = el('ul', 'alert-list');
      if (!rows.length) ul.appendChild(el('li', 'list-empty', '—'));
      rows.forEach(x => ul.appendChild(el('li', '', line(x))));
      box.appendChild(ul);
    };
    section('🔴 ' + t('alertsExpired'), expired, x => `${displayName(x)} · ${x.batch || '—'} · ${monthYear(x.expiry)} · ${formatQty(x.batchQty || x.stock)}`);
    section('🟠 ' + t('alertsSoon'), soon, x => `${displayName(x)} · ${x.batch || '—'} · ${monthYear(x.expiry)} (${t('daysLeft', { n: x.daysLeft })})`);
    section('⚠️ ' + t('alertsLow'), lows, x => `${displayName(x)} · ${formatQty(x.stock)} ${t('inStock')}`);
    openModal('alerts-sheet');
    if (speak) say(t('alertsSay', { expired: expired.length, soon: soon.length, low: lows.length }), false, true);
  }

  // "Expiry report WhatsApp karo": the same list as text on WhatsApp.
  async function shareExpiry() {
    feedback('💬 ' + t('whatsappPreparing'));
    if (!lastAlerts) await openAlerts(false);
    const a = lastAlerts;
    const lines = [t('expiryReportTitle') + ' — ' + new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }), ''];
    const add = (title, rows, line) => { if (rows.length) { lines.push(title); rows.forEach(x => lines.push('• ' + line(x))); lines.push(''); } };
    add(t('alertsExpired'), a.expired, x => `${displayName(x)} ${x.batch ? '(' + x.batch + ') ' : ''}${monthYear(x.expiry)}`);
    add(t('alertsSoon'), a.soon, x => `${displayName(x)} ${x.batch ? '(' + x.batch + ') ' : ''}${monthYear(x.expiry)}`);
    if (!a.expired.length && !a.soon.length) lines.push(t('alertsNone'));
    return openShare('https://wa.me/?text=' + encodeURIComponent(lines.join('\n').trim()));
  }

  /* ================================================================ *
   * First load, demo shop details
   * ================================================================ */

  // "Load demo shop details": only name and address; licence, GSTIN and UPI stay for the shop to fill.
  const DEMO_SHOP = { shopName: 'Shivam Pharma', address: 'Tohana, Haryana' };

  // Show "Loading medicines…" until /api/health answers; after 10 s show the server-down message + Retry.
  let bootRun = 0;
  async function bootCheck() {
    const run = ++bootRun;
    const boot = $('boot');
    if (!boot) return;
    boot.hidden = false;
    $('boot-loading').hidden = false;
    $('boot-error').hidden = true;
    const until = Date.now() + 10000;
    while (run === bootRun && Date.now() < until) {
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), Math.max(500, until - Date.now())) : null;
      try {
        const res = await fetch(API + '/api/health', ctrl ? { signal: ctrl.signal } : undefined);
        clearTimeout(timer);
        if (res.ok) {
          if (run !== bootRun) return;
          boot.hidden = true;
          if (state.settings && !state.settings.shopName) loadSettings();   // settings may have failed before the server was up
          return;
        }
      } catch (e) { clearTimeout(timer); }
      await new Promise(r => setTimeout(r, 1000));
    }
    if (run !== bootRun) return;
    $('boot-loading').hidden = true;
    $('boot-error').hidden = false;
  }

  /* ================================================================ *
   * Voice privacy: Normal / Discreet / Silent (header button, voice commands, Settings)
   * ================================================================ */

  const MODE_ICON = { normal: '🔊', discreet: '🤫', silent: '🔇' };

  // Switch the reply mode. how: "voice" (said), "cycle" / "menu" (header), "settings".
  // Always confirmed on screen; spoken only when switching back to Normal by voice.
  function setVoiceMode(mode, how) {
    voiceOut.setMode(mode);
    renderVoiceControls();
    const msg = `${MODE_ICON[mode]} ${t('modeToast_' + mode)}`;
    UI.showToast(msg, 'info');
    if (how === 'voice' && mode === 'normal') say(t('modeSpoken_normal'));
    else if (how === 'voice') say(msg, true);
  }

  function renderVoiceControls() {
    const mode = voiceOut.getMode();
    const btn = $('voice-btn');
    if (btn) {
      btn.dataset.mode = mode;
      btn.setAttribute('aria-label', t('voiceBtn', { mode: t('mode_' + mode) }));
      btn.title = t('voiceBtn', { mode: t('mode_' + mode) });
    }
    document.querySelectorAll('#voice-menu [data-voice-mode]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.voiceMode === mode)));
    document.querySelectorAll('input[name="voice-mode"]').forEach(r => { r.checked = r.value === mode; });
    const beep = $('set-beep');
    if (beep) beep.checked = voiceOut.getBeep();
  }

  // Header button: tap cycles Normal -> Discreet -> Silent; a long press (or right click) opens a small menu.
  function setupVoiceControls() {
    const btn = $('voice-btn'), menu = $('voice-menu');
    if (btn && menu) {
      let timer = null, longPressed = false;
      const openMenu = open => { menu.hidden = !open; btn.setAttribute('aria-expanded', String(open)); };
      btn.addEventListener('pointerdown', () => {
        longPressed = false;
        clearTimeout(timer);
        timer = setTimeout(() => { longPressed = true; openMenu(true); }, 550);
      });
      ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => btn.addEventListener(ev, () => clearTimeout(timer)));
      btn.addEventListener('contextmenu', e => { e.preventDefault(); openMenu(true); longPressed = true; });
      btn.addEventListener('click', () => {
        if (longPressed) { longPressed = false; return; }
        if (!menu.hidden) { openMenu(false); return; }
        const modes = voiceOut.MODES || ['normal', 'discreet', 'silent'];
        setVoiceMode(modes[(modes.indexOf(voiceOut.getMode()) + 1) % modes.length], 'cycle');
      });
      btn.addEventListener('keydown', e => { if (e.key === 'ArrowDown') { e.preventDefault(); openMenu(true); } });
      menu.querySelectorAll('[data-voice-mode]').forEach(b => b.addEventListener('click', () => {
        setVoiceMode(b.dataset.voiceMode, 'menu');
        openMenu(false);
        btn.focus();
      }));
      document.addEventListener('pointerdown', e => {
        if (!menu.hidden && !menu.contains(e.target) && !btn.contains(e.target)) openMenu(false);
      });
      document.addEventListener('keydown', e => { if (e.key === 'Escape' && !menu.hidden) { openMenu(false); btn.focus(); } });
    }
    document.querySelectorAll('input[name="voice-mode"]').forEach(r => r.addEventListener('change', () => {
      if (r.checked) setVoiceMode(r.value, 'settings');
    }));
    const beep = $('set-beep');
    if (beep) beep.addEventListener('change', () => { voiceOut.setBeep(beep.checked); if (beep.checked) voiceOut.beep('ok'); });
    renderVoiceControls();
  }

  /* ================================================================ *
   * Parchi check: read a prescription, see what is in stock, then bill it
   * ================================================================ */

  // state.check = { reading, rows: [{ key, spokenName, strength, qty, unit, status, availability, chosenAlt }] }
  let nextCheckKey = 1;

  async function startCheck(rest) {
    if (state.saved) resetBill();
    state.check = { reading: true, rows: [] };
    state.questions = state.questions.filter(q => q.target !== 'check');
    state.info = null;
    state.step = 'bill';
    if (rest) return addCheckItems(rest);
    render();
    return say(t('checkStartSay'));
  }

  // One utterance while reading: every medicine in it goes on the check list (not the bill).
  async function addCheckItems(text) {
    const segs = P.parse(text).filter(sg => sg.spokenName);
    if (!segs.length) return say(t('notUnderstood'));
    const res = await api('/api/check-availability', { method: 'POST', body: { items: segs.map(sg => ({
      spokenName: sg.spokenName, strength: sg.strength, maker: sg.maker || '', company: sg.company || '',
      qty: sg.qtyMissing ? null : sg.qty, unit: sg.unit })) } });
    if (res.status !== 200) { UI.showToast(res.data.error || t('error'), 'error'); return; }
    res.data.results.forEach((r, i) => {
      const sg = segs[i];
      const row = { key: nextCheckKey++, spokenName: sg.spokenName, strength: sg.strength, qty: sg.qtyMissing ? null : sg.qty,
        unit: sg.unit, status: r.status, availability: r.availability || null, chosenAlt: null };
      state.check.rows.push(row);
      if (r.status === 'choose') {
        const q = { id: nextQuestionId++, type: 'choose', target: 'check', rowKey: row.key, segment: sg, options: r.options };
        if (r.salt) q.salt = { name: r.salt, label: titleCase(r.salt) + (sg.strength ? ' ' + sg.strength : ''), total: r.options.length };
        state.questions.push(q);
      }
    });
    render();
    if (state.questions.length) return say(spokenPrompt(state.questions[0]));
    return say(t('checkAddedSay', { n: segs.length }));
  }

  // A choice was made for a row: look its availability up by id.
  async function resolveCheckRow(key, id) {
    const row = state.check && state.check.rows.find(r => r.key === key);
    if (!row) return;
    const res = await api('/api/check-availability', { method: 'POST', body: { items: [{ id, qty: row.qty }] } });
    if (res.status === 200 && res.data.results[0]) {
      row.status = 'ok';
      row.availability = res.data.results[0].availability;
    }
  }

  // Skip a check / sheet question: the row stays "not found" (check) or becomes a new item (sheet).
  async function skipQuestion(q) {
    dropQuestion(q);
    if (q.target === 'sheet') {
      const row = state.sheet.rows.find(r => r.key === q.rowKey);
      if (row) { row.isNew = true; row.itemId = ''; }
      renderSheet();
      scheduleSheetSave();
      render();
      return say(row ? sheetReadback(row) : t('sheetNext'));
    }
    const row = state.check && state.check.rows.find(r => r.key === q.rowKey);
    if (row) row.status = 'notfound';
    render();
    return checkReply();
  }

  // After a choice: the next question, "next medicine?", or the summary once reading has ended.
  function checkReply() {
    render();
    const next = state.questions.find(q => q.target === 'check');
    if (next) { say(spokenPrompt(next)); return 'done'; }
    if (state.check && state.check.reading) { say(t('checkNextSay')); return 'done'; }
    sayCheckSummary();
    return 'done';
  }

  // "Bas" / "ho gaya": reading is over; show and say the summary.
  function endCheck() {
    state.check.reading = false;
    render();
    const next = state.questions.find(q => q.target === 'check');
    if (next) return say(spokenPrompt(next));
    return sayCheckSummary();
  }

  const canGive = r => !!(r.availability && r.availability.sellable > 0);
  function checkCounts() {
    const rows = state.check ? state.check.rows : [];
    const avail = rows.filter(canGive);
    const soon = avail.filter(r => r.availability.give && r.availability.give.status === 'soon');
    const out = rows.filter(r => !canGive(r) && r.status !== 'choose');
    return { n: rows.length, ok: avail.length, soon: soon.length, out: out.length, avail, soonRows: soon, outRows: out };
  }
  const rowName = r => (r.availability ? shortName(r.availability) : titleCase(r.spokenName || ''));

  // "Teen dawai hain. Pan-D ka batch 18 din mein expire hoga, wahi pehle dijiye. Ascoril khatam hai; same salt mein Ascoril Plus hai."
  // The count is neutral; expiry, out-of-stock and same-salt details are sensitive.
  function sayCheckSummary() {
    const c = checkCounts();
    const parts = [{ text: t('sayAvail', { n: numberWord(c.ok) }) }];
    c.soonRows.forEach(r => parts.push(secret(t('sayExpSoon', { name: rowName(r), days: r.availability.give.daysLeft }))));
    c.outRows.forEach(r => {
      parts.push(secret(t(r.status === 'notfound' ? 'sayNotFound' : 'sayOut', { name: rowName(r) })));
      const alt = r.availability && r.availability.alternatives[0];
      if (alt) parts.push(secret(t('sayAlt', { alt: alt.name })));
    });
    return say(parts);
  }

  // "ek", "do", "teen" in Hinglish / Hindi; digits in English.
  function numberWord(n) {
    const words = SPOKEN_NUMBERS[UI.getLang()];
    const w = words && n >= 1 && n <= 10 ? words[n] : String(n);
    return w.charAt(0).toUpperCase() + w.slice(1);
  }

  // "Dolo mat do": take one medicine off the check. Returns true when one was removed.
  function removeCheckRow(name) {
    const key = P.phon(name);
    let best = null, bestScore = 0.7;
    state.check.rows.forEach(r => {
      const sc = Math.max(P.similarity(key, P.phon(r.spokenName || '')), r.availability ? P.similarity(key, P.phon(r.availability.brand || '')) : 0);
      if (sc > bestScore) { best = r; bestScore = sc; }
    });
    if (!best) return false;
    state.check.rows = state.check.rows.filter(r => r !== best);
    state.questions = state.questions.filter(q => !(q.target === 'check' && q.rowKey === best.key));
    render();
    say(t('checkRemoved', { name: rowName(best) }));
    return true;
  }

  // "Bill bana do" / "sab de do": what can be given goes on the bill (the server takes the
  // first-expiring batch); chosen same-salt medicines replace their row; the rest goes to "to order".
  async function checkToBill() {
    const pending = state.questions.find(q => q.target === 'check');
    if (pending) { render(); return say(spokenPrompt(pending)); }
    const plan = P.planCheckToBill(state.check.rows);
    let added = 0;
    for (const b of plan.bill) {
      const res = await api('/api/stock/' + encodeURIComponent(b.id));
      if (res.status === 200) { addLine(res.data, b.qty, b.unit); added++; }
    }
    if (plan.order.length) {
      await api('/api/reorder', { method: 'POST', body: { items: plan.order.map(o => ({ ...o, customer: state.customer })) } });
    }
    state.check = null;
    state.questions = state.questions.filter(q => q.target !== 'check');
    const lead = [{ text: t('checkBilled', { n: added }) }];
    if (plan.order.length) lead.push(secret(t('checkOrdered', { n: plan.order.length })));
    return finishReply(lead);
  }

  // "Pan-D kaunsa batch pehle dena hai?" -> "Batch PD552, December 2026 expiry, pehle wahi dijiye."
  async function answerBatch(x) {
    const res = await api('/api/check-availability', { method: 'POST', body: { items: [x] } });
    if (res.status !== 200) { UI.showToast(res.data.error || t('error'), 'error'); return; }
    const r = res.data.results[0];
    if (r.status === 'choose') {
      const q = { id: nextQuestionId++, type: 'choose', target: 'batch', segment: { spokenName: x.spokenName, strength: x.strength || '' }, options: r.options };
      state.questions.unshift(q);
      render();
      return say(spokenPrompt(q));
    }
    if (r.status !== 'ok') return say(t('notFound', { name: x.spokenName }));
    const a = r.availability;
    render();
    if (!a.give) return say(t(a.status === 'expired' ? 'batchExpiredOnly' : 'batchNone', { name: shortName(a) }), false, true);
    if (!a.give.expiry && !a.give.batch) return say(t('batchUnknown', { name: shortName(a) }), false, true);
    const exp = a.give.expiry ? monthYearLong(a.give.expiry) : '';
    return say(a.give.batch ? t('batchSay', { batch: a.give.batch, exp }) : t('batchSayNoCode', { exp }), false, true);
  }

  // "2026-12" -> "December 2026" (Hindi month names in Hindi).
  function monthYearLong(expiry) {
    const m = /^(\d{4})-(\d{1,2})/.exec(expiry || '');
    if (!m) return expiry || '';
    return new Date(+m[1], +m[2] - 1, 1).toLocaleDateString(UI.getLang() === 'hi' ? 'hi-IN' : 'en-IN', { month: 'long', year: 'numeric' });
  }

  const EXP_MARK = { expired: '🔴', soon: '🟠', watch: '🟡', ok: '✅', unknown: '' };

  // The check card: summary, one row per medicine, same-salt alternatives, "Make bill".
  function renderCheck() {
    const card = $('check-card');
    if (!card) return;
    card.hidden = !state.check;
    if (!state.check) return;
    const c = checkCounts();
    $('check-summary').textContent = t('checkSummary', { n: c.n, ok: c.ok, soon: c.soon, out: c.out });
    $('check-hint').hidden = !state.check.reading;
    const list = $('check-list');
    clear(list);
    state.check.rows.forEach(r => {
      const a = r.availability;
      const level = r.status === 'choose' && !a ? 'choose' : r.status === 'notfound' && !a ? 'notfound' : a.status;
      const li = el('li', 'check-row check-' + level);
      const top = el('div', 'check-top');
      const name = el('div', 'check-name');
      name.appendChild(el('span', 'check-title', a ? a.name : titleCase(r.spokenName || '')));
      if (a && a.rx === true) { const rx = el('span', 'rx-tag', 'Rx'); rx.title = t('rxNeeded'); name.appendChild(rx); }
      if (a && a.company) name.appendChild(el('span', 'check-company', a.company));
      top.appendChild(name);
      const unit = a ? unitWord(a, 'pack', a.sellable) : '';
      const pill = level === 'in' ? `✅ ${formatQty(a.sellable)} ${unit}`
        : level === 'low' ? `⚠️ ${t('statusLow', { n: formatQty(a.sellable) })}`
        : level === 'expired' ? `❌ ${t('statusExpired')}`
        : level === 'out' ? `❌ ${t('statusOut')}`
        : level === 'choose' ? `… ${t('statusChoose')}` : `❓ ${t('statusNotFound')}`;
      top.appendChild(el('span', 'status-pill pill-' + level, pill));
      const rm = button('check-remove', '×', () => { removeCheckRow(r.spokenName || (a && a.brand) || ''); });
      rm.setAttribute('aria-label', t('removeItem', { name: a ? a.name : r.spokenName }));
      top.appendChild(rm);
      li.appendChild(top);
      if (a) {
        const meta = el('div', 'check-meta');
        if (a.give && (a.give.batch || a.give.expiry)) {
          const g = a.give;
          const days = g.daysLeft !== null ? ` (${t('daysLeft', { n: g.daysLeft })})` : '';
          const text = (g.batch ? t('giveBatch', { batch: g.batch }) : t('giveNext')) + (g.expiry ? ` · ${t('exp')} ${monthYear(g.expiry)}${days}` : '');
          meta.appendChild(el('span', 'give exp-' + g.status, `${EXP_MARK[g.status] || ''} ${text}`.trim()));
        }
        meta.appendChild(el('span', 'check-price', money(a.price)));
        if (r.qty) meta.appendChild(el('span', 'check-qty', `× ${formatQty(r.qty)}`));
        li.appendChild(meta);
        const expired = a.batches.filter(b => b.status === 'expired');
        if (expired.length) {
          li.appendChild(el('div', 'check-expired', `🔴 ${t('expiredBatches')}: ` +
            expired.map(b => `${b.batch || '—'} (${monthYear(b.expiry)}, ${formatQty(b.qty)})`).join(', ')));
        }
        if ((level === 'out' || level === 'expired') && a.alternatives.length) {
          const alts = el('div', 'check-alts');
          alts.appendChild(el('span', 'alts-label', t('sameSaltInStock')));
          a.alternatives.forEach(alt => {
            const chosen = r.chosenAlt && r.chosenAlt.id === alt.id;
            const b = button('alt-chip' + (chosen ? ' chosen' : ''), null, () => {
              r.chosenAlt = chosen ? null : alt;
              render();
            });
            b.setAttribute('aria-pressed', String(chosen));
            b.appendChild(el('span', 'alt-name', alt.name));
            b.appendChild(el('span', 'alt-meta', `${t('sameSalt')} · ${formatQty(alt.stock)} ${t('inStock')} · ${money(alt.price)}`));
            alts.appendChild(b);
          });
          if (r.chosenAlt) alts.appendChild(el('span', 'alt-note', t('sameSaltChosen', { name: r.chosenAlt.name })));
          li.appendChild(alts);
        }
      }
      list.appendChild(li);
    });
    $('btn-check-bill').disabled = !state.check.rows.length;
  }

  /* ================================================================ *
   * Voice sheet: speak purchase rows, download Excel, add to stock
   * ================================================================ */

  // state.sheet = { id, title, supplier, rows: [row], addedToStock }; one row:
  // { key, spoken, name, strength, itemId, isNew, company, maker, batch, expiry, qty, unit, unitWord, mrp, rate }
  let nextRowKey = 1;
  let sheetTimer = null;
  let sheetSaving = Promise.resolve();
  const SHEET_KEY = 'pharmi_sheetId';
  const TAB_UNIT_RE = /^(tab|tabs|tablet|tablets|goli|goliyan|capsule|capsules|cap)$/;

  function blankSheet() {
    const date = new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
    return { id: '', title: t('purchaseTitle', { date }), supplier: '', rows: [], addedToStock: null };
  }
  function withKeys(sheet) {
    sheet.rows = (sheet.rows || []).map(r => ({ ...r, key: nextRowKey++, spoken: r.spoken || r.name }));
    return sheet;
  }

  async function loadSheet() {
    let id = null;
    try { id = window.localStorage.getItem(SHEET_KEY); } catch (e) { /* storage blocked */ }
    state.sheet = blankSheet();
    if (id) {
      const res = await api('/api/sheets/' + encodeURIComponent(id));
      if (res.status === 200) state.sheet = withKeys(res.data);
    }
    renderSheet();
  }

  function scheduleSheetSave() {
    clearTimeout(sheetTimer);
    sheetTimer = setTimeout(() => { saveSheetNow(); }, 800);
  }
  // Save the sheet (one save at a time, so a new sheet never gets two ids). Resolves to true when saved.
  function saveSheetNow() {
    clearTimeout(sheetTimer);
    sheetSaving = sheetSaving.then(async () => {
      const sh = state.sheet;
      if (sh.addedToStock) return true;
      if (!sh.id && !sh.rows.length && !sh.supplier) return false;
      const res = await api('/api/sheets', { method: 'POST', body: { id: sh.id || undefined, title: sh.title, supplier: sh.supplier, rows: sh.rows } });
      if (res.status === 200) {
        if (state.sheet === sh) sh.id = res.data.id;
        try { window.localStorage.setItem(SHEET_KEY, res.data.id); } catch (e) { /* storage blocked */ }
        return true;
      }
      UI.showToast(res.data.error || t('error'), 'error');
      return false;
    });
    return sheetSaving;
  }

  // "telma" + "40" -> "Telma 40"
  const titleSpoken = (name, strength) => [titleCase(String(name || '').replace(/\b([a-z])/g, c => c.toUpperCase())), strength].filter(Boolean).join(' ');

  // One utterance on the Sheet tab.
  async function processSheet(text) {
    if (state.sheetConfirmNew) {
      state.sheetConfirmNew = false;
      if (P.detectCommand(text) === 'confirm') return newSheet();
      render();
    }
    const pending = state.sheetQuestions[0];
    if (pending) {
      const answered = await answerQuestion(pending, text);
      if (answered) return;
    }
    const cmd = P.detectSheetCommand(text);
    if (cmd) return runSheetCommand(cmd);
    if (state.sheet.addedToStock) return say(t('sheetAlready'));
    const r = P.parseSheetRow(text);
    if (!r.name) return say(t('sheetNotUnderstood'));
    const row = { key: nextRowKey++, spoken: r.name, name: titleSpoken(r.name, r.strength), strength: r.strength, itemId: '', isNew: false,
      company: r.company, maker: r.maker, batch: r.batch, expiry: r.expiry, qty: r.qty, unit: r.unit, unitWord: r.unitWord, mrp: r.mrp, rate: r.rate };
    state.sheet.rows.push(row);
    const q = await matchSheetRow(row);
    renderSheet();
    render();
    scheduleSheetSave();
    if (q) return say(spokenPrompt(q));
    return say(sheetReadback(row));
  }

  // Match a row's medicine against stock (only the spoken company's medicines when it has any).
  // Returns a choose question when unsure; a row nothing matches becomes a "new item".
  async function matchSheetRow(row) {
    const res = await api('/api/match?q=' + encodeURIComponent(row.spoken) + '&strength=' + encodeURIComponent(row.strength || ''));
    let results = res.status === 200 ? res.data.results || [] : [];
    if (row.maker) {
      const mine = results.filter(x => String(x.item.maker || '').toLowerCase().startsWith(row.maker));
      if (mine.length) results = mine;
    }
    const d = P.decide(results, { strength: row.strength });
    if (d.status === 'ok') { fillSheetRow(row, d.item); return null; }
    if (d.status === 'choose') {
      const q = { id: nextQuestionId++, type: 'choose', target: 'sheet', rowKey: row.key,
        segment: { spokenName: row.spoken, strength: row.strength || '' }, options: d.options };
      state.sheetQuestions.push(q);
      return q;
    }
    row.itemId = '';
    row.isNew = true;
    return null;
  }

  // A matched medicine fills the name, the company and (when not said) the MRP.
  function fillSheetRow(row, item) {
    row.itemId = item.id;
    row.isNew = false;
    row.name = displayName(item);
    if (!row.company) row.company = item.maker || '';
    if (!(row.mrp > 0)) row.mrp = item.price;
    if (!row.unitWord) row.unitWord = item.pack || '';
  }

  async function chooseSheetItem(key, item) {
    const row = state.sheet.rows.find(r => r.key === key);
    if (!row) return;
    fillSheetRow(row, item);
    renderSheet();
    render();
    scheduleSheetSave();
    say(sheetReadback(row));
  }

  // "Telma 40, 20 patte, March 2028. Agla item boliye." (no purchase rate: that is sensitive)
  function sheetReadback(row) {
    const bits = [row.name];
    if (row.qty > 0) bits.push(`${formatQty(row.qty)} ${sheetUnitWord(row)}`.trim());
    if (row.expiry) bits.push(monthYearLong(row.expiry));
    if (row.isNew && !row.itemId) bits.push(t('newItemTag'));
    return `${bits.join(', ')}. ${t('sheetNext')}`;
  }
  function sheetUnitWord(row) {
    const w = String(row.unitWord || '').toLowerCase();
    const many = !(row.qty === 1);
    if (/^(patta|patte|patti|pattey|pata|strip|strips)$/.test(w)) return t(many ? 'unitStripN' : 'unitStrip1');
    if (TAB_UNIT_RE.test(w)) return t(many ? 'unitTabN' : 'unitTab1');
    return row.unitWord || '';
  }

  async function runSheetCommand(cmd) {
    const rows = state.sheet.rows;
    if (cmd.type === 'newSheet') {
      if (!rows.length) return newSheet();
      state.sheetConfirmNew = true;
      render();
      return say(t('sheetNewConfirm'));
    }
    if (cmd.type === 'export') {
      if (!rows.length) return say(t('sheetEmptyErr'));
      await downloadSheet('xlsx');
      return say(t('sheetDownloaded'));
    }
    if (cmd.type === 'addToStock') return sheetToStock();
    if (state.sheet.addedToStock) return say(t('sheetAlready'));
    if (cmd.type === 'removeLast') {
      const last = rows.pop();
      if (!last) return say(t('sheetEmptyErr'));
      state.sheetQuestions = state.sheetQuestions.filter(q => q.rowKey !== last.key);
      renderSheet(); render(); scheduleSheetSave();
      return say(t('sheetRemoved'));
    }
    if (cmd.type === 'edit') {
      const index = cmd.row ? cmd.row - 1 : rows.length - 1;
      const row = rows[index];
      if (!row) return say(t('sheetNoRow'));
      const f = cmd.fields;
      ['qty', 'expiry', 'mrp', 'rate', 'batch', 'company', 'maker'].forEach(k => { if (f[k] !== undefined) row[k] = f[k]; });
      renderSheet(); scheduleSheetSave();
      return say(t('sheetEdited', { n: index + 1 }) + ' ' + sheetReadback(row).replace(/\.\s[^.]*$/, '.'));
    }
  }

  function newSheet() {
    state.sheetConfirmNew = false;
    state.sheet = blankSheet();
    state.sheetQuestions = [];
    try { window.localStorage.removeItem(SHEET_KEY); } catch (e) { /* storage blocked */ }
    renderSheet();
    render();
    return say(t('sheetNewDone'));
  }

  function newSheetConfirmCard() {
    const card = el('div', 'question');
    card.appendChild(el('p', 'question-text', t('sheetNewConfirm')));
    const opts = el('div', 'question-options');
    opts.appendChild(button('choice', t('yes'), () => newSheet()));
    opts.appendChild(button('choice choice-skip', t('cancel'), () => { state.sheetConfirmNew = false; render(); }));
    card.appendChild(opts);
    return card;
  }

  // Download the saved sheet as .xlsx or .csv (the server builds the file).
  async function downloadSheet(kind) {
    const ok = await saveSheetNow();
    if (!ok || !state.sheet.id) { UI.showToast(t('sheetEmptyErr'), 'warn'); return; }
    const a = document.createElement('a');
    a.href = API + '/api/sheets/' + encodeURIComponent(state.sheet.id) + '/export.' + kind;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  // WhatsApp summary: title, supplier, item count, total, the first 10 rows.
  function sheetWhatsappText() {
    const sh = state.sheet;
    const total = sh.rows.reduce((a, r) => a + (r.qty > 0 && r.rate > 0 ? r.qty * r.rate : 0), 0);
    const lines = [sh.title];
    if (sh.supplier) lines.push(`${t('supplierLabel')}: ${sh.supplier}`);
    lines.push(`${t('sheetItems', { n: sh.rows.length })} · ${t('total')} ${money(total)}`, '');
    sh.rows.slice(0, 10).forEach((r, i) => {
      lines.push(`${i + 1}. ${r.name}` + (r.qty ? ` — ${formatQty(r.qty)} ${r.unitWord || ''}`.trimEnd() : '') +
        (r.expiry ? ` · ${t('exp')} ${monthYear(r.expiry)}` : '') + (r.rate ? ` · ${money(r.rate)}` : ''));
    });
    if (sh.rows.length > 10) lines.push('…');
    return lines.join('\n');
  }

  // "Add to stock": the server adds every row through stock-in (creating new items) — only once.
  async function sheetToStock() {
    const sh = state.sheet;
    if (sh.addedToStock) return say(t('sheetAlready'));
    if (!sh.rows.length) return say(t('sheetEmptyErr'));
    const missing = sh.rows.findIndex(r => !(r.qty > 0) || (!r.itemId && !r.isNew));
    if (missing >= 0) { renderSheet(); return say(t('sheetFixRow', { n: missing + 1 })); }
    const saved = await saveSheetNow();
    if (!saved) return;
    const res = await api('/api/sheets/' + encodeURIComponent(sh.id) + '/stock-in', { method: 'POST', body: {} });
    if (res.status !== 201) { UI.showToast(res.data.error || t('error'), 'error'); return say(res.data.error || t('error')); }
    state.sheet = withKeys(res.data.sheet);
    stockDirty = true;
    renderSheet();
    UI.showToast(t('sheetStockDone', { n: sh.rows.length }), 'ok');
    return say(t('sheetStockDone', { n: sh.rows.length }));
  }

  // "2028-03" -> "Mar 2028" for the expiry cell.
  function expiryCell(expiry) {
    const m = /^(\d{4})-(\d{2})$/.exec(expiry || '');
    return m ? new Date(+m[1], +m[2] - 1, 1).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }) : '';
  }

  const SHEET_COLS = [
    ['name', 'colMedicine', 'text'], ['company', 'colCompany', 'text'], ['batch', 'colBatch', 'text'],
    ['expiry', 'colExpiry', 'text'], ['qty', 'colQty', 'num'], ['unitWord', 'colUnit', 'text'],
    ['mrp', 'colMrp', 'num'], ['rate', 'colRate', 'num']
  ];
  const rowAmount = r => (r.qty > 0 && r.rate > 0 ? Math.round(r.qty * r.rate * 100) / 100 : null);

  // Draw the sheet: title, supplier, the table (every cell editable), totals and buttons.
  function renderSheet() {
    const sh = state.sheet;
    if (!sh || !$('sheet-rows')) return;
    const locked = !!sh.addedToStock;
    const title = $('sheet-title'), supplier = $('sheet-supplier');
    if (document.activeElement !== title) title.value = sh.title;
    if (document.activeElement !== supplier) supplier.value = sh.supplier;
    title.disabled = supplier.disabled = locked;
    $('sheet-status').hidden = !locked;
    $('sheet-empty').hidden = sh.rows.length > 0;
    $('sheet-scroll').hidden = !sh.rows.length;
    const head = $('sheet-head-row');
    clear(head);
    head.appendChild(el('th', 'col-no', '#'));
    SHEET_COLS.forEach(([field, key]) => head.appendChild(el('th', 'col-' + field, t(key))));
    head.appendChild(el('th', 'col-amount', t('colAmount')));
    head.appendChild(el('th', 'col-del', ''));
    const body = $('sheet-rows');
    clear(body);
    sh.rows.forEach((r, i) => body.appendChild(sheetRowView(r, i, locked)));
    renderSheetFoot();
    const has = sh.rows.length > 0;
    $('btn-sheet-xlsx').disabled = $('btn-sheet-csv').disabled = !has;
    $('btn-sheet-stock').disabled = !has || locked;
    const wa = $('btn-sheet-wa');
    wa.href = 'https://wa.me/?text=' + encodeURIComponent(sheetWhatsappText());
    wa.classList.toggle('is-disabled', !has);
  }

  function sheetRowView(r, i, locked) {
    const tr = el('tr', '');
    tr.appendChild(el('td', 'col-no', String(i + 1)));
    SHEET_COLS.forEach(([field, , kind]) => {
      const td = el('td', 'col-' + field);
      const input = el('input', 'cell');
      input.type = 'text';
      if (kind === 'num') input.inputMode = 'decimal';
      input.value = field === 'expiry' ? expiryCell(r.expiry) : r[field] === null || r[field] === undefined ? '' : String(r[field]);
      input.disabled = locked;
      input.setAttribute('aria-label', `${t(SHEET_COLS.find(c => c[0] === field)[1])} ${i + 1}`);
      if (field === 'expiry') input.placeholder = 'Mar 2028';
      input.addEventListener('change', () => enqueue(() => editSheetCell(r, field, input, tr)));
      input.addEventListener('keydown', e => { if (e.key === 'Enter') input.blur(); });
      td.appendChild(input);
      if (field === 'name' && r.isNew && !r.itemId) td.appendChild(el('span', 'new-tag', t('newItemTag')));
      tr.appendChild(td);
    });
    tr.appendChild(el('td', 'col-amount num', ''));
    const del = el('td', 'col-del');
    if (!locked) {
      const x = button('row-del', '×', () => {
        state.sheet.rows = state.sheet.rows.filter(x => x !== r);
        state.sheetQuestions = state.sheetQuestions.filter(q => q.rowKey !== r.key);
        renderSheet(); render(); scheduleSheetSave();
      });
      x.setAttribute('aria-label', t('removeItem', { name: r.name || String(i + 1) }));
      del.appendChild(x);
    }
    tr.appendChild(del);
    updateSheetRowView(tr, r);
    return tr;
  }

  // Amount and the orange "missing" marks of one row (no redraw, so typing keeps its place).
  function updateSheetRowView(tr, r) {
    const amount = rowAmount(r);
    tr.querySelector('.col-amount').textContent = amount === null ? '' : money(amount);
    tr.querySelector('td.col-name').classList.toggle('missing', !r.name);
    tr.querySelector('td.col-qty').classList.toggle('missing', !(r.qty > 0));
  }

  function renderSheetFoot() {
    const foot = $('sheet-foot');
    clear(foot);
    const rows = state.sheet.rows;
    if (!rows.length) return;
    const tr = el('tr', '');
    tr.appendChild(el('td', 'col-no', ''));
    tr.appendChild(el('td', 'col-name', t('total')));
    ['company', 'batch', 'expiry'].forEach(() => tr.appendChild(el('td', '', '')));
    tr.appendChild(el('td', 'col-qty num', formatQty(rows.reduce((a, r) => a + (r.qty > 0 ? r.qty : 0), 0))));
    ['unit', 'mrp', 'rate'].forEach(() => tr.appendChild(el('td', '', '')));
    tr.appendChild(el('td', 'col-amount num', money(rows.reduce((a, r) => a + (rowAmount(r) || 0), 0))));
    tr.appendChild(el('td', '', ''));
    foot.appendChild(tr);
    const wa = $('btn-sheet-wa');
    if (wa) wa.href = 'https://wa.me/?text=' + encodeURIComponent(sheetWhatsappText());
  }

  // A tapped cell was changed: store it; a new medicine name is matched again.
  async function editSheetCell(r, field, input, tr) {
    const v = input.value.trim();
    if (field === 'qty' || field === 'mrp' || field === 'rate') {
      const n = v === '' ? null : Number(v.replace(/[^\d.]/g, ''));
      r[field] = n > 0 ? n : null;
      input.value = r[field] === null ? '' : String(r[field]);
    } else if (field === 'expiry') {
      const e = v ? P.parseExpiry(v) : '';
      if (v && !e) { UI.showToast(t('badExpiry'), 'warn'); input.value = expiryCell(r.expiry); return; }
      r.expiry = e;
      input.value = expiryCell(e);
    } else if (field === 'unitWord') {
      r.unitWord = v;
      r.unit = TAB_UNIT_RE.test(v.toLowerCase()) ? 'tab' : 'pack';
    } else if (field === 'batch') {
      r.batch = v.toUpperCase();
      input.value = r.batch;
    } else if (field === 'name') {
      r.name = v;
      const seg = P.parse(v)[0];
      r.spoken = seg ? seg.spokenName : v;
      r.strength = seg ? seg.strength : '';
      r.itemId = '';
      r.isNew = false;
      if (r.spoken) {
        const q = await matchSheetRow(r);
        if (r.itemId) r.name = r.name || v;
        renderSheet(); render();
        scheduleSheetSave();
        if (q) say(spokenPrompt(q));
        return;
      }
    } else {
      r[field] = v;
    }
    updateSheetRowView(tr, r);
    renderSheetFoot();
    scheduleSheetSave();
  }

  /* ================================================================ *
   * "To order" list (Today tab)
   * ================================================================ */

  async function loadReorder() {
    const list = $('reorder-list');
    if (!list) return;
    const res = await api('/api/reorder');
    clear(list);
    const items = res.status === 200 ? res.data.items : [];
    $('btn-reorder-clear').hidden = !items.length;
    if (!items.length) { list.appendChild(el('li', 'list-empty', t('toOrderNone'))); return; }
    items.slice(0, 50).forEach(x => {
      const li = el('li');
      li.appendChild(el('div', 'item-name', x.name));
      li.appendChild(el('div', 'item-meta', [x.customer, new Date(x.time).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })].filter(Boolean).join(' · ')));
      li.appendChild(el('div', 'item-side', `× ${formatQty(x.qty)}`));
      list.appendChild(li);
    });
  }

  /* ================================================================ *
   * Typing fallback: the keyboard button next to the mic opens a one-line input
   * ================================================================ */

  let typeSticky = false;     // true when there is no mic: the line never hides

  // Show or hide the typing line above the dock (focus = put the cursor in it).
  function setTyping(on, focus) {
    const form = $('type-form');
    if (!form) return;
    form.hidden = !(on || typeSticky);
    const kbd = $('btn-keyboard');
    if (kbd) kbd.setAttribute('aria-expanded', String(!form.hidden));
    if (!form.hidden && focus !== false) $('type-input').focus();
    measureLayout();
  }

  function setupTyping() {
    const form = $('type-form');
    const input = $('type-input');
    // Enter or the Add button (the form submit covers both); the line hides again after adding.
    form.addEventListener('submit', e => {
      e.preventDefault();
      const text = input.value;
      input.value = '';
      handleText(text);
      setTyping(false);
      if (!form.hidden) input.focus();
    });
    const kbd = $('btn-keyboard');
    if (kbd) {
      kbd.addEventListener('pointerdown', e => e.preventDefault());   // keep focus in the input while toggling
      kbd.addEventListener('click', () => setTyping(form.hidden));
    }
    // Tapping Add must not blur the input first (the line would close before the tap lands).
    $('type-add').addEventListener('pointerdown', e => e.preventDefault());
    input.addEventListener('blur', () => {
      setTimeout(() => { if (!form.contains(document.activeElement) && !input.value.trim()) setTyping(false); }, 150);
    });
    input.addEventListener('keydown', e => { if (e.key === 'Escape') { input.value = ''; input.blur(); setTyping(false); } });
  }

  /* ================================================================ *
   * Stock tab
   * ================================================================ */

  let stockTimer = null;
  let stockRequest = 0;
  let stockDirty = true;

  // How many days until an expiry like "2027-08" (end of that month). null if unknown.
  function daysToExpiry(expiry) {
    const m = /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/.exec(expiry || '');
    if (!m) return null;
    const end = m[3] ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(+m[1], +m[2], 0);
    return Math.floor((end - new Date()) / 86400000);
  }

  // Fetch and draw the stock list for the current search text.
  async function loadStock() {
    const q = $('stock-search').value.trim();
    const mine = ++stockRequest;
    const res = await api('/api/stock?q=' + encodeURIComponent(q) + '&limit=50');
    if (mine !== stockRequest) return;          // a newer search has started
    stockDirty = false;
    const list = $('stock-list');
    clear(list);
    if (res.status !== 200) { UI.showToast(res.data.error || t('error'), 'error'); return; }
    if (!res.data.items.length) { list.appendChild(el('li', 'list-empty', t('stockEmpty'))); return; }

    res.data.items.forEach(item => {
      const li = el('li');
      const name = el('div', 'item-name', displayName(item));
      if (item.rx === true) { const rx = el('span', 'rx-tag', 'Rx'); rx.title = t('rxNeeded'); name.appendChild(rx); }
      li.appendChild(name);
      if (item.salt) li.appendChild(el('div', 'item-meta', item.salt));

      const details = el('div', 'item-meta');
      details.appendChild(document.createTextNode(packLabel(item)));
      if (item.batch) details.appendChild(document.createTextNode(` · ${t('batch')} ${item.batch}`));
      if (item.expiry) {
        const days = daysToExpiry(item.expiry);
        details.appendChild(document.createTextNode(' · '));
        details.appendChild(el('span', days !== null && days <= 90 ? 'out' : '', `${t('exp')} ${item.expiry}`));
      }
      li.appendChild(details);

      const side = el('div', 'item-side');
      side.appendChild(el('div', '', money(item.price)));
      const stockClass = item.stock <= 0 ? 'out' : item.stock < 10 ? 'low' : '';
      side.appendChild(el('div', 'item-stock ' + stockClass,
        item.stock <= 0 ? t('outOfStock') : `${formatQty(item.stock)} ${t('inStock')}`));
      li.appendChild(side);
      const edit = button('btn-edit', t('edit'), () => openEdit(li, item));
      edit.setAttribute('aria-label', `${t('edit')}: ${displayName(item)}`);
      li.appendChild(edit);
      list.appendChild(li);
    });
  }

  /* ================================================================ *
   * Today tab
   * ================================================================ */

  // Fetch and draw today's bills.
  async function loadToday() {
    loadPurchases();
    const res = await api('/api/bills/today');
    const list = $('today-list');
    clear(list);
    if (res.status !== 200) { UI.showToast(res.data.error || t('error'), 'error'); return; }
    $('today-total').textContent = money(res.data.total);
    $('today-count').textContent = String(res.data.count);
    $('today-split').textContent = t('todaySplit', { quick: res.data.quickCount || 0, bills: res.data.billCount || 0 });
    if (!res.data.bills.length) { list.appendChild(el('li', 'list-empty', t('todayEmpty'))); return; }

    const undoMs = (res.data.undoMinutes || 30) * 60000;
    res.data.bills.forEach(bill => {
      const li = el('li', bill.type === 'quick' ? 'sale-quick' : 'sale-bill');
      const time = new Date(bill.time).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
      const head = el('div', 'item-name');
      head.appendChild(el('span', 'sale-tag ' + (bill.type === 'quick' ? 'tag-quick' : 'tag-bill'), t(bill.type === 'quick' ? 'saleQuick' : 'saleBill')));
      head.appendChild(document.createTextNode(` #${bill.billNo} · ${time}${bill.customer ? ' · ' + bill.customer : ''}`));
      li.appendChild(head);
      li.appendChild(el('div', 'item-meta', bill.lines.map(l =>
        `${l.name} × ${formatQty(l.qty)}${l.unit === 'tab' ? ' ' + t('tablet') : ''}`).join(', ')));
      li.appendChild(el('div', 'item-side', money(bill.total)));
      if (Date.now() - new Date(bill.time).getTime() < undoMs) {
        const actions = el('div', 'sale-actions');
        actions.appendChild(button('btn btn-ghost btn-small', t('undo'), () => undoSale(bill)));
        if (bill.type === 'quick') actions.appendChild(button('btn btn-outline btn-small', t('billDo'), () => billFromSale(bill)));
        li.appendChild(actions);
      }
      list.appendChild(li);
    });
  }

  // "Stock aaya aaj": today's purchases.
  async function loadPurchases() {
    const list = $('today-purchases');
    if (!list) return;
    const res = await api('/api/purchases/today');
    clear(list);
    if (res.status !== 200) return;
    if (!res.data.purchases.length) { list.appendChild(el('li', 'list-empty', t('purchasesNone'))); return; }
    res.data.purchases.forEach(p => {
      const li = el('li');
      const time = new Date(p.time).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
      li.appendChild(el('div', 'item-name', `#${p.purchaseNo} · ${time}${p.supplier ? ' · ' + p.supplier : ''}`));
      li.appendChild(el('div', 'item-meta', p.lines.map(l =>
        `${l.name} +${formatQty(l.qty)}${l.unit === 'tab' ? ' ' + t('tablet') : ''}`).join(', ')));
      li.appendChild(el('div', 'item-side', `${p.lines.length}`));
      list.appendChild(li);
    });
  }

  // Reset demo data: first tap arms the button for 5 seconds, second tap resets.
  let resetArmed = false;
  let resetTimer = null;

  function resetLabel() { return $('btn-reset').lastElementChild || $('btn-reset'); }

  function disarmReset() {
    resetArmed = false;
    clearTimeout(resetTimer);
    $('btn-reset').classList.remove('armed');
    resetLabel().textContent = t('reset');
  }

  async function onResetTap() {
    const btn = $('btn-reset');
    if (!resetArmed) {
      resetArmed = true;
      btn.classList.add('armed');
      resetLabel().textContent = t('tapAgainReset');
      resetTimer = setTimeout(disarmReset, 5000);
      return;
    }
    disarmReset();
    btn.disabled = true;
    const res = await api('/api/reset', { method: 'POST' });
    btn.disabled = false;
    if (res.status !== 200) { UI.showToast(res.data.error || t('error'), 'error'); return; }
    UI.showToast(t('resetDone'), 'ok');
    stockDirty = true;
    await loadToday();
  }

  /* ================================================================ *
   * Start-up: connect buttons and events
   * ================================================================ */

  function init() {
    setupTyping();

    $('btn-next').addEventListener('click', () => enqueue(goCheckout));
    // Parchi check
    $('btn-check').addEventListener('click', () => enqueue(() => startCheck('')));
    $('btn-check-close').addEventListener('click', () => enqueue(() => {
      state.check = null; state.questions = state.questions.filter(q => q.target !== 'check'); render(); say('', true);
    }));
    $('btn-check-bill').addEventListener('click', () => enqueue(checkToBill));
    // Voice sheet
    $('sheet-title').addEventListener('change', () => { state.sheet.title = $('sheet-title').value.trim() || blankSheet().title; scheduleSheetSave(); renderSheet(); });
    $('sheet-supplier').addEventListener('change', () => { state.sheet.supplier = $('sheet-supplier').value.trim(); scheduleSheetSave(); renderSheet(); });
    $('btn-sheet-xlsx').addEventListener('click', () => enqueue(() => downloadSheet('xlsx')));
    $('btn-sheet-csv').addEventListener('click', () => enqueue(() => downloadSheet('csv')));
    $('btn-sheet-wa').addEventListener('click', e => { if (!state.sheet.rows.length) e.preventDefault(); });
    $('btn-sheet-stock').addEventListener('click', () => enqueue(sheetToStock));
    $('btn-sheet-new').addEventListener('click', () => enqueue(() => runSheetCommand({ type: 'newSheet' })));
    $('btn-reorder-clear').addEventListener('click', () => enqueue(async () => { await api('/api/reorder', { method: 'DELETE' }); await loadReorder(); }));
    // Empty-bill example chips: run the text exactly as if it was spoken (it shows in the caption too).
    document.querySelectorAll('.example-chip').forEach(chip => {
      chip.addEventListener('click', () => handleText(chip.dataset.example));
    });
    $('btn-type-instead').addEventListener('click', () => setTyping(true));
    $('btn-retry').addEventListener('click', () => bootCheck());
    $('btn-demo-shop').addEventListener('click', () => {
      Object.keys(DEMO_SHOP).forEach(k => { const input = $('set-' + k); if (input) input.value = DEMO_SHOP[k]; });
      UI.showToast(t('demoShopDone'), 'ok');
    });
    $('btn-back').addEventListener('click', () => goBill());
    $('btn-confirm').addEventListener('click', () => enqueue(confirmBill));
    $('btn-cancel').addEventListener('click', () => enqueue(() => { resetBill(); say('', true); }));
    $('btn-new').addEventListener('click', () => enqueue(() => { resetBill(); say('', true); showHeard(''); }));

    $('stock-search').addEventListener('input', () => {
      clearTimeout(stockTimer);
      stockTimer = setTimeout(loadStock, 250);
    });
    $('btn-reset').addEventListener('click', onResetTap);

    // Stock-in card and new-item card (bill view)
    $('btn-stockin-confirm').addEventListener('click', () => enqueue(confirmStockIn));
    $('btn-stockin-cancel').addEventListener('click', () => enqueue(() => { cancelStockIn(); say('', true); }));
    $('btn-newitem-confirm').addEventListener('click', () => enqueue(confirmNewItem));
    $('btn-newitem-cancel').addEventListener('click', () => enqueue(() => { state.newItem = null; render(); say('', true); }));

    // Stock tab tools
    $('btn-add-item').addEventListener('click', () => toggleAddForm($('item-form-wrap').hidden));
    $('btn-item-cancel').addEventListener('click', () => toggleAddForm(false));
    $('btn-item-save').addEventListener('click', () => enqueue(saveAddForm));
    $('csv-input').addEventListener('change', e => enqueue(() => onCsvFile(e.target.files && e.target.files[0])));
    $('btn-csv-add').addEventListener('click', () => enqueue(addCsvRows));
    $('btn-csv-cancel').addEventListener('click', () => { csvRows = []; renderCsvPreview(); $('csv-input').value = ''; });

    // Load tab data when a tab is opened.
    document.addEventListener('pharmi:view', e => {
      const view = e.detail && e.detail.view;
      state.view = view || 'bill';
      if (view === 'stock' && stockDirty) loadStock();
      if (view === 'today') { loadToday(); loadReorder(); }
      if (view === 'sheet') renderSheet();
      if (view !== 'sheet' && state.sheet && sheetTimer) saveSheetNow();
      if (view !== 'today') disarmReset();
    });

    // Redraw labels and questions in the new language.
    document.addEventListener('pharmi:lang', () => {
      render();
      renderSheet();
      renderVoiceControls();
      setMicUI(state.listening);
      renderModeLabels();
      renderCounter();
      disarmReset();
    });

    bootCheck();
    setupVoiceControls();
    setupCounterSettings();
    $('btn-help').addEventListener('click', () => openHelp());
    $('modal-backdrop').addEventListener('click', closeModals);
    document.querySelectorAll('.modal-close').forEach(b => b.addEventListener('click', closeModals));
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('modal-backdrop').hidden) closeModals(); });
    $('btn-alerts-share').addEventListener('click', () => enqueue(shareExpiry));
    $('share-link').addEventListener('click', () => setTimeout(closeModals, 300));
    loadTopSellers();
    $('btn-counter-next').addEventListener('click', () => enqueue(counterNext));
    $('btn-counter-bill').addEventListener('click', () => enqueue(() => { if (state.lines.length) { autoSave.reset(); state.step = 'checkout'; render(); } }));
    $('btn-counter-check').addEventListener('click', () => enqueue(() => startCheck('')));
    loadSheet();
    setupMic();
    buildMoneyControls();          // Checkout: payment, Customer / Doctor / Discount rows, tax details
    render();
    loadSaltNames();
    loadSettings();
    const print = $('btn-print');
    if (print) print.addEventListener('click', () => enqueue(printBill));
    const saveSet = $('btn-settings-save');
    if (saveSet) saveSet.addEventListener('click', () => enqueue(saveSettings));

    // Re-measure when the window size or fonts change (Mukta loads after first paint).
    window.addEventListener('resize', measureLayout);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(measureLayout);
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(measureLayout);
      [document.querySelector('.topbar'), document.querySelector('.app-dock')]
        .forEach(node => { if (node) ro.observe(node); });
    }
  }

  // Nothing typed into the sheet is lost on refresh: save it as the page goes away.
  window.addEventListener('pagehide', () => {
    const sh = state.sheet;
    if (!sh || sh.addedToStock || (!sh.rows.length && !sh.id) || !navigator.sendBeacon) return;
    try {
      navigator.sendBeacon(API + '/api/sheets', new Blob([JSON.stringify({ id: sh.id || undefined, title: sh.title, supplier: sh.supplier, rows: sh.rows })], { type: 'application/json' }));
    } catch (e) { /* best effort */ }
  });

  window.PharmiApp = { handleText, getBill };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
