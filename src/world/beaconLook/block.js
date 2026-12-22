/**
 * One dressed stone as real geometry, shared by the shaft, the pedestal and the fallen blocks:
 * a face grid with rounded arrises, its own plane (proud or set back, tilted, bellied), knocked
 * corners and a joint return, with smooth normals. No two stones lie in one plane, so each
 * takes the light a little differently.
 *
 * The caller maps block space to the wall: `P(a, y, d)` gives the final position for the
 * lateral parameter `a`, the height `y` and the depth `d` (into the wall, metres).
 * @module world/beaconLook/block
 */

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * @typedef {Object} BlockEdges  one entry per side: how far the arris turns in
 * @property {number} r  radius of the arris (m)
 * @property {number} d  depth of the joint line (m)
 */

/**
 * @param {import('./emit.js').Emitter} em target (its transform is not used; P is final)
 * @param {Object} o
 * @param {(a: number, y: number, d: number) => number[]} o.P final position
 * @param {(a: number, y: number, d: number, ao: number, edge: number) => number[]} o.vert
 *   vertex (V layout) at the point; `edge` is 1 on the arris, 0 on the face
 * @param {number} o.a0 @param {number} o.a1 lateral parameters of the joint lines
 * @param {number} o.w width in metres (a1 - a0 maps to it)
 * @param {number} o.y0 @param {number} o.y1 joint lines in height
 * @param {number} o.nu @param {number} o.nv interior face cells
 * @param {{ l: BlockEdges, r: BlockEdges, b: BlockEdges, t: BlockEdges }} o.e
 * @param {number} [o.off] face set back (+) or proud (-), m
 * @param {number} [o.tu] @param {number} [o.tv] plane tilt across the width / height, m end to end
 * @param {number} [o.belly] swell in the middle, m
 * @param {number[]} [o.chip] depth knocked off the corners (left-bottom, right-bottom, right-top, left-top), m
 * @param {number} [o.chipR] reach of a knocked corner, m
 * @param {(a: number, y: number) => number} [o.rough] extra relief, m into the wall
 * @param {number} [o.jointAo] AO on the joint line
 * @param {number} [o.flip] -1 when `a` runs against the wall's right-hand tangent
 */
export function emitBlock(em, o) {
  const { e, w } = o;
  const h = o.y1 - o.y0;
  const ka = (o.a1 - o.a0) / w;
  const lim = (r, s) => Math.min(r, s * 0.3);
  const rl = lim(e.l.r, w), rr = lim(e.r.r, w), rb = lim(e.b.r, h), rt = lim(e.t.r, h);
  const us = [0];
  for (let i = 0; i <= o.nu; i++) us.push(rl + ((w - rl - rr) * i) / o.nu);
  us.push(w);
  const vs = [0];
  for (let j = 0; j <= o.nv; j++) vs.push(rb + ((h - rb - rt) * j) / o.nv);
  vs.push(h);
  const off = o.off ?? 0, tu = o.tu ?? 0, tv = o.tv ?? 0, belly = o.belly ?? 0;
  const chip = o.chip, cR = o.chipR ?? 0.14;
  const dMax = Math.min(e.l.d, e.r.d, e.b.d, e.t.d) * 0.85;
  /** Depth of the face plane at block-local (s, t) metres. */
  const face = (s, t) => {
    const fu = s / w, fv = t / h;
    let d = off + tu * (fu - 0.5) + tv * (fv - 0.5) - belly * 16 * fu * (1 - fu) * fv * (1 - fv);
    if (chip) {
      for (let k = 0; k < 4; k++) {
        if (chip[k] <= 0) continue;
        const dx = k === 0 || k === 3 ? s : w - s;
        const dy = k < 2 ? t : h - t;
        d += chip[k] * clamp01(1.25 - Math.hypot(dx, dy) / cR);
      }
    }
    if (o.rough) d += o.rough(o.a0 + s * ka, o.y0 + t);
    // A face never sinks behind its own joints.
    return Math.min(d, dMax);
  };
  const M = us.length, N = vs.length;
  const ver = new Array(M * N);
  const nor = new Array(M * N);
  const EPS = 0.02;
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < M; i++) {
      const s = us[i], t = vs[j];
      const li = i === 0, ri = i === M - 1, bi = j === 0, ti = j === N - 1;
      const edge = li || ri || bi || ti;
      let d = face(s, t);
      let dj = 0;
      if (li) dj = Math.max(dj, e.l.d);
      if (ri) dj = Math.max(dj, e.r.d);
      if (bi) dj = Math.max(dj, e.b.d);
      if (ti) dj = Math.max(dj, e.t.d);
      // On the joint line the stone meets one common depth (chips only widen the joint above it).
      if (edge) d = dj;
      const a = o.a0 + s * ka, y = o.y0 + t;
      // Normal of the plane (finite differences of the final surface), leaned out at the arris.
      const s0 = Math.max(0, s - EPS), s1 = Math.min(w, s + EPS), t0 = Math.max(0, t - EPS), t1 = Math.min(h, t + EPS);
      const pa = o.P(o.a0 + s0 * ka, y, face(s0, t)), pb = o.P(o.a0 + s1 * ka, y, face(s1, t));
      const pc = o.P(a, o.y0 + t0, face(s, t0)), pd = o.P(a, o.y0 + t1, face(s, t1));
      let ux = pb[0] - pa[0], uy = pb[1] - pa[1], uz = pb[2] - pa[2];
      let l = Math.hypot(ux, uy, uz) || 1;
      ux /= l; uy /= l; uz /= l;
      let vx = pd[0] - pc[0], vy = pd[1] - pc[1], vz = pd[2] - pc[2];
      l = Math.hypot(vx, vy, vz) || 1;
      vx /= l; vy /= l; vz /= l;
      const f = o.flip ?? 1;
      let nx = (vy * uz - vz * uy) * f, ny = (vz * ux - vx * uz) * f, nz = (vx * uy - vy * ux) * f;
      const lean = (k) => (k ? 1.0 : 0.09);
      let lu = 0, lv = 0;
      if (i <= 1) lu -= lean(li);
      if (i >= M - 2) lu += lean(ri);
      if (j <= 1) lv -= lean(bi);
      if (j >= N - 2) lv += lean(ti);
      if (lu && lv) {
        lu *= 0.62;
        lv *= 0.62;
      }
      nx += ux * lu + vx * lv;
      ny += uy * lu + vy * lv;
      nz += uz * lu + vz * lv;
      l = Math.hypot(nx, ny, nz) || 1;
      nor[j * M + i] = [nx / l, ny / l, nz / l];
      const v = o.vert(a, y, d, edge ? o.jointAo ?? 0.36 : 1, edge ? 1 : 0);
      const p = o.P(a, y, d);
      v[0] = p[0];
      v[1] = p[1];
      v[2] = p[2];
      ver[j * M + i] = v;
    }
  }
  for (let j = 0; j + 1 < N; j++) {
    for (let i = 0; i + 1 < M; i++) {
      const A = j * M + i, B = A + 1, C = A + M + 1, D = A + M;
      // Split along the diagonal that keeps the corner cells rounded.
      if ((i === 0) === (j === 0) || (i === M - 2) === (j === N - 2)) {
        em.smoothTri(ver[A], nor[A], ver[B], nor[B], ver[C], nor[C]);
        em.smoothTri(ver[A], nor[A], ver[C], nor[C], ver[D], nor[D]);
      } else {
        em.smoothTri(ver[A], nor[A], ver[B], nor[B], ver[D], nor[D]);
        em.smoothTri(ver[B], nor[B], ver[C], nor[C], ver[D], nor[D]);
      }
    }
  }
}

/**
 * Hand-laid course heights that fill `len`: mostly 0.55 to 0.8 m, some 0.8 to 1 m, and thin
 * bonding courses of about 0.3 m, never two of those together.
 * @param {number} len metres to fill
 * @param {() => number} rnd
 * @param {number} [scale] courses get smaller up the shaft
 * @returns {number[]}
 */
export function courseHeights(len, rnd, scale = 1) {
  const out = [];
  let sum = 0;
  let thin = true;
  while (sum < len - 0.25) {
    const q = rnd();
    let h;
    if (q < 0.15 && !thin) h = 0.28 + rnd() * 0.1;
    else if (q < 0.42) h = 0.8 + rnd() * 0.2;
    else h = 0.55 + rnd() * 0.25;
    thin = h < 0.4;
    h *= thin ? 1 : scale;
    out.push(h);
    sum += h;
  }
  if (!out.length) out.push(len);
  // Scale to fit, dropping the last course if that fits better.
  if (out.length > 1 && Math.abs(sum - out[out.length - 1] - len) < Math.abs(sum - len)) sum -= out.pop();
  return out.map((h) => (h * len) / sum);
}
