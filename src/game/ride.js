/**
 * Riding (spec wp1-waker section 6 and 8.2).
 *
 * `createRideMachine()` is the pure state machine (foot, horn, waiting, mounting, riding,
 * dismounting): plain numbers and booleans in, a list of events out. Event types that start
 * with '_' are internal actions for the system and are not forwarded to `ctx.events`.
 *
 * `createRideSystem(ctx)` feeds the machine from input, world and `ctx.state.worm`, talks to
 * `ctx.systems.worm` through its public methods, animates the tether mount and dismount
 * slide, seats the player, drives the rider lean pendulum and renders the tether line.
 * It writes `ctx.state.ride = { phase, lean, quat, tether, mountT }`.
 * @module game/ride
 */
import * as THREE from 'three';
import { MOUNT_RANGE as WORM_MOUNT_RANGE, DISMOUNT_OUT, AI, WORM } from '../worm/wormSim.js';

export const HORN_TIME = 1.8;
/** Tether: 0.4 s cast and tug, then a 2.2 s flight (waker-scale: about 2.2 s). */
export const MOUNT_TIME = 2.6;
const FLIGHT_T0 = 0.4;
/** Slide down the flank to the sand (the saddle is about 20 m up). */
export const DISMOUNT_TIME = 1.4;
export const HORN_COOLDOWN_OK = 20;
export const HORN_COOLDOWN_FAIL = 3;
export const MOUNT_RANGE = WORM_MOUNT_RANGE;
export const DISMOUNT_SPEED = 12;
/** Seconds after a mount before E dismounts (a tap left over from the tether is ignored). */
export const DISMOUNT_ARM = 2;

/**
 * Toast text for a horn that did not sound.
 * @param {string} reason
 */
export function hornToast(reason) {
  if (reason === 'near-rock' || reason === 'close') return 'Too close to rock. The horn needs open sand, away from rock.';
  if (reason === 'rock' || reason === 'surface') return 'The horn needs open sand, away from rock.';
  if (reason === 'cooldown') return 'Not yet. Let the last call fade.';
  return 'The horn will not sound here.';
}

const MOUNT_PHASES = new Set(['circle', 'idle']);

/**
 * @typedef {Object} RideInput
 * @property {boolean} hornDown     F held
 * @property {boolean} use          E pressed this frame
 * @property {string} surface       surface under the player
 * @property {number} rockDistance  metres from the player to rock (only read when a horn completes)
 * @property {boolean} wormPresent
 * @property {string} wormPhase
 * @property {string} wormSub
 * @property {number} saddleDist    metres from the player to the saddle
 * @property {number} emergence
 * @property {number} speed         Waker speed, m/s
 * @property {number} [rear]        Waker rear amount 0..1 (no mounting a reared column)
 */

/**
 * Pure ride state machine.
 * @returns {{
 *   state: { phase: string, t: number, cooldown: number, toastCool: number, prompt: string, returnPhase: string },
 *   update: (dt: number, inp: RideInput) => Array<{type: string, payload?: any}>,
 *   mountNow: () => Array<{type: string, payload?: any}>,
 *   wormLeft: () => Array<{type: string, payload?: any}>,
 *   summonFailed: () => Array<{type: string, payload?: any}>,
 *   mountReady: (inp: RideInput) => boolean,
 * }}
 */
export function createRideMachine() {
  const state = { phase: 'foot', t: 0, cooldown: 0, toastCool: 0, prompt: '', returnPhase: 'foot', armed: false };
  /** @type {Array<{type: string, payload?: any}>} */
  const out = [];

  function go(phase) {
    state.phase = phase;
    state.t = 0;
  }

  function setPrompt(id, text) {
    if (state.prompt === id) return;
    if (state.prompt) out.push({ type: 'ui:prompt:clear', payload: { id: state.prompt } });
    state.prompt = id;
    if (id) out.push({ type: 'ui:prompt', payload: { id, key: 'E', text } });
  }

  /** @param {RideInput} inp */
  function mountReady(inp) {
    if (!inp.wormPresent) return false;
    const phaseOk = MOUNT_PHASES.has(inp.wormPhase) || (inp.wormPhase === 'approach' && inp.wormSub === 'pass');
    return phaseOk && inp.saddleDist <= MOUNT_RANGE && inp.emergence >= 0.35 && inp.speed <= 14 && (inp.rear || 0) < 0.05;
  }

  function hornResult(inp) {
    if (state.cooldown > 0) return 'cooldown';
    if (inp.surface !== 'sand' && inp.surface !== 'salt') return 'surface';
    if (inp.rockDistance < 40) return 'near-rock';
    return '';
  }

  /**
   * @param {number} dt
   * @param {RideInput} inp
   */
  function update(dt, inp) {
    out.length = 0;
    state.t += dt;
    state.cooldown = Math.max(0, state.cooldown - dt);
    state.toastCool = Math.max(0, state.toastCool - dt);
    switch (state.phase) {
      case 'foot':
      case 'waiting': {
        if (state.phase === 'waiting' && !inp.wormPresent) {
          setPrompt('', '');
          go('foot');
          break;
        }
        if (inp.hornDown) {
          setPrompt('', '');
          state.returnPhase = state.phase;
          out.push({ type: 'horn:start' });
          go('horn');
          break;
        }
        if (state.phase === 'waiting') {
          const ready = mountReady(inp);
          setPrompt(ready ? 'tether' : '', 'Throw tether');
          if (ready && inp.use) {
            setPrompt('', '');
            out.push({ type: 'ride:mount:start' });
            go('mounting');
          }
        }
        break;
      }
      case 'horn': {
        if (!inp.hornDown && state.t < HORN_TIME) {
          out.push({ type: 'horn:cancel' });
          go(state.returnPhase);
          break;
        }
        if (state.t >= HORN_TIME) {
          const reason = hornResult(inp);
          const ok = reason === '';
          out.push({ type: 'horn:sound', payload: ok ? { ok } : { ok, reason } });
          // Every failed horn says why, whether or not the tutorial is still running.
          if (!ok) out.push({ type: 'ui:toast', payload: { text: hornToast(reason) } });
          state.cooldown = ok ? HORN_COOLDOWN_OK : HORN_COOLDOWN_FAIL;
          if (ok) {
            out.push({ type: inp.wormPresent ? '_recall' : '_summon' });
            go('waiting');
          } else {
            go(state.returnPhase);
          }
        }
        break;
      }
      case 'mounting':
        if (state.t >= MOUNT_TIME) {
          out.push({ type: 'ride:mount:done' });
          go('riding');
          state.armed = false;
        }
        break;
      case 'riding': {
        // Dismounting is armed once the ride is under way: 2 s in, or once the Waker has
        // been faster than the dismount speed. Until then E does nothing and no prompt shows.
        if (state.t >= DISMOUNT_ARM || inp.speed >= DISMOUNT_SPEED) state.armed = true;
        const slow = inp.speed < DISMOUNT_SPEED;
        setPrompt(slow && state.armed ? 'dismount' : '', 'Dismount');
        if (inp.use && state.armed) {
          if (inp.wormPhase === 'breach') break;
          if (slow) {
            setPrompt('', '');
            out.push({ type: 'ride:dismount' });
            go('dismounting');
          } else if (state.toastCool <= 0) {
            state.toastCool = 3;
            out.push({ type: 'ui:toast', payload: { text: 'Slow down to dismount' } });
          }
        }
        break;
      }
      case 'dismounting':
        if (state.t >= DISMOUNT_TIME) {
          out.push({ type: '_dismounted' });
          go('waiting');
        }
        break;
      default:
        break;
    }
    return out;
  }

  return {
    state,
    update,
    mountReady,
    /** Complete a mount instantly (debug). */
    mountNow() {
      out.length = 0;
      setPrompt('', '');
      out.push({ type: 'ride:mount:start' });
      out.push({ type: 'ride:mount:done' });
      go('riding');
      state.armed = false;
      return out;
    },
    /**
     * The summon found no sand to spawn on: back to foot with the failure cooldown so
     * the horn can be tried again elsewhere.
     */
    summonFailed() {
      out.length = 0;
      setPrompt('', '');
      state.cooldown = HORN_COOLDOWN_FAIL;
      out.push({ type: 'ui:toast', payload: { text: 'Nothing answers here. Try open sand.' } });
      go('foot');
      return out;
    },
    /** The Waker left: back to foot from any waiting state. */
    wormLeft() {
      out.length = 0;
      if (state.phase === 'waiting') {
        setPrompt('', '');
        go('foot');
      }
      return out;
    },
  };
}

// ---------------------------------------------------------------------------------------
// System

const UP = new THREE.Vector3(0, 1, 0);
const TETHER_POINTS = 16;

function easeOutCubic(x) {
  return 1 - Math.pow(1 - x, 3);
}

function easeInOutCubic(x) {
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

/** Quadratic Bezier into `out`. */
function bezier(out, a, c, b, t) {
  const u = 1 - t;
  out.set(
    u * u * a.x + 2 * t * u * c.x + t * t * b.x,
    u * u * a.y + 2 * t * u * c.y + t * t * b.y,
    u * u * a.z + 2 * t * u * c.z + t * t * b.z,
  );
  return out;
}

/** Player yaw (figure faces -z) for a Waker heading (forward = sin h, cos h). */
export function yawFromHeading(h) {
  return h + Math.PI;
}

/**
 * Ride system: horn, summon, tether mount, seat, dismount, lean, tether line.
 * @param {import('../main.js').Ctx} ctx
 */
export function createRideSystem(ctx) {
  const { events, input, world, scene, camera } = ctx;
  const machine = createRideMachine();

  const ride = {
    phase: 'foot',
    lean: { lat: 0, lon: 0 },
    quat: new THREE.Quaternion(),
    tether: { active: false, a: new THREE.Vector3(), b: new THREE.Vector3(), slack: 0 },
    mountT: 0,
  };
  /** @type {any} */ (ctx.state).ride = ride;

  /** @type {RideInput} */
  const inp = {
    hornDown: false,
    use: false,
    surface: 'sand',
    rockDistance: 600,
    wormPresent: false,
    wormPhase: 'none',
    wormSub: '',
    saddleDist: Infinity,
    emergence: 0,
    speed: 0,
  };

  // Scratch.
  const seat = new THREE.Vector3();
  const p0 = new THREE.Vector3();
  const ctrl = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  const tmp2 = new THREE.Vector3();
  const right = new THREE.Vector3();
  const fwd = new THREE.Vector3();
  const basis = new THREE.Matrix4();
  const xAxis = new THREE.Vector3();
  const zAxis = new THREE.Vector3();
  const leanQ = new THREE.Quaternion();
  const euler = new THREE.Euler();
  const dismountEnd = new THREE.Vector3();
  const dismountStart = new THREE.Vector3();
  const wormVel = new THREE.Vector3();
  let flightStarted = false;
  const tugStart = new THREE.Vector3();
  let yawStart = 0;
  let dismountSide = 1;
  let lastSpeed = 0;
  let leanVLat = 0;
  let leanVLon = 0;
  /** A summon found nowhere to spawn this frame. */
  let pending = false;
  /** A horn sounded while the Waker was diving away: summon once it has gone. */
  let queuedSummon = false;
  let summonAfterLeave = false;

  function tutorialDone() {
    return !!ctx.systems.tutorial?.getState?.().done;
  }

  // Tether ribbon: 16 points, camera facing, three vertices across (dark edge, pale core,
  // dark edge), unlit, never thinner than ~2.5 px on screen so it reads at any distance.
  const tGeo = new THREE.BufferGeometry();
  const tPos = new Float32Array(TETHER_POINTS * 3 * 3);
  const tCol = new Float32Array(TETHER_POINTS * 3 * 3);
  for (let i = 0; i < TETHER_POINTS; i++) {
    for (let j = 0; j < 3; j++) {
      const o = (i * 3 + j) * 3;
      const c = j === 1 ? [0.93, 0.87, 0.74] : [0.24, 0.17, 0.11];
      tCol[o] = c[0];
      tCol[o + 1] = c[1];
      tCol[o + 2] = c[2];
    }
  }
  tGeo.setAttribute('position', new THREE.BufferAttribute(tPos, 3).setUsage(THREE.DynamicDrawUsage));
  tGeo.setAttribute('color', new THREE.BufferAttribute(tCol, 3));
  const idx = [];
  for (let i = 0; i < TETHER_POINTS - 1; i++) {
    const a = i * 3;
    const b = a + 3;
    idx.push(a, a + 1, b, a + 1, b + 1, b, a + 1, a + 2, b + 1, a + 2, b + 2, b + 1);
  }
  tGeo.setIndex(idx);
  const tMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const tether = new THREE.Mesh(tGeo, tMat);
  tether.frustumCulled = false;
  tether.visible = false;
  tether.name = 'tether';
  scene.add(tether);

  function worm() {
    return ctx.systems.worm;
  }

  function saddleSeat(out) {
    const w = ctx.state.worm;
    return out.copy(w.saddle).addScaledVector(w.saddleUp, 0.9);
  }

  function updateTetherMesh() {
    const T = ride.tether;
    tether.visible = T.active;
    if (!T.active) return;
    const len = T.a.distanceTo(T.b);
    const sag = T.slack * len;
    // World size of one pixel at unit distance.
    const hPx = ctx.renderer?.domElement?.height || 900;
    const pxPerM = (2 * Math.tan(((camera.fov || 60) * Math.PI) / 360)) / hPx;
    tmp2.subVectors(T.b, T.a).normalize();
    for (let i = 0; i < TETHER_POINTS; i++) {
      const u = i / (TETHER_POINTS - 1);
      tmp.lerpVectors(T.a, T.b, u);
      tmp.y -= sag * 4 * u * (1 - u);
      // Camera-facing half-width: 4 cm rope, at least 1.3 px.
      const half = Math.max(0.04, 1.3 * pxPerM * camera.position.distanceTo(tmp));
      right.subVectors(camera.position, tmp).cross(tmp2).normalize().multiplyScalar(half);
      const o = i * 9;
      tPos[o] = tmp.x - right.x;
      tPos[o + 1] = tmp.y - right.y;
      tPos[o + 2] = tmp.z - right.z;
      tPos[o + 3] = tmp.x;
      tPos[o + 4] = tmp.y;
      tPos[o + 5] = tmp.z;
      tPos[o + 6] = tmp.x + right.x;
      tPos[o + 7] = tmp.y + right.y;
      tPos[o + 8] = tmp.z + right.z;
    }
    tGeo.attributes.position.needsUpdate = true;
  }

  /** Saddle-frame orientation times lean into `ride.quat`. */
  function updateQuat() {
    const w = ctx.state.worm;
    const f = /** @type {any} */ (w).saddleFwd || tmp.set(Math.sin(w.heading), 0, Math.cos(w.heading));
    fwd.copy(f).normalize();
    zAxis.copy(fwd).negate();
    xAxis.crossVectors(w.saddleUp, zAxis).normalize();
    tmp2.crossVectors(zAxis, xAxis).normalize();
    basis.makeBasis(xAxis, tmp2, zAxis);
    ride.quat.setFromRotationMatrix(basis);
    euler.set(ride.lean.lon, 0, ride.lean.lat, 'XYZ');
    leanQ.setFromEuler(euler);
    ride.quat.multiply(leanQ);
  }

  /** Damped pendulum driven by saddle acceleration (8.2). */
  function updateLean(dt) {
    const w = ctx.state.worm;
    const v = w.speed;
    const aLat = v * (/** @type {any} */ (w).yawRate || 0);
    const aLon = dt > 0 ? (v - lastSpeed) / dt : 0;
    lastSpeed = v;
    const tLat = THREE.MathUtils.clamp(0.022 * aLat, -0.3, 0.3);
    const tLon = THREE.MathUtils.clamp(-0.03 * aLon, -0.25, 0.35);
    const wn = 5;
    const z = 0.45;
    leanVLat += (wn * wn * (tLat - ride.lean.lat) - 2 * z * wn * leanVLat) * dt;
    ride.lean.lat += leanVLat * dt;
    leanVLon += (wn * wn * (tLon - ride.lean.lon) - 2 * z * wn * leanVLon) * dt;
    ride.lean.lon += leanVLon * dt;
  }

  function placeOnSaddle() {
    const p = ctx.state.player;
    saddleSeat(p.position);
    p.yaw = yawFromHeading(ctx.state.worm.heading);
    p.velocity.set(0, 0, 0);
    p.onGround = true;
  }

  function apply(list) {
    for (let i = 0; i < list.length; i++) {
      const ev = list[i];
      switch (ev.type) {
        case '_summon':
          if (worm()?.spawnApproach && !worm().spawnApproach(ctx.state.player.position)) pending = true;
          break;
        case '_recall': {
          const w = ctx.state.worm;
          const far = w.present && w.position.distanceTo(ctx.state.player.position) > AI.SPAWN_MAX + 100;
          if (far) {
            // Stuck far away: replace it with a new one.
            if (worm()?.spawnApproach && !worm().spawnApproach(ctx.state.player.position)) pending = true;
          } else if (w.phase === 'leaving' && w.emergence < 0.2) {
            // Already diving: let it go under, then the call brings a new one.
            queuedSummon = true;
          } else {
            // Idle, circling, or leaving but still up: it turns round and makes a pass
            // beside the Caller before circling again.
            worm()?.setPhase?.('approach', { recall: true });
            if (tutorialDone()) events.emit('ui:toast', { text: 'It turns back toward the horn.' });
          }
          break;
        }
        case 'ride:mount:start': {
          ctx.state.mode = 'mounting';
          ctx.systems.camera?.setMode?.('mount');
          tugStart.copy(ctx.state.player.position);
          yawStart = ctx.state.player.yaw;
          flightStarted = false;
          ride.tether.active = true;
          break;
        }
        case 'ride:mount:done':
          ctx.state.mode = 'riding';
          ride.tether.active = false;
          worm()?.setRidden?.(true);
          ctx.systems.camera?.setMode?.('ride');
          placeOnSaddle();
          lastSpeed = ctx.state.worm.speed;
          break;
        case 'ride:dismount': {
          const w = ctx.state.worm;
          // Side vector from the saddle frame (the head heading is up to ~0.9 rad off at
          // the saddle in a tight turn): right = up x forward, flattened.
          right.crossVectors(w.saddleUp, /** @type {any} */ (w).saddleFwd).setY(0);
          if (right.lengthSq() < 1e-6) right.set(Math.cos(w.heading), 0, -Math.sin(w.heading));
          right.normalize();
          // Land at saddle + right * (R + 6) on the side with more room from rock.
          const out = DISMOUNT_OUT;
          const la = world.rockDistance(w.saddle.x + right.x * out, w.saddle.z + right.z * out);
          const lb = world.rockDistance(w.saddle.x - right.x * out, w.saddle.z - right.z * out);
          dismountSide = la >= lb ? 1 : -1;
          saddleSeat(dismountStart);
          dismountEnd.copy(w.saddle).addScaledVector(right, dismountSide * out);
          dismountEnd.y = world.heightAt(dismountEnd.x, dismountEnd.z);
          break;
        }
        case '_dismounted': {
          const w = ctx.state.worm;
          const p = ctx.state.player;
          wormVel.copy(/** @type {any} */ (w).saddleFwd).setY(0);
          if (wormVel.lengthSq() < 1e-6) wormVel.set(Math.sin(w.heading), 0, Math.cos(w.heading));
          wormVel.normalize().multiplyScalar(w.speed);
          right.crossVectors(w.saddleUp, /** @type {any} */ (w).saddleFwd).setY(0);
          if (right.lengthSq() < 1e-6) right.set(Math.cos(w.heading), 0, -Math.sin(w.heading));
          right.normalize();
          p.velocity.copy(wormVel).multiplyScalar(0.3).addScaledVector(right, dismountSide * 2);
          p.onGround = true;
          ctx.state.mode = 'foot';
          ctx.systems.camera?.setMode?.('foot');
          worm()?.setRidden?.(false);
          worm()?.setPhase?.('idle');
          break;
        }
        default:
          break;
      }
      if (ev.type[0] !== '_') events.emit(ev.type, ev.payload);
    }
  }

  function mountAnim() {
    const t = machine.state.t;
    const p = ctx.state.player;
    const w = ctx.state.worm;
    const T = ride.tether;
    ride.mountT = Math.min(1, t / MOUNT_TIME);
    saddleSeat(seat);
    T.a.copy(p.position).addScaledVector(UP, 1.4);
    if (t < 0.25) {
      T.b.lerpVectors(T.a, w.saddle, easeOutCubic(t / 0.25));
      T.slack = 0.08;
    } else if (t < 0.4) {
      const k = (t - 0.25) / 0.15;
      T.b.copy(w.saddle);
      T.slack = 0.08 * (1 - k);
      tmp.subVectors(w.saddle, tugStart).setY(0);
      const len = tmp.length();
      if (len > 1e-3) p.position.copy(tugStart).addScaledVector(tmp, (0.3 * k) / len);
    } else {
      if (!flightStarted) {
        flightStarted = true;
        p0.copy(p.position);
        yawStart = p.yaw;
      }
      const tau = easeInOutCubic(Math.min(1, (t - FLIGHT_T0) / (MOUNT_TIME - FLIGHT_T0)));
      ctrl.addVectors(p0, seat).multiplyScalar(0.5);
      // Arc about 20 m above the chord at full tether range.
      ctrl.y += 6 + (14 / MOUNT_RANGE) * p0.distanceTo(seat);
      bezier(p.position, p0, ctrl, seat, tau);
      T.b.copy(w.saddle);
      T.slack = 0;
      const k = THREE.MathUtils.clamp((t - (MOUNT_TIME - 0.5)) / 0.5, 0, 1);
      const target = yawFromHeading(w.heading);
      const d = Math.atan2(Math.sin(target - yawStart), Math.cos(target - yawStart));
      p.yaw = yawStart + d * k;
    }
    p.velocity.set(0, 0, 0);
    p.onGround = false;
  }

  function dismountAnim() {
    const k = Math.min(1, machine.state.t / DISMOUNT_TIME);
    const p = ctx.state.player;
    ctrl.addVectors(dismountStart, dismountEnd).multiplyScalar(0.5);
    ctrl.y = Math.max(dismountStart.y, dismountEnd.y) + 1.5;
    bezier(p.position, dismountStart, ctrl, dismountEnd, k * k);
  }

  /**
   * Debug: summon a Waker on sand `distance` metres away and wait for it.
   * @param {{ distance?: number }} [opts]
   * @returns {boolean}
   */
  function summonNow({ distance = 3 * AI.PASS_OFFSET + WORM.MIN_RADIUS } = {}) {
    const w = worm();
    if (!w || !w.spawnApproach) return false;
    const ok = w.spawnApproach(ctx.state.player.position, { distance, sandOnly: true });
    if (!ok) return false;
    machine.state.phase = 'waiting';
    machine.state.t = 0;
    return true;
  }

  /** Debug: mount instantly (spawns a Waker circling at AI.ORBIT_R if none). */
  function mountNow() {
    const w = worm();
    if (!w) return;
    if (!ctx.state.worm.present) w.spawnNear?.(ctx.state.player.position, AI.ORBIT_R);
    if (ctx.state.mode === 'title') ctx.state.mode = 'foot';
    apply(machine.mountNow());
  }

  if (ctx.debug) {
    ctx.debug.summon = summonNow;
    ctx.debug.mount = mountNow;
  }

  const offLeave = events.on('worm:leave', () => {
    if (queuedSummon) {
      // Spawn the new one on the next ride update (not inside the sim's event drain).
      queuedSummon = false;
      summonAfterLeave = true;
      return;
    }
    apply(machine.wormLeft());
  });
  // Once the tutorial is done it no longer says "Wait. Watch the sand.": a short line here.
  const offSummoned = events.on('worm:summoned', () => {
    if (tutorialDone()) events.emit('ui:toast', { text: 'The sand answers. Wait for it.' });
  });

  return {
    machine,
    summonNow,
    mountNow,
    /** @param {number} dt */
    update(dt) {
      const mode = ctx.state.mode;
      if (mode === 'title' || mode === 'paused' || mode === 'map') return;
      const w = ctx.state.worm;
      const p = ctx.state.player;
      const phase = machine.state.phase;
      inp.hornDown = input.down('KeyF') && (phase === 'foot' || phase === 'waiting' || phase === 'horn');
      inp.use = input.pressed('KeyE');
      inp.surface = p.surface;
      inp.wormPresent = w.present;
      inp.wormPhase = w.phase;
      inp.wormSub = /** @type {any} */ (w).sub || '';
      inp.saddleDist = w.present ? p.position.distanceTo(w.saddle) : Infinity;
      inp.emergence = w.emergence;
      inp.speed = w.speed;
      inp.rear = /** @type {any} */ (w).rear || 0;
      // rockDistance is a ring search: only evaluate it on the frame the horn completes.
      if (phase === 'horn' && machine.state.t + dt >= HORN_TIME) {
        inp.surface = world.surfaceAt(p.position.x, p.position.z);
        inp.rockDistance = world.rockDistance(p.position.x, p.position.z);
      }
      if (summonAfterLeave) {
        summonAfterLeave = false;
        if (worm()?.spawnApproach && worm().spawnApproach(p.position)) {
          inp.wormPresent = true;
        } else {
          pending = true;
        }
      }
      apply(machine.update(dt, inp));
      if (pending) {
        pending = false;
        apply(machine.summonFailed());
      }

      ride.phase = machine.state.phase;
      if (ride.phase === 'mounting') mountAnim();
      else if (ride.phase === 'riding') placeOnSaddle();
      else if (ride.phase === 'dismounting') dismountAnim();
      if (ride.phase === 'riding' || ride.phase === 'mounting' || ride.phase === 'dismounting') {
        updateLean(dt);
        if (w.present) updateQuat();
      } else {
        ride.lean.lat = 0;
        ride.lean.lon = 0;
        leanVLat = 0;
        leanVLon = 0;
      }
      updateTetherMesh();
    },
    dispose() {
      offLeave();
      offSummoned();
      scene.remove(tether);
      tGeo.dispose();
      tMat.dispose();
    },
  };
}
