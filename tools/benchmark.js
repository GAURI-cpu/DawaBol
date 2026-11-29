/*
 * benchmark.js — how well Pharmi understands spoken orders, measured over the medicines in stock.
 *
 * Run:  node tools/benchmark.js                 (5000 random items, fixed seed: results repeat)
 *       node tools/benchmark.js --sample 2000   (another sample size)
 *       node tools/benchmark.js --all           (every item in stock)
 *       node tools/benchmark.js --out reports/benchmark.json   (also writes reports/benchmark.md)
 *       node tools/benchmark.js --seed 7        (a different fixed sample)
 *       node tools/benchmark.js --compare reports/benchmark.before.json   (adds a before/after table)
 *
 * Node built-ins only. It loads the same stock and indexes as the server (src/app.js loadForTools)
 * and runs the same pipeline as the app for every spoken variant of every item:
 *   routing (commands, questions, stock-in ...) -> doctor / discount / payment / customer words
 *   -> parser.parse() -> salt-or-brand check (as app.js) -> server match() -> parser.decide()
 * Shop-taught aliases are not used, so the numbers measure the matcher itself.
 *
 * Variants per item (skipped when they do not apply):
 *   normal   "<brand> <strength> do patta"   (patta / bottle / tube by form, or just "ek")
 *   numwords strength in Hindi number words ("chhe sau pachaas"), quantity "ek"
 *   deva     brand written in Devanagari + "दो पत्ता"
 *   mishear  1–2 realistic speech-recognition changes to the brand (z→j, ph→f, double→single, v↔w, final vowel dropped)
 *   company  "<brand> <strength> <company> ka ek patta"   (items from a company the parser knows)
 *   salt     "<salt> <strength> ek patta"   (single-ingredient items with a mg strength)
 *
 * Classes:
 *   CORRECT  status ok and the same medicine (or a pack-size twin: same brand + strength + form)
 *   ASKED    a question was asked and the right medicine is among its options (acceptable)
 *   NOTFOUND nothing usable: not found, routed elsewhere, or asked without the right option
 *   WRONG    status ok but a different medicine (the worst case), or an extra bill line was added
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const P = require(path.join(ROOT, 'public', 'js', 'parser', 'index.js'));
const S = { ...require(path.join(ROOT, 'src', 'app.js')), ...require(path.join(ROOT, 'src', 'services', 'matching.js')), ...require(path.join(ROOT, 'src', 'services', 'salt.js')) };

/* ---------------- Options ---------------- */
const argv = process.argv.slice(2);
const opt = name => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const ALL = argv.includes('--all');
const SAMPLE = Math.max(1, parseInt(opt('--sample'), 10) || 5000);
const SEED = parseInt(opt('--seed'), 10) || 20241128;
const OUT_JSON = path.resolve(ROOT, opt('--out') || 'reports/benchmark.json');
const OUT_MD = OUT_JSON.replace(/\.json$/i, '') + '.md';
const COMPARE = opt('--compare') ? JSON.parse(fs.readFileSync(path.resolve(ROOT, opt('--compare')), 'utf8')) : null;

/* ---------------- Seeded random numbers (mulberry32) ---------------- */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------------- Spoken-variant builders ---------------- */

// Unit word by form: patta for tablets/capsules, bottle for syrups, tube for creams/gels, none otherwise.
function unitFor(item) {
  if (item.form === 'tablet' || item.form === 'capsule') return 'patta';
  if (item.form === 'syrup') return 'bottle';
  if (item.form === 'cream' || item.form === 'gel') return 'tube';
  return '';
}
const qtyPhrase = (item, n) => (unitFor(item) ? `${n} ${unitFor(item)}` : n);

// Hindi number words the parser knows ("650" -> "chhe sau pachaas"); null when it cannot be said that way.
const HI_NUM = { 1: 'ek', 2: 'do', 3: 'teen', 4: 'char', 5: 'paanch', 6: 'chhe', 7: 'saat', 8: 'aath', 9: 'nau', 10: 'das',
  11: 'gyarah', 12: 'barah', 13: 'terah', 14: 'chaudah', 15: 'pandrah', 16: 'solah', 17: 'satrah', 18: 'atharah', 19: 'unnis',
  20: 'bees', 21: 'ikkis', 22: 'bais', 23: 'teis', 24: 'chaubis', 25: 'pachchees', 30: 'tees', 35: 'paintis', 40: 'chaalis',
  50: 'pachaas', 60: 'saath', 70: 'sattar', 80: 'assi', 90: 'nabbe' };
function hindiNumber(n) {
  if (!Number.isInteger(n) || n <= 0) return null;
  if (n >= 1000) {
    if (n % 1000 || !HI_NUM[n / 1000]) return null;
    return `${HI_NUM[n / 1000]} hazaar`;
  }
  if (n >= 100) {
    const h = Math.floor(n / 100), r = n % 100;
    if (!HI_NUM[h] || (r && !HI_NUM[r])) return null;
    return `${HI_NUM[h]} sau${r ? ' ' + HI_NUM[r] : ''}`;
  }
  return HI_NUM[n] || null;
}

// A simple Latin -> Devanagari spelling, the way a hi-IN recogniser might write a brand ("Dolo" -> "डोलो").
const DEVA_CONS = [['chh', 'छ'], ['ch', 'च'], ['sh', 'श'], ['th', 'थ'], ['ph', 'फ'], ['kh', 'ख'], ['gh', 'घ'], ['bh', 'भ'],
  ['dh', 'ध'], ['jh', 'झ'], ['k', 'क'], ['g', 'ग'], ['j', 'ज'], ['t', 'ट'], ['d', 'ड'], ['n', 'न'], ['p', 'प'], ['b', 'ब'],
  ['m', 'म'], ['y', 'य'], ['r', 'र'], ['l', 'ल'], ['v', 'व'], ['w', 'व'], ['s', 'स'], ['h', 'ह'], ['f', 'फ़'], ['z', 'ज़'],
  ['q', 'क'], ['x', 'क्स']];
const DEVA_VOW = [['aa', 'आ', 'ा'], ['ai', 'ऐ', 'ै'], ['au', 'औ', 'ौ'], ['ee', 'ई', 'ी'], ['oo', 'ऊ', 'ू'],
  ['a', 'अ', ''], ['i', 'इ', 'ि'], ['e', 'ए', 'े'], ['o', 'ओ', 'ो'], ['u', 'उ', 'ु']];
const LETTER_NAMES = { a: 'ए', b: 'बी', c: 'सी', d: 'डी', e: 'ई', f: 'एफ', g: 'जी', h: 'एच', i: 'आई', j: 'जे', k: 'के',
  l: 'एल', m: 'एम', n: 'एन', o: 'ओ', p: 'पी', q: 'क्यू', r: 'आर', s: 'एस', t: 'टी', u: 'यू', v: 'वी', w: 'डब्ल्यू',
  x: 'एक्स', y: 'वाई', z: 'ज़ेड' };
function toDevanagari(text) {
  return String(text).toLowerCase().replace(/[a-z]+/g, raw => {
    // Letters said one by one ("LC", "D", "SR"): a hi-IN recogniser writes their names, "एलसी".
    if (raw.length <= 3 && !/[aeiou]/.test(raw)) return [...raw].map(ch => LETTER_NAMES[ch] || ch).join('');
    // "c" sounds like s before e/i/y and like k elsewhere; "ch" stays "ch".
    const word = raw.replace(/ch/g, 'C').replace(/c(?=[eiy])/g, 's').replace(/c/g, 'k').replace(/C/g, 'ch');
    let out = '', i = 0, afterCons = false;
    const vowelAt = j => DEVA_VOW.find(([l]) => word.startsWith(l, j));
    while (i < word.length) {
      const c = word[i];
      const cons = DEVA_CONS.find(([l]) => word.startsWith(l, i));
      if (cons && !(c === 'y' && afterCons && !vowelAt(i + 1))) {
        if (afterCons) out += '्';                                      // consonant cluster
        out += cons[1];
        i += cons[0].length;
        afterCons = true;
        const v = vowelAt(i);
        // A final "a" is said long ("Telma" -> टेल्मा); elsewhere it is the consonant's own vowel.
        if (v) { out += v[0] === 'a' && i + 1 === word.length ? 'ा' : v[2]; i += v[0].length; afterCons = false; }
        continue;
      }
      if (c === 'y') { out += afterCons ? 'ी' : 'ई'; i++; afterCons = false; continue; }   // "-ty" -> "-टी"
      const v = vowelAt(i);
      if (v) { out += v[1]; i += v[0].length; afterCons = false; continue; }
      out += word[i]; i++; afterCons = false;
    }
    return out;
  });
}

// 1–2 realistic speech-recognition changes to a brand. Returns { text, changes } or null if none apply.
const MISHEARS = [
  ['z->j', w => /z/.test(w), w => w.replace(/z/, 'j')],
  ['ph->f', w => /ph/.test(w), w => w.replace(/ph/, 'f')],
  ['double->single', w => /([a-z])\1/.test(w), w => w.replace(/([a-z])\1/, '$1')],
  ['v<->w', w => /[vw]/.test(w), w => w.replace(/[vw]/, c => (c === 'v' ? 'w' : 'v'))],
  ['drop final vowel', w => /[a-z]{3,}[aeiou]$/.test(w.split(' ')[0]), w => { const p = w.split(' '); p[0] = p[0].slice(0, -1); return p.join(' '); }]
];
function mishear(brand, rand) {
  let w = brand.toLowerCase();
  const changes = [];
  const want = rand() < 0.5 ? 1 : 2;
  for (let k = 0; k < want; k++) {
    const options = MISHEARS.filter(([name, ok]) => !changes.includes(name) && ok(w));
    if (!options.length) break;
    const [name, , fn] = options[Math.floor(rand() * options.length)];
    w = fn(w);
    changes.push(name);
  }
  return changes.length ? { text: w, changes } : null;
}

// The parser's company for an item's maker ("Cipla Ltd" -> Cipla), only when the maker really starts with it.
function companyOf(item) {
  const maker = String(item.maker || '').toLowerCase();
  if (!maker) return null;
  const c = P.matchCompany(maker.split(' ').slice(0, 2).join(' ')) || P.matchCompany(maker.split(' ')[0]);
  return c && maker.startsWith(c.maker) ? c : null;
}

// A single-ingredient salt with a mg strength: { name, strength } or null.
function plainSalt(item) {
  const parts = S.parseSalt(item.salt || '');
  if (parts.length !== 1) return null;
  const m = /^(\d+(?:\.\d+)?)mg$/.exec(parts[0].amount || '');
  return m ? { name: parts[0].name, strength: m[1] } : null;
}

// What a chemist actually says for an item. The catalogue's brand field often carries the dose and
// form too ("Moxybless CV 500mg/125mg", "Clingen Plus Suppository"); nobody says "500mg/125mg" or
// "Suppository" at the counter, so those words are dropped. The strength is the item's own, else the
// first dose number in the brand ("Moxybless CV 500").
const FORM_WORDS = /\b(tablets?|tab|capsules?|cap|syrup|suspension|injection|suppository|suppositories|cream|gel|ointment|lotion|drops?|solution|cartridge|inhaler|spray|powder|sachet|vial|infusion)\b/gi;
const DOSE_TOKEN = /\b\d+(?:\.\d+)?\s*(?:mg|mcg|g|gm|ml|iu|%)?(?:\s*\/\s*\d*(?:\.\d+)?\s*(?:mg|mcg|g|gm|ml|iu|%)?)*/gi;
function spokenForm(item) {
  const raw = String(item.brand || '');
  const brand = raw.replace(DOSE_TOKEN, ' ').replace(FORM_WORDS, ' ').replace(/\s+/g, ' ').trim();
  let strength = /^\d+(\.\d+)?$/.test(String(item.strength || '')) ? String(item.strength) : '';
  if (!strength && !item.strength) {
    const m = /\b(\d+(?:\.\d+)?)\s*(?:mg|mcg|iu)\b/i.exec(raw);
    if (m) strength = m[1];
  }
  return { brand: brand || raw.trim(), strength };
}

// Every variant for one item: [{ type, text, note }].
function variantsFor(item, rand) {
  const { brand, strength: st } = spokenForm(item);
  if (!brand) return [];
  const withSt = st ? ` ${st}` : '';
  const out = [];
  out.push({ type: 'normal', text: `${brand}${withSt} ${qtyPhrase(item, 'do')}` });
  const words = /^\d+$/.test(st) ? hindiNumber(Number(st)) : null;
  if (words) out.push({ type: 'numwords', text: `${brand} ${words} ${qtyPhrase(item, 'ek')}` });
  out.push({ type: 'deva', text: `${toDevanagari(brand)}${withSt} दो पत्ता` });
  const m = mishear(brand, rand);
  if (m) out.push({ type: 'mishear', text: `${m.text}${withSt} ${qtyPhrase(item, 'do')}`, note: m.changes.join(' + ') });
  const c = companyOf(item);
  if (c) out.push({ type: 'company', text: `${brand}${withSt} ${c.name} ka ek patta` });
  const salt = plainSalt(item);
  if (salt) out.push({ type: 'salt', text: `${salt.name} ${salt.strength} ek patta`, salt });
  return out;
}

/* ---------------- The app's pipeline ---------------- */

let SALT_NAMES = [];

// What the app does with one segment: salt question, or match + decide.
function resolveSegment(seg) {
  if (!seg.spokenName) return { status: seg.company ? 'company' : 'notfound', reason: 'no medicine name' };
  const strength = String(seg.strength || '').replace(/[^\d.]/g, '').replace(/^\.+|\.+$/g, '');   // as /api/match does
  const candidates = S.match(seg.spokenName, strength);
  const top = candidates[0];
  if (!(top && top.learned)) {
    const salt = P.matchSaltName(seg.spokenName, SALT_NAMES);
    const brandScore = top ? P.similarity(P.phon(seg.spokenName), P.phon(top.item.brand)) : 0;
    if (salt && salt.score >= 0.8 && salt.score >= brandScore) {
      const sst = String(seg.strength || '').replace(/[^\d.]/g, '');          // as /api/salt does
      if (seg.maker) {
        const mine = S.saltSearch(salt.name, sst, seg.maker, 10).items;
        if (mine.length === 1) return { status: 'ok', item: mine[0], via: 'salt' };
        if (mine.length) return { status: 'choose', options: mine.slice(0, 5), via: 'salt' };
      }
      const r = S.saltSearch(salt.name, sst, '', 10);
      if (!r.items.length) return { status: 'notfound', reason: 'salt has no brands at this strength', via: 'salt' };
      return { status: 'choose', options: r.items.slice(0, 5), via: 'salt', saltTotal: r.total, ingredient: r.ingredient, strength: sst };
    }
  }
  const d = P.decide(candidates, seg);
  d.top = top;
  if (d.status === 'notfound') d.reason = candidates.length ? 'best score below 0.62' : 'no candidates';
  return d;
}

// processText() in app.js for an order: routing first, then the words that are not medicines.
function runPipeline(text) {
  if (P.detectCommand(text)) return { route: 'command' };
  if (P.detectRepeat(text)) return { route: 'repeat order' };
  const q = P.detectQuery(text);
  if (q) return { route: 'query:' + q.type };
  if (P.detectNewItem(text)) return { route: 'new item' };
  if (P.detectStockIn(text)) return { route: 'stock-in' };
  if (P.detectDoseFor(text)) return { route: 'dose for' };
  let orderText = text;
  const doctor = P.detectDoctor(orderText); if (doctor) orderText = doctor.rest;
  const discount = P.detectDiscount(orderText); if (discount) orderText = discount.rest;
  const payment = P.detectPayment(orderText); if (payment) orderText = payment.rest;
  const customer = P.detectCustomer(orderText); if (customer) orderText = customer.rest;
  const segs = P.parse(orderText);
  return { segs: segs.map(seg => ({ seg, res: resolveSegment(seg) })) };
}

/* ---------------- Classification ---------------- */

const twinKey = it => [String(it.brand || '').toLowerCase(), String(it.strength || ''), it.form || ''].join('|');
const isRight = (got, want) => !!got && (got.id === want.id || twinKey(got) === twinKey(want));

// Shape of a brand, to group failures into patterns.
function brandShape(item) {
  const b = String(item.brand || '');
  const f = [];
  if (/\d/.test(b)) f.push('digits in brand');
  if (/[-+&/.']/.test(b)) f.push('punctuation in brand');
  if (b.trim().split(/\s+/).length > 1) f.push('multi-word brand');
  if (P.phon(b).length <= 3) f.push('very short brand');
  if (!item.strength) f.push('no strength');
  return f.length ? f.join(', ') : 'plain brand';
}

function classify(item, v) {
  const r = runPipeline(v.text);
  if (r.route) return { cls: 'NOTFOUND', reason: `routed as ${r.route}` };
  if (!r.segs.length) return { cls: 'NOTFOUND', reason: 'parser found no medicine' };
  // The segment for this medicine: the one that resolved to it, else the first one.
  let main = r.segs.find(s => isRight(s.res.item, item) || (s.res.options || []).some(o => isRight(o, item))) || r.segs[0];
  const extra = r.segs.filter(s => s !== main && s.res.status === 'ok');
  const base = { spokenName: main.seg.spokenName, strength: main.seg.strength, segments: r.segs.length };
  if (extra.length) return { ...base, cls: 'WRONG', reason: 'extra bill line', got: extra[0].res.item };
  const res = main.res;
  if (res.status === 'ok') {
    if (isRight(res.item, item)) return { ...base, cls: 'CORRECT' };
    return { ...base, cls: 'WRONG', reason: res.via === 'salt' ? 'salt: single company brand' : 'other medicine', got: res.item, score: res.top && res.top.score };
  }
  if (res.status === 'choose') {
    if (res.options.some(o => isRight(o, item))) return { ...base, cls: 'ASKED', via: res.via };
    if (res.via === 'salt') {
      const all = S.saltSearch(res.ingredient || '', res.strength || '', '', Infinity).items;
      return { ...base, cls: 'NOTFOUND', reason: all.some(o => isRight(o, item)) ? 'salt: not in the 5 brands shown' : 'salt: resolved to another ingredient/strength', saltTotal: res.saltTotal };
    }
    return { ...base, cls: 'NOTFOUND', reason: 'asked, right medicine not among options' };
  }
  if (res.status === 'company') return { ...base, cls: 'NOTFOUND', reason: 'read as a company only' };
  return { ...base, cls: 'NOTFOUND', reason: res.reason || 'not found' };
}

/* ---------------- Run ---------------- */

const CLASSES = ['CORRECT', 'ASKED', 'NOTFOUND', 'WRONG'];
const TYPES = ['normal', 'numwords', 'deva', 'mishear', 'company', 'salt'];
const blank = () => ({ total: 0, CORRECT: 0, ASKED: 0, NOTFOUND: 0, WRONG: 0 });
const pct = (n, d) => (d ? Math.round(n * 1000 / d) / 10 : 0);

function main() {
  const t0 = Date.now();
  const log = console.log;
  console.log = () => {};                                    // keep the server's index messages quiet
  const loaded = S.loadForTools();
  console.log = log;
  SALT_NAMES = loaded.saltNames;
  const stock = loaded.stock.filter(it => it.stock > 0);
  console.error(`Loaded ${loaded.stock.length} medicines from ${loaded.source} (${stock.length} in stock) in ${Date.now() - t0} ms`);

  // Fixed-seed sample (partial Fisher–Yates), or every item.
  const rand = rng(SEED);
  let items;
  if (ALL || SAMPLE >= stock.length) items = stock;
  else {
    const idx = stock.map((_, i) => i);
    for (let i = 0; i < SAMPLE; i++) { const j = i + Math.floor(rand() * (idx.length - i)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
    items = idx.slice(0, SAMPLE).map(i => stock[i]);
  }
  const vrand = rng(SEED ^ 0x9E3779B9);

  // Top 20 companies by number of medicines in stock (the catalogue's manufacturer names).
  const makerCount = new Map();
  stock.forEach(it => makerCount.set(it.maker || '', (makerCount.get(it.maker || '') || 0) + 1));
  const topMakers = [...makerCount].filter(([m]) => m).sort((a, b) => b[1] - a[1]).slice(0, 20).map(([m]) => m);
  const topMakerSet = new Set(topMakers);

  const byType = Object.fromEntries(TYPES.map(t => [t, blank()]));
  const overall = blank();
  const overallNoSalt = blank();
  const byForm = {}, byMaker = {};
  const wrong = [], notfound = new Map(), reasons = {};
  const started = Date.now();
  let lastShown = 0;

  items.forEach((item, n) => {
    for (const v of variantsFor(item, vrand)) {
      const r = classify(item, v);
      for (const bucket of [byType[v.type], overall, ...(v.type === 'salt' ? [] : [overallNoSalt]),
        byForm[item.form || 'other'] = byForm[item.form || 'other'] || blank(),
        ...(topMakerSet.has(item.maker) ? [byMaker[item.maker] = byMaker[item.maker] || blank()] : [])]) {
        bucket.total++; bucket[r.cls]++;
      }
      if (r.cls === 'WRONG') {
        wrong.push({ type: v.type, spoken: v.text, note: v.note, expected: item.name, expectedSalt: item.salt,
          got: r.got && r.got.name, gotSalt: r.got && r.got.salt, reason: r.reason, score: r.score,
          sameSalt: !!r.got && S.saltKey(r.got) === S.saltKey(item) });
      }
      if (r.cls === 'NOTFOUND') {
        const key = `${v.type} · ${r.reason} · ${brandShape(item)}`;
        const e = notfound.get(key) || { pattern: key, count: 0, examples: [] };
        e.count++;
        if (e.examples.length < 3) e.examples.push(`"${v.text}" -> ${item.name}`);
        notfound.set(key, e);
      }
      if (r.cls !== 'CORRECT' && r.cls !== 'ASKED') {
        reasons[v.type] = reasons[v.type] || {};
        reasons[v.type][r.reason] = (reasons[v.type][r.reason] || 0) + 1;
      }
    }
    const now = Date.now();
    if (now - lastShown > 2000 || n === items.length - 1) {
      lastShown = now;
      const done = n + 1, el = (now - started) / 1000;
      process.stderr.write(`\r  ${done}/${items.length} items (${pct(done, items.length)}%), ${el.toFixed(0)} s, about ${Math.max(0, el / done * (items.length - done)).toFixed(0)} s left   `);
    }
  });
  process.stderr.write('\n');

  // Worst WRONG first: a different salt is worse than a same-salt twin; then the most confident.
  wrong.sort((a, b) => (a.sameSalt - b.sameSalt) || ((b.score || 0) - (a.score || 0)));
  const seconds = (Date.now() - t0) / 1000;
  const report = {
    date: new Date().toISOString(), source: loaded.source, itemsInStock: stock.length, itemsTested: items.length,
    mode: ALL ? 'all' : `sample ${items.length} (seed ${SEED})`, seconds: Math.round(seconds * 10) / 10,
    perItemMs: Math.round((Date.now() - started) / items.length * 100) / 100,
    estimatedAllSeconds: Math.round((Date.now() - started) / items.length * stock.length / 1000),
    overall: withPct(overall), overallNoSalt: withPct(overallNoSalt), byType: mapPct(byType), byForm: mapPct(byForm), byCompany: mapPct(byMaker),
    failureReasons: reasons,
    worstWrong: wrong.slice(0, 30), wrongCount: wrong.length,
    topNotFound: [...notfound.values()].sort((a, b) => b.count - a.count).slice(0, 30)
  };
  fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });
  fs.writeFileSync(OUT_JSON, JSON.stringify(report, null, 2));
  fs.writeFileSync(OUT_MD, markdown(report));
  console.log(summaryLine(report));
  console.log(`Saved ${path.relative(ROOT, OUT_JSON)} and ${path.relative(ROOT, OUT_MD)} (${seconds.toFixed(1)} s)`);
}

function withPct(b) {
  const out = { ...b };
  CLASSES.forEach(c => { out[c + '%'] = pct(b[c], b.total); });
  out['usable%'] = pct(b.CORRECT + b.ASKED, b.total);       // CORRECT + ASKED
  return out;
}
function mapPct(m) { return Object.fromEntries(Object.entries(m).sort((a, b) => b[1].total - a[1].total).map(([k, v]) => [k, withPct(v)])); }

function summaryLine(r) {
  const o = r.overall;
  return `Overall: ${o.total} spoken variants — CORRECT ${o['CORRECT%']}%, ASKED ${o['ASKED%']}%, NOTFOUND ${o['NOTFOUND%']}%, WRONG ${o['WRONG%']}%`;
}

/* ---------------- Markdown report ---------------- */
// "Before -> after" table when --compare gives an earlier report of the same sample.
function compareSection(r) {
  if (!COMPARE) return [];
  const cell = (b, a, k) => `${b[k]}% → ${a[k]}%`;
  const line = (name, b, a) => (b && a ? `| ${name} | ${cell(b, a, 'CORRECT%')} | ${cell(b, a, 'ASKED%')} | ${cell(b, a, 'NOTFOUND%')} | ${cell(b, a, 'WRONG%')} |` : null);
  return ['## Before → after the matching fixes', '', `Same sample (${COMPARE.mode}). Earlier report: ${COMPARE.date.slice(0, 10)}.`, '',
    '| | Correct | Asked | Not found | Wrong |', '|---|---|---|---|---|',
    line('**Overall**', COMPARE.overall, r.overall), line('Overall without salt', COMPARE.overallNoSalt, r.overallNoSalt),
    ...TYPES.map(t => line(t, COMPARE.byType[t], r.byType[t])),
    `| WRONG cases | | | | ${COMPARE.wrongCount} → ${r.wrongCount} |`, ''].filter(x => x !== null);
}

function markdown(r) {
  const row = (name, b) => `| ${name} | ${b.total} | ${b['CORRECT%']}% | ${b['ASKED%']}% | ${b['usable%']}% | ${b['NOTFOUND%']}% | ${b['WRONG%']}% |`;
  const head = '| | Variants | Correct | Asked | Correct + asked | Not found | Wrong |\n|---|---:|---:|---:|---:|---:|---:|';
  const esc = s => String(s == null ? '' : s).replace(/\|/g, '\\|');
  const lines = [
    '# Pharmi accuracy benchmark', '',
    `${r.date.slice(0, 10)} · ${r.mode} of ${r.itemsInStock} medicines in stock (${r.source}) · ${r.seconds} s` +
      (r.mode === 'all' ? '' : ` · estimated time for --all: about ${Math.round(r.estimatedAllSeconds / 60)} min`), '',
    'Each item is said in up to six ways and run through the same pipeline as the app (parser → salt check → match → decide). ' +
      '**Correct**: the right medicine (or a pack-size twin) is added. **Asked**: a question is asked and the right medicine is an option. ' +
      '**Not found**: nothing usable. **Wrong**: a different medicine is added without asking (the worst case).', '',
    '## Overall and by variant', '', head, row('**Overall**', r.overall), row('Overall without salt', r.overallNoSalt),
    ...TYPES.filter(t => r.byType[t]).map(t => row(t, r.byType[t])), '',
    'Variants: normal "Dolo 650 do patta" · numwords "Dolo chhe sau pachaas ek patta" · deva "डोलो 650 दो पत्ता" · ' +
      'mishear (z→j, ph→f, double→single, v↔w, final vowel dropped) · company "Dolo 650 Micro Labs ka ek patta" · salt "paracetamol 650 ek patta".', '',
    'For **salt** the app shows the 5 cheapest in-stock brands of that salt, so most items cannot be among them; ' +
      'see "salt: not in the 5 brands shown" below.', '',
    ...compareSection(r),
    '## Why variants failed (not found + wrong)', '',
    ...Object.entries(r.failureReasons).map(([t, rs]) => `- **${t}**: ` + Object.entries(rs).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} (${n})`).join(', ')), '',
    `## The 30 worst WRONG cases (of ${r.wrongCount})`, '',
    'Different salt first, then the most confident.', '',
    '| Variant | Spoken | Expected | Got | Same salt? |', '|---|---|---|---|---|',
    ...r.worstWrong.map(w => `| ${w.type}${w.note ? ' (' + esc(w.note) + ')' : ''} | ${esc(w.spoken)} | ${esc(w.expected)} | ${esc(w.got)} | ${w.sameSalt ? 'yes' : '**no**'} |`), '',
    '## The 30 most common NOTFOUND patterns', '',
    '| Count | Pattern (variant · reason · brand shape) | Examples |', '|---:|---|---|',
    ...r.topNotFound.map(p => `| ${p.count} | ${esc(p.pattern)} | ${esc(p.examples.join('; '))} |`), '',
    '## By form', '', head, ...Object.entries(r.byForm).map(([k, b]) => row(k, b)), '',
    '## Top 20 companies', '', head, ...Object.entries(r.byCompany).map(([k, b]) => row(esc(k), b)), ''
  ];
  return lines.join('\n');
}

main();
