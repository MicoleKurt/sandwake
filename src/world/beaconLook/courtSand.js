/**
 * The sand round a Beacon Spire as one field (v2-structures plan 3.3, 3.4): the thin sand of
 * the court, the bank the wind heaps in front of the steps with a scour moat between it and
 * the stone, horns round both corners, a long low lee tail, fillets behind kerb and fallen
 * blocks, and the sheet that has climbed the mound. Slabs, steps and kerb read it for the
 * ragged line where they go under; the drawn sand and the ground the player walks on are the
 * same field, so nothing floats and nobody wades.
 *
 * Frame: world-aligned, metres, relative to the spire base (y = 0 at the plinth surface).
 * @module world/beaconLook/courtSand
 */
import * as THREE from 'three';
import { hash01 } from './emit.js';

const SQ3 = Math.sqrt(3);
/** Prevailing wind (direction it blows toward). */
export const WIND = Object.freeze({ x: Math.cos(0.5236), z: Math.sin(0.5236) });
/** Plan of the pedestal's lowest tier (side, m) and its circumradius. */
const PED_SIDE = 9.6;
const PED_R = PED_SIDE / SQ3;
/** The plinth: flat top radius and slope (heightfield plinth). */
const TOP_R = 16;
const SLOPE = 0.4;
/** The field ends here (m from the axis). */
export const SAND_R = 46;

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const smoothstep = (a, b, v) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const gauss = (v, w) => Math.exp(-((v / w) ** 2));

/** Signed distance to an equilateral triangle (corner at +z, circumradius R). */
export function triSdf(x, z, R) {
  const k = SQ3;
  const r = (R * k) / 2;
  let px = Math.abs(x) - r;
  let py = z + r / k;
  if (px + k * py > 0) {
    const nx = (px - k * py) / 2;
    const ny = (-k * px - py) / 2;
    px = nx;
    py = ny;
  }
  px -= Math.min(Math.max(px, -2 * r), 0);
  return -Math.hypot(px, py) * Math.sign(py);
}

/** Smooth value noise in 2D, 0..1 (deterministic, cheap; build time and height queries). */
export function vnoise(x, z, seed) {
  const xi = Math.floor(x), zi = Math.floor(z);
  const xf = x - xi, zf = z - zi;
  const h = (i, j) => hash01((i * 73856093) ^ (j * 19349663) ^ seed);
  const u = xf * xf * (3 - 2 * xf), v = zf * zf * (3 - 2 * zf);
  const a = h(xi, zi), b = h(xi + 1, zi), c = h(xi, zi + 1), d = h(xi + 1, zi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/**
 * @param {{ ground: (x: number, z: number) => number, base: {x: number, y: number, z: number}, yaw: number, seed: number,
 *           both?: boolean, fallen?: Array<{x: number, z: number, h: number}>, toward?: {x: number, z: number} }} o
 */
export function createCourtSand(o) {
  const cy = Math.cos(o.yaw), sy = Math.sin(o.yaw);
  const seed = o.seed;
  const G = (x, z) => o.ground(o.base.x + x, o.base.z + z) - o.base.y;
  /** Distance from the steps (negative inside). */
  const pedSdf = (x, z) => triSdf(x * cy - z * sy, x * sy + z * cy, PED_R);
  const tw = o.toward ?? { x: 0, z: 0 };
  const ca = Math.atan2(tw.z - o.base.z, tw.x - o.base.x);
  const pathX = Math.cos(ca), pathZ = Math.sin(ca);
  // Face normals of the steps in this frame (the wake plates sit in the middle of each face).
  const faces = [0, 1, 2].map((k) => {
    const fa = (5 * Math.PI) / 6 + (k * 2 * Math.PI) / 3;
    const nx = Math.cos(fa), nz = Math.sin(fa);
    return [nx * cy + nz * sy, -nx * sy + nz * cy];
  });
  // Ground just past the foot of the mound, by angle, for a smooth cone under the sheet.
  const NA = 48;
  const rim = new Float32Array(NA);
  for (let i = 0; i < NA; i++) {
    const a = (i / NA) * Math.PI * 2;
    rim[i] = G(Math.cos(a) * 42, Math.sin(a) * 42);
  }
  const rimAt = (x, z) => {
    let t = (Math.atan2(z, x) / (Math.PI * 2)) * NA;
    if (t < 0) t += NA;
    const i = Math.floor(t) % NA;
    const f = t - Math.floor(t);
    return rim[i] + (rim[(i + 1) % NA] - rim[i]) * f;
  };
  /** The mound without its terraces and loose rock (m). */
  const smoothGround = (x, z, r) => {
    if (r <= TOP_R - 1.5) return G(x, z);
    const outer = r > 40 ? G(x, z) : rimAt(x, z);
    const cone = -SLOPE * Math.max(0, r - TOP_R);
    // Smooth maximum of the slope and the desert floor.
    const k = 1.6;
    const h = clamp01(0.5 + (0.5 * (cone - outer)) / k);
    const m = outer + (cone - outer) * h + k * h * (1 - h) * 0.5;
    const e = smoothstep(TOP_R - 1.5, TOP_R + 0.5, r);
    const s = e >= 1 ? m : G(x, z) * (1 - e) + m * e;
    return r > 41 ? s + (G(x, z) - s) * smoothstep(41, 45, r) : s;
  };

  /** Drifts on the flat court over the thin sheet (m). */
  const drift = (x, z, p, r) => {
    const s = x * WIND.x + z * WIND.z;
    const c = -x * WIND.z + z * WIND.x;
    const n = 0.6 + 0.62 * vnoise(x / 2.4, z / 2.4, seed) + 0.16 * (vnoise(x / 0.9, z / 0.9, seed + 2) - 0.5);
    const side = (sa, k) => {
      // Windward bank: a crest about 1.3 m out, open down to the paving against the stone.
      const front = smoothstep(0.2, -2.2, sa) * k;
      let plate = 1;
      for (const f of faces) {
        const along = x * f[0] + z * f[1];
        if (along < 0) continue;
        const lat = Math.abs(-x * f[1] + z * f[0]);
        plate = Math.min(plate, 0.42 + 0.58 * smoothstep(0.9, 2.3, lat + 0.25 * Math.max(0, p - 1.6)));
      }
      const crest = 1.35 + 0.35 * (vnoise(c / 2.1, 4.7, seed + 11) - 0.5);
      const w = p < crest ? 0.72 : 1.25;
      const bank = 0.98 * front * gauss(p - crest, w) * gauss(c, 4.6) * plate;
      // Horns: two wings trailing downwind past the corners.
      const hw = 4.1 + 0.16 * Math.max(0, sa + 1);
      const horn = 0.5 * k * smoothstep(-3.5, -0.5, sa) * (1 - smoothstep(2.0, 7.2, sa)) * gauss(Math.abs(c) - hw, 0.75 + 0.06 * Math.max(0, sa));
      // Lee tail: long and low.
      const env = smoothstep(1.4, 3.4, sa) * (1 - smoothstep(4.6, 11, sa));
      const tail = 0.45 * k * env * gauss(c, 2.0 + 0.16 * Math.max(sa, 0));
      return Math.max(bank, horn, tail);
    };
    let h = side(s, 1);
    if (o.both) h = Math.max(h, side(-s, 0.75));
    if (o.fallen) {
      for (const m of o.fallen) {
        const dx = x - m.x, dz = z - m.z;
        if (dx * dx + dz * dz > 16) continue;
        const ds = dx * WIND.x + dz * WIND.z - 0.8;
        const dc = -dx * WIND.z + dz * WIND.x;
        h = Math.max(h, m.h * gauss(ds, 1.3) * gauss(dc, 0.85) * (ds > -0.6 ? 1 : 0.55));
      }
    }
    // Sand lodged against the kerb: inside on the weather side, outside on the lee.
    const lee = r > 0.1 ? s / r : 0;
    h = Math.max(h, 0.26 * gauss(r - (12.35 + 0.9 * smoothstep(-0.3, 0.3, lee)), 0.5));
    return h * n;
  };

  /**
   * Thickness of the sand over the smooth ground (m); under about -0.05 the stone shows.
   */
  const thickness = (x, z, r) => {
    const p = pedSdf(x, z);
    const fine = vnoise(x / 0.55, z / 0.55, seed + 5) - 0.5;
    const mid = vnoise(x / 1.9, z / 1.9, seed + 7) - 0.5;
    const s = x * WIND.x + z * WIND.z;
    let t = 0;
    if (r < 18) {
      // The court: joints full, a few slabs swept, more sand toward the kerb.
      const path = gauss(-x * pathZ + z * pathX, 1.15) * smoothstep(0, 2, x * pathX + z * pathZ);
      const sheet = 0.026 + 0.085 * mid + 0.026 * fine + 0.05 * smoothstep(8, 13, r) - 0.03 * path - 0.02 * smoothstep(1.6, 0.2, p);
      // Feet keep the way in open.
      const d = drift(x, z, p, r) * (1 - 0.9 * path);
      t = d > 0.02 ? Math.max(sheet, d + 0.02 + 0.03 * mid) : sheet;
      // The bedrock under the paving never shows in the joints.
      t = Math.max(t, 0.018);
    }
    if (r > 13) {
      // The mound: a sheet blown up from the lee and lodged behind the revetment, thin on
      // the weather side, everything drowned at the foot. (Never bare: the rock under it is
      // terrain, a strong red that reads as spilled paint from a distance.)
      const n = vnoise(x / 5.2, z / 5.2, seed + 21) * 0.62 + vnoise(x / 2.1, z / 2.1, seed + 23) * 0.27 + vnoise(x / 0.8, z / 0.8, seed + 25) * 0.11;
      const lee = s / Math.max(r, 1);
      const c = n - 0.43 + 0.24 * lee + 0.62 * smoothstep(25, 37, r) + (o.both ? 0.12 : 0);
      const m = -0.3 + 0.95 * smoothstep(-0.14, 0.34, c) + 0.25 * smoothstep(0.3, 0.8, c) * smoothstep(15, 22, r);
      const e = smoothstep(13, 17.5, r);
      const m1 = m > 0 ? m * (1 - 0.94 * smoothstep(32, 42, r)) : m;
      const m2 = Math.max(m1, 0.05 * (1 - smoothstep(37, 41, r)) + 0.03);
      t = r < 18 ? t * (1 - e) + m2 * e : m2;
    }
    return t - 0.35 * smoothstep(SAND_R - 6, SAND_R, r);
  };

  /** Top of the sand (m, base frame); below the ground where the ground is bare. */
  const top = (x, z) => {
    const r = Math.hypot(x, z);
    if (r > SAND_R) return -1e3;
    if (pedSdf(x, z) < -0.5) return -1e3;
    return smoothGround(x, z, r) + thickness(x, z, r);
  };

  return { G, top, pedSdf, pathX, pathZ, pathAngle: ca, faces };
}

/**
 * The drawn sand: a polar grid over the field with smooth normals; cells that are certainly
 * under the stone are left out.
 * @param {ReturnType<typeof createCourtSand>} sand
 * @returns {THREE.BufferGeometry} position and normal, indexed
 */
export function buildSandGeometry(sand) {
  const NA = 164;
  const radii = [];
  for (let r = 2.2; r < 15; r += 0.27 + 0.004 * r) radii.push(r);
  for (let r = radii[radii.length - 1] + 0.42; r < SAND_R; r += 0.42 + 0.028 * (r - 15)) radii.push(r);
  radii.push(SAND_R);
  const NR = radii.length;
  const pos = new Float32Array(NR * NA * 3);
  const nor = new Float32Array(NR * NA * 3);
  const keep = new Uint8Array(NR * NA);
  for (let i = 0; i < NR; i++) {
    for (let j = 0; j < NA; j++) {
      const a = ((j + (i % 2) * 0.5) / NA) * Math.PI * 2;
      const x = Math.cos(a) * radii[i], z = Math.sin(a) * radii[i];
      const k = i * NA + j;
      const y = sand.top(x, z);
      const g = sand.G(x, z);
      pos[k * 3] = x;
      pos[k * 3 + 1] = y < -100 ? g - 0.3 : Math.max(y, g - 0.45);
      pos[k * 3 + 2] = z;
      keep[k] = y > g - 0.2 ? 1 : 0;
      const e = 0.18;
      const hx = sand.top(x + e, z) - sand.top(x - e, z), hz = sand.top(x, z + e) - sand.top(x, z - e);
      const gx = Math.abs(hx) > 5 ? 0 : hx / (2 * e), gz = Math.abs(hz) > 5 ? 0 : hz / (2 * e);
      const l = Math.hypot(gx, 1, gz);
      nor[k * 3] = -gx / l;
      nor[k * 3 + 1] = 1 / l;
      nor[k * 3 + 2] = -gz / l;
    }
  }
  const idx = [];
  const tri = (a, b, c) => {
    if (keep[a] || keep[b] || keep[c]) idx.push(a, b, c);
  };
  for (let i = 0; i + 1 < NR; i++) {
    for (let j = 0; j < NA; j++) {
      const j1 = (j + 1) % NA;
      const a = i * NA + j, b = i * NA + j1, c = (i + 1) * NA + j, d = (i + 1) * NA + j1;
      // Counter-clockwise seen from above (x to z turns clockwise there).
      if (i % 2 === 0) {
        tri(a, b, c);
        tri(b, d, c);
      } else {
        tri(a, d, c);
        tri(a, b, d);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setIndex(new THREE.BufferAttribute(NR * NA > 65535 ? new Uint32Array(idx) : new Uint16Array(idx), 1));
  g.computeBoundingSphere();
  return g;
}
