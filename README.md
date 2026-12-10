# Sloppy Bird — three.js

A playable 2D side-scrolling arcade game — our sloppy take on Flappy Bird —
rendered with [three.js](https://threejs.org) (orthographic camera,
flat-shaded planes, canvas textures — a clean 8-bit-ish look). Everything
lives in a couple of files — no build step, no packages beyond Fastify for
serving.

## Run it

The game needs to be served (it loads `core.js` as an ES module — opening
`index.html` via `file://` is blocked by browser CORS rules):

```sh
npm install
npm start          # → http://localhost:3000
```

### Docker

```sh
docker build -t flappy .
docker run -p 3000:3000 flappy
```

The image runs as a non-root user, exposes `/health` for probes, and shuts
down gracefully on `SIGTERM`. Everything is configurable via env vars:

| Env var | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | listen port (the container healthcheck follows it) |
| `HOST` | `0.0.0.0` | bind address |
| `SCORES_FILE` | `/app/data/scores.json` (in image) | scoreboard save-file path |
| `LOG_LEVEL` | `info` | pino log level |

Custom port + persistent scores:

```sh
docker run -p 8080:8080 -e PORT=8080 -v flappy-scores:/app/data flappy
```

Bind mounts work too (`-v /host/path:/app/data`) — the in-container `node`
user is uid 1000, so make sure the host path is writable by that uid, or use
a named volume (recommended).

three.js is loaded from a CDN via an import map, so the page needs internet
access (or vendor `three.module.js` locally and update the import map).

## Tests

```sh
npm test
```

The gameplay lives in `core.js` — a headless simulation module with no DOM or
three.js dependencies. The browser page is a thin rendering view over it, and
the Node test suite (`test/game.test.js`, built on `node:test`) plays the
*same* core headlessly: physics, scoring, collision hitboxes, obstacle
patterns and corridor guarantees, the day/night cycle, flashlight
illumination, the death sequence, difficulty ramp, and seeded determinism.

## Controls

| Action | Desktop | Mobile |
|---|---|---|
| Flap / start / restart | `Space`, `↑`, `W`, or click | Tap |
| Mute | `M` or the speaker button | Speaker button |

Best score is saved in `localStorage`. A server-side **top-10 scoreboard**
runs through the Fastify backend (see below).

## Scoreboard

The game posts a name prompt on the game-over card when a score cracks the
top 10 (arcade-style — no prompt until then). Names are capped at 20
characters and **sanitized server-side** (control chars and angle brackets
stripped, whitespace collapsed); the client only ever renders names via
`textContent`.

| Endpoint | Purpose |
|---|---|
| `GET /api/scores` | top-10 board |
| `POST /api/scores` | submit `{ name, score }` → `{ ok, rank, scores }`; 400 on invalid input, 429 on spam (8/min per IP) |

Storage is a JSON file with atomic writes (temp + rename) serialized through
a write queue — plenty for low volume. Configure with `SCORES_FILE`
(default `./scores.json`). In Docker, point it at a mounted volume so scores
survive restarts:

```sh
docker run -p 3000:3000 -v flappy-scores:/app/data flappy
```

The pure logic (sanitize, rank, persist) lives in `scores.js` and is covered
by `test/scores.test.js`.

## Features

- **Flat 2D look**: unlit materials, canvas-textured planes, and layered
  parallax (clouds, moon, stars) — clean and cheap, 8-bit in spirit.
- **Day → dusk → midnight → dawn → morning cycle** — every phase lasts
  exactly 10 points (full loop of 50, repeating forever), with smoothly
  interpolated sky gradients and world tints, twinkling stars, and a
  parallax-drifting moon. Midnight is pitch-black and star-lit; dawn is the
  blue hour before sunrise.
- **Flashlight beams** emitted from obstacle openings after dark — they light
  up the bird (additive warm light, hue preserved) as it passes through.
- **Staggered obstacles**: classic pipe pairs, ground-anchored pillars, and
  ceiling-anchored stalactites, with a guaranteed minimum corridor width.
- **Forgiving circle-vs-rectangle collision** — accurate on flat edges,
  generous around corners.
- **GTA-style death**: monochrome desaturation, vignette, red WASTED title,
  and the bird lands upside down with an X eye; the world freezes on impact.
- **Testable architecture**: all gameplay lives in a headless `core.js`
  module; the three.js page is a thin view over it, and the Node suite plays
  the real core (33 assertions, `npm test`).
- **Bounded 4:3 game stage**, letterboxed on any viewport; guaranteed minimum
  horizontal playfield so 2–3 obstacles are always visible.
- **Desktop + mobile optimized**: touch-friendly input with zoom/scroll
  disabled, device pixel ratio capped at 2, pooled obstacles & clouds,
  unlit materials, delta-time physics clamped to 1/30 s, tab-hidden pause.

## Tuning

All gameplay constants (gravity, speeds, gap sizes, obstacle patterns) live
in the `TUNING` object at the top of `core.js`; the day/night phase colors
and intensities live in `PHASES` right below it. The renderer reads them —
change once, applies everywhere (game + tests).
