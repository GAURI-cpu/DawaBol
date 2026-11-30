/*
 * voice/support.js — what voice input this browser can do (pure: takes a window-like object, so tests run in Node).
 *
 *   detectVoiceSupport(window) -> {
 *     SpeechRec,   the recognizer constructor (webkitSpeechRecognition || SpeechRecognition) or null
 *     mobile,      a phone / tablet (Android, iPhone, iPad — also an iPad that says "Macintosh")
 *     ios, android,
 *     inApp,       inside WhatsApp / Instagram / Facebook / another app's web view: built-in voice rarely works there
 *     mode         'speech'   SpeechRecognition exists and this is not an iPhone / iPad: the built-in mic, on tap
 *                             (Android Chrome, Samsung Internet, desktop Chrome / Edge ...)
 *                  'keyboard' only iPhone / iPad (built-in recognition is unreliable there) and browsers without
 *                             SpeechRecognition (Firefox, most in-app web views): the mic opens the keyboard's 🎤
 *   }
 */
export function detectVoiceSupport(win) {
  const w = win || {};
  const nav = w.navigator || {};
  const ua = String(nav.userAgent || '');
  const SpeechRec = w.webkitSpeechRecognition || w.SpeechRecognition || null;
  const ios = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && Number(nav.maxTouchPoints) > 1);
  const android = /Android/i.test(ua);
  const mobile = ios || android || /Mobile/i.test(ua);
  const inApp = /WhatsApp|Instagram|FBAN|FBAV|FB_IAB|Line\//i.test(ua) || (android && /; wv\)/.test(ua));
  const secure = w.isSecureContext !== false;
  const speech = !!SpeechRec && secure && !ios;
  return { SpeechRec: speech ? SpeechRec : null, mobile, ios, android, inApp, mode: speech ? 'speech' : 'keyboard' };
}
