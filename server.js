// Flappy Bird microservice — Fastify server for the single-file game.
//
// Routes:
//   GET /          → the game (index.html, read once at startup)
//   GET /health    → liveness probe for Docker/orchestrators
//
// Env:
//   PORT      (default 3000)
//   HOST      (default 0.0.0.0 — required inside containers)
//   LOG_LEVEL (default info)

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const LOG_LEVEL = process.env.LOG_LEVEL || 'info';

// The game is two static files — load them once, serve them fast.
const GAME_HTML = readFileSync(path.join(__dirname, 'index.html'));
const GAME_CORE = readFileSync(path.join(__dirname, 'core.js'));

const app = Fastify({
  logger: { level: LOG_LEVEL },
  forceCloseConnections: true, // snappy shutdown even with keep-alive sockets
});

app.get('/', async (_req, reply) => {
  reply
    .header('content-type', 'text/html; charset=utf-8')
    .header('cache-control', 'no-cache')
    .send(GAME_HTML);
});

// the headless simulation module imported by index.html
app.get('/core.js', async (_req, reply) => {
  reply
    .header('content-type', 'text/javascript; charset=utf-8')
    .header('cache-control', 'no-cache')
    .send(GAME_CORE);
});

app.get('/health', async () => ({ status: 'ok', uptime: process.uptime() }));

// Browsers probe for this automatically; keep request logs clean.
app.head('/favicon.ico', async (_req, reply) => reply.code(204).send());
app.get('/favicon.ico', async (_req, reply) => reply.code(204).send());

app.setNotFoundHandler(async (_req, reply) => {
  reply.code(404).type('application/json').send({ error: 'not found' });
});

async function start() {
  try {
    await app.listen({ port: PORT, host: HOST });
    app.log.info(`flappy microservice listening on ${HOST}:${PORT}`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

// Graceful shutdown — Docker sends SIGTERM on `docker stop`.
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    app.log.info(`received ${sig}, shutting down`);
    app.close().then(() => process.exit(0));
  });
}

start();
