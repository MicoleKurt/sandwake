/**
 * Loose rock (docs/notes/v2-rocks.md R4), pure: convex polyhedra cut from a box by joint and
 * break planes, every arris bevelled, some of two or three hulls that share a bed. Flat faces
 * keep their own normal and a bevel turns from one face's normal to the next, so an edge is
 * an edge that still catches the light. LOD levels use the same planes:
 *   0 bevelled, subdivided and roughened; 1 bevelled; 2 the bare hull.
 * @module world/rockLook/stoneShape
 */

/** @typedef {{n: number[], d: number, bevel: boolean}} Plane */
/** @typedef {{plane: Plane, pts: number[][]}} Face */

const EPS = 1e-7;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function norm(v) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

/** Cut a convex polyhedron (closed list of faces) by a plane; the cut becomes a new face. */
function clip(faces, plane) {
  let any = false;
  for (const f of faces) for (const p of f.pts) if (dot(p, plane.n) - plane.d > EPS) any = true;
  if (!any) return faces;
  const out = [];
  const rim = [];
  for (const f of faces) {
    const pts = [];
    for (let i = 0; i < f.pts.length; i++) {
      const a = f.pts[i];
      const b = f.pts[(i + 1) % f.pts.length];
      const da = dot(a, plane.n) - plane.d;
      const db = dot(b, plane.n) - plane.d;
      if (da <= EPS) pts.push(a);
      if ((da > EPS && db < -EPS) || (da < -EPS && db > EPS)) {
        const t = da / (da - db);
        const p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
        pts.push(p);
        rim.push(p);
      } else if (Math.abs(da) <= EPS) rim.push(a);
    }
    if (pts.length >= 3) out.push({ plane: f.plane, pts });
  }
  // Order the rim around the plane's normal.
  if (rim.length >= 3) {
    const c = [0, 0, 0];
    for (const p of rim) for (let k = 0; k < 3; k++) c[k] += p[k] / rim.length;
    const n = plane.n;
    const u = norm(Math.abs(n[1]) < 0.9 ? [n[2], 0, -n[0]] : [0, -n[2], n[1]]);
    const v = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
    const ang = rim.map((p) => {
      const q = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
      return { p, a: Math.atan2(dot(q, v), dot(q, u)) };
    });
    ang.sort((a, b) => a.a - b.a);
    const pts = [];
    for (const { p } of ang) {
      const l = pts[pts.length - 1];
      if (!l || Math.hypot(p[0] - l[0], p[1] - l[1], p[2] - l[2]) > 1e-5) pts.push(p);
    }
    const f = pts[0];
    const l = pts[pts.length - 1];
    if (pts.length > 1 && Math.hypot(f[0] - l[0], f[1] - l[1], f[2] - l[2]) <= 1e-5) pts.pop();
    if (pts.length >= 3) out.push({ plane, pts });
  }
  return out;
}

/** A box of half sizes h around c, as faces wound counter-clockwise from outside. */
function box(h, c) {
  const at = (x, y, z) => [c[0] + x * h[0], c[1] + y * h[1], c[2] + z * h[2]];
  const face = (n, pts) => ({ plane: { n, d: dot(n, pts[0]), bevel: false }, pts });
  return [
    face([1, 0, 0], [at(1, -1, -1), at(1, 1, -1), at(1, 1, 1), at(1, -1, 1)]),
    face([-1, 0, 0], [at(-1, -1, 1), at(-1, 1, 1), at(-1, 1, -1), at(-1, -1, -1)]),
    face([0, 1, 0], [at(-1, 1, -1), at(-1, 1, 1), at(1, 1, 1), at(1, 1, -1)]),
    face([0, -1, 0], [at(-1, -1, 1), at(-1, -1, -1), at(1, -1, -1), at(1, -1, 1)]),
    face([0, 0, 1], [at(-1, -1, 1), at(1, -1, 1), at(1, 1, 1), at(-1, 1, 1)]),
    face([0, 0, -1], [at(1, -1, -1), at(-1, -1, -1), at(-1, 1, -1), at(1, 1, -1)]),
  ];
}

/** Add a chamfer plane along every edge of the hull. `width(i)` in hull units. */
function bevelled(faces, width) {
  const edges = new Map();
  const key = (p) => p.map((v) => Math.round(v * 2e4)).join();
  faces.forEach((f, fi) => {
    f.pts.forEach((a, i) => {
      const b = f.pts[(i + 1) % f.pts.length];
      const ka = key(a);
      const kb = key(b);
      if (ka === kb) return;
      const k = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      const e = edges.get(k);
      if (e) e.g = fi;
      else edges.set(k, { f: fi, g: -1, p: a });
    });
  });
  let out = faces;
  let i = 0;
  for (const e of edges.values()) {
    if (e.g < 0) continue;
    const n1 = faces[e.f].plane.n;
    const n2 = faces[e.g].plane.n;
    if (dot(n1, n2) > 0.93) continue;
    const n = norm([n1[0] + n2[0], n1[1] + n2[1], n1[2] + n2[2]]);
    out = clip(out, { n, d: dot(e.p, n) - width(i++) * (1 - dot(n1, n2)) * 0.5, bevel: true });
  }
  return out;
}

/**
 * Build one stone.
 * @param {{kind: 'boulder'|'block'|'slab'|'scree', rand: () => number, level: number,
 *   noise: (x: number, y: number, z: number) => number}} o noise about -1..1, the same for every level
 * @returns {{position: Float32Array, normal: Float32Array, wear: Float32Array, index: Uint32Array,
 *   height: number, halfWidth: number}} unit horizontal extent, bed at y = 0
 */
export function buildStone({ kind, rand, level, noise }) {
  const hulls = [];
  const parts = kind === 'scree' ? 1 : rand() < 0.45 ? 2 + Math.floor(rand() * 1.6) : 1;
  const tall = kind === 'slab' ? 0.2 + 0.12 * rand() : kind === 'block' ? 0.5 + 0.35 * rand() : 0.45 + 0.35 * rand();
  const len = [1, tall, 0.62 + 0.36 * rand()];
  for (let h = 0; h < parts; h++) {
    const k = h === 0 ? 1 : 0.55 + 0.3 * rand();
    // Further hulls step off the first along the bed: a split, bedded block.
    const c = h === 0 ? [0, 0, 0] : [(rand() - 0.5) * 1.1, -tall * (0.15 + 0.5 * rand()) * (kind === 'slab' ? 0.6 : 1), (rand() - 0.5) * 1.1 * len[2]];
    const half = [len[0] * k, len[1] * (h === 0 ? 1 : 0.5 + 0.4 * rand()), len[2] * k];
    let faces = box(half, c);
    // Joints: the box's own faces turned a few degrees. Breaks: planes that take off corners.
    const lean = kind === 'boulder' ? 0.7 : 0.42;
    for (let a = 0; a < 6; a++) {
      const n = [(rand() - 0.5) * lean, (rand() - 0.5) * lean, (rand() - 0.5) * lean];
      n[a % 3] = a < 3 ? 1 : -1;
      const nn = norm(n);
      const r = Math.abs(nn[0]) * half[0] + Math.abs(nn[1]) * half[1] + Math.abs(nn[2]) * half[2];
      faces = clip(faces, { n: nn, d: dot(nn, c) + r * (0.74 + 0.14 * rand()), bevel: false });
    }
    const breaks = kind === 'boulder' ? 6 + Math.floor(rand() * 4) : kind === 'slab' ? 5 : 6 + Math.floor(rand() * 4);
    for (let b = 0; b < breaks; b++) {
      const az = rand() * Math.PI * 2;
      const el = (rand() - 0.3) * (kind === 'slab' ? 0.7 : 1.7);
      const nn = norm([Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el)]);
      const r = Math.hypot(nn[0] * half[0], nn[1] * half[1], nn[2] * half[2]);
      faces = clip(faces, { n: nn, d: dot(nn, c) + r * (kind === 'boulder' ? 0.86 + 0.16 * rand() : 0.86 + 0.24 * rand()), bevel: false });
    }
    // A flat, buried bed.
    faces = clip(faces, { n: [0, -1, 0], d: tall * 0.62, bevel: false });
    const w0 = kind === 'boulder' ? 0.09 : 0.045;
    const wide = Array.from({ length: 64 }, () => w0 * (0.35 + 1.3 * rand() * rand()));
    if (level < 2) faces = bevelled(faces, (i) => wide[i % 64]);
    hulls.push(faces);
  }
  // Triangles with their corner normals.
  const pos = [];
  const nor = [];
  const wear = [];
  const idx = [];
  const seen = new Map();
  const vert = (p, n, w) => {
    const k = `${Math.round(p[0] * 2e4)},${Math.round(p[1] * 2e4)},${Math.round(p[2] * 2e4)},${Math.round(n[0] * 50)},${Math.round(n[1] * 50)},${Math.round(n[2] * 50)}`;
    let i = seen.get(k);
    if (i === undefined) {
      i = pos.length / 3;
      seen.set(k, i);
      pos.push(p[0], p[1], p[2]);
      nor.push(n[0], n[1], n[2]);
      wear.push(w);
    }
    return i;
  };
  const maxLen = 0.42;
  const mid = (a, b) => ({ p: [(a.p[0] + b.p[0]) / 2, (a.p[1] + b.p[1]) / 2, (a.p[2] + b.p[2]) / 2], n: norm([a.n[0] + b.n[0], a.n[1] + b.n[1], a.n[2] + b.n[2]]), w: a.e && b.e ? Math.min(a.w, b.w) : 0, e: a.e && b.e });
  const long = (a, b) => Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1], a.p[2] - b.p[2]) > maxLen;
  const tri = (a, b, c, depth) => {
    if (level === 0 && depth < 5) {
      // Split by edge length only, so both sides of an edge split alike (no cracks).
      const ab = long(a, b);
      const bc = long(b, c);
      const ca = long(c, a);
      const n = +ab + +bc + +ca;
      if (n === 3) {
        const x = mid(a, b);
        const y = mid(b, c);
        const z = mid(c, a);
        tri(a, x, z, depth + 1);
        tri(x, b, y, depth + 1);
        tri(z, y, c, depth + 1);
        tri(x, y, z, depth + 1);
        return;
      }
      if (n > 0) {
        // Rotate until the first edge is long, and cut it.
        if (ab) {
          const x = mid(a, b);
          tri(a, x, c, depth + 1);
          tri(x, b, c, depth + 1);
        } else if (bc) tri(b, c, a, depth);
        else tri(c, a, b, depth);
        return;
      }
    }
    const ia = vert(a.p, a.n, a.w);
    const ib = vert(b.p, b.n, b.w);
    const ic = vert(c.p, c.n, c.w);
    if (ia !== ib && ib !== ic && ic !== ia) idx.push(ia, ib, ic);
  };
  for (const faces of hulls) {
    const mains = faces.filter((f) => !f.plane.bevel).map((f) => f.plane);
    for (const f of faces) {
      const corner = (p) => {
        let n = f.plane.n;
        if (f.plane.bevel) {
          // A bevel's corner takes the normal of the face it touches.
          let best = 0.004;
          for (const m of mains) {
            const d = Math.abs(dot(p, m.n) - m.d);
            if (d < best && dot(m.n, f.plane.n) > 0.2) {
              best = d;
              n = m.n;
            }
          }
        }
        return { p, n, w: level === 0 ? 1 : 0.2, e: true };
      };
      const cs = f.pts.map(corner);
      if (cs.length === 3) tri(cs[0], cs[1], cs[2], 0);
      else {
        const c = { p: [0, 0, 0], n: f.plane.n, w: level === 0 ? 0 : 0.2, e: false };
        for (const q of f.pts) for (let k = 0; k < 3; k++) c.p[k] += q[k] / f.pts.length;
        if (level === 2) for (let i = 2; i < cs.length; i++) tri(cs[0], cs[i - 1], cs[i], 0);
        else for (let i = 0; i < cs.length; i++) tri(c, cs[i], cs[(i + 1) % cs.length], 0);
      }
    }
  }
  // Roughen (level 0): moved along the direction from the middle, by position alone, so split
  // corners stay together; the normal follows the noise.
  const nv = pos.length / 3;
  if (level === 0) {
    const amp = kind === 'boulder' ? 0.075 : 0.055;
    const f = (x, y, z) => amp * (noise(x * 2.1, y * 3.4, z * 2.1) + 0.5 * noise(x * 6 + 9, y * 9, z * 6));
    const e = 0.03;
    for (let i = 0; i < nv; i++) {
      const x = pos[i * 3];
      const y = pos[i * 3 + 1];
      const z = pos[i * 3 + 2];
      const h = f(x, y, z);
      const g = [(f(x + e, y, z) - h) / e, (f(x, y + e, z) - h) / e, (f(x, y, z + e) - h) / e];
      const n = [nor[i * 3], nor[i * 3 + 1], nor[i * 3 + 2]];
      const gn = dot(g, n);
      const r = Math.hypot(x, y, z) || 1;
      pos[i * 3] += (x / r) * h;
      pos[i * 3 + 1] += (y / r) * h;
      pos[i * 3 + 2] += (z / r) * h;
      const m = norm([n[0] - (g[0] - gn * n[0]), n[1] - (g[1] - gn * n[1]), n[2] - (g[2] - gn * n[2])]);
      nor[i * 3] = m[0];
      nor[i * 3 + 1] = m[1];
      nor[i * 3 + 2] = m[2];
    }
  }
  // Unit horizontal extent, bed at y = 0.
  let minY = Infinity;
  let maxY = -Infinity;
  const D = 32;
  const sup = new Float64Array(D).fill(-Infinity);
  for (let i = 0; i < nv; i++) {
    minY = Math.min(minY, pos[i * 3 + 1]);
    maxY = Math.max(maxY, pos[i * 3 + 1]);
    for (let k = 0; k < D; k++) sup[k] = Math.max(sup[k], pos[i * 3] * Math.cos((k / D) * Math.PI * 2) + pos[i * 3 + 2] * Math.sin((k / D) * Math.PI * 2));
  }
  let ext = 0;
  let mean = 0;
  for (let k = 0; k < D / 2; k++) {
    const w = sup[k] + sup[k + D / 2];
    ext = Math.max(ext, w);
    mean += w / D;
  }
  const s = 1 / ext;
  // Centre of the outline over the origin.
  const cx = (sup[0] - sup[D / 2]) / 2;
  const cz = (sup[D / 4] - sup[(3 * D) / 4]) / 2;
  for (let i = 0; i < nv; i++) {
    pos[i * 3] = (pos[i * 3] - cx) * s;
    pos[i * 3 + 1] = (pos[i * 3 + 1] - minY) * s;
    pos[i * 3 + 2] = (pos[i * 3 + 2] - cz) * s;
  }
  return { position: Float32Array.from(pos), normal: Float32Array.from(nor), wear: Float32Array.from(wear), index: Uint32Array.from(idx), height: (maxY - minY) * s, halfWidth: mean * s };
}
