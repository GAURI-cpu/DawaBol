/*
 * routes/salt.js — ingredients: names for the parser, brands of a salt, cheaper same-salt medicines,
 * and the double-dose check.
 */
'use strict';
const { getItem } = require('../services/matching');
const { getSaltNames, saltInfoOf, saltSearch, substitutesFor, doubleDoses } = require('../services/salt');
const { readJson } = require('../http/body');
const { bad, notFound } = require('../http/validate');

function register(r) {
  // GET /api/salts/names — every ingredient name (the browser caches it for the parser)
  r.get('/api/salts/names', () => ({ names: getSaltNames() }));

  // GET /api/salt?q=paracetamol&strength=650[&maker=cipla] — brands that contain this ingredient
  r.get('/api/salt', ({ query }) => {
    const q = (query.get('q') || '').trim();
    if (!q) throw bad('q is required');
    const strength = (query.get('strength') || '').replace(/[^\d.]/g, '');
    return saltSearch(q, strength, query.get('maker'), 10);
  });

  // GET /api/substitutes/:id — same salt and dose, in stock, cheapest first (max 5)
  r.get('/api/substitutes/:id', ({ params }) => {
    if (!getItem(params.id)) throw notFound(`medicine ${params.id} not found`);
    const info = saltInfoOf(params.id);
    return { id: params.id, saltKey: info ? info.key : '', substitutes: substitutesFor(params.id, 5) };
  });

  // POST /api/check { ids } — the same ingredient in 2+ medicines of one bill (information only)
  r.post('/api/check', async ({ req }) => {
    const body = await readJson(req);
    if (!Array.isArray(body.ids)) throw bad('ids must be an array');
    if (body.ids.length > 100) throw bad('at most 100 ids');
    return { warnings: doubleDoses(body.ids) };
  });
}

module.exports = { register };
