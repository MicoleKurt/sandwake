/**
 * The two anchor hooks and their reins (spec v2-call-and-ride B). The Caller throws two forged
 * hooks into the ring groove ahead of the saddle pad, is hauled aboard on their lines, and
 * rides standing behind them with a rein in each fist. On foot the hooks hang at the hips.
 *
 * The rig's state is derived every frame from `ctx.state.ride.phase` and `ride.t` (so a debug
 * `mountNow` gets a complete rig): belt, throw, set (haul), ride, release, stow. Emits
 * `ride:hooks:set {side}` (+1 right, -1 left), `ride:hooks:free {side}` (the side he gets off)
 * and `ride:line:creak {db}`.
 * Writes `ctx.state.ride.lines = [right, left]` ({ set, a, b, slack, tension }) and mirrors the
 * right rein into `ctx.state.ride.tether`. `pose(layer, CH, bounce)` is called by the rider's
 * ride layer: the standing rein stance replaces the kneel.
 *
 * With `?debug=1`: `ctx.debug.rideRig = { state(), slack(right, left), freeze(on), stretch(),
 * clearance() }`.
 * @module rideRig/rideRigSystem
 */
import * as THREE from 'three';
import { MOUNT_TIME } from '../game/ride.js';
import { speed01 as wormSpeed01, bodyRadius, WORM } from '../worm/wormSim.js';
import { createRope, layRope, stepRope, ropeLength, maxStretch, lineSlack, ROPE_CLEAR } from './rope.js';
import { createReinMesh } from './reinMesh.js';
import { buildHookGeometry, buildPennonGeometry, buildCoilGeometry, eyePoint } from './hookGeometry.js';
import { HOOK_THETA, biteS, spineFrame, createSpineFrame, surfacePoint, hideHeight } from './hookPlacement.js';
import { applyReinPose } from './reinPose.js';
import { padPoint, saddleHeave } from './footing.js'; // v3-rider
import { createSway, stepSway, resetSway, applySway, reinLoad } from './rideSway.js'; // v3-rider
import { BELT, PELVIS_Y, readScale } from './hookCarry.js';

/** Mount timing (spec B.4): the right hook is set at 0.25 s, the left at 0.31 s. */
export const THROW_END = { 1: 0.25, [-1]: 0.31 };
export const THROW_START = { 1: 0, [-1]: 0.06 };
/**
 * Dismount timing: release, then the hooks fly home, the one on the side he gets off first, the
 * other over his back after it. [stow begins, home] seconds.
 */
export const RELEASE_END = 0.15;
export const STOW_END = 0.7;
const STOW_NEAR = [RELEASE_END, 0.6];
const STOW_FAR = [0.22, STOW_END];
const stowOf = (side, off) => (side === off ? STOW_NEAR : STOW_FAR);
/** Rope particles and sweeps per tier. */
export const ROPE_TIER = Object.freeze({ low: [8, 2], medium: [10, 3], high: [12, 4], ultra: [16, 6] });
/** Points of the thrown and hauled line (not simulated). */
const CURVE_N = 16;
const SIDES = [1, -1];

/**
 * Rig state of one side for a ride phase and phase time (pure; spec B.4 table).
 * @param {string} phase @param {number} t @param {number} side
 * @param {number} [off] the side he gets off on (+1 his right, -1 his left)
 * @returns {'belt'|'throw'|'set'|'ride'|'release'|'stow'}
 */
export function rigStateFor(phase, t, side, off = 1) {
  if (phase === 'mounting') {
    if (t < THROW_START[side]) return 'belt';
    if (t < THROW_END[side]) return 'throw';
    return t < MOUNT_TIME ? 'set' : 'ride';
  }
  if (phase === 'riding') return 'ride';
  if (phase === 'dismounting') {
    const w = stowOf(side, off);
    if (t < w[0]) return 'release';
    if (t < w[1]) return 'stow';
    return 'belt';
  }
  return 'belt';
}

function ease(x) {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
}

/**
 * @param {import('../main.js').Ctx} ctx
 */
export function createRideRigSystem(ctx) {
  const { events, scene } = ctx;
  const tierOf = () => ctx.quality?.preset ?? 'medium';

  // ---- Meshes -------------------------------------------------------------------------------
  // Low metalness: with no environment map a metal reads as flat black (review round 1).
  // A small emissive floor in the iron colour (review round 2: the carried hooks rendered as
  // pitch-black wires in the shade of the body).
  const hookMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.18, emissive: new THREE.Color('#2a2622'), emissiveIntensity: 0.35, name: 'anchor-hook' });
  let hookGeo = buildHookGeometry(tierOf());
  const hooks = new THREE.InstancedMesh(hookGeo, hookMat, 2);
  hooks.name = 'anchor-hooks';
  hooks.frustumCulled = false;
  hooks.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  scene.add(hooks);

  const pennonUniforms = { uT: { value: 0 }, uAmp: { value: 0.04 }, uFreq: { value: 9 }, uLen: { value: 0.7 } };
  const pennonMat = new THREE.MeshStandardMaterial({ color: new THREE.Color('#b8282d'), emissive: new THREE.Color('#160203'), roughness: 0.75, side: THREE.DoubleSide, name: 'pennon' });
  pennonMat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, pennonUniforms);
    // Fold shading that does not depend on the light (review round 2: in shade the normal
    // term alone left a flat dark slab): the cloth darkens in the wave's troughs and along two
    // standing folds, and a faint dyed glow rides the crests.
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vFold;')
      .replace('#include <color_fragment>', '#include <color_fragment>\n\tdiffuseColor.rgb *= 0.62 + 0.5 * vFold;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance += vec3( 0.08, 0.012, 0.01 ) * ( 0.3 + 0.7 * vFold );');
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aU;\nuniform float uT;\nuniform float uAmp;\nuniform float uFreq;\nuniform float uLen;\nvarying float vFold;')
      // Shade the cloth: the normal follows the travelling wave plus two standing folds, so
      // the strip has lit and shaded bands instead of one flat red.
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
	#ifdef USE_INSTANCING
	float phN = float( gl_InstanceID ) * 1.7;
	#else
	float phN = 0.0;
	#endif
	float argN = aU * 7.0 - uT * uFreq + phN;
	float dzdx = ( uAmp * ( sin( argN ) + aU * 7.0 * cos( argN ) ) + 0.012 * 13.0 * cos( aU * 13.0 + 0.6 ) ) / max( uLen, 0.1 );
	objectNormal = normalize( vec3( - dzdx * 1.6, 0.0, 1.0 ) );
	vFold = clamp( 0.5 + 0.35 * sin( argN + 1.3 ) + 0.3 * sin( aU * 13.0 + 2.2 ) - 0.15 * aU, 0.0, 1.0 );`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
	#ifdef USE_INSTANCING
	float ph = float( gl_InstanceID ) * 1.7;
	#else
	float ph = 0.0;
	#endif
	float wv = sin( aU * 7.0 - uT * uFreq + ph );
	transformed.z += uAmp * aU * wv + 0.012 * sin( aU * 13.0 + 0.6 );
	transformed.y += 0.3 * uAmp * aU * sin( aU * 5.0 - uT * uFreq * 0.7 + ph );`,
      );
  };
  pennonMat.customProgramCacheKey = () => 'sandwake-pennon';
  let pennonGeo = buildPennonGeometry(tierOf());
  const pennons = new THREE.InstancedMesh(pennonGeo, pennonMat, 2);
  pennons.name = 'hook-pennons';
  pennons.frustumCulled = false;
  pennons.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  scene.add(pennons);

  const coilMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, name: 'rein-coil' });
  const coilGeo = buildCoilGeometry();
  const coils = new THREE.InstancedMesh(coilGeo, coilMat, 2);
  coils.name = 'rein-coils';
  coils.frustumCulled = false;
  coils.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  scene.add(coils);

  const reins = createReinMesh(ctx);
  hooks.visible = false;
  pennons.visible = false;
  coils.visible = false;

  function applyTier() {
    const t = tierOf();
    hookGeo.dispose();
    hookGeo = buildHookGeometry(t);
    hooks.geometry = hookGeo;
    pennonGeo.dispose();
    pennonGeo = buildPennonGeometry(t);
    pennons.geometry = pennonGeo;
    pennonUniforms.uLen.value = t === 'low' ? 0.55 : 0.9;
    hooks.castShadow = t === 'high' || t === 'ultra';
    coils.visible = t !== 'low';
    const [n, sw] = ROPE_TIER[t] || ROPE_TIER.medium;
    for (const s of SIDES) {
      const L = side(s);
      const old = L.rope;
      L.rope = createRope(n);
      if (old && L.simLive) {
        // Carry the rope over by resampling.
        for (let i = 0; i < n; i++) {
          const f = (i / (n - 1)) * (old.n - 1);
          const a = Math.floor(f);
          const b = Math.min(old.n - 1, a + 1);
          const k = f - a;
          L.rope.x[i] = L.rope.px[i] = old.x[a] + (old.x[b] - old.x[a]) * k;
          L.rope.y[i] = L.rope.py[i] = old.y[a] + (old.y[b] - old.y[a]) * k;
          L.rope.z[i] = L.rope.pz[i] = old.z[a] + (old.z[b] - old.z[a]) * k;
        }
      }
    }
    env.sweeps = sw;
  }

  // ---- State ----------------------------------------------------------------------------------
  const mkSide = (s) => ({
    side: s,
    state: /** @type {string} */ ('belt'),
    rope: /** @type {any} */ (null),
    simLive: false,
    slack: 0.07,
    slackOverride: -1,
    tension: 0,
    // Hook basis (world) and bite.
    bite: new THREE.Vector3(),
    biteN: new THREE.Vector3(0, 1, 0),
    hookY: new THREE.Vector3(0, 1, 0),
    hookPos: new THREE.Vector3(),
    eye: new THREE.Vector3(),
    fist: new THREE.Vector3(),
    // Frame-space ends.
    A: new THREE.Vector3(),
    B: new THREE.Vector3(),
    // Belt pendulum.
    ang: 0,
    angV: 0,
    // Hook scale (hook space): belt carry, screen-size floor while set, blended in flight.
    scale: new THREE.Vector3(1, 1, 1),
    scaleFrom: new THREE.Vector3(1, 1, 1),
    // Throw start (world) for the flight.
    from: new THREE.Vector3(),
    stowFrom: new THREE.Vector3(),
    // Curve points (frame) for thrown and hauled lines.
    cx: new Float32Array(CURVE_N),
    cy: new Float32Array(CURVE_N),
    cz: new Float32Array(CURVE_N),
    line: { set: false, a: new THREE.Vector3(), b: new THREE.Vector3(), slack: 0, tension: 0 },
  });
  const R = mkSide(1);
  const L = mkSide(-1);
  const side = (s) => (s > 0 ? R : L);

  /** @type {import('./rope.js').RopeEnv} */
  const env = {
    ax: 0,
    ay: -9.81,
    az: 0,
    wx: 0,
    wy: 0,
    wz: 0,
    drag: 0.012,
    flutter: 0.15,
    time: 0,
    sweeps: 3,
    damping: 0.985,
    floor: (x, z) => hideHeight(tierOf() === 'low' ? 0 : x, z),
    kick: 0,
  };
  applyTier();

  const ride = /** @type {any} */ (ctx.state).ride;
  if (ride) ride.lines = [R.line, L.line];

  // Scratch.
  const fr = createSpineFrame();
  const O = new THREE.Vector3();
  const X = new THREE.Vector3();
  const Y = new THREE.Vector3();
  const Z = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const v3 = new THREE.Vector3();
  const m4 = new THREE.Matrix4();
  const q1 = new THREE.Quaternion();
  const rsc = { x: 1, y: 1, z: 1 };
  const beltScale = new THREE.Vector3().setScalar(BELT.scale);

  /** The set hook's screen-size floor for its distance from the camera, into `rsc`. */
  function setScaleFor(p) {
    const cam = ctx.camera;
    const h = ctx.renderer?.domElement?.clientHeight || 900;
    return readScale(cam ? cam.position.distanceTo(p) : 1, cam?.fov ?? 60, h, rsc);
  }

  const eyeLocal = eyePoint(new THREE.Vector3());
  const hX = new THREE.Vector3();
  const hZ = new THREE.Vector3();
  const hM = new THREE.Matrix4();
  const R0 = bodyRadius(WORM.SADDLE_S);
  let placed = false;
  let havePrevSaddle = false;
  const pt = { x: 0, y: 0, z: 0 };
  const nrm = { x: 0, y: 0, z: 0 };
  const prevSaddle = new THREE.Vector3();
  const saddleVel = new THREE.Vector3();
  const prevVel = new THREE.Vector3();
  const accel = new THREE.Vector3();
  const wind = new THREE.Vector3();
  const pelvisPrev = new THREE.Vector3();
  let pelvisVel = 0;
  let havePrev = false;
  let steer = 0;
  let surge = 0;
  let surging = false;
  let breachAir = 0;
  let landT = 0;
  let wasBreach = false;
  let frozen = false;
  let lastPhase = 'foot';
  let freed = false;
  let clock = 0;
  let creakCool = 0;
  let bounceIn = 0;

  const offs = [
    events.on('worm:surge:start', () => (surging = true)),
    events.on('worm:surge:end', () => (surging = false)),
    events.on('worm:breach:land', () => {
      landT = 0.3;
      if (R.state === 'ride') events.emit('ride:line:creak', { db: -24 });
    }),
    events.on('quality:change', applyTier),
  ];

  function wormPresent() {
    return !!ctx.state.worm?.present && !!ctx.systems.worm?.spine;
  }

  /** Saddle frame basis from the worm state into O, X, Y, Z (world). */
  function saddleFrame() {
    const w = /** @type {any} */ (ctx.state.worm);
    Y.copy(w.saddleUp).normalize();
    // On the hide as drawn: it swells under the saddle (v3-rider).
    O.copy(w.saddle).addScaledVector(Y, saddleHeave(ctx.systems.worm.spine));
    Z.copy(w.saddleFwd).negate();
    X.crossVectors(Y, Z).normalize();
    Z.crossVectors(X, Y).normalize();
  }
  const toFrame = (p, out) => {
    v3.subVectors(p, O);
    return out.set(v3.dot(X), v3.dot(Y), v3.dot(Z));
  };
  const toWorld = (x, y, z, out) => out.copy(O).addScaledVector(X, x).addScaledVector(Y, y).addScaledVector(Z, z);

  /** Bite point, normal and hook basis for a side (world), from the live spine. */
  function placeBite(S) {
    const spine = ctx.systems.worm.spine;
    const s = biteS(S.side);
    spineFrame(spine, s, fr);
    surfacePoint(fr, s, S.side * HOOK_THETA, 0, pt, nrm);
    S.bite.set(pt.x, pt.y, pt.z);
    S.biteN.set(nrm.x, nrm.y, nrm.z);
  }

  /** Fist (world) from the rider's wrist socket with the grip offset. */
  function placeFist(S) {
    const sk = ctx.systems.player?.rider?.sockets;
    const wr = sk ? (S.side > 0 ? sk.handR : sk.handL) : null;
    if (wr) {
      wr.updateWorldMatrix(true, false);
      S.fist.set(-S.side * 0.012, -0.075, 0).applyMatrix4(wr.matrixWorld);
    } else {
      const p = ctx.state.player.position;
      S.fist.set(p.x, p.y + 1.1, p.z);
    }
  }

  /**
   * Aim the hook's shank from the bite toward `toward` (world), standing 20 degrees above the
   * rein's own line, 28 to 55 degrees above the hide (the bend jammed in the groove makes the
   * shank a lever; at 8 to 35 degrees it lay along the riding camera's view ray and read as a
   * dot), low-passed, and write its instance matrix (blade into the hide).
   */
  function aimHook(S, toward, dt) {
    v1.subVectors(toward, S.bite);
    const n = S.biteN;
    const up = v1.dot(n);
    v2.copy(v1).addScaledVector(n, -up);
    if (v2.lengthSq() < 1e-8) v2.copy(Z).multiplyScalar(-1);
    v2.normalize();
    const hl = Math.sqrt(Math.max(1e-8, v1.lengthSq() - up * up));
    let e = THREE.MathUtils.clamp(Math.atan2(up, hl) + (20 * Math.PI) / 180, (28 * Math.PI) / 180, (55 * Math.PI) / 180);
    // The shank lies back over the band: lift it until the eye clears the hide behind.
    for (let k = 0; k < 8; k++) {
      v1.copy(v2).multiplyScalar(Math.cos(e)).addScaledVector(n, Math.sin(e));
      hX.copy(S.bite).addScaledVector(v1, eyeLocal.y);
      toFrame(hX, hZ);
      if (hZ.y >= hideHeight(hZ.x, hZ.z) + 0.08 || e > 1.1) break;
      e += 0.06;
    }
    const k = dt > 0 ? 1 - Math.exp(-dt * 2 * Math.PI * 12) : 1;
    S.hookY.lerp(v1, k).normalize();
    setScaleFor(S.bite);
    const ks = dt > 0 ? 1 - Math.exp(-dt / 0.12) : 1;
    S.scale.x += (rsc.x - S.scale.x) * ks;
    S.scale.y += (rsc.y - S.scale.y) * ks;
    S.scale.z += (rsc.z - S.scale.z) * ks;
    S.hookPos.copy(S.bite);
    writeHook(S, S.hookPos, S.hookY, n);
  }

  /** Instance matrix of a hook: +Y along `yAxis`, -Z toward `-zHint` (blade side). */
  function writeHook(S, p, yAxis, zHint) {
    hZ.copy(zHint).addScaledVector(yAxis, -zHint.dot(yAxis));
    if (hZ.lengthSq() < 1e-8) hZ.set(0, 0, 1).addScaledVector(yAxis, -yAxis.z);
    hZ.normalize();
    hX.crossVectors(yAxis, hZ).normalize();
    hM.makeBasis(hX, yAxis, hZ);
    hM.scale(S.scale);
    hM.setPosition(p);
    hooks.setMatrixAt(S.side > 0 ? 0 : 1, hM);
    S.eye.copy(eyeLocal).applyMatrix4(hM);
    placed = true;
  }

  /**
   * Belt carry (hookCarry.js BELT): hung by the eye at the outside of the hip, the shank along
   * the thigh, the blade curled forward in the leg's plane, the spare rein wound on the grip;
   * a one-angle pendulum swings it fore and aft within BELT.swing.
   */
  function placeBelt(S, dt) {
    const sk = ctx.systems.player?.rider?.sockets;
    const pel = sk?.pelvis;
    if (!pel) return;
    pel.updateWorldMatrix(true, false);
    // Pendulum about the side-to-side axis, driven by the fore-and-aft acceleration.
    const wn = 6.5;
    const z = 0.45;
    const lim = BELT.swing;
    const drive = THREE.MathUtils.clamp(-pelvisVel * 0.03, -lim, lim);
    S.angV += (wn * wn * (drive - S.ang) - 2 * z * wn * S.angV) * dt;
    S.ang = THREE.MathUtils.clamp(S.ang + S.angV * dt, -lim, lim);
    if (Math.abs(S.ang) >= lim) S.angV *= 0.5;
    S.scale.setScalar(BELT.scale);
    // Pelvis-local (rig space: faces -z, +x right; the pelvis joint at PELVIS_Y): the eye.
    v1.set(S.side * BELT.x, BELT.eyeY - PELVIS_Y, BELT.z);
    // Hook +Y from the bend up to the eye, leaning forward at the top (the bottom trails).
    const rake = BELT.rake + S.ang;
    v2.set(0, Math.cos(rake), -Math.sin(rake));
    // Hook +Z backward, so the blade (-Z) curls forward in the leg's own plane.
    v3.set(0, Math.sin(rake), Math.cos(rake));
    // The bend (origin) sits the scaled eye height below the eye.
    v1.addScaledVector(v2, -eyeLocal.y * BELT.scale);
    // To world.
    m4.copy(pel.matrixWorld);
    const p = v1.applyMatrix4(m4);
    q1.setFromRotationMatrix(m4);
    v2.applyQuaternion(q1);
    v3.applyQuaternion(q1);
    S.hookPos.copy(p);
    S.hookY.copy(v2);
    writeHook(S, S.hookPos, v2, v3);
    // The spare rein is wound round the grip: the coil rides the hook's own matrix.
    coils.setMatrixAt(S.side > 0 ? 0 : 1, hM);
  }

  /** The thrown or hauled line (frame space): fist to the hook, bent round the body. */
  function curveLine(S, sag) {
    const n = CURVE_N;
    toFrame(S.fist, S.B);
    toFrame(S.eye, S.A);
    for (let i = 0; i < n; i++) {
      const u = i / (n - 1);
      let x = S.B.x + (S.A.x - S.B.x) * u;
      let y = S.B.y + (S.A.y - S.B.y) * u - sag * 4 * u * (1 - u);
      const z = S.B.z + (S.A.z - S.B.z) * u;
      // Inside the body's section at this z: push out to the surface (the line bends over the
      // shoulder of the animal instead of cutting through the flank).
      const Rs = bodyRadius(WORM.SADDLE_S + z);
      const cy = -0.94 * R0;
      const ex = x / (1.06 * Rs);
      const ey = (y - cy) / (0.94 * Rs);
      const d = Math.hypot(ex, ey);
      const top = hideHeight(x, z);
      // The section is a straight tube along the saddle frame's z: true near the saddle only.
      // Far along it (a throw from the sand beside a circling Waker, 60 m from the saddle) the
      // real body bends away and pushing onto the phantom tube folded the line into a zigzag
      // across the sky (review round 2 play-test capture): the push fades out from 12 to 22 m.
      const near = Math.min(1, Math.max(0, (22 - Math.abs(z)) / 10));
      if (near > 0 && (d < 1 || (Math.abs(x) < 1.06 * Rs * 0.7 && y < top + ROPE_CLEAR))) {
        const k = (1 + ROPE_CLEAR / Rs) / Math.max(d, 1e-3);
        const px = ex * k * 1.06 * Rs;
        let py = cy + ey * k * 0.94 * Rs;
        if (Math.abs(px) < 1.06 * Rs * 0.7) py = Math.max(py, top + ROPE_CLEAR);
        x += (px - x) * near;
        y += (py - y) * near;
      }
      S.cx[i] = x;
      S.cy[i] = y;
      S.cz[i] = z;
    }
    // Ends exact.
    S.cx[0] = S.B.x;
    S.cy[0] = S.B.y;
    S.cz[0] = S.B.z;
    S.cx[n - 1] = S.A.x;
    S.cy[n - 1] = S.A.y;
    S.cz[n - 1] = S.A.z;
  }

  /** Start the simulated rope from the last drawn curve (nothing pops). */
  function seedRope(S) {
    const r = S.rope;
    const n = r.n;
    for (let i = 0; i < n; i++) {
      // Rope runs eye (0) to fist (n - 1); the curve runs fist to eye.
      const f = (1 - i / (n - 1)) * (CURVE_N - 1);
      const a = Math.floor(f);
      const b = Math.min(CURVE_N - 1, a + 1);
      const k = f - a;
      r.x[i] = r.px[i] = S.cx[a] + (S.cx[b] - S.cx[a]) * k;
      r.y[i] = r.py[i] = S.cy[a] + (S.cy[b] - S.cy[a]) * k;
      r.z[i] = r.pz[i] = S.cz[a] + (S.cz[b] - S.cz[a]) * k;
    }
    r.acc = 0;
    S.simLive = true;
  }

  // Rope particles reversed into curve arrays for the mesh (fist first is not needed: the
  // mesh takes any order).
  function meshFromRope(idx, S) {
    const r = S.rope;
    reins.setRein(idx, r.x, r.y, r.z, r.n, ropeLength(S.A.distanceTo(S.B), S.slack));
  }

  function meshFromCurve(idx, S) {
    let len = 0;
    for (let i = 1; i < CURVE_N; i++) len += Math.hypot(S.cx[i] - S.cx[i - 1], S.cy[i] - S.cy[i - 1], S.cz[i] - S.cz[i - 1]);
    reins.setRein(idx, S.cx, S.cy, S.cz, CURVE_N, len);
  }

  function updateLine(S) {
    const l = S.line;
    l.set = S.state === 'set' || S.state === 'ride' || S.state === 'release';
    l.a.copy(S.eye);
    l.b.copy(S.fist);
    l.slack = S.slack;
    l.tension = S.tension;
  }

  if (ctx.debug) {
    /** @type {any} */ (ctx.debug).rideRig = {
      state: () => {
        const fp = (p) => {
          const o = toFrame(p, new THREE.Vector3());
          return [+o.x.toFixed(2), +o.y.toFixed(2), +o.z.toFixed(2)];
        };
        return { right: R.state, left: L.state, scale: [R.scale.toArray(), L.scale.toArray()], slack: [R.slack, L.slack], touching: [R.rope.touching, L.rope.touching], bite: [fp(R.bite), fp(L.bite)], eye: [fp(R.eye), fp(L.eye)], fist: [fp(R.fist), fp(L.fist)] };
      },
      /** Force the slack of each rein (null releases). */
      slack(right = null, left = null) {
        R.slackOverride = right ?? -1;
        L.slackOverride = left ?? -1;
      },
      freeze(on = true) {
        frozen = !!on;
      },
      /** Largest segment stretch of either simulated rein (1 = at rest length). */
      stretch: () => Math.max(R.simLive ? maxStretch(R.rope) : 1, L.simLive ? maxStretch(L.rope) : 1),
      /** Lowest rope particle clearance above the hide, metres (negative = inside). */
      clearance() {
        let m = Infinity;
        for (const S of [R, L]) {
          if (!S.simLive) continue;
          const r = S.rope;
          for (let i = 1; i < r.n - 1; i++) m = Math.min(m, r.y[i] - hideHeight(r.x[i], r.z[i]));
        }
        return m;
      },
    };
  }

  // v3-rider: the body's sway over the pad.
  const sway = createSway();
  const swP = new THREE.Vector3();
  const swX = new THREE.Vector3();
  const swY = new THREE.Vector3();
  const swZ = new THREE.Vector3();
  let lookYaw = 0;
  let swayPhase = 'foot';

  const poseIn = { speed01: 0, steer: 0, surge: 0, breach: 0, land: 0, bounce: 0 };

  return {
    hooks,
    pennons,
    reins,
    /** Rig state of each side. */
    get state() {
      return { right: R.state, left: L.state };
    },
    /**
     * The riding stance (called by the rider's ride layer, replacing the kneel).
     * @param {Float32Array} layer @param {Record<string, number>} CH @param {number} bounce
     * @param {number} [dt] frame time: moves the sway on (0 holds it)
     */
    pose(layer, CH, bounce = 0, dt = 0) {
      bounceIn = bounce;
      const w = /** @type {any} */ (ctx.state.worm);
      poseIn.speed01 = wormSpeed01(w?.speed ?? 0);
      poseIn.steer = steer;
      poseIn.surge = surge;
      poseIn.breach = breachAir;
      poseIn.land = landT > 0 ? 1 : 0;
      poseIn.bounce = bounceIn;
      const live = wormPresent() && ctx.state.mode === 'riding';
      if (live) poseIn.bounce = 0; // the sway has its own knees
      applyReinPose(layer, CH, poseIn);
      if (!live) {
        swayPhase = 'foot';
        return;
      }
      layer[CH.pelRoll] = 0; // the kneel's hip roll tipped him out of the bend
      if (swayPhase === 'foot') resetSway(sway);
      swayPhase = 'riding';
      swY.copy(w.saddleUp).normalize();
      swZ.copy(w.saddleFwd).negate();
      swX.crossVectors(swY, swZ).normalize();
      swZ.crossVectors(swX, swY).normalize();
      padPoint(ctx.systems.worm.spine, 0, 0, swP);
      stepSway(sway, dt, swP, swX, swY, swZ, poseIn.speed01, steer, -(w.speed || 0) * (w.yawRate || 0));
      v1.subVectors(w.position, swP);
      const want = THREE.MathUtils.clamp(Math.atan2(-v1.dot(swX), Math.max(1, -v1.dot(swZ))) + 0.25 * steer, -0.8, 0.8);
      lookYaw += (want - lookYaw) * (1 - Math.exp(-dt / 0.3));
      applySway(layer, CH, sway, lookYaw, breachAir);
    },
    /** The body's sway (read by tests and tools). */
    sway,
    /** Lean anticipation for ride.js: the low-passed steer. */
    get steer() {
      return steer;
    },
    /** @param {number} dt */
    update(dt) {
      const mode = ctx.state.mode;
      if (mode === 'paused' || mode === 'map' || mode === 'title') return;
      const rs = /** @type {any} */ (ctx.state).ride;
      if (!rs) return;
      if (!rs.lines) rs.lines = [R.line, L.line];
      clock += dt;
      const phase = rs.phase;
      const t = rs.t ?? 0;
      const present = wormPresent();
      const w = /** @type {any} */ (ctx.state.worm);

      // Pelvis fore-and-aft speed for the belt pendulum.
      const pel = ctx.systems.player?.rider?.sockets?.pelvis;
      if (pel && dt > 0) {
        pel.getWorldPosition(v1);
        const yaw = ctx.state.player.yaw;
        const fwdSpeed = havePrev ? ((v1.x - pelvisPrev.x) * -Math.sin(yaw) + (v1.z - pelvisPrev.z) * -Math.cos(yaw)) / dt : 0;
        pelvisVel += (fwdSpeed - pelvisVel) * Math.min(1, dt * 6);
        pelvisPrev.copy(v1);
        havePrev = true;
      }

      // Steering and surge, low-passed (riding only).
      const riding = phase === 'riding';
      const wantSteer = riding ? -(ctx.input?.move?.x ?? 0) : 0;
      steer += (wantSteer - steer) * (1 - Math.exp(-dt / 0.12));
      surge += ((riding && surging ? 1 : 0) - surge) * (1 - Math.exp(-dt / 0.25));
      const breach = present && w.phase === 'breach';
      if (breach && !wasBreach) env.kick = 6;
      wasBreach = breach;
      breachAir += ((breach ? 1 : 0) - breachAir) * (1 - Math.exp(-dt / 0.15));
      landT = Math.max(0, landT - dt);
      creakCool = Math.max(0, creakCool - dt);

      // Frame motion: velocity and low-passed acceleration of the saddle.
      if (present) {
        saddleFrame();
        if (dt > 0) {
          if (!havePrevSaddle) {
            prevSaddle.copy(O);
            prevVel.set(0, 0, 0);
            havePrevSaddle = true;
          }
          v1.subVectors(O, prevSaddle).multiplyScalar(1 / dt);
          if (v1.lengthSq() > 120 * 120) v1.copy(saddleVel);
          v2.subVectors(v1, prevVel).multiplyScalar(1 / dt);
          accel.lerp(v2, 1 - Math.exp(-dt / 0.1));
          if (accel.length() > 40) accel.setLength(40);
          prevVel.copy(v1);
          saddleVel.copy(v1);
          prevSaddle.copy(O);
        }
      } else {
        havePrevSaddle = false;
      }

      if (phase !== lastPhase) {
        if (phase === 'dismounting') freed = false;
        lastPhase = phase;
      }

      for (const S of [R, L]) {
        const prev = S.state;
        const off = rs.dismount?.side ?? 1; // v2-play
        const st = present ? rigStateFor(phase, t, S.side, off) : 'belt';
        S.state = st;
        if (!present) {
          placeBelt(S, dt);
          S.simLive = false;
          continue;
        }
        placeBite(S);
        placeFist(S);
        // Events on entering states.
        if ((st === 'set' || st === 'ride') && (prev === 'belt' || prev === 'throw' || prev === 'stow')) {
          events.emit('ride:hooks:set', { side: S.side });
          const P = ctx.systems.particles;
          if (P) P.emit('dust', S.bite, null, { count: 4, size0: 0.3, size1: 1.2, alpha: 0.3, speed: 1.2, up: 0.8 });
        }
        if (st === 'belt' || st === 'stow') S.simLive = false;
        if (st === 'belt') {
          placeBelt(S, dt);
          continue;
        }
        if (st === 'throw') {
          if (prev !== 'throw') {
            S.from.copy(S.fist);
            S.scaleFrom.copy(S.scale);
          }
          const k = ease((t - THROW_START[S.side]) / (THROW_END[S.side] - THROW_START[S.side]));
          // A shallow arc from the hand to the bite.
          S.hookPos.lerpVectors(S.from, S.bite, k);
          S.hookPos.addScaledVector(Y, 4 * k * (1 - k) * Math.min(12, 0.15 * S.from.distanceTo(S.bite)));
          v1.subVectors(S.bite, S.from).normalize();
          S.hookY.copy(v1).negate();
          // Grows from the carried size to the set size in flight.
          setScaleFor(S.bite);
          S.scale.set(rsc.x, rsc.y, rsc.z);
          S.scale.lerpVectors(S.scaleFrom, S.scale, k);
          writeHook(S, S.hookPos, S.hookY, Y);
          curveLine(S, 0.08 * S.fist.distanceTo(S.eye));
          continue;
        }
        if (st === 'stow') {
          if (prev !== 'stow') {
            S.stowFrom.copy(S.hookPos);
            S.scaleFrom.copy(S.scale);
          }
          const sw = stowOf(S.side, off);
          const k = ease((t - sw[0]) / (sw[1] - sw[0]));
          // Home at the hip, swinging out on the side he goes down.
          placeBelt(S, dt);
          v1.copy(S.hookPos);
          S.hookPos.lerpVectors(S.stowFrom, v1, k);
          S.scale.lerpVectors(S.scaleFrom, beltScale, k);
          S.hookPos.addScaledVector(Y, 4 * k * (1 - k)).addScaledVector(X, off * 5 * k * (1 - k));
          writeHook(S, S.hookPos, S.hookY, Y);
          curveLine(S, 0.05 * (1 - k) * S.fist.distanceTo(S.eye));
          continue;
        }
        // set (haul), ride, release: the hook is in the groove, aimed at the rein.
        if (S.simLive && S.rope) {
          toWorld(S.rope.x[1], S.rope.y[1], S.rope.z[1], v1);
          aimHook(S, v1, dt);
        } else aimHook(S, S.fist, dt);
        if (st === 'release' && !freed && S.side < 0) {
          freed = true;
          events.emit('ride:hooks:free', { side: off });
        }
        if (st === 'set' || st === 'release') {
          S.slack = st === 'release' ? 0.1 : 0;
          S.tension = st === 'set' ? 1 : 0;
          curveLine(S, (st === 'release' ? 0.06 : 0.0) * S.fist.distanceTo(S.eye));
          continue;
        }
        // ride: simulated rein.
        if (!S.simLive) {
          curveLine(S, 0);
          seedRope(S);
        }
        const target = S.slackOverride >= 0 ? S.slackOverride : lineSlack(wormSpeed01(w.speed ?? 0), steer, surging, breachAir > 0.5 ? 'breach' : 'ride', S.side, reinLoad(sway));
        const tgt = landT > 0 ? 0.004 : tierOf() === 'low' ? Math.min(0.04, target) : target;
        const tighten = tgt < S.slack;
        if (tighten && S.slack - tgt > 0.03 && creakCool <= 0 && tierOf() !== 'low') {
          creakCool = 0.8;
          events.emit('ride:line:creak', { db: -30 });
        }
        S.slack += (tgt - S.slack) * (1 - Math.exp(-dt / (tighten ? 0.15 : 0.35)));
        S.tension = Math.max(0, 1 - S.slack / 0.03);
        toFrame(S.fist, S.B);
        toFrame(S.eye, S.A);
        if (!frozen) {
          // Frame accelerations: gravity and the frame's own acceleration reversed.
          v1.set(0, -9.81, 0).sub(accel);
          env.ax = v1.dot(X);
          env.ay = v1.dot(Y);
          env.az = v1.dot(Z);
          const ws = ctx.world.wind;
          wind.set(ws.dir.x * ws.strength * 10, 0, ws.dir.y * ws.strength * 10).sub(saddleVel);
          env.wx = wind.dot(X);
          env.wy = wind.dot(Y);
          env.wz = wind.dot(Z);
          env.time = clock;
          stepRope(S.rope, dt, S.A, S.B, ropeLength(S.A.distanceTo(S.B), S.slack), env);
        }
      }
      env.kick = 0;

      // Meshes.
      hooks.visible = placed;
      hooks.instanceMatrix.needsUpdate = true;
      const anyRein = present && (R.state !== 'belt' || L.state !== 'belt');
      reins.mesh.visible = anyRein;
      if (anyRein) {
        reins.mesh.position.copy(O);
        m4.makeBasis(X, Y, Z);
        reins.mesh.quaternion.setFromRotationMatrix(m4);
        reins.mesh.updateMatrixWorld(true);
        for (const S of [R, L]) {
          const idx = S.side > 0 ? 0 : 1;
          if (S.state === 'belt') {
            // Collapsed at the eye (drawn as nothing).
            for (let i = 0; i < CURVE_N; i++) {
              toFrame(S.eye, v1);
              S.cx[i] = v1.x;
              S.cy[i] = v1.y;
              S.cz[i] = v1.z;
            }
            meshFromCurve(idx, S);
          } else if (S.simLive) meshFromRope(idx, S);
          else meshFromCurve(idx, S);
        }
        reins.commit();
      }
      // Pennons: out from the set onward, aimed down the relative wind.
      const showPennon = present && (R.state === 'set' || R.state === 'ride' || R.state === 'release' || L.state === 'set' || L.state === 'ride');
      pennons.visible = showPennon;
      if (showPennon) {
        const ws = ctx.world.wind;
        wind.set(ws.dir.x * ws.strength * 10, 0, ws.dir.y * ws.strength * 10).sub(saddleVel);
        const sp = wind.length();
        pennonUniforms.uT.value = clock;
        pennonUniforms.uAmp.value = tierOf() === 'low' ? 0 : Math.min(0.06, 0.015 + sp * 0.0012);
        pennonUniforms.uFreq.value = 6 + Math.min(14, sp * 0.3);
        if (sp < 0.5) wind.set(0, -1, 0);
        wind.normalize();
        // Hangs down when still, streams back when moving.
        v2.copy(wind).addScaledVector(Y, -0.35).normalize();
        for (const S of [R, L]) {
          // The strip twists about its stream line toward the camera (cloth in a gusting
          // stream turns its face; edge-on from behind it read as a fleck).
          v1.subVectors(ctx.camera.position, S.eye);
          v1.addScaledVector(v2, -v1.dot(v2));
          v3.crossVectors(v2, Y);
          if (v3.lengthSq() < 1e-6) v3.set(1, 0, 0);
          v3.normalize();
          // Within about 6 m the strip keeps its own hang (a close camera saw a flat slab
          // turned square to it, covering the hook).
          const camD = v1.length();
          const twist = 0.75 * Math.min(1, Math.max(0, (camD - 6) / 4));
          if (camD > 1e-3 && twist > 0) v3.lerp(v1.normalize(), twist).normalize();
          v1.crossVectors(v3, v2).normalize();
          m4.makeBasis(v2, v1, v3);
          // Grows a little with the hook's screen-size floor so the strip stays a few pixels tall.
          m4.scale(v3.setScalar(1 + (S.scale.x - 1) * 0.35));
          m4.setPosition(S.eye);
          pennons.setMatrixAt(S.side > 0 ? 0 : 1, m4);
        }
        pennons.instanceMatrix.needsUpdate = true;
      }
      coils.visible = tierOf() !== 'low' && (!present || (R.state === 'belt' && L.state === 'belt'));
      if (coils.visible) coils.instanceMatrix.needsUpdate = true;

      for (const S of [R, L]) updateLine(S);
      // Mirror the right rein into the documented single tether.
      if (rs.tether) {
        rs.tether.active = present && R.state !== 'belt';
        rs.tether.a.copy(R.eye);
        rs.tether.b.copy(R.fist);
        rs.tether.slack = R.slack;
      }
    },
    dispose() {
      for (const off of offs) off();
      scene.remove(hooks, pennons, coils);
      hookGeo.dispose();
      pennonGeo.dispose();
      coilGeo.dispose();
      hookMat.dispose();
      pennonMat.dispose();
      coilMat.dispose();
      reins.dispose();
    },
  };
}

