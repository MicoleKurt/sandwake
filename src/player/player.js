/**
 * On-foot controller (PLAN 3.3). Active only in mode 'foot'.
 *
 * WASD relative to the camera at three paces (v2-play 3.1): a jog by default, a walk with C or
 * a small stick, a run with Shift on stamina (drains 7/s, regenerates 15/s, locks out at 0
 * until 25), Space jump (a short crouch, then the take-off), gravity, ground follow via heightAt (the feet sink
 * a little into deep sand), 15% slower on sand, uphill slows, slides down slopes steeper
 * than 38 degrees, wades in the oasis. Writes `ctx.state.player` and emits
 * `player:step {surface, sprint, side, x, z, speed, weight, drag}` once per foot strike of the Caller's
 * gait (docs/specs/v2-motion.md 9.1), `player:jump`, `player:land {speed}` (`region:enter`
 * is emitted by game/objectives.js). Ground acceleration is rate-limited (6 m/s^2 speeding
 * up, 8 braking or reversing, 14 to plant for a call) and the facing turns at most 5 rad/s
 * standing, 2.5 at a run, so starts, stops and turns carry weight.
 * Also owns the Caller figure from riderMesh.js and keeps it on the player; while mounting,
 * riding or dismounting the figure follows `ctx.state.player` (written by ride.js) and takes
 * its orientation from `ctx.state.ride.quat`. On foot the player is pushed out of the
 * Waker body (spec wp1-waker 8.3) and picks up the velocity of the node it touched.
 * @module player/player
 */
import * as THREE from 'three';
import { WATER_LEVEL } from '../world/heightfield.js';
import { createRiderMesh } from './riderMesh.js';
import { WORM } from '../worm/wormSim.js';
import { BRAKE, SAND_SINK } from './body/gait.js';

/**
 * Paces on firm ground, m/s (sand 0.85: 1.57, 3.49 and 6.97). No input holds a speed between
 * the walk and the slowest jog, where people neither walk nor run.
 */
export const PACE = { stroll: 0.6, walk: 1.85, jogMin: 2.7, jog: 4.1, run: 8.2, on: 0.58, off: 0.52 };
const SAND_FACTOR = 0.85;
const WATER_FACTOR = 0.55;
const STAMINA_DRAIN = 7;
const STAMINA_REGEN = 15;
const STAMINA_UNLOCK = 25;
const JUMP_SPEED = 5.4;
const GRAVITY = 20;
const SLIDE_COS = Math.cos((38 * Math.PI) / 180);
const WADE_DEPTH = 1.15;
/** Crouch before a jump, seconds. */
const JUMP_DIP = 0.1;
/** Speed kept in a turn: down to 1 - this while the facing is 0.8 rad or more off the wish. */
const CURVE_LOSS = 0.15;
/** Setting off with the back turned he pivots before he goes: this share of the pace is held back. */
const PIVOT_LOSS = 0.75;

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/**
 * Pace for an input: `len` 0..1 is how far the stick is pushed (1 on the keyboard). It picks a
 * pace rather than scaling one: a small push walks, a larger one jogs; `st.jog` holds the
 * choice against a trembling thumb.
 * @param {number} len @param {boolean} run @param {boolean} walk the walk toggle
 * @param {{ jog: boolean }} st
 */
export function paceSpeed(len, run, walk, st) {
  if (!(len > 0.01)) return 0;
  const a = Math.min(1, len);
  if (a > PACE.on) st.jog = true;
  else if (a < PACE.off) st.jog = false;
  const push = Math.min(1, a / 0.55);
  if (!st.jog) return PACE.stroll + (PACE.walk - PACE.stroll) * push;
  if (run) return PACE.run;
  if (walk) return PACE.walk;
  return PACE.jogMin + (PACE.jog - PACE.jogMin) * Math.min(1, (a - PACE.off) / (1 - PACE.off));
}

/**
 * Ground acceleration, m/s^2: speeding up or steering, braking or reversing, and the hard
 * plant for a call (a runner's comfortable start and stop; 10 and 14 snapped).
 */
export const ACCEL = { up: 6, brake: BRAKE.decel, call: BRAKE.call, air: 2, slide: 2.5 };
const COS60 = 0.5;

/**
 * Move a horizontal velocity toward its target. On the ground the change is rate-limited
 * (ACCEL.up, or `brake` when braking or reversing); in the air and on a slide it eases as before.
 * @param {{ x: number, z: number }} vel modified in place
 * @param {number} tvx @param {number} tvz target velocity
 * @param {boolean} onGround @param {boolean} steep sliding
 * @param {number} dt @param {number} [brake] braking rate, m/s^2
 */
export function approachVelocity(vel, tvx, tvz, onGround, steep, dt, brake = ACCEL.brake) {
  if (!onGround || steep) {
    const k = 1 - Math.exp(-(onGround ? ACCEL.slide : ACCEL.air) * dt);
    vel.x += (tvx - vel.x) * k;
    vel.z += (tvz - vel.z) * k;
    return vel;
  }
  const dx = tvx - vel.x;
  const dz = tvz - vel.z;
  const d = Math.hypot(dx, dz);
  if (d < 1e-9) return vel;
  const v = Math.hypot(vel.x, vel.z);
  const tv = Math.hypot(tvx, tvz);
  // Braking: the target slower than now, or more than 60 degrees off the present heading.
  const aligned = v < 1e-3 || tv < 1e-3 ? tv >= v : (vel.x * tvx + vel.z * tvz) / (v * tv) >= COS60;
  const rate = aligned && tv >= v - 1e-6 ? ACCEL.up : brake;
  const step = Math.min(1, (rate * dt) / d);
  vel.x += dx * step;
  vel.z += dz * step;
  return vel;
}

/**
 * Turn the facing toward a target yaw: eased (1 - exp(-12 dt)) and limited to
 * lerp(5, 2.5, smoothstep(0, 7.65, speed)) rad/s.
 * @param {number} yaw @param {number} target @param {number} speed m/s @param {number} dt
 */
export function approachYaw(yaw, target, speed, dt) {
  let d = target - yaw;
  d = Math.atan2(Math.sin(d), Math.cos(d));
  let step = d * (1 - Math.exp(-12 * dt));
  const wMax = (5 - 2.5 * smoothstep(0, 7.65, speed)) * dt;
  if (step > wMax) step = wMax;
  else if (step < -wMax) step = -wMax;
  return yaw + step;
}

/**
 * @param {import('../main.js').Ctx} ctx
 */
export function createPlayerSystem(ctx) {
  const { world, events, input, camera, scene } = ctx;
  const p = ctx.state.player;

  const rider = createRiderMesh(ctx);
  /** The Caller figure's root (WP2 contract: `group`; `object3d` kept as a fallback). */
  const figure = rider.group ?? rider.object3d;
  scene.add(figure);
  const yawQuat = new THREE.Quaternion();
  const UP = new THREE.Vector3(0, 1, 0);

  const camDir = new THREE.Vector3();
  const n = new THREE.Vector3();
  let exhausted = false;
  /** Pace choice of an analogue stick, and the crouch before a jump (seconds left, -1 none). */
  const pace = { jog: false };
  let dipT = -1;
  /** Walk toggle: said on screen the first time it goes each way. */
  let walkWas = false;
  let walkTold = 0;
  /** Foot strikes already announced as player:step. */
  let lastPlant = rider.plants?.count ?? 0;

  /** Ground height under the feet including sand sink and the wading floor. */
  function groundAt(x, z, surface = world.surfaceAt(x, z)) {
    let g = world.heightAt(x, z);
    // Rock pavement and formation talus aprons stand above the heightfield (scatter owns
    // them); on those the feet do not sink.
    const top = ctx.systems?.scatter?.groundAt?.(x, z);
    if (top !== undefined && top > g + 0.05) return top;
    if (surface === 'sand') g -= SAND_SINK;
    if (surface === 'water') g = Math.max(g, WATER_LEVEL - WADE_DEPTH);
    return g;
  }

  function placeRider() {
    figure.position.copy(p.position);
    const ride = /** @type {any} */ (ctx.state).ride;
    const ph = ride && ctx.state.mode !== 'foot' ? ride.phase : 'foot';
    if (ph === 'riding' || ph === 'dismounting') {
      figure.quaternion.copy(ride.quat);
    } else if (ph === 'mounting') {
      // Stay upright on the player's yaw (ride.js turns it over the last 0.5 s of the
      // flight) and only take the saddle's tilt as the Caller lands (spec 6).
      yawQuat.setFromAxisAngle(UP, p.yaw);
      figure.quaternion.copy(yawQuat).slerp(ride.quat, smoothstep(0.7, 1, ride.mountT || 0));
    } else {
      figure.rotation.set(0, p.yaw, 0);
    }
  }

  /** Push the player out of the Waker body (nearest of the WORM.NODE spine nodes, spec 8.3). */
  function pushOutOfWorm() {
    const w = ctx.state.worm;
    const spine = ctx.systems.worm?.spine;
    if (!w.present || !spine) return;
    const pos = p.position;
    const dx0 = pos.x - w.position.x;
    const dz0 = pos.z - w.position.z;
    const reach = WORM.LENGTH + 2 * WORM.R_TRUNK;
    if (dx0 * dx0 + dz0 * dz0 > reach * reach) return;
    const n = spine.length / 12;
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      const dx = pos.x - spine[o];
      const dy = pos.y - spine[o + 1];
      const dz = pos.z - spine[o + 2];
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz) - spine[o + 3];
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    if (best < 0 || bestD >= 0.5) return;
    const o = best * 4;
    if (pos.y < spine[(n + best) * 4 + 3] - 0.5) return;
    const want = spine[o + 3] + 0.5;
    let hx = pos.x - spine[o];
    let hz = pos.z - spine[o + 2];
    const dy = pos.y - spine[o + 1];
    let hl = Math.hypot(hx, hz);
    if (hl < 1e-3) {
      hx = Math.cos(w.heading);
      hz = -Math.sin(w.heading);
      hl = 1;
    }
    // Horizontal distance that puts the player back on the body surface.
    const need = Math.sqrt(Math.max(0, want * want - Math.min(dy * dy, want * want * 0.81)));
    pos.x = spine[o] + (hx / hl) * need;
    pos.z = spine[o + 2] + (hz / hl) * need;
    // The touched node's own velocity: its forward times the animal's speed (spec 8.3).
    const f = (n + best) * 4;
    p.velocity.x = spine[f] * w.speed + (hx / hl) * 2;
    p.velocity.z = spine[f + 2] * w.speed + (hz / hl) * 2;
  }

  function onRelocate() {
    lastPlant = rider.plants?.count ?? 0;
    dipT = -1;
    if (rider.jump) rider.jump.dip = false;
    placeRider();
  }
  const offStart = events.on('game:start', onRelocate);
  const offTeleport = events.on('player:teleport', onRelocate);

  placeRider();

  return {
    rider,
    /** Height the feet stand at on (x, z): sand they sink into, pavement, or the wading floor. */
    groundAt,
    /** @param {number} dt @param {number} t */
    update(dt, t) {
      const mode = ctx.state.mode;
      if (mode !== 'foot') {
        // Frozen while paused or on the map; otherwise follow the position other systems
        // write (ride.js runs before player and moves the Caller while mounting/riding).
        if (mode === 'paused' || mode === 'map') return;
        dipT = -1;
        if (rider.jump) rider.jump.dip = false;
        if (mode !== 'title') placeRider();
        rider.update(dt, t);
        return;
      }
      const pos = p.position;
      const vel = p.velocity;
      const surface = world.surfaceAt(pos.x, pos.z);
      p.surface = surface;

      // Camera-relative wish direction.
      camera.getWorldDirection(camDir);
      camDir.y = 0;
      if (camDir.lengthSq() < 1e-6) camDir.set(-Math.sin(p.yaw), 0, -Math.cos(p.yaw));
      camDir.normalize();
      // v2-callride: feet planted while stomping out the call (ride phase 'horn').
      const planted = ctx.state.ride?.phase === 'horn';
      const mx = planted ? 0 : input.move.x;
      const my = planted ? 0 : input.move.y;
      let wx = camDir.x * my - camDir.z * mx;
      let wz = camDir.z * my + camDir.x * mx;
      const wl = Math.hypot(wx, wz);
      const moving = wl > 0.01;
      if (moving) {
        wx /= wl;
        wz /= wl;
      }

      const walking = !!input.walk;
      if (walking !== walkWas) {
        walkWas = walking;
        if (walkTold < 2) {
          walkTold++;
          events.emit('ui:toast', { text: walking ? 'Walking (C to jog)' : 'Jogging (C to walk)' });
        }
      }

      // Stamina and the run.
      if (p.stamina <= 0) exhausted = true;
      if (exhausted && p.stamina >= STAMINA_UNLOCK) exhausted = false;
      const sprint = moving && wl > PACE.off && !exhausted && (input.down('ShiftLeft') || input.down('ShiftRight'));
      p.stamina = Math.min(100, Math.max(0, p.stamina + (sprint ? -STAMINA_DRAIN : STAMINA_REGEN) * dt));

      let speed = paceSpeed(wl, sprint, walking, pace);
      if (surface === 'sand') speed *= SAND_FACTOR;
      else if (surface === 'water') speed *= WATER_FACTOR;

      world.normalAt(pos.x, pos.z, n);
      if (moving) {
        // Uphill costs speed: rise per metre along the wish direction.
        const rise = -(n.x * wx + n.z * wz) / Math.max(n.y, 0.2);
        if (rise > 0) speed /= 1 + 1.4 * rise;
        // Nobody holds full pace into a bend.
        const off = Math.atan2(-wx, -wz) - p.yaw;
        const err = Math.abs(Math.atan2(Math.sin(off), Math.cos(off)));
        const slow = 1 - smoothstep(1.2, 2.4, Math.hypot(vel.x, vel.z));
        speed *= (1 - CURVE_LOSS * Math.min(1, err / 0.8)) * (1 - PIVOT_LOSS * slow * smoothstep(0.8, 1.8, err));
      }

      const tvx = wx * speed;
      const tvz = wz * speed;
      const steep = p.onGround && n.y < SLIDE_COS;
      approachVelocity(vel, tvx, tvz, p.onGround, steep, dt, planted ? ACCEL.call : ACCEL.brake);
      if (rider.wish) {
        rider.wish.x = tvx;
        rider.wish.z = tvz;
        rider.wish.set = true;
        rider.wish.decel = planted ? ACCEL.call : ACCEL.brake;
      }
      if (steep) {
        // Slide down the fall line.
        const slide = GRAVITY * 0.6 * (1 - n.y);
        vel.x += n.x * slide * dt * 9;
        vel.z += n.z * slide * dt * 9;
      }

      if (dipT < 0 && p.onGround && input.pressed('Space') && !steep) {
        dipT = JUMP_DIP;
        if (rider.jump) rider.jump.dip = true;
      }
      if (dipT >= 0) {
        dipT -= dt;
        if (!p.onGround || steep) dipT = -1;
        else if (dipT <= 0) {
          dipT = -1;
          vel.y = JUMP_SPEED;
          p.onGround = false;
          events.emit('player:jump');
        }
        if (dipT < 0 && rider.jump) rider.jump.dip = false;
      }
      if (!p.onGround) vel.y -= GRAVITY * dt;

      pos.x += vel.x * dt;
      pos.z += vel.z * dt;
      pos.y += vel.y * dt;
      pushOutOfWorm();

      const ground = groundAt(pos.x, pos.z, world.surfaceAt(pos.x, pos.z));
      if (pos.y <= ground) {
        if (!p.onGround) events.emit('player:land', { speed: Math.max(0, -vel.y) });
        pos.y = ground;
        vel.y = 0;
        p.onGround = true;
      } else if (p.onGround && vel.y <= 0 && pos.y - ground < 0.5) {
        // Follow the ground down gentle descents instead of skipping into the air.
        pos.y = ground;
        vel.y = 0;
      } else {
        p.onGround = false;
      }

      // Facing follows the travel (the wish when slow), turn-rate limited.
      const hs = Math.hypot(vel.x, vel.z);
      if (hs > 1.2) p.yaw = approachYaw(p.yaw, Math.atan2(-vel.x, -vel.z), hs, dt);
      else if (moving) p.yaw = approachYaw(p.yaw, Math.atan2(-wx, -wz), hs, dt);

      // region:enter is emitted by game/objectives.js (dominant region with a hold, on foot
      // and riding); the foundation's own emission here would double every title card.

      placeRider();
      rider.update(dt, t);

      // Footsteps come from the feet: one player:step per strike of the gait.
      const plants = rider.plants;
      if (plants && plants.count !== lastPlant) {
        const n = plants.count - lastPlant;
        if (n > 0 && n < 4) {
          for (let c = lastPlant + 1; c <= plants.count; c++) {
            const e = plants.log ? plants.log[c % plants.log.length] : plants;
            events.emit('player:step', { surface, sprint: !!e.sprint, side: e.side, x: e.x, z: e.z, speed: hs, weight: e.weight ?? 1, drag: e.drag ?? 0 });
          }
        }
        lastPlant = plants.count;
      }
    },
    dispose() {
      offStart();
      offTeleport();
      scene.remove(figure);
      rider.dispose();
    },
  };
}
