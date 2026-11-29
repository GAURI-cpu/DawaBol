/*
 * ui/theme.js — the two looks: "Neon clinic" dark (default) and light. Auto follows the device setting, live.
 *
 *   setTheme('light' | 'dark' | 'auto')   remembers the choice (localStorage), applies it, fires 'pharmi:theme'
 *   toggleTheme()                         the sun / moon button: dark ⇄ light
 * The inline script in index.html applies the saved theme before the first paint (no flash); this module
 * takes over after start-up. CSS: :root[data-theme="dark"] / [data-theme="light"] hold every colour.
 */
const KEY = 'pharmi_theme';
const PREFS = ['dark', 'light', 'auto'];
const META = { dark: '#03120D', light: '#FFFFFF' };
const media = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: light)') : null;

export function getThemePref() {
  try { const v = localStorage.getItem(KEY); return PREFS.includes(v) ? v : 'dark'; } catch (e) { return 'dark'; }
}
const resolve = pref => (pref === 'auto' ? (media && media.matches ? 'light' : 'dark') : pref);
export const currentTheme = () => document.documentElement.dataset.theme || 'dark';

export function applyTheme() {
  const pref = getThemePref();
  const theme = resolve(pref);
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.themePref = pref;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', META[theme]);
  document.querySelectorAll('.theme-toggle').forEach(b => b.setAttribute('aria-pressed', String(theme === 'light')));
  document.querySelectorAll('input[name="theme"]').forEach(r => { r.checked = r.value === pref; });
}

export function setTheme(pref) {
  if (!PREFS.includes(pref)) return;
  try { localStorage.setItem(KEY, pref); } catch (e) { /* private mode: this visit only */ }
  applyTheme();
  document.dispatchEvent(new CustomEvent('pharmi:theme', { detail: { theme: currentTheme(), pref } }));
}

export const toggleTheme = () => setTheme(currentTheme() === 'dark' ? 'light' : 'dark');

export function setupTheme() {
  applyTheme();
  if (media) {
    const follow = () => { if (getThemePref() === 'auto') applyTheme(); };
    if (media.addEventListener) media.addEventListener('change', follow); else if (media.addListener) media.addListener(follow);
  }
  document.querySelectorAll('.theme-toggle').forEach(b => b.addEventListener('click', toggleTheme));
}
