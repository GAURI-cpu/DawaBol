/*
 * voice/mode.js — voice privacy: Normal / Discreet / Silent (header button, voice commands, Settings).
 */
import { t } from '../i18n/index.js';
import { showToast } from '../ui/components/index.js';
import { $ } from '../ui/dom.js';
import { menu } from '../ui/shell.js';
import { say, voiceOut } from './reply.js';

/* ================================================================ *
 * Voice privacy: Normal / Discreet / Silent (header button, voice commands, Settings)
 * ================================================================ */

export const MODE_ICON = { normal: '🔊', discreet: '🤫', silent: '🔇' };

// Switch the reply mode. how: "voice" (said), "cycle" / "menu" (header), "settings".
// Always confirmed on screen; spoken only when switching back to Normal by voice.
export function setVoiceMode(mode, how) {
  voiceOut.setMode(mode);
  renderVoiceControls();
  const msg = `${MODE_ICON[mode]} ${t('modeToast_' + mode)}`;
  showToast(msg, 'info');
  if (how === 'voice' && mode === 'normal') say(t('modeSpoken_normal'));
  else if (how === 'voice') say(msg, true);
}

export function renderVoiceControls() {
  const mode = voiceOut.getMode();
  const btn = $('voice-btn');
  if (btn) {
    btn.dataset.mode = mode;
    btn.setAttribute('aria-label', t('voiceBtn', { mode: t('mode_' + mode) }));
    btn.title = t('voiceBtn', { mode: t('mode_' + mode) });
  }
  document.querySelectorAll('[data-voice-mode]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.voiceMode === mode)));
  document.querySelectorAll('input[name="voice-mode"]').forEach(r => { r.checked = r.value === mode; });
  const beep = $('set-beep');
  if (beep) beep.checked = voiceOut.getBeep();
}

// Header button: tap cycles Normal -> Discreet -> Silent; a long press (or right click) opens a small menu.
export function setupVoiceControls() {
  const btn = $('voice-btn'), menu = $('voice-menu');
  if (btn && menu) {
    let timer = null, longPressed = false;
    const openMenu = open => { menu.hidden = !open; btn.setAttribute('aria-expanded', String(open)); };
    btn.addEventListener('pointerdown', () => {
      longPressed = false;
      clearTimeout(timer);
      timer = setTimeout(() => { longPressed = true; openMenu(true); }, 550);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => btn.addEventListener(ev, () => clearTimeout(timer)));
    btn.addEventListener('contextmenu', e => { e.preventDefault(); openMenu(true); longPressed = true; });
    btn.addEventListener('click', () => {
      if (longPressed) { longPressed = false; return; }
      if (!menu.hidden) { openMenu(false); return; }
      const modes = voiceOut.MODES || ['normal', 'discreet', 'silent'];
      setVoiceMode(modes[(modes.indexOf(voiceOut.getMode()) + 1) % modes.length], 'cycle');
    });
    btn.addEventListener('keydown', e => { if (e.key === 'ArrowDown') { e.preventDefault(); openMenu(true); } });
    menu.querySelectorAll('[data-voice-mode]').forEach(b => b.addEventListener('click', () => {
      setVoiceMode(b.dataset.voiceMode, 'menu');
      openMenu(false);
      btn.focus();
    }));
    document.addEventListener('pointerdown', e => {
      if (!menu.hidden && !menu.contains(e.target) && !btn.contains(e.target)) openMenu(false);
    });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !menu.hidden) { openMenu(false); btn.focus(); } });
  }
  // Desktop sidebar: Normal / Discreet / Silent as a segmented control.
  document.querySelectorAll('.sidebar-tools [data-voice-mode]').forEach(b => b.addEventListener('click', () => setVoiceMode(b.dataset.voiceMode, 'menu')));
  document.querySelectorAll('input[name="voice-mode"]').forEach(r => r.addEventListener('change', () => {
    if (r.checked) setVoiceMode(r.value, 'settings');
  }));
  const beep = $('set-beep');
  if (beep) beep.addEventListener('change', () => { voiceOut.setBeep(beep.checked); if (beep.checked) voiceOut.beep('ok'); });
  renderVoiceControls();
}
