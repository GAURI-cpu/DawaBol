# DawaBol — voice-first billing for Indian chemist shops.
# Plain Node server (built-ins only, no npm packages), serves public/ on port 3000.
FROM node:20-alpine

WORKDIR /app

# Only what the app needs at runtime. There is no package.json (no dependencies), so no npm install.
COPY server.js ./
COPY public/ ./public/
COPY data/catalogue.json.gz data/stock.demo.json ./data/
COPY tools/ ./tools/

ENV NODE_ENV=production \
    PORT=3000 \
    DB_DIR=/app/storage

# The database (db.json) lives in /app/storage (a volume in docker-compose.yml), owned by the
# non-root "node" user that comes with the official image.
RUN mkdir -p /app/storage && chown node:node /app/storage
USER node

EXPOSE 3000

# No curl in alpine, so the health check uses Node's built-in fetch.
# start-period 60s: building the index for ~2 lakh medicines takes a while on first start.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://localhost:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# server.js saves pending changes and exits cleanly on SIGINT (Ctrl+C); use it for docker stop too.
STOPSIGNAL SIGINT

CMD ["node", "server.js"]
