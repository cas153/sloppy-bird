# Flappy Bird — three.js

A playable 2D side-scrolling take on Flappy Bird, rendered with
[three.js](https://threejs.org) (orthographic camera, flat-shaded planes,
canvas textures — a clean 8-bit-ish look). Everything lives in a couple of
files — no build step, no packages beyond Fastify for serving.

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
down gracefully on `SIGTERM`. Configure with `PORT`, `HOST`, `LOG_LEVEL` env
vars.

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

Best score is saved in `localStorage`.

## Features

- **Flat 2D look**: unlit materials, canvas-textured planes, and layered
  parallax (clouds, moon, stars) — clean and cheap, 8-bit in spirit.
- **Day → dusk → night → morning cycle** every 10 points, with smoothly
  interpolated sky gradients and world tints, twinkling stars, and a
  parallax-drifting moon at night.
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
  the real core (30 assertions, `npm test`).
- **Bounded 4:3 game stage**, letterboxed on any viewport; guaranteed minimum
  horizontal playfield so 2–3 obstacles are always visible.
- **Day → dusk → night → morning cycle** every 10 points, with smoothly
  interpolated sky gradients and world tints, twinkling stars, and a
  parallax-drifting moon at night.
- **Flashlight beams** emitted from obstacle openings after dark — they light
  up the bird (additive warm light, hue preserved) as it passes through.
- **Staggered obstacles**: classic pipe pairs, ground-anchored pillars, and
  ceiling-anchored stalactites, with a guaranteed minimum corridor width.
- **Forgiving circle-vs-rectangle collision** — accurate on flat edges,
  generous around corners.
- **GTA-style death**: monochrome desaturation, vignette, red WASTED title,
  and the bird lands upside down with an X eye; the world freezes on impact.
- **Desktop + mobile optimized**: touch-friendly input with zoom/scroll
  disabled, device pixel ratio capped at 2, pooled obstacles & clouds,
  unlit materials, delta-time physics clamped to 1/30 s, tab-hidden pause.

## Tuning

All gameplay constants (gravity, speeds, gap sizes, obstacle patterns) live
in the `TUNING` object at the top of `core.js`; the day/night phase colors
and intensities live in `PHASES` right below it. The renderer reads them —
change once, applies everywhere (game + tests).