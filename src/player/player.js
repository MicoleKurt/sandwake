/**
 * On-foot controller (PLAN 3.3). Active only in mode 'foot'.
 *
 * WASD relative to the camera, Shift sprint with stamina (drains 18/s, regenerates 12/s,
 * locks out at 0 until 25), Space jump, gravity, ground follow via heightAt (the feet sink
 * a little into deep sand), 15% slower on sand, uphill slows, slides down slopes steeper
 * than 38 degrees, wades in the oasis. Writes `ctx.state.player` and emits
 * `player:step {surface, sprint}`, `player:jump`, `player:land {speed}` (`region:enter` is
 * emitted by game/objectives.js).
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

const WALK = 5;
const SPRINT = 9;
const SAND_FACTOR = 0.85;
const WATER_FACTOR = 0.55;
const STAMINA_DRAIN = 18;
const STAMINA_REGEN = 12;
const STAMINA_UNLOCK = 25;
const JUMP_SPEED = 5.4;
const GRAVITY = 20;
const SLIDE_COS = Math.cos((38 * Math.PI) / 180);
const SAND_SINK = 0.06;
const WADE_DEPTH = 1.15;

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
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
  let stride = 0;
  let lastX = p.position.x;
  let lastZ = p.position.z;

  /** Ground height under the feet including sand sink and the wading floor. */
  function groundAt(x, z, surface) {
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
    lastX = p.position.x;
    lastZ = p.position.z;
    stride = 0;
    placeRider();
  }
  const offStart = events.on('game:start', onRelocate);
  const offTeleport = events.on('player:teleport', onRelocate);

  placeRider();

  return {
    rider,
    /** @param {number} dt @param {number} t */
    update(dt, t) {
      const mode = ctx.state.mode;
      if (mode !== 'foot') {
        // Frozen while paused or on the map; otherwise follow the position other systems
        // write (ride.js runs before player and moves the Caller while mounting/riding).
        if (mode === 'paused' || mode === 'map') return;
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
      const mx = input.move.x;
      const my = input.move.y;
      let wx = camDir.x * my - camDir.z * mx;
      let wz = camDir.z * my + camDir.x * mx;
      const wl = Math.hypot(wx, wz);
      const moving = wl > 0.01;
      if (wl > 1) {
        wx /= wl;
        wz /= wl;
      }

      // Stamina and sprint.
      if (p.stamina <= 0) exhausted = true;
      if (exhausted && p.stamina >= STAMINA_UNLOCK) exhausted = false;
      const sprint = moving && !exhausted && (input.down('ShiftLeft') || input.down('ShiftRight'));
      p.stamina = Math.min(100, Math.max(0, p.stamina + (sprint ? -STAMINA_DRAIN : STAMINA_REGEN) * dt));

      let speed = sprint ? SPRINT : WALK;
      if (surface === 'sand') speed *= SAND_FACTOR;
      else if (surface === 'water') speed *= WATER_FACTOR;

      world.normalAt(pos.x, pos.z, n);
      if (moving) {
        // Uphill costs speed: rise per metre along the wish direction.
        const rise = -(n.x * wx + n.z * wz) / Math.max(n.y, 0.2);
        if (rise > 0) speed /= 1 + 1.4 * rise;
      }

      const tvx = wx * speed;
      const tvz = wz * speed;
      const steep = p.onGround && n.y < SLIDE_COS;
      const accel = p.onGround ? (steep ? 2.5 : 12) : 2;
      const k = 1 - Math.exp(-accel * dt);
      vel.x += (tvx - vel.x) * k;
      vel.z += (tvz - vel.z) * k;
      if (steep) {
        // Slide down the fall line.
        const slide = GRAVITY * 0.6 * (1 - n.y);
        vel.x += n.x * slide * dt * 9;
        vel.z += n.z * slide * dt * 9;
      }

      if (p.onGround && input.pressed('Space') && !steep) {
        vel.y = JUMP_SPEED;
        p.onGround = false;
        events.emit('player:jump');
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

      if (moving) {
        const target = Math.atan2(-wx, -wz);
        let d = target - p.yaw;
        d = Math.atan2(Math.sin(d), Math.cos(d));
        p.yaw += d * (1 - Math.exp(-12 * dt));
      }

      // Footsteps by distance walked. The storm's push (weather.js moves the player by
      // `world.windPush * dt` before this system runs) is drift, not walking.
      const push = /** @type {any} */ (world).windPush;
      const pdx = push ? push.x * dt : 0;
      const pdz = push ? push.y * dt : 0;
      const step = Math.hypot(pos.x - lastX - pdx, pos.z - lastZ - pdz);
      lastX = pos.x;
      lastZ = pos.z;
      if (p.onGround && step < 2) {
        stride += step;
        const len = sprint ? 2.1 : 1.45;
        if (stride >= len) {
          stride -= len;
          events.emit('player:step', { surface, sprint });
        }
      }

      // region:enter is emitted by game/objectives.js (dominant region with a hold, on foot
      // and riding); the foundation's own emission here would double every title card.

      placeRider();
      rider.update(dt, t);
    },
    dispose() {
      offStart();
      offTeleport();
      scene.remove(figure);
      rider.dispose();
    },
  };
}
