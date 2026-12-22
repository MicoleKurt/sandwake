/**
 * The cape's render surface (docs/notes/v2-cape.md 5.3 and 5.4): a bicubic Catmull-Rom
 * upsample of the simulated grid with reflected ghost borders (edges keep their slope, no
 * flat end tangents), analytic normals from the basis derivatives (C1 across cells, correct
 * on the border), checker diagonals, metric UVs and a smooth thickness field. No three.js:
 * typed arrays only, nothing allocated per frame.
 * @module player/cape/surface
 */

/** Catmull-Rom basis (w) and its derivative (d) at t, 4 taps each. */
export function catmullBasis(t, w, d, o = 0) {
  const t2 = t * t;
  const t3 = t2 * t;
  w[o] = 0.5 * (-t3 + 2 * t2 - t);
  w[o + 1] = 0.5 * (3 * t3 - 5 * t2 + 2);
  w[o + 2] = 0.5 * (-3 * t3 + 4 * t2 + t);
  w[o + 3] = 0.5 * (t3 - t2);
  d[o] = 0.5 * (-3 * t2 + 4 * t - 1);
  d[o + 1] = 0.5 * (9 * t2 - 10 * t);
  d[o + 2] = 0.5 * (-9 * t2 + 8 * t + 1);
  d[o + 3] = 0.5 * (3 * t2 - 2 * t);
}

function taps(n, out) {
  const base = new Int32Array(out);
  const w = new Float32Array(out * 4);
  const d = new Float32Array(out * 4);
  for (let s = 0; s < out; s++) {
    const x = (s / (out - 1)) * (n - 1);
    const i = Math.min(n - 2, Math.floor(x));
    base[s] = i;
    catmullBasis(x - i, w, d, s * 4);
  }
  return { base, w, d };
}

/**
 * Index for a render grid of upCols x upRows drawn every `step` vertices, outer layer and,
 * with `inner`, the inner layer (offset `ns`, reversed winding) and the edge strips joining
 * them along the left, right and bottom borders. Checker diagonals.
 */
export function buildIndex(upCols, upRows, step, inner) {
  const ns = upCols * upRows;
  const idx = [];
  const cellsR = (upRows - 1) / step;
  const cellsC = (upCols - 1) / step;
  for (let r = 0; r < cellsR; r++) {
    for (let q = 0; q < cellsC; q++) {
      const a = r * step * upCols + q * step;
      const b = a + step;
      const d = a + step * upCols;
      const e = d + step;
      const flip = (r + q) & 1;
      // Outer layer wound counter-clockwise seen from outside (its face normal points away from
      // the body), the inner layer the other way.
      if (flip) idx.push(a, e, d, a, b, e);
      else idx.push(a, b, d, b, e, d);
      if (inner) {
        if (flip) idx.push(a + ns, d + ns, e + ns, a + ns, e + ns, b + ns);
        else idx.push(a + ns, d + ns, b + ns, b + ns, d + ns, e + ns);
      }
    }
  }
  if (inner) {
    const strip = (a, b) => idx.push(a, a + ns, b, b, a + ns, b + ns);
    for (let r = 0; r < cellsR; r++) {
      const r0 = r * step;
      const r1 = r0 + step;
      strip(r1 * upCols, r0 * upCols);
      strip(r0 * upCols + upCols - 1, r1 * upCols + upCols - 1);
    }
    const last = (upRows - 1) * upCols;
    // Wound so the hem rim faces down and out (front-sided material, hook H2).
    for (let q = 0; q < cellsC; q++) strip(last + q * step + step, last + q * step);
  }
  return ns * (inner ? 2 : 1) > 65535 ? Uint32Array.from(idx) : Uint16Array.from(idx);
}

/**
 * Build the surface sampler for a cols x rows simulated grid upsampled `sub` times per cell.
 * @param {number} cols @param {number} rows @param {number} sub
 */
export function createSurface(cols, rows, sub) {
  const upCols = (cols - 1) * sub + 1;
  const upRows = (rows - 1) * sub + 1;
  return {
    cols,
    rows,
    sub,
    upCols,
    upRows,
    ns: upCols * upRows,
    pad: new Float32Array((cols + 2) * (rows + 2) * 3),
    colT: taps(cols, upCols),
    rowT: taps(rows, upRows),
  };
}

/** Copy the simulated grid into the padded grid and add reflected ghost rows and columns. */
export function fillPadded(S, src) {
  const { cols, rows, pad } = S;
  const W = cols + 2;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const o = ((r + 1) * W + c + 1) * 3;
      const i = (r * cols + c) * 3;
      pad[o] = src[i]; pad[o + 1] = src[i + 1]; pad[o + 2] = src[i + 2];
    }
  }
  for (let c = 1; c <= cols; c++) {
    for (let k = 0; k < 3; k++) {
      pad[c * 3 + k] = 2 * pad[(W + c) * 3 + k] - pad[(2 * W + c) * 3 + k];
      pad[((rows + 1) * W + c) * 3 + k] = 2 * pad[(rows * W + c) * 3 + k] - pad[((rows - 1) * W + c) * 3 + k];
    }
  }
  for (let r = 0; r < rows + 2; r++) {
    for (let k = 0; k < 3; k++) {
      pad[(r * W) * 3 + k] = 2 * pad[(r * W + 1) * 3 + k] - pad[(r * W + 2) * 3 + k];
      pad[(r * W + cols + 1) * 3 + k] = 2 * pad[(r * W + cols) * 3 + k] - pad[(r * W + cols - 1) * 3 + k];
    }
  }
}

/**
* Evaluate positions and analytic unit normals (dP/du x dP/dv: the outward side of the
 * cloak) on every `step`-th render vertex. Call `fillPadded` first.
 * @param {ReturnType<typeof createSurface>} S
 * @param {Float32Array} out @param {Float32Array|null} nrm (null: positions only) @param {number} [step]
 */
export function evalSurface(S, out, nrm, step = 1) {
  const { upCols, upRows, pad, colT, rowT, cols } = S;
  const W = cols + 2;
  for (let r = 0; r < upRows; r += step) {
    const rb = rowT.base[r];
    for (let q = 0; q < upCols; q += step) {
      const cb = colT.base[q];
      let x = 0, y = 0, z = 0, ux = 0, uy = 0, uz = 0, vx = 0, vy = 0, vz = 0;
      if (!nrm) {
        // Positions only (the caller computes the shading normals itself).
        for (let i = 0; i < 4; i++) {
          const wr = rowT.w[r * 4 + i];
          const rowO = (rb + i) * W + cb;
          for (let j = 0; j < 4; j++) {
            const w = wr * colT.w[q * 4 + j];
            const k = (rowO + j) * 3;
            x += pad[k] * w; y += pad[k + 1] * w; z += pad[k + 2] * w;
          }
        }
        const o = (r * upCols + q) * 3;
        out[o] = x; out[o + 1] = y; out[o + 2] = z;
        continue;
      }
      for (let i = 0; i < 4; i++) {
        const wr = rowT.w[r * 4 + i];
        const dr = rowT.d[r * 4 + i];
        const rowO = (rb + i) * W + cb;
        for (let j = 0; j < 4; j++) {
          const wc = colT.w[q * 4 + j];
          const dc = colT.d[q * 4 + j];
          const k = (rowO + j) * 3;
          const px = pad[k], py = pad[k + 1], pz = pad[k + 2];
          const w = wr * wc;
          x += px * w; y += py * w; z += pz * w;
          const wu = wr * dc;
          ux += px * wu; uy += py * wu; uz += pz * wu;
          const wv = dr * wc;
          vx += px * wv; vy += py * wv; vz += pz * wv;
        }
      }
      const o = (r * upCols + q) * 3;
      out[o] = x; out[o + 1] = y; out[o + 2] = z;
      if (!nrm) continue;
      // dP/du x dP/dv: columns run round the body from the right front edge to the left, rows
      // down, so this points away from the body (the outside of the cloak).
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      nrm[o] = nx / l; nrm[o + 1] = ny / l; nrm[o + 2] = nz / l;
    }
  }
}

/**
 * Metric UVs from a rest surface: u is the arc length along the row from the centre column,
 * v the arc length down each column from the top, metres. The weave keeps one thread pitch
 * from yoke to hem and never swims (it is fixed to the cloth).
 * @param {Float32Array} out rest positions of the render grid @param {number} upCols @param {number} upRows
 * @param {Float32Array} uv written, 2 per vertex
 */
export function metricUVs(out, upCols, upRows, uv) {
  const mid = upCols >> 1;
  for (let r = 0; r < upRows; r++) {
    const row = r * upCols;
    uv[(row + mid) * 2] = 0;
    for (let q = mid + 1; q < upCols; q++) uv[(row + q) * 2] = uv[(row + q - 1) * 2] + dist(out, row + q, row + q - 1);
    for (let q = mid - 1; q >= 0; q--) uv[(row + q) * 2] = uv[(row + q + 1) * 2] - dist(out, row + q, row + q + 1);
  }
  for (let q = 0; q < upCols; q++) {
    uv[q * 2 + 1] = 0;
    for (let r = 1; r < upRows; r++) uv[(r * upCols + q) * 2 + 1] = uv[((r - 1) * upCols + q) * 2 + 1] + dist(out, r * upCols + q, (r - 1) * upCols + q);
  }
}

function dist(p, i, j) {
  return Math.hypot(p[i * 3] - p[j * 3], p[i * 3 + 1] - p[j * 3 + 1], p[i * 3 + 2] - p[j * 3 + 2]);
}

/**
 * Smooth cloth thickness per render vertex: `t0` in the body, rising by a smoothstep over
 * `band` metres to `t1` at the hem and the free side edges (a turned, doubled hem).
 * @param {Float32Array} uv metric UVs @param {number} upCols @param {number} upRows
 */
export function shellThickness(uv, upCols, upRows, t0, t1, band = 0.03) {
  const t = new Float32Array(upCols * upRows);
  for (let r = 0; r < upRows; r++) {
    const row = r * upCols;
    const u0 = uv[row * 2];
    const u1 = uv[(row + upCols - 1) * 2];
    for (let q = 0; q < upCols; q++) {
      const i = row + q;
      const vEnd = uv[((upRows - 1) * upCols + q) * 2 + 1];
      const dEdge = Math.min(uv[i * 2] - u0, u1 - uv[i * 2], vEnd - uv[i * 2 + 1]);
      const s = Math.min(1, Math.max(0, 1 - dEdge / band));
      t[i] = t0 + (t1 - t0) * s * s * (3 - 2 * s);
    }
  }
  return t;
}
