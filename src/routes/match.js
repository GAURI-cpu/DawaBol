/*
 * routes/match.js — spoken name -> medicines, shop-taught aliases, and the parchi check.
 */
'use strict';
const { store, scheduleSave } = require('../db/store');
const P = require('../services/parser');
const { hasItem, knownBrandWords, match, spotLexicon } = require('../services/matching');
const { checkOne } = require('../services/availability');
const { readJson } = require('../http/body');
const { sendJson } = require('../http/router');
const { bad, cleanStrength, list } = require('../http/validate');

function register(r) {
  // GET /api/match?q=&strength=
  r.get('/api/match', ({ query }) => {
    const q = (query.get('q') || '').trim();
    if (!q) throw bad('q is required');
    const strength = cleanStrength(query.get('strength'));
    return { q, strength, results: match(q, strength) };
  });

  // POST /api/match/batch { queries: [{ q, strength }] } — several spoken names at once (scoring speech
  // alternatives and re-splits of one utterance). results[k] is what GET /api/match gives for queries[k].
  r.post('/api/match/batch', async ({ req }) => {
    const queries = list(await readJson(req), 'queries', 40);
    return {
      results: queries.map(x => {
        const q = x && typeof x.q === 'string' ? x.q.trim().slice(0, 80) : '';
        return q ? match(q, cleanStrength(x.strength)) : [];
      })
    };
  });

  // GET /api/match/words — brand words for re-splitting run-together speech ("dolodo" -> "dolo do")
  // brands / aliases: the lexicon for sound-based brand spotting (shop stock first, then common brands)
  r.get('/api/match/words', () => Object.assign({ words: knownBrandWords() }, spotLexicon()));

  // GET/POST /api/aliases — teach "what the shopkeeper says" -> medicine id
  r.get('/api/aliases', () => store.db.aliases);
  r.post('/api/aliases', async ({ req, res }) => {
    const body = await readJson(req);
    const spoken = typeof body.spoken === 'string' ? body.spoken.trim() : '';
    if (spoken.length < 1 || spoken.length > 60) throw bad('spoken must be 1–60 characters');
    if (!P.phon(spoken)) throw bad('spoken must contain letters or digits');
    if (!hasItem(body.id)) throw bad(`unknown medicine id "${body.id}"`);
    const key = P.phon(spoken) + '|' + cleanStrength(body.strength);
    store.db.aliases[key] = String(body.id);
    scheduleSave();
    sendJson(res, 201, { key, id: String(body.id) });
  });

  // POST /api/check-availability { items: [{ spokenName, strength, maker?, qty?, id? }] } — parchi check
  r.post('/api/check-availability', async ({ req }) => {
    const items = list(await readJson(req), 'items', 30);
    const now = Date.now();
    return { results: items.map(x => checkOne(x || {}, now)) };
  });
}

module.exports = { register };
