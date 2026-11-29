/*
 * Pharmi server — voice-first billing for Indian chemist shops. Start-up only; everything else is in src/.
 *
 * Node built-ins only, no npm packages. Run:  npm start   (or: node server.js; port = PORT or 3000)
 * Data: db.json in DB_DIR (default ./data; Docker: /app/storage), daily backups in DB_DIR/backups.
 */
'use strict';
const { PORT } = require('./src/config');
const { open, flush, startBackups } = require('./src/db/store');
const { buildIndexes } = require('./src/services/indexes');
const { createServer } = require('./src/app');

process.on('uncaughtException', err => console.error('[uncaught]', err));
process.on('unhandledRejection', err => console.error('[unhandled rejection]', err));

const t0 = Date.now();
try {
  open();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
buildIndexes();
startBackups();

const server = createServer();
// 0.0.0.0 so the app is reachable from outside a Docker container.
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Pharmi running on http://localhost:${PORT} (ready in ${Date.now() - t0} ms)`);
});

// Save pending changes before stopping (Ctrl+C, docker stop sends SIGINT — see Dockerfile).
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  server.close();
  await flush();
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
