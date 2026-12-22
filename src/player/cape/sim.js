/**
 * The cape solver: verlet cloth simulated in the rider's local frame at a fixed tick and
 * rendered as an interpolation of the last two ticks (docs/notes/v2-cape.md section 5.2).
 *
 * Why: the old solver ran in world space with a variable number of substeps per frame and
 * drew the raw solver state, so frame-time jitter, high refresh rates, hitches and the
 * distance from the map origin all showed as judder. Here:
 * - particles live in the root's local space (numbers within +-2 m, no float32 noise);
 * - time advances in fixed ticks (1/60 s, 2 substeps); the render reads
 *   `prev + (curr - prev) * acc / H`, so the cloth moves the same at any frame rate;
 * - every input (anchors, colliders, ground) is kept for the previous and the current frame
 *   and interpolated to each substep's time, so pins and colliders always agree;
 * - the body's motion reaches the cloth as an inertia transfer (translation up to 7.2 m/s,
 *   rotation 85 % up to 0.35 rad per tick); the rest of the body's speed becomes air speed,
 *   so a teleport, a hitch, a scripted yaw jump or a mount can never pop the cloth.
 * - the yoke is soft: only the neckline is pinned, the rows below follow their skinned
 *   anchors within a radius that opens from 0 to free, so it drapes and collides.
 * Pure: typed arrays in and out, no three.js, no allocation per step.
 * @module player/cape/sim
 */
import { buildLinks, solveDistances, solveLra, solveColliders, solveSector, solveGround, solveEdgeCapsules, pushOut } from './passes.js';

/** Fixed tick, seconds (near and mid distance); each tick is `SUBSTEPS` substeps. */
export const CAPE_TICK = 1 / 60;
export const CAPE_SUBSTEPS = 2;
/** At most this many ticks per frame (15 fps keeps real time); beyond, time is dropped. */
export const CAPE_MAX_TICKS = 4;
const MAX_DT = 0.1;
/** Wake of a following wind: extra turbulence (share) at the edges and hem, and its share along the cloth. */
/** Low-pass of the body's turn rate for the inertia transfer, seconds. */
const OMEGA_TAU = 0.06;
const WAKE = 6;
const WAKE_TANG = 3;
const GROUND_CLEARANCE = 0.015;

/**
 * @typedef {Object} CapeSpec
 * @property {number} cols @property {number} rows
 * @property {Float32Array|number[]} rest  local rest positions, row-major
 * @property {number[]} ties    particle indices that follow anchors (anchor order)
 * @property {number[]} tieR    radius per tie: 0 pinned, > 0 max distance from its anchor
 * @property {number} [corrRows=0] rows below a pinned particle that take the render-time
 *   correction to the current frame's anchor (no lag at the neckline)
 * @property {number} [damp=0.975] body-relative velocity kept per substep
 * @property {number} [cDrag=0.6] @property {number} [dragPow=0] @property {number} [dragRef=5]
 * @property {number} [shield=0] share of a head wind the body keeps off the upper back
 * @property {number} [tangK=0.08] tangential drag as a share of the normal drag
 * @property {number} [maxAccel=Infinity] cap on the air acceleration, m/s^2
 * @property {number} [airSat=40] soft saturation of the relative air speed, m/s
 * @property {number} [hang=-1] @property {number} [lraSlack=1.05]
 * @property {number} [bendK] @property {number} [bend2K] @property {number} [bendKu] @property {number} [bend2Ku]
 * @property {number} [iters=3]
 * @property {number} [vMax=12] cap on body-relative particle speed, m/s
 * @property {number} [transferV=7.2] translation transfer cap, m/s
 * @property {number} [rotShare=0.85] @property {number} [rotMax=0.35] rad per tick
 * @property {number} [margin=0.008] collision margin, metres
 * @property {number} [friction=0.6] @property {number} [groundFriction=0.5]
 * @property {number} [turb=0.12] turbulence share of the air speed
 * @property {number} [maxSpheres=8] @property {number} [maxCapsules=16]
 */

/**
 * Build a cape simulation. Pure.
 * @param {CapeSpec} spec
 */
export function createCapeSim(spec) {
  const { cols, rows } = spec;
  const n = cols * rows;
  const pos = Float32Array.from(spec.rest);
  const rest = Float32Array.from(spec.rest);
  const invMass = new Float32Array(n).fill(1);
  const ties = Int32Array.from(spec.ties);
  const tieR = Float32Array.from(spec.tieR);
  for (let t = 0; t < ties.length; t++) if (tieR[t] <= 0) invMass[ties[t]] = 0;
  // The keep-behind wedge acts on the free cloth only (tied rows follow their anchors).
  const sectorMask = new Uint8Array(n).fill(1);
  for (let t = 0; t < ties.length; t++) if (Number.isFinite(tieR[t])) sectorMask[ties[t]] = 0;
  const cons = buildLinks(cols, rows, pos, spec);
  const iters = spec.iters ?? 3;

  // Long-range attachment to the nearest pinned particle up the column.
  const root = new Int32Array(n).fill(-1);
  const maxLen = new Float32Array(n);
  const sAlong = new Float32Array(n);
  for (let c = 0; c < cols; c++) {
    let pinRow = -1;
    let acc = 0;
    for (let r = 0; r < rows; r++) {
      const i = r * cols + c;
      if (invMass[i] === 0) {
        pinRow = r;
        acc = 0;
        continue;
      }
      if (pinRow < 0) continue;
      const j = i - cols;
      acc += Math.hypot(pos[i * 3] - pos[j * 3], pos[i * 3 + 1] - pos[j * 3 + 1], pos[i * 3 + 2] - pos[j * 3 + 2]);
      root[i] = pinRow * cols + c;
      maxLen[i] = acc;
      sAlong[i] = acc;
    }
  }

  // Triangles (checker diagonals, so the drag has no diagonal bias).
  const tris = new Uint16Array((rows - 1) * (cols - 1) * 6);
  const triInv = new Float32Array(n);
  let t = 0;
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const d = a + cols;
      const e = d + 1;
      if ((r + c) & 1) {
        tris[t++] = a; tris[t++] = d; tris[t++] = e;
        tris[t++] = a; tris[t++] = e; tris[t++] = b;
      } else {
        tris[t++] = a; tris[t++] = d; tris[t++] = b;
        tris[t++] = b; tris[t++] = d; tris[t++] = e;
      }
    }
  }
  for (let i = 0; i < tris.length; i++) triInv[tris[i]] += 1;
  // Wake weight per triangle: the free side edges and the hem, where a following wind spills
  // round the body and makes the cloth flutter (0 on the yoke).
  const wakeW = new Float32Array(tris.length / 3);
  // Share of a head wind the body keeps off each triangle: the upper back, behind the body,
  // stands in its lee (a running cape stays on the back at the top and trails below).
  const shieldW = new Float32Array(tris.length / 3);
  const corr = spec.corrRows ?? 0;
  for (let q = 0; q < wakeW.length; q++) {
    const a = tris[q * 3], b = tris[q * 3 + 1], d = tris[q * 3 + 2];
    const u = ((a % cols) + (b % cols) + (d % cols)) / (3 * (cols - 1));
    const rr = (Math.floor(a / cols) + Math.floor(b / cols) + Math.floor(d / cols)) / 3;
    const v = (rr - corr) / Math.max(1, rows - 1 - corr);
    const side = Math.max(0, 1 - Math.min(u, 1 - u) / 0.22);
    const hem = Math.min(1, Math.max(0, (v - 0.55) / 0.45));
    wakeW[q] = v <= 0 ? 0 : Math.min(1, Math.max(side * Math.min(1, v * 3), hem));
    const lee = 1 - Math.min(1, Math.max(0, v / 0.55));
    shieldW[q] = lee * lee * (3 - 2 * lee) * (1 - side);
  }
  for (let i = 0; i < n; i++) triInv[i] = triInv[i] > 0 ? 1 / triInv[i] : 0;

  // Stiffness made independent of the iteration count.
  const kEff = new Float32Array(cons.count);
  for (let q = 0; q < cons.count; q++) kEff[q] = cons.k[q] >= 1 ? 1 : 1 - Math.pow(1 - cons.k[q], 1 / iters);

  const S = spec.maxSpheres ?? 8;
  const C = spec.maxCapsules ?? 16;
  const na = ties.length * 3;
  return {
    n, cols, rows, pos, rest, invMass, cons, kEff, iters,
    prev: Float32Array.from(spec.rest),
    snap: Float32Array.from(spec.rest),
    render: Float32Array.from(spec.rest),
    lra: { root, maxLen },
    sAlong, tris, triInv, wakeW, shieldW, ties, tieR, sectorMask,
    corrRows: spec.corrRows ?? 0,
    accel: new Float32Array(n * 3),
    /** Low-passed body turn rate (see substep). */
    omegaLP: new Float32Array(3),
    /** Turbulence per triangle (unit noise, 3 per triangle), refreshed once per tick. */
    turbN: new Float32Array(tris.length),
    turbFresh: false,
    anchors0: new Float32Array(na), anchors1: new Float32Array(na), anchorsW: new Float32Array(na),
    spheres0: new Float32Array(S * 4), spheres1: new Float32Array(S * 4), spheresW: new Float32Array(S * 4),
    caps0: new Float32Array(C * 7), caps1: new Float32Array(C * 7), capsW: new Float32Array(C * 7),
    sphereCount: 0, capsuleCount: 0, sphereMask: -1, capsuleMask: -1,
    ground0: { x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 }, ground1: { x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 },
    groundW: { x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 }, hasGround: false,
    damp: spec.damp ?? 0.975,
    cDrag: spec.cDrag ?? 0.6,
    shield: spec.shield ?? 0,
    dragPow: spec.dragPow ?? 0,
    dragRef: spec.dragRef ?? 5,
    tangK: spec.tangK ?? 0.08,
    maxAccel: spec.maxAccel ?? Infinity,
    airSat: spec.airSat ?? 40,
    hang: spec.hang ?? -1,
    lraSlack: spec.lraSlack ?? 1.05,
    vMax: spec.vMax ?? 12,
    transferV: spec.transferV ?? 7.2,
    rotShare: spec.rotShare ?? 0.85,
    rotMax: spec.rotMax ?? 0.35,
    margin: spec.margin ?? 0.008,
    friction: spec.friction ?? 0.6,
    groundFriction: spec.groundFriction ?? 0.5,
    turb: spec.turb ?? 0.12,
    /** Link-midpoint collision against the capsules (passes.solveEdgeCapsules). */
    edgeCollide: spec.edgeCollide ?? true,
    /** Scratch for solveEdgeCapsules (the free cloth's masses). */
    edgeMass: new Float32Array(n),
    tick: CAPE_TICK,
    /** Ticks per frame at most (the preset may lower it: Low runs 2, slow motion below 30 fps). */
    maxTicks: spec.maxTicks ?? CAPE_MAX_TICKS,
    acc: 0,
    time: 0,
    started: false,
    /** Ticks run by the last step (for tests and stats). */
    ticksLast: 0,
    /** Air speed over the cloth at the last tick, m/s (the fold field reads it). */
    airSpeed: 0,
  };
}

/**
 * @typedef {Object} CapeFrame  inputs for one rendered frame, all in the sim's local frame
 * @property {Float32Array} anchors  tie targets, xyz per tie
 * @property {Float32Array} [spheres] @property {number} [sphereCount] @property {number} [sphereMask]
 * @property {Float32Array} [capsules] @property {number} [capsuleCount] @property {number} [capsuleMask]
 * @property {{x:number,y:number,z:number,nx:number,ny:number,nz:number}|null} [ground]
 * @property {ArrayLike<number>} vel    body velocity, m/s
 * @property {ArrayLike<number>} omega  body angular velocity, rad/s
 * @property {ArrayLike<number>} wind   air velocity, m/s
 * @property {ArrayLike<number>} gravity  m/s^2
 * @property {{x:number,z:number,fx:number,fz:number,lo:number,hi?:number}|null} [sector]
 * @property {boolean} [resync]  the rider was not simulated: drop the stale velocity and input history
 */

/**
 * Change the tick length (distance bands: 1/60 near, 1/30 far), keeping every particle's
 * velocity: the verlet step is a displacement per substep, so it is rescaled.
 * @param {ReturnType<typeof createCapeSim>} sim @param {number} H
 */
export function setCapeTick(sim, H) {
  if (H === sim.tick) return;
  const k = H / sim.tick;
  const { pos, prev } = sim;
  for (let i = 0; i < pos.length; i++) prev[i] = pos[i] - (pos[i] - prev[i]) * k;
  // Keep the interpolation where it was: the render reads acc / H.
  const a = sim.acc / sim.tick;
  sim.tick = H;
  sim.acc = Math.max(-0.999, Math.min(0, a)) * H;
}

/** Change the constraint passes per substep (quality preset), keeping the stiffness. */
export function setCapeIters(sim, iters) {
  if (iters === sim.iters) return;
  sim.iters = iters;
  const { k, count } = sim.cons;
  for (let q = 0; q < count; q++) sim.kEff[q] = k[q] >= 1 ? 1 : 1 - Math.pow(1 - k[q], 1 / iters);
}

function copyInputs(sim, f) {
  sim.anchors1.set(f.anchors);
  const sc = f.sphereCount ?? 0;
  const cc = f.capsuleCount ?? 0;
  sim.sphereCount = sc;
  sim.capsuleCount = cc;
  sim.sphereMask = f.sphereMask ?? -1;
  sim.capsuleMask = f.capsuleMask ?? -1;
  for (let i = 0; i < sc * 4; i++) sim.spheres1[i] = f.spheres[i];
  for (let i = 0; i < cc * 7; i++) sim.caps1[i] = f.capsules[i];
  sim.hasGround = !!f.ground;
  if (f.ground) Object.assign(sim.ground1, f.ground);
}

function lerpInputs(sim, w) {
  const a0 = sim.anchors0, a1 = sim.anchors1, aw = sim.anchorsW;
  for (let i = 0; i < aw.length; i++) aw[i] = a0[i] + (a1[i] - a0[i]) * w;
  const s0 = sim.spheres0, s1 = sim.spheres1, sw = sim.spheresW;
  for (let i = 0; i < sim.sphereCount * 4; i++) sw[i] = s0[i] + (s1[i] - s0[i]) * w;
  const c0 = sim.caps0, c1 = sim.caps1, cw = sim.capsW;
  for (let i = 0; i < sim.capsuleCount * 7; i++) cw[i] = c0[i] + (c1[i] - c0[i]) * w;
  const g0 = sim.ground0, g1 = sim.ground1, g = sim.groundW;
  g.x = g0.x + (g1.x - g0.x) * w;
  g.y = g0.y + (g1.y - g0.y) * w;
  g.z = g0.z + (g1.z - g0.z) * w;
  let nx = g0.nx + (g1.nx - g0.nx) * w;
  let ny = g0.ny + (g1.ny - g0.ny) * w;
  let nz = g0.nz + (g1.nz - g0.nz) * w;
  const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
  g.nx = nx / nl; g.ny = ny / nl; g.nz = nz / nl;
}

function shiftInputs(sim) {
  sim.anchors0.set(sim.anchors1);
  sim.spheres0.set(sim.spheres1);
  sim.caps0.set(sim.caps1);
  Object.assign(sim.ground0, sim.ground1);
}

/**
 * Advance the cape by `dt` seconds of frame time and write `sim.render`. Pure apart from
 * mutating `sim`.
 * @param {ReturnType<typeof createCapeSim>} sim
 * @param {number} dt
 * @param {CapeFrame} f
 * @returns {number} ticks run
 */
export function stepCapeSim(sim, dt, f) {
  if (!(dt > 0)) dt = 0;
  dt = Math.min(dt, MAX_DT);
  const first = !sim.started;
  if (first || f.resync) {
    copyInputs(sim, f);
    shiftInputs(sim);
    sim.started = true;
    if (f.resync) sim.omegaLP.fill(0);
    if (f.resync && !first) {
      // Not simulated for a while: the shape is in the body's frame, so it is still where it
      // belongs; only the stale velocity goes (no settling jump, no reset pop).
      // At rest relative to the body means moving with it: prev = pos - u.
      const h = sim.tick / CAPE_SUBSTEPS;
      let ux = f.vel[0] * h, uy = f.vel[1] * h, uz = f.vel[2] * h;
      const ul = Math.sqrt(ux * ux + uy * uy + uz * uz);
      const um = sim.transferV * h;
      if (ul > um) {
        ux *= um / ul; uy *= um / ul; uz *= um / ul;
      }
      const { pos, prev } = sim;
      for (let i = 0; i < pos.length; i += 3) {
        prev[i] = pos[i] - ux;
        prev[i + 1] = pos[i + 1] - uy;
        prev[i + 2] = pos[i + 2] - uz;
      }
    }
  } else {
    shiftInputs(sim);
    copyInputs(sim, f);
  }
  const H = sim.tick;
  sim.acc += dt;
  let ticks = 0;
  // The sim runs up to one tick ahead of the frame and the render interpolates back to the
  // frame's time, so the cloth is drawn where it is now, not a tick late (a sprinting arm moves
  // 6 cm in a tick: a late cloth shows it through the sleeve of the cape). `acc` is the time
  // owed: after the loop it lies in (-H, 0].
  while (sim.acc > 1e-9 && ticks < sim.maxTicks) {
    sim.acc -= H;
    ticks++;
    // Frame fractions of this tick's start and end (inputs are interpolated to each substep).
    const w1 = dt > 0 ? Math.max(0, Math.min(1, (dt - sim.acc) / dt)) : 1;
    const w0 = dt > 0 ? Math.max(0, Math.min(1, (dt - sim.acc - H) / dt)) : 1;
    sim.snap.set(sim.pos);
    tick(sim, f, w0, w1, sim.damp, 1);
  }
  // Beyond the tick cap the rest of the frame is dropped (slow motion below 15 fps, no pop).
  if (sim.acc > 0) sim.acc = 0;
  sim.ticksLast = ticks;
  writeRender(sim, 1 + sim.acc / H);
  return ticks;
}

/** One tick: `CAPE_SUBSTEPS` substeps with inputs interpolated from frame share w0 to w1. */
function tick(sim, f, w0, w1, damp, transfer) {
  const h = sim.tick / CAPE_SUBSTEPS;
  // Turbulence and air speed are set once per tick.
  for (let s = 0; s < CAPE_SUBSTEPS; s++) {
    const w = w0 + ((w1 - w0) * (s + 1)) / CAPE_SUBSTEPS;
    lerpInputs(sim, w);
    sim.time += h;
    sim.turbFresh = s === 0;
    substep(sim, f, h, damp, transfer, s === CAPE_SUBSTEPS - 1);
  }
}

const rot = new Float64Array(9);

function substep(sim, f, h, damp, transfer, last = true) {
  const { pos, prev, invMass, n, accel, tris, triInv, ties, tieR, anchorsW } = sim;
  const vel = f.vel;
  // The body's turn rate reaches the cloth through a short low-pass (OMEGA_TAU): a turn that
  // reverses within a frame is a jerk no cloth hanging from shoulders feels at once. The
  // tethered yoke follows the real pose regardless (its targets are the skinned anchors).
  // A turn faster than any body can make (45 to 90 rad/s and up) is a scripted yaw jump: its
  // share fades to nothing, so it never swings the cape round (and it stays out of the filter).
  const fo = f.omega;
  const wl = Math.sqrt(fo[0] * fo[0] + fo[1] * fo[1] + fo[2] * fo[2]);
  const fade = Math.min(1, Math.max(0, (90 - wl) / 45));
  const om = sim.omegaLP;
  const ko = (1 - Math.exp(-h / OMEGA_TAU)) * fade;
  for (let k = 0; k < 3; k++) om[k] += (fo[k] * fade - om[k]) * ko;
  // Inertia transfer: the body moved by v h and turned by omega h; free particles keep up to
  // `transferV` of that motion in the world (they lag), the rest is carried with the body.
  let ux = vel[0] * h * transfer;
  let uy = vel[1] * h * transfer;
  let uz = vel[2] * h * transfer;
  const ul = Math.sqrt(ux * ux + uy * uy + uz * uz);
  const umax = sim.transferV * h;
  if (ul > umax) {
    const k = umax / ul;
    ux *= k; uy *= k; uz *= k;
  }
  // Untransferred body velocity: seen by the cloth as air.
  const bx = vel[0] - ux / h;
  const by = vel[1] - uy / h;
  const bz = vel[2] - uz / h;
  const share = sim.rotShare * transfer * fade;
  let ax = om[0] * h * share;
  let ay = om[1] * h * share;
  let az = om[2] * h * share;
  const al = Math.sqrt(ax * ax + ay * ay + az * az);
  const amax = sim.rotMax / CAPE_SUBSTEPS;
  if (al > amax) {
    const k = amax / al;
    ax *= k; ay *= k; az *= k;
  }
  const doRot = al > 1e-7;
  if (doRot) {
    // Rotation by -a (the world turns the other way in the body's frame), Rodrigues.
    const th = Math.min(al, amax);
    const kx = -ax / al, ky = -ay / al, kz = -az / al;
    const c = Math.cos(th), s = Math.sin(th), t1 = 1 - c;
    rot[0] = c + kx * kx * t1; rot[1] = kx * ky * t1 - kz * s; rot[2] = kx * kz * t1 + ky * s;
    rot[3] = ky * kx * t1 + kz * s; rot[4] = c + ky * ky * t1; rot[5] = ky * kz * t1 - kx * s;
    rot[6] = kz * kx * t1 - ky * s; rot[7] = kz * ky * t1 + kx * s; rot[8] = c + kz * kz * t1;
  }
  for (let i = 0; i < n; i++) {
    if (invMass[i] === 0) continue;
    const k = i * 3;
    if (doRot) {
      let x = pos[k], y = pos[k + 1], z = pos[k + 2];
      pos[k] = rot[0] * x + rot[1] * y + rot[2] * z;
      pos[k + 1] = rot[3] * x + rot[4] * y + rot[5] * z;
      pos[k + 2] = rot[6] * x + rot[7] * y + rot[8] * z;
      x = prev[k]; y = prev[k + 1]; z = prev[k + 2];
      prev[k] = rot[0] * x + rot[1] * y + rot[2] * z;
      prev[k + 1] = rot[3] * x + rot[4] * y + rot[5] * z;
      prev[k + 2] = rot[6] * x + rot[7] * y + rot[8] * z;
    }
    pos[k] -= ux; pos[k + 1] -= uy; pos[k + 2] -= uz;
    prev[k] -= ux; prev[k + 1] -= uy; prev[k + 2] -= uz;
  }

  // Aerodynamics per triangle: relative air = wind - (particle velocity + untransferred body
  // velocity), softly saturated, normal drag growing with speed plus a little skin drag.
  accel.fill(0);
  const wx = f.wind[0], wy = f.wind[1], wz = f.wind[2];
  const inv3h = 1 / (3 * h);
  const sat = sim.airSat;
  const cD = sim.cDrag;
  const dp = sim.dragPow;
  const dref = sim.dragRef;
  const tk = sim.tangK;
  const turbA = sim.turb;
  const tt = sim.time;
  let airSum = 0;
  // A following wind (air overtaking the body from behind) leaves a wake round the body: the
  // side edges and the hem get stronger turbulence with a share along the cloth, so a cape
  // pressed onto the back by a tail wind still flutters at its edges instead of lying still.
  const sec = f.sector;
  const fwx = sec ? sec.fx : 0;
  const fwz = sec ? sec.fz : -1;
  const awx = wx - vel[0], awz = wz - vel[2];
  const awl = Math.sqrt(awx * awx + awz * awz);
  const tail = awl > 1e-3 ? Math.max(0, (awx * fwx + awz * fwz) / awl) * Math.min(1, Math.max(0, (awl - 2) / 6)) : 0;
  // A head wind (air from the front, a run) is partly kept off the upper back by the body.
  const head = sim.shield > 0 && awl > 1e-3 ? sim.shield * Math.max(0, -(awx * fwx + awz * fwz) / awl) : 0;
  for (let t = 0; t < tris.length; t += 3) {
    const ia = tris[t], ib = tris[t + 1], id = tris[t + 2];
    const a = ia * 3, b = ib * 3, d = id * 3;
    const vx = (pos[a] - prev[a] + pos[b] - prev[b] + pos[d] - prev[d]) * inv3h + bx;
    const vy = (pos[a + 1] - prev[a + 1] + pos[b + 1] - prev[b + 1] + pos[d + 1] - prev[d + 1]) * inv3h + by;
    const vz = (pos[a + 2] - prev[a + 2] + pos[b + 2] - prev[b + 2] + pos[d + 2] - prev[d + 2]) * inv3h + bz;
    let rx = wx - vx;
    let ry = wy - vy;
    let rz = wz - vz;
    let rl = Math.sqrt(rx * rx + ry * ry + rz * rz);
    let tx = 0, ty = 0, tz = 0, tw = 0;
    if (turbA > 0 && rl > 0.2) {
      // Band-limited turbulence travelling with the air: 1.5 Hz at rest to about 6 Hz at
      // 62 m/s, sampled once per tick (it is far slower than the tick).
      const tn = sim.turbN;
      if (sim.turbFresh) {
        const cx = pos[a] + pos[b] + pos[d];
        const cy = pos[a + 1] + pos[b + 1] + pos[d + 1];
        const cz = pos[a + 2] + pos[b + 2] + pos[d + 2];
        const fr = 9.4 + 0.45 * Math.min(rl, 70);
        const n1 = Math.sin(cx * 2.1 + cy * 3.3 - tt * fr) * 0.6 + Math.sin(cz * 4.7 - cy * 2.3 - tt * fr * 1.37 + 1.3) * 0.4;
        const n2 = Math.sin(cy * 2.9 - cz * 1.9 - tt * fr * 0.83 + 2.1) * 0.6 + Math.sin(cx * 5.3 + cz * 3.1 - tt * fr * 1.21 + 0.4) * 0.4;
        tn[t] = n1;
        tn[t + 1] = 0.6 * n2;
        tn[t + 2] = 0.5 * n1 - 0.5 * n2;
      }
      const wk = tail * sim.wakeW[t / 3];
      const ta = turbA * rl * (1 + WAKE * wk);
      tx = ta * tn[t];
      ty = ta * tn[t + 1];
      tz = ta * tn[t + 2];
      tw = wk;
      rx += tx;
      ry += ty;
      rz += tz;
      rl = Math.sqrt(rx * rx + ry * ry + rz * rz);
    }
    airSum += rl;
    if (rl < 1e-6) continue;
    const ks = sat / (sat + rl);
    rx *= ks; ry *= ks; rz *= ks;
    rl *= ks;
    const e1x = pos[b] - pos[a], e1y = pos[b + 1] - pos[a + 1], e1z = pos[b + 2] - pos[a + 2];
    const e2x = pos[d] - pos[a], e2y = pos[d + 1] - pos[a + 1], e2z = pos[d + 2] - pos[a + 2];
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (nl < 1e-12) continue;
    nx /= nl; ny /= nl; nz /= nl;
    const g = cD * (dp > 0 ? 1 + Math.pow(rl / dref, dp) : 1) * (head > 0 ? 1 - head * sim.shieldW[t / 3] : 1);
    const rn = rx * nx + ry * ny + rz * nz;
    let fx = rn * nx * g + (rx - rn * nx) * g * tk;
    let fy = rn * ny * g + (ry - rn * ny) * g * tk;
    let fz = rn * nz * g + (rz - rn * nz) * g * tk;
    if (tw > 0) {
      // The wake's turbulence also drags along the cloth (it is not blocked by the body).
      const ks2 = ks * g * WAKE_TANG * tw;
      const tnn = tx * nx + ty * ny + tz * nz;
      fx += (tx - tnn * nx) * ks2;
      fy += (ty - tnn * ny) * ks2;
      fz += (tz - tnn * nz) * ks2;
    }
    for (let q = 0; q < 3; q++) {
      const i = tris[t + q];
      const w = triInv[i];
      accel[i * 3] += fx * w;
      accel[i * 3 + 1] += fy * w;
      accel[i * 3 + 2] += fz * w;
    }
  }
  sim.airSpeed = airSum / (tris.length / 3);

  // Integrate: damp the body-relative velocity, cap it, add gravity and air.
  const h2 = h * h;
  const gx = f.gravity[0], gy = f.gravity[1], gz = f.gravity[2];
  const amaxA = sim.maxAccel;
  const vcap = sim.vMax * h;
  for (let i = 0; i < n; i++) {
    if (invMass[i] === 0) continue;
    const k = i * 3;
    let ex = accel[k], ey = accel[k + 1], ez = accel[k + 2];
    if (amaxA < Infinity) {
      const l = Math.sqrt(ex * ex + ey * ey + ez * ez);
      if (l > amaxA) {
        const s = amaxA / l;
        ex *= s; ey *= s; ez *= s;
      }
    }
    // Body-relative displacement this substep (a particle carried by the body moves by u).
    let vx = (pos[k] - prev[k] - ux) * damp;
    let vy = (pos[k + 1] - prev[k + 1] - uy) * damp;
    let vz = (pos[k + 2] - prev[k + 2] - uz) * damp;
    const vl = Math.sqrt(vx * vx + vy * vy + vz * vz);
    if (vl > vcap) {
      const s = vcap / vl;
      vx *= s; vy *= s; vz *= s;
    }
    const x = pos[k], y = pos[k + 1], z = pos[k + 2];
    prev[k] = x; prev[k + 1] = y; prev[k + 2] = z;
    pos[k] = x + vx + ux + (gx + ex) * h2;
    pos[k + 1] = y + vy + uy + (gy + ey) * h2;
    pos[k + 2] = z + vz + uz + (gz + ez) * h2;
  }
  // Pinned particles sit on their anchors; their previous position carries the body's motion.
  for (let p = 0; p < ties.length; p++) {
    if (tieR[p] > 0) continue;
    const k = ties[p] * 3;
    const o = p * 3;
    prev[k] = anchorsW[o] - ux; prev[k + 1] = anchorsW[o + 1] - uy; prev[k + 2] = anchorsW[o + 2] - uz;
    pos[k] = anchorsW[o]; pos[k + 1] = anchorsW[o + 1]; pos[k + 2] = anchorsW[o + 2];
  }

  // Constraints.
  // Tethers first: the links then share out whatever they moved (no stretch left behind).
  solveTethers(sim);
  for (let it = 0; it < sim.iters; it++) solveDistances(sim, sim.kEff);
  // Again after the links: the hanging cloth pulls the yoke rows off their targets otherwise.
  solveTethers(sim);
  solveLra(sim, sim.lraSlack);
  if (sim.hang >= 0) solveHang(sim);
  const sw = sim.spheresW, cw = sim.capsW;
  const gp = sim.hasGround ? sim.groundW : null;
  solveColliders(sim, sw, sim.sphereCount, sim.sphereMask, cw, sim.capsuleCount, sim.capsuleMask, sim.margin, sim.friction, true, sim.sectorMask, gp);
  if (f.sector) solveSector(sim, f.sector, sim.sectorMask);
  if (sim.hasGround) solveGround(sim, sim.groundW, GROUND_CLEARANCE, sim.groundFriction);
  // One more structural pass, so collisions and tethers leave no stretch, then the wedge (the
  // cloak stays behind the body), then the shapes again: the body has the last word, so a limb
  // swinging into the side panel is never left inside the cloth. Link midpoints against the
  // limbs too (the cloth between two particles cannot pass through an arm or a shin).
  solveDistances(sim, sim.kEff, true);
  if (f.sector) solveSector(sim, f.sector, sim.sectorMask);
  // The wedge moves particles on their own: share that out along the links once more (a yaw
  // spike pressing the back round the torso stretched one link to 1.35 for a frame, review round 2).
  solveDistances(sim, sim.kEff, true, true);
  if (f.sector) solveSector(sim, f.sector, sim.sectorMask);
  // Link and cell centres against the limbs once a tick (the last substep): limbs move less
  // than a link length in a tick.
  if (sim.edgeCollide && last) solveEdgeCapsules(sim, cw, sim.capsuleCount, sim.capsuleMask, sim.margin, sim.friction, gp, sim.sectorMask);
  solveColliders(sim, sw, sim.sphereCount, sim.sphereMask, cw, sim.capsuleCount, sim.capsuleMask, sim.margin, sim.friction, false, null, gp);
  if (sim.hasGround) solveGround(sim, sim.groundW, GROUND_CLEARANCE, sim.groundFriction);
}

/** Soft yoke: each tied particle stays within its radius of its anchor. */
function solveTethers(sim) {
  const { pos, ties, tieR, anchorsW } = sim;
  for (let p = 0; p < ties.length; p++) {
    const r = tieR[p];
    if (r <= 0) continue;
    const k = ties[p] * 3;
    const o = p * 3;
    const dx = pos[k] - anchorsW[o];
    const dy = pos[k + 1] - anchorsW[o + 1];
    const dz = pos[k + 2] - anchorsW[o + 2];
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > r * r) {
      const s = r / Math.sqrt(d2);
      pos[k] = anchorsW[o] + dx * s;
      pos[k + 1] = anchorsW[o + 1] + dy * s;
      pos[k + 2] = anchorsW[o + 2] + dz * s;
    }
  }
}

/** A cloak may swing out but never rise over its own neckline: cap height per column. */
function solveHang(sim) {
  const { pos, prev } = sim;
  const { root } = sim.lra;
  const sAlong = sim.sAlong;
  for (let i = 0; i < sim.n; i++) {
    const r = root[i];
    if (r < 0) continue;
    const k = i * 3 + 1;
    const top = pos[r * 3 + 1] - sim.hang * sAlong[i];
    if (pos[k] > top) {
      // Soft: only half the excess per substep, so the cap never reads as a hard stop.
      const d = (pos[k] - top) * 0.5;
      pos[k] -= d;
      prev[k] = Math.min(prev[k], pos[k] + d * 0.5);
    }
  }
}

/**
 * Interpolate the last two ticks into `sim.render`, then move the pinned particles onto the
 * current frame's anchors, easing that correction out down the column (no lag at the neck).
 */
function writeRender(sim, alpha) {
  const { pos, snap, render } = sim;
  for (let i = 0; i < render.length; i++) render[i] = snap[i] + (pos[i] - snap[i]) * alpha;
  const R = sim.corrRows;
  const cols = sim.cols;
  const a1 = sim.anchors1;
  for (let p = 0; p < sim.ties.length; p++) {
    if (sim.tieR[p] > 0) continue;
    const i = sim.ties[p];
    const k = i * 3;
    const dx = a1[p * 3] - render[k];
    const dy = a1[p * 3 + 1] - render[k + 1];
    const dz = a1[p * 3 + 2] - render[k + 2];
    for (let r = 0; r <= R; r++) {
      const j = i + r * cols;
      if (j >= sim.n) break;
      const w = 1 - r / (R + 1);
      const q = j * 3;
      render[q] += dx * w;
      render[q + 1] += dy * w;
      render[q + 2] += dz * w;
    }
  }
}

/**
 * Body-relative acceleration of the rendered particles between three consecutive frames,
 * m/s^2 (the smoothness metric of docs/notes/v2-cape.md section 3). Pure helper for tests
 * and probe views.
 * @param {Float32Array} a @param {Float32Array} b @param {Float32Array} c renders at t-2, t-1, t
 * @param {number} dt1 @param {number} dt2 frame times
 * @param {Float32Array} invMass only free particles count
 * @returns {{ mean: number, max: number }}
 */
export function renderAccel(a, b, c, dt1, dt2, invMass) {
  let sum = 0;
  let max = 0;
  let cnt = 0;
  for (let i = 0; i < invMass.length; i++) {
    if (invMass[i] === 0) continue;
    const k = i * 3;
    let s = 0;
    for (let j = 0; j < 3; j++) {
      const v1 = (b[k + j] - a[k + j]) / dt1;
      const v2 = (c[k + j] - b[k + j]) / dt2;
      const acc = (v2 - v1) / (0.5 * (dt1 + dt2));
      s += acc * acc;
    }
    const m = Math.sqrt(s);
    sum += m;
    if (m > max) max = m;
    cnt++;
  }
  return { mean: cnt ? sum / cnt : 0, max };
}

export { pushOut };
