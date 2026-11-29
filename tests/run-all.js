/*
 * run-all.js — runs every tests/*.test.js in its own Node process, one after another.
 * Run:  npm test   (or: node tests/run-all.js)
 * Prints each file's output, then one summary line; exits with code 1 if any file failed.
 */
'use strict';
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const dir = __dirname;
const files = fs.readdirSync(dir).filter(f => f.endsWith('.test.js')).sort();
let failedFiles = 0, passed = 0, failed = 0;
const t0 = Date.now();

for (const file of files) {
  console.log(`\n=== ${file}`);
  const r = spawnSync(process.execPath, [path.join(dir, file)], { encoding: 'utf8', timeout: 5 * 60 * 1000 });
  const out = (r.stdout || '') + (r.stderr || '');
  process.stdout.write(out);
  // Every test file ends with "N passed, M failed, T total".
  const m = /(\d+) passed, (\d+) failed/.exec(out);
  if (m) { passed += Number(m[1]); failed += Number(m[2]); }
  if (r.status !== 0 || !m) {
    failedFiles++;
    if (!m) console.log(`FAIL  ${file} did not finish (exit ${r.status}${r.error ? ', ' + r.error.message : ''})`);
  }
}

console.log(`\n${files.length} files: ${passed} passed, ${failed} failed` +
  (failedFiles ? ` — ${failedFiles} file(s) FAILED` : '') + ` (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
process.exit(failedFiles ? 1 : 0);
