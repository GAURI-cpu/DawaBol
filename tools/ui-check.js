/*
 * ui-check.js — drives the real app in headless Chrome / Edge and checks every tab at five sizes in both themes.
 *
 * Run:  node tools/ui-check.js [--out reports/ui] [--keep]      (CHROME_PATH=... to pick the browser)
 *
 * Starts the server on a throw-away copy of data/stock.demo.json, opens the app, signs in to the demo shop
 * ("Try demo shop"), goes through the first-run cards, makes a sale, and in the dark and light themes at 390×844, 768×1024, 1280×800, 1440×900 and 1920×1080
 * checks on each tab (Counter, Stock, Alerts, Today):
 *   - the layout for the width (phone / tablet: bottom tabs; desktop: sidebar + right panel)
 *   - no page scroll (only the main area scrolls), nothing hidden behind the mic
 *   - every visible button / link / input is at least 44 × 44 px
 *   - keyboard focus is visible (an outline or a ring)
 *   - text contrast at least 4.5:1 (3:1 for large text)
 *   - no JavaScript errors in the console
 * Writes a screenshot per tab and size, and exits with code 1 if anything failed.
 * Node built-ins only (http, child_process, the built-in WebSocket of Node 22+).
 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const argv = process.argv.slice(2);
const OUT = path.resolve(ROOT, argv.includes('--out') ? argv[argv.indexOf('--out') + 1] : path.join(os.tmpdir(), 'pharmi-ui'));
const PORT = 4300 + Math.floor(Math.random() * 200);
const DEBUG_PORT = 9300 + Math.floor(Math.random() * 200);
const BASE = `http://localhost:${PORT}`;
const SIZES = [[390, 844], [768, 1024], [1280, 800], [1440, 900], [1920, 1080]];
const THEMES = ['dark', 'light'];
const TABS = ['counter', 'stock', 'alerts', 'today'];

const sleep = ms => new Promise(r => setTimeout(r, ms));
let failures = 0;
const fail = msg => { failures++; console.log('FAIL  ' + msg); };
const pass = msg => console.log('PASS  ' + msg);

function findChrome() {
  const list = [process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean);
  return list.find(p => fs.existsSync(p));
}

// A tiny Chrome DevTools Protocol client.
async function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const waiting = new Map(), handlers = [];
  ws.onmessage = ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && waiting.has(msg.id)) { const { res, rej } = waiting.get(msg.id); waiting.delete(msg.id); msg.error ? rej(new Error(msg.error.message)) : res(msg.result); }
    else handlers.forEach(h => h(msg));
  };
  const send = (method, params) => new Promise((res, rej) => { const i = ++id; waiting.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params: params || {} })); });
  return { send, on: h => handlers.push(h), close: () => ws.close() };
}

// The clean test bill (tests/fixtures/invoice-clean.txt) laid out as a real text PDF, column by column.
const CLEAN_BILL = (() => {
  const cols = [30, 60, 200, 250, 310, 365, 400, 440, 495, 550, 590];
  const rows = [
    ['S.No', 'Product Name', 'Pack', 'Batch', 'Exp', 'Qty', 'Free', 'MRP', 'Rate', 'GST', 'Amount'],
    ['1', 'DOLO 650 TAB', "15'S", 'DL2411', '08/27', '10', '2', '33.00', '24.50', '12', '274.40'],
    ['2', 'PAN-D CAP', "15'S", 'PD552', 'Sep-27', '5', '0', '199.00', '145.00', '12', '812.00'],
    ['3', 'TELMA 40 TAB', "15'S", 'T234', '03/2028', '20', '0', '180.00', '130.00', '12', '2912.00']];
  const out = [[40, 800, 'SHIV DISTRIBUTORS PVT LTD'], [40, 785, '12, Main Road, Hisar   GSTIN: 06ABCDE1234F1Z5'], [40, 765, 'TAX INVOICE'],
    [40, 750, 'Invoice No: SD/2611/045'], [400, 750, 'Date: 12/11/2026'], [40, 735, 'Bill To: Shivam Pharma, Tohana']];
  rows.forEach((r, i) => r.forEach((text, c) => out.push([cols[c], 700 - i * 18, text])));
  out.push([400, 610, 'Grand Total'], [550, 610, '3998.40']);
  return out;
})();
const OCR_BILL = ['CITY DRUG HOUSE', 'Invoice No: CDH-1192   Date: 28/10/2026',
  'Item Description      Batch    Exp     Qty  Free  MRP     Rate    GST  Amt',
  'Azithral 500 Tab 5s   AZ5501   09/27   10   0     119.00  88.50   12   885.00',
  'Montair LC Tab 10s    ML7712   03/28   5    1     245.00  181.20  12   906.00',
  'Pan 40 Tab 15s        P1182    01/27   8    0     160.00  118.40  12   947.20',
  'Grand Total 2738.20'];

// A minimal one-page PDF with Helvetica text at the given points (enough for pdf.js text extraction).
function makePdf(items) {
  const esc = s => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const content = items.map(([x, y, text]) => `BT /F1 9 Tf ${x} ${y} Td (${esc(text)}) Tj ET`).join('\n');
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 640 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let pdf = '%PDF-1.4\n';
  const offsets = objs.map((o, i) => { const at = Buffer.byteLength(pdf); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('') +
    `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

async function main() {
  const chrome = findChrome();
  if (!chrome) { console.log('No Chrome or Edge found (set CHROME_PATH).'); process.exit(2); }
  fs.mkdirSync(OUT, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pharmi-ui-'));
  fs.copyFileSync(path.join(ROOT, 'data', 'stock.demo.json'), path.join(tmp, 'stock.demo.json'));
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: { ...process.env, PORT: String(PORT), PHARMI_DATA_DIR: tmp, PHARMI_QUIET: '1' }, stdio: 'ignore' });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pharmi-chrome-'));
  const browser = spawn(chrome, ['--headless=new', `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${profile}`, '--no-first-run',
    '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars', '--mute-audio',
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', 'about:blank'], { stdio: 'ignore' });   // a fake webcam for the bill-scan camera
  const cleanup = () => { try { browser.kill(); } catch {} try { server.kill(); } catch {} setTimeout(() => { fs.rmSync(tmp, { recursive: true, force: true }); try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} }, 800); };
  try {
    for (let i = 0; i < 100; i++) { try { if ((await fetch(BASE + '/api/health')).ok) break; } catch {} await sleep(100); }
    let target = null;
    for (let i = 0; i < 100 && !target; i++) {
      try { target = (await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json()).find(t => t.type === 'page'); } catch {}
      if (!target) await sleep(100);
    }
    const c = await cdp(target.webSocketDebuggerUrl);
    const errors = [];
    c.on(m => {
      if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception ? m.params.exceptionDetails.exception.description : m.params.exceptionDetails.text);
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map(a => a.value || a.description).join(' '));
      if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon|fonts\.g/.test(m.params.entry.url || '')) errors.push(m.params.entry.text + ' ' + (m.params.entry.url || ''));
    });
    await c.send('Runtime.enable'); await c.send('Log.enable'); await c.send('Page.enable');
    const evalJs = async (expr) => {
      const r = await c.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text);
      return r.result.value;
    };
    const waitFor = async (expr, ms, label) => {
      const until = Date.now() + (ms || 8000);
      while (Date.now() < until) { try { if (await evalJs(expr)) return true; } catch {} await sleep(100); }
      fail('timed out waiting for ' + (label || expr));
      return false;
    };
    const size = async (w, h) => c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 600 });
    const shot = async name => {
      const r = await c.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(r.data, 'base64'));
    };

    // ---- First load: splash → first-run cards → Counter ----
    await size(390, 844);
    await c.send('Page.navigate', { url: BASE + '/' });
    await waitFor(`document.readyState === 'complete' && document.getElementById('splash')`, 10000, 'the page');
    await shot('00-splash');
    // Not signed in: the sign-in screen (after the splash), then "Try demo shop" signs in with one tap.
    if (await waitFor(`!document.getElementById('auth').hidden && document.getElementById('btn-auth-demo')`, 10000, 'the sign-in screen')) pass('splash → "Sign in to your shop" (not signed in yet)');
    await shot('00-sign-in');
    await evalJs(`document.getElementById('btn-auth-to-signup').click()`);
    if (await waitFor(`document.getElementById('auth-new-confirm')`, 3000, 'the sign-up screen')) pass('"Create shop account" opens the sign-up screen');
    await shot('00-sign-up');
    await evalJs(`document.getElementById('btn-auth-to-signin').click()`);
    await waitFor(`document.getElementById('btn-auth-demo')`, 3000, 'back to sign in');
    await evalJs(`(() => { document.getElementById('auth-username').value = 'demo'; document.getElementById('auth-password').value = 'wrong-pass'; document.getElementById('btn-auth-signin').click(); })()`);
    if (await waitFor(`!document.getElementById('auth-error').hidden && /Wrong username or password/.test(document.getElementById('auth-error').textContent)`, 4000, 'a friendly wrong-password message')) pass('wrong password: "Wrong username or password"');
    await evalJs(`document.getElementById('btn-auth-demo').click()`);
    if (await waitFor(`document.getElementById('auth').hidden && !document.getElementById('onboarding').hidden`, 6000, 'first-run cards')) pass('"Try demo shop": signed in with one tap; first run: language card shown');
    await shot('01-onboarding-language');
    await evalJs(`[...document.querySelectorAll('#onboarding .btn')].find(b => b.textContent.includes('Hinglish')).click()`);
    if (await waitFor(`document.documentElement.lang === 'hi-Latn' && /Step|chunein/i.test(document.querySelector('#onboarding').textContent)`, 3000, 'Hinglish (loaded on demand)')) pass('first run: language chosen (Hinglish, loaded on demand)');
    await evalJs(`[...document.querySelectorAll('#onboarding .btn')].find(b => b.classList.contains('btn-primary')).click()`);
    await waitFor(`document.querySelector('#onboarding .ob-step') && /2/.test(document.querySelector('#onboarding .ob-step').textContent)`, 2000, 'mic test card');
    await shot('02-onboarding-mic');
    await evalJs(`[...document.querySelectorAll('#onboarding .btn-text')][0].click()`);   // skip
    await waitFor(`document.getElementById('ob-shop')`, 2000, 'shop name card');
    await shot('03-onboarding-shop');
    await evalJs(`(() => { const i = document.getElementById('ob-shop'); i.value = 'Shivam Pharma'; [...document.querySelectorAll('#onboarding .btn-primary')].pop().click(); })()`);
    if (await waitFor(`document.getElementById('onboarding').hidden && !document.getElementById('view-counter').hidden`, 4000, 'Counter after first run')) pass('first run: shop name saved, Counter opened');
    const shop = await evalJs(`fetch('/api/settings').then(r => r.json()).then(d => d.shopName)`);
    shop === 'Shivam Pharma' ? pass('shop name reached the server') : fail('shop name not saved: ' + shop);
    await evalJs(`document.querySelector('[data-lang="en"]').click()`);
    await waitFor(`document.documentElement.lang === 'en'`, 3000, 'back to English');

    // ---- A sale on the counter, a bill, every tab ----
    await evalJs(`PharmiApp.handleText('Dolo 650 do patta, Pan-D ek strip')`);
    await waitFor(`/₹/.test(document.getElementById('counter-total').textContent) && PharmiApp.getBill().lines.length === 2`, 5000, 'the counter total');
    const bill = await evalJs(`PharmiApp.getBill()`);
    bill.lines.length === 2 ? pass(`order understood: ${bill.lines.map(l => l.name + ' ×' + l.qty).join(', ')} = ₹${bill.total}`) : fail('order lines: ' + JSON.stringify(bill.lines));
    await shot('04-counter-total');
    await evalJs(`PharmiApp.handleText('agla')`);
    await waitFor(`!document.getElementById('undo-toast').hidden`, 4000, 'the Undo toast after a quick sale');
    pass('quick sale saved with an Undo toast');
    await shot('05-undo-toast');
    // Undo puts the sale back on screen; then a real tap on "Next customer" (at its centre, so nothing may cover it)
    // saves it once and leaves an empty counter.
    await evalJs(`document.querySelector('#undo-toast .undo-btn').click()`);
    if (await waitFor(`PharmiApp.getBill().lines.length === 2`, 4000, 'the lines back after Undo')) pass('Undo after a quick sale puts its lines back on the counter');
    const nextAt = await evalJs(`(() => { const b = document.getElementById('btn-counter-next'); b.scrollIntoView({ block: 'center' });
      const r = b.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, top = document.elementFromPoint(x, y);
      return { x, y, free: !!top && b.contains(top), on: top ? top.id || top.className : '' }; })()`);
    nextAt.free ? pass('"Next customer" is not covered by the mic dock or a toast') : fail('"Next customer" is covered by: ' + nextAt.on);
    for (const type of ['mousePressed', 'mouseReleased']) await c.send('Input.dispatchMouseEvent', { type, x: nextAt.x, y: nextAt.y, button: 'left', clickCount: 1 });
    if (await waitFor(`!PharmiApp.getBill().lines.length && !PharmiApp.getBill().questions.length && document.getElementById('counter-total').textContent === '₹0' && !document.getElementById('undo-toast').hidden`, 4000, 'an empty counter after Next customer')) {
      pass('"Next customer" tap: saved once (Undo toast), counter empty, total ₹0');
    }
    await evalJs(`PharmiApp.handleText('expiry batao')`);
    await waitFor(`!document.getElementById('view-alerts').hidden && document.querySelector('#alerts-body .alert-section')`, 4000, '"expiry batao" opening Alerts');
    pass('"expiry batao" opens the Alerts tab');
    await evalJs(`PharmiApp.handleText('stock kholo')`);
    await waitFor(`!document.getElementById('view-stock').hidden && document.querySelector('#stock-list .row')`, 4000, 'the stock list');
    pass('"stock kholo" opens Stock with the list');
    await evalJs(`PharmiApp.handleText('sheet kholo')`);
    await waitFor(`!document.getElementById('stock-pane-sheet').hidden`, 3000, 'the voice sheet pane');
    pass('"sheet kholo" opens Stock › Voice sheet');
    await evalJs(`PharmiApp.handleText('aaj ka hisaab')`);
    await waitFor(`!document.getElementById('view-today').hidden && document.querySelector('#today-list .row')`, 4000, "today's sales");
    pass('"aaj ka hisaab" opens Today with the sale');
    await evalJs(`document.getElementById('btn-help').click()`);
    await waitFor(`!document.getElementById('help-sheet').hidden && document.querySelectorAll('#help-list .help-item').length > 20`, 3000, 'the help sheet');
    pass(`"?" lists ${await evalJs(`document.querySelectorAll('#help-list .help-item').length`)} voice commands`);
    await shot('06-help');
    await evalJs(`document.querySelector('#help-sheet .sheet-close').click()`);

    // ---- Misheard speech: never match from almost nothing, re-split run-together words, confirm when unsure ----
    {
      const sayIt = text => evalJs(`PharmiApp.handleText(${JSON.stringify(text)})`);
      const snap = () => evalJs(`PharmiApp.getBill()`);
      await sayIt('do patte');
      if (await waitFor(`PharmiApp.getBill().questions.some(q => q.type === 'name' && /quantity: 2/.test(q.prompt))`, 4000, '"Which medicine? (quantity: 2 strips)"')) {
        const b = await snap();
        b.lines.length === 0 ? pass(`"do patte" asks "${b.questions[0].prompt}" and matches nothing`) : fail('"do patte" added ' + JSON.stringify(b.lines));
      }
      await shot('16-ask-name');
      await sayIt('Dolo 650');
      if (await waitFor(`PharmiApp.getBill().lines.some(l => /Dolo 650/.test(l.name) && l.qty === 2) && !PharmiApp.getBill().questions.length`, 4000, 'the answer with the kept quantity')) pass('the answer "Dolo 650" gets the kept quantity: Dolo 650 ×2');
      await sayIt('agla');
      await waitFor(`!PharmiApp.getBill().lines.length`, 4000, 'sale saved');
      await sayIt('dolodo patte 650 pan d ek');
      if (await waitFor(`(b => b.lines.length === 2 && b.lines.some(l => /Dolo 650/.test(l.name) && l.qty === 2) && b.lines.some(l => /Pan-D/.test(l.name) && l.qty === 1))(PharmiApp.getBill())`, 5000, 'the re-split order')) {
        pass(`"dolodo patte 650 pan d ek" read as "${await evalJs(`document.getElementById('heard').textContent`)}": Dolo 650 ×2, Pan-D ×1`);
      }
      await sayIt('agla');
      await waitFor(`!PharmiApp.getBill().lines.length`, 4000, 'sale saved');
      await sayIt('dol ek');
      if (await waitFor(`PharmiApp.getBill().questions.length > 0`, 4000, 'a confirm question for "dol"')) {
        const b = await snap();
        b.lines.length === 0 ? pass(`"dol ek" is not added silently: "${b.questions[0].prompt}"`) : fail('"dol ek" added ' + JSON.stringify(b.lines));
      }
      await shot('17-confirm-unsure');
      await sayIt('yes');
      if (await waitFor(`PharmiApp.getBill().lines.length === 1 && !PharmiApp.getBill().questions.length`, 4000, '"yes" confirming the guess')) pass(`"yes" confirms it: ${(await snap()).lines.map(l => l.name + ' ×' + l.qty).join(', ')}`);
      await sayIt('agla');
      await waitFor(`!PharmiApp.getBill().lines.length`, 4000, 'sale saved');
    }

    // ---- More flows: checkout, parchi check, stock-in, Undo, voice sheet, new medicine, Hindi ----
    const say = text => evalJs(`PharmiApp.handleText(${JSON.stringify(text)})`);
    await say('Telma 40 ek patta');
    await say('bill banao');
    if (await waitFor(`!document.getElementById('checkout').hidden`, 3000, 'checkout after "bill banao"')) pass('"bill banao" opens checkout');
    await say('UPI se');
    await say('haan');
    // Telma 40 needs a prescription: Pharmi asks for the doctor once before saving.
    if (await evalJs(`PharmiApp.getBill().questions.some(q => q.type === 'doctor')`)) { pass('Rx medicine: asks for the doctor before saving'); await say('Dr Mehta'); }
    if (await waitFor(`!document.getElementById('saved').hidden && /#\\d+/.test(document.getElementById('saved-billno').textContent)`, 4000, 'the saved bill'))
      pass('UPI bill saved: ' + await evalJs(`document.getElementById('saved-billno').textContent`));
    await shot('07-saved-bill');
    await evalJs(`document.getElementById('btn-new').click()`);
    await say('parchi check Dolo 650, Crocin 500 bas');
    if (await waitFor(`!document.getElementById('check-card').hidden && document.querySelectorAll('#check-list .check-row').length === 2`, 4000, 'parchi check rows'))
      pass('parchi check: ' + await evalJs(`document.getElementById('check-summary').textContent`));
    await shot('08-parchi-check');
    await evalJs(`document.getElementById('btn-check-close').click()`);
    await waitFor(`!document.getElementById('undo-toast').hidden && document.getElementById('check-card').hidden`, 2000, 'Undo after closing the check');
    await evalJs(`[...document.querySelectorAll('#undo-toast .undo-btn')][0].click()`);
    if (await waitFor(`!document.getElementById('check-card').hidden`, 2000, 'the check back after Undo')) pass('closing the parchi check has Undo');
    await evalJs(`document.getElementById('btn-check-close').click()`);
    await say('Dolo 650 do patta');
    await waitFor(`PharmiApp.getBill().lines.length === 1`, 3000, 'one line');
    await evalJs(`document.querySelector('#counter-lines .cl-remove').click()`);
    await waitFor(`PharmiApp.getBill().lines.length === 0`, 2000, 'line removed');
    await evalJs(`[...document.querySelectorAll('#undo-toast .undo-btn')][0].click()`);
    if (await waitFor(`PharmiApp.getBill().lines.length === 1`, 2000, 'the line back after Undo')) pass('removing a line has Undo');
    await say('agla');
    await say('stock aaya Telma 40 bees patte batch T234 expiry March 2028');
    if (await waitFor(`!document.getElementById('view-stock').hidden && !document.getElementById('stockin-card').hidden`, 4000, 'the stock-in card on the Stock tab'))
      pass('"stock aaya …" opens the stock-in card on the Stock tab');
    await shot('09-stock-in');
    await say('haan');
    if (await waitFor(`document.getElementById('stockin-card').hidden`, 4000, 'stock-in confirmed')) pass('stock-in confirmed by "haan"');
    await say('naya item Sugar Free Gold, MRP 185, das dabbe');
    if (await waitFor(`!document.getElementById('newitem-card').hidden`, 3000, 'the new medicine card')) pass('"naya item …" opens the new-medicine card');
    await evalJs(`document.getElementById('btn-newitem-cancel').click()`);
    await say('sheet kholo');
    await waitFor(`!document.getElementById('stock-pane-sheet').hidden`, 2000, 'sheet pane');
    await say('Telma 40, Glenmark, batch T234, expiry March 2028, bees patte, MRP 180, rate 120');
    if (await waitFor(`document.querySelectorAll('#sheet-rows tr').length === 1`, 4000, 'a sheet row')) pass('voice sheet: a spoken purchase row lands in the table');
    await shot('10-voice-sheet');
    await evalJs(`document.querySelector('[data-lang="hi"]').click()`);
    if (await waitFor(`document.documentElement.lang === 'hi' && document.getElementById('page-title').textContent !== 'Stock'`, 3000, 'Hindi labels'))
      pass('Hindi labels: header "' + await evalJs(`document.getElementById('page-title').textContent`) + '"');
    await shot('11-hindi');
    await evalJs(`document.querySelector('[data-lang="en"]').click()`);
    await waitFor(`document.documentElement.lang === 'en'`, 3000, 'back to English');
    // Themes: voice commands, the sun / moon button, saved for the next visit
    await say('light mode');
    if (await waitFor(`document.documentElement.dataset.theme === 'light' && localStorage.getItem('pharmi_theme') === 'light' && document.querySelector('meta[name="theme-color"]').content === '#FFFFFF'`, 2000, '"light mode"'))
      pass('"light mode" switches to the light theme (saved, theme-color #FFFFFF)');
    await say('dark mode');
    if (await waitFor(`document.documentElement.dataset.theme === 'dark'`, 2000, '"dark mode"')) pass('"dark mode" switches back');
    await evalJs(`document.querySelector('.topbar .theme-toggle').click()`);
    if (await waitFor(`document.documentElement.dataset.theme === 'light'`, 2000, 'the sun / moon toggle')) pass('the header sun / moon button toggles the theme');
    await say('auto theme');
    if (await waitFor(`localStorage.getItem('pharmi_theme') === 'auto' && document.documentElement.dataset.themePref === 'auto'`, 2000, '"auto theme"')) pass('"auto theme" follows the device');
    await evalJs(`PharmiApp.setTheme('dark')`);

    // ---- Scan purchase bill: PDF (real text PDF), photo (real OCR), camera (fake webcam), review, save, duplicate ----
    const loaded = await evalJs(`performance.getEntriesByType('resource').map(e => e.name).filter(n => /vendor\\/(pdfjs|tesseract)/.test(n)).length`);
    loaded === 0 ? pass('first load: no OCR / PDF library loaded') : fail(loaded + ' OCR / PDF files loaded before the feature opened');
    await say('purchase bill scan karo');
    if (await waitFor(`!document.getElementById('scan-sheet').hidden && !document.getElementById('view-stock').hidden`, 3000, '"purchase bill scan karo"'))
      pass('"purchase bill scan karo" opens the scan sheet on Stock');
    await shot('12-scan-sheet');
    const pdfB64 = makePdf(CLEAN_BILL).toString('base64');
    const upload = (inputId, b64, name, type) => evalJs(`(() => { const bin = atob(${JSON.stringify(b64)}); const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const dt = new DataTransfer(); dt.items.add(new File([bytes], ${JSON.stringify(name)}, { type: ${JSON.stringify(type)} }));
      const input = document.getElementById(${JSON.stringify(inputId)}); input.files = dt.files; input.dispatchEvent(new Event('change')); })()`);
    await upload('scan-pdf-input', pdfB64, 'bill.pdf', 'application/pdf');
    if (await waitFor(`!document.getElementById('scan-card').hidden && document.querySelectorAll('#scan-table tbody tr').length === 3`, 20000, 'the PDF read into the review')) {
      const r = await evalJs(`(() => ({ supplier: document.getElementById('scan-supplier').value, inv: document.getElementById('scan-invoiceNo').value,
        meds: [...document.querySelectorAll('#scan-table tbody tr')].map(tr => tr.querySelector('select').selectedOptions[0].textContent.split(' · ')[0]),
        totals: document.querySelector('.scan-totals .badge').textContent }))()`);
      pass(`PDF bill: ${r.supplier} · ${r.inv} · ${r.meds.join(', ')} · ${r.totals}`);
      if (r.meds.join('|') !== 'Dolo 650|Pan-D|Telma 40' || !/match/i.test(r.totals)) fail('PDF rows not matched as expected: ' + JSON.stringify(r));
    }
    await shot('13-scan-review');
    await say('teesri row expiry March 2029');
    if (await waitFor(`document.querySelectorAll('#scan-table tbody tr')[2].querySelector('.col-expiry input').value === 'Mar 2029'`, 2000, 'voice edit of row 3'))
      pass('"teesri row expiry March 2029" edits the review');
    const before = await evalJs(`fetch('/api/stock/M006').then(r => r.json()).then(d => d.stock)`);
    await evalJs(`document.getElementById('scan-save').click()`);
    if (await waitFor(`document.getElementById('scan-card').hidden`, 5000, 'the bill saved')) {
      const after = await evalJs(`fetch('/api/stock/M006').then(r => r.json())`);
      const b = (after.batches || []).find(x => x.batch === 'T234' && x.expiry === '2029-03');
      after.stock === before + 20 && b && b.invoiceNo === 'SD/2611/045' ? pass(`saved: Telma 40 stock ${before} → ${after.stock}, batch T234 exp 2029-03 from ${b.supplier}`) : fail('stock after save: ' + JSON.stringify(after.batches));
    }
    // The same PDF again: the review warns and Save is off.
    await evalJs(`document.getElementById('btn-scan-bill').click()`);
    await upload('scan-pdf-input', pdfB64, 'bill.pdf', 'application/pdf');
    if (await waitFor(`!document.getElementById('scan-card').hidden && document.querySelector('#scan-card .notice-danger') && document.getElementById('scan-save').disabled`, 20000, 'the duplicate warning'))
      pass('the same invoice again: "already added" and Save is off');
    await evalJs(`document.getElementById('scan-cancel').click()`);
    await waitFor(`!document.getElementById('confirm-sheet').hidden`, 2000, 'discard confirm');
    await evalJs(`document.getElementById('confirm-yes').click()`);
    // A photo of a bill: real OCR (Tesseract, offline)
    const png = await evalJs(`(async () => { const lines = ${JSON.stringify(OCR_BILL)}; const c = document.createElement('canvas'); c.width = 1700; c.height = 80 + lines.length * 46;
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#111'; g.font = '26px monospace';
      lines.forEach((l, i) => g.fillText(l, 30, 60 + i * 46));
      const blob = await new Promise(r => c.toBlob(r, 'image/png')); const buf = new Uint8Array(await blob.arrayBuffer());
      let s = ''; buf.forEach(b => { s += String.fromCharCode(b); }); return btoa(s); })()`);
    await evalJs(`document.getElementById('btn-scan-bill').click()`);
    const t0 = Date.now();
    await upload('scan-photo-input', png, 'bill.png', 'image/png');
    if (await waitFor(`!document.getElementById('scan-card').hidden && document.querySelectorAll('#scan-table tbody tr').length >= 3`, 90000, 'the photo read by OCR')) {
      const r = await evalJs(`(() => ({ inv: document.getElementById('scan-invoiceNo').value,
        rows: [...document.querySelectorAll('#scan-table tbody tr')].map(tr => [tr.querySelector('select').selectedOptions[0].textContent.split(' · ')[0],
          tr.querySelector('.col-batch input').value, tr.querySelector('.col-expiry input').value, tr.querySelector('.col-qty input').value]),
        amber: document.querySelectorAll('#scan-table td.missing').length }))()`);
      pass(`photo bill by OCR in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${r.inv} · ${r.rows.map(x => x.join(' ')).join(' | ')} · ${r.amber} amber cells`);
      const loadedNow = await evalJs(`performance.getEntriesByType('resource').map(e => e.name).filter(n => /vendor\\/tesseract/.test(n)).length`);
      loadedNow > 0 ? pass('Tesseract loaded from /vendor only when a photo was read') : fail('Tesseract not loaded from /vendor');
    }
    await shot('14-scan-photo-review');
    await evalJs(`document.getElementById('scan-cancel').click()`);
    await waitFor(`!document.getElementById('confirm-sheet').hidden`, 2000, 'discard confirm');
    await evalJs(`document.getElementById('confirm-yes').click()`);
    // Camera (Chrome's fake webcam): 3-2-1, then the picture is read (a test pattern has no rows → a clear message, no crash)
    await evalJs(`document.getElementById('btn-scan-bill').click()`);
    await evalJs(`document.getElementById('scan-camera-btn').click()`);
    if (await waitFor(`!document.getElementById('scan-camera').hidden && document.getElementById('scan-video').videoWidth > 0 && /[321]/.test(document.getElementById('scan-count').textContent)`, 5000, 'the camera with 3-2-1'))
      pass('camera opens with the 3-2-1 countdown');
    await shot('15-scan-camera');
    if (await waitFor(`!document.getElementById('scan-card').hidden && /no item rows/i.test(document.getElementById('scan-card').textContent)`, 60000, 'the auto-captured photo read'))
      pass('the photo is taken by itself after 3-2-1 and read (test pattern: "no item rows found")');
    await evalJs(`document.getElementById('scan-cancel').click()`);
    await waitFor(`!document.getElementById('confirm-sheet').hidden`, 2000, 'discard confirm');
    await evalJs(`document.getElementById('confirm-yes').click()`);

    await evalJs(`document.getElementById('tab-stock').click()`);
    await evalJs(`[...document.querySelectorAll('#stock-pane-switch .seg')][0].click()`);

    // ---- Layout and accessibility at three sizes ----
    const CHECK = `(() => {
      const out = { pageScroll: false, behindDock: [], small: [], lowContrast: [], noFocus: [] };
      const se = document.scrollingElement;
      out.pageScroll = se.scrollHeight > window.innerHeight + 1 || se.scrollWidth > window.innerWidth + 1;
      // Nothing behind the mic: scrolled to the bottom, the end of the open tab clears the mic block
      // (it floats over main on desktop; on phones and tablets main simply ends above the dock).
      const main = document.getElementById('main'), mic = document.querySelector('.mic-dock');
      main.scrollTop = main.scrollHeight;
      const micTop = mic.getBoundingClientRect().top, mainRect = main.getBoundingClientRect();
      const view = document.querySelector('.view:not([hidden])');
      const kids = [...view.children].filter(k => k.getBoundingClientRect().height > 0);
      const lastBottom = kids.length ? Math.max(...kids.map(k => k.getBoundingClientRect().bottom)) : mainRect.top;
      if (lastBottom > micTop + 1) out.behindDock.push('content ends ' + Math.round(lastBottom - micTop) + 'px behind the mic');
      out.gap = Math.round(micTop - lastBottom);
      out.rows = document.querySelectorAll('.view:not([hidden]) #stock-list .row').length;
      main.scrollTop = 0;
      // The layout for this width
      const shown = sel => { const e = document.querySelector(sel); return !!e && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0; };
      const w = window.innerWidth;
      out.layout = [];
      if (w >= 1024) {
        if (!shown('.sidebar-brand') || !shown('.side-panel')) out.layout.push('desktop needs the sidebar and the right panel');
        if (shown('.panel-art') !== (w >= 1280)) out.layout.push('the panel illustration shows only from 1280 px');
        const nav = document.querySelector('.bottom-nav').getBoundingClientRect();
        if (nav.left > 10 || nav.width > 260) out.layout.push('tabs belong in the sidebar');
      } else {
        if (shown('.sidebar-brand') || shown('.side-panel')) out.layout.push('no sidebar / panel below 1024 px');
        const nav = document.querySelector('.bottom-nav').getBoundingClientRect();
        if (Math.abs(nav.bottom - window.innerHeight) > 2) out.layout.push('tabs belong at the bottom');
        if (w >= 640 && view.getBoundingClientRect().width > 721) out.layout.push('tablet content is at most 720 px wide');
      }
      const visible = el => { const r = el.getBoundingClientRect(); if (!r.width || !r.height) return false;
        const s = getComputedStyle(el); if (s.visibility === 'hidden' || s.display === 'none' || s.opacity === '0') return false;
        return !el.closest('[hidden]') && !el.closest('.visually-hidden'); };
      const inViewport = r => r.bottom > 0 && r.top < window.innerHeight;
      const label = el => (el.id ? '#' + el.id : el.className ? '.' + String(el.className).split(' ')[0] : el.tagName) + ' "' + (el.textContent || el.value || el.getAttribute('aria-label') || '').trim().slice(0, 24) + '"';
      document.querySelectorAll('button, a[href], input:not([type=hidden]), select, summary, [role=button]').forEach(el => {
        if (!visible(el)) return;
        if (el.matches('input[type=radio], input[type=checkbox]')) el = el.closest('label') || el;
        if (el.matches('#sheet-table .cell')) return;            // table cells: the row is 44 px tall
        const r = el.getBoundingClientRect();
        if (Math.round(r.height) < 44 || Math.round(r.width) < 44) out.small.push(label(el) + ' ' + Math.round(r.width) + '×' + Math.round(r.height));
      });
      // Contrast: every visible text node's colour against the first opaque background behind it.
      const parse = c => { const m = c.match(/[\\d.]+/g); return m ? m.map(Number) : [0, 0, 0, 0]; };
      const lum = ([r, g, b]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
      // Background behind a text: the translucent layers (glass) composited over the first opaque one,
      // or over the page colour of the theme (--page-base) when there is none.
      const hex = h => { const m = /#([0-9a-f]{6})/i.exec(h || ''); return m ? [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16)) : [0, 0, 0]; };
      const pageBase = hex(getComputedStyle(document.documentElement).getPropertyValue('--page-base'));
      const bgOf = el => {
        const layers = [];
        for (let e = el; e; e = e.parentElement) {
          const c = parse(getComputedStyle(e).backgroundColor);
          const a = c.length < 4 ? 1 : c[3];
          if (a > 0) layers.push([c[0], c[1], c[2], a]);
          if (a >= 0.99) break;
        }
        let out = layers.length && layers[layers.length - 1][3] >= 0.99 ? layers.pop().slice(0, 3) : pageBase;
        for (let i = layers.length - 1; i >= 0; i--) { const [r, g, b, a] = layers[i]; out = [r * a + out[0] * (1 - a), g * a + out[1] * (1 - a), b * a + out[2] * (1 - a)]; }
        return out.map(Math.round);
      };
      const seen = new Set();
      document.querySelectorAll('body *').forEach(el => {
        if (!visible(el) || el.closest('svg') || el.closest('.splash, .onboarding, .print-area')) return;
        const own = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
        if (!own) return;
        const s = getComputedStyle(el);
        if (parseFloat(s.opacity) < 1 || el.closest(':disabled, .is-disabled, [aria-disabled=true]')) return;
        const fg = parse(s.color), bg = bgOf(el);
        const a = fg[3] === undefined ? 1 : fg[3];
        const mix = [0, 1, 2].map(i => fg[i] * a + bg[i] * (1 - a));
        const L1 = lum(mix), L2 = lum(bg);
        const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
        const size = parseFloat(s.fontSize), bold = parseInt(s.fontWeight, 10) >= 700;
        const need = size >= 24 || (bold && size >= 18.66) ? 3 : 4.5;
        const key = s.color + '|' + bg.join(',');
        if (ratio < need && !seen.has(key)) { seen.add(key); out.lowContrast.push(label(el) + ' ' + ratio.toFixed(2) + ':1'); }
      });
      return out;
    })()`;
    // Keyboard focus: press Tab 10 times; every focused control must show an outline or a ring.
    const key = async (type, k) => c.send('Input.dispatchKeyEvent', { type, key: k, code: k, windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
    const focusCheck = async () => {
      const bad = [];
      await evalJs("document.getElementById('main').focus && document.body.focus()");
      for (let i = 0; i < 10; i++) {
        await key('keyDown', 'Tab'); await key('keyUp', 'Tab');
        const f = await evalJs("(() => { const el = document.activeElement; if (!el || el === document.body) return null; const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return { label: (el.id ? '#' + el.id : el.className ? '.' + String(el.className).split(' ')[0] : el.tagName) + ' ' + (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 20), ring: (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2) || /rgb/.test(s.boxShadow), shown: r.width > 0 && r.height > 0 }; })()");
        if (f && f.shown && !f.ring) bad.push(f.label);
      }
      await evalJs('document.activeElement && document.activeElement.blur()');
      return [...new Set(bad)];
    };
    await c.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    for (const theme of THEMES) {
     await evalJs(`PharmiApp.setTheme('${theme}')`);
     for (const [w, h] of SIZES) {
      await size(w, h);
      for (const tab of TABS) {
        await evalJs(`document.getElementById('tab-${tab}').click()`);
        await sleep(450);
        const r = await evalJs(CHECK);
        r.noFocus = await focusCheck();
        const where = `${theme} ${w}×${h} ${tab}`;
        const problems = [];
        if (r.pageScroll) problems.push('the page scrolls');
        if (r.behindDock.length) problems.push(r.behindDock.join('; '));
        if (r.layout.length) problems.push(r.layout.join('; '));
        if (r.small.length) problems.push('small targets: ' + r.small.slice(0, 6).join(', ') + (r.small.length > 6 ? ` (+${r.small.length - 6})` : ''));
        if (r.lowContrast.length) problems.push('low contrast: ' + r.lowContrast.slice(0, 6).join(', '));
        if (r.noFocus.length) problems.push('no visible focus: ' + r.noFocus.join(', '));
        problems.length ? fail(where + ': ' + problems.join(' | ')) : pass(where + ': layout, no page scroll, clear of the mic (' + r.gap + ' px' + (r.rows ? ', ' + r.rows + ' stock rows' : '') + '), 44 px targets, focus visible, contrast AA');
        if (tab === 'stock') {
          // A form open on the long Stock list: its Save button must also scroll clear of the mic.
          await evalJs("document.getElementById('btn-add-item').click()");
          await sleep(200);
          const f = await evalJs(CHECK);
          f.behindDock.length ? fail(where + ' (add-medicine form open): ' + f.behindDock.join('; ')) : pass(where + ' (add-medicine form open): clear of the mic (' + f.gap + ' px)');
          await evalJs("document.getElementById('btn-item-cancel').click()");
        }
        await shot(`${theme}-${w}x${h}-${tab}`);
      }
     }
    }
    // Sign out from Settings (asks first), then the sign-in screen in both themes: 44 px targets and AA contrast.
    await size(390, 844);
    await evalJs(`document.getElementById('tab-today').click()`);
    await sleep(300);
    const line = await evalJs(`document.getElementById('shop-line').textContent`);
    line ? pass('shop name in the header: ' + line) : fail('no shop name in the header');
    await evalJs(`document.getElementById('btn-signout').click()`);
    if (await waitFor(`!document.getElementById('confirm-sheet').hidden || document.querySelector('#confirm-yes') && document.querySelector('#confirm-yes').offsetParent`, 3000, 'the sign-out confirmation')) pass('Sign out asks for confirmation');
    await evalJs(`document.getElementById('confirm-yes').click()`);
    if (await waitFor(`!document.getElementById('auth').hidden && document.getElementById('btn-auth-demo')`, 10000, 'the sign-in screen after signing out')) pass('signed out: back at the sign-in screen');
    const AUTH_CHECK = CHECK.replace('.splash, .onboarding, .print-area', '.splash, #onboarding, .print-area');
    for (const theme of ['dark', 'light']) {
      await evalJs(`document.documentElement.dataset.theme = '${theme}'`);
      for (const [w, h] of [[390, 844], [1280, 800]]) {
        await size(w, h);
        await sleep(200);
        const r = await evalJs(AUTH_CHECK);
        const small = r.small.filter(x => !/^#(mic|btn-help|type)/.test(x));
        const low = r.lowContrast;
        (small.length || low.length) ? fail(`sign-in ${theme} ${w}×${h}: ` + [small.length ? 'small targets: ' + small.join(', ') : '', low.length ? 'low contrast: ' + low.join(', ') : ''].filter(Boolean).join(' | '))
          : pass(`sign-in ${theme} ${w}×${h}: 44 px targets, contrast AA`);
        await shot(`${theme}-${w}x${h}-sign-in`);
      }
    }
    await evalJs(`(() => { document.getElementById('auth-username').value = 'demo'; document.getElementById('auth-password').value = 'demo1234'; document.getElementById('btn-auth-signin').click(); })()`);
    if (await waitFor(`document.getElementById('auth').hidden && !document.getElementById('view-counter').hidden`, 8000, 'the Counter after signing in')) pass('the demo login (demo / demo1234) signs in and opens the Counter');
    await evalJs(`PharmiApp.setTheme('dark')`);
    // A 401 from "who am I?" before signing in, and from the wrong-password try, is expected.
    const errs = [...new Set(errors)].filter(e => !/401 \(Unauthorized\) \S+\/api\/auth\/(me|signin)$/.test(e));
    errs.length ? fail('console errors:\n        ' + errs.map(e => JSON.stringify(e)).join('\n        ')) : pass('no JavaScript errors in the console');
    console.log(`\nScreenshots: ${OUT}`);
    c.close();
  } catch (err) {
    fail(err.stack || err.message);
  } finally {
    cleanup();
  }
  console.log(failures ? `\n${failures} check(s) failed` : '\nall UI checks passed');
  setTimeout(() => process.exit(failures ? 1 : 0), 1000);
}

main();
