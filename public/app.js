/*
 * app.js — DawaBol voice billing logic (Step 4).
 *
 * Needs (loaded before this file): parser.js -> window.DawaParser, ui.js -> window.DawaUI.
 * Plain browser JavaScript, no libraries. All text goes in with textContent (never innerHTML).
 *
 * The single entry point is handleText(text): the mic and the typing box both call it,
 * so speaking and typing behave exactly the same.
 * For testing: window.DawaApp = { handleText, getBill }.
 */
(function () {
  'use strict';

  const P = window.DawaParser;
  const UI = window.DawaUI || { t: k => k, showToast: () => {}, setView: () => {}, getLang: () => 'en' };
  const t = (key, vars) => UI.t(key, vars);
  const $ = id => document.getElementById(id);

  // The API lives on the same server. DAWA_API_BASE lets a test run this file against another host.
  const API = window.DAWA_API_BASE || '';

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
    stockIn: [],               // purchase lines waiting for confirm: [{ key, item, qty, unit, batch, expiry, price }]
    newItem: null,             // new-medicine card values (or null)
    focus: 'bill',             // what the chemist worked on last: "bill" or "stockin" (for replies and "haan")
    customer: '',              // optional customer name for this bill ("Sharma ji")
    info: null,                // answer panel for shop questions: { title, rows: [text] }
    warnings: [],              // double-dose warnings from /api/check
    spokenWarnings: new Set(), // ingredients already warned about out loud (once per bill)
    lastCheckKey: '',          // ids last sent to /api/check
    queue: Promise.resolve()   // makes sure one utterance is finished before the next starts
  };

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

  function billTotal() { return round2(state.lines.reduce((s, l) => s + lineAmount(l), 0)); }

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
    try { data = await res.json(); } catch (e) { /* empty body */ }
    return { status: res.status, data: data || {} };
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

  // Show a reply under "You said" and speak it (quiet = show only).
  function say(text, quiet) {
    $('reply').textContent = text || '';
    if (!quiet) speak(text);
  }

  // Show what was heard (live or final) in the "You said" box.
  function showHeard(text) {
    const heard = $('heard');
    heard.textContent = text || '…';
    heard.dataset.filled = text ? '1' : '';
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
    if (!segment.qtyMissing) return addLine(item, segment.qty, unit);
    const existing = state.lines.find(l => l.item.id === item.id && l.unit === unit);
    const line = existing || addLine(item, 1, unit);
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
    setCustomer('');
    clearInsights();
    $('saved').hidden = true;
    billCard().hidden = false;
    render();
  }

  // The card that holds the bill lines (hidden while the "saved" card is shown).
  function billCard() { return $('bill-lines').parentElement; }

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
        const cached = JSON.parse(window.sessionStorage.getItem('dawabol.saltNames') || 'null');
        if (Array.isArray(cached) && cached.length) return cached;
      } catch (e) { /* storage blocked */ }
      const res = await api('/api/salts/names');
      const names = res.status === 200 && Array.isArray(res.data.names) ? res.data.names : [];
      if (names.length) {
        try { window.sessionStorage.setItem('dawabol.saltNames', JSON.stringify(names)); } catch (e) { /* ignore */ }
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

    const body = { lines: state.lines.map(l => ({ id: l.item.id, qty: l.qty, unit: l.unit })), customer: state.customer };
    const res = await api('/api/bills', { method: 'POST', body });

    if (res.status === 201) {
      const bill = res.data;
      state.saved = bill;
      state.lines = [];
      state.questions = [];
      clearInsights();
      render();
      billCard().hidden = true;
      $('saved').hidden = false;
      $('saved-billno').textContent = `#${bill.billNo} · ${money(bill.total)}`;
      $('btn-whatsapp').href = 'https://wa.me/?text=' + encodeURIComponent(whatsappText(bill));
      stockDirty = true;
      return say(t('savedSay', { total: money(bill.total) }));
    }
    if (res.status === 409) {
      // Not enough stock: say what the server said and keep the bill so it can be fixed.
      UI.showToast(res.data.error, 'warn');
      return say(res.data.error);
    }
    UI.showToast(res.data.error || t('error'), 'error');
  }

  // Plain-text bill for WhatsApp.
  function whatsappText(bill) {
    const when = new Date(bill.time).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
    const rows = ['DawaBol', `Bill #${bill.billNo}`, when].concat(bill.customer ? [bill.customer] : [], ['']);
    bill.lines.forEach(l => {
      rows.push(`${l.name} × ${formatQty(l.qty)}${l.unit === 'tab' ? ' ' + t('tablet') : ''} = ${money(l.amount)}`);
    });
    rows.push('', `${t('total')}: ${money(bill.total)}`);
    return rows.join('\n');
  }

  // The closing reply: ask the next question, or read the total.
  // A double-dose warning is spoken once per ingredient per bill; the banner stays on screen.
  async function finishReply() {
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
    const all = [text].concat(fresh.map(warningText)).filter(Boolean).join(' ');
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
    if (q && !special && await answerQuestion(q, text)) return finishReply();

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
    const customer = P.detectCustomer(text);
    if (customer) {
      setCustomer(customer.name);
      orderText = customer.rest;
      if (!P.parse(orderText).length) { render(); return say(t('customerSet', { name: customer.name })); }
    }
    const segments = P.parse(orderText);
    if (!segments.length) {
      // Not understood: repeat the pending question, or say so.
      return say(q ? spokenPrompt(q) : t('notUnderstood'));
    }
    await addSegments(segments);
    await finishReply();
  }

  /* ================================================================ *
   * Customer name, repeat order, shop questions
   * ================================================================ */

  // Set (or clear) the customer name for this bill and show it in the box above the bill.
  function setCustomer(name) {
    state.customer = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    const input = $('customer-input');
    if (input) input.value = state.customer;
    const clearBtn = $('customer-clear');
    if (clearBtn) clearBtn.hidden = !state.customer;
  }

  // Create the "Customer: [Sharma ji] ×" row at the top of the bill card (once).
  function buildCustomerRow() {
    if ($('customer-input')) return;
    const row = el('div', 'customer-row');
    const label = el('label', 'customer-label', t('customerLabel'));
    label.setAttribute('for', 'customer-input');
    label.dataset.i18n = 'customerLabel';
    const input = el('input', 'customer-input');
    input.id = 'customer-input';
    input.type = 'text';
    input.maxLength = 40;
    input.autocomplete = 'off';
    input.placeholder = t('customerPlaceholder');
    input.dataset.i18nPlaceholder = 'customerPlaceholder';
    input.addEventListener('input', () => {
      state.customer = input.value.replace(/\s+/g, ' ').trim().slice(0, 40);
      $('customer-clear').hidden = !state.customer;
    });
    const clearBtn = el('button', 'customer-clear', '×');
    clearBtn.id = 'customer-clear';
    clearBtn.type = 'button';
    clearBtn.hidden = true;
    clearBtn.setAttribute('aria-label', t('clearCustomer'));
    clearBtn.dataset.i18nAria = 'clearCustomer';
    clearBtn.addEventListener('click', () => { setCustomer(''); input.focus(); });
    row.appendChild(label);
    row.appendChild(input);
    row.appendChild(clearBtn);
    const card = billCard();
    card.insertBefore(row, $('bill-empty'));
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
    const v = { stock: item.stock, price: item.price, batch: item.batch || '', expiry: item.expiry || '', rx: item.rx === null ? '' : String(item.rx) };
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
    form.appendChild(grid);
    const actions = el('div', 'form-actions');
    actions.appendChild(button('btn btn-ghost', t('cancel'), () => { li.removeChild(form); }));
    actions.appendChild(button('btn btn-primary', t('save'), async () => {
      const body = {
        stock: Number(v.stock), price: Number(v.price), batch: v.batch, expiry: v.expiry,
        rx: v.rx === 'true' ? true : v.rx === 'false' ? false : null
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
    renderBill();
    renderQuestions();
    renderStockIn();
    renderNewItem();
    // A new question appeared: bring it into view (below the sticky header and "You said").
    const box = $('questions');
    if (state.questions.length > shownQuestions && typeof box.scrollIntoView === 'function') {
      const calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      box.scrollIntoView({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' });
    }
    shownQuestions = state.questions.length;
    measureLayout();
  }

  // Tell the CSS how tall the sticky header, the "You said" card and the mic dock really are
  // (they change with language and text wrapping), so nothing hides behind them.
  function measureLayout() {
    const root = document.documentElement;
    if (!root || !root.style || typeof root.style.setProperty !== 'function') return;
    const header = document.querySelector('.topbar');
    const heard = $('heard').parentElement;
    const dock = $('mic').parentElement;
    if (header && header.offsetHeight) root.style.setProperty('--topbar-h', header.offsetHeight + 'px');
    if (heard && heard.offsetHeight) root.style.setProperty('--heard-h', heard.offsetHeight + 'px');
    if (dock && dock.offsetHeight) root.style.setProperty('--dock-h', dock.offsetHeight + 'px');
  }

  // Draw every bill line: name, Rx tag, − qty + stepper, unit, price per pack, amount, remove.
  function renderBill() {
    const list = $('bill-lines');
    clear(list);
    $('bill-empty').hidden = state.lines.length > 0;

    state.lines.forEach(line => {
      const item = line.item;
      const name = displayName(item);
      const short = packsNeeded(line) > item.stock;                 // not enough in stock for this line
      const li = el('li', short ? 'bill-line line-out' : 'bill-line');

      const top = el('div', 'line-top');
      top.appendChild(el('span', 'line-name', name));
      if (item.rx === true) {
        const rx = el('span', 'rx-tag', 'Rx');
        rx.title = t('rxNeeded');
        top.appendChild(rx);
      }

      const meta = el('div', 'line-meta');
      const stepper = el('div', 'stepper');
      const minus = button('step-btn', '−', () => { setQty(line, line.qty - 1); return finishReply(); });
      minus.setAttribute('aria-label', t('decrease', { name }));
      const plus = button('step-btn', '+', () => { setQty(line, line.qty + 1); return finishReply(); });
      plus.setAttribute('aria-label', t('increase', { name }));
      stepper.appendChild(minus);
      stepper.appendChild(el('span', 'qty-val', formatQty(line.qty)));
      stepper.appendChild(plus);
      meta.appendChild(stepper);
      meta.appendChild(el('span', 'unit-label', line.unit === 'tab' ? t('tablet') : (item.pack || t('pack'))));
      meta.appendChild(el('span', 'unit-price', `${money(item.price)} / ${item.pack || t('pack')}`));

      const remove = button('line-remove', '×', () => { removeLine(line.key); return finishReply(); });
      remove.setAttribute('aria-label', t('removeItem', { name }));

      li.appendChild(top);
      li.appendChild(el('span', 'line-amount', money(lineAmount(line))));
      li.appendChild(remove);
      li.appendChild(meta);
      if (short) {
        li.appendChild(el('div', 'line-stock-note',
          item.stock > 0 ? t('onlyLeft', { n: formatQty(item.stock), unit: unitWord(item, 'pack', item.stock) }) : t('outOfStock')));
      }

      // "Same salt, ₹12 sasta: Paracip 650" + Badlein
      const sub = line.subs && line.subs[0];
      if (sub) {
        const chip = el('div', 'cheaper-chip');
        chip.appendChild(el('span', 'cheaper-text',
          t(sub.per === 'pack' ? 'cheaperChip' : 'cheaperChipUnit', { saves: money(sub.saves), name: displayName(sub) })));
        chip.appendChild(button('chip-btn', t('switchBtn'), () => swapToCheaper(line)));
        li.appendChild(chip);
      }
      list.appendChild(li);
    });

    $('bill-total').textContent = money(billTotal());
    renderWarnings();
  }

  // Orange banner above the total when one ingredient is in two or more medicines.
  function renderWarnings() {
    let banner = $('dose-warning');
    if (!banner) {
      const totalRow = $('bill-total').parentElement;
      banner = el('div', 'dose-warning');
      banner.id = 'dose-warning';
      totalRow.parentElement.insertBefore(banner, totalRow);
    }
    clear(banner);
    banner.hidden = !state.warnings.length || !state.lines.length;
    state.warnings.forEach(w => banner.appendChild(el('p', '', warningText(w))));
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

      if (q.type === 'qty') {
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
    rec.lang = $('speech-lang').value || 'hi-IN';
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
      if (errorCode === 'no-speech') return say(t('noSpeech'));
      if (errorCode === 'not-allowed' || errorCode === 'service-not-allowed') return UI.showToast(t('micDenied'), 'error');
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
    // Typing box: Enter or the Add button (the form submit covers both).
    $('type-form').addEventListener('submit', e => {
      e.preventDefault();
      const input = $('type-input');
      const text = input.value;
      input.value = '';
      handleText(text);
    });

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
    document.addEventListener('dawa:view', e => {
      const view = e.detail && e.detail.view;
      if (view === 'stock' && stockDirty) loadStock();
      if (view === 'today') loadToday();
      if (view !== 'today') disarmReset();
    });

    // Redraw labels and questions in the new language.
    document.addEventListener('dawa:lang', () => {
      render();
      setMicUI(state.listening);
      disarmReset();
    });

    setupMic();
    render();
    loadSaltNames();
    buildCustomerRow();

    // Re-measure when the window size or fonts change (Mukta loads after first paint).
    window.addEventListener('resize', measureLayout);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(measureLayout);
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(measureLayout);
      [document.querySelector('.topbar'), $('heard').parentElement, $('mic').parentElement]
        .forEach(node => { if (node) ro.observe(node); });
    }
  }

  window.DawaApp = { handleText, getBill };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
