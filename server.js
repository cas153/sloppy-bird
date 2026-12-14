// Sloppy Bird microservice — Fastify server for the game + scoreboard API.
//
// Routes:
//   GET  /             → the game (index.html, read once at startup)
//   GET  /health       → liveness probe for Docker/orchestrators
//   GET  /api/scores   → top-10 scoreboard
//   POST /api/scores   → submit { name, score } (sanitized server-side)
//
// Env:
//   PORT        (default 3000)
//   HOST        (default 0.0.0.0 — required inside containers)
//   LOG_LEVEL   (default info)
//   SCORES_FILE (default ./scores.json — point at a mounted volume in Docker)

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import {
  sanitizeName, sanitizeBird, sanitizeCharacter, recordScore, loadScores, saveScores, MAX_SCORE,
} from './scores.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const LOG_LEVEL = process.env.LOG_LEVEL || 'info';
const SCORES_FILE = process.env.SCORES_FILE || path.join(__dirname, 'scores.json');

// The game assets are static files — load them once, serve them fast.
const GAME_HTML = readFileSync(path.join(__dirname, 'index.html'));
const GAME_CORE = readFileSync(path.join(__dirname, 'core.js'));

// Scoreboard state (low volume: kept in memory, persisted to disk on write)
let currentScores = await loadScores(SCORES_FILE);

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

// ---------- scoreboard API ----------
app.get('/api/scores', async () => ({ scores: currentScores }));

// naive per-IP rate limit — low volume expected, this just deters spam-filling
const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 8;
const hits = new Map(); // ip -> { n, reset }
function tooFast(ip) {
  const now = Date.now();
  let h = hits.get(ip);
  if (!h || now > h.reset) {
    h = { n: 0, reset: now + RATE_WINDOW_MS };
    hits.set(ip, h);
  }
  h.n++;
  if (hits.size > 5000) { // sweep expired entries if abused
    for (const [k, v] of hits) if (now > v.reset) hits.delete(k);
  }
  return h.n > RATE_MAX;
}

app.post('/api/scores', async (req, reply) => {
  const body = req.body || {};
  const { name, score } = body;

  if (!Number.isInteger(score) || score < 0 || score > MAX_SCORE) {
    return reply.code(400).send({ error: 'invalid score' });
  }
  const clean = sanitizeName(name); // backend sanitization — client input never trusted
  if (!clean) {
    return reply.code(400).send({ error: 'invalid name' });
  }
  const bird = sanitizeBird(body.bird); // optional; invalid fields are dropped
  const character = sanitizeCharacter(body.character); // 'bird' | 'helicopter'
  if (tooFast(req.ip)) {
    return reply.code(429).send({ error: 'slow down' });
  }

  const { scores, rank } = recordScore(currentScores, clean, score, bird, character);
  currentScores = scores;
  try {
    await saveScores(SCORES_FILE, scores);
  } catch (err) {
    req.log.error(err, 'score persist failed');
    return reply.code(500).send({ error: 'could not save score' });
  }
  req.log.info({ name: clean, score, rank }, 'score submitted');
  return { ok: true, rank, scores };
});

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
