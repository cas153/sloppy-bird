/* ============================================================
   SLOPPY BIRD — headless simulation core
   ------------------------------------------------------------
   Pure JavaScript. No DOM, no three.js, no rendering.

   This module owns ALL gameplay logic: physics, obstacle
   generation, collision, scoring, the day/night phase machine,
   and flashlight-beam illumination. The browser renderer
   (index.html) is a thin view over this state, and the Node
   test suite plays the game through this same API — so the
   tests exercise the real game logic, not a copy of it.
   ============================================================ */

// ---------- tuning (single source of truth) ----------
export const TUNING = {
  VIEW_H: 10,           // base vertical view (world units)
  MIN_VIEW_W: 13,       // guaranteed horizontal view — keeps 2-3 pipes on screen
  MAX_VIEW_H: 24,       // cap for extreme portrait screens
  GROUND_Y: -3.4,       // top surface of the ground (fixed, camera-independent)
  CEIL_Y: 4.6,          // gameplay ceiling (fixed, camera-independent)
  BIRD_X_FRAC: -0.32,   // bird stays at this fraction of half-width
  BIRD_R: 0.42,         // collision radius
  GRAVITY: -22,
  FLAP_VELOCITY: 8.6,
  MAX_FALL: -15,
  BASE_SPEED: 5.0,      // world units / s
  MAX_SPEED: 7.0,
  SPEED_RAMP: 0.035,    // per point
  PIPE_W: 1.6,          // chunkier pipes = clearer obstacles
  BASE_GAP: 4.1,        // generous starting gap
  MIN_GAP: 3.35,
  GAP_SHRINK: 0.01,     // per point (gentle difficulty ramp)
  PIPE_SPACING: 5.0,    // horizontal distance between pipes
  SOLO_MIN_OPEN: 2.2,   // narrowest corridor a solo obstacle may leave
  SINGLE_BEAM_LEN: 2.8, // beam length for unpaired obstacles
  HITBOX: 0.85,         // collision radius as a fraction of BIRD_R (forgiving)
  HELI_THRUST: 42,      // helicopter: upward accel while held
  HELI_MAX_RISE: 11,    // helicopter: max climb speed
};

// ---------- day/night cycle ----------
// every phase lasts exactly 10 points, then the cycle repeats:
// day 0-9, dusk 10-19, midnight 20-29, dawn 30-39, morning 40-49, loops at 50
export const PHASE_NAMES = ['day', 'dusk', 'midnight', 'dawn', 'morning'];
export const PHASES = [
  { skyTop: 0x5ecbe0, skyBot: 0xe8f9d9, tint: 0xffffff, beam: 0,   star: 0,    moon: 0 },    // day
  { skyTop: 0x2e2350, skyBot: 0xff9558, tint: 0xffc9a0, beam: 0.4, star: 0.25, moon: 0.35 }, // dusk
  { skyTop: 0x02030a, skyBot: 0x0b1020, tint: 0x6a7ab0, beam: 1,   star: 1,    moon: 1 },    // midnight — pitch black, full stars
  { skyTop: 0x101c40, skyBot: 0x2a4478, tint: 0x8fa0c8, beam: 0.5, star: 0.35, moon: 0.45 }, // dawn — blue hour
  { skyTop: 0x7ec8e0, skyBot: 0xffe9c4, tint: 0xfff2dd, beam: 0.2, star: 0,    moon: 0.15 }, // morning — sunrise
];

export const STATE = { MENU: 0, PLAY: 1, DEAD: 2, SELECT: 3 };

// playable characters — index 0 ('bird') is the primary/default option
export const CHARACTERS = ['bird', 'helicopter'];

export function phaseForScore(score) {
  return Math.floor(score / 10) % PHASES.length;
}

// ---------- tiny color helpers (plain {r,g,b} 0..1, renderer-agnostic) ----------
export function hexToRgb(hex) {
  return {
    r: ((hex >> 16) & 255) / 255,
    g: ((hex >> 8) & 255) / 255,
    b: (hex & 255) / 255,
  };
}

function lerpRgb(out, a, b, t) {
  out.r += (b.r - out.r) * t;
  out.g += (b.g - out.g) * t;
  out.b += (b.b - out.b) * t;
  return out;
}

// deterministic PRNG (mulberry32) so tests can be reproducible
export function makeRandom(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ============================================================
export class GameCore {
  /**
   * @param {object} [opts]
   * @param {number} [opts.viewW=13.33] horizontal playfield width (world units)
   * @param {() => number} [opts.random=Math.random] RNG source
   */
  constructor({ viewW = 13.33, random = Math.random } = {}) {
    this.random = random;
    this._viewW = viewW;

    // state machine
    this.state = STATE.MENU;
    this.score = 0;
    this.phaseIdx = 0;

    // character + controls
    this.character = 'bird'; // 'bird' | 'helicopter'
    this.thrusting = false;  // helicopter: holding to climb

    // bird
    this.birdY = 0.4;
    this.vel = 0;
    this.birdRot = 0;
    this.wingT = 0;
    this.menuT = 0;
    this.birdLight = 0; // 0-1 flashlight illumination on the bird

    // world
    this.speed = TUNING.BASE_SPEED;
    this.distSincePipe = 0;
    this.scrollX = 0;   // cumulative world scroll (for ground/parallax)
    this.dx = 0;        // this frame's world scroll
    this.pipes = [];

    // death
    this.deadTimer = 0;
    this.landed = false;
    this.shake = 0;

    // phase interpolation (renderer reads these)
    this.cur = {
      skyTop: hexToRgb(PHASES[0].skyTop),
      skyBot: hexToRgb(PHASES[0].skyBot),
      tint: hexToRgb(PHASES[0].tint),
      beam: PHASES[0].beam,
      star: PHASES[0].star,
      moon: PHASES[0].moon,
    };
    this.elapsed = 0;

    // one-shot event callbacks (renderer uses them for SFX / DOM effects)
    this.onFlap = null;
    this.onScore = null;
    this.onDie = null;
    this.onLand = null;
  }

  // ---------- geometry ----------
  setViewW(w) { this._viewW = w; }
  get viewW() { return this._viewW; }

  get birdX() {
    const viewW = this._viewW;
    return viewW * TUNING.BIRD_X_FRAC * 0.5 + (viewW < 8 ? 0 : -viewW * 0.08);
  }

  currentSpeed() {
    return Math.min(TUNING.MAX_SPEED, TUNING.BASE_SPEED + this.score * TUNING.SPEED_RAMP);
  }

  // ---------- lifecycle ----------
  goSelect() {
    if (this.state !== STATE.MENU && this.state !== STATE.DEAD) return;
    this.state = STATE.SELECT;
  }

  start() {
    this.reset();
    this.state = STATE.PLAY;
    if (this.character === 'bird') this.flap(); // initial pop (bird only)
  }

  startWithCharacter(name) {
    if (CHARACTERS.includes(name)) this.character = name;
    this.start();
  }

  // in-game press: the bird flaps (impulse), the helicopter starts thrusting
  press() {
    if (this.state !== STATE.PLAY) return;
    if (this.character === 'helicopter') this.thrusting = true;
    else this.flap();
  }

  // in-game release: the helicopter stops thrusting (the bird ignores it)
  release() {
    if (this.state !== STATE.PLAY) return;
    if (this.character === 'helicopter') this.thrusting = false;
  }

  reset() {
    this.score = 0;
    this.vel = 0;
    this.birdY = 0.4;
    this.birdRot = 0;
    this.speed = TUNING.BASE_SPEED;
    this.distSincePipe = 0;
    this.deadTimer = 0;
    this.landed = false;
    this.thrusting = false;
    this.shake = 0;
    this.birdLight = 0;
    this.phaseIdx = 0; // back to day (colors ease over smoothly)
    this.pipes.length = 0;
  }

  flap() {
    if (this.state !== STATE.PLAY) return;
    this.vel = TUNING.FLAP_VELOCITY;
    this.wingT = 1;
    if (this.onFlap) this.onFlap();
  }

  die() {
    if (this.state !== STATE.PLAY) return;
    this.state = STATE.DEAD;
    this.deadTimer = 0;
    this.landed = false;
    this.shake = 1;
    if (this.onDie) this.onDie(this.score);
  }

  addScore() {
    this.score++;
    if (this.onScore) this.onScore(this.score);
    // day (0-9) -> dusk (10-19) -> night (20-29) -> morning (30-39) -> loops
    this.phaseIdx = phaseForScore(this.score);
  }

  // ---------- obstacle generation ----------
  spawnPipe(x) {
    const T = TUNING;
    const random = this.random;

    // obstacle pattern: classic pair, or occasionally staggered (single side).
    // First few pipes are always pairs so the player eases in.
    const r = random();
    const mode = this.score < 4 || r < 0.5 ? 'pair' : (r < 0.75 ? 'bottom' : 'top');

    let botTop = null; // top of a ground-anchored pillar (null = none)
    let topBot = null; // bottom of a ceiling-anchored stalactite (null = none)
    let gapBot = 0, gapTop = 0;

    if (mode === 'pair') {
      const gap = Math.max(T.MIN_GAP, T.BASE_GAP - this.score * T.GAP_SHRINK);
      const margin = 0.7;
      const lo = T.GROUND_Y + gap / 2 + margin;
      const hi = T.CEIL_Y - gap / 2 - margin;
      const center = lo + random() * Math.max(0.001, hi - lo);
      gapBot = center - gap / 2;
      gapTop = center + gap / 2;
      botTop = gapBot;
      topBot = gapTop;
    } else if (mode === 'bottom') {
      // pillar rooted in the ground — can grow tall, squeezing the corridor
      // near the ceiling (but never below SOLO_MIN_OPEN of headroom)
      const lowTop = T.GROUND_Y + 1.4;
      const highTop = T.CEIL_Y - T.BIRD_R - 0.45 - T.SOLO_MIN_OPEN;
      botTop = lowTop + random() * (highTop - lowTop);
      gapBot = botTop;
      gapTop = botTop + T.SINGLE_BEAM_LEN;
    } else {
      // stalactite rooted in the sky — can hang low, squeezing the corridor
      // near the ground (but never below SOLO_MIN_OPEN of footroom)
      const highBot = T.CEIL_Y - 1.4;
      const lowBot = T.GROUND_Y + T.BIRD_R + 0.45 + T.SOLO_MIN_OPEN;
      topBot = lowBot + random() * (highBot - lowBot);
      gapTop = topBot;
      gapBot = topBot - T.SINGLE_BEAM_LEN;
    }

    // flashlight beams from the open ends
    const gapSpan = gapTop - gapBot;
    const beamLen = mode === 'pair' ? Math.max(0.4, gapSpan * 0.52) : T.SINGLE_BEAM_LEN;

    const pipe = {
      x,
      mode,
      botTop,
      topBot,
      beamUp: botTop !== null ? { y0: botTop, len: beamLen } : null,
      beamDown: topBot !== null ? { y0: topBot, len: beamLen } : null,
      scored: false,
      // solid vertical spans for circle-vs-rect collision
      spans: [],
    };
    if (botTop !== null) pipe.spans.push({ yMin: T.GROUND_Y - 3, yMax: botTop });
    if (topBot !== null) pipe.spans.push({ yMin: topBot, yMax: T.CEIL_Y + 2 });

    this.pipes.push(pipe);
    return pipe;
  }

  // ---------- collision (circle vs rectangle, per solid span) ----------
  collides(birdX, birdY) {
    const T = TUNING;
    const rEff = T.BIRD_R * T.HITBOX;
    for (const p of this.pipes) {
      const cx = Math.max(p.x - T.PIPE_W / 2, Math.min(birdX, p.x + T.PIPE_W / 2));
      const ddx = birdX - cx;
      for (const s of p.spans) {
        const cy = Math.max(s.yMin, Math.min(birdY, s.yMax));
        const ddy = birdY - cy;
        if (ddx * ddx + ddy * ddy < rEff * rEff) return true;
      }
    }
    return false;
  }

  // ---------- flashlight illumination ----------
  computeBirdLight() {
    const T = TUNING;
    let lit = 0;
    if (this.cur.beam > 0.05) {
      const bx = this.birdX;
      for (const p of this.pipes) {
        const dxp = Math.abs(p.x - bx);
        if (dxp > T.PIPE_W * 1.2) continue;
        const beams = [[p.beamUp, true], [p.beamDown, false]];
        for (const [b, up] of beams) {
          if (!b) continue;
          const tt = up ? (this.birdY - b.y0) / b.len : (b.y0 - this.birdY) / b.len;
          if (tt < 0 || tt > 1) continue;
          const half = T.PIPE_W * (0.45 + 0.55 * tt); // cone widens with distance
          if (dxp < half) lit = Math.max(lit, 1 - tt * 0.5);
        }
      }
    }
    lit *= Math.min(1, this.cur.beam * 2); // no light without visible beams
    return lit;
  }

  // ---------- day/night phase interpolation ----------
  updatePhase(dt) {
    const P = PHASES[this.phaseIdx];
    const k = 1 - Math.exp(-dt * 1.3); // smooth exponential approach
    const c = this.cur;
    lerpRgb(c.skyTop, c.skyTop, hexToRgb(P.skyTop), k);
    lerpRgb(c.skyBot, c.skyBot, hexToRgb(P.skyBot), k);
    lerpRgb(c.tint, c.tint, hexToRgb(P.tint), k);
    c.beam += (P.beam - c.beam) * k;
    c.star += (P.star - c.star) * k;
    c.moon += (P.moon - c.moon) * k;
  }

  // ---------- main update ----------
  update(dt) {
    const T = TUNING;
    this.elapsed += dt;
    this.updatePhase(dt);

    const bx = this.birdX;

    // ----- menu / character-select: idle bob -----
    if (this.state === STATE.MENU || this.state === STATE.SELECT) {
      this.menuT += dt;
      this.birdY = 0.4 + Math.sin(this.menuT * 3) * 0.25;
      this.birdRot = Math.sin(this.menuT * 3) * 0.12;
      this.wingT = Math.max(0, this.wingT - dt * 3);
      this.dx = 0;
      return;
    }

    this.speed = this.currentSpeed();
    let dx = this.speed * dt;
    // once the dead bird has hit the ground, the whole world freezes
    if (this.state === STATE.DEAD && this.landed) dx = 0;
    this.dx = dx;

    // ----- pipes -----
    if (this.state === STATE.PLAY) {
      this.distSincePipe += dx;
      if (this.distSincePipe >= T.PIPE_SPACING) {
        this.distSincePipe -= T.PIPE_SPACING;
        this.spawnPipe(this._viewW / 2 + T.PIPE_W);
      }
    }
    for (let i = this.pipes.length - 1; i >= 0; i--) {
      const p = this.pipes[i];
      p.x -= dx;
      if (p.x < -this._viewW / 2 - T.PIPE_W * 2) { this.pipes.splice(i, 1); continue; }
      if (this.state === STATE.PLAY && !p.scored && p.x + T.PIPE_W / 2 < bx - T.BIRD_R) {
        p.scored = true;
        this.addScore();
      }
    }

    // ----- character physics -----
    if (this.state === STATE.PLAY) {
      if (this.character === 'helicopter') {
        // hold to climb, release to sink
        const accel = this.thrusting ? T.HELI_THRUST : T.GRAVITY;
        this.vel = Math.min(T.HELI_MAX_RISE, Math.max(T.MAX_FALL, this.vel + accel * dt));
      } else {
        this.vel = Math.max(T.MAX_FALL, this.vel + T.GRAVITY * dt);
      }
      this.birdY += this.vel * dt;

      // ceiling clamp (classic behaviour: bonk, don't die)
      const topLimit = T.CEIL_Y - T.BIRD_R;
      if (this.birdY > topLimit) { this.birdY = topLimit; this.vel = Math.min(this.vel, 0); }

      // tilt (bird pitches with speed; helicopter stays mostly level)
      const targetRot = this.character === 'helicopter'
        ? (this.thrusting ? 0.1 : Math.max(-0.25, this.vel * 0.015))
        : (this.vel > 0 ? 0.45 : Math.max(-1.15, (this.vel / T.MAX_FALL) * 1.15));
      this.birdRot += (targetRot - this.birdRot) * Math.min(1, dt * 10);

      // collision
      if (this.birdY - T.BIRD_R <= T.GROUND_Y) {
        this.birdY = T.GROUND_Y + T.BIRD_R;
        this.die();
      } else if (this.collides(bx, this.birdY)) {
        this.die();
      }
    } else if (this.state === STATE.DEAD) {
      this.deadTimer += dt;
      if (!this.landed) {
        this.vel = Math.max(T.MAX_FALL, this.vel + T.GRAVITY * dt);
        this.birdY += this.vel * dt;
        this.birdRot = Math.max(this.birdRot - dt * 7, -Math.PI / 2);
        if (this.birdY - T.BIRD_R <= T.GROUND_Y) {
          this.birdY = T.GROUND_Y + T.BIRD_R;
          this.landed = true;
          if (this.onLand) this.onLand();
        }
      } else {
        // settle: the bird flips upside down; the helicopter noses over
        const settle = this.character === 'helicopter' ? -Math.PI / 2 : -Math.PI;
        this.birdRot += (settle - this.birdRot) * Math.min(1, dt * 12);
      }
    }

    // ----- flashlight beams light up the bird as it passes through -----
    const lit = this.computeBirdLight();
    this.birdLight += (lit - this.birdLight) * Math.min(1, dt * 10);

    // ----- wing animation -----
    this.wingT = Math.max(0, this.wingT - dt * 2.2);

    // ----- world scroll -----
    this.scrollX += dx;

    // ----- screen shake decay -----
    if (this.shake > 0) this.shake = Math.max(0, this.shake - dt * 3);
  }
}
