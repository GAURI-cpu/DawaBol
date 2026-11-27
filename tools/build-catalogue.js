/*
 * build-catalogue.js
 * Converts the Kaggle "A-Z Medicine Dataset of India" CSV into data/catalogue.json
 * Run:  node tools/build-catalogue.js            (reads data/medicines.csv)
 *       node tools/build-catalogue.js path\to\file.csv
 */
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const input = process.argv[2] || path.join(__dirname, '..', 'data', 'medicines.csv');
const output = path.join(__dirname, '..', 'data', 'catalogue.json');

const FORMS = [
  ['tablet', 'tablet'], ['tab', 'tablet'], ['capsule', 'capsule'], ['cap', 'capsule'],
  ['syrup', 'syrup'], ['suspension', 'syrup'], ['oral solution', 'syrup'], ['expectorant', 'syrup'], ['linctus', 'syrup'],
  ['injection', 'injection'], ['infusion', 'injection'], ['vial', 'injection'],
  ['cream', 'cream'], ['ointment', 'cream'], ['gel', 'gel'], ['lotion', 'lotion'],
  ['eye drop', 'drops'], ['ear drop', 'drops'], ['drop', 'drops'],
  ['inhaler', 'inhaler'], ['rotacap', 'inhaler'], ['respules', 'inhaler'], ['nasal spray', 'spray'], ['spray', 'spray'],
  ['powder', 'powder'], ['sachet', 'powder'], ['granules', 'powder'], ['soap', 'other'], ['shampoo', 'other'],
  ['solution', 'solution'], ['suppository', 'other'], ['kit', 'other']
];

function splitCsv(line) {
  const out = [];
  let cur = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

function detectForm(text) {
  const t = ' ' + text.toLowerCase() + ' ';
  for (const [word, form] of FORMS) {
    if (new RegExp('\\b' + word + 's?\\b').test(t)) return form;
  }
  return 'other';
}

function splitName(name) {
  const clean = name.replace(/\s+/g, ' ').trim();
  const words = clean.split(' ');
  const brand = [], rest = [];
  let strength = '';
  let brandDone = false;
  for (const w of words) {
    const num = w.match(/^(\d+(\.\d+)?)(mg|mcg|ml|gm|g|%|iu)?$/i);
    if (!brandDone && num) { strength = num[1]; brandDone = true; continue; }
    if (!brandDone && detectForm(w) !== 'other') brandDone = true;
    if (!brandDone) brand.push(w);
    else rest.push(w);
  }
  const formWords = new Set(FORMS.map(f => f[0]));
  const variant = rest.filter(w => !formWords.has(w.toLowerCase().replace(/s$/, ''))).join(' ');
  return { brand: brand.join(' ') || words[0], strength, variant };
}

function packInfo(label) {
  const l = (label || '').toLowerCase();
  const m = l.match(/^(\w+) of (\d+(\.\d+)?)/);
  if (!m) return { pack: 'pack', packSize: 1 };
  const pack = m[1];
  const n = parseFloat(m[2]);
  const countable = /tablet|capsule|sachet|respule|rotacap/.test(l);
  return { pack, packSize: countable ? n : 1 };
}

async function main() {
  if (!fs.existsSync(input)) {
    console.error('CSV not found: ' + input + '\nDownload the Kaggle dataset and save it as data/medicines.csv');
    process.exit(1);
  }
  const rl = readline.createInterface({ input: fs.createReadStream(input, 'utf8'), crlfDelay: Infinity });
  let header = null, total = 0, kept = 0;
  const seen = new Set();
  const items = [];

  for await (const raw of rl) {
    const line = raw.replace(/^﻿/, '');
    if (!line.trim()) continue;
    const cols = splitCsv(line);
    if (!header) { header = cols.map(h => h.trim().toLowerCase()); continue; }
    total++;
    const row = {};
    header.forEach((h, i) => { row[h] = (cols[i] || '').trim(); });

    const name = row['name'];
    const discontinued = String(row['is_discontinued']).toUpperCase() === 'TRUE';
    if (!name || discontinued) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const { brand, strength, variant } = splitName(name);
    const { pack, packSize } = packInfo(row['pack_size_label']);
    const salt = [row['short_composition1'], row['short_composition2']]
      .map(s => (s || '').replace(/\s+/g, ' ').trim()).filter(Boolean).join(' + ');
    const priceKey = Object.keys(row).find(k => k.startsWith('price'));

    items.push({
      id: 'C' + (row['id'] || total),
      name, brand, strength, variant,
      form: detectForm(name + ' ' + (row['pack_size_label'] || '')),
      salt, pack, packSize,
      mrp: parseFloat(row[priceKey]) || 0,
      maker: row['manufacturer_name'] || ''
    });
    kept++;
  }

  fs.writeFileSync(output, JSON.stringify(items));
  const mb = (fs.statSync(output).size / 1024 / 1024).toFixed(1);
  console.log(`Read ${total} rows, kept ${kept} medicines (discontinued and duplicates removed).`);
  console.log(`Saved ${output} (${mb} MB)`);
}

main().catch(err => { console.error(err); process.exit(1); });
