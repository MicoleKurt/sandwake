/**
 * The building kit (v2-structures plan 4.2, 4.3): turns plan records into meshes. Walls are
 * generated run by run (two shells with batter, relief, a salt undercut over the sand, an
 * eroded top, real openings with jambs, sills and heads); roofs, vaults, wind towers, gates,
 * wells, awnings and jars are modules on top. Everything of a chunk goes into one geometry.
 *
 * Vertex layout (32 bytes): position f32x3, normal i8x4, uv f32x2 (metres along and up),
 * aW u8x4 (plaster left, height over the sand, baked AO, layer), aS u8x4 (distance under a
 * ledge, hash, wind exposure, indoors).
 *
 * Levels of detail: 0 full, 1 plain walls with openings and roofs, 2 the outline of a whole
 * site. Pure apart from the typed arrays it returns; no three.js.
 * @module world/structures/kit
 */
import { mulberry32 } from '../../core/rng.js';
import { LAYER, TILE_M, rubbleCourses } from './masonGen.js';
import { MAT, WIND, hash2s, noise1, wallLength, wallTop } from './plan.js';

/** Extra layer numbers the shader knows: a lit window, plain dark. */
export const GLOW = 9;
export const DARK = 10;
/** Height over the sand is stored from -1 to this many metres. */
export const OVER_MAX = 7;
/** Distance under a ledge is stored up to this many metres. */
export const LEDGE_MAX = 5;

const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const sstep = (a, b, v) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const CORE = { [MAT.MUD]: LAYER.BRICK, [MAT.STONE]: LAYER.RUBBLE, [MAT.DRESSED]: LAYER.CHISEL };

/** Growing vertex and index buffers of one geometry. */
export class Mesher {
  /** @param {(x: number, z: number) => number} sandY top of the sand, site-local */
  constructor(sandY) {
    this.sandY = sandY;
    this.cap = 4096;
    this.n = 0;
    this.pos = new Float32Array(this.cap * 3);
    this.uv = new Float32Array(this.cap * 2);
    this.nor = new Int8Array(this.cap * 4);
    this.w = new Uint8Array(this.cap * 4);
    this.s = new Uint8Array(this.cap * 4);
    this.idx = [];
  }
  _grow() {
    this.cap *= 2;
    for (const k of ['pos', 'uv', 'nor', 'w', 's']) {
      const a = new this[k].constructor((this[k].length) * 2);
      a.set(this[k]);
      this[k] = a;
    }
  }
  /**
   * @param {number} layer @param {number} plaster 0..1 @param {number} ao 0..1
   * @param {number} ledge metres under a ledge @param {number} hash 0..1 @param {number} wind 0..1 @param {number} inside 0..1
   * @param {number} [over] height over the sand (looked up when left out)
   */
  v(x, y, z, nx, ny, nz, u, v, layer, plaster, ao, ledge, hash, wind, inside, over) {
    if (this.n >= this.cap) this._grow();
    const n = this.n;
    const l = Math.hypot(nx, ny, nz) || 1;
    this.pos[n * 3] = x;
    this.pos[n * 3 + 1] = y;
    this.pos[n * 3 + 2] = z;
    this.uv[n * 2] = u;
    this.uv[n * 2 + 1] = v;
    this.nor[n * 4] = Math.round((nx / l) * 127);
    this.nor[n * 4 + 1] = Math.round((ny / l) * 127);
    this.nor[n * 4 + 2] = Math.round((nz / l) * 127);
    const o = over ?? y - this.sandY(x, z);
    this.w[n * 4] = Math.round(clamp(plaster, 0, 1) * 255);
    this.w[n * 4 + 1] = Math.round(clamp((o + 1) / (OVER_MAX + 1), 0, 1) * 255);
    this.w[n * 4 + 2] = Math.round(clamp(ao, 0, 1) * 255);
    this.w[n * 4 + 3] = layer * 16;
    this.s[n * 4] = Math.round(clamp(ledge / LEDGE_MAX, 0, 1) * 255);
    this.s[n * 4 + 1] = Math.round(clamp(hash, 0, 1) * 255);
    this.s[n * 4 + 2] = Math.round(clamp(wind, 0, 1) * 255);
    this.s[n * 4 + 3] = Math.round(clamp(inside, 0, 1) * 255);
    this.n++;
    return n;
  }
  /** Triangle wound to agree with its first vertex's normal. */
  tri(a, b, c) {
    const p = this.pos;
    const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2];
    const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2];
    const gx = uy * vz - uz * vy, gy = uz * vx - ux * vz, gz = ux * vy - uy * vx;
    if (gx * gx + gy * gy + gz * gz < 1e-14) return;
    const N = this.nor;
    const d = gx * (N[a * 4] + N[b * 4] + N[c * 4]) + gy * (N[a * 4 + 1] + N[b * 4 + 1] + N[c * 4 + 1]) + gz * (N[a * 4 + 2] + N[b * 4 + 2] + N[c * 4 + 2]);
    if (d < 0) this.idx.push(a, c, b);
    else this.idx.push(a, b, c);
  }
  quad(a, b, c, d) {
    this.tri(a, b, c);
    this.tri(a, c, d);
  }
  get triangles() {
    return this.idx.length / 3;
  }
  /** Trimmed arrays. */
  build() {
    const n = this.n;
    return {
      position: this.pos.slice(0, n * 3), uv: this.uv.slice(0, n * 2), normal: this.nor.slice(0, n * 4), aW: this.w.slice(0, n * 4), aS: this.s.slice(0, n * 4),
      index: n > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx), triangles: this.idx.length / 3,
    };
  }
}

/** Detail settings per level. */
export const DETAIL = Object.freeze([
  Object.freeze({ lod: 0, ds: 0.4, dy: 0.5, relief: true, trim: true }),
  Object.freeze({ lod: 1, ds: 1.15, dy: 1.5, relief: false, trim: false }),
  Object.freeze({ lod: 2, ds: 5, dy: 50, relief: false, trim: false }),
]);

const windOf = (nx, nz) => sstep(-0.2, 0.75, -(nx * WIND.x + nz * WIND.z));

/**
 * A squared stone, beam end or slab with softened arrises (44 triangles) or a plain box (12).
 * Axes: `yaw` turns x and z; `roll` tips about the local z axis, `pitch` about the local x.
 */
export function stoneBox(m, x, y, z, sx, sy, sz, o) {
  const c = Math.cos(o.yaw ?? 0), s = Math.sin(o.yaw ?? 0);
  const cr = Math.cos(o.roll ?? 0), sr = Math.sin(o.roll ?? 0), cp = Math.cos(o.pitch ?? 0), sp = Math.sin(o.pitch ?? 0);
  const r = o.r ? Math.min(o.r, sx * 0.4, sy * 0.4, sz * 0.4) : 0;
  const jit = o.jit ?? 0, seed = o.seed ?? 1;
  const rot = (a, b, d) => {
    // Roll about z, pitch about x, then yaw.
    const a1 = a * cr - b * sr, b1 = a * sr + b * cr;
    const b2 = b1 * cp - d * sp, d2 = b1 * sp + d * cp;
    return [a1 * c - d2 * s, b2, a1 * s + d2 * c];
  };
  const hash = o.hash ?? hash2s(seed, 5);
  const layer = o.layer, pl = o.plaster ?? 0, ao = o.ao ?? 1, ins = o.inside ?? 0;
  const lx = o.along === 'x';
  const put = (sgx, sgy, sgz, ax) => {
    const k = (sgx > 0 ? 1 : 0) + (sgy > 0 ? 2 : 0) + (sgz > 0 ? 4 : 0);
    const j = (q) => (jit ? (hash2s(seed + k * 31, q) - 0.5) * 2 * jit : 0);
    const px = sgx * (sx / 2 - (ax === 0 ? 0 : r)) + j(1), py = sgy * (sy / 2 - (ax === 1 ? 0 : r)) + j(2), pz = sgz * (sz / 2 - (ax === 2 ? 0 : r)) + j(3);
    const t = r ? 0.28 : 0;
    const n = rot(ax === 0 ? sgx : sgx * t, ax === 1 ? sgy : sgy * t, ax === 2 ? sgz : sgz * t);
    const p = rot(px, py, pz);
    let u = ax === 0 ? pz : px, v = ax === 1 ? pz : py;
    if (lx) {
      // Grain along the local x axis (timber runs along v).
      u = ax === 0 ? pz : ax === 1 ? pz : py;
      v = ax === 0 ? py : px;
    }
    const wy = y + p[1];
    return m.v(x + p[0], wy, z + p[2], n[0], n[1], n[2], u + hash * 7.3, v + hash * 3.1, layer, pl, ao * (o.shade ? 0.55 + 0.45 * sstep(-sy / 2, sy / 2, py) : 1), o.ledge ?? LEDGE_MAX, hash, windOf(n[0], n[2]), ins, o.over);
  };
  const V = {};
  for (const a of [-1, 1]) for (const b of [-1, 1]) for (const d of [-1, 1]) for (const ax of [0, 1, 2]) V[`${a}${b}${d}${ax}`] = put(a, b, d, ax);
  const g = (a, b, d, ax) => V[`${a}${b}${d}${ax}`];
  for (const q of [-1, 1]) {
    m.quad(g(q, -1, -1, 0), g(q, 1, -1, 0), g(q, 1, 1, 0), g(q, -1, 1, 0));
    if (!(q < 0 && o.noBottom)) m.quad(g(-1, q, -1, 1), g(1, q, -1, 1), g(1, q, 1, 1), g(-1, q, 1, 1));
    m.quad(g(-1, -1, q, 2), g(1, -1, q, 2), g(1, 1, q, 2), g(-1, 1, q, 2));
  }
  if (!r) return;
  for (const a of [-1, 1]) {
    for (const b of [-1, 1]) {
      m.quad(g(a, b, -1, 0), g(a, b, 1, 0), g(a, b, 1, 1), g(a, b, -1, 1));
      m.quad(g(-1, a, b, 1), g(1, a, b, 1), g(1, a, b, 2), g(-1, a, b, 2));
      m.quad(g(a, -1, b, 0), g(a, 1, b, 0), g(a, 1, b, 2), g(a, -1, b, 2));
      for (const d of [-1, 1]) m.tri(g(a, b, d, 0), g(a, b, d, 1), g(a, b, d, 2));
    }
  }
}

/** A round timber (or rope) from p to q. */
export function pole(m, p, q, r0, r1, n, o) {
  const dx = q[0] - p[0], dy = q[1] - p[1], dz = q[2] - p[2];
  const L = Math.hypot(dx, dy, dz) || 1;
  const t = [dx / L, dy / L, dz / L];
  const ref = Math.abs(t[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
  let ax = t[1] * ref[2] - t[2] * ref[1], ay = t[2] * ref[0] - t[0] * ref[2], az = t[0] * ref[1] - t[1] * ref[0];
  const al = Math.hypot(ax, ay, az) || 1;
  ax /= al; ay /= al; az /= al;
  const bx = t[1] * az - t[2] * ay, by = t[2] * ax - t[0] * az, bz = t[0] * ay - t[1] * ax;
  const hash = o.hash ?? 0.5;
  const seg = o.seg ?? 1;
  let prev = null;
  for (let i = 0; i <= seg; i++) {
    const f = i / seg;
    const r = r0 + (r1 - r0) * f;
    const bend = (o.bend ?? 0) * Math.sin(Math.PI * f);
    const ring = [];
    for (let k = 0; k <= n; k++) {
      const a = (k / n) * TAU;
      const c = Math.cos(a), s = Math.sin(a);
      const nx = ax * c + bx * s, ny = ay * c + by * s, nz = az * c + bz * s;
      ring.push(m.v(p[0] + dx * f + nx * r, p[1] + dy * f + ny * r + bend, p[2] + dz * f + nz * r, nx, ny, nz, (k / n) * TAU * r + hash * 5, L * f + hash * 9, o.layer ?? LAYER.TIMBER, 0, (o.ao ?? 1) * (0.72 + 0.28 * ny), o.ledge ?? LEDGE_MAX, hash, 0.3, o.inside ?? 0, o.over));
    }
    if (prev) for (let k = 0; k < n; k++) m.quad(prev[k], prev[k + 1], ring[k + 1], ring[k]);
    prev = ring;
  }
  if (o.capEnds !== false) {
    for (const [e, sg] of [[p, -1], [q, 1]]) {
      const r = sg < 0 ? r0 : r1;
      const ids = [];
      for (let k = 0; k < n; k++) {
        const a = (k / n) * TAU;
        const c = Math.cos(a) * r, s = Math.sin(a) * r;
        ids.push(m.v(e[0] + ax * c + bx * s, e[1] + ay * c + by * s, e[2] + az * c + bz * s, t[0] * sg, t[1] * sg, t[2] * sg, c + 0.3, s + 0.2, o.layer ?? LAYER.TIMBER, 0, (o.ao ?? 1) * 0.8, LEDGE_MAX, hash, 0.3, o.inside ?? 0, o.over));
      }
      for (let k = 1; k + 1 < n; k++) m.tri(ids[0], ids[k], ids[k + 1]);
    }
  }
}

/** A tapering or curved surface over (s, t) in 0..1 with numeric normals. */
export function sheet(m, ns, nt, P, attr, flip = 1) {
  const e = 0.01;
  const ids = [];
  for (let j = 0; j <= nt; j++) {
    for (let i = 0; i <= ns; i++) {
      const s = i / ns, t = j / nt;
      const p = P(s, t);
      const a = P(Math.min(1, s + e), t), b = P(Math.max(0, s - e), t), c = P(s, Math.min(1, t + e)), d = P(s, Math.max(0, t - e));
      const ux = a[0] - b[0], uy = a[1] - b[1], uz = a[2] - b[2], vx = c[0] - d[0], vy = c[1] - d[1], vz = c[2] - d[2];
      const nx = (uy * vz - uz * vy) * flip, ny = (uz * vx - ux * vz) * flip, nz = (ux * vy - uy * vx) * flip;
      const q = attr(s, t, p, nx, ny, nz);
      ids.push(m.v(p[0], p[1], p[2], nx, ny, nz, q.u, q.v, q.layer, q.plaster ?? 0, q.ao ?? 1, q.ledge ?? LEDGE_MAX, q.hash ?? 0.5, q.wind ?? 0.3, q.inside ?? 0, q.over));
    }
  }
  const W = ns + 1;
  for (let j = 0; j < nt; j++) for (let i = 0; i < ns; i++) m.quad(ids[j * W + i], ids[j * W + i + 1], ids[(j + 1) * W + i + 1], ids[(j + 1) * W + i]);
}

// ---------------------------------------------------------------------------------------
// Walls

/** Bottoms, tops and joints of the painted courses, metres in one tile. */
const COURSES = rubbleCourses().map((r) => ({ y0: r.y0 * TILE_M[LAYER.RUBBLE], y1: r.y1 * TILE_M[LAYER.RUBBLE], xs: r.xs.map((x) => x * TILE_M[LAYER.RUBBLE]) }));
const TILE = TILE_M[LAYER.RUBBLE];

/**
 * The broken top of a stone wall: whole stones are there or gone, so the outline steps along
 * the joints the texture paints. Pieces { s0, s1, h } with h over the wall's floor.
 * @param {any} w @param {number} S0 @param {number} S1 @param {number} L0 length @param {number} uOff @param {number} least shortest piece (m)
 */
export function brokenTop(w, S0, S1, L0, uOff, least) {
  const H = (s) => wallTop(w, clamp(s, 0, L0));
  const rows = [];
  for (let k = 0; k * TILE < w.h + 0.3; k++) for (const r of COURSES) rows.push({ y0: k * TILE + r.y0, y1: k * TILE + r.y1, xs: r.xs });
  /** The stone of a row at s: its middle. */
  const stone = (r, s) => {
    const u = ((s + uOff) % TILE + TILE) % TILE;
    let a = r.xs[r.xs.length - 1] - TILE, b = r.xs[0];
    for (let i = 0; i < r.xs.length; i++) if (u >= r.xs[i]) {
      a = r.xs[i];
      b = r.xs[i + 1] ?? r.xs[0] + TILE;
    }
    return s - u + (a + b) / 2;
  };
  const cuts = [];
  for (const r of COURSES) for (const x of r.xs) for (let s = Math.floor((S0 + uOff) / TILE) * TILE + x - uOff; s < S1; s += TILE) if (s > S0 + 0.05 && s < S1 - 0.05) cuts.push(s);
  cuts.sort((a, b) => a - b);
  cuts.push(S1);
  const out = [];
  let from = S0;
  for (const c of cuts) {
    if (c - from < 0.03) continue;
    const mid = (from + c) / 2;
    let h = 0.05;
    for (const r of rows) {
      const q = stone(r, mid);
      if (H(q) + 0.2 * (hash2s(w.seed, Math.round(q * 40)) - 0.5) < r.y1 - 0.4 * (r.y1 - r.y0)) break;
      h = r.y1;
    }
    const last = out[out.length - 1];
    if (last && (Math.abs(last.h - h) < 1e-6 || c - from < least || last.s1 - last.s0 < least)) {
      last.s1 = c;
      if (Math.abs(last.h - h) > 1e-6) last.h = Math.min(last.h, h);
    } else out.push({ s0: from, s1: c, h });
    from = c;
  }
  // No single stack of stones stands up out of a fallen wall.
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < out.length; i++) {
      const p = out[i];
      if (p.s1 - p.s0 > 0.9 || out.length < 2) continue;
      p.h = Math.min(p.h, Math.max(out[i - 1]?.h ?? 0, out[i + 1]?.h ?? 0) + 0.24);
    }
  }
  return out;
}

/** Lit windows: buildings with a sound roof in the station. */
const isLit = (b, w, o) => o.kind === 'window' && b.lit && hash2s(w.seed, Math.round(o.s0 * 10)) < 0.75;

/**
 * One wall run with its openings.
 * @param {Mesher} m @param {any} w plan wall @param {any} D DETAIL entry @param {any} b its building
 */
export function buildWall(m, w, D, b) {
  const L0 = wallLength(w);
  const dx = (w.bx - w.ax) / L0, dz = (w.bz - w.az) / L0;
  const nx = dz, nz = -dx; // outside (away from `inside` when that is -1)
  const ext = w.inside === 0 ? 0 : w.th / 2 - 0.03;
  const S0 = -ext, S1 = L0 + ext;
  const seed = w.seed;
  const uOff = hash2s(seed, 3) * 37;
  const core = CORE[w.mat];
  const mud = w.mat === MAT.MUD;
  const steps = core === LAYER.RUBBLE && D.lod < 2 && w.ruin > 0.03 ? brokenTop(w, S0, S1, L0, uOff, D.lod === 0 ? 0.12 : 0.7) : null;
  const top = steps
    ? (s) => {
        for (const p of steps) if (s <= p.s1) return w.y0 + p.h;
        return w.y0 + steps[steps.length - 1].h;
      }
    : (s) => w.y0 + wallTop(w, clamp(s, 0, L0));
  const sandAt = (s, side) => m.sandY(w.ax + dx * s + nx * side * w.th * 0.6, w.az + dz * s + nz * side * w.th * 0.6);
  const rTop = mud ? 0.15 : 0.035;
  const hw = w.th / 2;
  const windA = windOf(nx, nz), windB = windOf(-nx, -nz);
  const roomSide = w.inside === 0 ? 0 : -1;
  /** Outward offset of a shell at (s, y): batter, relief, undercut, rounded shoulder. */
  // Level 1 also casts the shadows of level 0: a little thinner, so it never shades it.
  const slim = D.lod === 1 ? 0.05 : 0;
  const offset = (s, y, side, tp, sand) => {
    let o = hw - slim - 0.036 * (y - w.y0);
    if (D.relief) {
      const q = s + (side > 0 ? 0 : 53);
      o += 0.026 * (noise1(q * 0.9 + 0.35 * y, seed ^ 21) - 0.5) + 0.022 * (noise1(y * 1.3 + q * 0.4, seed ^ 22) - 0.5) + 0.012 * (noise1(q * 3.1 - y * 2.2, seed ^ 23) - 0.5);
      // Salt and blown sand eat the foot, most on the weather side.
      const wk = side > 0 ? windA : windB;
      const g = (y - sand - 0.32) / 0.24;
      o -= (0.025 + 0.06 * wk) * (mud ? 1 : 0.45) * Math.exp(-g * g) * (side === roomSide ? 0.3 : 1);
    }
    const e = tp - y;
    if (e < rTop * 1.6) {
      const q = clamp(1 - e / (rTop * 1.6), 0, 1);
      o -= rTop * (1 - Math.sqrt(Math.max(0, 1 - q * q * 0.96)));
    }
    return o;
  };
  const nearOp = (s, y) => {
    let d = 9;
    for (const o of w.op) {
      const a = Math.max(o.s0 - s, s - o.s1, 0), c = Math.max(w.y0 + o.y0 - y, y - w.y0 - o.y1, 0);
      d = Math.min(d, Math.hypot(a, c));
    }
    return d;
  };
  /** Under the roof on the room side (a parapet above it stands in the open). */
  const indoors = (y, side) => side === roomSide && w.roofed && y < w.y0 + (w.sky ?? 99) + 0.12;
  const gloom = w.roofed ? 0.17 + 0.5 * (w.gap ?? 0) : 0;
  /** Baked occlusion and how much plaster is left. */
  const shade = (s, y, side, sand) => {
    const inside = side === roomSide;
    const over = y - sand;
    if (indoors(y, side)) return gloom + 0.4 * Math.exp(-nearOp(s, y) / 0.7);
    return (inside ? 0.5 : 0.6) + (inside ? 0.35 : 0.4) * sstep(-0.1, 1.3, over);
  };
  const keep = (s, y, side, tp, sand) => {
    if (w.plaster <= 0) return 0;
    const wk = side > 0 ? windA : windB;
    const inside = side === roomSide && w.roofed;
    const e = Math.min(s - S0, S1 - s);
    return clamp(0.22 + w.plaster * 0.72 - (inside ? 0 : 0.34 * Math.exp(-(((y - sand - 0.25) / 0.5) ** 2)) + 0.22 * w.ruin * Math.exp(-(tp - y) / 0.5) + 0.26 * wk + 0.12 * Math.exp(-e / 0.4) + 0.1 * Math.exp(-nearOp(s, y) / 0.25)), 0.02, 1);
  };
  const hashW = hash2s(seed, 9);
  /** Runs start under the wall top, under sills and under the head of an opening above. */
  const ledge = (s, y, tp) => {
    let d = tp - y;
    for (const o of w.op) if (s > o.s0 - 0.12 && s < o.s1 + 0.12 && y <= w.y0 + o.y0 + 0.01) d = Math.min(d, w.y0 + o.y0 - y);
    return d;
  };
  const shell = (s, y, side, tp, sand) => {
    const o = offset(s, y, side, tp, sand);
    const x = w.ax + dx * s + nx * side * o, z = w.az + dz * s + nz * side * o;
    let gs = 0, gy = -0.036;
    if (D.relief) {
      const e = 0.05;
      gs = (offset(s + e, y, side, tp, sand) - offset(s - e, y, side, tp, sand)) / (2 * e);
      gy = (offset(s, Math.min(tp, y + e), side, tp, sand) - offset(s, y - e, side, tp, sand)) / (Math.min(tp, y + e) - (y - e));
      gy = clamp(gy, -2.2, 1.2);
    }
    const inside = indoors(y, side) ? 1 - Math.min(0.8, 1.6 * (w.gap ?? 0)) : 0;
    return m.v(x, y, z, nx * side - dx * gs, -gy, nz * side - dz * gs, s * side + uOff + (side > 0 ? 0 : 19), y - w.y0, core, keep(s, y, side, tp, sand), shade(s, y, side, sand), ledge(s, y, tp), hashW, side > 0 ? windA : windB, inside, y - sand);
  };
  /** A stretch of wall between s0 and s1, from bot(s) to tp(s). */
  const panel = (s0, s1, botF, topF, f) => {
    if (s1 - s0 < 0.02) return;
    const cols = [];
    let lo = Infinity, hi = -Infinity;
    const col = (s, tp) => {
      const sa = sandAt(s, 1), sb = sandAt(s, -1);
      const bot = Math.min(tp, Math.max(botF(s), Math.min(sa, sb) - 0.5));
      cols.push({ s, sa, sb, tp, bot });
      lo = Math.min(lo, bot);
      hi = Math.max(hi, tp);
    };
    if (steps && topF === top) {
      // Both sides of a step stand on the same joint.
      for (const p of steps) {
        const a = Math.max(s0, p.s0), b = Math.min(s1, p.s1);
        if (b - a < 0.005) continue;
        const k = Math.max(1, Math.round((b - a) / (D.ds * 1.5)));
        for (let i = 0; i <= k; i++) col(a + ((b - a) * i) / k, w.y0 + p.h);
      }
      if (cols.length < 2) return;
    } else {
      const k = Math.max(1, Math.round((s1 - s0) / D.ds));
      for (let i = 0; i <= k; i++) col(s0 + ((s1 - s0) * i) / k, topF(s0 + ((s1 - s0) * i) / k));
    }
    const n = cols.length - 1;
    const rows = [];
    for (let y = Math.floor(lo / D.dy) * D.dy; y < hi + D.dy; y += D.dy) rows.push(y);
    const R = rows.length + (D.lod === 0 ? 2 : 1);
    const ids = [[], []];
    for (const c of cols) {
      for (let r = 0; r < R; r++) {
        let y;
        if (r < rows.length) y = Math.max(c.bot, Math.min(rows[r], c.tp - (D.lod === 0 ? rTop * 1.6 : 0)));
        else if (D.lod === 0 && r === rows.length) y = Math.max(c.bot, c.tp - rTop * 0.5);
        else y = c.tp;
        ids[0].push(shell(c.s, y, 1, c.tp, c.sa));
        ids[1].push(shell(c.s, y, -1, c.tp, c.sb));
      }
    }
    for (let q = 0; q < 2; q++) {
      const A = ids[q];
      for (let i = 0; i < n; i++) for (let r = 0; r + 1 < R; r++) m.quad(A[i * R + r], A[(i + 1) * R + r], A[(i + 1) * R + r + 1], A[i * R + r + 1]);
    }
    /** A strip joining both shells along the top, the bottom or an end. */
    const strip = (pick, count, nrm, layer, plaster, ao, uvOf) => {
      let pa = -1, pb = -1;
      for (let i = 0; i < count; i++) {
        const [k, c] = pick(i);
        const q = [];
        for (let e = 0; e < 2; e++) {
          const id = ids[e][k];
          const x = m.pos[id * 3], y = m.pos[id * 3 + 1], z = m.pos[id * 3 + 2];
          const sd = e ? c.sb : c.sa;
          const [u, v] = uvOf(c, y, e);
          q.push(m.v(x, y, z, nrm[0] + nx * (e ? -1 : 1) * 0.25, nrm[1], nrm[2] + nz * (e ? -1 : 1) * 0.25, u, v, layer, plaster, ao, LEDGE_MAX, hashW, 0.4, 0, y - sd));
        }
        if (pa >= 0) m.quad(pa, pb, q[1], q[0]);
        pa = q[0];
        pb = q[1];
      }
    };
    if (f.top && steps && topF === top) {
      // Beds and faces of the stones that are left, each with its own normal.
      for (let i = 0; i < n; i++) {
        const a = cols[i], c = cols[i + 1];
        const ds = c.s - a.s, dh = c.tp - a.tp;
        if (ds < 1e-4 && Math.abs(dh) < 1e-3) continue;
        const q = [];
        for (const [k, cc] of [[i, a], [i + 1, c]]) for (let e = 0; e < 2; e++) {
          const id = ids[e][k * R + R - 1];
          const y = m.pos[id * 3 + 1];
          q.push(m.v(m.pos[id * 3], y, m.pos[id * 3 + 2], -dx * dh, ds, -dz * dh, ds < 1e-4 ? e * w.th : cc.s + uOff, ds < 1e-4 ? y : e * w.th + 0.3, ds < 1e-4 ? core : LAYER.EATEN, 0, ds < 1e-4 ? 0.7 : 0.85, LEDGE_MAX, hashW, 0.4, 0, y - (e ? cc.sb : cc.sa)));
        }
        m.quad(q[0], q[1], q[3], q[2]);
      }
    } else if (f.top) strip((i) => [i * R + R - 1, cols[i]], n + 1, [0, 1, 0], mud ? LAYER.PLASTER : core, mud ? 0.3 : 0, 0.92, (c, y, e) => [c.s + uOff, e * w.th + 0.3]);
    if (f.bottom) strip((i) => [i * R, cols[i]], n + 1, [0, -1, 0], core, 0.35, 0.3, (c, y, e) => [c.s + uOff, e * w.th + 0.3]);
    if (f.a) strip((r) => [r, cols[0]], R, [-dx, 0, -dz], core, f.jamb ? w.plaster * 0.8 : 0.1, f.jamb ? 0.55 : 0.8, (c, y, e) => [e * w.th + 0.13, y - w.y0]);
    if (f.b) strip((r) => [n * R + r, cols[n]], R, [dx, 0, dz], core, f.jamb ? w.plaster * 0.8 : 0.1, f.jamb ? 0.55 : 0.8, (c, y, e) => [e * w.th + 0.41, y - w.y0]);
  };

  // Openings whose head the ruin has taken become notches down to the sill.
  let at = S0;
  const foot = () => -1e3;
  if (D.lod === 2 && (w.y0 + w.h - sandAt(L0 / 2, 1) < 0.5 || (w.inside === 0 && w.th < 0.45))) return; // drowned, or a partition
  const ops = D.lod === 2 ? [] : w.op;
  for (const o of ops) {
    const ya = w.y0 + o.y0, yb = w.y0 + o.y1;
    panel(at, o.s0, foot, top, { top: true, a: at === S0, b: true, jamb: true });
    // A head stands while the wall does, over the gap and where it bears on both sides.
    let tm = Infinity;
    for (let q = -2; q <= 6; q++) tm = Math.min(tm, top(clamp(o.s0 + ((o.s1 - o.s0) * q) / 4, o.s0 - 0.34, o.s1 + 0.34)));
    const whole = tm > yb + 0.3;
    const ys = whole ? ya : Math.min(ya, tm);
    panel(o.s0, o.s1, foot, () => ys, { top: true });
    if (whole) panel(o.s0, o.s1, () => yb, top, { top: true, bottom: true });
    if (D.lod === 0) dressOpening(m, w, o, whole, tm, { dx, dz, nx, nz, mud, hw });
    if (D.lod < 2 && whole && isLit(b, w, o)) {
      // The lamp-lit room behind the window.
      const sc = (o.s0 + o.s1) / 2, px = w.ax + dx * sc - nx * (hw - 0.04), pz = w.az + dz * sc - nz * (hw - 0.04);
      const hs = (o.s1 - o.s0) / 2 + 0.05;
      const q = [[-hs, ya - 0.05], [hs, ya - 0.05], [hs, yb + 0.05], [-hs, yb + 0.05]].map(([u, y]) => m.v(px + dx * u, y, pz + dz * u, nx, 0, nz, u, y, GLOW, 0, 1, LEDGE_MAX, hashW, 0, 1, 5));
      m.quad(q[0], q[1], q[2], q[3]);
    }
    at = o.s1;
  }
  panel(at, S1, foot, top, { top: true, a: true, b: true, jamb: at !== S0 });
  if (D.lod === 2) {
    // Far away a doorway is a dark fleck on the wall.
    for (const o of w.op) {
      const ya = w.y0 + o.y0, yb = Math.min(w.y0 + o.y1, top((o.s0 + o.s1) / 2) - 0.1);
      if (yb - ya < 0.4) continue;
      if (yb - sandAt((o.s0 + o.s1) / 2, 1) < 0.5) continue;
      for (const side of [1]) {
        const off = hw + 0.03;
        const q = [[o.s0, ya], [o.s1, ya], [o.s1, yb], [o.s0, yb]].map(([s, y]) => m.v(w.ax + dx * s + nx * side * off, y, w.az + dz * s + nz * side * off, nx * side, 0, nz * side, s, y, isLit(b, w, o) ? GLOW : DARK, 0, 0.25, LEDGE_MAX, hashW, 0.3, 1, 5));
        m.quad(q[0], q[1], q[2], q[3]);
      }
    }
  }
}

/** Head, sill and threshold stones or timbers of an opening. */
function dressOpening(m, w, o, whole, tm, f) {
  const { dx, dz, nx, nz } = f;
  const sc = (o.s0 + o.s1) / 2, wd = o.s1 - o.s0;
  const cx = w.ax + dx * sc, cz = w.az + dz * sc;
  const yaw = Math.atan2(dz, dx);
  const ya = w.y0 + o.y0, yb = w.y0 + o.y1;
  const ins = 0;
  const at = (s, d, y) => [cx + dx * s + nx * d, y, cz + dz * s + nz * d];
  const h = (k) => hash2s(w.seed ^ Math.round(o.s0 * 97), k);
  if (o.kind === 'door' || o.kind === 'gate') {
    // Threshold: a broad stone, hollowed by feet.
    const t = at(0, 0.04, ya - 0.045);
    stoneBox(m, t[0], t[1], t[2], wd + 0.12, 0.13, w.th + 0.2, { yaw, layer: LAYER.RUBBED, r: 0.03, jit: 0.008, seed: w.seed ^ 5, ao: 0.85 });
  }
  if (!whole) return;
  if (o.kind === 'slot') return;
  if (o.kind === 'door' || (o.kind === 'window' && !f.mud)) {
    // Three-stone head: two corbels lean in, a lintel closes them.
    const cw = o.kind === 'door' ? 0.24 : 0.11, ch = o.kind === 'door' ? 0.27 : 0.14;
    for (const sg of [-1, 1]) {
      const p = at(sg * (wd / 2 - cw / 2 + 0.08), 0, yb - ch / 2);
      stoneBox(m, p[0], p[1], p[2], cw + 0.2, ch, w.th + 0.05 + 0.03 * h(2 + sg), { yaw, layer: LAYER.CHISEL, r: 0.03, jit: 0.012, seed: w.seed ^ (11 + sg), ao: 0.8, ledge: 0.3 });
    }
    const p = at((h(4) - 0.5) * 0.08, 0.0, yb + 0.12);
    stoneBox(m, p[0], p[1], p[2], wd + 0.55 + 0.25 * h(5), 0.26, w.th + 0.1, { yaw: yaw + (h(6) - 0.5) * 0.02, roll: (h(7) - 0.5) * 0.03, layer: LAYER.CHISEL, r: 0.035, jit: 0.014, seed: w.seed ^ 19 });
  } else {
    // Poles over the opening.
    const n = o.kind === 'gate' ? 4 : 3;
    for (let k = 0; k < n; k++) {
      const d = ((k + 0.5) / n - 0.5) * (w.th + 0.06);
      const e = wd / 2 + 0.22 + 0.16 * h(20 + k);
      pole(m, at(-e, d, yb + 0.05), at(e, d, yb + 0.05 + 0.03 * (h(30 + k) - 0.5)), 0.06, 0.05, 6, { hash: h(40 + k), ao: 0.8 });
    }
  }
  if (o.kind === 'window') {
    const p = at(0, 0.02, ya - 0.03);
    stoneBox(m, p[0], p[1], p[2], wd + 0.16, 0.08, w.th + 0.09, { yaw, layer: LAYER.RUBBED, r: 0.02, seed: w.seed ^ 23, ao: 0.85, inside: ins });
  }
}

// ---------------------------------------------------------------------------------------
// Roofs

function buildRoof(m, r, D) {
  const c = Math.cos(r.yaw), s = Math.sin(r.yaw);
  const T = (u, v) => [r.x + u * c - v * s, r.z + u * s + v * c];
  const rnd = mulberry32(r.seed >>> 0);
  if (r.vault) {
    // A pitched-brick barrel: outer skin with eroded plaster, inner skin in the dark.
    const R = r.w / 2 + 0.12, rise = 1.25;
    const na = D.lod === 0 ? 10 : D.lod === 1 ? 6 : 4, nl = D.lod === 0 ? 14 : D.lod === 1 ? 4 : 1;
    const gone = (t) => r.holes > 0.05 && noise1(t * 5 + 1, r.seed) < r.holes * 0.8;
    const P = (off) => (a, t) => {
      const th = Math.PI * (0.02 + 0.96 * a);
      const lump = D.relief ? 0.03 * (noise1(a * 7 + t * 9, r.seed) - 0.5) : 0;
      const u = -Math.cos(th) * (R + off + lump), y = r.y + Math.sin(th) * (rise + off + lump);
      const p = T(u, (t - 0.5) * r.d);
      return [p[0], y, p[1]];
    };
    for (let q = 0; q < nl; q++) {
      const t0 = q / nl, t1 = (q + 1) / nl;
      if (D.lod === 0 && gone((t0 + t1) / 2)) continue;
      const seg = (off, flip, ins) => sheet(m, na, 1, (a, t) => P(off)(a, t0 + (t1 - t0) * t), (a, t, p, nx, ny, nz) => ({
        u: a * R * 3 + r.seed % 7, v: (t0 + (t1 - t0) * t) * r.d, layer: LAYER.BRICK, plaster: ins ? 0.3 : 0.72 - 0.35 * Math.abs(a - 0.5), ao: ins ? 0.16 : 0.75 + 0.25 * Math.sin(Math.PI * a), hash: 0.4, wind: windOf(nx, nz), inside: ins, ledge: 0.6 + Math.abs(a - 0.5) * 3,
      }), flip);
      seg(0.2, -1, 0);
      if (D.lod === 0) seg(0, 1, 1);
    }
    return;
  }
  const y = r.y;
  const beamAlongW = r.w <= r.d;
  const span = beamAlongW ? r.w : r.d, run = beamAlongW ? r.d : r.w;
  const hole = (u, v) => r.holes > 0.03 && noise1((u + 40) * 0.75, r.seed) * noise1((v + 40) * 0.75, r.seed ^ 7) + 0.25 * noise1((u - v) * 1.4, r.seed ^ 9) < r.holes * 0.62;
  if (D.lod < 2) {
    const n = Math.max(2, Math.round(run / (D.lod === 0 ? 0.62 : 1.24)));
    for (let k = 0; k <= n; k++) {
      const q = -run / 2 + (run * k) / n + (rnd() - 0.5) * 0.12;
      const e0 = span / 2 + r.th + 0.16 + 0.3 * rnd(), e1 = span / 2 + r.th + 0.16 + 0.3 * rnd();
      const broken = rnd() < r.holes * 0.55;
      const a = beamAlongW ? T(-e0, q) : T(q, -e0), b = beamAlongW ? T(e1, q) : T(q, e1);
      const f = broken ? 0.25 + 0.4 * rnd() : 1;
      const R0 = 0.07 + 0.025 * rnd();
      const sag = broken ? -0.35 * rnd() : 0;
      pole(m, [a[0], y - 0.02, a[1]], [a[0] + (b[0] - a[0]) * f, y - 0.02 + sag, a[1] + (b[1] - a[1]) * f], R0, R0 * 0.85, D.lod === 0 ? 7 : 4, { hash: rnd(), ao: 0.55, ledge: 0.2 });
    }
  }
  // Deck: brush, matting and mud in cells, with holes.
  const cu = D.lod === 0 ? 0.62 : D.lod === 1 ? 1.6 : 99;
  const nu = Math.max(1, Math.round(r.w / cu)), nv = Math.max(1, Math.round(r.d / cu));
  const open = (i, j) => {
    if (i < 0 || j < 0 || i >= nu || j >= nv) return false;
    return D.lod < 2 && hole(((i + 0.5) / nu) * r.w, ((j + 0.5) / nv) * r.d);
  };
  const yt = (u, v) => y + 0.27 - 0.07 * Math.sin(Math.PI * clamp(u / r.w + 0.5, 0, 1)) * Math.sin(Math.PI * clamp(v / r.d + 0.5, 0, 1)) + (D.relief ? 0.04 * (noise1(u * 1.3 + v, r.seed ^ 3) - 0.5) : 0);
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      if (open(i, j)) continue;
      const u0 = -r.w / 2 + (r.w * i) / nu, u1 = -r.w / 2 + (r.w * (i + 1)) / nu, v0 = -r.d / 2 + (r.d * j) / nv, v1 = -r.d / 2 + (r.d * (j + 1)) / nv;
      const C = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
      const up = C.map(([u, v]) => {
        const p = T(u, v);
        return m.v(p[0], yt(u, v), p[1], 0, 1, 0, u, v, LAYER.PLASTER, 1, 0.82, LEDGE_MAX, 0.6, 0.2, 0);
      });
      m.quad(up[0], up[1], up[2], up[3]);
      if (D.lod === 2) continue;
      const dn = C.map(([u, v]) => {
        const p = T(u, v);
        return m.v(p[0], y + 0.06, p[1], 0, -1, 0, u, v, LAYER.TIMBER, 0, 0.13, LEDGE_MAX, 0.3, 0, 1);
      });
      m.quad(dn[0], dn[1], dn[2], dn[3]);
      // Broken edges round a hole.
      const side = (di, dj, a, b, nu2, nv2) => {
        if (!open(i + di, j + dj)) return;
        const nn = [nu2 * c - nv2 * s, nu2 * s + nv2 * c];
        const q = [];
        for (const [e, yy] of [[a, yt(a[0], a[1])], [b, yt(b[0], b[1])], [b, y + 0.05], [a, y + 0.05]]) {
          const p = T(e[0], e[1]);
          q.push(m.v(p[0], yy, p[1], nn[0], 0, nn[1], e[0] + e[1], yy, LAYER.TIMBER, 0, 0.45, 0.1, 0.4, 0.3, 0));
        }
        m.quad(q[0], q[1], q[2], q[3]);
      };
      side(1, 0, C[1], C[2], 1, 0);
      side(-1, 0, C[3], C[0], -1, 0);
      side(0, 1, C[2], C[3], 0, 1);
      side(0, -1, C[0], C[1], 0, -1);
    }
  }
}

// ---------------------------------------------------------------------------------------
// Modules

/** A three-sided wind tower: battered mud, a tall slot to the wind with clay louvres, pegs, a sloped cap. */
function windTower(m, o, D) {
  const R0 = o.side / Math.sqrt(3);
  const H = o.h;
  const yaw = o.yaw ?? Math.atan2(-WIND.z, -WIND.x);
  const taper = (y) => 1.16 - 0.34 * clamp(y / 15, 0, 1);
  // Corners 1 and 2 bound the face whose normal is `yaw`.
  const corner = (k, y) => {
    const a = yaw + Math.PI / 3 + (k * TAU) / 3;
    const r = R0 * taper(y);
    return [o.x + Math.cos(a) * r, o.z + Math.sin(a) * r];
  };
  const seed = o.seed;
  const topAt = (k, t) => (o.ruin > 0 ? H - o.ruin * 4.4 * noise1(k * 2.1 + t * 2.7 + 1, seed) - 0.5 * noise1(k * 9 + t * 11, seed ^ 3) : H);
  const nx3 = D.lod === 0 ? 8 : D.lod === 1 ? 3 : 1;
  const dy = D.lod === 0 ? 0.62 : D.lod === 1 ? 2.4 : 60;
  /** Face k spans corners k+2 to k (outward normal at yaw + k * 120 deg). */
  const face = (k, t0, t1, y0, yTop, depth, flags) => {
    const a = (t, y, d) => {
      const p = corner((k + 2) % 3, y), q = corner(k, y);
      const na = yaw + (k * TAU) / 3;
      const lump = D.relief ? 0.035 * (noise1(t * 4 + y * 0.9 + k * 7, seed) - 0.5) + 0.03 * (noise1(y * 1.7 + t * 2, seed ^ 5) - 0.5) : 0;
      // Corners are worn round.
      const e = Math.min(t, 1 - t) * o.side;
      const rd = D.lod === 0 ? 0.09 * Math.exp(-e / 0.07) : 0;
      const off = lump - d - rd;
      return [p[0] + (q[0] - p[0]) * t + Math.cos(na) * off, y, p[1] + (q[1] - p[1]) * t + Math.sin(na) * off];
    };
    const na = yaw + (k * TAU) / 3;
    const wk = windOf(Math.cos(na), Math.sin(na));
    const ns = Math.max(1, Math.round(nx3 * (t1 - t0)));
    const hiAll = Math.max(yTop(t0), yTop((t0 + t1) / 2), yTop(t1));
    const nt = Math.max(1, Math.round((hiAll - y0) / dy));
    sheet(m, ns, nt, (s, t) => {
      const tt = t0 + (t1 - t0) * s;
      return a(tt, o.y + y0 + (yTop(tt) - y0) * t, depth);
    }, (s, t, p) => ({
      u: (t0 + (t1 - t0) * s) * o.side + k * 3.7, v: p[1] - o.y, layer: flags.layer ?? LAYER.BRICK, plaster: flags.plaster ?? clamp(0.95 - 0.36 * wk - 0.3 * Math.exp(-(((p[1] - m.sandY(o.x, o.z) - 0.4) / 0.6) ** 2)) - 0.35 * o.ruin * t - 0.2 * Math.exp(-Math.min(t0 + (t1 - t0) * s, 1 - t0 - (t1 - t0) * s) / 0.08), 0.05, 1),
      ao: (flags.ao ?? 1) * (0.6 + 0.4 * sstep(0, 1.4, p[1] - m.sandY(p[0], p[2]))), hash: hash2s(seed, k), wind: wk, ledge: flags.ledge ? flags.ledge(p[1] - o.y) : (yTop(0.5) - (p[1] - o.y)) + 0.2, inside: flags.inside ?? 0,
    }), 1);
    return a;
  };
  const slot0 = H * 0.5, slot1 = Math.min(H - 0.9, H * 0.93);
  const flat = (y) => () => y;
  for (let k = 0; k < 3; k++) {
    const tp = (t) => topAt(k, t);
    const whole = o.ruin === 0;
    // The wind face has one tall slot; the other two a shorter pair of outlets.
    const s0 = k === 0 ? slot0 : H * 0.68, s1 = slot1;
    const t0 = k === 0 ? 0.27 : 0.36, t1 = k === 0 ? 0.73 : 0.64;
    if (D.lod === 2 || !whole) {
      face(k, 0, 1, -0.6, tp, 0, {});
      if (whole) {
        const a = (t, y) => {
          const p = corner((k + 2) % 3, y), q = corner(k, y), na = yaw + (k * TAU) / 3;
          return [p[0] + (q[0] - p[0]) * t + Math.cos(na) * 0.04, o.y + y, p[1] + (q[1] - p[1]) * t + Math.sin(na) * 0.04, Math.cos(na), Math.sin(na)];
        };
        const q = [a(t0, s0), a(t1, s0), a(t1, s1), a(t0, s1)].map((p) => m.v(p[0], p[1], p[2], p[3], 0, p[4], 0, 0, DARK, 0, 0.3, LEDGE_MAX, 0.5, 0, 1, 5));
        m.quad(q[0], q[1], q[2], q[3]);
      }
      if (!whole) {
        // The open top of a broken shaft: a dark well inside the walls.
        const q = [0, 1, 2].map((i) => {
          const p = corner(i, H * 0.6);
          return m.v(o.x + (p[0] - o.x) * 0.72, o.y + H - o.ruin * 4.2, o.z + (p[1] - o.z) * 0.72, 0, 1, 0, 0, 0, DARK, 0, 0.3, LEDGE_MAX, 0.5, 0, 1, 5);
        });
        m.tri(q[0], q[1], q[2]);
      }
      continue;
    }
    face(k, 0, t0, -0.6, tp, 0, {});
    face(k, t1, 1, -0.6, tp, 0, {});
    face(k, t0, t1, -0.6, flat(s0), 0, { ledge: (y) => s0 - y });
    const a = face(k, t0, t1, s1, tp, 0, {});
    face(k, t0, t1, s0, flat(s1), 0.42, { layer: DARK, plaster: 0, ao: 0.3, inside: 1 });
    // Reveals of the slot.
    const rev = (p0, p1, p2, p3, n, ao) => {
      const q = [p0, p1, p2, p3].map((p, i) => m.v(p[0], p[1], p[2], n[0], n[1], n[2], i === 0 || i === 3 ? 0 : 0.4, p[1], LAYER.PLASTER, 1, ao * (i === 0 || i === 3 ? 1 : 0.4), LEDGE_MAX, 0.5, 0, 0));
      m.quad(q[0], q[1], q[2], q[3]);
    };
    const na = yaw + (k * TAU) / 3;
    const tx = -Math.sin(na), tz = Math.cos(na);
    rev(a(t0, o.y + s0, 0), a(t0, o.y + s0, 0.42), a(t0, o.y + s1, 0.42), a(t0, o.y + s1, 0), [tx, 0, tz], 0.7);
    rev(a(t1, o.y + s0, 0), a(t1, o.y + s0, 0.42), a(t1, o.y + s1, 0.42), a(t1, o.y + s1, 0), [-tx, 0, -tz], 0.7);
    rev(a(t0, o.y + s0, 0), a(t0, o.y + s0, 0.42), a(t1, o.y + s0, 0.42), a(t1, o.y + s0, 0), [0, 1, 0], 0.7);
    rev(a(t0, o.y + s1, 0), a(t0, o.y + s1, 0.42), a(t1, o.y + s1, 0.42), a(t1, o.y + s1, 0), [0, -1, 0], 0.5);
    // Louvres: three clay blades, tipped to throw the wind down.
    if (D.lod === 0) {
      const nl = k === 0 ? 3 : 2;
      for (let q = 0; q < nl; q++) {
        const y = s0 + ((q + 0.6) / nl) * (s1 - s0);
        const p = a(0.5, o.y + y, 0.16);
        stoneBox(m, p[0], p[1], p[2], (t1 - t0) * o.side * taper(y) + 0.04, 0.07, 0.36, { yaw: na + Math.PI / 2, pitch: 0.5, layer: LAYER.PLASTER, plaster: 1, seed: seed ^ (q + k * 5), ao: 0.75, over: 6 });
      }
    }
  }
  if (o.ruin === 0) {
    // Cap: a slab that oversails and falls away from the wind, on short piers.
    const yc = o.y + H;
    const cap = (y0, y1, grow, layer) => {
      const ring = (yy, g, lean) => [0, 1, 2].map((k) => {
        const p = corner(k, H);
        const up = lean * ((p[0] - o.x) * -WIND.x + (p[1] - o.z) * -WIND.z);
        return [o.x + (p[0] - o.x) * g, yy + up, o.z + (p[1] - o.z) * g];
      });
      const lo = ring(y0, grow, 0.14), hi = ring(y1, grow, 0.14);
      const cap3 = (r, ny) => {
        const q = r.map((p) => m.v(p[0], p[1], p[2], 0, ny, 0, p[0], p[2], layer, 1, ny > 0 ? 1 : 0.35, LEDGE_MAX, 0.4, 0.4, 0, 6));
        m.tri(q[0], q[1], q[2]);
      };
      cap3(hi, 1);
      cap3(lo, -1);
      for (let k = 0; k < 3; k++) {
        const a = lo[k], b = lo[(k + 1) % 3], c2 = hi[(k + 1) % 3], d = hi[k];
        const mx = (a[0] + b[0]) / 2 - o.x, mz = (a[2] + b[2]) / 2 - o.z;
        const q = [a, b, c2, d].map((p, i) => m.v(p[0], p[1], p[2], mx, 0, mz, i === 1 || i === 2 ? o.side : 0, p[1], layer, 1, 0.9, LEDGE_MAX, 0.4, windOf(mx, mz), 0, 6));
        m.quad(q[0], q[1], q[2], q[3]);
      }
    };
    cap(yc - 0.02, yc + 0.22, 1.22, LAYER.PLASTER);
    cap(yc + 0.22, yc + 0.42, 0.86, LAYER.PLASTER);
  }
  // Pegs up one edge: the way the builders climb.
  if (D.lod < 2) {
    const n = Math.floor((H * (1 - 0.3 * o.ruin) - 1.6) / (D.lod === 0 ? 0.95 : 1.9));
    for (let i = 0; i < n; i++) {
      const y = 1.5 + i * (D.lod === 0 ? 0.95 : 1.9);
      const p = corner(1, y);
      const ux = p[0] - o.x, uz = p[1] - o.z, ul = Math.hypot(ux, uz);
      const s = i % 2 ? 1 : -1;
      const sx = -uz / ul, sz = ux / ul;
      pole(m, [p[0] - (ux / ul) * 0.22 - sx * 0.5 * s * 0.5, o.y + y, p[1] - (uz / ul) * 0.22 - sz * 0.5 * s * 0.5], [p[0] - (ux / ul) * 0.1 + sx * 0.62 * s, o.y + y + 0.03, p[1] - (uz / ul) * 0.1 + sz * 0.62 * s], 0.045, 0.038, D.lod === 0 ? 6 : 3, { hash: hash2s(seed, i), over: 6 });
    }
  }
}

/**
 * A corbelled gate: two piers whose courses step in until they meet, under a closed head.
 * Real stones course by course near, plain masses far away.
 */
function corbelArch(m, o, D) {
  const c = Math.cos(o.yaw), s = Math.sin(o.yaw);
  const spring = o.h * 0.46;
  const half = o.span / 2;
  /** Half opening at height y over the floor. */
  const openAt = (y) => (y < spring ? half : Math.max(0, half * (1 - Math.pow((y - spring) / (o.h - spring), 1.35))));
  const total = half + o.wing;
  const ch = 0.44;
  const n = Math.ceil((o.top + 0.6) / ch);
  const topFor = (u) => o.top - o.ruin * 3.4 * noise1(u * 0.5 + 3, o.seed) - (1 - Math.cos(clamp(Math.abs(u) / total, 0, 1) * Math.PI)) * 0.35 * o.ruin * 2;
  if (D.lod > 0) {
    // Masses: piers, stepped shoulders, head.
    const bands = D.lod === 1 ? 6 : 4;
    const box = (u0, u1, y0, y1) => {
      const uc = (u0 + u1) / 2;
      stoneBox(m, o.x + uc * c, o.y + (y0 + y1) / 2, o.z + uc * s, Math.abs(u1 - u0), y1 - y0, o.th, { yaw: o.yaw, layer: LAYER.CHISEL, seed: o.seed ^ Math.round(uc * 10), hash: 0.5, shade: true });
    };
    for (const sg of [-1, 1]) {
      box(sg * half, sg * total, -0.6, spring);
      for (let b = 0; b < bands; b++) {
        const y0 = spring + ((o.h - spring) * b) / bands, y1 = spring + ((o.h - spring) * (b + 1)) / bands;
        box(sg * openAt(y0), sg * total, y0, y1);
      }
      const k = topFor(sg * total * 0.6);
      if (k > o.h) box(0, sg * total, o.h, k);
    }
  } else {
    for (let q = 0; q < n; q++) {
      const y0 = -0.6 + q * ch, y1 = y0 + ch;
      const ym = (y0 + y1) / 2;
      const op = openAt(ym + ch * 0.4);
      for (const sg of [-1, 1]) {
        // Stones from the opening out to the end of the wing, breaking joint.
        let u = op;
        let k = 0;
        while (u < total - 0.12) {
          const h = (j) => hash2s(o.seed + q * 613 + (sg + 1) * 71 + k * 17, j);
          let len = k === 0 ? (q % 2 ? 0.75 : 1.15) + 0.25 * h(1) : 0.7 + 0.55 * h(1);
          if (total - u - len < 0.4) len = total - u;
          const uc = sg * (u + len / 2);
          u += len;
          k++;
          if (y1 > topFor(uc)) continue;
          const edge = k === 1 && ym > spring;
          stoneBox(m, o.x + uc * c - s * (h(2) - 0.5) * 0.03, o.y + ym, o.z + uc * s + c * (h(2) - 0.5) * 0.03, len - 0.012, ch - 0.012, o.th * (0.985 + 0.05 * h(3)), {
            yaw: o.yaw + (h(4) - 0.5) * 0.012, layer: h(5) < 0.4 ? LAYER.CHISEL : h(5) < 0.7 ? LAYER.RUBBED : LAYER.EATEN, r: 0.02 + 0.03 * h(6), jit: 0.012, seed: o.seed + q * 131 + k * 7 + sg, hash: h(7),
            ao: (0.62 + 0.38 * sstep(0, 1.4, ym)) * (edge ? 0.85 : 1), ledge: clamp(topFor(uc) - y1, 0.1, 5),
          });
        }
      }
      // The core behind the joints.
      for (const sg of [-1, 1]) {
        const a = op + 0.04, b = total - 0.05;
        const yt2 = y1;
        if (b <= a || y1 > Math.min(topFor(sg * a), topFor((sg * (a + b)) / 2), topFor(sg * b))) continue;
        const uc = (sg * (a + b)) / 2;
        stoneBox(m, o.x + uc * c, o.y + (y0 + yt2) / 2, o.z + uc * s, b - a, yt2 - y0, o.th - 0.07, { yaw: o.yaw, layer: LAYER.RUBBED, seed: 3, hash: 0.2, ao: 0.32 });
      }
    }
  }
  if (o.leaf && D.lod < 2) {
    // One leaf still hangs from its pivot, the other lies in the sand.
    const lw = half - 0.1, lh = Math.min(spring, 2.6);
    const leaf = (px, py, pz, yaw, pitch, drop) => {
      const nb = D.lod === 0 ? 5 : 1;
      const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
      for (let i = 0; i < nb; i++) {
        const u = ((i + 0.5) / nb) * lw;
        const hh = lh * (0.86 + 0.14 * hash2s(o.seed, i + 40)) - (i === nb - 1 ? drop : 0);
        const vy = (hh / 2) * cp, vz = (hh / 2) * sp;
        stoneBox(m, px + u * cy - vz * sy, py + vy, pz + u * sy + vz * cy, lw / nb - 0.012, hh, 0.055, { yaw, pitch, layer: LAYER.TIMBER, seed: o.seed + i, hash: hash2s(o.seed, i), ao: 0.85 });
      }
      if (D.lod === 0) for (const k of [0.24, 0.76]) {
        const vy = lh * k * cp, vz = lh * k * sp;
        stoneBox(m, px + (lw / 2) * cy - (vz + 0.05) * sy, py + vy, pz + (lw / 2) * sy + (vz + 0.05) * cy, lw, 0.14, 0.06, { yaw, pitch, layer: LAYER.TIMBER, along: 'x', seed: o.seed + 60, ao: 0.85 });
      }
    };
    const y = m.sandY(o.x, o.z);
    leaf(o.x - (half - 0.06) * c, o.y + 0.05, o.z - (half - 0.06) * s, o.yaw + 0.95, 0.03, 0.4);
    leaf(o.x + 0.3 * c - 1.4 * s, y - 0.1, o.z + 0.3 * s + 1.4 * c, o.yaw + 0.3, 1.42, 0.1);
  }
}

/** A lathe-turned storage jar: narrow foot, wide shoulder, rolled lip, some broken. */
function jar(m, o, D) {
  const k = o.k ?? 0;
  const prof = [[0.1, 0], [0.17, 0.06], [0.27, 0.24], [0.31, 0.42], [0.27, 0.58], [0.15, 0.69], [0.13, 0.74], [0.165, 0.78], [0.12, 0.77]];
  const sc = 0.8 + 0.35 * hash2s(o.seed ?? Math.round(o.x * 100), 3) + k * 0.05;
  const seg = D.lod === 0 ? 12 : 6;
  const lean = (hash2s(Math.round(o.z * 100), 4) - 0.5) * 0.25;
  const bury = 0.17 + 0.2 * hash2s(Math.round(o.x * 77), 6);
  const y0 = m.sandY(o.x, o.z) - bury;
  const top = k === 2 ? 5 : prof.length;
  let prev = null;
  for (let i = 0; i < top; i++) {
    const [r, y] = prof[i];
    const q = prof[Math.min(top - 1, i + 1)], p = prof[Math.max(0, i - 1)];
    const ny = -(q[0] - p[0]), nr = q[1] - p[1] + 1e-3;
    const ring = [];
    for (let j = 0; j <= seg; j++) {
      const a = (j / seg) * TAU;
      const br = k === 2 && i === top - 1 ? 0.12 * noise1(j * 0.9, 5) : 0;
      ring.push(m.v(o.x + Math.cos(a) * r * sc + lean * y, y0 + (y - br) * sc, o.z + Math.sin(a) * r * sc, Math.cos(a) * nr, ny, Math.sin(a) * nr, a * 0.3, y, LAYER.RUBBED, 0, 0.55 + 0.45 * sstep(0, 0.3, y), LEDGE_MAX, 0.985, 0.3, 0));
    }
    if (prev) for (let j = 0; j < seg; j++) m.quad(prev[j], prev[j + 1], ring[j + 1], ring[j]);
    prev = ring;
  }
  const c = m.v(o.x + lean * 0.7, y0 + prof[top - 1][1] * sc - 0.05, o.z, 0, 1, 0, 0, 0, DARK, 0, 0.3, LEDGE_MAX, 0.5, 0, 1, 1);
  const lid = [];
  for (let j = 0; j <= seg; j++) {
    const a = (j / seg) * TAU;
    lid.push(m.v(o.x + Math.cos(a) * prof[top - 1][0] * sc + lean * 0.75, y0 + prof[top - 1][1] * sc - 0.03, o.z + Math.sin(a) * prof[top - 1][0] * sc, 0, 1, 0, 0, 0, DARK, 0, 0.3, LEDGE_MAX, 0.5, 0, 1, 1));
  }
  for (let j = 0; j < seg; j++) m.tri(c, lid[j], lid[j + 1]);
}

function well(m, o, D) {
  const y = m.sandY(o.x, o.z);
  const R = 0.95;
  const n = D.lod === 0 ? 13 : 8;
  for (let q = 0; q < 3; q++) {
    for (let k = 0; k < n; k++) {
      const a = ((k + (q % 2) * 0.5) / n) * TAU;
      const h = hash2s(o.seed + q * 31, k);
      const len = (TAU * R) / n;
      if (q === 2 && h < 0.18) continue;
      stoneBox(m, o.x + Math.cos(a) * R, y + 0.06 + q * 0.29, o.z + Math.sin(a) * R, len * 1.02, 0.29, 0.36 + 0.06 * h, { yaw: a + Math.PI / 2, layer: q === 2 ? LAYER.RUBBED : LAYER.CHISEL, r: D.lod === 0 ? 0.045 : 0, jit: 0.02, seed: o.seed + q * 13 + k, hash: h, ao: 0.6 + 0.2 * q });
    }
  }
  const ring = [];
  const c = m.v(o.x, y + 0.3, o.z, 0, 1, 0, 0, 0, DARK, 0, 0.2, LEDGE_MAX, 0.5, 0, 1, 1);
  for (let k = 0; k <= 12; k++) ring.push(m.v(o.x + Math.cos((k / 12) * TAU) * 0.86, y + 0.3, o.z + Math.sin((k / 12) * TAU) * 0.86, 0, 1, 0, 0, 0, DARK, 0, 0.2, LEDGE_MAX, 0.5, 0, 1, 1));
  for (let k = 0; k < 12; k++) m.tri(c, ring[k], ring[k + 1]);
  // Forked posts, a beam, the rope and its bucket.
  const cx = Math.cos(o.yaw), sx = Math.sin(o.yaw);
  for (const g of [-1, 1]) pole(m, [o.x + g * 1.22 * cx, y - 0.4, o.z + g * 1.22 * sx], [o.x + g * 1.12 * cx, y + 2.15, o.z + g * 1.12 * sx], 0.095, 0.07, 7, { hash: 0.3 + g * 0.1 });
  pole(m, [o.x - 1.5 * cx, y + 2.12, o.z - 1.5 * sx], [o.x + 1.46 * cx, y + 2.18, o.z + 1.46 * sx], 0.075, 0.065, 7, { hash: 0.7, seg: 3, bend: -0.03 });
  if (D.lod === 0) {
    pole(m, [o.x + 0.1 * cx, y + 2.1, o.z + 0.1 * sx], [o.x + 0.14 * cx, y + 1.28, o.z + 0.14 * sx], 0.016, 0.016, 5, { hash: 0.9, layer: LAYER.CLOTH });
    pole(m, [o.x + 0.14 * cx, y + 0.98, o.z + 0.14 * sx], [o.x + 0.14 * cx, y + 1.26, o.z + 0.14 * sx], 0.11, 0.14, 9, { hash: 0.2 });
  }
}

/** A sagging cloth on poles; both faces are drawn. */
function awning(m, o, D) {
  const c = Math.cos(o.yaw), s = Math.sin(o.yaw);
  const T = (u, v) => [o.x + u * c - v * s, o.z + u * s + v * c];
  const y = m.sandY(o.x, o.z);
  const hw = o.w / 2, hd = o.d / 2;
  const nd = Math.max(2, Math.round(o.d / 3.1) + 1);
  for (let i = 0; i < nd; i++) {
    const v = -hd + (o.d * i) / (nd - 1);
    for (const g of [-1, 1]) {
      const h = o.h + (g < 0 ? -0.3 : 0.12);
      const p = T(g * hw, v), q = T(g * hw + g * 0.08, v);
      pole(m, [q[0], y - 0.5, q[1]], [p[0], y + h + 0.12, p[1]], 0.06, 0.045, D.lod === 0 ? 7 : 4, { hash: hash2s(o.seed, i * 2 + g) });
    }
  }
  const nu = D.lod === 0 ? 10 : 4, nv = D.lod === 0 ? (nd - 1) * 6 : (nd - 1) * 2;
  const P = (dy) => (a, b) => {
    const u = -hw + o.w * a, v = -hd + o.d * b;
    const bay = Math.sin(Math.PI * ((b * (nd - 1)) % 1 === 0 && b > 0 ? 0 : (b * (nd - 1)) % 1));
    const sag = 0.32 * Math.sin(Math.PI * a) * (0.45 + 0.55 * bay) + 0.1 * bay * (1 - Math.sin(Math.PI * a));
    const p = T(u, v);
    const flap = 0.03 * Math.sin(u * 5 + v * 3);
    return [p[0], y + o.h + (-0.3 + 0.42 * a) - sag + flap + dy, p[1]];
  };
  // Hash over 0.5 dyes the cloth.
  const hash = o.cloth ? 0.75 : 0.25;
  const at = (ao) => (a, b) => ({ u: a * o.w, v: b * o.d, layer: LAYER.CLOTH, ao, hash, wind: 0.2, over: 5, inside: 0 });
  sheet(m, nu, nv, P(0.012), at(1), -1);
  sheet(m, nu, nv, P(-0.012), at(0.5), 1);
  // Ropes to pegs on the weather corners.
  if (D.lod === 0) for (const [g, b] of [[-1, 0], [-1, 1], [1, 0], [1, 1]]) {
    const p = P(0)(g < 0 ? 0 : 1, b);
    const q = T(g * (hw + 1.5), (b ? 1 : -1) * (hd + 0.7));
    pole(m, p, [q[0], m.sandY(q[0], q[1]) - 0.05, q[1]], 0.013, 0.013, 4, { hash: 0.9, layer: LAYER.CLOTH, capEnds: false });
  }
}

/** A half-sunk water store: a vault with a stepped front and a dark doorway going under. */
function cistern(m, o, D) {
  const c = Math.cos(o.yaw), s = Math.sin(o.yaw);
  const T = (u, v) => [o.x + u * c - v * s, o.z + u * s + v * c];
  const R = o.w / 2;
  const na = [14, 7, 5][D.lod], nl = [16, 5, 1][D.lod];
  sheet(m, na, nl, (a, t) => {
    const th = Math.PI * a;
    const lump = D.relief ? 0.06 * (noise1(a * 9 + t * 11, o.seed) - 0.5) + 0.05 * (noise1(t * 7 - a * 5, o.seed ^ 3) - 0.5) : 0;
    const p = T(-Math.cos(th) * (R + lump), (t - 0.5) * o.d);
    return [p[0], o.y + Math.sin(th) * (o.h + lump), p[1]];
  }, (a, t, p, nx, ny, nz) => ({
    u: a * R * 3.1, v: t * o.d, layer: LAYER.RUBBLE, plaster: clamp(0.62 - 0.4 * windOf(nx, nz) + 0.2 * (noise1(t * 6, o.seed) - 0.5), 0, 1), ao: 0.6 + 0.4 * sstep(0, 1.2, p[1] - m.sandY(p[0], p[2])), hash: 0.45, wind: windOf(nx, nz), ledge: (1 - Math.sin(Math.PI * a)) * o.h,
  }), -1);
  // Front and back walls, standing proud of the vault.
  const b = { lit: false };
  for (const e of [-1, 1]) {
    const p = T(-R - 0.35, (e * o.d) / 2), q = T(R + 0.35, (e * o.d) / 2);
    const w = { ax: p[0], az: p[1], bx: q[0], bz: q[1], th: 0.7, y0: o.y, h: o.h + 0.85, ruin: 0.38, mat: MAT.STONE, plaster: 0.25, op: e > 0 ? [{ s0: R + 0.35 - 0.6, s1: R + 0.35 + 0.6, y0: 0.4, y1: 2.75, kind: 'door' }] : [], seed: o.seed ^ (e + 7), inside: 0, roofed: false };
    buildWall(m, w, D, b);
    if (e > 0) {
      const g = [T(-0.75, o.d / 2 - 0.42), T(0.75, o.d / 2 - 0.42)];
      const f = [[g[0], o.y + 0.2], [g[1], o.y + 0.2], [g[1], o.y + 2.9], [g[0], o.y + 2.9]].map(([k, yy]) => m.v(k[0], yy, k[1], -s, 0, c, 0, 0, DARK, 0, 0.2, LEDGE_MAX, 0.5, 0, 1, 5));
      m.quad(f[0], f[1], f[2], f[3]);
    }
  }
  if (D.lod === 2) return;
  // Wing walls and a gutter that led the rare rain in.
  for (const g of [-1, 1]) {
    const p = T(g * 1.15, o.d / 2 + 0.3), q = T(g * 2.0, o.d / 2 + 3.6);
    buildWall(m, { ax: p[0], az: p[1], bx: q[0], bz: q[1], th: 0.5, y0: o.y, h: 2.7, ruin: 0.55, mat: MAT.STONE, plaster: 0.1, op: [], seed: o.seed ^ (g + 31), inside: 0, roofed: false }, D, b);
  }
}

function trough(m, o, D) {
  const y = m.sandY(o.x, o.z);
  const c = Math.cos(o.yaw), s = Math.sin(o.yaw);
  const box = (u, v, h, sx, sy, sz) => stoneBox(m, o.x + u * c - v * s, y + h, o.z + u * s + v * c, sx, sy, sz, { yaw: o.yaw, layer: LAYER.RUBBED, r: D.lod === 0 ? 0.04 : 0, jit: 0.012, seed: o.seed + Math.round(u * 9 + v * 5), hash: 0.4, ao: 0.85 });
  for (const g of [-1, 1]) {
    box(0, g * 0.32, 0.18, 2.3, 0.62, 0.14);
    box(g * 1.1, 0, 0.18, 0.14, 0.6, 0.6);
  }
  box(0, 0, 0.12, 2.1, 0.1, 0.6);
}

function ladder(m, o, D) {
  const y = m.sandY(o.x, o.z);
  const c = Math.cos(o.yaw), s = Math.sin(o.yaw);
  const lean = 0.9;
  const at = (u, h) => [o.x + u * c - lean * (1 - h / o.h) * s, y - 0.1 + h, o.z + u * s + lean * (1 - h / o.h) * c];
  for (const g of [-1, 1]) pole(m, at(g * 0.24, 0), at(g * 0.2, o.h), 0.042, 0.034, D.lod === 0 ? 6 : 3, { hash: 0.4 + g * 0.2, seg: 2, bend: 0.0, over: 5 });
  if (D.lod === 0) for (let h = 0.4; h < o.h - 0.1; h += 0.36) pole(m, at(-0.3, h), at(0.3, h + 0.02), 0.024, 0.024, 5, { hash: hash2s(o.seed, Math.round(h * 9)), over: 5 });
}

/** A fallen roof timber, one end under the sand. */
function beam(m, o, D) {
  const h = (k) => hash2s(o.seed, k);
  const c = Math.cos(o.yaw), s = Math.sin(o.yaw);
  const x1 = o.x + c * o.len, z1 = o.z + s * o.len;
  pole(m, [o.x, m.sandY(o.x, o.z) - 0.16, o.z], [x1, m.sandY(x1, z1) + 0.02 + 0.22 * h(1) * h(2), z1], 0.075 + 0.03 * h(3), 0.055 + 0.02 * h(4), D.lod === 0 ? 7 : 4, { hash: h(5), seg: D.lod === 0 ? 3 : 1, bend: 0.03 * (h(6) - 0.5), ao: 0.8 });
}

/** The beaten-earth floor of a terrace: a strip from its edge back into the rock. */
function terrace(m, o) {
  let prev = null;
  for (const [a, b] of o.line) {
    const ids = [];
    const len = Math.hypot(a[0] - b[0], a[1] - b[1]);
    const n = 4;
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const x = a[0] + (b[0] - a[0]) * t, z = a[1] + (b[1] - a[1]) * t;
      ids.push(m.v(x, o.y, z, 0, 1, 0, x, z, LAYER.PLASTER, 1, 0.95 - 0.25 * t * Math.min(1, len / 9), LEDGE_MAX, 0.5, 0.2, 0, 0.045));
    }
    if (prev) for (let i = 0; i < n; i++) m.quad(prev[i], prev[i + 1], ids[i + 1], ids[i]);
    prev = ids;
  }
}

/** A straight flight of worn treads between two low cheeks, going down along its yaw. */
function stair(m, o, D) {
  const c = Math.cos(o.yaw), s = Math.sin(o.yaw);
  const at = (u, v) => [o.x + u * c - v * s, o.z + u * s + v * c];
  const step = 0.19;
  const run = (o.len / o.drop) * step;
  const n = Math.max(1, Math.ceil(o.drop / step));
  if (D.lod === 2) {
    const p = at(o.len / 2, 0);
    stoneBox(m, p[0], o.y - o.drop / 2 - 0.4, p[1], Math.hypot(o.len, o.drop), 0.5, o.w, { yaw: o.yaw, roll: -Math.atan2(o.drop, o.len), layer: LAYER.CHISEL, seed: o.seed, hash: 0.4 });
    return;
  }
  for (let i = 0; i < n; i++) {
    const h = hash2s(o.seed, i);
    const p = at((i + 0.5) * run - 0.06, 0);
    stoneBox(m, p[0], o.y - i * step - 0.24 - 0.012 * h, p[1], run + 0.16, 0.46, o.w - 0.04 + 0.05 * h, {
      yaw: o.yaw + (h - 0.5) * 0.02, roll: (h - 0.5) * 0.02, layer: h < 0.6 ? LAYER.RUBBED : LAYER.CLAW, r: D.lod === 0 ? 0.035 : 0, jit: 0.012, seed: o.seed + i, hash: h, ao: 0.86,
    });
  }
  for (const g of [-1, 1]) {
    const p = at(o.len / 2 - 0.1, g * (o.w / 2 + 0.16));
    stoneBox(m, p[0], o.y - o.drop / 2 - 0.42, p[1], Math.hypot(o.len, o.drop) + 0.3, 1.1, 0.34, { yaw: o.yaw, roll: -Math.atan2(o.drop, o.len), layer: LAYER.RUBBLE, r: D.lod === 0 ? 0.05 : 0, seed: o.seed + 90 + g, hash: 0.5, ao: 0.85 });
  }
}

/** Everything of one building. */
export function buildBuilding(m, b, D) {
  for (const w of b.walls) buildWall(m, w, D, b);
  for (const r of b.roofs) buildRoof(m, r, D);
  for (const o of b.modules) {
    if (o.type === 'windtower') windTower(m, o, D);
    else if (o.type === 'corbelarch') corbelArch(m, o, D);
    else if (o.type === 'cistern') cistern(m, o, D);
    else if (o.type === 'terrace') terrace(m, o);
    else if (o.type === 'stair') stair(m, o, D);
    else if (D.lod === 2) continue;
    else if (o.type === 'jar') jar(m, o, D);
    else if (o.type === 'well') well(m, o, D);
    else if (o.type === 'awning') awning(m, o, D);
    else if (o.type === 'trough') trough(m, o, D);
    else if (o.type === 'ladder') ladder(m, o, D);
    else if (o.type === 'beam') beam(m, o, D);
    else if (o.type === 'post') pole(m, [o.x, m.sandY(o.x, o.z) - 0.4, o.z], [o.x + 0.04, m.sandY(o.x, o.z) + o.h, o.z + 0.03], 0.075, 0.06, D.lod === 0 ? 7 : 4, { hash: hash2s(o.seed, 1) });
  }
}

/**
 * Loose stones and bricks under breaches and along ruined walls (site-local).
 * @param {any} site @param {(x: number, z: number) => number} sandY
 * @returns {Array<{x: number, y: number, z: number, yaw: number, pitch: number, roll: number, s: number, brick: boolean, hash: number}>}
 */
export function planRubble(site, sandY) {
  const out = [];
  for (const b of site.buildings) {
    for (const w of b.walls) {
      if (w.ruin < 0.25) continue;
      const L = wallLength(w);
      const dx = (w.bx - w.ax) / L, dz = (w.bz - w.az) / L;
      const rnd = mulberry32((w.seed ^ 0x9b1e) >>> 0);
      for (let s = 0.3; s < L; s += 0.32 + rnd() * 0.5) {
        const lost = w.h - wallTop(w, s);
        if (rnd() > 0.1 + 0.32 * lost) continue;
        const side = rnd() < 0.62 ? 1 : -1;
        // Fallen the way the wind pushed.
        const lee = (dz * WIND.x - dx * WIND.z) * side > 0 ? 1.35 : 0.8;
        const d = w.th / 2 + 0.1 + rnd() * rnd() * (0.7 + 1.1 * lost) * lee;
        const x = w.ax + dx * s + dz * side * d, z = w.az + dz * s - dx * side * d;
        const y = sandY(x, z);
        if (w.y0 + wallTop(w, s) < y - 0.6) continue;
        const brick = w.mat === MAT.MUD && rnd() < 0.72;
        const sc = brick ? 0.8 + 0.4 * rnd() : 0.55 + 0.9 * rnd() * rnd() + (w.mat === MAT.DRESSED ? 0.5 : 0);
        out.push({ x, y: y - (0.02 + 0.1 * rnd()) * sc, z, yaw: rnd() * TAU, pitch: (rnd() - 0.5) * 0.7, roll: (rnd() - 0.5) * 0.7, s: sc, brick, hash: rnd() });
        // What it broke into: smaller pieces that rolled on.
        for (let k = Math.floor(rnd() * 3.2 * Math.min(1, lost)); k > 0; k--) {
          const e = d + 0.25 + 1.5 * rnd() * rnd(), t = s + (rnd() - 0.5) * 1.4;
          const px = w.ax + dx * t + dz * side * e, pz = w.az + dz * t - dx * side * e;
          const q = 0.2 + 0.24 * rnd();
          out.push({ x: px, y: sandY(px, pz) - 0.03 * q, z: pz, yaw: rnd() * TAU, pitch: (rnd() - 0.5) * 0.8, roll: (rnd() - 0.5) * 0.8, s: q, brick, hash: rnd() });
        }
      }
    }
  }
  return out;
}
