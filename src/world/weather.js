/**
 * Wind model, sandstorm scheduling and the storm's own visuals.
 *
 * - `ctx.world.wind.dir` (unit Vector2 in the xz plane, the way the wind blows) wanders a few
 *   degrees around the prevailing wind; `ctx.world.wind.strength` (0..1) breathes and gusts,
 *   rises continuously before and during a storm, and is critically damped (about 2 s) so it
 *   never steps.
 * - `ctx.world.storm` (0..1) is the storm envelope from the pure scheduler
 *   (`createStormSchedule`): sky, fog, post grade, sand and audio already read it, so the
 *   visibility drop and the warm monochrome grade follow from this one value.
 * - `ctx.world.stormWarning` (0..1) rises during the 20 s before a storm; the wind rises with it.
 * - The front (a haboob 620 m tall, tens of kilometres wide) is on the upwind horizon from 90 s
 *   before the ramp and rolls in at 28 m/s on every tier (`./weatherLook/`, storm-realism spec).
 * - `ctx.world.stormFog = { density, color }` (spec 7.2): this frame's fog after the storm terms
 *   (warning haze +15%, then the colour and gusting density under the dust canopy).
 *   `lateUpdate()` applies it to the shared height fog after the sky has set its own values;
 *   the ambient system calls it.
 * - `ctx.world.windPush` (Vector2, m/s) is the storm's push on a walking player. It is applied
 *   here to `state.player.position` in mode `foot` (displacement, never velocity), with shelter
 *   in the lee of rock.
 * - `ctx.world.wind.gust`, `ctx.world.stormLook`, `ctx.world.sandDrift`: see `./weatherLook/`.
 *
 * Events: `storm:start` when the ramp begins, `storm:front` when the front's nose passes the
 * player, `storm:end` when the value returns to 0. `debug:storm` (or `debug.storm()`) starts one
 * at once; `debug.front(m)`, `debug.gust(v)`, `debug.stormAt(t)` and `debug.weatherLook(name, on)`
 * hold a frame.
 * @module world/weather
 */
import * as THREE from 'three';
import { createNoise } from '../core/noise.js';
import { mulberry32 } from '../core/rng.js';
import { PREVAILING_WIND } from './heightfield.js';
import { fogUniforms } from './sky.js';
import { refreshDustLighting, advanceDustFlow } from '../fx/ambient.js';
import { createWeatherLook } from './weatherLook/index.js';
import { setGustHold } from './weatherLook/dustKit.js';

const BASE_ANGLE = Math.atan2(PREVAILING_WIND.z, PREVAILING_WIND.x);

/** Storm timing (seconds). */
export const STORM_TIMING = Object.freeze({
  FIRST_MIN: 480,
  FIRST_SPAN: 120,
  GAP_MIN: 360,
  GAP_SPAN: 240,
  DURATION_MIN: 60,
  DURATION_SPAN: 30,
  RAMP_IN: 12,
  RAMP_OUT: 15,
  WARNING: 20,
  AFTER_COMPLETE: 180,
});

/**
 * Storm front speed (m/s, 100 km/h), when it reaches the player (seconds after the ramp begins)
 * and how long before the ramp it is already on the horizon (seconds).
 */
export const WALL_SPEED = 28;
const WALL_ARRIVAL = 7;
export const APPROACH = 90;

/** Modes in which the storm clock runs. */
const PLAYING = new Set(['foot', 'mounting', 'riding']);

/**
 * Quintic smootherstep on 0..1.
 * @param {number} x
 * @returns {number}
 */
export function smootherstep(x) {
  const t = x <= 0 ? 0 : x >= 1 ? 1 : x;
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/**
 * Storm envelope for a storm of `duration` seconds at `t` seconds after its ramp began:
 * 12 s smootherstep in, hold, 15 s smootherstep out.
 * @param {number} t
 * @param {number} duration
 * @returns {number} 0..1
 */
export function stormEnvelope(t, duration) {
  if (t <= 0 || t >= duration) return 0;
  const up = smootherstep(t / STORM_TIMING.RAMP_IN);
  const down = smootherstep((duration - t) / STORM_TIMING.RAMP_OUT);
  return Math.min(up, down);
}

/**
 * @typedef {Object} StormSchedule
 * @property {(dt: number, playing: boolean) => ('start'|'end'|null)} update
 *   advance the clock; returns the event to emit this step, if any
 * @property {number} storm      envelope 0..1
 * @property {number} warning    0..1 during the warning before a ramp, 1 while the storm lasts
 * @property {number} windBoost  0..1, continuous: how far the storm lifts the wind toward full
 *   strength (eases in with the warning, holds, eases out with the ramp-out)
 * @property {'calm'|'warning'|'storm'} phase
 * @property {number} countdown  seconds until the next ramp begins (calm and warning)
 * @property {number} stormTime  seconds since the current ramp began (storm)
 * @property {number} duration   duration of the current or next storm, seconds
 * @property {(duration?: number, warning?: number) => void} trigger
 *   start a storm after `warning` seconds (0 = now); ignored while one is running
 * @property {(seconds: number) => void} hold  no storm may start for `seconds` (a warning
 *   already in progress is left to run)
 * @property {() => boolean} calm  end any storm or warning at once and restart the gap;
 *   returns true if a storm was running (the caller emits `storm:end`)
 */

/**
 * Pure storm scheduler. First storm no earlier than 480 s of play, then one every 360-600 s
 * after the previous ends, each lasting 60-90 s. The clock only runs while `playing`.
 * @param {() => number} rng uniform [0, 1)
 * @returns {StormSchedule}
 */
export function createStormSchedule(rng) {
  const T = STORM_TIMING;
  let warnLen = T.WARNING;
  let holdLeft = 0;
  let boostAtStart = 0;

  function stormBoost() {
    const up = Math.max(boostAtStart, smootherstep(s.stormTime / T.RAMP_IN));
    const down = smootherstep((s.duration - s.stormTime) / T.RAMP_OUT);
    return Math.min(up, down);
  }

  /** @type {StormSchedule} */
  const s = {
    storm: 0,
    warning: 0,
    windBoost: 0,
    phase: 'calm',
    countdown: T.FIRST_MIN + T.FIRST_SPAN * rng(),
    stormTime: 0,
    duration: T.DURATION_MIN + T.DURATION_SPAN * rng(),
    update(dt, playing) {
      if (!playing || dt <= 0) return null;
      if (s.phase === 'storm') {
        s.stormTime += dt;
        if (s.stormTime >= s.duration) {
          s.phase = 'calm';
          s.storm = 0;
          s.warning = 0;
          s.windBoost = 0;
          s.stormTime = 0;
          s.countdown = T.GAP_MIN + T.GAP_SPAN * rng();
          s.duration = T.DURATION_MIN + T.DURATION_SPAN * rng();
          warnLen = T.WARNING;
          return 'end';
        }
        s.storm = stormEnvelope(s.stormTime, s.duration);
        s.warning = 1;
        s.windBoost = stormBoost();
        return null;
      }
      if (holdLeft > 0) {
        holdLeft = Math.max(0, holdLeft - dt);
        // A warning already under way runs on: pulling it back would snap the wind and the wall.
        if (s.phase === 'calm') s.countdown = Math.max(s.countdown, holdLeft + warnLen);
      }
      s.countdown -= dt;
      if (s.countdown <= 0) {
        boostAtStart = s.windBoost;
        s.phase = 'storm';
        s.stormTime = Math.min(-s.countdown, dt);
        s.countdown = 0;
        s.storm = stormEnvelope(s.stormTime, s.duration);
        s.warning = 1;
        s.windBoost = stormBoost();
        return 'start';
      }
      if (s.countdown <= warnLen) {
        s.phase = 'warning';
        s.warning = 1 - s.countdown / warnLen;
      } else {
        s.phase = 'calm';
        s.warning = 0;
      }
      s.windBoost = smootherstep(s.warning);
      return null;
    },
    trigger(duration = 75, warning = 0) {
      if (s.phase === 'storm') return;
      holdLeft = 0;
      s.duration = Math.max(T.RAMP_IN + T.RAMP_OUT, duration);
      warnLen = warning > 0 ? warning : T.WARNING;
      s.countdown = warning > 0 ? warning : 1e-6;
    },
    hold(seconds) {
      holdLeft = Math.max(holdLeft, seconds);
    },
    calm() {
      const was = s.phase === 'storm';
      s.phase = 'calm';
      s.storm = 0;
      s.warning = 0;
      s.windBoost = 0;
      s.stormTime = 0;
      s.countdown = T.GAP_MIN + T.GAP_SPAN * rng();
      warnLen = T.WARNING;
      return was;
    },
  };
  return s;
}

/**
 * Critically damped follow of `state.x` toward `target` (no overshoot; settles in about
 * `4 / omega` seconds). Pure; used to keep the wind strength from ever stepping.
 * @param {{x: number, v: number}} state mutated
 * @param {number} target
 * @param {number} dt
 * @param {number} [omega=2.2]
 * @returns {number} the new value
 */
export function dampToward(state, target, dt, omega = 2.2) {
  const a = omega * omega * (target - state.x) - 2 * omega * state.v;
  state.v += a * dt;
  state.x += state.v * dt;
  return state.x;
}

/**
 * Distance (m) of the storm front upwind of the player, or a negative number once it has
 * passed. Finite from `APPROACH` seconds before the ramp (the front is on the horizon long
 * before the warning sounds), decreasing continuously at `WALL_SPEED`.
 * @param {StormSchedule} s
 * @returns {number}
 */
export function wallDistance(s) {
  if (s.phase === 'storm') return WALL_SPEED * (WALL_ARRIVAL - s.stormTime);
  if (s.phase === 'warning' || s.countdown <= APPROACH) return WALL_SPEED * (s.countdown + WALL_ARRIVAL);
  return Infinity;
}

/**
 * Storm push on a walking player (m/s along the wind): `1.6 * storm * gust * shelter`.
 * @param {number} storm 0..1
 * @param {number} gust  around 1
 * @param {boolean} sheltered rock at least 1.5 m higher lies 6 m upwind
 * @returns {number}
 */
export function pushSpeed(storm, gust, sheltered) {
  return 1.6 * storm * gust * (sheltered ? 0.2 : 1);
}

/**
 * Storm fog density multiplier for the shared height fog (spec 7.1/7.2): +15% haze through the
 * warning, the dust carried ahead of an arriving wall, and gusts that breathe visibility.
 * @param {{storm: number, warning: number, wallDist: number, gust: number}} s gust in -1..1
 * @returns {{mul: number, add: number}} density' = (density * mul + add)
 */
export function stormFogTerms({ storm, warning, wallDist, gust }) {
  const warn = 1 + 0.15 * warning * (1 - storm);
  const front = Number.isFinite(wallDist) ? smootherstep((350 - wallDist) / 450) * (1 - storm) : 0;
  const pulse = 1 + storm * 0.42 * gust;
  return { mul: warn * pulse, add: 0.02 * front * pulse };
}

/**
 * Lay out the wall's lobes in front-local coordinates: `u` along the front (m), `d` upwind of
 * the front line (m), `y` above the ground (m), diameter, shade and height fraction. Rows: a
 * rolling foot of smaller puffs, two body rows, and a crown whose height wanders along the front.
 * @param {() => number} rand
 * @returns {{u: number, d: number, y: number, size: number, seed: number, shade: number, hgt: number}[]}
 */
export function buildWallLobes(rand) {
  const HALF = 1300;
  const lobes = [];
  const crown = (u) => 390 + 95 * Math.sin(u * 0.0029 + 1.3) + 60 * Math.sin(u * 0.0081 + 0.4) + 35 * Math.sin(u * 0.019 + 2.2);
  const row = (count, fn) => {
    for (let i = 0; i < count; i++) {
      const u = -HALF + ((i + 0.15 + 0.7 * rand()) / count) * 2 * HALF;
      lobes.push({ u, seed: rand() * 40, ...fn(u) });
    }
  };
  // Ground skirt: wide, low, half-buried billows on the front line, so the base of the wall
  // hugs the dunes instead of ending in a flat line at the horizon.
  row(30, () => {
    const size = 120 + 70 * rand();
    return { size, y: -size * 0.18, d: 8 * rand(), shade: 0.42, hgt: 0.0 };
  });
  // Rolling foot: dense puffs half buried in the dunes.
  row(52, () => {
    const size = 60 + 55 * rand();
    return { size, y: size * 0.08, d: 5 + 35 * rand(), shade: 0.5, hgt: 0.0 };
  });
  row(42, () => {
    const size = 130 + 90 * rand();
    return { size, y: 60 + 100 * rand(), d: 30 + 90 * rand(), shade: 0.62, hgt: 0.25 };
  });
  row(38, (u) => {
    const size = 150 + 90 * rand();
    return { size, y: Math.min(crown(u) - 120, 170 + 110 * rand()), d: 100 + 120 * rand(), shade: 0.8, hgt: 0.55 };
  });
  row(40, (u) => {
    const size = 120 + 120 * rand();
    return { size, y: crown(u) - size * 0.3 + 20 * rand(), d: 160 + 180 * rand(), shade: 1.0, hgt: 0.9 };
  });
  // Small sub-lobes along the crown: the crisp, sunlit cauliflower edge.
  row(34, (u) => {
    const size = 45 + 50 * rand();
    // Sunk into the crown so they read as relief on the mass, not puffs floating above it.
    return { size, y: crown(u) - size * 0.3 + 15 * rand(), d: 190 + 150 * rand(), shade: 1.0, hgt: 1.0 };
  });
  return lobes;
}

/**
 * Weather system: wind, storm scheduling, storm push and the storm look (`./weatherLook/`).
 * @param {import('../main.js').Ctx} ctx
 */
export function createWeatherSystem(ctx) {
  const { scene, events, world } = ctx;
  const noise = createNoise(0x3a1d);
  const wind = world.wind;
  const schedule = createStormSchedule(mulberry32((world.seed ^ 0x51f0a7) >>> 0));
  world.storm = 0;
  world.stormWarning = 0;
  world.windPush = new THREE.Vector2();
  world.stormFog = { density: 0, color: new THREE.Color() };

  const offComplete = events.on('game:complete', () => schedule.hold(STORM_TIMING.AFTER_COMPLETE));
  const offDebug = events.on('debug:storm', () => schedule.trigger());

  const push = world.windPush;
  /** @type {number|null} debug wind hold (0..1), or null for the natural wind */
  let windHold = null;
  /** @type {number|null} debug front-distance hold (m), or null */
  let frontHold = null;
  /** Debug: the storm clock is frozen (set by `debug.stormAt`, released by `debug.calm`). */
  let clockHold = false;
  const windState = { x: wind.strength || 0.4, v: 0 };
  let windSnap = true;

  const look = createWeatherLook(ctx, {
    schedule,
    frontDistance: () => (frontHold !== null ? frontHold : wallDistance(schedule)),
    // The front is drawn out to (and past) the far plane, so it starts at the same distance on
    // every tier: the clock and the wall begin together.
    approachMax: () => WALL_SPEED * (APPROACH + WALL_ARRIVAL),
  });

  if (ctx.debug) {
    /**
     * Hold the calm-weather wind strength (0..1) for screenshots; null releases it.
     * @param {number|null} strength
     */
    ctx.debug.wind = (strength) => {
      windHold = strength;
      windSnap = true;
    };
    /** End any storm or warning at once. */
    ctx.debug.calm = () => {
      frontHold = null;
      clockHold = false;
      if (schedule.calm()) events.emit('storm:end');
      look.reset();
    };
    /**
     * Hold the storm front at a distance (m upwind of the player), or null to release.
     * @param {number|null} distance
     */
    ctx.debug.front = (distance) => {
      frontHold = distance === null || distance === undefined ? null : Number(distance);
    };
    /**
     * Put the storm clock at `t` seconds after the ramp began (negative: the front is still
     * on its way, `28 * (7 - t)` m upwind) in a storm of `duration` seconds, and freeze it
     * there, so a capture shows the same moment however long the page takes to settle.
     * `null` releases the clock; `debug.calm()` ends the storm.
     * @param {number|null} t
     * @param {number} [duration=75]
     */
    ctx.debug.stormAt = (t, duration = 75) => {
      if (t === null || t === undefined) {
        clockHold = false;
        return;
      }
      frontHold = null;
      if (schedule.calm()) events.emit('storm:end');
      // Before the ramp: the natural countdown (the warning is its last 20 s). After it: run
      // the scheduler forward from the start of the ramp.
      const lead = Math.max(0, -t);
      schedule.trigger(duration, STORM_TIMING.WARNING);
      schedule.countdown = lead > 0 ? lead : 1e-3;
      schedule.update(lead > 0 ? 1e-4 : 5e-4, true);
      if (lead <= 0) {
        const run = t + 1e-3;
        const steps = Math.max(1, Math.ceil(run / 0.05));
        for (let i = 0; i < steps; i++) if (schedule.update(run / steps, true) === 'start') events.emit('storm:start');
      }
      clockHold = true;
    };
    /**
     * Hold the gust field (0..1) everywhere, or null to release.
     * @param {number|null} value
     */
    ctx.debug.gust = (value) => {
      setGustHold(value === null || value === undefined ? -1 : Math.max(0, Math.min(1, Number(value))));
    };
    /**
     * Toggle one storm-look item for A/B captures (`front`, `sky`, `light`, `fog`, `air`,
     * `sheet`, `grains`, `plumes`, `grit`).
     * @param {string} name
     * @param {boolean} on
     */
    ctx.debug.weatherLook = (name, on) => look.toggle(name, on);
  }

  /** Push the walking player downwind (displacement only), sheltered in the lee of rock. */
  function pushPlayer(dt, t, storm) {
    push.set(0, 0);
    if (storm <= 0) return;
    const p = ctx.state.player.position;
    const ux = p.x - wind.dir.x * 6;
    const uz = p.z - wind.dir.y * 6;
    const sheltered = world.surfaceAt(ux, uz) === 'rock' && world.heightAt(ux, uz) >= p.y + 1.5;
    // The visible gust band at the player drives the push (one gust field for everything).
    const gust = 0.6 + 0.8 * (wind.gust ?? 0.5) + 0.15 * noise.simplex(t * 2.3, 4.4);
    const v = pushSpeed(storm, gust, sheltered);
    push.set(wind.dir.x * v, wind.dir.y * v);
    if (ctx.state.mode === 'foot') {
      p.x += push.x * dt;
      p.z += push.y * dt;
    }
  }

  const fogTerms = { storm: 0, warning: 0, wallDist: Infinity, gust: 0 };
  const sharedFog = fogUniforms().swFogParams.value;
  const fogShared = { fogColor: new THREE.Color(), sunColor: fogUniforms().swFogSunColor.value, glow: fogUniforms().swFogGlow.value };

  return {
    /** Read-only view of the scheduler (phase, countdown, storm, warning, windBoost). */
    schedule,
    /** Storm push on the player, m/s (same object as `ctx.world.windPush`). */
    push,
    /** The storm look (front, canopy, air, sheet, grains, plumes). */
    look,
    /** Start a storm now (PLAN 6.4 contract name). */
    startStorm() {
      schedule.trigger();
    },
    /**
     * Start a storm.
     * @param {number} [duration=75] seconds from ramp start to end
     * @param {number} [warning=0] seconds of warning (wind rises, the front rolls in) first
     */
    triggerStorm(duration = 75, warning = 0) {
      schedule.trigger(duration, warning);
    },
    /**
     * After the sky has lit the frame: the key goes out under the dust canopy (the sky owns the
     * lights and rewrites them every frame, so this runs after it).
     */
    afterSky() {
      look.afterSky();
    },
    /** @param {number} dt @param {number} t */
    update(dt, t) {
      const ev = clockHold ? null : schedule.update(dt, PLAYING.has(ctx.state.mode));
      if (ev === 'start') events.emit('storm:start');
      else if (ev === 'end') events.emit('storm:end');
      const storm = schedule.storm;
      const warning = schedule.warning;
      world.storm = storm;
      world.stormWarning = warning;

      // Wind: wanders around the prevailing direction; breathes and gusts; rises before a storm.
      const ang = BASE_ANGLE + 0.18 * noise.simplex(t * 0.004, 1.3) + 0.05 * noise.simplex(t * 0.05, 7.1);
      wind.dir.set(Math.cos(ang), Math.sin(ang));
      const breath = 0.42 + 0.2 * noise.simplex(t * 0.012, 3.7);
      const gust = Math.max(0, noise.simplex(t * 0.18, 9.2)) * 0.35 + Math.max(0, noise.simplex(t * 0.7, 2.1)) * 0.1;
      const calm = Math.min(1, Math.max(0, windHold === null ? breath + gust : windHold + 0.6 * gust - 0.1));
      const target = Math.min(1, calm + (1 - calm) * schedule.windBoost);
      if (windSnap) {
        windState.x = target;
        windState.v = 0;
        windSnap = false;
      }
      wind.strength = Math.min(1, Math.max(0, dampToward(windState, target, Math.min(dt, 0.05))));
      // Still advanced for the ambient system's own dust (streamers, wisps, motes).
      advanceDustFlow(dt, wind);

      look.update(dt, t);
      pushPlayer(dt, t, storm);
      refreshDustLighting(ctx, t);
    },
    /**
     * Storm atmosphere, after the sky has written this frame's fog: warning haze, then the
     * colour and the gusting density under the dust canopy. Publishes `ctx.world.stormFog`.
     * Called once per frame by the ambient system, which runs after the world composite.
     * @param {number} dt
     * @param {number} t
     */
    lateUpdate(dt, t) {
      void dt;
      void t;
      fogTerms.storm = schedule.storm;
      fogTerms.warning = schedule.warning;
      // No long pre-haze ahead of the front and no global pulse: the gust field breathes the
      // visibility under the canopy instead (weatherLook.lateUpdate).
      const { mul, add } = stormFogTerms(fogTerms);
      sharedFog.x = sharedFog.x * mul + add;
      const fc = scene.fog ? scene.fog.color : world.fogColor;
      fogShared.fogColor.copy(fc);
      look.lateUpdate(sharedFog, fogShared);
      fc.copy(fogShared.fogColor);
      if (world.fogColor && world.fogColor !== fc) world.fogColor.copy(fogShared.fogColor);
      if (scene.fog && 'density' in scene.fog) scene.fog.density = sharedFog.x;
      world.stormFog.density = sharedFog.x;
      world.stormFog.color.copy(fc);
    },
    dispose() {
      offComplete();
      offDebug();
      look.dispose();
    },
  };
}
