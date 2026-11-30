/*
 * parser/index.js — turns what the shopkeeper says into bill lines, sheet rows and commands.
 *
 * Native ES module, no dependencies. Used by the browser (screens import it), by the server
 * (src/services/parser.js loads it with import()) and by the tests and tools/benchmark.js.
 * It does NOT search the stock: the app sends each spokenName (plus strength) to GET /api/match
 * and then calls decide() on the result.
 *
 *   import * as P from './parser/index.js';
 *   P.parse('Dolo 650 do patta, Pan-D ek strip');
 *   // -> [{ spokenName: 'dolo', strength: '650', qty: 2, unit: 'pack', ... },
 *   //     { spokenName: 'pan d', strength: '',  qty: 1, unit: 'pack', ... }]
 */
export { normalize, transliterate, parseNumber } from './text.js';
export { hindiWords, englishWords } from './numbers.js';
export { split, splitPieces, parseOrder, readSegment, parse, readDosage, detectDoseFor, detectDiscount, detectPayment, detectDoctor,
  detectCommand, decide, pickOption } from './order.js';
export { detectCustomer, detectRepeat, detectQuery, detectStockIn, detectNewItem } from './shop.js';
export { phon, similarity, matchSaltName, isSaltName, matchCompany, readNumber } from './fuzzy.js';
export { detectCounter, detectVoiceMode, detectCheck, planCheckToBill } from './modes.js';
export { parseSheetRow, parseExpiry, detectSheetCommand } from './sheet.js';
export { routeCommand, helpGroups, createConfirm, shareLink, VOICE_COMMANDS, ARG_COMMANDS } from './commands.js';
export { parseInvoice, normalizeExpiry, readAmount, rowsTotal, totalsMatch, linesFromPdfItems, linesFromOcr } from './invoice.js';
export { respell, chooseReading, scoreReading, readingDecisions } from './reading.js';
export { matchConfidence, rankOf, decideSpoken, stockFirst, expiredStock, LOCAL_MIN, SURE_MATCH, MATCH_MIN, MIN_NAME_LETTERS } from './order.js';
export { spotReading, buildLexicon, cleanWords, spotFor, sayOf } from './spot.js';
