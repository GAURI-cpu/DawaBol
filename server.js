/*
 * Pharmi server — the chemist's voice assistant (stock, expiry, prescriptions and sales). Start-up only; everything else is in src/.
 *
 * Node built-ins only, no npm packages. Run:  npm start   (or: node server.js; port = PORT or 3000)
 * Data (DB_DIR, default ./data; Docker: /app/storage):
 *   accounts.json                 shops, logins, sessions
 *   shops/<shopId>/db.json        each shop's own data, daily backups in shops/<shopId>/backups
 * An old single-shop DB_DIR/db.json is moved into a shop on the first start (see services/shops.js).
 */
'use strict';
const { PORT } = require('./src/config');
const { startBackups } = require('./src/db/store');
const shops = require('./src/services/shops');
const { createServer } = require('./src/app');

process.on('uncaughtException', err => console.error('[uncaught]', err));
process.on('unhandledRejection', err => console.error('[unhandled rejection]', err));

async function main() {
  const t0 = Date.now();
  let info;
  try {
    info = await shops.setup();
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  startBackups(shops.openShops);

  const server = createServer();
  // 0.0.0.0 so the app is reachable from outside a Docker container.
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Pharmi running on http://localhost:${PORT} (ready in ${Date.now() - t0} ms)`);
    if (info.demo) console.log(`Demo shop: "Try demo shop" on the sign-in screen (login ${info.demo.username} / ${info.demo.password})`);
  });

  // Save pending changes before stopping (Ctrl+C, docker stop sends SIGINT — see Dockerfile).
  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    server.close();
    await shops.flushAll();
    process.exit(0);
  }
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main();
