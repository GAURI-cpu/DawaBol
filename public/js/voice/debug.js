/*
 * voice/debug.js — an on-phone debug panel for voice, shown only when the URL has ?debug=1
 * (pharmi.onrender.com/?debug=1). It lists, with the time since the page loaded:
 *   - every SpeechRecognition event: start, audiostart, soundstart, speechstart, result + transcript, nomatch,
 *     speechend, soundend, audioend, error + code, end — and start() being called or throwing,
 *   - taps on the mic (pointerdown / pointerup / click) and which path it took (built-in speech or keyboard),
 *   - JS errors and unhandled promise rejections (collected from page load by the inline script in index.html),
 * and at the top: webkitSpeechRecognition / SpeechRecognition present, secure context, the user agent, the
 * speech language and the microphone permission state (navigator.permissions; "Ask mic" runs getUserMedia).
 * "Copy" puts the whole log on the clipboard to paste into a chat.
 */
const D = typeof window !== 'undefined' ? window.__pharmiDebug : null;

export const debugOn = () => !!D;

// Add one line to the panel (no-op without ?debug=1).
export function debugLog(type, msg) {
  if (D) D.add(type, msg === undefined ? '' : typeof msg === 'string' ? msg : JSON.stringify(msg));
}

const secs = at => ((at - D.t0) / 1000).toFixed(2).padStart(6, ' ');
const ERRORISH = /error|promise|threw|fail/;

// Build the panel. info: { support, lang } from voice/mic.js.
export function setupDebugPanel(info) {
  if (!D || document.getElementById('debug-panel')) return;
  const box = document.createElement('section');
  box.id = 'debug-panel';
  box.setAttribute('aria-label', 'Voice debug');
  box.style.cssText = 'position:fixed;left:4px;right:4px;top:4px;z-index:99999;max-height:45vh;display:flex;flex-direction:column;' +
    'font:11px/1.35 ui-monospace,Menlo,Consolas,monospace;color:#e8fff4;background:rgba(0,0,0,.88);border:1px solid #2f8;' +
    'border-radius:8px;padding:6px;box-shadow:0 4px 16px rgba(0,0,0,.5)';
  const head = document.createElement('div');
  head.style.cssText = 'white-space:pre-wrap;word-break:break-all;border-bottom:1px solid #2f8;padding-bottom:4px;margin-bottom:4px';
  const bar = document.createElement('div');
  bar.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;margin-bottom:4px';
  const list = document.createElement('div');
  list.style.cssText = 'overflow:auto;white-space:pre-wrap;word-break:break-word;flex:1';
  const button = (label, fn) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.style.cssText = 'font:inherit;color:#03120d;background:#2f8;border:0;border-radius:4px;padding:4px 8px';
    b.addEventListener('click', fn);
    bar.appendChild(b);
    return b;
  };

  let perm = 'checking…';
  const renderHead = () => {
    const s = (info && info.support) || {};
    head.textContent = [
      'webkitSpeechRecognition: ' + (typeof window.webkitSpeechRecognition === 'function' ? 'yes' : 'NO') +
        '   SpeechRecognition: ' + (typeof window.SpeechRecognition === 'function' ? 'yes' : 'no'),
      'secure context: ' + window.isSecureContext + '   mic permission: ' + perm + '   lang: ' + (info && info.lang ? info.lang() : '?'),
      'path: ' + (info && info.path ? info.path() : s.mode) + '   mobile: ' + !!s.mobile + '   iOS: ' + !!s.ios + '   in-app: ' + !!s.inApp,
      'UA: ' + navigator.userAgent
    ].join('\n');
  };
  const line = e => {
    const row = document.createElement('div');
    row.textContent = secs(e.at) + '  ' + e.type + (e.msg ? '  ' + e.msg : '');
    if (ERRORISH.test(e.type)) row.style.color = '#ff8a8a';
    list.appendChild(row);
    list.scrollTop = list.scrollHeight;
  };

  // Microphone permission (Chrome; Safari may not support the query).
  const checkPerm = () => {
    if (!navigator.permissions || !navigator.permissions.query) { perm = 'unknown (no Permissions API)'; renderHead(); return; }
    navigator.permissions.query({ name: 'microphone' }).then(st => {
      perm = st.state;
      renderHead();
      st.onchange = () => { perm = st.state; debugLog('permission', st.state); renderHead(); };
    }).catch(err => { perm = 'unknown (' + (err && err.message) + ')'; renderHead(); });
  };
  button('Ask mic', () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { debugLog('getUserMedia', 'not available'); return; }
    debugLog('getUserMedia', 'asking…');
    navigator.mediaDevices.getUserMedia({ audio: true })
      .then(stream => { debugLog('getUserMedia', 'granted (' + stream.getAudioTracks().map(t => t.label).join(', ') + ')'); stream.getTracks().forEach(t => t.stop()); checkPerm(); })
      .catch(err => { debugLog('getUserMedia-error', (err && err.name) + ': ' + (err && err.message)); checkPerm(); });
  });
  button('Copy', () => {
    const text = head.textContent + '\n\n' + D.log.map(e => secs(e.at) + '  ' + e.type + '  ' + e.msg).join('\n');
    const done = () => debugLog('copied', D.log.length + ' lines');
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, () => window.prompt('Copy:', text));
    else window.prompt('Copy:', text);
  });
  button('Clear', () => { D.log.length = 0; list.textContent = ''; });
  const hide = button('Hide', () => { const off = list.style.display !== 'none'; list.style.display = off ? 'none' : ''; head.style.display = off ? 'none' : ''; hide.textContent = off ? 'Show' : 'Hide'; });

  box.append(bar, head, list);
  document.body.appendChild(box);
  renderHead();
  checkPerm();
  D.log.forEach(line);
  D.subs.push(e => { line(e); if (e.type === 'path') renderHead(); });
  debugLog('debug', 'panel ready');
}
