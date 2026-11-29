/*
 * voice/help.js — the "?" sheet: every voice command, grouped, each tappable.
 */
import * as P from '../parser/index.js';
import { t } from '../i18n/index.js';
import { closeSheets, openSheet } from '../ui/components/index.js';
import { $, button, clear, el } from '../ui/dom.js';
import { processText } from './commands.js';

// The "Voice commands" sheet: every command, grouped; tap one to run it.
export function openHelp() {
  const box = $('help-list');
  clear(box);
  P.helpGroups().forEach(g => {
    box.appendChild(el('h3', 'help-group', t('helpGroup_' + g.group)));
    const list = el('div', 'help-items');
    g.items.forEach(item => {
      const label = t('cmd_' + item.action) +
        (item.view ? ': ' + (item.view === 'settings' ? t('settingsTitle') : item.view === 'counter' ? t('tabCounter') : t('tab' + item.view.charAt(0).toUpperCase() + item.view.slice(1))) : '') +
        (item.mode ? ': ' + t('mode_' + item.mode) : '') +
        (item.theme ? ': ' + t('theme_' + item.theme) : '');
      const b = button('help-item', null, () => { closeSheets(); return processText(item.example); });
      b.appendChild(el('span', 'help-say', '“' + item.example + '”'));
      b.appendChild(el('span', 'help-what', label));
      list.appendChild(b);
    });
    box.appendChild(list);
  });
  openSheet('help-sheet');
}
