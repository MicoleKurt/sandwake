/**
 * Riding (spec wp1-waker section 6 and 8.2).
 *
 * `createRideMachine()` is the pure state machine (foot, horn, waiting, mounting, riding,
 * dismounting): plain numbers and booleans in, a list of events out. Event types that start
 * with '_' are internal actions for the system and are not forwarded to `ctx.events`.
 *
 * `createRideSystem(ctx)` feeds the machine from input, world and `ctx.state.worm`, talks to
 * `ctx.systems.worm` through its public methods, animates the tether mount and dismount
 * slide, seats the player and drives the rider lean pendulum. The two hooked reins are drawn by
 * rideRig/rideRigSystem.js, which also fills `ride.lines` and mirrors the right rein into
 * `ride.tether`. It writes `ctx.state.ride = { phase, t, lean, quat, tether, mountT, lines,
 * dismount }`; `dismount` is `{ side, landing, yaw, k, root, up }` (side +1 the Caller's right,
 * docs/notes/v2-play.md 2) and is only meaningful while the phase is 'dismounting'.
 * @module game/ride
 */
import * as THREE from 'three';
import { MOUNT_RANGE as WORM_MOUNT_RANGE, DISMOUNT_OUT, AI, WORM } from '../worm/wormSim.js';
import {
  RELEASE, LAND_TURN, SECTION, callerRight, wantedSide, chooseSide, landingBlocked,
  createDismountPath, planDismountPath, dismountPathAt, dismountEase,
} from '../rideRig/dismountSide.js';
import { dismountTurn } from '../rideRig/dismountPose.js';
import { hideGap } from '../rideRig/footing.js';

export const HORN_TIME = 1.8;
/**
 * The call is three stomps of the right heel, one every 0.6 s; the third is the call
 * (spec v2-call-and-ride A.2). The phase keeps its old name `horn`.
 */
export const STOMP_TIMES = Object.freeze([0.6, 1.2, 1.8]);
/** Horizontal speed (m/s) that cancels a call once the feet should be planted (fallback). */
export const CALL_MOVE_CANCEL = 1.5;
/**
 * Seconds after which that speed cancels. The feet plant from the first frame, and the player brakes
 * a full run (8.2 m/s) at 14 m/s^2 while calling: under 1.5 m/s after 0.48 s, one frame later at 20 fps.
 */
export const CALL_PLANT_TIME = 0.55;
/** Tether: 0.4 s cast and tug, then a 1.8 s flight. */
export const MOUNT_TIME = 2.2;
const FLIGHT_T0 = 0.4;
/**
 * 0.15 s letting go, then the slide down the flank to the sand: 30 m of way from a saddle about
 * 20 m up, so much under 1.6 s it reads as a fall.
 */
export const DISMOUNT_TIME = 1.6;
/** Share of the Waker's speed he still has along it when his boots meet the sand. */
const LAND_KEEP = 0.3;
/** Mean share of that speed over the way down (it falls evenly from all of it to LAND_KEEP). */
const MEAN_KEEP = 0.5 + 0.5 * LAND_KEEP;
export const HORN_COOLDOWN_OK = 20;
export const HORN_COOLDOWN_FAIL = 3;
export const MOUNT_RANGE = WORM_MOUNT_RANGE;
export const DISMOUNT_SPEED = 12;
/** Seconds after a mount before E dismounts (a tap left over from the tether is ignored). */
export const DISMOUNT_ARM = 2;

/**
 * Toast text for a call the ground did not carry (the name is kept from the horn).
 * @param {string} reason
 */
export function hornToast(reason) {
  if (reason === 'near-rock' || reason === 'close') return 'Too close to rock. Stomp on open sand, well away from it.';
  if (reason === 'rock' || reason === 'surface') return 'Rock carries nothing. Stomp on open sand.';
  if (reason === 'cooldown') return 'Not yet. Let the last call fade.';
  return 'The ground will not carry it here.';
}

/** The dismount prompt (the tutorial shows the same words). */
export const DISMOUNT_TEXT = 'Dismount. Hold A or D to choose the side';

/** Toast for a side he asked for and cannot have. @param {string} why */
export function sideToast(why) {
  if (why === 'water') return 'Water on that side.';
  if (why === 'steep') return 'Too steep on that side.';
  return 'Rock on that side.';
}

const MOUNT_PHASES = new Set(['circle', 'idle']);

/**
 * @typedef {Object} RideInput
 * @property {boolean} hornDown     F held
 * @property {boolean} [grounded]   feet on the ground (the call starts only there; leaving it cancels)
 * @property {number} [hSpeed]      the Caller's horizontal speed, m/s (moving during a call cancels it)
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
  const state = { phase: 'foot', t: 0, cooldown: 0, toastCool: 0, prompt: '', returnPhase: 'foot', armed: false, stomps: 0, latch: false };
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

  /** Cheap look-ahead for stomps 1 and 2: the ground answers before the full search runs. */
  function stompOk(inp) {
    return state.cooldown <= 0 && (inp.surface === 'sand' || inp.surface === 'salt');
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
    // After a call ends (answered, refused or cancelled) F must be let go before the next:
    // a held key does not start the Caller stomping again.
    if (!inp.hornDown) state.latch = false;
    switch (state.phase) {
      case 'foot':
      case 'waiting': {
        if (state.phase === 'waiting' && !inp.wormPresent) {
          setPrompt('', '');
          go('foot');
          break;
        }
        if (inp.hornDown && !state.latch && inp.grounded !== false) {
          setPrompt('', '');
          state.returnPhase = state.phase;
          state.stomps = 0;
          out.push({ type: 'horn:start' });
          go('horn');
          break;
        }
        if (state.phase === 'waiting') {
          const ready = mountReady(inp);
          setPrompt(ready ? 'tether' : '', 'Throw the hooks');
          if (ready && inp.use) {
            setPrompt('', '');
            out.push({ type: 'ride:mount:start' });
            go('mounting');
          }
        }
        break;
      }
      case 'horn': {
        // Released, off the ground, or walking off once the feet should be planted: cancel.
        const moved = (inp.hSpeed ?? 0) > CALL_MOVE_CANCEL && state.t > CALL_PLANT_TIME;
        if (state.t < HORN_TIME && (!inp.hornDown || inp.grounded === false || moved)) {
          state.latch = !!inp.hornDown;
          out.push({ type: 'horn:cancel' });
          go(state.returnPhase);
          break;
        }
        // Stomps 1 and 2 by crossing their times (a long frame cannot skip one).
        while (state.stomps < 2 && state.t >= STOMP_TIMES[state.stomps]) {
          state.stomps++;
          out.push({ type: 'call:stomp', payload: { n: state.stomps, ok: stompOk(inp) } });
        }
        if (state.t >= HORN_TIME) {
          const reason = hornResult(inp);
          const ok = reason === '';
          state.stomps = 3;
          state.latch = true;
          out.push({ type: 'call:stomp', payload: { n: 3, ok } });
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
        // Dismounting is armed 2 s into the ride. Until then E does nothing and no prompt shows.
        // v2-join: always 2 s. It was also armed by any speed over DISMOUNT_SPEED, and a circling
        // Waker can carry that much at the landing: a stray E then threw the Caller off again as
        // it slowed (play-test hook-mount, two runs of six).
        if (state.t >= DISMOUNT_ARM) state.armed = true;
        const slow = inp.speed < DISMOUNT_SPEED;
        setPrompt(slow && state.armed ? 'dismount' : '', DISMOUNT_TEXT);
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
/** Dust off the hide where he slides. */
const SCRAPE = { count: 3, size0: 0.4, size1: 1.7, alpha: 0.1, speed: 0.8, up: 0.6 };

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
 * Ride system: the call, summon, the hooked mount, seat, dismount, lean.
 * @param {import('../main.js').Ctx} ctx
 */
export function createRideSystem(ctx) {
  const { events, input, world } = ctx;
  const machine = createRideMachine();

  const ride = {
    phase: 'foot',
    lean: { lat: 0, lon: 0 },
    quat: new THREE.Quaternion(),
    tether: { active: false, a: new THREE.Vector3(), b: new THREE.Vector3(), slack: 0 },
    mountT: 0,
    /** Phase clock (the stomp pose and the hook rig read one clock). */
    t: 0,
    /** The way down: side, landing point and facing, phase share, his boots and the hide under them. */
    dismount: { side: 1, landing: new THREE.Vector3(), yaw: 0, k: 0, root: new THREE.Vector3(), up: new THREE.Vector3(0, 1, 0) },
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

  const fwd = new THREE.Vector3();
  const basis = new THREE.Matrix4();
  const xAxis = new THREE.Vector3();
  const zAxis = new THREE.Vector3();
  const leanQ = new THREE.Quaternion();
  const euler = new THREE.Euler();
  // The way down, planned once when he lets go (world-fixed section frame at the saddle).
  const D = ride.dismount;
  const way = createDismountPath();
  const wp = { x: 0, y: 0, on: 0, nx: 0, ny: 1 };
  /** His right and the Waker's way on the ground (level unit vectors). */
  const flatR = new THREE.Vector3();
  const flatF = new THREE.Vector3();
  const secO = new THREE.Vector3();
  const secR = new THREE.Vector3();
  const secU = new THREE.Vector3();
  const secF = new THREE.Vector3();
  const seen = /** @type {number[]} */ ([]);
  /** The Waker's speed when he lets go, and the metres that carries him along on the way. */
  let speed0 = 0;
  let carry = 0;
  let scrape = 0;
  let sliding = false;
  /** Metres his boots are moved off the planned way onto the drawn hide, and the hide's normal. */
  let hideLift = 0;
  const hideN = new THREE.Vector3(0, 1, 0);
  let forcedSide = 0;
  let heldSide = 0;
  const ground = {
    heightAt: world.heightAt,
    surfaceAt: world.surfaceAt,
    rockDistance: world.rockDistance,
    normalY: (x, z) => world.normalAt(x, z, tmp).y,
    standAt: (x, z) => ctx.systems.scatter?.groundAt?.(x, z) ?? -Infinity,
    propNear: (x, z, r) => (ctx.systems.dressing?.obstaclesNear?.(x, z, r, seen) ?? 0) > 0,
  };
  let flightStarted = false;
  const tugStart = new THREE.Vector3();
  let yawStart = 0;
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

  function worm() {
    return ctx.systems.worm;
  }

  function saddleSeat(out) {
    const w = ctx.state.worm;
    return out.copy(w.saddle).addScaledVector(w.saddleUp, 0.9);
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
    // The Caller leans a beat before the Waker's own turn arrives: 0.1 rad of roll per unit of
    // (low-passed) steer from the hook rig (v2-call-and-ride B.5).
    const ant = 0.1 * (ctx.systems.rideRig?.steer ?? 0);
    euler.set(ride.lean.lon, 0, ride.lean.lat + ant, 'XYZ');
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

  /** Where he comes down on `side` (his boots), into `out`. */
  function landingOn(side, out) {
    const w = ctx.state.worm;
    out.copy(w.saddle).addScaledVector(flatR, side * DISMOUNT_OUT).addScaledVector(flatF, carry);
    out.y = Math.max(world.heightAt(out.x, out.z), ground.standAt(out.x, out.z));
    return out;
  }

  /**
   * Choose the side and fill `ride.dismount` (docs/notes/v2-play.md 2.2): a held A or D, else the
   * camera's side, else his right; a blocked side gives way to the other.
   * @param {boolean} say tell the player when the side he holds is blocked
   */
  function pickSide(say) {
    const w = /** @type {any} */ (ctx.state.worm);
    callerRight(w.saddleFwd, w.saddleUp, w.heading, flatR);
    flatF.set(flatR.z, 0, -flatR.x);
    speed0 = w.speed;
    carry = speed0 * (DISMOUNT_TIME - RELEASE) * MEAN_KEEP;
    const cam = ctx.camera?.position;
    const camRight = cam ? (cam.x - w.saddle.x) * flatR.x + (cam.z - w.saddle.z) * flatR.z : 0;
    const mx = input.move?.x ?? 0;
    if (Math.abs(mx) > 0.3) heldSide = mx > 0 ? 1 : -1;
    const want = forcedSide || wantedSide(heldSide, camRight);
    const footY = world.heightAt(w.saddle.x, w.saddle.z);
    landingOn(1, tmp2);
    const rRoom = world.rockDistance(tmp2.x, tmp2.z);
    const rWhy = landingBlocked(ground, tmp2.x, tmp2.z, flatR.x, flatR.z, footY);
    landingOn(-1, tmp2);
    const lRoom = world.rockDistance(tmp2.x, tmp2.z);
    const lWhy = landingBlocked(ground, tmp2.x, tmp2.z, -flatR.x, -flatR.z, footY);
    D.side = forcedSide || chooseSide(want, rWhy !== '', lWhy !== '', rRoom, lRoom);
    if (say && heldSide && D.side !== heldSide) events.emit('ui:toast', { text: sideToast(heldSide > 0 ? rWhy : lWhy) });
    landingOn(D.side, D.landing);
    // The figure faces -z at yaw 0; a turn to his right lowers the heading.
    D.yaw = yawFromHeading(Math.atan2(flatF.x, flatF.z)) - D.side * LAND_TURN;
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
            if (tutorialDone()) events.emit('ui:toast', { text: 'It feels you. It turns back.' });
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
          heldSide = 0;
          sliding = false;
          yawStart = ctx.state.player.yaw;
          pickSide(false);
          D.k = 0;
          D.root.copy(ctx.state.worm.saddle);
          D.up.copy(ctx.state.worm.saddleUp);
          ev.payload = { side: D.side };
          break;
        }
        case '_dismounted': {
          // On the sand, still moving a little outward and along with the Waker.
          const p = ctx.state.player;
          p.position.copy(D.landing);
          p.yaw = D.yaw;
          p.velocity.copy(flatF).multiplyScalar(LAND_KEEP * speed0).addScaledVector(flatR, D.side * 2);
          p.onGround = true;
          forcedSide = 0;
          ctx.state.mode = 'foot';
          ctx.systems.camera?.setMode?.('foot');
          worm()?.setRidden?.(false);
          worm()?.setPhase?.('idle');
          events.emit('player:land', { speed: 6 });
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

  /**
   * Put his boots on the hide as it is drawn: it swells up to half a metre round the rest section
   * the way is planned on. On the hide they follow it both ways; off it only out of it.
   * @param {number} on 0 on the back to 1 where he leaves the hide, then to 2 on the sand
   */
  function onHide(on) {
    const spine = worm()?.spine;
    if (!spine) return;
    const out = -hideGap(spine, D.root, hideN);
    if (on <= 1) hideLift = out;
    const left = Math.max(0, 2 - on);
    D.root.addScaledVector(hideN, on <= 1 ? out : Math.max(out, hideLift * left * left));
  }

  function dismountAnim() {
    const t = machine.state.t;
    const p = ctx.state.player;
    const w = /** @type {any} */ (ctx.state.worm);
    D.k = Math.min(1, t / DISMOUNT_TIME);
    p.velocity.set(0, 0, 0);
    if (t < RELEASE) {
      // Letting go: still on the back.
      saddleSeat(p.position);
      D.root.copy(w.saddle);
      D.up.copy(w.saddleUp);
      onHide(0);
      p.yaw = yawStart;
      return;
    }
    if (!sliding) {
      // The keys once more (E, then A or D), then the way is fixed in the world.
      sliding = true;
      pickSide(true);
      // The body's own section at the saddle (it may stand rolled or nose up on a dune).
      secF.copy(w.saddleFwd).normalize();
      secU.copy(w.saddleUp);
      secR.crossVectors(secF, secU).normalize();
      secO.copy(w.saddle).addScaledVector(secU, -SECTION.b);
      // The frame he lets go in is part of the way already: from where the saddle was at RELEASE.
      secO.addScaledVector(secF, -speed0 * (t - RELEASE));
      tmp2.subVectors(D.landing, secO);
      planDismountPath(way, D.side * tmp2.dot(secR), tmp2.dot(secU));
      carry = tmp2.dot(secF);
      ctx.systems.camera?.setMode?.('foot');
      // The hand that trails on the hide raises a little dust.
      if (ctx.quality?.preset !== 'low') scrape = 6;
    }
    const s = Math.min(1, (t - RELEASE) / (DISMOUNT_TIME - RELEASE));
    dismountPathAt(way, dismountEase(s), wp);
    const along = (carry * (s - 0.5 * (1 - LAND_KEEP) * s * s)) / MEAN_KEEP;
    D.root
      .copy(secO)
      .addScaledVector(secR, D.side * wp.x)
      .addScaledVector(secU, wp.y)
      .addScaledVector(secF, along);
    D.up.set(0, 0, 0).addScaledVector(secR, D.side * wp.nx).addScaledVector(secU, wp.ny).lerp(UP, Math.max(0, wp.on - 1)).normalize();
    // Sand banked against the flank.
    const g = world.heightAt(D.root.x, D.root.z);
    if (D.root.y < g) D.root.y = g;
    // The seat point leaves the rest saddle for the drawn hide without a step (the camera reads it).
    p.position.copy(D.root);
    onHide(wp.on);
    p.position.lerp(D.root, THREE.MathUtils.smoothstep(s, 0, 0.3)).addScaledVector(D.up, 0.9 * (1 - s));
    if (wp.on <= 1 && scrape > 0 && wp.on * 7 > 7 - scrape) {
      scrape--;
      ctx.systems.particles?.emit?.('dust', D.root, null, SCRAPE);
    }
    // The seat point sinks to his boots on the way (the camera and the rig read it).
    const base = yawFromHeading(Math.atan2(flatF.x, flatF.z));
    const target = base - D.side * dismountTurn(D.k, LAND_TURN);
    const turn = Math.atan2(Math.sin(target - yawStart), Math.cos(target - yawStart));
    p.yaw = yawStart + turn * THREE.MathUtils.smoothstep(D.k, 0, 0.3);
    p.onGround = false;
  }

  /** `ride.quat` on the way down: upright on the hide's slope, turned to the figure's yaw. */
  function dismountQuat() {
    zAxis.set(Math.sin(ctx.state.player.yaw), 0, Math.cos(ctx.state.player.yaw));
    xAxis.crossVectors(D.up, zAxis).normalize();
    zAxis.crossVectors(xAxis, D.up).normalize();
    basis.makeBasis(xAxis, D.up, zAxis);
    ride.quat.setFromRotationMatrix(basis);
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

  /** Debug hold of a mount or dismount at a fixed phase time (views), or null. */
  let hold = /** @type {null | { phase: string, t: number, left: number }} */ (null);
  /**
   * Debug: hold the mount ('mounting') or the dismount ('dismounting') at phase time `t`
   * (null releases; a hold releases itself after 30 s).
   * @param {string|null} phase @param {number} [t]
   * @param {number} [side] dismount: force the side (+1 his right, -1 his left)
   */
  function rideHold(phase, t = 0, side = 0) {
    if (!phase) {
      hold = null;
      return;
    }
    const w = worm();
    if (!w) return;
    if (ctx.state.mode === 'title') ctx.state.mode = 'foot';
    if (phase === 'mounting') {
      if (machine.state.phase !== 'mounting') {
        if (!ctx.state.worm.present) w.spawnNear?.(ctx.state.player.position, 45);
        machine.state.phase = 'mounting';
        machine.state.t = 0;
        apply([{ type: 'ride:mount:start' }]);
      }
    } else if (phase === 'dismounting') {
      if (machine.state.phase !== 'dismounting') {
        if (machine.state.phase !== 'riding') mountNow();
        machine.state.phase = 'dismounting';
        machine.state.t = 0;
        forcedSide = side;
        apply([{ type: 'ride:dismount' }]);
      }
    }
    hold = { phase, t, left: 30 };
  }

  if (ctx.debug) {
    ctx.debug.summon = summonNow;
    ctx.debug.mount = mountNow;
    /** @type {any} */ (ctx.debug).rideHold = rideHold;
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
      inp.grounded = !!p.onGround;
      inp.hSpeed = Math.hypot(p.velocity.x, p.velocity.z);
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
      if (hold) {
        hold.left -= dt;
        if (hold.left <= 0) hold = null;
        else {
          machine.state.phase = hold.phase;
          machine.state.t = hold.t - dt;
        }
      }
      apply(machine.update(dt, inp));
      if (pending) {
        pending = false;
        apply(machine.summonFailed());
      }

      ride.phase = machine.state.phase;
      ride.t = machine.state.t;
      if (ride.phase === 'mounting') mountAnim();
      else if (ride.phase === 'riding') placeOnSaddle();
      else if (ride.phase === 'dismounting') dismountAnim();
      if (ride.phase === 'riding' || ride.phase === 'mounting' || ride.phase === 'dismounting') {
        updateLean(dt);
        if (ride.phase === 'dismounting' && sliding) dismountQuat();
        else if (w.present) updateQuat();
      } else {
        ride.lean.lat = 0;
        ride.lean.lon = 0;
        leanVLat = 0;
        leanVLon = 0;
      }
    },
    dispose() {
      offLeave();
      offSummoned();
    },
  };
}
