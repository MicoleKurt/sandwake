/**
 * How the Caller's body rides the Waker's back: his boots move with the pad, and his weight,
 * hung over them on springs, follows a beat later. Three things drive it, all sampled from the
 * pad's real motion:
 * - its change of velocity each frame, given to the springs as an impulse (no division by the
 *   frame time, so 20 and 144 fps give the same ride): knees fold as the back comes up, he goes
 *   light over a crest, sinks when it lands, is thrown back when it surges;
 * - where "down" is for him (gravity plus the turn's pull), which he leans to: into the bend,
 *   upright on a slope;
 * - a slow drag rhythm and small balance corrections from drifting noise, quicker with speed.
 * Pure state and arithmetic, fixed sub-steps, no allocation per frame.
 *
 * Rig space: the figure faces -z, +x is its right, +y off the hide. Lean `lat` positive is to
 * his right, `lon` positive is back.
 * @module rideRig/rideSway
 */

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
/** Soft limit: linear near 0, never past +-m. */
const soft = (x, m) => m * Math.tanh(x / m);
const G = 9.81;
const SUB = 1 / 120;

/** Spring rates (rad/s) and damping ratios; limits in metres and radians. */
export const SWAY = Object.freeze({
  heave: [7.5, 0.42],
  side: [5, 0.42],
  fore: [5.5, 0.45],
  lean: [4.2, 0.5],
  trunk: [6, 0.36],
  twist: [5, 0.42],
  /** Deepest knee fold and highest rise from the stance. */
  down: 0.27,
  up: 0.1,
  sideMax: 0.13,
  foreMax: 0.17,
  leanMax: 0.42,
  lonMax: 0.34,
  twistMax: 0.32,
});

/** Smooth noise in -1..1 that does not repeat within a ride. */
export function drift(t, seed) {
  const i = Math.floor(t);
  const f = t - i;
  const h = (n) => {
    const s = Math.sin(n * 127.1 + seed * 311.7) * 43758.5453;
    return 2 * (s - Math.floor(s)) - 1;
  };
  const k = f * f * f * (f * (6 * f - 15) + 10);
  const a = h(i);
  return a + (h(i + 1) - a) * k;
}

/** @returns sway state; the fields below `// out` are what the pose reads. */
export function createSway() {
  return {
    ready: false,
    moving: false,
    px: 0, py: 0, pz: 0,
    vx: 0, vy: 0, vz: 0,
    fx: 0, fz: 0,
    /** Low-passed acceleration on the rig axes: right and back. */
    ax: 0, az: 0,
    yawV: 0,
    y: 0, yV: 0, s: 0, sV: 0, f: 0, fV: 0,
    l: 0, lV: 0, n: 0, nV: 0, tl: 0, tlV: 0, tn: 0, tnV: 0, w: 0, wV: 0,
    /** Noise clock and drag-rhythm phase. */
    clock: 0, phase: 0,
    // out
    heave: 0, side: 0, fore: 0, lat: 0, lon: 0, trunkLat: 0, trunkLon: 0, twist: 0,
    upLat: 0, upLon: 0,
    /** -1 on a back that climbs steeply .. 1 on one that drops, eased. */
    steep: 0, rhythm: 0, rhythm2: 0, s01: 0,
  };
}

/** Forget the motion (a new mount, a teleport): he stands in the stance, at rest. */
export function resetSway(S) {
  S.ready = false;
  S.y = S.yV = S.s = S.sV = S.f = S.fV = S.l = S.lV = S.n = S.nV = 0;
  S.tl = S.tlV = S.tn = S.tnV = S.w = S.wV = S.ax = S.az = S.yawV = S.steep = 0;
}

/**
 * Advance one frame.
 * @param {ReturnType<typeof createSway>} S
 * @param {number} dt seconds
 * @param {{x: number, y: number, z: number}} p the pad under him (world)
 * @param {{x: number, y: number, z: number}} X rig right @param {{x: number, y: number, z: number}} Y rig up
 * @param {{x: number, y: number, z: number}} Z rig back (all world, unit)
 * @param {number} speed01 0..1 @param {number} steer -1..1, positive to his left
 * @param {number} [turn] sideways pull of the Waker's own turn at its head, m/s^2, positive to
 *   his right: the bend reaches the saddle about two seconds later, and he leans to meet it
 */
export function stepSway(S, dt, p, X, Y, Z, speed01, steer, turn = 0) {
  if (!(dt > 0)) return S;
  S.s01 = speed01;
  let ix = 0;
  let iy = 0;
  let iz = 0;
  let iw = 0;
  const far = Math.hypot(p.x - S.px, p.y - S.py, p.z - S.pz) > 130 * dt + 1;
  if (S.ready && far) resetSway(S); // moved, not ridden: a teleport or a load
  if (S.ready) {
    // A body does not feel a single frame: the pad's velocity is taken over 40 ms, and its change
    // is held to 7 g. (For about 1.5 s after a breach lands the simulated spine jumps up to a metre
    // to and fro along itself; unfiltered, that shook him like a rag.)
    const kV = S.moving ? 1 - Math.exp(-dt / 0.04) : 1;
    const vx = S.vx + ((p.x - S.px) / dt - S.vx) * kV;
    const vy = S.vy + ((p.y - S.py) / dt - S.vy) * kV;
    const vz = S.vz + ((p.z - S.pz) / dt - S.vz) * kV;
    const most = 70 * dt;
    // Turn of the pad about his up axis, positive to his left.
    const yawV = Math.asin(clamp((Z.x - S.fx) * X.x + (Z.z - S.fz) * X.z, -0.5, 0.5)) / dt;
    if (S.moving) {
      const dx = vx - S.vx;
      const dy = vy - S.vy;
      const dz = vz - S.vz;
      ix = clamp(dx * X.x + dy * X.y + dz * X.z, -most, most);
      iy = clamp(dx * Y.x + dy * Y.y + dz * Y.z, -most, most);
      iz = clamp(dx * Z.x + dy * Z.y + dz * Z.z, -most, most);
      iw = clamp(yawV - S.yawV, -1, 1);
    }
    S.yawV = yawV;
    S.vx = vx;
    S.vy = vy;
    S.vz = vz;
    S.moving = true;
  } else S.moving = false;
  S.ready = true;
  S.px = p.x;
  S.py = p.y;
  S.pz = p.z;
  S.fx = Z.x;
  S.fz = Z.z;

  S.upLat = Math.atan2(X.y, Math.max(0.2, Y.y));
  S.upLon = Math.atan2(Z.y, Math.max(0.2, Y.y));
  S.steep += (steepness(S.upLon) - S.steep) * (1 - Math.exp(-dt / 0.16));
  const n = Math.max(1, Math.ceil(dt / SUB - 1e-6));
  const h = dt / n;
  const kA = 1 - Math.exp(-h / 0.35);
  for (let i = 0; i < n; i++) {
    const jx = ix / n;
    const jz = iz / n;
    // The slow part of the pull is what he leans to, the quick part throws him.
    S.ax += (jx / h - S.ax) * kA;
    S.az += (jz / h - S.az) * kA;
    const latT = soft(0.75 * Math.atan2(G * X.y + 0.5 * S.ax + 0.6 * turn, G * Math.max(0.2, Y.y)) - 0.1 * steer, SWAY.leanMax);
    const lonT = soft(0.75 * Math.atan2(G * Z.y + 0.12 * S.az, G * Math.max(0.2, Y.y)), SWAY.lonMax);
    spring(S, 'y', 'yV', SWAY.heave, 0, -iy / n, h);
    spring(S, 's', 'sV', SWAY.side, 0, -0.5 * (jx - S.ax * h), h);
    spring(S, 'f', 'fV', SWAY.fore, 0, -0.45 * jz, h);
    spring(S, 'l', 'lV', SWAY.lean, latT, 0, h);
    spring(S, 'n', 'nV', SWAY.lean, lonT, 0, h);
    // The trunk answers the hips: later, and a little past them.
    spring(S, 'tl', 'tlV', SWAY.trunk, S.l, 0, h);
    spring(S, 'tn', 'tnV', SWAY.trunk, S.n, 0, h);
    spring(S, 'w', 'wV', SWAY.twist, 0, -0.7 * (iw / n), h);
  }
  // Noise clocks: about one correction a second at a crawl, two at full speed.
  S.clock += dt * (0.8 + 1.1 * speed01);
  S.phase += dt * Math.PI * 2 * (0.6 + 0.7 * speed01) * (1 + 0.3 * drift(S.clock * 0.37, 9));
  const amp = (0.4 + 0.6 * speed01) * (0.75 + 0.35 * drift(S.clock * 0.23, 5));
  S.rhythm = amp * Math.sin(S.phase);
  S.rhythm2 = amp * Math.sin(S.phase * 0.5 + 0.8);

  const y = S.y + 0.02 * S.rhythm;
  S.heave = y > 0 ? soft(y, SWAY.up) : soft(y, SWAY.down);
  S.side = soft(S.s, SWAY.sideMax) + 0.02 * S.rhythm2 + 0.014 * drift(S.clock, 1);
  S.fore = soft(S.f, SWAY.foreMax) + 0.012 * drift(S.clock * 0.9, 2);
  S.lat = clamp(S.l, -0.5, 0.5);
  S.lon = clamp(S.n, -0.42, 0.42);
  S.trunkLat = clamp(S.tl, -0.55, 0.55) + 0.022 * drift(S.clock * 1.1, 3) - 0.02 * S.rhythm2;
  S.trunkLon = clamp(S.tn, -0.45, 0.45) + 0.02 * drift(S.clock * 0.8, 4);
  S.twist = soft(S.w, SWAY.twistMax) + 0.03 * drift(S.clock * 0.7, 6);
  return S;
}

/** -1 (a back that climbs steeply) .. 1 (one that drops): 0 on dune slopes, eased. */
function steepness(lon) {
  const t = clamp((Math.abs(lon) - 0.18) / 0.5, 0, 1);
  return Math.sign(lon) * t * t * (3 - 2 * t);
}

/** How much of his weight hangs on the reins, 0..1: leaning back, or on a steep back either way. */
export function reinLoad(S) {
  return Math.min(1, 0.6 + 5 * Math.max(0, S.lon) + Math.abs(S.steep));
}

/** Semi-implicit damped spring toward `to`, with the velocity change `kick` this sub-step. */
function spring(S, x, v, rate, to, kick, h) {
  const wn = rate[0];
  const z = rate[1];
  const nv = (S[v] + kick + wn * wn * (to - S[x]) * h) / (1 + 2 * z * wn * h + wn * wn * h * h);
  S[v] = clamp(nv, -9, 9);
  S[x] = clamp(S[x] + S[v] * h, -0.7, 0.7);
}

/**
 * Add the sway to the riding stance.
 * @param {Float32Array} L layer (holds the rein stance) @param {Record<string, number>} CH
 * @param {ReturnType<typeof createSway>} S
 * @param {number} lookYaw where the Waker's head lies, radians to his left
 * @param {number} air 0..1 in a breach
 */
export function applySway(L, CH, S, lookYaw, air) {
  const lat = S.lat;
  const lon = S.lon;
  const tl = S.trunkLat;
  const tn = S.trunkLon;
  const fold = Math.max(0, -S.heave);
  // Hips: over the inside leg in a bend, down into the knees as the back comes up.
  L[CH.pelX] += 0.6 * Math.sin(lat) + S.side;
  L[CH.pelY] += S.heave - 0.1 * lat * lat;
  L[CH.pelZ] += 0.42 * Math.sin(lon) + S.fore;
  L[CH.pelRoll] -= 0.25 * lat + 0.5 * S.side;
  L[CH.pelPitch] += 0.25 * lon - 0.35 * fold;
  L[CH.pelYaw] += 0.5 * S.twist;
  // Trunk: carries on the lean, against the hips' quick shifts, and folds forward with the knees.
  const roll = 0.55 * tl - 0.9 * S.side;
  L[CH.spRoll] -= 0.5 * roll;
  L[CH.chRoll] -= 0.5 * roll;
  const pitch = 0.5 * tn + 0.7 * S.fore - 0.7 * fold;
  L[CH.spPitch] += 0.5 * pitch;
  L[CH.chPitch] += 0.5 * pitch;
  L[CH.chYaw] += 0.5 * S.twist;
  // A steep back in a breach: down the slope he sits back and low over his boots, up it he
  // folds forward over them. (Leaning alone is limited: he hung off the climb and tipped
  // head first down the slope.)
  const dn = Math.max(0, S.steep);
  const cl = Math.max(0, -S.steep);
  L[CH.pelY] -= 0.2 * dn + 0.14 * cl;
  L[CH.pelZ] += 0.18 * dn - 0.2 * cl;
  L[CH.pelPitch] += 0.14 * dn - 0.18 * cl;
  L[CH.spPitch] += 0.24 * dn - 0.24 * cl;
  L[CH.chPitch] += 0.18 * dn - 0.14 * cl;
  // Head: level with the horizon most of the way, eyes on where the Waker goes.
  const trunkRoll = L[CH.pelRoll] + L[CH.spRoll] + L[CH.chRoll];
  L[CH.hdRoll] += clamp(-0.8 * trunkRoll - 0.7 * S.upLat, -0.4, 0.4);
  L[CH.hdPitch] += clamp(-0.8 * (0.25 * lon - 0.35 * fold + pitch) + 0.6 * S.upLon, -0.35, 0.35);
  L[CH.hdYaw] = clamp(lookYaw - 0.8 * (L[CH.pelYaw] + L[CH.spYaw] + L[CH.chYaw]), -0.95, 0.95);
  // Arms: the fists stay with the reins while the body moves under them; the outside arm opens
  // for balance, both open in the air.
  const armP = 1.1 * fold - 0.6 * pitch;
  const pull = 1.6 * S.fore;
  L[CH.shLp] += armP + 0.05 * drift(S.clock * 1.3, 7);
  L[CH.shRp] += armP + 0.05 * drift(S.clock * 1.2, 8);
  L[CH.elL] = clamp(L[CH.elL] - pull + 0.8 * fold + 0.07 * S.rhythm, 0.05, 1.9);
  L[CH.elR] = clamp(L[CH.elR] - pull + 0.8 * fold - 0.07 * S.rhythm, 0.05, 1.9);
  L[CH.shLr] += 0.6 * Math.max(0, tl) + 0.25 * air;
  L[CH.shRr] += 0.6 * Math.max(0, -tl) + 0.25 * air;
}
