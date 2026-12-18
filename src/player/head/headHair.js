/**
 * The Caller's groom: short, dark, tousled hair as curved, arched cards that follow the
 * sculpted scalp (docs/specs/face-realism.md 6). A whorl at the crown, a fringe swept forward
 * and toward his right in separate locks, down and back at the sides, ragged at the nape;
 * pressed under the goggle strap with locks falling over it.
 *
 * Pure module (typed arrays, H millimetres), run in the bake worker.
 */
import { headSdf, headGrad, projectToSurface, shootInward } from './headSdf.js';
import { hairCover } from './headTexture.js';

const lin = (h) => [(h >> 16) & 255, (h >> 8) & 255, h & 255].map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
const ROOT = lin(0x2c221c);
const MID = lin(0x3a2c22);
const TIP = lin(0x5a4636);
const DUST = lin(0xb79a6a);

/** Cards per layer and segments per card, by level (spec 6.3). */
export const HAIR_LEVELS = [
  { layers: [190, 160, 110, 30], seg: 5, across: 2, width: 1 },
  { layers: [110, 0, 110, 0], seg: 3, across: 1, width: 1.4 },
  { layers: [40, 0, 40, 0], seg: 2, across: 1, width: 1.8 },
];

const CROWN = [6, 96, -50];

/** Old goggle-strap path round the head (riderMesh.js, brow copy), as H y at azimuth. */
function strapY(th) {
  const a = Math.abs(th);
  if (a < 0.62) return null;
  return 77 - 44 * (1 - Math.cos(a)) * 0.5;
}

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const sstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function norm(v) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  v[0] /= l;
  v[1] /= l;
  v[2] /= l;
  return v;
}

/** Flow direction (tangent) at a scalp point with normal n. */
function flow(p, n, out, jitter) {
  const th = Math.atan2(p[0], p[2]);
  const front = sstep(0.9, 0.3, Math.abs(th)) * sstep(30, 70, p[1]);
  const back = sstep(1.9, 2.6, Math.abs(th));
  // Away from the crown whorl.
  out[0] = p[0] - CROWN[0];
  out[1] = (p[1] - CROWN[1]) * 0.4;
  out[2] = p[2] - CROWN[2];
  norm(out);
  // Fringe: forward and 25 deg toward his right, falling a little.
  const fr = [Math.sin(0.44), -0.45, Math.cos(0.44)];
  for (let k = 0; k < 3; k++) out[k] += (fr[k] - out[k]) * 0.75 * front;
  // Sides down and back, the back straight down.
  const side = 1 - front;
  out[1] -= 0.9 * side * sstep(70, 20, p[1]) + 0.7 * back;
  out[2] -= 0.25 * side * (1 - back);
  // Tangent to the scalp, then jittered about the normal.
  const d = out[0] * n[0] + out[1] * n[1] + out[2] * n[2];
  out[0] -= n[0] * d;
  out[1] -= n[1] * d;
  out[2] -= n[2] * d;
  norm(out);
  if (jitter) {
    const c = Math.cos(jitter);
    const s = Math.sin(jitter);
    const bx = n[1] * out[2] - n[2] * out[1];
    const by = n[2] * out[0] - n[0] * out[2];
    const bz = n[0] * out[1] - n[1] * out[0];
    out[0] = out[0] * c + bx * s;
    out[1] = out[1] * c + by * s;
    out[2] = out[2] * c + bz * s;
  }
  return out;
}

/** Hair volume (mm above the scalp) and length (mm) at a scalp point. */
function groomAt(p) {
  const th = Math.abs(Math.atan2(p[0], p[2]));
  const top = sstep(40, 95, p[1]);
  const back = sstep(1.8, 2.7, th);
  const nape = sstep(-10, -50, p[1]);
  let vol = 9 + 8 * top - 3 * nape + 3 * back * (1 - nape);
  let len = 28 + 24 * top + 8 * back * top - 8 * nape;
  // Sideburns: short and flat.
  if (th > 0.95 && th < 1.4 && p[1] < 25) {
    vol = 3;
    len = 8;
  }
  // Under the strap band: pressed.
  const sy = strapY(Math.atan2(p[0], p[2]));
  let press = 1;
  if (sy !== null && Math.abs(p[1] - sy) < 9) press = 0;
  // Under the goggle cups on the upper forehead.
  for (const s of [1, -1]) if (Math.hypot(p[0] - s * 32, p[1] - 89) < 20 && p[2] > 40) press = Math.min(press, 0.35);
  return { vol, len, press, back, nape, front: sstep(0.9, 0.3, th) * sstep(30, 70, p[1]) };
}

/**
 * Build the hair cards for a level.
 * @returns {{ position: Float32Array, normal: Float32Array, uv: Float32Array, color: Float32Array, ao: Float32Array, index: Uint32Array }}
 */
export function buildHair(level = 0) {
  const L = HAIR_LEVELS[level];
  const P = [];
  const N = [];
  const UV = [];
  const C = [];
  const A = [];
  const I = [];
  const rnd = rng(9137 + level * 71);
  const n = [0, 0, 0];
  const t = [0, 0, 0];
  const q = [0, 0, 0];
  const surf = [];
  const LAYER = [
    { h: [0.25, 0.45], lift: [6, 10], ao: 0.6, w: [12, 18] },
    { h: [0.45, 0.75], lift: [12, 18], ao: 0.8, w: [13, 20] },
    { h: [0.75, 1.0], lift: [18, 26], ao: 1.0, w: [14, 22] },
    { h: [0.75, 1.0], lift: [20, 30], ao: 1.0, w: [3, 5], stray: true },
  ];
  for (let li = 0; li < 4; li++) {
    const count = L.layers[li];
    if (!count) continue;
    const Ly = LAYER[li];
    let made = 0;
    let tries = 0;
    while (made < count && tries < count * 40) {
      tries++;
      // Uniform directions from the skull centre, kept where hair grows.
      const u = rnd() * 2 - 1;
      const ph = rnd() * Math.PI * 2;
      const r = Math.sqrt(1 - u * u);
      const dx = r * Math.cos(ph);
      const dy = u;
      const df = r * Math.sin(ph);
      if (dy < -0.75) continue;
      const o = [0, 10, -5];
      const tt = shootInward(o[0], o[1], o[2], dx, dy, df, 200);
      if (tt < 0) continue;
      const root = [o[0] + dx * tt, o[1] + dy * tt, o[2] + df * tt];
      const cov = hairCover(root[0], root[1], root[2]);
      if (cov < 0.6 || rnd() > cov) continue;
      const G = groomAt(root);
      // The sideburns are painted into the skin maps; cards there read as blocks.
      const thr = Math.abs(Math.atan2(root[0], root[2]));
      if (thr > 0.85 && thr < 1.5 && root[1] < 30) continue;
      if (Ly.stray && G.front > 0.4) continue;
      headGrad(root[0], root[1], root[2], n);
      const jit = (rnd() - 0.5) * 0.7;
      flow(root, n, t, jit);
      const len = G.len * (0.8 + 0.4 * rnd()) * (Ly.stray ? 1.1 : 1);
      const width = (Ly.w[0] + (Ly.w[1] - Ly.w[0]) * rnd()) * L.width;
      const hTop = G.vol * (Ly.h[0] + (Ly.h[1] - Ly.h[0]) * rnd());
      const twist = (rnd() - 0.5) * 0.9;
      const seg = L.seg;
      // Walk along the scalp: each sample is projected back onto the field, then lifted by the
      // layer's height profile (a quadratic arc: rises off the scalp, droops at the tip).
      surf.length = 0;
      let sp = [root[0], root[1], root[2]];
      let stopped = -1;
      const dir = [t[0], t[1], t[2]];
      for (let k = 0; k <= seg; k++) {
        const s = k / seg;
        if (k > 0) {
          q[0] = sp[0] + dir[0] * (len / seg);
          q[1] = sp[1] + dir[1] * (len / seg);
          q[2] = sp[2] + dir[2] * (len / seg);
          projectToSurface(q, 3, 4);
          // Do not run onto the face or into the ears' zone: stop the strand at the hairline.
          const qc = hairCover(q[0], q[1], q[2]);
          // Past the hairline the strand stops (the remaining segments collapse to its tip).
          if (qc < 0.05 && !(G.front > 0.3 && q[1] > 44)) {
            if (stopped < 0) stopped = k;
            q[0] = sp[0];
            q[1] = sp[1];
            q[2] = sp[2];
          }
          sp = [q[0], q[1], q[2]];
          headGrad(sp[0], sp[1], sp[2], n);
          flow(sp, n, dir, jit * (1 - s));
          // Gravity on the sides and back.
          dir[1] -= 0.25 * (1 - G.front) * s;
          const d = dir[0] * n[0] + dir[1] * n[1] + dir[2] * n[2];
          dir[0] -= n[0] * d;
          dir[1] -= n[1] * d;
          dir[2] -= n[2] * d;
          norm(dir);
        } else headGrad(sp[0], sp[1], sp[2], n);
        // Height: root 2 mm under the scalp, the arch, the tip settling.
        let h = -2 + (hTop + 2) * Math.sin(Math.min(1, s * 1.4) * Math.PI * 0.5) * (1 - 0.25 * s * s);
        const Gs = groomAt(sp);
        const cap = Gs.press === 0 ? 7 : Gs.press < 1 ? 10 : 1e9;
        h = Math.min(h, cap);
        // Fringe locks fall over the forehead, short of the brows.
        if (G.front > 0.5 && sp[1] < 48) h = Math.min(h, 4 + (sp[1] - 40) * 0.3);
        surf.push({ p: [sp[0] + n[0] * h, sp[1] + n[1] * h, sp[2] + n[2] * h], n: [n[0], n[1], n[2]], t: [dir[0], dir[1], dir[2]] });
      }
      // Keep every point outside the field.
      for (const S of surf) {
        const d = headSdf(S.p[0], S.p[1], S.p[2]);
        if (d < 1.5) {
          const m = 1.5 - d;
          S.p[0] += S.n[0] * m;
          S.p[1] += S.n[1] * m;
          S.p[2] += S.n[2] * m;
        }
      }
      // Card colour: root to tip, the bleached tip on the top layer only; +/- 8% per card;
      // ochre dust on upward-facing cards.
      const tint = 0.84 + 0.16 * rnd();
      const dusty = Math.max(0, n[1]) * (0.05 + 0.05 * rnd());
      const base = P.length / 3;
      const across = L.across;
      for (let k = 0; k <= seg; k++) {
        const s = k / seg;
        const S = surf[k];
        const bx = S.n[1] * S.t[2] - S.n[2] * S.t[1];
        const by = S.n[2] * S.t[0] - S.n[0] * S.t[2];
        const bz = S.n[0] * S.t[1] - S.n[1] * S.t[0];
        const ct = Math.cos(twist * s);
        const st = Math.sin(twist * s);
        const sx = bx * ct + S.n[0] * st;
        const sy = by * ct + S.n[1] * st;
        const sz = bz * ct + S.n[2] * st;
        // A stopped strand tapers to a point where it stops (no blunt card ends).
        const hw = (width / 2) * (1 - 0.4 * s) * (stopped >= 0 && k >= stopped ? 0.05 : 1);
        for (let j = 0; j <= across; j++) {
          const a = (j / across) * 2 - 1;
          const arch = across > 1 ? (1 - a * a) * 0.12 * width : 0;
          const x = S.p[0] + sx * hw * a + S.n[0] * arch;
          const y = S.p[1] + sy * hw * a + S.n[1] * arch;
          const f = S.p[2] + sz * hw * a + S.n[2] * arch;
          P.push(x, y, f);
          // Volume normal: from a point inside the skull, mixed with the card's own normal.
          const vx = x - 0;
          const vy = y - 20;
          const vf = f + 10;
          const vl = Math.hypot(vx, vy, vf) || 1;
          const nx = 0.7 * (vx / vl) + 0.3 * S.n[0];
          const ny = 0.7 * (vy / vl) + 0.3 * S.n[1];
          const nf = 0.7 * (vf / vl) + 0.3 * S.n[2];
          const nl = Math.hypot(nx, ny, nf) || 1;
          N.push(nx / nl, ny / nl, nf / nl);
          UV.push((a + 1) / 2, s);
          const c = [ROOT[0], ROOT[1], ROOT[2]];
          const midT = Math.min(1, s * 1.6);
          for (let m = 0; m < 3; m++) c[m] += (MID[m] - c[m]) * midT;
          if (li >= 2) for (let m = 0; m < 3; m++) c[m] += (TIP[m] - c[m]) * sstep(0.6, 1, s) * 0.5;
          for (let m = 0; m < 3; m++) c[m] = (c[m] * tint) * (1 - dusty) + DUST[m] * dusty;
          C.push(c[0], c[1], c[2]);
          A.push((0.45 + 0.55 * s) * (0.6 + 0.4 * Ly.ao));
        }
      }
      const W = across + 1;
      for (let k = 0; k < seg; k++) {
        for (let j = 0; j < across; j++) {
          const a = base + k * W + j;
          I.push(a, a + W, a + 1, a + 1, a + W, a + W + 1);
        }
      }
      made++;
    }
  }
  return {
    position: Float32Array.from(P),
    normal: Float32Array.from(N),
    uv: Float32Array.from(UV),
    color: Float32Array.from(C),
    ao: Float32Array.from(A),
    index: Uint32Array.from(I),
  };
}
