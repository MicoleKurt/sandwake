/**
 * Constraint passes shared by the legacy world-space solver (`cloth.js` `stepCloth`) and the
 * cape's local-frame solver (`cape/sim.js`). Pure: typed arrays in, typed arrays out, no
 * allocation.
 * @module player/cape/passes
 */

/**
 * Build the link set of a rectangular grid: structural (1.0), shear (0.8), skip-one and
 * skip-two bend links, row-major (row 0 first). Pure; allocates once.
 * @param {number} cols @param {number} rows @param {Float32Array} pos rest positions
 * @param {{ bendK?: number, bend2K?: number, bendKu?: number, bend2Ku?: number }} o
 */
export function buildLinks(cols, rows, pos, o) {
  const ca = [];
  const cb = [];
  const ck = [];
  const link = (i, j, k) => {
    ca.push(i);
    cb.push(j);
    ck.push(k);
  };
  const id = (r, c) => r * cols + c;
  const bendK = o.bendK ?? 0.25;
  const bend2K = o.bend2K ?? 0;
  const bendKu = o.bendKu ?? bendK;
  const bend2Ku = o.bend2Ku ?? bend2K;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (c + 1 < cols) link(id(r, c), id(r, c + 1), 1.0);
      if (r + 1 < rows) link(id(r, c), id(r + 1, c), 1.0);
      if (r + 1 < rows && c + 1 < cols) {
        link(id(r, c), id(r + 1, c + 1), 0.8);
        link(id(r, c + 1), id(r + 1, c), 0.8);
      }
      if (c + 2 < cols) link(id(r, c), id(r, c + 2), bendKu);
      if (r + 2 < rows) link(id(r, c), id(r + 2, c), bendK);
      if (bend2Ku > 0 && c + 3 < cols) link(id(r, c), id(r, c + 3), bend2Ku);
      if (bend2K > 0 && r + 3 < rows) link(id(r, c), id(r + 3, c), bend2K);
    }
  }
  const count = ca.length;
  const rest = new Float32Array(count);
  for (let k = 0; k < count; k++) {
    const i = ca[k] * 3;
    const j = cb[k] * 3;
    rest[k] = Math.hypot(pos[j] - pos[i], pos[j + 1] - pos[i + 1], pos[j + 2] - pos[i + 2]);
  }
  return { a: Uint16Array.from(ca), b: Uint16Array.from(cb), rest, k: Float32Array.from(ck), count };
}

/**
 * One Gauss-Seidel pass over distance links. `structOnly` runs only the links of stiffness 1.
 * @param {{ pos: Float32Array, invMass: Float32Array, cons: ReturnType<typeof buildLinks> }} c
 * @param {Float32Array} [kEff] per-link stiffness to use instead of `cons.k`
 * @param {boolean} [structOnly]
 * @param {boolean} [reverse] walk the links backwards (alternate passes: corrections travel both ways)
 */
export function solveDistances(c, kEff, structOnly = false, reverse = false) {
  const { pos, invMass } = c;
  const { a, b, rest, count } = c.cons;
  const k = kEff ?? c.cons.k;
  const kk = c.cons.k;
  for (let m = 0; m < count; m++) {
    const q = reverse ? count - 1 - m : m;
    if (structOnly && kk[q] < 1) continue;
    const ia = a[q];
    const ib = b[q];
    const wi = invMass[ia];
    const wj = invMass[ib];
    const w = wi + wj;
    if (w === 0) continue;
    const i = ia * 3;
    const j = ib * 3;
    const dx = pos[j] - pos[i];
    const dy = pos[j + 1] - pos[i + 1];
    const dz = pos[j + 2] - pos[i + 2];
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d < 1e-9) continue;
    const s = ((d - rest[q]) / (d * w)) * k[q];
    pos[i] += dx * s * wi; pos[i + 1] += dy * s * wi; pos[i + 2] += dz * s * wi;
    pos[j] -= dx * s * wj; pos[j + 1] -= dy * s * wj; pos[j + 2] -= dz * s * wj;
  }
}

/** Long-range attachment: no particle further than `slack` times its rest path from its root. */
export function solveLra(c, slack) {
  const { pos } = c;
  const { root, maxLen } = c.lra;
  for (let i = 0; i < c.n; i++) {
    const r = root[i];
    if (r < 0) continue;
    const k = i * 3;
    const q = r * 3;
    const dx = pos[k] - pos[q];
    const dy = pos[k + 1] - pos[q + 1];
    const dz = pos[k + 2] - pos[q + 2];
    const lim = maxLen[i] * slack;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > lim * lim) {
      const s = lim / Math.sqrt(d2);
      pos[k] = pos[q] + dx * s; pos[k + 1] = pos[q + 1] + dy * s; pos[k + 2] = pos[q + 2] + dz * s;
    }
  }
}

/** Push particle k out along unit normal (nx,ny,nz) by `depth`, damping its tangential motion. */
export function pushOut(pos, prev, k, nx, ny, nz, depth, friction) {
  pos[k] += nx * depth; pos[k + 1] += ny * depth; pos[k + 2] += nz * depth;
  const vx = pos[k] - prev[k];
  const vy = pos[k + 1] - prev[k + 1];
  const vz = pos[k + 2] - prev[k + 2];
  const vn = vx * nx + vy * ny + vz * nz;
  const tx = (vx - vn * nx) * friction;
  const ty = (vy - vn * ny) * friction;
  const tz = (vz - vn * nz) * friction;
  const keep = vn > 0 ? vn : 0;
  prev[k] = pos[k] - (tx + nx * keep);
  prev[k + 1] = pos[k + 1] - (ty + ny * keep);
  prev[k + 2] = pos[k + 2] - (tz + nz * keep);
}

/**
 * Push out of a limb lying on the ground or saddle: a push that would drive the cloth into the
 * ground slides it out sideways instead (cloth under a kneeling shin is pressed out from under
 * it, never left inside it between the shin and the saddle).
 */
function limbPush(pos, prev, k, nx, ny, nz, depth, friction, g) {
  if (g) {
    const dn = nx * g.nx + ny * g.ny + nz * g.nz;
    if (dn < -0.2) {
      let px = nx - g.nx * dn, py = ny - g.ny * dn, pz = nz - g.nz * dn;
      const pl = Math.sqrt(px * px + py * py + pz * pz);
      if (pl > 1e-3) {
        const s = 1 / pl;
        pushOut(pos, prev, k, px * s, py * s, pz * s, depth / Math.max(pl, 0.35), friction);
        return;
      }
    }
  }
  pushOut(pos, prev, k, nx, ny, nz, depth, friction);
}

/**
 * Sphere and capsule colliders with a margin. A particle that crossed a capsule's axis in
 * one step (fast legs) is pushed out on the side it came from (its previous position).
 * @param {{ pos: Float32Array, prev: Float32Array, invMass: Float32Array, n: number }} c
 * @param {Float32Array|null} sp spheres x, y, z, r @param {number} sc count @param {number} sm mask
 * @param {Float32Array|null} cp capsules ax, ay, az, bx, by, bz, r @param {number} cc count @param {number} cm mask
 * @param {number} margin @param {number} friction
 * @param {boolean} [swept]
 * @param {Uint8Array} [sweptMask] only particles with a non-zero entry take the swept rule (the
 *   free cloth; a tethered yoke particle pulled over an arm must be let across it)
 * @param {{nx:number,ny:number,nz:number}|null} [ground] the ground or saddle plane (see limbPush)
 */
export function solveColliders(c, sp, sc, sm, cp, cc, cm0, margin, friction, swept = false, sweptMask = null, ground = null) {
  const { pos, prev, invMass } = c;
  // Per-particle capsule cull (the yoke never meets the legs), when the owner sets one.
  const pcm = c.capMask ?? null;
  for (let i = 0; i < c.n; i++) {
    if (invMass[i] === 0) continue;
    const cm = pcm ? cm0 & pcm[i] : cm0;
    const k = i * 3;
    for (let s = 0; s < sc; s++) {
      if (!(sm & (1 << s))) continue;
      const o = s * 4;
      const dx = pos[k] - sp[o];
      const dy = pos[k + 1] - sp[o + 1];
      const dz = pos[k + 2] - sp[o + 2];
      const r = sp[o + 3] + margin;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < r * r && d2 > 1e-12) {
        const d = Math.sqrt(d2);
        pushOut(pos, prev, k, dx / d, dy / d, dz / d, r - d, friction);
      }
    }
    for (let s = 0; s < cc; s++) {
      if (!(cm & (1 << s))) continue;
      const o = s * 7;
      const mx = pos[k] - (cp[o] + cp[o + 3]) * 0.5;
      const my = pos[k + 1] - (cp[o + 1] + cp[o + 4]) * 0.5;
      const mz = pos[k + 2] - (cp[o + 2] + cp[o + 5]) * 0.5;
      const hx = cp[o + 3] - cp[o];
      const hy = cp[o + 4] - cp[o + 1];
      const hz = cp[o + 5] - cp[o + 2];
      const br = 0.5 * Math.sqrt(hx * hx + hy * hy + hz * hz) + cp[o + 6] + margin;
      if (mx * mx + my * my + mz * mz > br * br) continue;
      const ax = cp[o], ay = cp[o + 1], az = cp[o + 2];
      const bl = hx * hx + hy * hy + hz * hz;
      let t = bl > 0 ? ((pos[k] - ax) * hx + (pos[k + 1] - ay) * hy + (pos[k + 2] - az) * hz) / bl : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const qx = ax + hx * t;
      const qy = ay + hy * t;
      const qz = az + hz * t;
      let dx = pos[k] - qx;
      let dy = pos[k + 1] - qy;
      let dz = pos[k + 2] - qz;
      const r = cp[o + 6] + margin;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < r * r && d2 > 1e-12) {
        let d = Math.sqrt(d2);
        if (swept && (!sweptMask || sweptMask[i])) {
          // Came from the other side of the axis: leave on the side it came from.
          const px = prev[k] - qx;
          const py = prev[k + 1] - qy;
          const pz = prev[k + 2] - qz;
          const pd = Math.sqrt(px * px + py * py + pz * pz);
          if (pd > r && px * dx + py * dy + pz * dz < 0) {
            dx = px; dy = py; dz = pz;
            d = pd;
            // Position on the far side: put it back on the near surface.
            pos[k] = qx; pos[k + 1] = qy; pos[k + 2] = qz;
            limbPush(pos, prev, k, dx / d, dy / d, dz / d, r, friction, ground);
            continue;
          }
        }
        limbPush(pos, prev, k, dx / d, dy / d, dz / d, r - d, friction, ground);
      }
    }
  }
}

/**
 * Keep free particles in a wedge round a vertical axis (see cloth.js `solveSector`).
 * @param {{ pos: Float32Array, prev: Float32Array, invMass: Float32Array, n: number }} c
 * @param {{x: number, z: number, fx: number, fz: number, lo: number, hi?: number}} sec
 * @param {Uint8Array} [mask] only particles with a non-zero mask entry
 */
export function solveSector(c, sec, mask) {
  const { pos, prev, invMass } = c;
  const rx = -sec.fz;
  const rz = sec.fx;
  const cl = Math.cos(sec.lo);
  const sl = Math.sin(sec.lo);
  const hi = sec.hi ?? Math.PI;
  const ch = Math.cos(hi);
  const shi = Math.sin(hi);
  for (let i = 0; i < c.n; i++) {
    if (invMass[i] === 0 || (mask && !mask[i])) continue;
    const k = i * 3;
    const dx = pos[k] - sec.x;
    const dz = pos[k + 2] - sec.z;
    const f = dx * sec.fx + dz * sec.fz;
    const r = dx * rx + dz * rz;
    const rad = Math.sqrt(f * f + r * r);
    if (rad < 1e-6) continue;
    const front = f > rad * cl;
    if (front || f < rad * ch) {
      const sgn = r >= 0 ? 1 : -1;
      const nf = rad * (front ? cl : ch);
      const nr = rad * (front ? sl : shi) * sgn;
      const nx = sec.x + sec.fx * nf + rx * nr;
      const nz = sec.z + sec.fz * nf + rz * nr;
      prev[k] += nx - pos[k];
      prev[k + 2] += nz - pos[k + 2];
      pos[k] = nx;
      pos[k + 2] = nz;
    }
  }
}

/** Ground or saddle plane: keep `clearance` above it, with friction. */
export function solveGround(c, g, clearance, friction) {
  if (!g) return;
  const { pos, prev, invMass } = c;
  for (let i = 0; i < c.n; i++) {
    if (invMass[i] === 0) continue;
    const k = i * 3;
    const h = (pos[k] - g.x) * g.nx + (pos[k + 1] - g.y) * g.ny + (pos[k + 2] - g.z) * g.nz;
    if (h < clearance) pushOut(pos, prev, k, g.nx, g.ny, g.nz, clearance - h, friction);
  }
}

/**
 * Link-midpoint collision against capsules (thin limbs): a structural link whose midpoint lies
 * inside a capsule moves both ends out, so the cloth between two particles cannot pass through
 * an arm or a shin lying across it (the particles are 5 to 8 cm apart, the limbs 11 to 13 cm
 * across). Structural links only (stiffness 1).
 * @param {{ pos: Float32Array, prev: Float32Array, invMass: Float32Array, cols?: number, rows?: number, cons: { a: Uint16Array, b: Uint16Array, k: Float32Array, count: number } }} c
 * @param {Float32Array} cp capsules @param {number} cc count @param {number} cm mask
 * @param {number} margin @param {number} friction
 * @param {{nx:number,ny:number,nz:number}|null} [ground]
 * @param {Uint8Array|null} [free] particles the pass may move (the free cloth)
 */
export function solveEdgeCapsules(c, cp, cc, cm, margin, friction, ground = null, free = null) {
  const { pos, prev } = c;
  // Only the free cloth moves here (a tethered yoke particle follows its target, which is
  // already lifted over the limbs): the rest count as pinned.
  const im = c.invMass;
  const invMass = free ? c.edgeMass ?? (c.edgeMass = new Float32Array(im.length)) : im;
  if (free) for (let i = 0; i < im.length; i++) invMass[i] = free[i] ? im[i] : 0;
  const { a, b, k, count } = c.cons;
  for (let s = 0; s < cc; s++) {
    if (!(cm & (1 << s))) continue;
    const o = s * 7;
    const ax = cp[o], ay = cp[o + 1], az = cp[o + 2];
    const hx = cp[o + 3] - ax, hy = cp[o + 4] - ay, hz = cp[o + 5] - az;
    const bl = hx * hx + hy * hy + hz * hz;
    if (cp[o + 6] > 0.09) continue;
    const r = cp[o + 6] + margin;
    const mx0 = ax + hx * 0.5, my0 = ay + hy * 0.5, mz0 = az + hz * 0.5;
    const br = 0.5 * Math.sqrt(bl) + r;
    const br2 = br * br;
    for (let q = 0; q < count; q++) {
      if (k[q] < 1) continue;
      const ia = a[q], ib = b[q];
      const wa = invMass[ia], wb = invMass[ib];
      if (wa + wb === 0) continue;
      const i = ia * 3, j = ib * 3;
      const px = (pos[i] + pos[j]) * 0.5, py = (pos[i + 1] + pos[j + 1]) * 0.5, pz = (pos[i + 2] + pos[j + 2]) * 0.5;
      const ex = px - mx0, ey = py - my0, ez = pz - mz0;
      if (ex * ex + ey * ey + ez * ez > br2) continue;
      let t = bl > 0 ? ((px - ax) * hx + (py - ay) * hy + (pz - az) * hz) / bl : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const dx = px - ax - hx * t, dy = py - ay - hy * t, dz = pz - az - hz * t;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= r * r || d2 < 1e-12) continue;
      const d = Math.sqrt(d2);
      const nx = dx / d, ny = dy / d, nz = dz / d;
      const depth = r - d;
      // Both ends move by the depth (the midpoint moves by it); a pinned end leaves it all to the other.
      const da = wb > 0 ? depth : 2 * depth;
      const db = wa > 0 ? depth : 2 * depth;
      if (wa > 0) limbPush(pos, prev, i, nx, ny, nz, da, friction, ground);
      if (wb > 0) limbPush(pos, prev, j, nx, ny, nz, db, friction, ground);
    }
    // Cell centres too: a limb can come up between four particles without touching a link.
    const cols = c.cols;
    const rows = c.rows;
    // Limbs only: round the torso a cell centre sits inside the hull by the chord sag.
    if (!cols || !rows || cp[o + 6] > 0.09) continue;
    for (let row = 0; row < rows - 1; row++) {
      for (let q = 0; q < cols - 1; q++) {
        const i0 = row * cols + q;
        const i1 = i0 + 1, i2 = i0 + cols, i3 = i2 + 1;
        const nf = (invMass[i0] > 0) + (invMass[i1] > 0) + (invMass[i2] > 0) + (invMass[i3] > 0);
        if (nf === 0) continue;
        const A = i0 * 3, B = i1 * 3, C = i2 * 3, D = i3 * 3;
        const px = (pos[A] + pos[B] + pos[C] + pos[D]) * 0.25;
        const py = (pos[A + 1] + pos[B + 1] + pos[C + 1] + pos[D + 1]) * 0.25;
        const pz = (pos[A + 2] + pos[B + 2] + pos[C + 2] + pos[D + 2]) * 0.25;
        const ex = px - mx0, ey = py - my0, ez = pz - mz0;
        if (ex * ex + ey * ey + ez * ez > br2) continue;
        let t = bl > 0 ? ((px - ax) * hx + (py - ay) * hy + (pz - az) * hz) / bl : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const dx = px - ax - hx * t, dy = py - ay - hy * t, dz = pz - az - hz * t;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= r * r || d2 < 1e-12) continue;
        const d = Math.sqrt(d2);
        const depth = ((r - d) * Math.min(2, 4 / nf));
        const nx = dx / d, ny = dy / d, nz = dz / d;
        if (invMass[i0] > 0) limbPush(pos, prev, A, nx, ny, nz, depth, friction, ground);
        if (invMass[i1] > 0) limbPush(pos, prev, B, nx, ny, nz, depth, friction, ground);
        if (invMass[i2] > 0) limbPush(pos, prev, C, nx, ny, nz, depth, friction, ground);
        if (invMass[i3] > 0) limbPush(pos, prev, D, nx, ny, nz, depth, friction, ground);
      }
    }
  }
}
