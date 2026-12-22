/**
 * Where the Caller stands on the Waker: the top of the woven pad as it is drawn this frame.
 * Same construction as the pad's geometry (`buildRigGeometry`, worm/wormMesh.js) and the rigid
 * part of the vertex shader (`wkRigid`): the section swells with the live radius of the spine,
 * so the pad heaves up to 0.47 m either way under him while `state.worm.saddle` (built on the
 * rest radius) stays level. Boots placed with this are on the cloth the player sees.
 * Pure, allocation-free.
 * @module rideRig/footing
 */
import { ringLayout, ringAt, ringOffset, SAIL } from '../worm/wormMesh.js';
import { WORM, bodyRadius } from '../worm/wormSim.js';
import { spineFrame, createSpineFrame } from './hookPlacement.js';

const R = ringLayout();
const G = R.grooves[ringAt(R, WORM.SADDLE_S - 0.6)];
const G1 = R.grooves[ringAt(R, WORM.SADDLE_S - 0.6) + 1];
/** Pad extent along the body (arc metres). */
export const PAD_S0 = G.s + Math.min(0.6, (G1.s - G.s) * 0.18);
export const PAD_S1 = PAD_S0 + SAIL.pad[0];
const R0 = bodyRadius(WORM.SADDLE_S);
const TH_W = SAIL.pad[1] / 2 / (R0 * 1.06);
/** Where the boots stand (left -1, right +1): metres right and tailward of the saddle. */
export const BOOTS = Object.freeze({ [-1]: Object.freeze({ x: -0.29, z: -0.2 }), [1]: Object.freeze({ x: 0.29, z: 0.24 }) });
const fr = createSpineFrame();

const ss = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Rest height of the pad's top over the bare section at arc s, angle th (relief included). */
export function padLift(s, th) {
  const u = (th + TH_W) / (2 * TH_W);
  const v = (s - PAD_S0) / SAIL.pad[0];
  const i = ringAt(R, s);
  const relief = ringOffset(R, i, Math.max(0, s - R.grooves[i].s));
  if (u < 0 || u > 1 || v < 0 || v > 1) return relief;
  return relief + 0.04 + SAIL.pad[2] * Math.min(ss(0, 0.12, u), ss(0, 0.12, 1 - u), ss(0, 0.1, v), ss(0, 0.1, 1 - v));
}

/** How far the live hide at the saddle stands over the rest radius `state.worm.saddle` uses, metres. */
export function saddleHeave(spine) {
  const xs = WORM.SADDLE_S / WORM.DS;
  const i = Math.floor(xs);
  const k = xs - i;
  return 0.94 * (spine[i * 4 + 3] * (1 - k) + spine[(i + 1) * 4 + 3] * k - R0);
}

const PAD_TOP = padLift(WORM.SADDLE_S, 0);
/**
 * The pad as a boot steps off it: its top, easing down over a metre past its hem. (Followed
 * exactly, the hem dropped a boot a quarter of a metre in two frames and the knee snapped.)
 */
function stepLift(s, th) {
  const across = 1 - ss(TH_W * 0.7, TH_W + 1.2 / R0, Math.abs(th));
  const along = Math.min(ss(PAD_S0 - 1.2, PAD_S0 + 0.3, s), 1 - ss(PAD_S1 - 0.3, PAD_S1 + 1.2, s));
  return Math.max(0, padLift(s, th), PAD_TOP * across * along);
}

/**
 * How far a world point stands off the drawn back, metres (negative: inside it), and the outward
 * normal there. The pad counts, the grooves do not: a foot sliding over them crosses on the bands.
 * @param {Float32Array} spine @param {{x: number, y: number, z: number}} p
 * @param {{x: number, y: number, z: number}} normal
 */
export function hideGap(spine, p, normal) {
  let s = WORM.SADDLE_S;
  for (let i = 0; i < 4; i++) {
    spineFrame(spine, s, fr);
    s -= (p.x - fr.p[0]) * fr.f[0] + (p.y - fr.p[1]) * fr.f[1] + (p.z - fr.p[2]) * fr.f[2];
  }
  spineFrame(spine, s, fr);
  const { r, u } = fr;
  const dx = p.x - fr.p[0];
  const dy = p.y - fr.p[1];
  const dz = p.z - fr.p[2];
  const qx = (dx * r[0] + dy * r[1] + dz * r[2]) / 1.06;
  const qy = (dx * u[0] + dy * u[1] + dz * u[2]) / 0.94;
  const rest = bodyRadius(s);
  const rd = ((rest + stepLift(s, Math.atan2(qx, qy))) * fr.rad) / rest;
  const nx = qx / 1.06;
  const ny = qy / 0.94;
  const l = Math.hypot(nx, ny) || 1;
  normal.x = (r[0] * nx + u[0] * ny) / l;
  normal.y = (r[1] * nx + u[1] * ny) / l;
  normal.z = (r[2] * nx + u[2] * ny) / l;
  // Distance to the ellipse, first order in how far off it he is.
  const q = Math.hypot(qx, qy) || 1;
  return ((q - rd) * q) / l;
}

/**
 * World point on the pad (or the hide round it) `x` metres to the right of the dorsal line and
 * `z` metres tailward of the saddle, and the outward normal there.
 * @param {Float32Array} spine live spine (wormSim layout)
 * @param {number} x @param {number} z
 * @param {{x: number, y: number, z: number}} out
 * @param {{x: number, y: number, z: number}} [normal]
 */
export function padPoint(spine, x, z, out, normal) {
  const s = WORM.SADDLE_S + z;
  spineFrame(spine, s, fr);
  const rest = bodyRadius(s);
  const th = x / (rest * 1.06);
  const rd = ((rest + padLift(s, th)) * fr.rad) / rest;
  const qx = Math.sin(th) * rd * 1.06;
  const qy = Math.cos(th) * rd * 0.94;
  const { p, r, u } = fr;
  out.x = p[0] + r[0] * qx + u[0] * qy;
  out.y = p[1] + r[1] * qx + u[1] * qy;
  out.z = p[2] + r[2] * qx + u[2] * qy;
  if (normal) {
    let nx = Math.sin(th) / 1.06;
    let ny = Math.cos(th) / 0.94;
    const l = Math.hypot(nx, ny) || 1;
    nx /= l;
    ny /= l;
    normal.x = r[0] * nx + u[0] * ny;
    normal.y = r[1] * nx + u[1] * ny;
    normal.z = r[2] * nx + u[2] * ny;
  }
  return out;
}
