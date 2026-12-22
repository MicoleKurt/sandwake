/**
 * Third-person camera.
 *
 * Modes:
 * - 'foot': spring arm behind the player with pointer-lock orbit and terrain collision.
 * - 'ride': heavy chase camera on the Waker (spec wp1-waker 8.1, rough values for the
 *   420 m animal, docs/specs/waker-scale.md; track (b) refines them and adds the saddle
 *   view): 64-74 m behind the saddle, 24-21 degrees elevation (26-30 m above it), offset
 *   12 m to the outside of the turn, looking ~70 m ahead of the saddle toward the head;
 *   FOV about 62 at cruise to 80 at surge. The mouse wheel zooms out to a 125-150 m wide
 *   framing. Mount/exit blends swing up through a 30 m arc. Critically damped heading follow (wn 2.4), position springs
 *   (3.5 horizontal, 2.0 vertical) with velocity feed-forward, roll into turns, mouse orbit
 *   that recentres, terrain-aware arm.
 * - 'mount': ride camera blended in from the pose at mount start over the tether time
 *   (smootherstep, quaternion slerp). Leaving the ride blends back to the foot camera, which
 *   follows the Caller down the flank from the moment he lets go (ride.js) and, once he is on the
 *   sand, swings EXIT_TURN round toward the side he got off on (v2-play).
 * While `ctx.state.mode === 'title'` the camera slowly orbits a vista over First Camp.
 *
 * Shake is a trauma model (amplitude = trauma^2) with value-noise channels; Waker events
 * add trauma with their own frequency and decay. `shake(amount)` adds generic trauma.
 * @module player/camera
 */
import * as THREE from 'three';
import { FIRST_CAMP, WATER_LEVEL } from '../world/heightfield.js';
import { WORM, speed01 } from '../worm/wormSim.js';
import { MOUNT_TIME } from '../game/ride.js';
import { phoneCloser, rideFraming } from '../rideRig/rideFraming.js'; // v2-callride: rider framing

const SENSITIVITY = 0.0022;
const FOOT_ARM = 5.4;
const FOOT_HEIGHT = 1.55;
const PITCH_MIN = -1.2;
const PITCH_MAX = 0.75;
const CLEARANCE = 0.45;
const DEG = Math.PI / 180;
const MOUNT_BLEND = MOUNT_TIME;
const EXIT_BLEND = 1.2;
/** Peak height (metres) of the arc the camera swings through during a mount/exit blend. */
const BLEND_ARC = 30;
/** The same for the exit: the camera already stands over the back and comes down beside it. */
const EXIT_ARC = 5;
/** Getting off, the camera has to go over the shoulder of the back with him: quicker. */
const DISMOUNT_BLEND = 0.95;
/** After a dismount the view turns this far outward (radians) over about EXIT_TURN_TIME s. */
const EXIT_TURN = 0.35;
const EXIT_TURN_TIME = 0.9;
/** Extra arm length while breaching, metres. */
const BREACH_ARM = 20;

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function smootherstep(x) {
  const t = Math.min(1, Math.max(0, x));
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function wrap(a) {
  return a - Math.PI * 2 * Math.floor((a + Math.PI) / (Math.PI * 2));
}

/** Smooth 1D value noise in -1..1. */
function vnoise(x) {
  const i = Math.floor(x);
  const f = x - i;
  const h0 = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  const h1 = Math.sin((i + 1) * 127.1 + 311.7) * 43758.5453;
  const a = (h0 - Math.floor(h0)) * 2 - 1;
  const b = (h1 - Math.floor(h1)) * 2 - 1;
  const u = f * f * (3 - 2 * f);
  return a + (b - a) * u;
}

/**
 * @param {import('../main.js').Ctx} ctx
 */
export function createCameraSystem(ctx) {
  const { camera, input, settings, world, events } = ctx;
  let mode = 'foot';
  let yaw = FIRST_CAMP.yaw;
  let pitch = 0.12;
  let arm = FOOT_ARM;
  let fov = 62;
  const focus = new THREE.Vector3(FIRST_CAMP.x, FIRST_CAMP.y + FOOT_HEIGHT, FIRST_CAMP.z);
  const target = new THREE.Vector3();
  const desired = new THREE.Vector3();
  const probe = new THREE.Vector3();
  let snap = true;

  // Ride camera state.
  const ride = {
    snap: true,
    head: 0,
    headV: 0,
    orbitYaw: 0,
    orbitPitch: 0,
    mouseIdle: 99,
    arm: 45,
    armV: 0,
    breachExtra: 0,
    fov: 78,
    fovV: 0,
    fovKick: 0,
    roll: 0,
    lookY: 0,
    lat: 6,
    latV: 0,
    latSide: 1,
    zoom: 0,
    pos: new THREE.Vector3(),
    vel: new THREE.Vector3(),
    prevDesired: new THREE.Vector3(),
    look: new THREE.Vector3(),
  };
  const pivot = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const camFwd = new THREE.Vector3();
  const rfOut = { dist: 0, el: 0, lat: 0, ahead: 0, below: 0, fov: 0, w: 0 }; // v2-callride
  let lookUp = 0;

  // Mouse wheel: ride camera zoom (0 = close chase framing, 1 = wide 40-55 m framing).
  const canvas = /** @type {any} */ (ctx).renderer?.domElement;
  /** @param {WheelEvent} e */
  const onWheel = (e) => {
    if (mode === 'foot') return;
    ride.zoom = Math.min(1, Math.max(0, ride.zoom + Math.sign(e.deltaY) * 0.25));
  };
  if (canvas && canvas.addEventListener) canvas.addEventListener('wheel', onWheel, { passive: true });

  // Blend between poses on mode changes.
  const blendPos = new THREE.Vector3();
  const blendQuat = new THREE.Quaternion();
  const tmpQ = new THREE.Quaternion();
  let blendFov = 62;
  let blendT = 1;
  let blendDur = 1;
  let blendArc = BLEND_ARC;
  /** The blend is a dismount: the view stays on the Caller from wherever the camera is. */
  let blendWatch = false;
  /** Turn still to make after a dismount, radians (a look with the mouse ends it). */
  let exitTurn = 0;

  // Shake.
  let trauma = 0;
  let traumaDecay = 1;
  let traumaFreq = 6;
  let shakePhase = 0;
  let swayPhase = 0;

  /**
   * @param {number} amount trauma to add
   * @param {number} freq Hz
   * @param {number} decay seconds to fade the added amount
   * @param {boolean} [asMax] set trauma to max(trauma, amount) instead of adding
   */
  function addTrauma(amount, freq, decay, asMax) {
    trauma = Math.min(1.2, asMax ? Math.max(trauma, amount) : trauma + amount);
    traumaFreq = freq;
    traumaDecay = Math.max(0.2, trauma / decay);
  }

  const offs = [
    events.on('game:start', () => {
      yaw = ctx.state.player.yaw;
      pitch = 0.12;
      snap = true;
    }),
    events.on('player:teleport', () => {
      snap = true;
      ride.snap = true;
    }),
    events.on('worm:surge:start', () => {
      addTrauma(0.35, 5, 0.5);
      ride.fovKick = 2;
    }),
    events.on('worm:breach:start', () => addTrauma(0.3, 4, 0.6)),
    events.on('worm:breach:land', (e) => addTrauma(0.9 * ((e && e.intensity) || 1), 9, 0.8, true)),
    events.on('worm:collide', (e) => addTrauma(0.8 * ((e && e.intensity) || 1), 12, 0.6, true)),
  ];

  /** Lowest allowed camera height: terrain, or the oasis surface (single-sided from above). */
  function floorAt(x, z) {
    // Include pavement and formation aprons (scatter), which stand above the heightfield.
    const h = Math.max(world.heightAt(x, z), ctx.systems?.scatter?.groundAt?.(x, z) ?? -Infinity);
    const top = world.surfaceAt(x, z) === 'water' ? Math.max(h, WATER_LEVEL) : h;
    return top + CLEARANCE;
  }

  /** Spring arm: shorten so no point along the arm dips under the terrain or water, or enters a tower. */
  function armLength(from, dirX, dirY, dirZ, maxLen) {
    let len = maxLen;
    const solidAt = ctx.systems?.beacons?.solidAt;
    if (solidAt)
      for (let s = 0.4; s <= maxLen; s += 0.2)
        if (solidAt(from.x + dirX * s, from.y + dirY * s, from.z + dirZ * s)) {
          len = maxLen = Math.max(0.8, s - 0.2);
          break;
        }
    for (let i = 1; i <= 6; i++) {
      const s = (i / 6) * maxLen;
      probe.set(from.x + dirX * s, from.y + dirY * s, from.z + dirZ * s);
      if (probe.y < floorAt(probe.x, probe.z)) {
        len = Math.max(0.8, s - maxLen / 6);
        break;
      }
    }
    // realism hook (v2-structures): walls shorten the arm, so the camera never sits inside one.
    const cl = ctx.systems.dressing?.clearLength;
    return cl ? Math.min(len, cl(from.x, from.y, from.z, dirX, dirY, dirZ, len)) : len;
  }

  /** Title: the menus system owns the vista pose and FOV; only re-snap on leaving it. */
  function updateTitle() {
    snap = true;
  }

  /** Foot camera pose into camera.position / quaternion; returns the FOV it wants. */
  function updateFoot(dt, lookDx, lookDy) {
    if (exitTurn !== 0) {
      if (lookDx !== 0 || lookDy !== 0) exitTurn = 0;
      else if (ctx.state.mode === 'foot') {
        const st = Math.sign(exitTurn) * Math.min(Math.abs(exitTurn), (EXIT_TURN / EXIT_TURN_TIME) * dt);
        yaw += st;
        exitTurn -= st;
      }
    }
    yaw -= lookDx;
    pitch = Math.min(PITCH_MAX, Math.max(PITCH_MIN, pitch + lookDy));
    target.copy(ctx.state.player.position);
    const v = ctx.state.player.velocity;
    const fovTarget = 62 + Math.min(5, Math.max(0, Math.hypot(v.x, v.z) - 5.5) * 1.4);
    target.y += FOOT_HEIGHT;
    if (snap) {
      focus.copy(target);
      arm = FOOT_ARM;
      snap = false;
    } else {
      focus.lerp(target, 1 - Math.exp(-14 * dt));
    }
    const cp = Math.cos(pitch);
    const dx = Math.sin(yaw) * cp;
    const dy = Math.sin(pitch);
    const dz = Math.cos(yaw) * cp;
    const want = armLength(focus, dx, dy, dz, FOOT_ARM);
    arm = want < arm ? want : arm + (want - arm) * (1 - Math.exp(-3 * dt));
    desired.set(focus.x + dx * arm, focus.y + dy * arm, focus.z + dz * arm);
    const g = floorAt(desired.x, desired.z);
    if (desired.y < g) desired.y = g;
    camera.position.copy(desired);
    camera.lookAt(focus);

    // A rearing Waker: tip the view up so the towering head stays in frame (only when the
    // animal is roughly in front of the camera).
    const w = /** @type {any} */ (ctx.state.worm);
    let want2 = 0;
    if (w.present && (w.rear || 0) > 0.3) {
      camera.getWorldDirection(camFwd);
      const hx = w.position.x - camera.position.x;
      const hy = w.position.y + 4 - camera.position.y;
      const hz = w.position.z - camera.position.z;
      const hd = Math.hypot(hx, hz);
      const fl = Math.hypot(camFwd.x, camFwd.z) || 1;
      const cosA = (hx * camFwd.x + hz * camFwd.z) / (hd * fl || 1);
      if (cosA > 0.4) {
        const elevHead = Math.atan2(hy, hd);
        const elevView = Math.asin(Math.max(-1, Math.min(1, camFwd.y)));
        const half = (fov * DEG) / 2;
        want2 = Math.min(0.75, Math.max(0, elevHead + 5 * DEG - (elevView + half * 0.8))) * smoothstep(0.3, 0.6, w.rear);
      }
    }
    lookUp += (want2 - lookUp) * (1 - Math.exp(-dt / 0.6));
    if (lookUp > 1e-4) camera.rotateX(lookUp);
    fov += (fovTarget - fov) * (1 - Math.exp(-3 * dt));
    return fov;
  }

  /** Ride camera pose into camera.position / quaternion; returns the FOV. */
  function updateRide(dt, lookDx, lookDy) {
    const w = /** @type {any} */ (ctx.state.worm);
    const v = w.speed || 0;
    const s01 = speed01(v);
    const saddle = w.saddle;
    const sf = w.saddleFwd;

    // Mouse orbit with recentring.
    if (lookDx !== 0 || lookDy !== 0) ride.mouseIdle = 0;
    else ride.mouseIdle += dt;
    ride.orbitYaw = wrap(ride.orbitYaw - lookDx);
    ride.orbitPitch += lookDy;
    if (ride.mouseIdle > 2.5 && v > 8) {
      const r = 0.8 * dt;
      ride.orbitYaw -= Math.max(-r, Math.min(r, ride.orbitYaw));
      ride.orbitPitch -= Math.max(-r, Math.min(r, ride.orbitPitch));
    }

    // Close chase framing by default; the wheel blends to the wide framing.
    const z = Math.max(0, ride.zoom * 2 - 1); // v2-callride: zoom 0 is the rider framing, 0.5 the old chase
    const RF = rideFraming(s01, ride.zoom, ride.breachExtra / BREACH_ARM, rfOut, sf?.y ?? 0); // v2-callride
    if (/** @type {any} */ (ctx).input?.mode === 'touch') {
      const closer = phoneCloser(canvas?.clientHeight || 900);
      RF.dist *= closer;
      RF.lat *= closer;
    }
    const baseEl = (((24 + (21 - 24) * s01) * (1 - z) + (22 + (18 - 22) * s01) * z) * (1 - RF.w) + RF.el * RF.w) * DEG; // v2-callride
    ride.orbitPitch = Math.max(-5 * DEG - baseEl, Math.min(55 * DEG - baseEl, ride.orbitPitch));
    const el = baseEl + ride.orbitPitch;
    const breach = w.phase === 'breach';
    ride.breachExtra += ((breach ? BREACH_ARM : 0) - ride.breachExtra) * (1 - Math.exp(-dt / 0.6));
    const dist = ((64 + 10 * s01) * (1 - z) + (125 + 25 * s01) * z) * (1 - RF.w) + RF.dist * RF.w + ride.breachExtra; // v2-callride

    // Lateral offset to the outside of the turn (screen-right when the heading increases,
    // which turns the animal screen-left); keeps its side when running straight.
    const yr = w.yawRate || 0;
    if (yr > 0.04) ride.latSide = 1;
    else if (yr < -0.04) ride.latSide = -1;
    const latT = ride.latSide * ((12 - 4 * z) * (1 - RF.w) + RF.lat * RF.w) * (1 - Math.min(1, Math.abs(ride.orbitYaw) / 0.6)); // v2-callride
    const wl = 1.6;
    if (ride.snap) {
      ride.lat = latT;
      ride.latV = 0;
    }
    ride.latV += (wl * wl * (latT - ride.lat) - 2 * wl * ride.latV) * dt;
    ride.lat += ride.latV * dt;

    if (ride.snap) {
      ride.head = w.heading;
      ride.headV = 0;
    }
    // Critically damped heading follow (wn 2.4).
    const wn = 2.4;
    ride.headV += (wn * wn * wrap(w.heading - ride.head) - 2 * wn * ride.headV) * dt;
    ride.head = wrap(ride.head + ride.headV * dt);
    const yc = ride.head + ride.orbitYaw;

    pivot.set(saddle.x, saddle.y + 2.5, saddle.z);
    const ce = Math.cos(el);
    dir.set(-Math.sin(yc) * ce, Math.sin(el), -Math.cos(yc) * ce);
    // Screen-right of a camera looking along heading yc is (-cos yc, 0, sin yc).
    pivot.x += -Math.cos(yc) * ride.lat;
    pivot.z += Math.sin(yc) * ride.lat;

    // Arm against the terrain: 8 samples, shorten to >= 18 m.
    let want = dist;
    for (let i = 1; i <= 8; i++) {
      const s = (i / 8) * dist;
      const px = pivot.x + dir.x * s;
      const pz = pivot.z + dir.z * s;
      if (pivot.y + dir.y * s < floorAt(px, pz) + 2.05) {
        want = Math.max(18, s - dist / 8);
        break;
      }
    }
    if (ride.snap) {
      ride.arm = want;
      ride.armV = 0;
    }
    const aw = want < ride.arm ? 8 : 1.5;
    ride.armV += (aw * aw * (want - ride.arm) - 2 * aw * ride.armV) * dt;
    ride.arm += ride.armV * dt;
    desired.copy(pivot).addScaledVector(dir, ride.arm);

    // Position springs with horizontal velocity feed-forward.
    if (ride.snap) {
      ride.pos.copy(desired);
      ride.vel.set(0, 0, 0);
      ride.prevDesired.copy(desired);
      ride.lookY = saddle.y;
    }
    const inv = dt > 0 ? 1 / dt : 0;
    const tvx = (desired.x - ride.prevDesired.x) * inv;
    const tvz = (desired.z - ride.prevDesired.z) * inv;
    ride.prevDesired.copy(desired);
    const wh = 3.5;
    // In a breach the vertical spring loosens so the animal climbs in frame.
    const breachK = ride.breachExtra / BREACH_ARM;
    const wv = 2.0 - 1.2 * breachK;
    ride.vel.x += (wh * wh * (desired.x - ride.pos.x) + 2 * wh * (tvx - ride.vel.x)) * dt;
    ride.vel.z += (wh * wh * (desired.z - ride.pos.z) + 2 * wh * (tvz - ride.vel.z)) * dt;
    ride.vel.y += (wv * wv * (desired.y - ride.pos.y) - 2 * wv * ride.vel.y) * dt;
    ride.pos.addScaledVector(ride.vel, dt);
    const g = floorAt(ride.pos.x, ride.pos.z) + 2.05;
    if (ride.pos.y < g) {
      ride.pos.y = g;
      if (ride.vel.y < 0) ride.vel.y = 0;
    }

    // Look-at point ahead of the saddle, below the body line so the head and the leading
    // curve sit in the upper part of the frame; vertical low-passed to keep dune bob out.
    const ahead = ((70 + 10 * s01) * (1 - z) + (60 + 20 * s01) * z) * (1 - RF.w) + RF.ahead * RF.w; // v2-callride
    const below = (-8 * (1 - z) + 10 * z) * (1 - RF.w) + RF.below * RF.w; // v2-callride
    ride.lookY += (saddle.y - ride.lookY) * (1 - Math.exp(-dt / 0.25));
    ride.look.set(saddle.x + sf.x * ahead, ride.lookY + sf.y * ahead + below, saddle.z + sf.z * ahead);
    // ... and the view tips up toward the head.
    if (breachK > 1e-3) ride.look.lerp(w.position, 0.6 * breachK);

    camera.position.copy(ride.pos);
    camera.lookAt(ride.look);

    // Roll into the turn (low-pass 0.6 s).
    const rollT = Math.max(-4 * DEG, Math.min(4 * DEG, ((w.yawRate || 0) / 0.38) * 4 * DEG));
    ride.roll += (rollT - ride.roll) * (1 - Math.exp(-dt / 0.6));
    camera.rotateZ(ride.roll);

    // FOV spring.
    ride.fovKick = Math.max(0, ride.fovKick - (2 / 0.6) * dt);
    const fovNear = 60 + 2 * smoothstep(WORM.V_MIN, WORM.V_CRUISE, v) + 18 * smoothstep(WORM.V_CRUISE, WORM.V_SURGE, v);
    const fovFar = 78 + 14 * smoothstep(WORM.V_MIN, WORM.V_SURGE, v);
    const fovT = Math.min(92, (fovNear * (1 - z) + fovFar * z) * (1 - RF.w) + RF.fov * RF.w + ride.fovKick); // v2-callride
    if (ride.snap) ride.fov = fovT;
    const wf = 3;
    ride.fovV += (wf * wf * (fovT - ride.fov) - 2 * wf * ride.fovV) * dt;
    ride.fov = Math.min(92, ride.fov + ride.fovV * dt);
    ride.snap = false;
    return ride.fov;
  }

  function applyShake(dt, riding) {
    const w = /** @type {any} */ (ctx.state.worm);
    const s01 = speed01(w.speed || 0);
    trauma = Math.max(0, trauma - traumaDecay * dt);
    let floor = 0;
    let floorFreq = 3;
    if (riding) {
      floor = 0.06 + 0.1 * s01;
      if (w.surging) {
        floor = 0.22;
        floorFreq = 5;
      }
    }
    const tr = Math.max(trauma, floor);
    const freq = trauma > floor ? traumaFreq : floorFreq;
    shakePhase += freq * dt;
    const amp = tr * tr;
    if (amp > 1e-5) {
      camera.position.x += amp * 0.35 * vnoise(shakePhase + 11.3);
      camera.position.y += amp * 0.35 * vnoise(shakePhase + 37.9);
      camera.position.z += amp * 0.35 * vnoise(shakePhase + 71.1);
      camera.rotateY(amp * 0.6 * DEG * vnoise(shakePhase + 3.7));
      camera.rotateX(amp * 0.5 * DEG * vnoise(shakePhase + 19.2));
      camera.rotateZ(amp * 0.8 * DEG * vnoise(shakePhase + 53.4));
    }
    if (riding) {
      // Handheld sway, its own slow channel.
      swayPhase += 0.7 * dt;
      camera.rotateY(0.15 * DEG * vnoise(swayPhase + 101.7));
      camera.rotateX(0.15 * DEG * vnoise(swayPhase + 203.3));
    }
  }

  return {
    /** Current orbit yaw (radians, 0 = looking north / -z). */
    get yaw() {
      return yaw;
    },
    set yaw(v) {
      yaw = v;
    },
    get pitch() {
      return pitch;
    },
    set pitch(v) {
      pitch = v;
    },
    get mode() {
      return mode;
    },
    /** Ride camera internals (read-only use: debugging and shot views). */
    ride,
    /** @param {'foot'|'ride'|'mount'} m */
    setMode(m) {
      if (m === mode) return;
      const prev = mode;
      mode = m;
      if (m === 'mount' || (m === 'ride' && prev === 'foot')) {
        blendPos.copy(camera.position);
        blendQuat.copy(camera.quaternion);
        blendFov = camera.fov;
        blendT = 0;
        blendDur = m === 'mount' ? MOUNT_BLEND : 0.01;
        blendArc = BLEND_ARC;
        blendWatch = false;
        exitTurn = 0;
        ride.snap = true;
        ride.orbitYaw = 0;
        ride.orbitPitch = 0;
        lookUp = 0;
      } else if (m === 'foot') {
        blendPos.copy(camera.position);
        blendQuat.copy(camera.quaternion);
        blendFov = camera.fov;
        blendT = 0;

        yaw = ride.head + ride.orbitYaw + Math.PI;
        pitch = 0.25;
        // Down the flank straight behind him (turned outward it would stand inside the body).
        const rs = /** @type {any} */ (ctx.state).ride;
        blendWatch = rs?.phase === 'dismounting' && !!rs.dismount;
        blendDur = blendWatch ? DISMOUNT_BLEND : EXIT_BLEND;
        blendArc = blendWatch ? EXIT_ARC : BLEND_ARC;
        exitTurn = blendWatch ? -rs.dismount.side * EXIT_TURN : 0;
        snap = true;
      }
    },
    /** @param {number} amount trauma to add (0.3 small, 1 big) */
    shake(amount) {
      addTrauma(amount, 6, 1);
    },
    /** @param {number} dt @param {number} t */
    update(dt, t) {
      if (ctx.state.mode === 'title') {
        updateTitle(t);
        return;
      }
      const sens = SENSITIVITY * (settings.get('mouseSensitivity') || 1);
      const inv = settings.get('invertY') ? -1 : 1;
      let lx = 0;
      let ly = 0;
      if (ctx.state.mode !== 'paused' && ctx.state.mode !== 'map') {
        lx = input.look.dx * sens;
        ly = input.look.dy * sens * inv;
      }
      const wormHere = ctx.state.worm.present;
      let f;
      if (mode === 'foot' || !wormHere) f = updateFoot(dt, lx, ly);
      else f = updateRide(dt, lx, ly);

      // A blend that would start far away (teleport, debug mount from another place) snaps.
      if (blendT === 0 && blendPos.distanceToSquared(camera.position) > 150 * 150) blendT = 1;
      if (blendT < 1) {
        blendT = Math.min(1, blendT + dt / blendDur);
        const k = blendWatch ? smoothstep(0, 1, blendT) : smootherstep(blendT);
        camera.position.lerpVectors(blendPos, camera.position, k);
        // Long blends swing up in an arc so the straight path between the foot and ride
        // poses does not cut through the body and sails when the mount starts side-on.
        if (blendDur > 0.5) camera.position.y += 4 * k * (1 - k) * blendArc;
        // Copy the target pose first: slerpQuaternions(qa, qb) with qb === this overwrites
        // qb before reading it, which froze the orientation for the whole blend.
        if (blendWatch) {
          camera.lookAt(focus);
          tmpQ.copy(camera.quaternion);
          camera.quaternion.copy(blendQuat).slerp(tmpQ, smoothstep(0, 0.45, blendT));
        } else {
          tmpQ.copy(camera.quaternion);
          camera.quaternion.copy(blendQuat).slerp(tmpQ, k);
        }
        f = blendFov + (f - blendFov) * k;
      }
      applyShake(dt, mode !== 'foot' && wormHere);
      if (Math.abs(camera.fov - f) > 0.01) {
        camera.fov = f;
        camera.updateProjectionMatrix();
      }
    },
    dispose() {
      for (const off of offs) off();
      if (canvas && canvas.removeEventListener) canvas.removeEventListener('wheel', onWheel);
    },
  };
}
