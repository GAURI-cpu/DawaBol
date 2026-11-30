/*
 * screens/counter/questions.js — questions while billing ("Azithral 250 or 500?", "how many?"): asking, answering by voice or tap, learning aliases.
 */
import * as P from '../../parser/index.js';
import { t } from '../../i18n/index.js';
import { answerBatch, checkReply, resolveCheckRow, skipQuestion } from './check.js';
import { cheapestOf } from './order.js';
import { answerPersonQuestion } from './people.js';
import { chooseSheetItem } from '../stock/sheet.js';
import { addStockInLine } from '../stock/stockin.js';
import { api } from '../../services/api.js';
import { addFromSegment, findLine, setQty } from '../../state/bill.js';
import { state, ui } from '../../state/store.js';
import { showToast } from '../../ui/components/index.js';
import { $ } from '../../ui/dom.js';
import { displayName, shortName } from '../../ui/format.js';
import { forgetKnownWords } from '../../voice/reading.js';

/* ================================================================ *
 * Questions
 * ================================================================ */

// Ask how many of a line (unless already asked).
export function askQty(line, first) {
  if (state.questions.some(q => q.type === 'qty' && q.lineKey === line.key)) return;
  const q = { id: ui.nextQuestionId++, saleId: state.saleId, type: 'qty', lineKey: line.key };
  if (first) state.questions.unshift(q); else state.questions.push(q);
}

// The text of a question, built in the current UI language.
export function promptFor(q) {
  if (q.type === 'qty') {
    const line = findLine(q.lineKey);
    if (!line) return '';
    const name = shortName(line.item);
    if (line.unit === 'tab') return t('askQtyTab', { name });
    if (line.item.pack === 'strip') return t('askQtyStrip', { name });
    return t('askQty', { name });
  }
  if (q.type === 'name') {
    const s = q.segment || {};
    if (s.qtyMissing) return t('askName');
    return t(s.unit === 'tab' ? 'askNameQtyTab' : 'askNameQtyPack', { n: String(s.qty) });
  }
  if (q.unsure && q.options && q.options.length) return t('confirmMatch', { name: displayName(q.options[0]) });
  if (q.company) return t(q.company.bare ? 'companyAsk' : 'companyStock', { name: q.company.name, n: q.company.inStock });
  if (q.salt) return t('saltChoose', { salt: q.salt.label });
  if (q.type === 'choose') {
    // "Azithral 250 or 500?" when the options differ only by strength; else "Which Azithral?".
    const brand = q.options[0].brand;
    const sameBrand = q.options.every(o => (o.brand || '').toLowerCase() === (brand || '').toLowerCase());
    const strengths = q.options.map(o => o.strength);
    const distinct = strengths.every(Boolean) && new Set(strengths).size === strengths.length;
    if (sameBrand && distinct) return t('chooseStrength', { name: brand, list: strengths.join(t('or')) });
    return t('choose', { name: brand });
  }
  if (q.type === 'doctor') return t('askDoctor');
  if (q.type === 'customer') return t('askCustomer');
  return t('notFoundPick', { name: q.segment.spokenName });
}

// Remove one question.
export function dropQuestion(q) {
  state.questions = state.questions.filter(x => x.id !== q.id);
  state.sheetQuestions = state.sheetQuestions.filter(x => x.id !== q.id);
}

// The chemist chose an option (by voice or by tapping): add it and learn the spoken name.
export async function chooseOption(q, item) {
  dropQuestion(q);
  if (q.target === 'stockin') return addStockInLine(item, q.segment, true);
  if (q.target === 'check') { await resolveCheckRow(q.rowKey, item.id); await learnAlias(q.segment, item); return checkReply(); }
  if (q.target === 'sheet') { await chooseSheetItem(q.rowKey, item); await learnAlias(q.segment, item); return 'done'; }
  if (q.target === 'batch') { await answerBatch({ id: item.id }); return 'done'; }
  addFromSegment(item, q.segment, true);
  if (!q.salt && !q.company) await learnAlias(q.segment, item);   // a salt or company is not a nickname for one brand
}

// Remember "ajithral" -> Azithral 500 on the server, when the spoken name was not the brand itself.
// The phrase saved is what was HEARD ("pandey"), not the brand it was read as ("pan d"), so next time the same
// words are spotted as this shop's alias and added without a question.
export async function learnAlias(segment, item) {
  const spot = segment && segment.spot;
  const spoken = spot && !spot.alias && spot.heard ? spot.heard : segment && segment.spokenName;
  if (!spoken || P.normalize(spoken) === P.normalize(item.brand || '') || P.phon(spoken) === P.phon(item.brand || '')) return;
  const res = await api('/api/aliases', { method: 'POST', body: { spoken, strength: segment.strength || '', id: item.id } });
  if (res.status === 201) { forgetKnownWords(); showToast(t('learned', { spoken, name: shortName(item) }), 'ok'); }
}

// "Kaunsi dawai?" answered: the medicine said now gets the quantity said before ("do patte" … "Dolo 650").
// Another bare quantity ("teen") replaces the one kept. Returns true when answered.
export async function answerName(q, text) {
  if (/^(skip|chhodo|chodo|chhodein|chhodiye|rehne do|jane do|nahi|cancel)$/.test(P.normalize(text))) { dropQuestion(q); return true; }
  const said = P.parseOrder(text);
  if (!said.length) return false;
  if (said.every(s => s.needName)) {
    const last = said[said.length - 1];
    if (last.qtyMissing) return false;
    q.segment = Object.assign({}, q.segment, { qty: last.qty, unit: last.unit, qtyMissing: false });
    return true;
  }
  dropQuestion(q);
  const named = said.filter(s => !s.needName);
  const first = named[0];
  if (first.qtyMissing && q.segment && !q.segment.qtyMissing) Object.assign(first, { qty: q.segment.qty, unit: q.segment.unit, qtyMissing: false });
  const { addSegments } = await import('./order.js');
  await addSegments(named);
  return true;
}

// Try to answer the first pending question with what was said. Returns true if it was answered.
export async function answerQuestion(q, text) {
  if (q.type === 'qty') {
    // "Pan D ek strip" is a new order, not an answer, even though it contains "ek".
    if (P.parse(text).some(s => s.spokenName)) return false;
    const n = P.readNumber(text);
    const line = findLine(q.lineKey);
    if (!(n > 0) || !line) return false;
    // "5 goli" also changes the unit to tablets; "2 patte" changes it back to packs.
    const said = P.readSegment(text);
    if (said.unit === 'tab') line.unit = 'tab';
    else if (line.unit === 'tab' && /patt|pata|strip|pack|box|dabb|dibb|bot|tube|sachet/.test(P.normalize(text))) line.unit = 'pack';
    setQty(line, n);
    return true;
  }
  if (q.type === 'doctor' || q.type === 'customer') return answerPersonQuestion(q, text);
  if (q.type === 'name') return answerName(q, text);
  // An unsure match: "haan" takes the best guess, "nahi" drops it (nothing is added).
  if (q.unsure) {
    if (P.detectCommand(text) === 'confirm') {
      const done = await chooseOption(q, q.options[0]);
      return done === 'done' ? 'done' : true;
    }
    if (/^(nahi|nahin|na|no|galat|galat hai|yeh nahi|ye nahi|nahi yeh nahi)$/.test(P.normalize(text).replace(/[,.;]/g, ' ').replace(/\s+/g, ' ').trim())) {
      if (q.target === 'check' || q.target === 'sheet') { await skipQuestion(q); return 'done'; }
      dropQuestion(q);
      showToast(t('matchDropped', { name: q.segment && q.segment.spokenName || '' }), 'info');
      return true;
    }
  }
  // choose / notfound
  if (/^(skip|chhodo|chodo|chhodein|chhodiye|rehne do|jane do)$/.test(P.normalize(text))) {
    if (q.target === 'check' || q.target === 'sheet') { await skipQuestion(q); return 'done'; }
    dropQuestion(q);
    return true;
  }
  const wantsCheapest = /\b(sasta|sasti|saste|cheap|cheaper|cheapest)\b/.test(P.normalize(text));
  const pick = wantsCheapest ? cheapestOf(q.options) : P.pickOption(text, q.options);
  if (!pick) return false;
  const done = await chooseOption(q, pick);
  return done === 'done' ? 'done' : true;
}
