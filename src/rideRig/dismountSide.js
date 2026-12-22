/**
 * Getting off on either side (docs/notes/v2-play.md 2): which side, whether it can be used,
 * and the way down. Pure numbers, no three.js, no allocation after creation.
 *
 * Side convention everywhere: +1 is the Caller's right (the D key), -1 his left (A). The world
 * vector is `callerRight` = forward x up; for heading 0 (forward +z) that is -x.
 * @module rideRig/dismountSide
 */
import { WORM, bodyRadius, DISMOUNT_OUT } from '../worm/wormSim.js';

/** Seconds at the top before he moves: hands open, the keys are read again at the end of it. */
export const RELEASE = 0.15;
/** The Caller looks this far outward from the Waker's heading once he is down, radians. */
export const LAND_TURN = (40 * Math.PI) / 180;
/** Metres either side of the landing, along the way he goes, that are looked at too. */
const REACH = 4;

const R = bodyRadius(WORM.SADDLE_S);
/** Half axes of the body's section at the saddle (wormSim.js: 1.06 wide, 0.94 high). */
export const SECTION = Object.freeze({ a: 1.06 * R, b: 0.94 * R });

/**
 * The Caller's right on the ground (unit x, z), from the saddle frame: forward x up, flattened.
 * @param {{x: number, y: number, z: number}|null|undefined} f saddle forward
 * @param {{x: number, y: number, z: number}} u saddle up
 * @param {number} heading the Waker's heading, used when the saddle stands on its nose
 * @param {{x: number, y: number, z: number}} out
 */
export function callerRight(f, u, heading, out) {
  let x = f ? f.y * u.z - f.z * u.y : 0;
  let z = f ? f.x * u.y - f.y * u.x : 0;
  let l = Math.hypot(x, z);
  if (l < 1e-3) {
    x = -Math.cos(heading);
    z = Math.sin(heading);
    l = 1;
  }
  out.x = x / l;
  out.y = 0;
  out.z = z / l;
  return out;
}

/**
 * The side the Caller asks for: a held key, else the camera's side, else his right.
 * @param {number} moveX    -1..1, positive for D
 * @param {number} camRight metres the camera stands to his right of the saddle
 * @returns {1|-1}
 */
export function wantedSide(moveX, camRight) {
  if (moveX > 0.3) return 1;
  if (moveX < -0.3) return -1;
  return camRight < -0.5 ? -1 : 1;
}

/**
 * The side he gets: the wanted one unless it is blocked and the other is not; with both blocked,
 * the one with more room from rock.
 * @param {number} want +1 or -1
 * @param {boolean} rightBlocked @param {boolean} leftBlocked
 * @param {number} rightRoom metres to rock @param {number} leftRoom
 * @returns {1|-1}
 */
export function chooseSide(want, rightBlocked, leftBlocked, rightRoom, leftRoom) {
  if (rightBlocked && leftBlocked) return rightRoom >= leftRoom ? 1 : -1;
  if (want > 0) return rightBlocked ? -1 : 1;
  return leftBlocked ? 1 : -1;
}

/**
 * @typedef {Object} DismountGround
 * @property {(x: number, z: number) => number} heightAt
 * @property {(x: number, z: number) => string} surfaceAt
 * @property {(x: number, z: number) => number} rockDistance
 * @property {(x: number, z: number) => number} normalY  y of the ground's unit normal
 * @property {(x: number, z: number) => number} standAt  ground including boulders and aprons
 * @property {(x: number, z: number, r: number) => boolean} propNear a landmark's collider within r
 */

const STEEP = Math.cos((34 * Math.PI) / 180);
const n1 = 1e-9;

/**
 * Why a landing cannot be used, or ''.
 * @param {DismountGround} q
 * @param {number} x @param {number} z the landing
 * @param {number} dx @param {number} dz unit way he goes, outward
 * @param {number} footY ground height under the saddle
 * @returns {''|'rock'|'water'|'steep'}
 */
export function landingBlocked(q, x, z, dx, dz, footY) {
  if (q.rockDistance(x, z) < 4) return 'rock';
  if (q.surfaceAt(x, z) === 'water') return 'water';
  const h = q.heightAt(x, z);
  if (q.standAt(x, z) - h > 0.6 || q.propNear(x, z, 2.5)) return 'rock';
  if (q.normalY(x, z) < STEEP - n1 || h < footY - 8 || h > footY + 6) return 'steep';
  // The ground he comes in over, and the first steps he takes.
  if (h - q.heightAt(x + dx * REACH, z + dz * REACH) > 4) return 'steep';
  if (q.heightAt(x - dx * REACH, z - dz * REACH) - h > 4) return 'steep';
  return '';
}

// ---- The way down --------------------------------------------------------------------------

/**
 * Way down in the body's section, drawn once for the right side (x out from the axis, y up from
 * it) and mirrored by the caller: over the shoulder and down the hide, then off it along the
 * tangent to the landing. `u` 0..1 is the share of the way.
 */
export function createDismountPath() {
  return { th: 1, la: 1, lb: 1, px: 0, py: 0, cx: 0, cy: 0, lx: 0, ly: 0 };
}

/** @param {ReturnType<typeof createDismountPath>} P @param {number} lx @param {number} ly landing */
export function planDismountPath(P, lx, ly) {
  const { a, b } = SECTION;
  // Leave the hide where the tangent passes inside the landing (a low landing: further round).
  let th = 1.05;
  for (; th < 1.45; th += 0.05) {
    const s = Math.sin(th);
    const c = Math.cos(th);
    // Outside of the tangent line at th by at least 0.8 m.
    if ((lx * s) / a + (ly * c) / b > 1 + 0.8 / a) break;
  }
  P.th = th;
  P.px = a * Math.sin(th);
  P.py = b * Math.cos(th);
  P.lx = lx;
  P.ly = ly;
  const chord = Math.hypot(lx - P.px, ly - P.py);
  const tx = a * Math.cos(th);
  const ty = -b * Math.sin(th);
  const tl = Math.hypot(tx, ty);
  P.cx = P.px + (tx / tl) * chord * 0.5;
  P.cy = P.py + (ty / tl) * chord * 0.5;
  P.la = ((a + b) / 2) * th;
  P.lb = chord * 1.03;
  return P;
}

/**
 * Point of the way (his boots) at share `u`, and `t`, 0 on the back to 1 where he leaves the hide.
 * @param {ReturnType<typeof createDismountPath>} P @param {number} u
 * @param {{x: number, y: number, on: number, nx: number, ny: number}} out n: the hide's outward normal
 */
export function dismountPathAt(P, u, out) {
  const { a, b } = SECTION;
  const d = Math.min(1, Math.max(0, u)) * (P.la + P.lb);
  if (d <= P.la) {
    const th = (P.th * d) / P.la;
    out.x = a * Math.sin(th);
    out.y = b * Math.cos(th);
    out.on = d / P.la;
    const l = Math.hypot(out.x / (a * a), out.y / (b * b));
    out.nx = out.x / (a * a * l);
    out.ny = out.y / (b * b * l);
    return out;
  }
  const t = Math.min(1, (d - P.la) / P.lb);
  const v = 1 - t;
  out.x = v * v * P.px + 2 * v * t * P.cx + t * t * P.lx;
  out.y = v * v * P.py + 2 * v * t * P.cy + t * t * P.ly;
  out.on = 1 + t;
  // Turns upright as he drops.
  const l0 = Math.hypot(P.px / (a * a), P.py / (b * b));
  out.nx = (P.px / (a * a * l0)) * v;
  out.ny = (P.py / (b * b * l0)) * v + t;
  const l = Math.hypot(out.nx, out.ny);
  out.nx /= l;
  out.ny /= l;
  return out;
}

/** Share of the way at slide time k 0..1: eases off, runs, and gives a little before the sand. */
export function dismountEase(k) {
  const t = Math.min(1, Math.max(0, k));
  return 0.7 * t * t * (3 - 2 * t) + 0.3 * t * t;
}

/** The landing's distance from the saddle's axis, metres. */
export { DISMOUNT_OUT };
