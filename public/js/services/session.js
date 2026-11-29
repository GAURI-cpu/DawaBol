/*
 * services/session.js — who is signed in (the shop), and what happens when the server says "please sign in".
 *
 *   account           { shopId, shopName, username, demo } of the signed-in shop, or null
 *   setAccount(a)     after /api/auth/me, sign in or sign up
 *   onAuthLost(fn)    screens/auth.js shows the sign-in screen; services/api.js calls authLost() on any 401
 *
 * The session itself is an HttpOnly cookie: the page never sees the token.
 */
export let account = null;
const listeners = new Set();
let lostHandler = null;

export function setAccount(a) {
  account = a || null;
  listeners.forEach(fn => { try { fn(account); } catch (e) { console.error(e); } });
}
export function onAccount(fn) { listeners.add(fn); return () => listeners.delete(fn); }

export function onAuthLost(fn) { lostHandler = fn; }
// A request came back 401 (the session expired or was signed out elsewhere).
export function authLost() { if (lostHandler) lostHandler(); }
