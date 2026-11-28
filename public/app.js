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

  let voice = null;

  // Prefer a Hindi (India) voice, then English (India), else the browser default.
  function pickVoice() {
    if (!window.speechSynthesis) return;
    const voices = window.speechSynthesis.getVoices() || [];
    const byLang = code => voices.find(v => (v.lang || '').replace('_', '-').toLowerCase() === code);
    voice = byLang('hi-in') || voices.find(v => /^hi/i.test(v.lang || '')) || byLang('en-in') || null;
  }
  if (window.speechSynthesis) {
    pickVoice();
    if (typeof window.speechSynthesis.addEventListener === 'function') {
      window.speechSynthesis.addEventListener('voiceschanged', pickVoice);
    }
  }

  // Speak a short reply out loud — but never while the mic is listening.
  function speak(text) {
    if (!text || state.listening || !window.speechSynthesis || !window.SpeechSynthesisUtterance) return;
    window.speechSynthesis.cancel();
    // "₹267.54" is read better as "267.54 rupaye".
    const spoken = text.replace(/₹\s?([\d,]+(\.\d+)?)/g, (m, n) => n.replace(/,/g, '') + (UI.getLang() === 'en' ? ' rupees' : ' rupaye'));
    const u = new window.SpeechSynthesisUtterance(spoken);
    if (voice) { u.voice = voice; u.lang = voice.lang; } else u.lang = 'hi-IN';
    u.rate = 1.0;
    window.speechSynthesis.speak(u);
  }

  // Show a reply in the caption above the mic and speak it (quiet = show only).
  function say(text, quiet) {
    $('reply').textContent = text || '';
    showCaption();
    if (!quiet) speak(text);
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
    expandedKey = cheaperKey = doseEditKey = null;
    warnOpen = false;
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
    $('bill-card').hidden = saved || state.step !== 'bill';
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
  function dropQuestion(q) { state.questions = state.questions.filter(x => x.id !== q.id); }

  // The chemist chose an option (by voice or by tapping): add it and learn the spoken name.
  async function chooseOption(q, item) {
    dropQuestion(q);
    if (q.target === 'stockin') return addStockInLine(item, q.segment, true);
    addFromSegment(item, q.segment, true);
    if (!q.salt) await learnAlias(q.segment, item);   // a salt name is not a nickname for one brand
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
      dropQuestion(q);
      return true;
    }
    const wantsCheapest = /\b(sasta|sasti|saste|cheap|cheaper|cheapest)\b/.test(P.normalize(text));
    const pick = wantsCheapest ? cheapestOf(q.options) : P.pickOption(text, q.options);
    if (!pick) return false;
    await chooseOption(q, pick);
    return true;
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
    const [results, saltNames] = await Promise.all([Promise.all(segments.map(fetchMatch)), loadSaltNames()]);
    for (let i = 0; i < segments.length; i++) await applyMatch(segments[i], results[i], saltNames);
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
  async function askSalt(segment, ingredient) {
    const strength = segment.strength || '';
    const label = titleCase(ingredient) + (strength ? ' ' + strength : '');
    const res = await api('/api/salt?q=' + encodeURIComponent(ingredient) + '&strength=' + encodeURIComponent(strength));
    const items = res.status === 200 ? res.data.items || [] : [];
    if (!items.length) { UI.showToast(t('notFound', { name: label }), 'warn'); return; }
    state.questions.push({
      id: nextQuestionId++, type: 'choose', segment, options: items.slice(0, 5),
      // "N brand hain" counts plain single-salt medicines, not every combination that contains it.
      salt: { name: ingredient, label, total: res.data.plainTotal || res.data.total || items.length }
    });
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
    if (!sub) { render(); return say(t('noCheaper')); }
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
    return say(t('swapped', { name: displayName(item), saves: money(saved) }));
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
    const res = await api('/api/bills', { method: 'POST', body });

    if (res.status === 201) {
      const bill = res.data;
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
      return say(t('savedSay', { total: money(bill.total) }) + (bill.paymentMode === 'udhaar' ? '. ' + t('udhaarWritten', { name: bill.customer }) : ''));
    }
    if (res.status === 409) {
      // Not enough stock: say what the server said and keep the bill so it can be fixed.
      UI.showToast(res.data.error, 'warn');
      return say(res.data.error);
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
    const fresh = state.warnings.filter(w => !state.spokenWarnings.has(w.ingredient));
    fresh.forEach(w => state.spokenWarnings.add(w.ingredient));
    const all = [typeof lead === 'string' ? lead : ''].concat([text], fresh.map(warningText)).filter(Boolean).join(' ');
    say(all, !all);
  }

  /* ================================================================ *
   * The one path for voice and typing
   * ================================================================ */

  // Handle one utterance (spoken or typed). Returns a promise that resolves when done.
  function handleText(text) {
    return enqueue(() => processText(text));
  }

  async function processText(raw) {
    const text = String(raw == null ? '' : raw).trim();
    if (!text) return;
    showHeard(text);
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
    const notes = [];
    const doctor = P.detectDoctor(orderText);
    if (doctor) { setDoctor(doctor.name); orderText = doctor.rest; notes.push(doctor.name); }
    const discount = P.detectDiscount(orderText);
    if (discount) {
      orderText = discount.rest;
      const ok = setDiscount(discount.type, discount.value);
      notes.push(ok ? t('discountSet', { text: discountLabel() }) : t('discountBad'));
    }
    const payment = P.detectPayment(orderText);
    if (payment) { state.paymentMode = payment.mode; orderText = payment.rest; notes.push(t('pay_' + payment.mode)); }
    const customer = P.detectCustomer(orderText);
    if (customer) {
      setCustomer(customer.name);
      orderText = customer.rest;
      if (!P.parse(orderText).length && !notes.length) { render(); return say(t('customerSet', { name: customer.name })); }
    }
    const segments = P.parse(orderText);
    // Only a doctor / discount / payment was said: confirm it and read the new total.
    if (!segments.length && notes.length) return finishReply(notes.join('. ') + '.');
    if (!segments.length) {
      // Not understood: repeat the pending question, or say so.
      return say(q ? spokenPrompt(q) : t('notUnderstood'));
    }
    await addSegments(segments);
    await finishReply(notes.length ? notes.join('. ') + '.' : '');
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
    if (res.status === 404) return say(t('noLastBill', { name }));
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
    return say(text);
  }

  // Answer a question about the shop out loud (and on screen).
  async function answerQuery(query) {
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
  function showInfo(title, rows, spoken) {
    state.info = rows.length ? { title, rows } : null;
    render();
    say(spoken);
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
    return say(t('stockInDone', { list: said.join(', ') }));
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
      outOfStock: state.lines.filter(l => packsNeeded(l) > l.item.stock).map(l => displayName(l.item))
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
    state.questions.forEach(q => {
      const card = el('div', 'question');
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
          const b = button('choice choice-item', null, async () => { await chooseOption(q, item); return finishReply(); });
          b.appendChild(el('span', 'choice-name', displayName(item)));
          const details = (q.salt
            ? [packLabel(item), money(item.price),
               item.stock > 0 ? `${formatQty(item.stock)} ${t('inStock')}` : t('outOfStock'),
               item === cheapestOf(q.options) ? t('cheapestTag') : '']
            : [item.strength, packLabel(item), money(item.price)]).filter(Boolean).join(' · ');
          b.appendChild(el('span', 'choice-meta', details));
          opts.appendChild(b);
        });
        opts.appendChild(button('choice choice-skip', t('skip'), () => { dropQuestion(q); return finishReply(); }));
      }
      card.appendChild(opts);
      box.appendChild(card);
    });
  }

  /* ================================================================ *
   * Microphone: press and hold to speak
   * ================================================================ */

  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;

  // Turn the listening look on or off.
  function setMicUI(on) {
    $('mic').classList.toggle('listening', on);
    $('mic-label').textContent = on ? t('listening') : t('holdToSpeak');
  }

  // Start listening (called on press).
  function startListening() {
    if (state.listening || !SpeechRec) return;
    if (window.speechSynthesis) window.speechSynthesis.cancel();   // never talk over the chemist

    const rec = new SpeechRec();
    rec.lang = UI.getSpeechLang ? UI.getSpeechLang() : ($('speech-lang').value || 'hi-IN');
    rec.interimResults = true;
    rec.continuous = true;          // keep listening through short pauses while the button is held
    rec.maxAlternatives = 1;

    let finals = [];                // final pieces of text
    let interim = '';
    let errorCode = null;

    rec.onresult = e => {
      finals = [];
      interim = '';
      for (let i = 0; i < e.results.length; i++) {
        const r = e.results[i];
        const piece = r[0].transcript.trim();
        if (!r.isFinal) { interim += ' ' + piece; continue; }
        // Some Android builds repeat earlier text in each new final result: keep the longer one.
        const last = finals[finals.length - 1];
        if (last && piece.toLowerCase().startsWith(last.toLowerCase())) finals[finals.length - 1] = piece;
        else if (piece) finals.push(piece);
      }
      showHeard((finals.join(' ') + interim).trim());
    };

    rec.onerror = e => { errorCode = e.error; };

    rec.onend = () => {
      state.listening = false;
      state.recognition = null;
      setMicUI(false);
      showCaption();                // start the 6 s fade now that the mic is released
      if (errorCode === 'no-speech') return say(t('noSpeech'));
      if (errorCode === 'not-allowed' || errorCode === 'service-not-allowed') { $('mic-blocked').hidden = false; return; }
      if (errorCode && errorCode !== 'aborted') return UI.showToast(t('micError', { code: errorCode }), 'error');
      const text = (finals.join(' ') + interim).trim();
      if (text) handleText(text);
    };

    try {
      rec.start();
    } catch (err) {
      UI.showToast(t('micError', { code: err.message }), 'error');
      return;
    }
    state.recognition = rec;
    state.listening = true;
    $('mic-blocked').hidden = true;     // permission may have been given since
    setMicUI(true);
  }

  // Stop listening (called on release). The final text arrives in onend.
  function stopListening() {
    if (state.recognition) {
      try { state.recognition.stop(); } catch (e) { /* already stopped */ }
    }
  }

  // Wire up the mic button, or explain why voice is not available.
  function setupMic() {
    const mic = $('mic');
    if (!SpeechRec || !window.isSecureContext) {
      mic.hidden = true;
      $('mic-label').hidden = true;
      $('mic-unsupported').hidden = false;
      typeSticky = true;            // no mic: the typing line stays open
      setTyping(true, false);
      return;
    }
    mic.addEventListener('pointerdown', e => {
      if (e.button !== undefined && e.button !== 0) return;   // left button / touch only
      e.preventDefault();                                     // no text selection or focus jump
      startListening();
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(type => mic.addEventListener(type, stopListening));
    mic.addEventListener('contextmenu', e => e.preventDefault());   // no long-press menu on mobile
    mic.addEventListener('selectstart', e => e.preventDefault());

    // Keyboard: hold Space while the mic is focused.
    mic.addEventListener('keydown', e => {
      if (e.code === 'Space' || e.key === ' ') { e.preventDefault(); if (!e.repeat) startListening(); }
    });
    mic.addEventListener('keyup', e => {
      if (e.code === 'Space' || e.key === ' ') { e.preventDefault(); stopListening(); }
    });
    mic.addEventListener('blur', stopListening);
  }

  /* ================================================================ *
   * First load, sample order, demo shop details
   * ================================================================ */

  const SAMPLE_ORDER = 'Dolo 650 do patta, Pan-D ek strip, Ajithral ek patta';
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
    if (!res.data.bills.length) { list.appendChild(el('li', 'list-empty', t('todayEmpty'))); return; }

    res.data.bills.forEach(bill => {
      const li = el('li');
      const time = new Date(bill.time).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
      li.appendChild(el('div', 'item-name', `#${bill.billNo} · ${time}${bill.customer ? ' · ' + bill.customer : ''}`));
      li.appendChild(el('div', 'item-meta', bill.lines.map(l =>
        `${l.name} × ${formatQty(l.qty)}${l.unit === 'tab' ? ' ' + t('tablet') : ''}`).join(', ')));
      li.appendChild(el('div', 'item-side', money(bill.total)));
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
    // "Try a sample order": a real order through the normal path (lines, a question, the spoken reply).
    $('btn-sample').addEventListener('click', () => handleText(SAMPLE_ORDER));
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
      if (view === 'stock' && stockDirty) loadStock();
      if (view === 'today') loadToday();
      if (view !== 'today') disarmReset();
    });

    // Redraw labels and questions in the new language.
    document.addEventListener('pharmi:lang', () => {
      render();
      setMicUI(state.listening);
      disarmReset();
    });

    bootCheck();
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

  window.PharmiApp = { handleText, getBill };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
