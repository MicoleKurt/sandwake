/**
 * The Caller's head mesh (docs/notes/v2-face.md, Round 7): the levels of detail cut from one
 * smoothed control cage (headSurface.js). Edge loops run round the eyes, the mouth and the nose,
 * and those features are drawn one subdivision step finer than the rest of each level; every
 * level's points are a subset of the finest, so the silhouette, the lids and the lips never pop.
 * Three rim rings give the lids their thickness; two ears are added as their own sheets.
 *
 * Pure module (typed arrays in, typed arrays out; no three.js), so it runs in the bake worker
 * and in Vitest. Every length is in millimetres in the head frame H (see headSdf.js).
 */
import { browLineY, browHalf, BROW_X } from './headBrow.js';
import { headSdf } from './headSdf.js';
import { headSurface, SHELL } from './headSurface.js';
import { alphaAt } from './headCage.js';
import { EYE, lidAngles, lidDir, marginBeta, marginRadius } from './headLids.js';

/** Levels of detail: subdivision steps of the plain skin and of the features, and the ears. */
export const LEVELS = [
  { base: 2, feature: 3, earSectors: 48, earRings: 14 },
  { base: 1, feature: 2, earSectors: 24, earRings: 7 },
  { base: 0, feature: 1, earSectors: 12, earRings: 3 },
  { base: 0, feature: 0, earSectors: 0, earRings: 0 },
];

/** UV islands (u0, v0, u1, v1) of the shared skin atlas. */
export const ISLANDS = {
  shell: SHELL,
  eye: { 1: [0.81, 0.14, 0.99, 0.24], [-1]: [0.81, 0.02, 0.99, 0.12] },
  earLat: { 1: [0.812, 0.7, 0.988, 0.99], [-1]: [0.812, 0.4, 0.988, 0.69] },
  earMed: { 1: [0.812, 0.26, 0.892, 0.39], [-1]: [0.908, 0.26, 0.988, 0.39] },
};

/** Region codes carried per vertex (texture bake and tests). */
export const REGION = { skin: 0, lid: 1, wet: 2, ear: 3, eyeCap: 4, nostril: 5 };

const smooth = (t) => t * t * (3 - 2 * t);

/** Growable vertex store. */
function store() {
  return { p: [], n: [], uv: [], region: [], idx: [], lid: [], thin: [], curv: [] };
}
function pushV(S, x, y, f, nx, ny, nf, u, v, region, curv = 0.4) {
  S.p.push(x, y, f);
  S.n.push(nx, ny, nf);
  S.uv.push(u, v);
  S.region.push(region);
  S.lid.push(0, 0);
  S.thin.push(0);
  S.curv.push(curv);
  return S.region.length - 1;
}

/**
 * Build one level of the head (shell with eye holes and lid rims, or closed painted eyes on the
 * far levels; ears).
 * @param {number} level 0..3
 * @param {{ cheap?: boolean }} [opts] cheap: no occlusion (the placeholder)
 * @returns {{ position: Float32Array, normal: Float32Array, uv: Float32Array, region: Uint8Array,
 *   lid: Float32Array, thin: Float32Array, ao: Float32Array, curv: Float32Array, index: Uint32Array, info: object }}
 */
export function buildHead(level = 0, opts = {}) {
  const L = LEVELS[level];
  const G = headSurface();
  const S = store();
  // Level 2 draws the chin finer as well (its outline was cut off in facets).
  const feature = level === 2 ? G.feature.map((v, i) => v | G.chin[i]) : G.feature;
  const { P, N, uv, curv, roots, meshes, inside, margin } = G;
  const vid = new Map();
  const vert = (i) => {
    let id = vid.get(i);
    if (id !== undefined) return id;
    id = pushV(S, P[i * 3], P[i * 3 + 1], P[i * 3 + 2], N[i * 3], N[i * 3 + 1], N[i * 3 + 2], uv[i * 2], uv[i * 2 + 1], inside[i] ? REGION.nostril : REGION.skin, curv[i]);
    if (P[i * 3 + 2] > 50 && Math.abs(P[i * 3 + 1]) < 30) lidWeight(S, id, P[i * 3] >= 0 ? 1 : -1, 0);
    vid.set(i, id);
    return id;
  };
  // Near the axis behind the head (deep in the hair) the azimuthal atlas folds.
  const pole = (i) => P[i * 3 + 2] < -75 && Math.hypot(P[i * 3], P[i * 3 + 1] + 16) < 1.4 * (-62 - P[i * 3 + 2]);
  const d2 = (i, j) => (P[i * 3] - P[j * 3]) ** 2 + (P[i * 3 + 1] - P[j * 3 + 1]) ** 2 + (P[i * 3 + 2] - P[j * 3 + 2]) ** 2;
  const seam = [];
  const tri = (a, b, c) => {
    // Round the back pole the atlas folds: those few triangles take one texel.
    if (!pole(a) && !pole(b) && !pole(c)) S.idx.push(vert(a), vert(b), vert(c));
    else seam.push(a, b, c);
  };
  const quad = (a, b, c, d) => {
    if (d2(a, c) <= d2(b, d)) {
      tri(a, b, c);
      tri(a, c, d);
    } else {
      tri(a, b, d);
      tri(b, c, d);
    }
  };
  // Features at their finer step.
  const fine = L.feature > L.base;
  if (fine) {
    const mf = meshes[L.feature];
    const rf = roots[L.feature];
    mf.faces.forEach((f, i) => {
      if (feature[rf[i]]) quad(f[0], f[1], f[2], f[3]);
    });
  }
  // The rest; where it meets a finer feature its edge takes the feature's midpoint.
  const mb = meshes[L.base];
  const rb = roots[L.base];
  mb.faces.forEach((f, i) => {
    if (fine && feature[rb[i]]) return;
    const ring = [];
    let mids = 0;
    for (let k = 0; k < f.length; k++) {
      ring.push(f[k]);
      if (!fine) continue;
      const e = mb.edges.fe[i][k];
      const j = mb.edges.f0[e] === i ? mb.edges.f1[e] : mb.edges.f0[e];
      if (j >= 0 && feature[rb[j]]) {
        ring.push(mb.n + e);
        mids++;
      }
    }
    if (ring.length === 4) quad(...ring);
    else {
      // Fan from a corner (never from a midpoint: that would leave a flat triangle).
      let s = 0;
      if (mids) while (ring[s] >= mb.n || ring[(s + 1) % ring.length] >= mb.n || ring[(s + ring.length - 1) % ring.length] >= mb.n) if (++s >= ring.length) break;
      if (s >= ring.length) {
        // Midpoints all round: a centre point would be needed; the face point of the next step is one.
        const c = mb.n + mb.edges.a.length + i;
        for (let k = 0; k < ring.length; k++) tri(ring[k], ring[(k + 1) % ring.length], c);
      } else for (let k = 1; k < ring.length - 1; k++) tri(ring[s], ring[(s + k) % ring.length], ring[(s + k + 1) % ring.length]);
    }
  });
  if (seam.length) {
    const [u, v] = [uv[seam[0] * 2], uv[seam[0] * 2 + 1]];
    const dup = new Map();
    for (const i of seam) {
      if (!dup.has(i)) dup.set(i, pushV(S, P[i * 3], P[i * 3 + 1], P[i * 3 + 2], N[i * 3], N[i * 3 + 1], N[i * 3 + 2], u, v, REGION.skin, curv[i]));
      S.idx.push(dup.get(i));
    }
  }
  const shellVerts = S.region.length;

  // Eye openings: rims on the close levels, painted closed eyes on the far ones.
  const patchInfo = [];
  for (const s of [1, -1]) {
    const nV = level <= 1 || fine ? (L.feature < 3 ? meshes[L.feature].P.length : P.length) / 3 : meshes[0].P.length / 3;
    const loop = [...margin].filter(([i, m]) => i < nV && m.s === s).map(([i, m]) => ({ i, id: vert(i), t: m.t, up: m.up, a: alphaAt(m.t) }));
    const up = loop.filter((l) => l.up >= 0).sort((a, b) => a.t - b.t);
    const lo = loop.filter((l) => l.up < 0).sort((a, b) => b.t - a.t);
    if (level <= 1) {
      const ring = [...up, ...lo];
      for (const l of ring) {
        S.lid[l.id * 2] = l.up;
        S.lid[l.id * 2 + 1] = Math.max(0, marginBeta(s, l.a, true) - marginBeta(s, l.a, false));
      }
      patchInfo.push(buildRim(S, s, ring));
    } else buildCap(S, s, up, lo);
  }
  const rimEnd = S.region.length;

  // Ears.
  if (L.earSectors > 0) for (const s of [1, -1]) buildEar(S, s, L.earSectors, L.earRings);

  // Occlusion from the field (the ears get theirs from their own shape).
  const n = S.region.length;
  const ao = new Float32Array(n).fill(1);
  if (!opts.cheap) {
    for (let i = 0; i < n; i++) {
      if (S.region[i] === REGION.ear) {
        ao[i] = S.earAO.get(i) ?? 1;
        S.curv[i] = 0.6;
        continue;
      }
      const x = S.p[i * 3];
      const y = S.p[i * 3 + 1];
      const f = S.p[i * 3 + 2];
      if (S.region[i] === REGION.nostril) {
        // The lining darkens gradually from the rim inward.
        // (Round 9: from the rim's own slope, which climbs outward; by height alone its outer edge was black.)
        ao[i] = 0.2 + 0.2 * Math.exp(-Math.max(0, y + 44.4 - 0.28 * Math.abs(x)) / 1.5);
        continue;
      }
      ao[i] = fieldAO(x, y, f, S.n[i * 3], S.n[i * 3 + 1], S.n[i * 3 + 2]);
      // (Round 8: the wet edge catches the light; in full occlusion it drew a black line round the white.)
      if (S.region[i] === REGION.wet) ao[i] = Math.max(ao[i], S.lid[i * 2] > 0 ? 0.6 : 0.9);
      else if (S.region[i] === REGION.eyeCap) ao[i] = Math.max(ao[i], 0.7);
      // The face is shaped by its form and the light: occlusion only deepens it.
      else if (Math.abs(x) < 56 && y < 30 && y > -86 && f > 60) ao[i] = Math.max(ao[i], y > -20 ? 0.74 : 0.64);
      // Under the jaw: the underside reads as one shaded plane in every view.
      // (Round 9: it comes and goes over centimetres; its hard ends drew a strap along the jaw.)
      if (S.n[i * 3 + 1] < -0.3 && f > 6) {
        const u = smooth(Math.min(1, (-0.3 - S.n[i * 3 + 1]) / 0.6)) * smooth(Math.min(1, Math.max(0, (-88 - y) / 14))) * smooth(Math.min(1, Math.max(0, (y + 132) / 14))) * smooth(Math.min(1, (f - 6) / 34));
        ao[i] = Math.min(ao[i], 1 - 0.32 * u);
      }
    }
  }
  return {
    position: Float32Array.from(S.p),
    normal: Float32Array.from(S.n),
    uv: Float32Array.from(S.uv),
    region: Uint8Array.from(S.region),
    lid: Float32Array.from(S.lid),
    thin: Float32Array.from(S.thin),
    ao,
    curv: Float32Array.from(S.curv),
    index: Uint32Array.from(S.idx),
    info: { level, shellVerts, rimEnd, seamTris: seam.length / 3, patches: patchInfo },
  };
}

/** Ambient occlusion from five taps along the normal (3 to 32 mm). */
const TAPS = [3, 6, 11, 19, 32];
export function fieldAO(x, y, f, nx, ny, nf) {
  let occ = 0;
  let wsum = 0;
  const d0 = headSdf(x, y, f);
  for (let i = 0; i < TAPS.length; i++) {
    const t = TAPS[i];
    const d = headSdf(x + nx * t, y + ny * t, f + nf * t) - d0;
    const w = 1 / (1 + i * 0.6);
    occ += (w * Math.max(0, t - d)) / t;
    wsum += w;
  }
  return Math.max(0.35, Math.min(1, 1 - 0.95 * (occ / wsum)));
}

// --- Lid motion weights (spec 3: blink and squint in the vertex shader) -------------------------
const laW = [0, 0, 0];
/**
 * 0 on the brow and just under it, 1 from 2.5 mm below: the lid does not draw the brow down with it
 * (its painted hairs ran to the lid in brown streaks in a blink).
 */
function underBrow(x, y) {
  const ax = Math.min(BROW_X[1], Math.max(BROW_X[0], Math.abs(x)));
  const s = x >= 0 ? 1 : -1;
  return smooth(Math.min(1, Math.max(0, (browLineY(ax, s) - browHalf(ax, s) - y - 0.7) / 1.8)));
}
/**
 * Per-vertex lid motion: lid[2i] is the signed weight (+ upper lid, - lower lid, 0 fixed) and
 * lid[2i + 1] the fissure height (upper minus lower margin, radians) at the vertex's alpha.
 * side: +1 / -1 forces upper / lower (margin and rim), 0 decides by position.
 */
function lidWeight(S, id, s, side) {
  lidAngles(s, S.p[id * 3], S.p[id * 3 + 1], S.p[id * 3 + 2], laW);
  const a = Math.min(EYE.alphaL, Math.max(EYE.alphaM, laW[0]));
  const up = marginBeta(s, a, true);
  const lo = marginBeta(s, a, false);
  const span = Math.max(0, up - lo);
  let w = 0;
  if (side > 0) w = 1;
  else if (side < 0) w = -1;
  else if (laW[0] > EYE.alphaM - 0.15 && laW[0] < EYE.alphaL + 0.15 && laW[2] < 24) {
    // Fade toward and past the corners.
    const ca = Math.min(laW[0] - (EYE.alphaM - 0.15), EYE.alphaL + 0.15 - laW[0]);
    // And away from the eye: the side of the nose, farther out on the same meridian, stays where it is.
    let cf = smooth(Math.min(1, ca / 0.3)) * (1 - smooth(Math.min(1, Math.max(0, (laW[2] - 17.5) / 4.5))));
    // Above the margin the fold eases into both corners (the opening's height jumps up beside them, and
    // the skin over it sheared along a hard upright line).
    const t = (a - EYE.alphaM) / (EYE.alphaL - EYE.alphaM);
    cf *= 1 + (smooth(Math.min(1, Math.min(t, 1 - t) / 0.3)) - 1) * smooth(Math.min(1, Math.max(0, laW[1] - up) / 0.12));
    if (laW[1] >= up) w = (1 - smooth(Math.min(1, (laW[1] - up) / 0.36))) * cf * underBrow(S.p[id * 3], S.p[id * 3 + 1]); // (what it stretches is drawn as plain lid skin: patchLidSkin)
    else if (laW[1] <= lo) w = -(1 - smooth(Math.min(1, (lo - laW[1]) / 0.24))) * cf;
  }
  S.lid[id * 2] = w;
  S.lid[id * 2 + 1] = span;
}

/** A painted closed eye for the far levels: the ball's front between the two margins. */
function buildCap(S, s, up, lo) {
  const d = [0, 0, 0];
  const low = [up[0], ...lo.slice().reverse(), up[up.length - 1]];
  const row = (k) => {
    const out = [];
    for (let i = 0; i < up.length; i++) {
      const a = up[i].a;
      const b = marginBeta(s, a, true) * (1 - k) + marginBeta(s, a, false) * k;
      lidDir(s, a, b, d);
      const R = EYE.r + 0.7 + (marginRadius(a) - EYE.lidR) * 0.6;
      const x = s * EYE.cx + d[0] * R;
      const y = EYE.cy + d[1] * R;
      const f = EYE.cf + d[2] * R;
      const src = k === 0 ? up[i].id : low[i].id;
      const [u0, v0] = [S.uv[up[i].id * 2], S.uv[up[i].id * 2 + 1]];
      const [u1, v1] = [S.uv[low[i].id * 2], S.uv[low[i].id * 2 + 1]];
      if (k === 0 || k === 1) out.push(pushV(S, S.p[src * 3], S.p[src * 3 + 1], S.p[src * 3 + 2], d[0], d[1], d[2], S.uv[src * 2], S.uv[src * 2 + 1], REGION.eyeCap));
      else out.push(pushV(S, x, y, f, d[0], d[1], d[2], u0 + (u1 - u0) * k, v0 + (v1 - v0) * k, REGION.eyeCap));
    }
    return out;
  };
  const rows = [row(0), row(0.5), row(1)];
  for (let r = 0; r < 2; r++) {
    for (let i = 0; i < up.length - 1; i++) {
      const [a, b, c, e] = [rows[r][i], rows[r][i + 1], rows[r + 1][i], rows[r + 1][i + 1]];
      if (s > 0) S.idx.push(a, c, b, b, c, e);
      else S.idx.push(a, b, c, b, e, c);
    }
  }
}

// --- Lid rim -----------------------------------------------------------------------------------
/** Rings from the margin into the opening: step (mm), radius, region, share of the corner offset kept. */
const RIM = [
  [0.45, EYE.lidR - 0.45, REGION.lid, 0.75],
  [0.75, EYE.r + 0.3, REGION.wet, 0.3],
  [EYE.rim, EYE.r - 0.7, REGION.wet, 0],
];
/**
 * Three rings extruded from the hole's loop into the opening: the rounded lid edge (skin), then
 * the wet line, ending inside the eyeball. The margin is duplicated for the rim's own strip island.
 */
function buildRim(S, s, loop) {
  const K = loop.length;
  const ac = (EYE.alphaM + EYE.alphaL) / 2;
  const la = [0, 0, 0];
  const dir = [0, 0, 0];
  const [u0, v0, u1, v1] = ISLANDS.eye[s];
  const m = loop.map((l) => ({ id: l.id, p: S.p.slice(l.id * 3, l.id * 3 + 3), n: S.n.slice(l.id * 3, l.id * 3 + 3), a: l.a, up: l.up }));
  const uvRim = (k, j) => [u0 + ((u1 - u0) * k) / K, v0 + ((v1 - v0) * j) / RIM.length];
  const rows = [];
  {
    const row = [];
    for (let k = 0; k <= K; k++) {
      const M = m[k % K];
      const [u, v] = uvRim(k, 0);
      const id = pushV(S, ...M.p, ...M.n, u, v, REGION.lid);
      S.lid[id * 2] = M.up;
      S.lid[id * 2 + 1] = S.lid[M.id * 2 + 1];
      row.push(id);
    }
    rows.push(row);
  }
  for (let j = 0; j < RIM.length; j++) {
    const [dIn, rad0, region, keep] = RIM[j];
    const row = [];
    for (let k = 0; k <= K; k++) {
      const M = m[k % K];
      lidAngles(s, ...M.p, la);
      const a0 = Math.min(EYE.alphaL, Math.max(EYE.alphaM, M.a));
      const hU = marginBeta(s, a0, true);
      const hL = marginBeta(s, a0, false);
      const room = Math.max(0, hU - hL) * 0.42;
      const rad = rad0 + (marginRadius(a0) - EYE.lidR) * keep;
      const want = dIn / rad;
      const st = Math.min(want, room);
      const b = M.up > 0 ? la[1] - st : M.up < 0 ? la[1] + st : la[1];
      // Toward the corners the lids meet: the step turns along the bisector, toward the centre.
      const cornerT = Math.max(0, 1 - room / (want + 1e-6));
      const da = want * 1.6 * cornerT * Math.sign(ac - la[0]);
      const a = la[0] + (Math.abs(da) > Math.abs(ac - la[0]) ? ac - la[0] : da);
      lidDir(s, a, b, dir);
      const x = s * EYE.cx + dir[0] * rad;
      const y = EYE.cy + dir[1] * rad;
      const f = EYE.cf + dir[2] * rad;
      // The rounded lid edge turns from the lid surface into the opening.
      let tx = x - M.p[0];
      let ty = y - M.p[1];
      let tf = f - M.p[2];
      const tl = Math.hypot(tx, ty, tf) || 1;
      tx /= tl;
      ty /= tl;
      tf /= tl;
      const wN = j === 0 ? 0.6 : M.up > 0 ? 0.35 : 0.75;
      let nx = M.n[0] * wN + tx * (1 - wN);
      let ny = M.n[1] * wN + ty * (1 - wN);
      let nf = M.n[2] * wN + tf * (1 - wN);
      const nl = Math.hypot(nx, ny, nf) || 1;
      nx /= nl;
      ny /= nl;
      nf /= nl;
      const [u, v] = uvRim(k, j + 1);
      const id = pushV(S, x, y, f, nx, ny, nf, u, v, region);
      S.thin[id] = region === REGION.lid ? 0.2 : 0; // (the wet rims glowed against the sun)
      S.lid[id * 2] = M.up;
      S.lid[id * 2 + 1] = S.lid[M.id * 2 + 1];
      row.push(id);
    }
    rows.push(row);
  }
  // The loop runs inner corner, upper lid, outer corner, lower lid: clockwise on his right eye.
  for (let j = 0; j < rows.length - 1; j++) {
    for (let k = 0; k < K; k++) {
      const a = rows[j][k];
      const b = rows[j][k + 1];
      const c = rows[j + 1][k];
      const d = rows[j + 1][k + 1];
      if (s > 0) S.idx.push(a, c, b, b, c, d);
      else S.idx.push(a, b, c, b, d, c);
    }
  }
  return { s, sectors: K, rings: rows.length, loop: m.map((M) => M.id) };
}

// --- Ears (spec 2.7), a relief on the ear plane ------------------------------------------------
const EAR_ANTI = [
  [8, -14],
  [15, 0],
  [13, 12],
];
const EAR_CRURA = [
  [
    [13, 12],
    [10, 24],
  ],
  [
    [13, 12],
    [2, 15],
  ],
];
function segDist(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  let h = ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy);
  h = h < 0 ? 0 : h > 1 ? 1 : h;
  return [Math.hypot(px - ax - vx * h, py - ay - vy * h), h];
}
function tube(d, r) {
  // A rounded ridge with sloping feet: upright walls would step on the ear's grid.
  return d < r * 1.2 ? 1.12 * r * (1 - (d / (r * 1.2)) ** 2) ** 1.4 : 0;
}
const gauss2 = (a, b, ca, cb, sa, sb) => Math.exp(-(((a - ca) / sa) ** 2) - ((b - cb) / sb) ** 2);

/** How far up the rim stands (0..1) at outline angle phi (0 back, 90 deg top, 180 front, -90 lobe). */
function rimAt(phi) {
  let d = (phi * 180) / Math.PI;
  if (d < -90) d += 360;
  // From behind the lobe up the back, over the top and down to the root in front.
  return smooth(Math.min(1, Math.max(0, (d + 84) / 62))) * (1 - smooth(Math.min(1, Math.max(0, (d - 158) / 34))));
}

/**
 * Lateral relief (mm above the ear plane) and an occlusion estimate at (a, b); d: mm inside the
 * outline, rim: rimAt(). Round 8: the helix is a roll that follows the outline itself (as a curve of
 * its own it stepped in and out of the edge: a scalloped rim with an open notch at the top).
 */
function earRelief(a, b, d, rim) {
  let h = 1.2;
  const hd = (d - 2.7) / 3.5;
  const hel = Math.abs(hd) < 1 ? 3.3 * rim * (1 - hd * hd) ** 1.4 : 0;
  // The groove behind the rim.
  const scapha = 1.1 * rim * Math.exp(-(((d - 7) / 1.9) ** 2));
  // The rim's root runs in over the canal.
  let anti = tube(segDist(a, b, -3, 11, 6, 3)[0], 2.0) * 1.0;
  for (let i = 0; i < EAR_ANTI.length - 1; i++) anti = Math.max(anti, tube(segDist(a, b, ...EAR_ANTI[i], ...EAR_ANTI[i + 1])[0], 2.6) * 1.35);
  anti = Math.max(anti, tube(segDist(a, b, ...EAR_CRURA[0][0], ...EAR_CRURA[0][1])[0], 2.6) * 0.9);
  anti = Math.max(anti, tube(segDist(a, b, ...EAR_CRURA[1][0], ...EAR_CRURA[1][1])[0], 1.7) * 0.9);
  h += Math.max(hel, anti) - scapha;
  // Concha and canal.
  const ce = ((a - 5) / 9) ** 2 + ((b + 2) / 11) ** 2;
  const concha = ce < 1 ? (1 - ce) ** 0.7 : 0;
  h -= 4.4 * concha;
  const canal = gauss2(a, b, 0, -3, 2.6, 2.6);
  // Round 4: shallower, so the canal never punches through the back sheet (it showed the sky).
  h -= 1.2 * canal;
  // Round 6: a defined tragus and antitragus with the notch between them, a round, full lobe.
  h += 5.0 * gauss2(a, b, -3.8, -4, 2.6, 3.4);
  h += 3.2 * gauss2(a, b, 7.5, -14, 2.8, 2.4);
  h -= 1.4 * gauss2(a, b, 2.2, -11, 2.0, 1.8);
  h += 2.0 * gauss2(a, b, 5.5, -23, 7, 6);
  // Every hollow a little darker than the ridges beside it, so the ear keeps its form in the shade.
  const ao = Math.max(0.15, (0.62 + 0.38 * smooth(Math.min(1, Math.max(0, (h + 1.5) / 5)))) * (1 - 0.4 * concha - 0.6 * canal - 0.16 * scapha));
  return [h, ao];
}

/** Ear frame for side s: origin, a (toward the back), b (up the ear), n (out). */
export function earFrame(s) {
  const right = s > 0;
  // Turned out (round 8: 22 degrees; from the front the helix shows as a rolled rim, not the edge of
  // a sheet ending in a point); top at the brow, lobe at the nose base.
  const swing = ((right ? 22 : 23) * Math.PI) / 180;
  const tilt = (15 * Math.PI) / 180;
  const o = [s * 71, -11 + (right ? 1 : 0), -9];
  const b = [0, Math.cos(tilt), -Math.sin(tilt)];
  const a0 = [0, -Math.sin(tilt), -Math.cos(tilt)];
  const n0 = [s, 0, 0];
  const a = [a0[0] * Math.cos(swing) + n0[0] * Math.sin(swing), a0[1] * Math.cos(swing), a0[2] * Math.cos(swing)];
  const n = [n0[0] * Math.cos(swing) - a0[0] * Math.sin(swing), -a0[1] * Math.sin(swing), -a0[2] * Math.sin(swing)];
  return { o, a, b, n };
}

function buildEar(S, s, sectors, rings) {
  const F = earFrame(s);
  const ca = 9;
  const cb = -1;
  const RA = 17;
  const RB = 30;
  const outline = (phi) => {
    // An egg: fuller at the top, narrowing to a round lobe (radius about 7 mm) that leans forward to
    // where it joins the jaw.
    const sb = Math.sin(phi);
    const c = Math.cos(phi);
    const low = Math.max(0, -sb);
    const cw = Math.sign(c) * Math.abs(c) ** (1 - 0.3 * low);
    return [ca - 3.5 * low * low + RA * (1 + 0.06 * sb) * (1 - 0.36 * low ** 1.7) * cw, cb + (RB - 1.5 * low) * sb];
  };
  const toH = (a, b, h, out) => {
    out[0] = F.o[0] + F.a[0] * a + F.b[0] * b + F.n[0] * h;
    out[1] = F.o[1] + F.a[1] * a + F.b[1] * b + F.n[1] * h;
    out[2] = F.o[2] + F.a[2] * a + F.b[2] * b + F.n[2] * h;
    return out;
  };
  if (!S.earAO) S.earAO = new Map();
  const medRings = Math.max(2, Math.round(rings * 0.6));
  const [lu0, lv0, lu1, lv1] = ISLANDS.earLat[s];
  const [mu0, mv0, mu1, mv1] = ISLANDS.earMed[s];
  const uvA = (a) => (a + 10) / 38;
  const uvB = (b) => (b + 35) / 68;
  const pos = [];
  const lat = [];
  const med = [];
  const p = [0, 0, 0];
  const MID = -0.2;
  // The edge is a half round 3 mm in radius.
  const edge = (d) => (d < 3 ? Math.sqrt(Math.max(0, 1 - ((3 - d) / 3) ** 2)) : 1);
  // Rings crowd toward the rim, where the edge rolls over.
  const crowd = (t) => 1 - (1 - t) ** 1.6;
  // Lateral sheet: centre (ring 0 is a single point), out to the rim.
  for (let i = 0; i <= rings; i++) {
    const rho = crowd(i / rings);
    const row = [];
    for (let k = 0; k < (i === 0 ? 1 : sectors); k++) {
      const phi = (k / sectors) * Math.PI * 2;
      const [oa, ob] = outline(phi);
      const a = ca + (oa - ca) * rho;
      const b = cb + (ob - cb) * rho;
      const d = (1 - rho) * Math.hypot(oa - ca, ob - cb);
      const [h0, ao] = earRelief(a, b, d, rimAt(phi));
      const h = MID + (h0 - MID) * edge(d);
      toH(a, b, h, p);
      const id = pushV(S, p[0], p[1], p[2], 0, 0, 0, lu0 + (lu1 - lu0) * uvA(a), lv0 + (lv1 - lv0) * uvB(b), REGION.ear);
      S.earAO.set(id, ao);
      // Thin parts let a low sun through (spec 5): the helix rim and the lobe.
      S.thin[id] = Math.max(Math.min(1, Math.max(0, (rho - 0.72) / 0.22)), Math.min(1, Math.max(0, (-b - 18) / 8)));
      row.push(id);
      pos.push(id);
    }
    lat.push(row);
  }
  // Medial sheet shares the outer ring; it bulges toward the head over the concha.
  for (let i = medRings - 1; i >= 0; i--) {
    const rho = crowd(i / medRings);
    const row = [];
    for (let k = 0; k < (i === 0 ? 1 : sectors); k++) {
      const phi = (k / sectors) * Math.PI * 2;
      const [oa, ob] = outline(phi);
      const a = ca + (oa - ca) * rho;
      const b = cb + (ob - cb) * rho;
      const d = (1 - rho) * Math.hypot(oa - ca, ob - cb);
      // The back of the ear: a cupped shell that runs into the head at the root, sinking 3 mm
      // into the skull so no gap shows from behind.
      const root = Math.max(0, Math.min(1, (14 - a) / 18));
      const h0 = -2.6 - 3.5 * Math.max(0, 1 - rho * rho) - 7.5 * root * Math.max(0, 1 - rho * 1.15);
      const h = MID + (h0 - MID) * edge(d);
      toH(a, b, h, p);
      const id = pushV(S, p[0], p[1], p[2], 0, 0, 0, mu0 + (mu1 - mu0) * uvA(a), mv0 + (mv1 - mv0) * uvB(b), REGION.ear);
      S.earAO.set(id, 0.55 + 0.3 * rho);
      S.thin[id] = Math.min(1, Math.max(0, (rho - 0.6) / 0.3));
      row.push(id);
    }
    med.push(row);
  }
  // Triangles. Lateral: centre fan then quads; outward normal is +n.
  const tris = [];
  const fan = (center, ringIds, outwardFlip) => {
    for (let k = 0; k < sectors; k++) {
      const k2 = (k + 1) % sectors;
      tris.push(outwardFlip ? [center, ringIds[k2], ringIds[k]] : [center, ringIds[k], ringIds[k2]]);
    }
  };
  const band = (inner, outer, flipW) => {
    for (let k = 0; k < sectors; k++) {
      const k2 = (k + 1) % sectors;
      if (flipW) tris.push([inner[k], outer[k2], outer[k]], [inner[k], inner[k2], outer[k2]]);
      else tris.push([inner[k], outer[k], outer[k2]], [inner[k], outer[k2], inner[k2]]);
    }
  };
  // Decide winding so the lateral faces point along +n.
  const flipL = s < 0 ? false : true;
  fan(lat[0][0], lat[1], flipL);
  for (let i = 1; i < rings; i++) band(lat[i], lat[i + 1], flipL);
  // Medial rows run from the outer ring inward; first band joins the shared rim (lat[rings]).
  const medAll = [lat[rings], ...med];
  // The medial sheet faces the other way (toward the head and back).
  for (let i = 0; i < medAll.length - 2; i++) band(medAll[i + 1], medAll[i], !flipL);
  fan(medAll[medAll.length - 1][0], medAll[medAll.length - 2], !flipL);
  // Check orientation once against +n, flip all if needed.
  const t0 = tris[sectors + 3];
  const v = (i) => [S.p[i * 3], S.p[i * 3 + 1], S.p[i * 3 + 2]];
  const A = v(t0[0]);
  const B = v(t0[1]);
  const C = v(t0[2]);
  const e1 = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
  const e2 = [C[0] - A[0], C[1] - A[1], C[2] - A[2]];
  const cn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
  const flipAll = cn[0] * F.n[0] + cn[1] * F.n[1] + cn[2] * F.n[2] < 0;
  for (const t of tris) {
    if (flipAll) S.idx.push(t[0], t[2], t[1]);
    else S.idx.push(t[0], t[1], t[2]);
  }
  // Normals from the triangles (lateral and medial sheets separately share the rim).
  const ids = new Set(pos);
  for (const row of med) for (const id of row) ids.add(id);
  const acc = new Map();
  for (const t of tris) {
    const [i0, i1, i2] = flipAll ? [t[0], t[2], t[1]] : t;
    const P0 = v(i0);
    const P1 = v(i1);
    const P2 = v(i2);
    const f1 = [P1[0] - P0[0], P1[1] - P0[1], P1[2] - P0[2]];
    const f2 = [P2[0] - P0[0], P2[1] - P0[1], P2[2] - P0[2]];
    const fn = [f1[1] * f2[2] - f1[2] * f2[1], f1[2] * f2[0] - f1[0] * f2[2], f1[0] * f2[1] - f1[1] * f2[0]];
    for (const i of [i0, i1, i2]) {
      const cur = acc.get(i) ?? [0, 0, 0];
      cur[0] += fn[0];
      cur[1] += fn[1];
      cur[2] += fn[2];
      acc.set(i, cur);
    }
  }
  for (const [i, nn] of acc) {
    const l = Math.hypot(nn[0], nn[1], nn[2]) || 1;
    S.n[i * 3] = nn[0] / l;
    S.n[i * 3 + 1] = nn[1] / l;
    S.n[i * 3 + 2] = nn[2] / l;
  }
}
