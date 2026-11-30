/*
 * voice/support.js — what voice input this browser can do (pure: takes a window-like object, so tests run in Node).
 *
 *   detectVoiceSupport(window) -> {
 *     SpeechRec,   the recognizer constructor (webkitSpeechRecognition || SpeechRecognition) or null
 *     mobile,      a phone / tablet (Android, iPhone, iPad — also an iPad that says "Macintosh")
 *     ios, android,
 *     inApp,       inside WhatsApp / Instagram / Facebook / another app's web view: built-in voice rarely works there
 *     mode         'speech'   the built-in mic works here (Android Chrome, desktop Chrome / Edge)
 *                  'keyboard' tapping the mic opens the "Type or dictate" box: speak with the keyboard's 🎤
 *                             (every iPhone / iPad browser: Safari's built-in recognition is unreliable there)
 *   }
 * iPhone Chrome / Firefox / Edge (all WebKit, "CriOS" / "FxiOS" / "EdgiOS") have no working speech recognition;
 * Samsung Internet, Firefox and in-app web views either lack it or fail: they all get 'keyboard'.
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
  const iosOtherBrowser = ios && /CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua);
  const samsung = /SamsungBrowser/i.test(ua);
  const firefox = /Firefox|FxiOS/i.test(ua);
  const secure = w.isSecureContext !== false;
  const speech = !!SpeechRec && secure && !inApp && !ios && !iosOtherBrowser && !samsung && !firefox;
  return { SpeechRec: speech ? SpeechRec : null, mobile, ios, android, inApp, mode: speech ? 'speech' : 'keyboard' };
}
