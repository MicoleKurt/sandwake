/**
 * Catmull-Clark subdivision for the head cage (headCage.js): each step splits every polygon into
 * quads and moves the points by the smooth rule, so the old points keep their indices and every
 * level of detail is a subset of the next. solveCage() finds the control points whose limit
 * surface runs through the table's landmarks, with a little fairness so hand-typed numbers never
 * show as lumps. Pure module (plain arrays).
 */

/** Edge table of a polygon mesh: arrays a, b (points), f0, f1 (faces, -1 none), and per-face edge ids. */
export function edgesOf(faces) {
  const map = new Map();
  const a = [];
  const b = [];
  const f0 = [];
  const f1 = [];
  const fe = new Array(faces.length);
  for (let i = 0; i < faces.length; i++) {
    const f = faces[i];
    const e = new Array(f.length);
    for (let k = 0; k < f.length; k++) {
      const u = f[k];
      const v = f[(k + 1) % f.length];
      const key = u < v ? u * 1048576 + v : v * 1048576 + u;
      let id = map.get(key);
      if (id === undefined) {
        id = a.length;
        map.set(key, id);
        a.push(Math.min(u, v));
        b.push(Math.max(u, v));
        f0.push(i);
        f1.push(-1);
      } else f1[id] = i;
      e[k] = id;
    }
    fe[i] = e;
  }
  return { a, b, f0, f1, fe };
}

/**
 * One Catmull-Clark step.
 * @param {{ P: Float64Array, faces: number[][] }} m
 * @returns {{ P: Float64Array, faces: number[][], n0: number, edges: object, faceStart: number, parent: Int32Array }}
 *   points 0 .. n0 - 1 are the old points moved, then one per edge, then one per face; parent[i]
 *   is the old face of new face i.
 */
export function subdivide(m) {
  const { P, faces } = m;
  const n0 = P.length / 3;
  const E = edgesOf(faces);
  const nE = E.a.length;
  const nF = faces.length;
  const out = new Float64Array((n0 + nE + nF) * 3);
  const fs = n0 + nE;
  // Face points.
  for (let i = 0; i < nF; i++) {
    const f = faces[i];
    for (let k = 0; k < 3; k++) {
      let s = 0;
      for (let j = 0; j < f.length; j++) s += P[f[j] * 3 + k];
      out[(fs + i) * 3 + k] = s / f.length;
    }
  }
  // Edge points; and the sums the old points need.
  const val = new Uint16Array(n0);
  const Fs = new Float64Array(n0 * 3);
  const Es = new Float64Array(n0 * 3);
  const bVal = new Uint8Array(n0);
  const Bs = new Float64Array(n0 * 3);
  for (let e = 0; e < nE; e++) {
    const a = E.a[e];
    const b = E.b[e];
    const edgeBoundary = E.f1[e] < 0;
    val[a]++;
    val[b]++;
    if (edgeBoundary) {
      bVal[a]++;
      bVal[b]++;
    }
    for (let k = 0; k < 3; k++) {
      const mid = 0.5 * (P[a * 3 + k] + P[b * 3 + k]);
      Es[a * 3 + k] += mid;
      Es[b * 3 + k] += mid;
      if (edgeBoundary) {
        Bs[a * 3 + k] += P[b * 3 + k];
        Bs[b * 3 + k] += P[a * 3 + k];
        out[(n0 + e) * 3 + k] = mid;
      } else out[(n0 + e) * 3 + k] = 0.5 * mid + 0.25 * (out[(fs + E.f0[e]) * 3 + k] + out[(fs + E.f1[e]) * 3 + k]);
    }
  }
  for (let i = 0; i < nF; i++) for (const v of faces[i]) for (let k = 0; k < 3; k++) Fs[v * 3 + k] += out[(fs + i) * 3 + k];
  for (let v = 0; v < n0; v++) {
    const n = val[v];
    if (!n) continue;
    for (let k = 0; k < 3; k++) {
      const p = P[v * 3 + k];
      out[v * 3 + k] = bVal[v] ? 0.75 * p + 0.125 * Bs[v * 3 + k] : (Fs[v * 3 + k] / n + (2 * Es[v * 3 + k]) / n + (n - 3) * p) / n;
    }
  }
  const nf = [];
  const parent = [];
  for (let i = 0; i < nF; i++) {
    const f = faces[i];
    const e = E.fe[i];
    const L = f.length;
    for (let j = 0; j < L; j++) {
      nf.push([f[j], n0 + e[j], fs + i, n0 + e[(j + L - 1) % L]]);
      parent.push(i);
    }
  }
  return { P: out, faces: nf, n0, edges: E, faceStart: fs, parent: Int32Array.from(parent) };
}

/** Limit positions of a quad mesh's points (interior mask; boundary curves are cubic B-splines). */
export function limitPositions(m) {
  const { P, faces } = m;
  const n0 = P.length / 3;
  const E = edgesOf(faces);
  const out = new Float64Array(P.length);
  const val = new Uint16Array(n0);
  const b = new Uint8Array(n0);
  const Es = new Float64Array(P.length);
  const Fs = new Float64Array(P.length);
  const Bs = new Float64Array(P.length);
  for (let e = 0; e < E.a.length; e++) {
    const u = E.a[e];
    const v = E.b[e];
    val[u]++;
    val[v]++;
    const bd = E.f1[e] < 0;
    if (bd) {
      b[u] = 1;
      b[v] = 1;
    }
    for (let k = 0; k < 3; k++) {
      Es[u * 3 + k] += P[v * 3 + k];
      Es[v * 3 + k] += P[u * 3 + k];
      if (bd) {
        Bs[u * 3 + k] += P[v * 3 + k];
        Bs[v * 3 + k] += P[u * 3 + k];
      }
    }
  }
  for (const f of faces) for (let j = 0; j < 4; j++) for (let k = 0; k < 3; k++) Fs[f[j] * 3 + k] += P[f[(j + 2) % 4] * 3 + k];
  for (let v = 0; v < n0; v++) {
    const n = val[v] || 1;
    for (let k = 0; k < 3; k++) {
      const p = P[v * 3 + k];
      out[v * 3 + k] = b[v] ? (4 * p + Bs[v * 3 + k]) / 6 : (n * n * p + 4 * Es[v * 3 + k] + Fs[v * 3 + k]) / (n * (n + 5));
    }
  }
  return out;
}

/** Neighbour lists (by edge) of a polygon mesh. */
function neighbours(faces, n) {
  const E = edgesOf(faces);
  const nb = Array.from({ length: n }, () => []);
  const bd = new Uint8Array(n);
  for (let e = 0; e < E.a.length; e++) {
    nb[E.a[e]].push(E.b[e]);
    nb[E.b[e]].push(E.a[e]);
    if (E.f1[e] < 0) bd[E.a[e]] = bd[E.b[e]] = 1;
  }
  return { nb, bd };
}

/**
 * Control points whose limit surface runs near the targets.
 * @param {{ P: Float64Array, faces: number[][] }} cage targets on the surface
 * @param {(i: number) => number} hold 0..1 how firmly point i keeps its target
 */
export function solveCage(cage, hold, iters = 40) {
  const T = cage.P;
  const n = T.length / 3;
  const C = Float64Array.from(T);
  const { nb, bd } = neighbours(cage.faces, n);
  const fair = new Float64Array(T.length);
  const lap = new Float64Array(T.length);
  // Fairness: the targets themselves are eased toward a surface whose curvature changes evenly.
  const Tf = Float64Array.from(T);
  const umbrella = (S, D) => {
    for (let i = 0; i < n; i++) {
      const L = nb[i].length || 1;
      for (let k = 0; k < 3; k++) {
        let s = 0;
        for (const j of nb[i]) s += S[j * 3 + k];
        D[i * 3 + k] = bd[i] ? 0 : s / L - S[i * 3 + k];
      }
    }
  };
  for (let it = 0; it < iters; it++) {
    umbrella(Tf, lap);
    umbrella(lap, fair);
    for (let i = 0; i < n; i++) {
      const h = hold(i);
      if (h >= 1 || bd[i]) continue;
      for (let k = 0; k < 3; k++) {
        const o = i * 3 + k;
        Tf[o] += -0.25 * (1 - h) * fair[o] + 0.3 * h * (T[o] - Tf[o]);
      }
    }
  }
  for (let it = 0; it < 14; it++) {
    const s = subdivide({ P: C, faces: cage.faces });
    const L = limitPositions(s);
    for (let i = 0; i < n * 3; i++) C[i] += 0.9 * (Tf[i] - L[i]);
  }
  return C;
}
