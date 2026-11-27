/*
 * compress-catalogue.js
 * Gzips data/catalogue.json into data/catalogue.json.gz so the full medicine list
 * is small enough to commit to GitHub, then verifies the .gz decompresses correctly.
 * Run:  node tools/compress-catalogue.js
 * Uses Node built-ins only (fs, path, zlib).
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const dataDir = path.join(__dirname, '..', 'data');
const inputPath = path.join(dataDir, 'catalogue.json');
const outputPath = path.join(dataDir, 'catalogue.json.gz');

const toMB = bytes => (bytes / 1024 / 1024).toFixed(1);

// 1. Read the original catalogue and count its medicines.
if (!fs.existsSync(inputPath)) {
  console.error('data/catalogue.json not found. Run: node tools/build-catalogue.js');
  process.exit(1);
}
const original = fs.readFileSync(inputPath);
const originalCount = JSON.parse(original.toString('utf8')).length;

// 2. Compress with gzip at the highest compression level (9) and save it.
const compressed = zlib.gzipSync(original, { level: 9 });
fs.writeFileSync(outputPath, compressed);

// 3. Read the .gz back from disk, gunzip and parse it, and compare the medicine count.
const restored = JSON.parse(zlib.gunzipSync(fs.readFileSync(outputPath)).toString('utf8'));
if (!Array.isArray(restored) || restored.length !== originalCount) {
  console.error(`Verification FAILED: original has ${originalCount} medicines, .gz has ${Array.isArray(restored) ? restored.length : 'no list'}.`);
  process.exit(1);
}
console.log(`Verified: ${restored.length} medicines`);

// 4. Report sizes.
console.log(`Original:   ${toMB(original.length)} MB  (${inputPath})`);
console.log(`Compressed: ${toMB(compressed.length)} MB  (${outputPath})`);
