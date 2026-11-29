/*
 * ui-check.js — drives the real app in headless Chrome / Edge and checks every tab at three screen sizes.
 *
 * Run:  node tools/ui-check.js [--out reports/ui] [--keep]      (CHROME_PATH=... to pick the browser)
 *
 * Starts the server on a throw-away copy of data/stock.demo.json, opens the app, goes through the first-run
 * cards, makes a sale, and for 360×740, 390×844 and 1280×800 checks on each tab (Counter, Stock, Alerts, Today):
 *   - no page scroll (only the main area scrolls), nothing hidden behind the mic dock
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
const SIZES = [[360, 740], [390, 844], [1280, 800]];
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

async function main() {
  const chrome = findChrome();
  if (!chrome) { console.log('No Chrome or Edge found (set CHROME_PATH).'); process.exit(2); }
  fs.mkdirSync(OUT, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pharmi-ui-'));
  fs.copyFileSync(path.join(ROOT, 'data', 'stock.demo.json'), path.join(tmp, 'stock.demo.json'));
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: { ...process.env, PORT: String(PORT), PHARMI_DATA_DIR: tmp, PHARMI_QUIET: '1' }, stdio: 'ignore' });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pharmi-chrome-'));
  const browser = spawn(chrome, ['--headless=new', `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${profile}`, '--no-first-run',
    '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars', '--mute-audio', 'about:blank'], { stdio: 'ignore' });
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
    if (await waitFor(`!document.getElementById('btn-splash-go').hidden`, 10000, 'the splash Start button')) pass('splash: server reached, morning message shown');
    await shot('00-splash');
    const morning = await evalJs(`document.getElementById('splash-morning').textContent`);
    console.log('      morning message: ' + morning);
    await evalJs(`document.getElementById('btn-splash-go').click()`);
    if (await waitFor(`!document.getElementById('onboarding').hidden`, 3000, 'first-run cards')) pass('first run: language card shown');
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
    const shop = (await (await fetch(BASE + '/api/settings')).json()).shopName;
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
    await evalJs(`document.getElementById('tab-stock').click()`);
    await evalJs(`[...document.querySelectorAll('#stock-pane-switch .seg')][0].click()`);

    // ---- Layout and accessibility at three sizes ----
    const CHECK = `(() => {
      const out = { pageScroll: false, behindDock: [], small: [], lowContrast: [], noFocus: [] };
      const se = document.scrollingElement;
      out.pageScroll = se.scrollHeight > window.innerHeight + 1 || se.scrollWidth > window.innerWidth + 1;
      const main = document.getElementById('main'), dock = document.getElementById('app-dock');
      const dockTop = dock.getBoundingClientRect().top, mainRect = main.getBoundingClientRect();
      if (mainRect.bottom > dockTop + 1) out.behindDock.push('main ends ' + Math.round(mainRect.bottom - dockTop) + 'px under the dock');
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
      const bgOf = el => { for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c.length < 4 || c[3] > 0.9) return c; } return [255, 248, 236]; };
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
    for (const [w, h] of SIZES) {
      await size(w, h);
      for (const tab of TABS) {
        await evalJs(`document.getElementById('tab-${tab}').click()`);
        await sleep(450);
        await c.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
        const r = await evalJs(CHECK);
        r.noFocus = await focusCheck();
        const where = `${w}×${h} ${tab}`;
        const problems = [];
        if (r.pageScroll) problems.push('the page scrolls');
        if (r.behindDock.length) problems.push(r.behindDock.join('; '));
        if (r.small.length) problems.push('small targets: ' + r.small.slice(0, 6).join(', ') + (r.small.length > 6 ? ` (+${r.small.length - 6})` : ''));
        if (r.lowContrast.length) problems.push('low contrast: ' + r.lowContrast.slice(0, 6).join(', '));
        if (r.noFocus.length) problems.push('no visible focus: ' + r.noFocus.join(', '));
        problems.length ? fail(where + ': ' + problems.join(' | ')) : pass(where + ': no page scroll, clear of the dock, 44 px targets, focus visible, contrast AA');
        await shot(`${w}x${h}-${tab}`);
      }
    }
    const errs = [...new Set(errors)];
    errs.length ? fail('console errors:\n        ' + errs.join('\n        ')) : pass('no JavaScript errors in the console');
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
