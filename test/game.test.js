/* ============================================================
   SLOPPY BIRD — headless test suite
   ------------------------------------------------------------
   Plays the actual game core (core.js — the same module the
   browser runs) and asserts every gameplay feature:
   physics, scoring, collision, obstacle patterns, the
   day/night cycle, flashlight illumination, and the death
   sequence. Deterministic via seeded RNG (makeRandom).

   Run with:  npm test
   ============================================================ */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  GameCore, TUNING as T, STATE, PHASES, PHASE_NAMES, CHARACTERS,
  phaseForScore, makeRandom, hexToRgb,
} from '../core.js';

const STEP = 1 / 60;
const EPS = 1e-9;

// deterministic core with a fixed seed
function newCore(seed = 42, viewW = 13.33) {
  return new GameCore({ viewW, random: makeRandom(seed) });
}

// advance the core by `seconds`, optionally invoking `before(core)` each step
function run(core, seconds, before = null) {
  const steps = Math.round(seconds / STEP);
  for (let i = 0; i < steps; i++) {
    if (before) before(core);
    core.update(STEP);
  }
}

// suppress the core's automatic pipe spawning (for controlled scenarios)
function noAutoSpawn(core) { core.distSincePipe = -1e9; }

// a simple bot: aim at the nearest gap ahead, flap when below it
function botPlay(core, seconds, onScore = null) {
  const aim = (c) => {
    if (c.state !== STATE.PLAY) return;
    const bx = c.birdX;
    let target = 0.5, bestX = Infinity;
    for (const p of c.pipes) {
      if (p.x > bx && p.x < bestX) {
        bestX = p.x;
        if (p.mode === 'bottom') target = Math.min(p.botTop + 1.4, T.CEIL_Y - 1);
        else if (p.mode === 'top') target = Math.max(p.topBot - 1.4, T.GROUND_Y + 1);
        else target = (p.botTop + p.topBot) / 2;
      }
    }
    if (c.birdY < target - 0.05 && c.vel < 3) c.flap();
  };
  let maxScore = 0;
  const steps = Math.round(seconds / STEP);
  for (let i = 0; i < steps; i++) {
    aim(core);
    core.update(STEP);
    maxScore = Math.max(maxScore, core.score);
    if (core.state === STATE.DEAD) break;
  }
  if (onScore) onScore(maxScore);
  return maxScore;
}

// place a hand-built pipe right around the bird (controlled geometry)
function placeTestPipe(core, { x, botTop, topBot }) {
  const p = core.spawnPipe(0);
  p.x = x;
  p.mode = (botTop !== null && topBot !== null) ? 'pair' : (botTop !== null ? 'bottom' : 'top');
  p.botTop = botTop;
  p.topBot = topBot;
  const gapSpan = (topBot !== null ? topBot : botTop + T.SINGLE_BEAM_LEN)
              - (botTop !== null ? botTop : topBot - T.SINGLE_BEAM_LEN);
  const beamLen = p.mode === 'pair' ? Math.max(0.4, gapSpan * 0.52) : T.SINGLE_BEAM_LEN;
  p.beamUp = botTop !== null ? { y0: botTop, len: beamLen } : null;
  p.beamDown = topBot !== null ? { y0: topBot, len: beamLen } : null;
  p.spans = [];
  if (botTop !== null) p.spans.push({ yMin: T.GROUND_Y - 3, yMax: botTop });
  if (topBot !== null) p.spans.push({ yMin: topBot, yMax: T.CEIL_Y + 2 });
  return p;
}

// ============================================================
describe('helicopter character', () => {
  test('hold to climb, release to sink', () => {
    const core = newCore();
    core.startWithCharacter('helicopter');
    noAutoSpawn(core);
    assert.equal(core.vel, 0, 'no initial pop for the helicopter');
    assert.equal(core.thrusting, false);

    core.press();
    assert.equal(core.thrusting, true);
    run(core, 0.3);
    assert.ok(core.vel > 0, 'climbs while held');

    core.release();
    assert.equal(core.thrusting, false);
    run(core, 0.7);
    assert.ok(core.vel < 0, 'sinks after release');
  });

  test('climb speed is capped', () => {
    const core = newCore();
    core.startWithCharacter('helicopter');
    noAutoSpawn(core);
    core.press();
    run(core, 2); // hold long enough to reach the cap
    assert.ok(core.vel <= T.HELI_MAX_RISE + EPS, 'never exceeds HELI_MAX_RISE');
  });

  test('press flaps the bird but thrusts the helicopter', () => {
    const bird = newCore();
    bird.startWithCharacter('bird');
    bird.press();
    assert.equal(bird.vel, T.FLAP_VELOCITY, 'bird press = flap impulse');
    assert.equal(bird.thrusting, false);

    const heli = newCore();
    heli.startWithCharacter('helicopter');
    heli.press();
    assert.equal(heli.thrusting, true, 'helicopter press = thrust');
  });

  test('start() gives the bird an initial pop but not the helicopter', () => {
    const bird = newCore();
    bird.startWithCharacter('bird');
    assert.equal(bird.vel, T.FLAP_VELOCITY);

    const heli = newCore();
    heli.startWithCharacter('helicopter');
    assert.equal(heli.vel, 0);
  });

  test('helicopter dies on the ground like the bird', () => {
    const core = newCore();
    core.startWithCharacter('helicopter');
    noAutoSpawn(core);
    run(core, 3); // never press -> falls to the ground
    assert.equal(core.state, STATE.DEAD);
  });

  test('goSelect moves MENU -> SELECT; startWithCharacter begins play', () => {
    const core = newCore();
    assert.equal(core.state, STATE.MENU);
    core.goSelect();
    assert.equal(core.state, STATE.SELECT);
    core.startWithCharacter('helicopter');
    assert.equal(core.state, STATE.PLAY);
    assert.equal(core.character, 'helicopter');
  });

  test('startWithCharacter ignores unknown characters', () => {
    const core = newCore();
    core.startWithCharacter('dragon');
    assert.equal(core.character, 'bird', 'unknown character is ignored');
    assert.ok(CHARACTERS.includes(core.character));
  });
});

// ============================================================
describe('physics', () => {
  test('flap gives an upward impulse; gravity pulls the bird down', () => {
    const core = newCore();
    core.start(); // start() includes the initial flap
    assert.equal(core.vel, T.FLAP_VELOCITY);

    run(core, 0.1);
    assert.ok(core.vel < T.FLAP_VELOCITY, 'gravity slows the climb');
    assert.ok(core.birdY > 0.4, 'bird rose after the flap');

    run(core, 0.8);
    assert.ok(core.vel < 0, 'bird is falling');
  });

  test('ceiling clamps without dying (classic bonk)', () => {
    const core = newCore();
    core.start();
    noAutoSpawn(core);
    run(core, 3, (c) => c.flap()); // flap every step -> pinned at the ceiling
    assert.equal(core.state, STATE.PLAY, 'ceiling must not kill');
    assert.ok(core.birdY <= T.CEIL_Y - T.BIRD_R + EPS);
  });

  test('bird dies when it hits the ground', () => {
    const core = newCore();
    core.start();
    noAutoSpawn(core);
    run(core, 3); // never flap
    assert.equal(core.state, STATE.DEAD);
    assert.equal(core.birdY, T.GROUND_Y + T.BIRD_R);
  });
});

// ============================================================
describe('scoring', () => {
  test('a pipe passing behind the bird awards exactly one point', () => {
    const core = newCore();
    core.start();
    noAutoSpawn(core);
    const p = core.spawnPipe(0);
    p.x = core.birdX - 2; // behind the bird, out of collision range
    core.update(STEP);
    assert.equal(core.score, 1);
    core.update(STEP);
    core.update(STEP);
    assert.equal(core.score, 1, 'no double-counting');
  });

  test('a simple bot can actually play and score', () => {
    const core = newCore(2024);
    core.start();
    const maxScore = botPlay(core, 25);
    assert.ok(maxScore >= 3, `bot should score at least 3 points, got ${maxScore}`);
  });
});

// ============================================================
describe('collision', () => {
  test('head-on hit at pipe body height kills', () => {
    const core = newCore();
    core.start();
    noAutoSpawn(core);
    placeTestPipe(core, { x: core.birdX, botTop: -1, topBot: null });
    core.birdY = -1.5; // pillar-body height
    core.vel = 0;
    core.update(STEP);
    assert.equal(core.state, STATE.DEAD);
  });

  test('head-on hit against a stalactite kills', () => {
    const core = newCore();
    core.start();
    noAutoSpawn(core);
    placeTestPipe(core, { x: core.birdX, botTop: null, topBot: 2 });
    core.birdY = 2.5; // stalactite-body height
    core.vel = 0;
    core.update(STEP);
    assert.equal(core.state, STATE.DEAD);
  });

  test('diagonal corner graze outside the hitbox survives (forgiving)', () => {
    const core = newCore();
    core.start();
    noAutoSpawn(core);
    // 0.3 left + 0.3 up from the pillar's top corner: dist 0.424 > rEff 0.357
    placeTestPipe(core, { x: core.birdX + T.PIPE_W / 2 + 0.3, botTop: -1, topBot: null });
    core.birdY = -1 + 0.3;
    core.vel = 0;
    core.update(STEP);
    assert.equal(core.state, STATE.PLAY);
  });

  test('closer diagonal contact kills', () => {
    const core = newCore();
    core.start();
    noAutoSpawn(core);
    // 0.2 + 0.2: dist 0.283 < rEff 0.357
    placeTestPipe(core, { x: core.birdX + T.PIPE_W / 2 + 0.2, botTop: -1, topBot: null });
    core.birdY = -1 + 0.2;
    core.vel = 0;
    core.update(STEP);
    assert.equal(core.state, STATE.DEAD);
  });

  test('clean pass through the gap survives', () => {
    const core = newCore();
    core.start();
    noAutoSpawn(core);
    placeTestPipe(core, { x: core.birdX, botTop: -1, topBot: 3 });
    core.birdY = 1; // dead centre of the gap
    core.vel = 0;
    core.update(STEP);
    assert.equal(core.state, STATE.PLAY);
  });
});

// ============================================================
describe('obstacle patterns', () => {
  test('the first four spawns are always pairs (ease-in)', () => {
    const core = newCore(7);
    core.start();
    for (let i = 0; i < 4; i++) {
      const p = core.spawnPipe(100);
      assert.equal(p.mode, 'pair');
      assert.ok(p.botTop !== null && p.topBot !== null);
    }
  });

  test('all three patterns occur once past the ease-in', () => {
    const core = newCore(123);
    core.start();
    core.score = 10;
    const modes = new Set();
    for (let i = 0; i < 300; i++) modes.add(core.spawnPipe(100).mode);
    assert.deepEqual([...modes].sort(), ['bottom', 'pair', 'top']);
  });

  test('solo obstacles never leave a corridor below SOLO_MIN_OPEN', () => {
    const core = newCore(99);
    core.start();
    core.score = 10;
    for (let i = 0; i < 500; i++) {
      const p = core.spawnPipe(100);
      if (p.mode === 'bottom') {
        const headroom = (T.CEIL_Y - T.BIRD_R) - (p.botTop + 0.45);
        assert.ok(headroom >= T.SOLO_MIN_OPEN - EPS,
          `pillar corridor too narrow: ${headroom}`);
        assert.ok(p.botTop > T.GROUND_Y, 'pillar must stay anchored in the ground');
      } else if (p.mode === 'top') {
        const footroom = (p.topBot - 0.45) - (T.GROUND_Y + T.BIRD_R);
        assert.ok(footroom >= T.SOLO_MIN_OPEN - EPS,
          `stalactite corridor too narrow: ${footroom}`);
        assert.ok(p.topBot < T.CEIL_Y, 'stalactite must hang from the sky');
      } else {
        const gap = p.topBot - p.botTop;
        assert.ok(gap >= T.MIN_GAP - EPS, 'pair gap below floor');
      }
    }
  });

  test('paired beams stop near the gap midpoint (no crossing X)', () => {
    const core = newCore(55);
    core.start();
    for (let i = 0; i < 200; i++) {
      const p = core.spawnPipe(100);
      if (p.mode !== 'pair') continue;
      const gapSpan = p.topBot - p.botTop;
      assert.ok(p.beamUp.len <= gapSpan * 0.55 + EPS, 'beam too long — cones would cross');
      assert.ok(p.beamDown.len <= gapSpan * 0.55 + EPS);
    }
  });
});

// ============================================================
describe('day/night cycle', () => {
  test('score maps to day/dusk/midnight/dawn/morning and loops at 50', () => {
    assert.equal(phaseForScore(0), 0);
    assert.equal(phaseForScore(9), 0);
    assert.equal(phaseForScore(10), 1);
    assert.equal(phaseForScore(19), 1);
    assert.equal(phaseForScore(20), 2);
    assert.equal(phaseForScore(29), 2);
    assert.equal(phaseForScore(30), 3);
    assert.equal(phaseForScore(39), 3);
    assert.equal(phaseForScore(40), 4);
    assert.equal(phaseForScore(49), 4);
    assert.equal(phaseForScore(50), 0, 'loops back to day');
    assert.deepEqual(PHASE_NAMES, ['day', 'dusk', 'midnight', 'dawn', 'morning']);
    assert.equal(PHASES.length, 5);
  });

  test('every phase lasts exactly 10 points and the cycle repeats', () => {
    const cycleLen = 10 * PHASES.length;
    for (let cycle = 0; cycle < 3; cycle++) {          // three full loops
      for (let phase = 0; phase < PHASES.length; phase++) {
        const start = cycle * cycleLen + phase * 10;
        assert.equal(phaseForScore(start), phase, `phase ${phase} starts at ${start}`);
        assert.equal(phaseForScore(start + 9), phase, `phase ${phase} holds through ${start + 9}`);
        assert.equal(phaseForScore(start + 10), (phase + 1) % PHASES.length,
          `cycle advances after ${start + 9}`);
      }
    }
  });

  test('midnight is pitch black with full stars; dawn is the blue hour', () => {
    const midnight = PHASES[2];
    const dawn = PHASES[3];
    // midnight: near-black sky, everything on
    assert.ok(midnight.skyTop < 0x050510, 'midnight sky is near-black');
    assert.equal(midnight.star, 1);
    assert.equal(midnight.moon, 1);
    assert.equal(midnight.beam, 1);
    // dawn: clearly bluer/brighter than midnight, stars and beams fading
    assert.ok(dawn.skyTop > midnight.skyTop, 'dawn sky is lighter than midnight');
    assert.ok(((dawn.skyTop >> 16) & 255) <= ((dawn.skyTop >> 8) & 255),
      'dawn sky is blue-dominant');
    assert.ok(dawn.star > 0 && dawn.star < 1, 'stars fading at dawn');
    assert.ok(dawn.beam > 0 && dawn.beam < midnight.beam, 'beams dimming at dawn');
  });

  test('dawn converges to its blue-hour values', () => {
    const core = newCore(5);
    core.start();
    noAutoSpawn(core);
    core.phaseIdx = 3; // jump to dawn
    run(core, 4);
    assert.ok(core.cur.star > 0.2 && core.cur.star < 0.5, 'stars partly out at dawn');
    assert.ok(core.cur.beam > 0.3 && core.cur.beam < 0.7, 'beams half-on at dawn');
    assert.ok(core.cur.skyTop.b > 0.2, 'dawn sky reads blue');
  });

  test('scoring into midnight advances and converges', () => {
    const core = newCore(5);
    core.start();
    noAutoSpawn(core);
    core.score = 19; // one point from midnight
    const p = core.spawnPipe(0);
    p.x = core.birdX - 2; // pass it to trigger the score
    core.update(STEP);
    assert.equal(core.score, 20);
    assert.equal(core.phaseIdx, 2);

    run(core, 4); // let the exponential transition settle (~4s → >98%)
    assert.ok(core.cur.beam > 0.98, 'beams full at midnight');
    assert.ok(core.cur.star > 0.98, 'stars out at midnight');
    assert.ok(core.cur.moon > 0.98, 'moon out at midnight');
  });

  test('day stays dark: beams/stars/moon converge to zero', () => {
    const core = newCore(5);
    core.start();
    noAutoSpawn(core);
    run(core, 3);
    assert.ok(core.cur.beam < 0.01);
    assert.ok(core.cur.star < 0.01);
    assert.ok(core.cur.moon < 0.01);
  });

  test('midnight tint darkens the world (tint converges below 1)', () => {
    const core = newCore(5);
    core.start();
    noAutoSpawn(core);
    core.phaseIdx = 2; // jump to midnight
    run(core, 4);
    assert.ok(core.cur.tint.r < 0.6 && core.cur.tint.g < 0.6 && core.cur.tint.b < 0.85,
      'midnight tint should darken/tint cool');
  });
});

// ============================================================
describe('flashlight illumination', () => {
  // build a midnight core with the bird held mid-air and no auto pipes
  function nightCore(seed) {
    const core = newCore(seed);
    core.start();
    core.phaseIdx = 2; // midnight
    noAutoSpawn(core);
    run(core, 4, (c) => { c.birdY = 0.5; c.vel = 0; });
    assert.ok(core.cur.beam > 0.98, 'midnight beams converged');
    return core;
  }

  test('bird inside a midnight beam gets lit', () => {
    const core = nightCore(11);
    // pillar with its upward beam crossing the bird's position
    placeTestPipe(core, { x: core.birdX + 0.5, botTop: -1, topBot: 3 });
    core.birdY = 0.5; core.vel = 0;
    core.update(STEP);
    assert.ok(core.birdLight > 0, 'bird should be illuminated by the beam');
    assert.ok(core.birdLight <= 1);
  });

  test('bird far from any beam stays unlit at midnight', () => {
    const core = nightCore(11);
    placeTestPipe(core, { x: core.birdX + 6, botTop: -1, topBot: 3 });
    core.birdY = 0.5; core.vel = 0;
    core.update(STEP);
    assert.equal(core.birdLight, 0);
  });

  test('daytime: identical setup produces no illumination', () => {
    const core = newCore(11);
    core.start();
    noAutoSpawn(core);
    run(core, 2.5, (c) => { c.birdY = 0.5; c.vel = 0; });
    assert.ok(core.cur.beam < 0.01, 'day has no beams');
    placeTestPipe(core, { x: core.birdX + 0.5, botTop: -1, topBot: 3 });
    core.birdY = 0.5; core.vel = 0;
    core.update(STEP);
    assert.equal(core.birdLight, 0, 'no light without visible beams');
  });
});

// ============================================================
describe('death sequence', () => {
  test('after landing: upside down, world frozen', () => {
    const core = newCore();
    core.start();
    noAutoSpawn(core);
    run(core, 2); // die on the ground, land, settle
    assert.equal(core.state, STATE.DEAD);
    assert.ok(core.landed);

    const frozenScroll = core.scrollX;
    run(core, 1);
    assert.equal(core.dx, 0, 'scroll delta is zero after landing');
    assert.equal(core.scrollX, frozenScroll, 'world position frozen');
    assert.ok(Math.abs(core.birdRot + Math.PI) < 0.05,
      `bird should settle upside down, rot=${core.birdRot}`);
  });

  test('hitting a pipe triggers the death state and onDie callback', () => {
    const core = newCore();
    let diedWithScore = null;
    core.onDie = (s) => { diedWithScore = s; };
    core.start();
    noAutoSpawn(core);
    placeTestPipe(core, { x: core.birdX, botTop: -1, topBot: 3 });
    core.birdY = -1.5; core.vel = 0;
    core.update(STEP);
    assert.equal(core.state, STATE.DEAD);
    assert.equal(diedWithScore, core.score);
  });

  test('onScore and onFlap callbacks fire', () => {
    const core = newCore();
    let scores = 0, flaps = 0;
    core.onScore = () => scores++;
    core.onFlap = () => flaps++;
    core.start();
    assert.equal(flaps, 1, 'start() flaps once');
    noAutoSpawn(core);
    const p = core.spawnPipe(0);
    p.x = core.birdX - 2;
    core.update(STEP);
    assert.equal(scores, 1);
  });

  test('start() after death fully resets the game', () => {
    const core = newCore();
    core.start();
    run(core, 2); // die
    assert.equal(core.state, STATE.DEAD);
    core.start();
    assert.equal(core.state, STATE.PLAY);
    assert.equal(core.score, 0);
    assert.equal(core.phaseIdx, 0);
    assert.equal(core.pipes.length, 0);
    assert.equal(core.landed, false);
    assert.equal(core.birdY, 0.4);
    assert.equal(core.birdRot, 0);
  });
});

// ============================================================
describe('difficulty ramp', () => {
  test('speed ramps with score and caps at MAX_SPEED', () => {
    const core = newCore();
    assert.equal(core.currentSpeed(), T.BASE_SPEED);
    core.score = 20;
    assert.ok(core.currentSpeed() > T.BASE_SPEED);
    core.score = 10000;
    assert.equal(core.currentSpeed(), T.MAX_SPEED);
  });

  test('pair gaps shrink with score but never below MIN_GAP', () => {
    const core = newCore(3);
    core.start();
    core.score = 10000;
    let minGapSeen = Infinity;
    for (let i = 0; i < 200; i++) {
      const p = core.spawnPipe(100);
      if (p.mode === 'pair') minGapSeen = Math.min(minGapSeen, p.topBot - p.botTop);
    }
    assert.ok(minGapSeen >= T.MIN_GAP - EPS);
    assert.ok(minGapSeen < T.BASE_GAP, 'gaps should shrink from the base value');
  });
});

// ============================================================
describe('determinism', () => {
  test('the same seed replays identically', () => {
    const play = (seed) => {
      const core = newCore(seed);
      core.start();
      botPlay(core, 8);
      return {
        score: core.score,
        birdY: +core.birdY.toFixed(6),
        pipeXs: core.pipes.map((p) => +p.x.toFixed(6)),
        scrollX: +core.scrollX.toFixed(6),
      };
    };
    assert.deepEqual(play(7), play(7));
    // different seeds should diverge (sanity that the RNG is actually used)
    assert.notDeepEqual(play(7), play(8));
  });
});

// ============================================================
describe('core exports', () => {
  test('hexToRgb converts correctly', () => {
    const c = hexToRgb(0x7d8cc0);
    assert.ok(Math.abs(c.r - 0x7d / 255) < EPS);
    assert.ok(Math.abs(c.g - 0x8c / 255) < EPS);
    assert.ok(Math.abs(c.b - 0xc0 / 255) < EPS);
  });

  test('core is headless: no DOM or three.js references', async () => {
    const src = await import('node:fs').then((fs) =>
      fs.readFileSync(new URL('../core.js', import.meta.url), 'utf8'));
    assert.ok(!/\bdocument\b/.test(src), 'core must not touch document');
    assert.ok(!/\bwindow\b/.test(src), 'core must not touch window');
    assert.ok(!/import[^;]*from\s+['"]three/.test(src), 'core must not import three');
    assert.ok(!/\bTHREE\./.test(src), 'core must not use THREE');
  });
});
