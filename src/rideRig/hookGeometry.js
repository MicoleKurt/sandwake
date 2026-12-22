/**
 * The anchor hook, built in code (spec v2-call-and-ride B.2): a changing cross-section swept
 * along a centre line. Hook space: +Y from the bend toward the eye, the blade in the YZ plane,
 * curling to -Z and pointing back up (+Y). Eye ring, forged collar, a cord-wrapped grip, a
 * square shank with a quarter-turn forged twist, the 205 degree bend flattening into a broad
 * leaf blade with a chisel point, and a short spur on the outside of the bend. Vertex colours:
 * forge black, worn steel on the blade's inner edge and point, rust at the grip roots and spur.
 * Also the pennon strip and the belt coil.
 * @module rideRig/hookGeometry
 */
import * as THREE from 'three';

/** Sections around the bar per tier, and the step along the line (metres). */
const TIER = {
  low: { around: 4, step: 0.16, eye: 5 },
  medium: { around: 4, step: 0.08, eye: 6 },
  high: { around: 5, step: 0.06, eye: 8 },
  ultra: { around: 6, step: 0.045, eye: 10 },
};

export const HOOK_LEN = 0.9;
/** Height of the eye's centre above the bend's top, hook space. */
export const EYE_Y = 0.835;
const BEND_R = 0.085;
const BEND_DEG = 205;

// Forge-blackened iron, lighter than true black so the form shades in sun; worn steel bright
// enough that the inner edge catches the light at the riding camera.
const C_IRON = new THREE.Color('#3d3832');
const C_STEEL = new THREE.Color('#c4bdae');
const C_RUST = new THREE.Color('#4a2f22');
const C_CORD = new THREE.Color('#5c4630');

/**
 * Centre line samples: position, tangent, half-width (x), half-thickness (normal), twist,
 * roundness (0 square .. 1 round), colour.
 */
function centreLine(step) {
  /** @type {Array<{p: THREE.Vector3, t: THREE.Vector3, w: number, h: number, tw: number, rnd: number, col: THREE.Color, ridge?: number}>} */
  const S = [];
  const push = (p, t, w, h, tw, rnd, col, ridge = 0) => S.push({ p, t: t.clone().normalize(), w, h, tw, rnd, col, ridge });
  // Blade (from the point back to the bend): a leaf, broad at the belly, chisel at the tip.
  const end = new THREE.Vector3(0, -BEND_R * Math.sin((BEND_DEG * Math.PI) / 180), -BEND_R + BEND_R * Math.cos((BEND_DEG * Math.PI) / 180));
  const tEnd = new THREE.Vector3(0, -Math.cos((BEND_DEG * Math.PI) / 180), -Math.sin((BEND_DEG * Math.PI) / 180));
  const bladeLen = 0.11;
  const nb = Math.max(3, Math.round(bladeLen / step) + 1);
  for (let i = nb; i >= 1; i--) {
    const u = i / nb;
    const p = end.clone().addScaledVector(tEnd, bladeLen * u);
    const taper = Math.sin((1 - u) * Math.PI * 0.5 + 0.08);
    push(p, tEnd.clone().negate(), 0.0375 * taper + 0.002, 0.006 * taper + 0.0015, 0, 0.2, u > 0.55 ? C_STEEL : C_IRON);
  }
  // Bend: 205 degrees at radius 0.085, the section flattening from the square bar to the leaf.
  const nBend = Math.max(6, Math.round(((BEND_DEG * Math.PI) / 180) * BEND_R / step) + 2);
  for (let i = nBend; i >= 0; i--) {
    const a = ((BEND_DEG * Math.PI) / 180) * (i / nBend);
    const p = new THREE.Vector3(0, -BEND_R * Math.sin(a), -BEND_R + BEND_R * Math.cos(a));
    const t = new THREE.Vector3(0, Math.cos(a), Math.sin(a));
    const k = i / nBend;
    push(p, t, 0.011 + 0.026 * k * k, 0.011 - 0.005 * k * k, 0, 0.1, k > 0.5 ? C_IRON : C_IRON);
  }
  // Shank: a square bar with a quarter-turn twist halfway.
  const shank0 = 0.0;
  const shank1 = 0.4;
  const ns = Math.max(4, Math.round((shank1 - shank0) / step));
  for (let i = 1; i <= ns; i++) {
    const y = shank0 + ((shank1 - shank0) * i) / ns;
    const tw = (Math.PI / 2) * THREE.MathUtils.smoothstep(y, 0.14, 0.26);
    push(new THREE.Vector3(0, y, 0), new THREE.Vector3(0, 1, 0), 0.011, 0.011, tw, 0, C_IRON);
  }
  // Grip: a round bar wrapped in leather cord (ridged).
  const ng = Math.max(4, Math.round(0.2 / step) * 2);
  for (let i = 1; i <= ng; i++) {
    const y = shank1 + (0.2 * i) / ng;
    const ridge = i % 2;
    const root = i === 1 || i === ng;
    push(new THREE.Vector3(0, y, 0), new THREE.Vector3(0, 1, 0), 0.019 + 0.002 * ridge, 0.019 + 0.002 * ridge, 0, 1, root ? C_RUST : C_CORD, ridge);
  }
  // Collar.
  push(new THREE.Vector3(0, 0.615, 0), new THREE.Vector3(0, 1, 0), 0.021, 0.021, 0, 1, C_IRON);
  push(new THREE.Vector3(0, 0.63, 0), new THREE.Vector3(0, 1, 0), 0.016, 0.016, 0, 1, C_IRON);
  push(new THREE.Vector3(0, 0.645, 0), new THREE.Vector3(0, 1, 0), 0.01, 0.01, 0, 1, C_IRON);
  // Shift the grip, collar and eye up so the shank is 0.40 and the whole hook 0.9 long.
  for (const q of S) if (q.p.y > shank1 - 1e-6) q.p.y += 0.0;
  return S;
}

/** Sweep a closed cross-section along samples into arrays. */
function sweep(S, around, pos, nrm, col, idx) {
  const base = pos.length / 3;
  const up = new THREE.Vector3();
  const side = new THREE.Vector3();
  const q = new THREE.Vector3();
  for (const s of S) {
    // Section frame: `side` is hook-space X (leaf width), `up` the in-plane normal.
    side.set(1, 0, 0).addScaledVector(s.t, -s.t.x).normalize();
    up.crossVectors(s.t, side).normalize();
    for (let j = 0; j < around; j++) {
      const a = (j / around) * Math.PI * 2 + Math.PI / around + s.tw;
      const c = Math.cos(a);
      const sn = Math.sin(a);
      // Superellipse between a square (rnd 0) and a circle (rnd 1).
      const e = 2 + (1 - s.rnd) * 6;
      const sx = Math.sign(c) * Math.pow(Math.abs(c), 2 / e);
      const sy = Math.sign(sn) * Math.pow(Math.abs(sn), 2 / e);
      q.copy(s.p).addScaledVector(side, sx * s.w).addScaledVector(up, sy * s.h);
      pos.push(q.x, q.y, q.z);
      const n = new THREE.Vector3().addScaledVector(side, c / Math.max(s.w, 1e-3)).addScaledVector(up, sn / Math.max(s.h, 1e-3)).normalize();
      nrm.push(n.x, n.y, n.z);
      // Worn steel on the blade's inner (curling) edge.
      const inner = s.col === C_STEEL || (s.w > 0.02 && sn > 0.5);
      const cc = inner ? C_STEEL : s.col;
      col.push(cc.r, cc.g, cc.b);
    }
  }
  for (let i = 0; i < S.length - 1; i++) {
    for (let j = 0; j < around; j++) {
      const a = base + i * around + j;
      const b = base + i * around + ((j + 1) % around);
      const c = a + around;
      const d = b + around;
      idx.push(a, c, b, b, c, d);
    }
  }
  // Caps.
  const capEnd = (first) => {
    const ring = first ? 0 : S.length - 1;
    const s = S[ring];
    const ci = pos.length / 3;
    pos.push(s.p.x, s.p.y, s.p.z);
    const t = first ? s.t.clone().negate() : s.t;
    nrm.push(t.x, t.y, t.z);
    col.push(s.col.r, s.col.g, s.col.b);
    for (let j = 0; j < around; j++) {
      const a = base + ring * around + j;
      const b = base + ring * around + ((j + 1) % around);
      if (first) idx.push(ci, b, a);
      else idx.push(ci, a, b);
    }
  };
  capEnd(true);
  capEnd(false);
}

/**
 * Build the hook (one geometry shared by both hooks).
 * @param {'low'|'medium'|'high'|'ultra'} tier
 */
export function buildHookGeometry(tier = 'medium') {
  const T = TIER[tier] || TIER.medium;
  const pos = [];
  const nrm = [];
  const col = [];
  const idx = [];
  sweep(centreLine(T.step), T.around, pos, nrm, col, idx);
  // Eye: a torus in the blade's plane.
  const eye = [];
  const er = 0.026;
  const ey = 0.645 + er + 0.004;
  for (let i = 0; i <= T.eye; i++) {
    const a = (i / T.eye) * Math.PI * 2 - Math.PI / 2;
    const p = new THREE.Vector3(0, ey + Math.sin(a) * er, Math.cos(a) * er);
    const t = new THREE.Vector3(0, Math.cos(a), -Math.sin(a));
    eye.push({ p, t, w: 0.009, h: 0.009, tw: 0, rnd: 1, col: C_IRON });
  }
  sweep(eye, Math.max(4, T.around - 1), pos, nrm, col, idx);
  // Spur on the outside of the bend, for stepping the hook home with a boot.
  const a = Math.PI / 2;
  const sp0 = new THREE.Vector3(0, -BEND_R * Math.sin(a), -BEND_R + BEND_R * Math.cos(a));
  const out = new THREE.Vector3(0, -Math.sin(a), Math.cos(a) - 0).normalize();
  out.set(0, -0.7, 0.7).normalize();
  const spur = [0, 0.5, 1].map((u) => ({ p: sp0.clone().addScaledVector(out, -0.005 + 0.045 * u), t: out.clone(), w: 0.011 * (1 - 0.6 * u), h: 0.008 * (1 - 0.5 * u), tw: 0, rnd: 0.3, col: C_RUST }));
  sweep(spur, 4, pos, nrm, col, idx);
  // The hook is authored 0.66 m long; scale the shank axis to the design's 0.90 m.
  const sy = HOOK_LEN / (ey + er + BEND_R + 0.02);
  for (let i = 1; i < pos.length; i += 3) if (pos[i] > 0) pos[i] *= sy;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

/** Eye centre in hook space (after the shank scaling). */
export function eyePoint(out) {
  const er = 0.026;
  const ey = 0.645 + er + 0.004;
  const sy = HOOK_LEN / (ey + er + BEND_R + 0.02);
  return out.set(0, ey * sy, 0);
}

/**
 * The pennon: a strip along +X from the eye (0.45 x 0.07 m, 6 segments; Low 0.25 m).
 * The wave runs in the vertex shader (attribute aU = 0 at the knot .. 1 at the tail).
 * @param {'low'|'medium'|'high'|'ultra'} tier
 */
export function buildPennonGeometry(tier = 'medium') {
  // Larger than the spec's 0.45 x 0.07 m: at the riding camera that strip was under 4 px.
  // Review round 1: 0.7 x 0.12 m still read as a 3 to 6 px fleck at the riding camera.
  const len = tier === 'low' ? 0.55 : 0.9;
  const wid = tier === 'low' ? 0.14 : 0.16;
  const seg = 6;
  // Two rows so the fly end can be cut as a swallow-tail; the strip tapers to 70 percent.
  const g = new THREE.PlaneGeometry(len, wid, seg, 2);
  g.translate(len / 2, -wid / 2, 0);
  const pos = g.attributes.position;
  const u = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const uu = x / len;
    const y = pos.getY(i);
    pos.setY(i, -wid / 2 + (y + wid / 2) * (1 - 0.3 * uu));
    // The middle vertex at the fly end is pulled back: the notch of the tail.
    if (uu > 0.999 && Math.abs(y + wid / 2) < 1e-4) pos.setX(i, len * 0.8);
    u[i] = pos.getX(i) / len;
  }
  g.setAttribute('aU', new THREE.BufferAttribute(u, 1));
  return g;
}

/**
 * The spare rein wound round the grip while the hook is carried (hook space: a helix about
 * +Y over the cord-wrapped grip, 6 turns). Vertex colours give the braid's three-strand lay:
 * light crowns and dark valleys spiralling along the line.
 */
export function buildCoilGeometry() {
  const pts = [];
  const turns = 6;
  const n = turns * 14;
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    const a = u * Math.PI * 2 * turns;
    pts.push(new THREE.Vector3(Math.cos(a) * 0.031, 0.625 - 0.13 * u, Math.sin(a) * 0.031));
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  const g = new THREE.TubeGeometry(curve, n, 0.0072, 5, false);
  const uv = g.attributes.uv;
  const col = new Float32Array(uv.count * 3);
  const base = new THREE.Color('#a8926a');
  const dark = new THREE.Color('#5a4630');
  const c = new THREE.Color();
  for (let i = 0; i < uv.count; i++) {
    const lay = 0.5 + 0.5 * Math.sin(Math.PI * 2 * (uv.getX(i) * n * 0.9 + uv.getY(i) * 3));
    c.copy(dark).lerp(base, 0.35 + 0.65 * lay);
    col[i * 3] = c.r;
    col[i * 3 + 1] = c.g;
    col[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
