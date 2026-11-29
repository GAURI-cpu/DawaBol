/*
 * state/prefs.js — settings kept on this device (localStorage): main screen, auto-save, rounding, mic mode and timings.
 */
export const PREFS = { mainScreen: 'counter', autoSaveSec: '60', round: '1', micMode: 'tap', micSilence: '10', micLimit: '60' };
export function pref(key, fallback) {
  try { const v = window.localStorage.getItem('pharmi_' + key); return v === null ? (fallback !== undefined ? fallback : PREFS[key]) : v; }
  catch (e) { return fallback !== undefined ? fallback : PREFS[key]; }
}
export function setPref(key, value) { try { window.localStorage.setItem('pharmi_' + key, String(value)); } catch (e) { /* storage blocked */ } }
