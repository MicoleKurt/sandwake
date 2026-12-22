/**
 * A signed distance field of the finished head surface (millimetres, negative inside), for the
 * groom, the goggles and the baked occlusion: closest points of the surface's triangles on a
 * regular grid, exact near the skin and carried outward from there, read back with a trilinear
 * filter. Pure module.
 */
const H = 4;
const LO = [-92, -208, -124];
const N = [47, 87, 65];
const BAND = 7;

/** Closest point of triangle (a, b, c) to p into out; returns the barycentric weights in w. */
function closestOnTri(p, a, b, c, out, w) {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const abz = b[2] - a[2];
  const acx = c[0] - a[0];
  const acy = c[1] - a[1];
  const acz = c[2] - a[2];
  const apx = p[0] - a[0];
  const apy = p[1] - a[1];
  const apz = p[2] - a[2];
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  let v = 0;
  let u = 0;
  if (d1 <= 0 && d2 <= 0) {
    v = 0;
    u = 0;
  } else {
    const bpx = p[0] - b[0];
    const bpy = p[1] - b[1];
    const bpz = p[2] - b[2];
    const d3 = abx * bpx + aby * bpy + abz * bpz;
    const d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) v = 1;
    else {
      const vc = d1 * d4 - d3 * d2;
      if (vc <= 0 && d1 >= 0 && d3 <= 0) v = d1 / (d1 - d3);
      else {
        const cpx = p[0] - c[0];
        const cpy = p[1] - c[1];
        const cpz = p[2] - c[2];
        const d5 = abx * cpx + aby * cpy + abz * cpz;
        const d6 = acx * cpx + acy * cpy + acz * cpz;
        if (d6 >= 0 && d5 <= d6) u = 1;
        else {
          const vb = d5 * d2 - d1 * d6;
          if (vb <= 0 && d2 >= 0 && d6 <= 0) u = d2 / (d2 - d6);
          else {
            const va = d3 * d6 - d5 * d4;
            if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
              u = (d4 - d3) / (d4 - d3 + (d5 - d6));
              v = 1 - u;
            } else {
              const den = 1 / (va + vb + vc);
              v = vb * den;
              u = vc * den;
            }
          }
        }
      }
    }
  }
  for (let k = 0; k < 3; k++) out[k] = a[k] + (b[k] - a[k]) * v + (c[k] - a[k]) * u;
  w[0] = 1 - u - v;
  w[1] = v;
  w[2] = u;
}

/**
 * @param {Float64Array} P points, @param {Float64Array} Nr unit normals, @param {ArrayLike<number>} I triangles
 * @returns {(x: number, y: number, f: number) => number}
 */
export function buildField(P, Nr, I) {
  const [nx, ny, nz] = N;
  const total = nx * ny * nz;
  const D = new Float32Array(total).fill(1e9);
  const C = new Float32Array(total * 3);
  const S = new Int8Array(total);
  const a = [0, 0, 0];
  const b = [0, 0, 0];
  const c = [0, 0, 0];
  const p = [0, 0, 0];
  const q = [0, 0, 0];
  const w = [0, 0, 0];
  for (let t = 0; t < I.length; t += 3) {
    const ia = I[t] * 3;
    const ib = I[t + 1] * 3;
    const ic = I[t + 2] * 3;
    const lo = [0, 0, 0];
    const hi = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      a[k] = P[ia + k];
      b[k] = P[ib + k];
      c[k] = P[ic + k];
      lo[k] = Math.max(0, Math.ceil((Math.min(a[k], b[k], c[k]) - BAND - LO[k]) / H));
      hi[k] = Math.min(N[k] - 1, Math.floor((Math.max(a[k], b[k], c[k]) + BAND - LO[k]) / H));
    }
    for (let z = lo[2]; z <= hi[2]; z++) {
      p[2] = LO[2] + z * H;
      for (let y = lo[1]; y <= hi[1]; y++) {
        p[1] = LO[1] + y * H;
        for (let x = lo[0]; x <= hi[0]; x++) {
          p[0] = LO[0] + x * H;
          closestOnTri(p, a, b, c, q, w);
          const d2 = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;
          const i = (z * ny + y) * nx + x;
          if (d2 >= D[i]) continue;
          D[i] = d2;
          C[i * 3] = q[0];
          C[i * 3 + 1] = q[1];
          C[i * 3 + 2] = q[2];
          const s = (p[0] - q[0]) * (w[0] * Nr[ia] + w[1] * Nr[ib] + w[2] * Nr[ic]) + (p[1] - q[1]) * (w[0] * Nr[ia + 1] + w[1] * Nr[ib + 1] + w[2] * Nr[ic + 1]) + (p[2] - q[2]) * (w[0] * Nr[ia + 2] + w[1] * Nr[ib + 2] + w[2] * Nr[ic + 2]);
          S[i] = s < 0 ? -1 : 1;
        }
      }
    }
  }
  // Carry the closest points outward (two sweeps each way are plenty for a head).
  const step = [1, nx, nx * ny];
  const relax = (i, j) => {
    if (S[j] === 0) return;
    const x = i % nx;
    const y = Math.floor(i / nx) % ny;
    const z = Math.floor(i / (nx * ny));
    const d2 = (LO[0] + x * H - C[j * 3]) ** 2 + (LO[1] + y * H - C[j * 3 + 1]) ** 2 + (LO[2] + z * H - C[j * 3 + 2]) ** 2;
    if (d2 < D[i]) {
      D[i] = d2;
      C[i * 3] = C[j * 3];
      C[i * 3 + 1] = C[j * 3 + 1];
      C[i * 3 + 2] = C[j * 3 + 2];
      if (S[i] === 0) S[i] = S[j];
    }
  };
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < total; i++) {
      if (S[i] !== 0 && D[i] < (BAND - 3) ** 2) continue;
      for (let k = 0; k < 3; k++) if (i - step[k] >= 0) relax(i, i - step[k]);
    }
    for (let i = total - 1; i >= 0; i--) {
      if (S[i] !== 0 && D[i] < (BAND - 3) ** 2) continue;
      for (let k = 0; k < 3; k++) if (i + step[k] < total) relax(i, i + step[k]);
    }
  }
  for (let i = 0; i < total; i++) D[i] = Math.sqrt(D[i]) * (S[i] || 1);
  return (x, y, f) => {
    let gx = (x - LO[0]) / H;
    let gy = (y - LO[1]) / H;
    let gz = (f - LO[2]) / H;
    let out = 0;
    // Outside the grid: the distance to the grid's box is added.
    if (gx < 0 || gx > nx - 1.001 || gy < 0 || gy > ny - 1.001 || gz < 0 || gz > nz - 1.001) {
      const cx = Math.min(nx - 1.001, Math.max(0, gx));
      const cy = Math.min(ny - 1.001, Math.max(0, gy));
      const cz = Math.min(nz - 1.001, Math.max(0, gz));
      out = Math.hypot(gx - cx, gy - cy, gz - cz) * H;
      gx = cx;
      gy = cy;
      gz = cz;
    }
    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    const z0 = Math.floor(gz);
    const tx = gx - x0;
    const ty = gy - y0;
    const tz = gz - z0;
    const i = (z0 * ny + y0) * nx + x0;
    const j = i + nx * ny;
    const e0 = (D[i] * (1 - tx) + D[i + 1] * tx) * (1 - ty) + (D[i + nx] * (1 - tx) + D[i + nx + 1] * tx) * ty;
    const e1 = (D[j] * (1 - tx) + D[j + 1] * tx) * (1 - ty) + (D[j + nx] * (1 - tx) + D[j + nx + 1] * tx) * ty;
    return e0 * (1 - tz) + e1 * tz + out;
  };
}
