/*
 * availability.js — the parchi check: one spoken medicine -> what is in stock, the batch to give (FEFO,
 * expired batches never given) and same-salt medicines in stock for what cannot be given.
 */
'use strict';
const P = require('./parser');
const { getItem, match } = require('./matching');
const { getSaltNames, saltSearch, sameSaltInStock } = require('./salt');
const { makerOf, makerPrefix } = require('./company');
const { LOW_STOCK, batchesOf, fefo, daysLeftOf, expiryStatus, sellableQty } = require('./batches');
const { bad, cleanText, cleanStrength, round2, round4 } = require('../http/validate');

// Everything the "parchi check" needs about one item.
function availabilityOf(item, now) {
  const batches = fefo(batchesOf(item).filter(b => b.qty > 1e-9)).map(b => {
    const daysLeft = daysLeftOf(b.expiry, now);
    return { batch: b.batch, expiry: b.expiry, qty: round4(b.qty), daysLeft, status: expiryStatus(daysLeft) };
  });
  const total = round4(batches.reduce((a, b) => a + b.qty, 0));
  const sellable = round4(batches.filter(b => b.status !== 'expired').reduce((a, b) => a + b.qty, 0));
  const status = sellable <= 0 ? (total > 0 ? 'expired' : 'out') : sellable < LOW_STOCK ? 'low' : 'in';
  const give = batches.find(b => b.status !== 'expired') || null;
  const alternatives = status === 'out' || status === 'expired' ? sameSaltInStock(item, 3, now) : [];
  return {
    id: item.id, name: item.name, brand: item.brand, strength: item.strength, form: item.form, company: item.maker || '',
    pack: item.pack, packSize: item.packSize, price: item.price, rx: item.rx, salt: item.salt,
    totalStock: total, sellable, status, batches, give, alternatives
  };
}

const optionOf = (item, now) => ({ id: item.id, name: item.name, company: item.maker || '', price: item.price,
  pack: item.pack, packSize: item.packSize, strength: item.strength, form: item.form, stock: sellableQty(item, now) });

// { spokenName, strength, maker?, qty?, id? } -> { input, status: ok | choose | notfound, availability?, options? }
// Matching is the same as the bill's: brand match + decide(), a salt name gives its brands, and a
// spoken company keeps only that company's medicines when it has any.
function checkOne(x, now) {
  const input = { spokenName: cleanText(x.spokenName, 80), strength: cleanStrength(x.strength), maker: makerPrefix(x.maker),
    company: cleanText(x.company, 40), qty: Number(x.qty) > 0 ? round2(Number(x.qty)) : null, unit: x.unit === 'tab' ? 'tab' : 'pack' };
  if (x.id) {
    const item = getItem(x.id);
    if (!item) throw bad(`unknown medicine id "${x.id}"`);
    return { input, status: 'ok', availability: availabilityOf(item, now) };
  }
  if (!input.spokenName) return { input, status: 'notfound', options: [] };
  let results = match(input.spokenName, input.strength);
  if (input.maker) {
    const mine = results.filter(r => makerOf(r.item).startsWith(input.maker));
    if (mine.length) results = mine;
  }
  const top = results[0];
  if (!(top && top.learned)) {
    const salt = P.matchSaltName(input.spokenName, getSaltNames());
    const brandScore = top ? P.similarity(P.phon(input.spokenName), P.phon(top.item.brand)) : 0;
    if (salt && salt.score >= 0.8 && salt.score >= brandScore) {
      const found = saltSearch(salt.name, input.strength, input.maker, 5).items;
      if (found.length) return { input, status: 'choose', salt: salt.name, options: found.map(i => optionOf(i, now)) };
    }
  }
  const d = P.decide(results, input);
  if (d.status === 'ok') return { input, status: 'ok', availability: availabilityOf(d.item, now) };
  const out = { input, status: d.status, options: (d.options || []).map(i => optionOf(i, now)) };
  if (d.unsure) out.unsure = true;   // a weak match: the best guess first, to confirm
  return out;
}

module.exports = { availabilityOf, checkOne };
