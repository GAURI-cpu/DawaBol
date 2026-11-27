/*
 * make-stock.js
 * Builds data/stock.seed.json (the shop's stock) from data/catalogue.json (all Kaggle medicines).
 * Run:  node tools/make-stock.js              -> every medicine, default stock 50
 *       node tools/make-stock.js 20           -> every medicine, default stock 20
 * Real stock numbers are not in the dataset, so every item starts with the same default.
 * Prescription-only (rx) is not in the dataset either, so it is set to null ("unknown").
 */
const fs = require('fs');
const path = require('path');

const dataDir = path.join(__dirname, '..', 'data');
const cataloguePath = path.join(dataDir, 'catalogue.json');
const stockPath = path.join(dataDir, 'stock.seed.json');
const defaultStock = Number(process.argv[2]) >= 0 && process.argv[2] !== undefined ? Number(process.argv[2]) : 50;

if (!fs.existsSync(cataloguePath)) {
  console.error('data/catalogue.json not found. Run: node tools/build-catalogue.js');
  process.exit(1);
}

const catalogue = JSON.parse(fs.readFileSync(cataloguePath, 'utf8'));
let skipped = 0;

const stock = [];
catalogue.forEach((m, i) => {
  if (!m.brand || !(m.mrp > 0)) { skipped++; return; }
  stock.push({
    id: 'M' + String(i + 1).padStart(6, '0'),
    name: m.name,
    brand: m.brand,
    strength: m.strength || '',
    variant: m.variant || '',
    form: m.form || 'other',
    salt: m.salt || '',
    pack: m.pack || 'pack',
    packSize: m.packSize || 1,
    price: Math.round(m.mrp * 100) / 100,
    stock: defaultStock,
    batch: '',
    expiry: '',
    rx: null,
    maker: m.maker || ''
  });
});

fs.writeFileSync(stockPath, JSON.stringify(stock));
const mb = (fs.statSync(stockPath).size / 1024 / 1024).toFixed(1);
console.log(`Stock created: ${stock.length} medicines (skipped ${skipped} without name or price), default stock ${defaultStock}.`);
console.log(`Saved ${stockPath} (${mb} MB)`);
