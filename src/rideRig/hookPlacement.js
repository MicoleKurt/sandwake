/**
 * Where the anchor hooks bite (spec v2-call-and-ride B.1, D.3): the ring groove ahead of the
 * harness groove, 0.12 rad either side of the dorsal line, the blade on the groove's
 * tail-side wall. Points come from the same layout the drawn hide uses (`ringLayout`,
 * `ringOffset`, `grooveWaver` in worm/wormMesh.js) and the live spine (worm/wormSim.js
 * layout), so a hook sits in the groove the player sees. Pure, allocation-free.
 * @module rideRig/hookPlacement
 */
import { ringLayout, ringAt, ringOffset, grooveWaver, SAIL } from '../worm/wormMesh.js';
import { WORM, bodyRadius } from '../worm/wormSim.js';

const R = ringLayout();
const harness = ringAt(R, SAIL.groove + 1e-3);
/** The groove the hooks bite (the one ahead of the harness groove). */
export const HOOK_GROOVE = R.grooves[Math.max(0, harness - 1)];
/** Arc position of that groove's centre on the dorsal line, metres (about 70.1). */
export const HOOK_S = HOOK_GROOVE.s;
/** Angle either side of the dorsal line, radians. */
export const HOOK_THETA = 0.12;
/** Where the bend sits: this fraction of the groove half-width tailward, at the tail-side lip,
 * so the blade curls down into the groove under the band's shoulder and the shank lies back
 * over the band (the drawn groove is up to 0.9 m deep: a bend at its floor hides the hook). */
export const BITE_INTO = 0.95;

/**
 * Hide relief (metres, <= 0) at arc s and angle th on the body (groove waver included).
 * @param {number} s @param {number} th
 */
export function reliefAt(s, th) {
  const i = ringAt(R, s);
  const g = R.grooves[i];
  const x = s - g.s - grooveWaver(g, th);
  if (x < 0 && i > 0) {
    const gp = R.grooves[i - 1];
    return ringOffset(R, i - 1, Math.max(0, s - gp.s - grooveWaver(gp, th)));
  }
  return ringOffset(R, i, Math.max(0, x));
}

/**
 * Arc position of the bite for a side (the groove centre plus waver, then into the tail-side
 * wall).
 * @param {number} side +1 right, -1 left
 */
export function biteS(side) {
  return HOOK_S + grooveWaver(HOOK_GROOVE, side * HOOK_THETA) + BITE_INTO * HOOK_GROOVE.gw;
}

/**
 * Frame of the live spine at arc s: position, unit forward, right and up, radius.
 * Mirrors the shader's `wkSpineAt` (r = cross(f, up), u = cross(r, f)).
 * @param {Float32Array} spine world-space spine (wormSim layout, N x 3 rows of vec4)
 * @param {number} s
 * @param {{p: number[], f: number[], r: number[], u: number[], rad: number}} out
 */
export function spineFrame(spine, s, out) {
  const N = WORM.NODE;
  const xs = Math.min(N - 1.001, Math.max(0, s / WORM.DS));
  const i = Math.floor(xs);
  const k = xs - i;
  const a = i * 4;
  const b = (i + 1) * 4;
  for (let j = 0; j < 3; j++) out.p[j] = spine[a + j] * (1 - k) + spine[b + j] * k;
  out.rad = spine[a + 3] * (1 - k) + spine[b + 3] * k;
  const fa = (N + i) * 4;
  const fb = (N + i + 1) * 4;
  const ua = (2 * N + i) * 4;
  const ub = (2 * N + i + 1) * 4;
  let fx = spine[fa] * (1 - k) + spine[fb] * k;
  let fy = spine[fa + 1] * (1 - k) + spine[fb + 1] * k;
  let fz = spine[fa + 2] * (1 - k) + spine[fb + 2] * k;
  const fl = Math.hypot(fx, fy, fz) || 1;
  fx /= fl;
  fy /= fl;
  fz /= fl;
  const ux0 = spine[ua] * (1 - k) + spine[ub] * k;
  const uy0 = spine[ua + 1] * (1 - k) + spine[ub + 1] * k;
  const uz0 = spine[ua + 2] * (1 - k) + spine[ub + 2] * k;
  // r = cross(f, up)
  let rx = fy * uz0 - fz * uy0;
  let ry = fz * ux0 - fx * uz0;
  let rz = fx * uy0 - fy * ux0;
  const rl = Math.hypot(rx, ry, rz) || 1;
  rx /= rl;
  ry /= rl;
  rz /= rl;
  out.f[0] = fx;
  out.f[1] = fy;
  out.f[2] = fz;
  out.r[0] = rx;
  out.r[1] = ry;
  out.r[2] = rz;
  // u = cross(r, f)
  out.u[0] = ry * fz - rz * fy;
  out.u[1] = rz * fx - rx * fz;
  out.u[2] = rx * fy - ry * fx;
  return out;
}

/** @returns {{p: number[], f: number[], r: number[], u: number[], rad: number}} */
export function createSpineFrame() {
  return { p: [0, 0, 0], f: [0, 0, 1], r: [1, 0, 0], u: [0, 1, 0], rad: 19 };
}

/**
 * World point on the hide at angle th (0 on the dorsal line, + to the right), `lift` metres
 * off the surface, for a spine frame at arc s. Also writes the outward surface normal.
 * @param {{p: number[], f: number[], r: number[], u: number[], rad: number}} fr
 * @param {number} s @param {number} th @param {number} lift
 * @param {{x: number, y: number, z: number}} out
 * @param {{x: number, y: number, z: number}} [normal]
 */
export function surfacePoint(fr, s, th, lift, out, normal) {
  const rd = fr.rad + reliefAt(s, th) + lift;
  const qx = Math.sin(th) * rd * 1.06;
  const qy = Math.cos(th) * rd * 0.94;
  out.x = fr.p[0] + fr.r[0] * qx + fr.u[0] * qy;
  out.y = fr.p[1] + fr.r[1] * qx + fr.u[1] * qy;
  out.z = fr.p[2] + fr.r[2] * qx + fr.u[2] * qy;
  if (normal) {
    const nx = Math.sin(th) / 1.06;
    const ny = Math.cos(th) / 0.94;
    const l = Math.hypot(nx, ny) || 1;
    normal.x = (fr.r[0] * nx + fr.u[0] * ny) / l;
    normal.y = (fr.r[1] * nx + fr.u[1] * ny) / l;
    normal.z = (fr.r[2] * nx + fr.u[2] * ny) / l;
  }
  return out;
}

/**
 * Height of the hide above the saddle-frame floor at frame point (x, z): the body section at
 * s = SADDLE_S + z, at rest radius, with the ring relief on the line under it. The saddle frame
 * origin is the dorsal surface at the saddle (0.94 R above the spine).
 * @param {number} x metres to the right @param {number} z metres tailward
 */
export function hideHeight(x, z) {
  const s = WORM.SADDLE_S + z;
  const Rs = bodyRadius(s);
  const R0 = bodyRadius(WORM.SADDLE_S);
  const ax = 1.06 * Rs;
  const c = Math.min(0.999, Math.abs(x) / ax);
  const th = Math.asin(c) * Math.sign(x);
  const rd = Rs + reliefAt(s, th);
  return Math.cos(th) * rd * 0.94 - 0.94 * R0;
}
