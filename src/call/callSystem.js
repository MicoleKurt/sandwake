/**
 * The stomping call (spec v2-call-and-ride A): hold F and the Caller stamps the right heel
 * into the sand three times; the third stomp is the call. The ride machine (game/ride.js)
 * keeps the timing and emits `horn:start`, `call:stomp {n, ok}`, `horn:sound` and
 * `horn:cancel`; this system turns them into the body (a pose the rider blends in through
 * `pose(layer, CH)`), the rings over the sand, dust, the pressed print and bowl, the camera
 * nudge, and the felt answer when the Waker replies.
 *
 * Writes `ctx.state.call = { active, t, n, x, y, z }`. With `?debug=1`:
 * `ctx.debug.call = { freeze(t | null), stomp(n, ok), ring(n, age) }` for the views.
 * Idle, `update` returns at once.
 * @module call/callSystem
 */
import * as THREE from 'three';
import { HORN_TIME } from '../game/ride.js';
import { createStompPose, stompPose, applyStompPose, FIST } from './stompPose.js';
import { createSandRings, RING_LIFE } from './sandRings.js';
import { createStompFx } from './stompFx.js';

/** Pose blend in, out (seconds). */
const W_IN = 0.18;
const W_OUT = 0.5;
/** Dust skirt cadence while a ring travels, seconds. */
const SKIRT_EVERY = 0.08;
/** Slopes steeper than this (cos of 25 degrees) halve the impact drop. */
const STEEP_COS = Math.cos((25 * Math.PI) / 180);
/** Impact times by stomps already landed (0 = none yet). */
const IMPACT_T = [0, 0.6, 1.2, 1.8];

/**
 * @param {import('../main.js').Ctx} ctx
 */
export function createCallSystem(ctx) {
  const { events, world } = ctx;
  const rings = createSandRings(ctx);
  const fx = createStompFx(ctx);
  const pose = createStompPose();
  const n3 = new THREE.Vector3();

  const call = { active: false, t: 0, n: 0, x: 0, y: 0, z: 0 };
  /** @type {any} */ (ctx.state).call = call;

  // Internal state.
  let w = 0;
  let t = 0;
  /** Seconds since a cancel (-1 while running or after a full call). */
  let setDown = -1;
  let sinkK = 1;
  let steep = false;
  let surface = 'sand';
  let yaw = 0;
  let skirtT = 0;
  let tremorT = -1;
  /** Debug freeze time (null = live). */
  let frozen = /** @type {number|null} */ (null);
  let frozenLast = -1;
  let frozenRefire = 0;
  /** Debug holds release themselves after this long (a later view must not inherit them). */
  let holdT = 0;
  let ringHeld = 0;
  /** The held ring's one skirt emission is done. */
  let skirtHeld = false;

  const foot = { x: 0, y: 0, z: 0, yaw: 0, surface: 'sand' };

  const isLow = () => (ctx.quality?.preset ?? 'medium') === 'low';

  /** Place the stomping foot from the Caller's position and facing. */
  function placeFoot() {
    const p = ctx.state.player;
    yaw = p.yaw;
    // forward = (-sin yaw, 0, -cos yaw), right = (cos yaw, 0, -sin yaw)
    const fx0 = -Math.sin(yaw);
    const fz0 = -Math.cos(yaw);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    // Where the right heel lands: stompPose fRx at the impact (0.25) and fRz (-0.04).
    foot.x = p.position.x + rx * 0.25 + fx0 * 0.04;
    foot.z = p.position.z + rz * 0.25 + fz0 * 0.04;
    foot.y = world.heightAt(foot.x, foot.z);
    foot.yaw = yaw;
    surface = world.surfaceAt(foot.x, foot.z);
    foot.surface = surface;
    sinkK = surface === 'sand' ? 1 : surface === 'salt' ? 0.4 : 0;
    world.normalAt(foot.x, foot.z, n3);
    steep = n3.y < STEEP_COS;
    call.x = foot.x;
    call.y = foot.y;
    call.z = foot.z;
  }

  function begin() {
    placeFoot();
    call.active = true;
    call.n = 0;
    t = 0;
    setDown = -1;
    rings.begin(foot.x, foot.z);
    fx.begin();
  }

  /** @param {number} n @param {boolean} ok */
  function landStomp(n, ok) {
    call.n = n;
    foot.surface = ok === false && surface !== 'sand' && surface !== 'salt' ? 'rock' : surface;
    fx.stomp(n, foot);
    if (surface === 'sand' || surface === 'salt') {
      rings.trigger(n);
      skirtT = 0;
    }
  }

  const offs = [
    events.on('horn:start', begin),
    events.on('horn:cancel', () => {
      setDown = 0;
      call.active = false;
    }),
    events.on('call:stomp', (e) => landStomp(e?.n ?? 1, e?.ok !== false)),
    events.on('horn:sound', () => {
      call.active = false;
      t = Math.max(t, HORN_TIME);
    }),
    events.on('worm:summoned', () => {
      const wp = ctx.state.worm?.position;
      const p = ctx.state.player.position;
      const d = wp && ctx.state.worm.present ? wp.distanceTo(p) : 525;
      tremorT = 1.2 + d / 343;
    }),
  ];

  // Debug hooks for the views.
  if (ctx.debug) {
    /** @type {any} */ (ctx.debug).call = {
      /** Hold the pose at call time `t` (null releases). Impacts already passed fire their effects. */
      freeze(tt) {
        if (tt === null || tt === undefined) {
          frozen = null;
          call.active = false;
          return;
        }
        if (frozen === null) begin();
        frozen = tt;
        holdT = 30;
        frozenLast = -1;
        frozenRefire = 0;
      },
      /** Fire stomp `n` here and now (effects only). */
      stomp(n = 1, ok = true) {
        if (!call.active && frozen === null) begin();
        landStomp(n, ok);
      },
      /** Hold ring `n` at `age` seconds around the Caller (null releases). */
      ring(n = 3, age = 0.7) {
        if (age === null) {
          rings.freeze(n, null);
          ringHeld = 0;
          return;
        }
        // Re-centre on the Caller unless the live ring is already here (review round 2: a ring
        // held by an earlier view stayed where it was after a teleport).
        const p = ctx.state.player.position;
        const c = rings.centre;
        if (!rings.alive || Math.hypot(p.x - c.x, p.z - c.z) > 1) {
          placeFoot();
          rings.begin(foot.x, foot.z);
        }
        rings.freeze(n, age);
        ringHeld = n;
        skirtHeld = false;
        holdT = 30;
      },
      get state() {
        return { frozen, t, w, setDown, n: call.n };
      },
    };
  }

  /** Emit the ring's dust skirt on the newest front. */
  function skirt(dt) {
    if (isLow()) return;
    // A ring held for a view emits once: repeated puffs on one radius stack into beads.
    if (ringHeld) {
      if (skirtHeld) return;
      skirtHeld = true;
      skirtT = 0;
    }
    skirtT -= dt;
    if (skirtT > 0) return;
    skirtT = SKIRT_EVERY;
    const f = rings.newestFront();
    if (f.k < 0 || f.r < 0.8 || f.a > RING_LIFE[f.k] * 0.85) return;
    const n = f.k === 2 ? 14 : 8;
    const c = rings.centre;
    for (let i = 0; i < n; i++) {
      const b = Math.random() * Math.PI * 2;
      if (rings.surfaceNear(b, f.r) <= 0) continue;
      const dx = Math.cos(b);
      const dz = Math.sin(b);
      fx.skirt(c.x + dx * f.r, rings.heightNear(b, f.r), c.z + dz * f.r, dx, dz);
    }
  }

  return {
    rings,
    fx,
    state: call,
    /**
     * Blend the stomp into the rider's ground layer (called by the rider, on foot).
     * @param {Float32Array} layer @param {Record<string, number>} CH
     */
    pose(layer, CH) {
      if (w <= 0.0005) return;
      stompPose(t, pose, sinkK, steep, setDown);
      applyStompPose(layer, CH, pose, w * w * (3 - 2 * w));
    },
    /** Fist amount for the rider's fingers (0..1): the hands are closed while the call pose is on. */
    fist() {
      return w <= 0.0005 ? 0 : FIST * Math.min(1, w * 1.5);
    },
    /** Current pose weight (0..1). */
    get weight() {
      return w;
    },
    /** @param {number} dt */
    update(dt) {
      const mode = ctx.state.mode;
      if (mode === 'paused' || mode === 'map' || mode === 'title') return;
      const busy = call.active || w > 0 || frozen !== null || rings.alive || tremorT >= 0 || rings.sampling;
      fx.update(dt);
      if (!busy) return;
      const ride = /** @type {any} */ (ctx.state).ride;
      if (holdT > 0) {
        holdT -= dt;
        if (holdT <= 0) {
          if (frozen !== null) {
            frozen = null;
            call.active = false;
          }
          if (ringHeld) rings.freeze(ringHeld, null);
          ringHeld = 0;
        }
      }
      if (frozen !== null) {
        t = frozen;
        w = 1;
        // Fire the impacts the frozen time has passed, and keep the dust of the latest
        // fresh (a held frame is captured seconds later).
        const passed = t >= HORN_TIME ? 3 : t >= 1.2 ? 2 : t >= 0.6 ? 1 : 0;
        if (passed > frozenLast) {
          for (let k = Math.max(1, frozenLast + 1); k <= passed; k++) landStomp(k, true);
          frozenLast = passed;
        }
        const since = t - IMPACT_T[passed];
        frozenRefire -= dt;
        if (passed > 0 && since < 0.25 && frozenRefire <= 0) {
          frozenRefire = 0.45;
          fx.stomp(passed, foot);
        }
      } else if (call.active && ride?.phase === 'horn') {
        t = ride.t ?? t + dt;
        w = Math.min(1, w + dt / W_IN);
      } else {
        // Recovery after the call (the pose plays out) or the foot set down after a cancel.
        if (setDown >= 0) setDown += dt;
        else t += dt;
        w = Math.max(0, w - dt / W_OUT);
        // Walking off ends the recovery quickly.
        const p = ctx.state.player;
        if (Math.hypot(p.velocity.x, p.velocity.z) > 1) w = Math.max(0, w - dt * 4);
      }
      call.t = t;
      rings.update(dt);
      if (rings.alive) skirt(dt);
      if (tremorT >= 0) {
        tremorT -= dt;
        if (tremorT < 0) {
          ctx.systems.camera?.shake?.(0.1);
          if (!isLow() && ctx.state.mode === 'foot') fx.tremor(ctx.state.player.position.x, ctx.state.player.position.z);
        }
      }
    },
    dispose() {
      for (const off of offs) off();
      rings.dispose();
      fx.dispose();
    },
  };
}
