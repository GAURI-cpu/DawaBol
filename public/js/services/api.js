/*
 * services/api.js — the one way the app talks to the server.
 *
 *   const { status, data } = await api('/api/match?q=dolo');        // never throws
 *   api('/api/bills', { method: 'POST', body: {...} })
 *   api('/api/stock-in/csv', { method: 'POST', text: csv })
 *
 * - Timeout (default 10 s; 60 s for big uploads) -> status 0 and a friendly "server not reachable" message.
 * - GET requests are retried once after a network error (writes are never repeated: a bill must not be saved twice).
 * - Only short, readable messages reach the screen: server faults and odd bodies become t('error').
 * - 401 "please sign in" (the session ended): the sign-in screen opens (services/session.js); the sale on
 *   screen stays in memory and is there again after signing in.
 */
import { t } from '../i18n/index.js';
import { authLost } from './session.js';

// PHARMI_API_BASE lets a test page run the app against another host.
export const API = (typeof window !== 'undefined' && window.PHARMI_API_BASE) || '';

const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function api(path, options) {
  const o = options || {};
  const method = o.method || 'GET';
  const headers = {};
  let body;
  if (o.body !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(o.body); }
  else if (o.text !== undefined) { headers['Content-Type'] = 'text/csv; charset=utf-8'; body = o.text; }
  const timeoutMs = o.timeout || (body && body.length > 100000 ? 60000 : 10000);
  const tries = method === 'GET' ? 2 : 1;

  let res = null, timedOut = false;
  for (let attempt = 0; attempt < tries && !res; attempt++) {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs) : null;
    try { res = await fetch(API + path, { method, headers, body, signal: ctrl ? ctrl.signal : undefined }); }
    catch (e) { res = null; if (attempt + 1 < tries && !timedOut) await sleep(400); }
    finally { clearTimeout(timer); }
  }
  if (!res) return { status: 0, data: { error: t(timedOut ? 'serverSlow' : 'networkError'), code: 'network' } };

  let data = {};
  try { data = await res.json(); } catch (e) { /* empty or non-JSON body */ }
  if (!data || typeof data !== 'object') data = {};
  if (res.status === 401 && !path.startsWith('/api/auth/')) { authLost(); if (!data.error) data.error = t('authExpired'); }
  if (res.status >= 500 || (data.error !== undefined && typeof data.error !== 'string')) data.error = t('error');
  else if (res.status >= 400 && !data.error) data.error = t('error');
  return { status: res.status, data };
}

// A file the server builds (Excel, CSV, JSON export): download it with a hidden link.
export function download(path) {
  const a = document.createElement('a');
  a.href = API + path;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
