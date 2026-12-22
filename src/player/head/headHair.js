/**
 * The Caller's groom as geometry (docs/notes/v2-face.md, "Round 3", 4.2 and the round-3 fix):
 * medium-long, thick, wavy-to-curly hair from the guides in hairGroom.js.
 *  - Locks (round 7): each guide is one lock 12 to 25 mm wide, drawn as an arched strip of three
 *    columns whose normals turn over its width, so it lights as a round bundle, and which turns
 *    with its curl; an opaque core with loose strands at its edges, plus thinner child cards
 *    (close level) spread over the lock and layered in depth, a few strays.
 *  - Baby hairs: short fine cards along the hairline with alpha-faded roots.
 *  - Shell: an opaque dark hair volume under the cards at every level (scalp cap plus a skirt down
 *    the sides and the back, inset under the locks), for depth, coverage and the far levels.
 *  - aPress: the goggle strap's compression of the groom (pulled in under the strap, bulging
 *    above and below), applied in the vertex shader by the goggles' wear weight.
 * One geometry per level, one draw call.
 *
 * Pure module (typed arrays, H millimetres), run in the bake worker.
 */
import { headSdf, headGrad, shootInward } from './headSdf.js';
import { wornStrapY } from './hairGoggle.js';
import { GROOM, buildGuides, curlAt, collide, settle, flowDir, hairRootMask, rootLineY, scalpLineD, hairHeight, depthUnder, riseAt, partX, WHORL, rng, sstep } from './hairGroom.js';

const lin = (h) => [(h >> 16) & 255, (h >> 8) & 255, h & 255].map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
// One dark brown, darker at the roots, a touch warmer at the ends (never ash, never ginger).
// Round 4 fix: the roots are dark brown, not black (no black card ends at the hairline).
const ROOT = lin(0x36261c);
// (Round 8: the lengths a step lighter: in the shade the mass went black and its waves with it.)
const MID = lin(0x402b1f);
const TIP = lin(0x503827);
const SCALP = lin(0x3d2a1d);
const BLEACH = lin(0x5e4630);
// (Round 9: nearer the locks' own mean: a gap between them reads as hair in the shade, not as a hole.)
const SHELL = lin(0x3b2a1f);

/** Card strands occupy u 0..CARD_U of the alpha map; the shell samples the solid column. */
export const CARD_U = 0.94;
export const SHELL_U = 0.985;

/** Strand-id ranges (the shader reads the card kind from them): body, child, baby (negative). */
export const KIND_KID = 1000;
/** Scalp layer: strand ids at or below this (the shader draws it as fine hair over the scalp). */
export const KIND_SCALP = -5000;

/**
 * Levels: crossed body cards per lock (1 or 2), child cards per lock, segments, body width at root
 * and tip, child width at root and tip (mm), strays. Level 3 is the shell alone.
 */
// Round 4 fix: more segments, spent toward the curled ends (round helices at levels 0 and 1, a
// wave still drawn at level 2), two child cards per lock instead of four (overdraw), inner locks
// (iseg segments) at every level, a scalp layer (scalp: grid columns x rows) at the near levels.
// Round 9: a lock gets as many segments as it turns: turn is the largest angle (degrees) between two of
// them and mm their greatest length, for the body cards; kturn and kmm the same for the child cards.
export const HAIR_LEVELS = [
  { body: 1, kids: 2, turn: 15, mm: 19, kturn: 44, kmm: 32, iseg: 12, n: 999, wide: 1, inner: 3, wave: 1, bw0: 19, bw1: 13, kw0: 13, kw1: 10, strays: true, scalp: [52, 26] },
  { body: 1, kids: 0, turn: 24, mm: 21, kturn: 0, kmm: 0, iseg: 11, n: 54, wide: 1.25, inner: 3, wave: 1.1, bw0: 21, bw1: 14, kw0: 0, kw1: 0, strays: false, scalp: [44, 22] },
  { body: 1, kids: 0, turn: 62, mm: 52, kturn: 0, kmm: 0, iseg: 6, n: GROOM.always, wide: 1.52, inner: 3, wave: 1.25, bw0: 22, bw1: 16, kw0: 0, kw1: 0, strays: false, scalp: [36, 18] },
  { body: 0, kids: 0, turn: 0, mm: 0, kturn: 0, kmm: 0, iseg: 0, n: 0, wide: 1, inner: 1, wave: 1, bw0: 0, bw1: 0, kw0: 0, kw1: 0, strays: false, scalp: null },
];
// Round 8: the levels share the guides and their waves: a farther level draws fewer (the first n of
// the roots, which are spread evenly), wider locks (wide), every inner-th inner lock, with enough
// segments for the curls and the waves a little exaggerated (wave), over a fuller solid volume.
/** The curtains at the game camera: their waves are longer, so they need fewer segments. */
const CURTAIN_1 = { turn: 21.5, mm: 46, kturn: 0, kmm: 0 };
/** Samples along a lock bunch toward the tip, where the curl turns tightest. */
export const TIP_DENSE = 0.72;

let guideCache = null;
/** The guides are the same for every level (one groom, several resolutions). */
export function groomGuides() {
  if (!guideCache) guideCache = buildGuides();
  return guideCache;
}

const norm = (v) => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  v[0] /= l;
  v[1] /= l;
  v[2] /= l;
  return v;
};

// --- Goggle strap (worn): a band round the skull just above the ears, rising toward the back ----
// Same ring as the worn strap in riderMesh.js (the "eyes" copy, `// v2/face hook`), in H mm:
// angle a from the front, centre f0, radii rx (across) and rf (front to back), height y.
// From the goggle cups it closes onto the temples, rises over the ears (their tops are at y 21)
// and runs 3 to 5 mm off the skull behind them.
export const STRAP = { f0: -9, y0: 10, rise: 24, rx0: 92, rx1: 76, rf0: 114, rf1: 104 };
export function strapAt(a) {
  const aa = Math.min(Math.abs(a), 2 * Math.PI - Math.abs(a));
  const w2 = sstep(0.66, 1.25, aa);
  // Round 4: the height follows the worn strap's own path (hairGoggle.js).
  return { y: wornStrapY(a), rx: STRAP.rx0 + (STRAP.rx1 - STRAP.rx0) * w2, rf: STRAP.rf0 + (STRAP.rf1 - STRAP.rf0) * w2 };
}
/** Compression of a hair point by the worn strap, into out (mm): in under it, bulging beside it. */
export function strapPress(x, y, f, out) {
  out[0] = out[1] = out[2] = 0;
  const ff = f - STRAP.f0;
  const a = Math.atan2(x, ff);
  // Not over the face: the goggles themselves sit there.
  // Round 4: only round the temples and the front of the ears; behind them the strap runs on the
  // skull under the hair, which falls over it (pressing the hanging locks there folded them).
  const wa = sstep(0.75, 1.15, Math.abs(a)) * (1 - sstep(1.25, 1.6, Math.abs(a))) * 0.6;
  if (wa <= 0) return out;
  const S = strapAt(a);
  const q = Math.hypot(x / S.rx, ff / S.rf);
  if (q < 0.97) return out;
  const dy = Math.abs(y - S.y);
  const r = Math.hypot(x, ff) || 1;
  const ux = x / r;
  const uf = ff / r;
  // Under the band: in to 2.5 mm over the strap.
  const band = 1 - sstep(4, 11, dy);
  const rS = r / q; // the strap's radius in this direction
  const pull = Math.max(0, r - (rS + 2.5)) * band;
  // Beside it: the pressed hair bulges out 4 mm, fading by 30 mm.
  const bulge = 4 * sstep(4, 11, dy) * (1 - sstep(14, 30, dy)) * sstep(0.97, 1.1, q);
  const d = (bulge - pull) * wa;
  out[0] = ux * d;
  out[2] = uf * d;
  // The pressed hair also pinches toward the band a little (it is held there).
  out[1] = (S.y - y) * 0.12 * band * wa;
  return out;
}

/**
 * Polylines of a lock: child 0 is the guide itself (the lock's body); the others spread over the
 * lock at the root and gather toward the tip, layered in depth: { pts, nrm, depth, stray, lfac, id }.
 * `seg` is the number of segments; the first point sits 1 mm under the scalp. With `by` ({ turn, mm,
 * kturn, kmm }, round 9) the number follows from how much each line turns instead: ch.seg.
 */
export function guideChildren(G, gi, count, seg, withStrays, wave = 1, by = null) {
  // The path is worked out three times finer than it is drawn, then the drawn points go where it
  // turns (round 8: even steps cut the crests of the waves into corners).
  const F = G.line ? 1 : 3;
  const kseg = seg;
  const rnd = rng(7919 + gi * 131);
  const out = [];
  const P = [0, 0, 0];
  const T = [0, 0, 0];
  const N = [0, 0, 0];
  const B = [0, 0, 0];
  const cn = [0, 0, 0];
  const topW = Math.min(1, G.region.top + G.region.front);
  const clumpR = G.fwd ? 4 : G.line ? 0 : G.curtain ? 7 : 9 + 3 * topW; // (merge: wider on top, the child cards bridge the notches between locks)
  const seg0 = seg;
  for (let c = 0; c < count; c++) {
    const first = c === 0;
    const want = first ? seg0 : kseg;
    seg = by ? Math.max(12, Math.round(G.len / 3.2)) : want * F;
    // Strays only where the hair hangs (no standing tuft on the crown).
    const stray = withStrays && !G.fwd && c > 0 && topW < 0.5 && rnd() < 0.06;
    const a = first ? 0 : G.fwd ? [-5, 4.4, 8][c - 1] * (0.8 + 0.4 * rnd()) * Math.sqrt(G.wide) : (rnd() * 2 - 1) * clumpR;
    const u = first ? 0.55 : stray ? 1 : rnd();
    const lfac = first ? 1 : G.fwd ? [0.9, 0.78, 0.6][c - 1] : stray ? 0.75 + 0.3 * rnd() : 0.82 + 0.18 * rnd();
    const nph = rnd() * 6.28;
    const nAmp = 0.8 + 1.2 * rnd();
    const pts = new Float32Array((seg + 1) * 3);
    const nrm = new Float32Array((seg + 1) * 3);
    const tw = new Float32Array(seg + 1);
    const wv = new Float32Array(seg + 1);
    const step = by ? 4 : (G.len * lfac) / want;
    for (let k = 0; k <= seg; k++) {
      const s = (G.line ? k / seg : Math.pow(k / seg, TIP_DENSE)) * lfac;
      curlAt(G, s, step * (G.line ? 1 : 0.8), P, T, N, G.fwd ? 1 : wave);
      // The lock turns with its curl (it shows its side, then its face), more toward the end.
      // (Merge: on top it stays flat; the turned edges stood up as a row of tufts by the part.)
      wv[k] = G.line ? 0 : Math.cos(curlAt.phi) * sstep(0.12, 0.4, s);
      tw[k] = G.line ? 0 : (0.42 - 0.34 * topW) * Math.sin(curlAt.phi + 0.8) * sstep(0.2, 0.8, s);
      B[0] = T[1] * N[2] - T[2] * N[1];
      B[1] = T[2] * N[0] - T[0] * N[2];
      B[2] = T[0] * N[1] - T[1] * N[0];
      // Spread across the lock at the root, gathering toward the tip (clump taper); in depth.
      // (The loose locks over the forehead part toward their ends instead, round 9.)
      const conv = G.fwd ? 0.75 - 0.35 * s + 0.5 * sstep(0.7, 1, s) : 1 - 0.65 * Math.pow(s, 0.7);
      let depth = (u - 0.55) * G.vol * (0.55 - 0.46 * topW) * sstep(0, 0.3, s);
      if (stray) depth += 1.2 * sstep(0.15, 0.6, s);
      const wob = (first ? 0 : nAmp) * Math.sin(s * 9 + nph) * sstep(0, 0.2, s);
      const wob2 = (stray ? 1.4 : first ? 0 : 0.8) * Math.sin(s * 14 + nph * 2) * sstep(0.2, 0.6, s);
      for (let j = 0; j < 3; j++) P[j] += B[j] * (a * conv + wob) + N[j] * (depth + wob2);
      if (k === 0) for (let j = 0; j < 3; j++) P[j] -= N[j] * 1.0;
      else {
        settle(P);
        collide(P, G.ear ? 1.8 : 1.3, cn, G.inner);
      }
      pts.set(P, k * 3);
      nrm.set(N, k * 3);
    }
    // Round 5 hair fix: relax the polyline (the collision pushes left straight runs and sharp
    // corners at the ends, read as wire), then keep it out of the proxies again.
    const ch = { pts, nrm, tw, wv, depth: Math.min(1, Math.max(0, u)), stray, lfac, id: gi * 16 + c, dense: !G.line };
    if (!G.line) {
      smoothLine(pts, seg, cn, G.inner, by ? 4 : 1);
      thin(ch, seg, want, by && (first ? [by.turn, by.mm] : [by.kturn, by.kmm]));
      clear(ch.pts, ch.seg, G.ear ? 1.8 : 1.3, cn, G.inner);
    }
    out.push(ch);
  }
  return out;
}

/**
 * Reduce a finely sampled lock (n segments) to m: points spaced by length and turning together, so
 * bends get more of them. Tangents come from the fine path; s holds each point's place (0..1).
 */
function thin(ch, n, m, by) {
  const { pts, nrm, tw, wv } = ch;
  const at = new Float32Array(n + 1);
  for (let k = 0; k <= n; k++) at[k] = k;
  if (by) {
    // Points that ended up on one spot (a lock's end on the collar or an ear) are one point.
    let c = 0;
    for (let k = 1; k <= n; k++) {
      const l = Math.hypot(pts[k * 3] - pts[c * 3], pts[k * 3 + 1] - pts[c * 3 + 1], pts[k * 3 + 2] - pts[c * 3 + 2]);
      if (l < 1.6 && k > 1) continue;
      c++;
      for (const a of [pts, nrm]) a.copyWithin(c * 3, k * 3, k * 3 + 3);
      tw[c] = tw[k];
      wv[c] = wv[k];
      at[c] = k;
    }
    at[c] = n;
    ch.n0 = n;
    n = c;
  }
  const n0 = ch.n0 ?? n;
  const W = new Float32Array(n + 1);
  const d = (a, b) => Math.hypot(pts[b * 3] - pts[a * 3], pts[b * 3 + 1] - pts[a * 3 + 1], pts[b * 3 + 2] - pts[a * 3 + 2]) || 1e-6;
  for (let k = 1; k <= n; k++) {
    let turn = 0;
    if (k < n) {
      let c = 0;
      for (let j = 0; j < 3; j++) c += (pts[k * 3 + j] - pts[(k - 1) * 3 + j]) * (pts[(k + 1) * 3 + j] - pts[k * 3 + j]);
      turn = Math.acos(Math.min(1, Math.max(-1, c / (d(k - 1, k) * d(k, k + 1)))));
    }
    W[k] = W[k - 1] + (by ? d(k - 1, k) / by[1] + turn / (by[0] * (Math.PI / 180)) : d(k - 1, k) + 14 * turn);
  }
  // (Each segment then holds one share: a turn of by[0] degrees, or by[1] mm of straight, or some of both.)
  if (by) m = Math.max(5, Math.ceil(W[n]));
  ch.seg = m;
  const p = new Float32Array((m + 1) * 3);
  const q = new Float32Array((m + 1) * 3);
  const t = new Float32Array((m + 1) * 3);
  const s = new Float32Array(m + 1);
  const a = new Float32Array(m + 1);
  const b = new Float32Array(m + 1);
  let i = 0;
  for (let k = 0; k <= m; k++) {
    const w = (W[n] * k) / m;
    while (i < n - 1 && W[i + 1] < w) i++;
    const f = k === m ? 1 : (w - W[i]) / (W[i + 1] - W[i] || 1);
    const h0 = Math.max(0, Math.round(i + f) - 1);
    const h1 = Math.min(n, Math.round(i + f) + 1);
    for (let j = 0; j < 3; j++) {
      p[k * 3 + j] = pts[i * 3 + j] + (pts[(i + 1) * 3 + j] - pts[i * 3 + j]) * f;
      q[k * 3 + j] = nrm[i * 3 + j] + (nrm[(i + 1) * 3 + j] - nrm[i * 3 + j]) * f;
      t[k * 3 + j] = pts[h1 * 3 + j] - pts[h0 * 3 + j];
    }
    s[k] = Math.pow((at[i] + (at[i + 1] - at[i]) * f) / n0, TIP_DENSE);
    a[k] = tw[i] + (tw[i + 1] - tw[i]) * f;
    b[k] = wv[i] + (wv[i + 1] - wv[i]) * f;
  }
  ch.pts = p;
  ch.nrm = q;
  ch.tan = t;
  ch.s = s;
  ch.tw = a;
  ch.wv = b;
}

const sQ = [0, 0, 0];
/**
 * One Laplacian pass over a lock's polyline (root and first point fixed), then the proxies. (Round 8:
 * three passes took two thirds off the curls at the near level and nearly all of them at level 1.)
 */
function smoothLine(pts, seg, cn, tuck, passes = 1) {
  const tmp = new Float32Array(pts.length);
  for (let pass = 0; pass < passes; pass++) {
    tmp.set(pts);
    for (let k = 2; k < seg; k++) {
      for (let j = 0; j < 3; j++) pts[k * 3 + j] = 0.5 * tmp[k * 3 + j] + 0.25 * (tmp[(k - 1) * 3 + j] + tmp[(k + 1) * 3 + j]);
    }
    // The tip follows its neighbour's shift (no hook at the end).
    for (let j = 0; j < 3; j++) pts[seg * 3 + j] += 0.5 * (pts[(seg - 1) * 3 + j] - tmp[(seg - 1) * 3 + j]);
  }
  clear(pts, seg, 1.3, cn, tuck);
}

/** Put a polyline's points (from the third) back outside the head and the ears. */
function clear(pts, seg, gap, cn, tuck) {
  for (let k = 2; k <= seg; k++) {
    sQ[0] = pts[k * 3];
    sQ[1] = pts[k * 3 + 1];
    sQ[2] = pts[k * 3 + 2];
    collide(sQ, gap, cn, tuck);
    pts.set(sQ, k * 3);
  }
}

const cW = [0, 0, 0];
const cT2 = [0, 0, 0];
const cV = [0, 0, 0];
const cO = [0, 0, 0];
const cPr = [0, 0, 0];
const cE = [0, 0, 0];
const cG = [0, 0, 0];
/**
 * Light by the real depth under the outer surface (round 9), 0 deep to 1 outside: where two locks run
 * into each other both are equally deep, so their values meet there instead of one looking cut off by
 * the other. The solid mass takes the same, so a gap between locks is hair farther in.
 */
const shade = (p) => 1 - sstep(0, 24, depthUnder(p));

/**
 * Append one card along a polyline: a strip of two columns, whose normals turn over its width.
 * @param {object} A arrays
 * @param {{ pts: Float32Array, nrm: Float32Array }} ch
 * @param {number} seg
 * @param {object} o { w0, w1, roll, sid, depth, tint, bleach, len, swayPh, rf, outer, src, keepW }
 */
function emitCard(A, ch, seg, o) {
  const base = A.P.length / 3;
  // The frame first (round 9): across the card at every point, one side all the way, relaxed along it, so
  // the edges run as smooth curves too; and the half width, never more than the bend leaves room for.
  const Tn = new Float32Array((seg + 1) * 3);
  let Wd = new Float32Array((seg + 1) * 3);
  let hws = new Float32Array(seg + 1);
  for (let k = 0; k <= seg; k++) {
    const k0 = Math.max(0, k - 1);
    const k1 = Math.min(seg, k + 1);
    for (let j = 0; j < 3; j++) cT2[j] = ch.tan ? ch.tan[k * 3 + j] : ch.pts[k1 * 3 + j] - ch.pts[k0 * 3 + j];
    norm(cT2);
    Tn.set(cT2, k * 3);
    const Nx = ch.nrm[k * 3];
    const Ny = ch.nrm[k * 3 + 1];
    const Nz = ch.nrm[k * 3 + 2];
    cW[0] = cT2[1] * Nz - cT2[2] * Ny;
    cW[1] = cT2[2] * Nx - cT2[0] * Nz;
    cW[2] = cT2[0] * Ny - cT2[1] * Nx;
    norm(cW);
    if (k > 0 && cW[0] * Wd[k * 3 - 3] + cW[1] * Wd[k * 3 - 2] + cW[2] * Wd[k * 3 - 1] < 0) for (let j = 0; j < 3; j++) cW[j] = -cW[j];
    Wd.set(cW, k * 3);
    const s = ch.s ? ch.s[k] : k / seg;
    hws[k] = (o.w0 + (o.w1 - o.w0) * Math.pow(s, 0.8)) / 2;
  }
  if (!o.keepW) {
    for (let k = 1; k < seg; k++) {
      // Bend within the card's own plane: its inner edge folds where the radius is under the half width.
      let c = 0;
      let l = 0;
      for (let j = 0; j < 3; j++) {
        c += (Tn[k * 3 + 3 + j] - Tn[k * 3 - 3 + j]) * Wd[k * 3 + j];
        l += (ch.pts[k * 3 + 3 + j] - ch.pts[k * 3 - 3 + j]) ** 2;
      }
      hws[k] = Math.min(hws[k], Math.max(2.4, (0.8 * Math.sqrt(l)) / (Math.abs(c) + 1e-4)));
    }
    for (let ps = 0; ps < 2; ps++) {
      const w2 = Wd.slice();
      const h2 = hws.slice();
      for (let k = 1; k < seg; k++) {
        for (let j = 0; j < 3; j++) w2[k * 3 + j] = 0.5 * Wd[k * 3 + j] + 0.25 * (Wd[k * 3 - 3 + j] + Wd[k * 3 + 3 + j]);
        h2[k] = 0.5 * hws[k] + 0.25 * (hws[k - 1] + hws[k + 1]);
      }
      Wd = w2;
      hws = h2;
    }
  }
  for (let k = 0; k <= seg; k++) {
    const s = ch.s ? ch.s[k] : k / seg;
    const Nx = ch.nrm[k * 3];
    const Ny = ch.nrm[k * 3 + 1];
    const Nz = ch.nrm[k * 3 + 2];
    for (let j = 0; j < 3; j++) {
      cT2[j] = Tn[k * 3 + j];
      cW[j] = Wd[k * 3 + j];
    }
    const wt = cW[0] * cT2[0] + cW[1] * cT2[1] + cW[2] * cT2[2];
    for (let j = 0; j < 3; j++) cW[j] -= wt * cT2[j];
    norm(cW);
    // The lock's own outward direction (perpendicular to both), then the turn with the curl.
    cO[0] = cW[1] * cT2[2] - cW[2] * cT2[1];
    cO[1] = cW[2] * cT2[0] - cW[0] * cT2[2];
    cO[2] = cW[0] * cT2[1] - cW[1] * cT2[0];
    norm(cO);
    if (cO[0] * Nx + cO[1] * Ny + cO[2] * Nz < 0) for (let j = 0; j < 3; j++) cO[j] = -cO[j];
    const tw = (ch.tw ? ch.tw[k] : 0) + (o.roll ?? 0) * sstep(0.05, 0.4, s);
    if (tw !== 0) {
      const c = Math.cos(tw);
      const sn = Math.sin(tw);
      for (let j = 0; j < 3; j++) {
        const w = cW[j];
        cW[j] = w * c + cO[j] * sn;
        cO[j] = cO[j] * c - w * sn;
      }
    }
    const hw = hws[k];
    // Colour root to tip, per-lock value, a few sun-touched locks.
    const c = [0, 0, 0];
    for (let m = 0; m < 3; m++) {
      const mid = ROOT[m] + (MID[m] - ROOT[m]) * Math.min(1, s * 2.5 + (o.outer ? 0.8 * shade([ch.pts[k * 3], ch.pts[k * 3 + 1], ch.pts[k * 3 + 2]]) : 0));
      c[m] = (mid + (TIP[m] - mid) * sstep(0.5, 1, s)) * o.tint * (1 + (o.crest ?? 0) * (ch.wv ? ch.wv[k] : 0));
      if (o.bleach) c[m] += (BLEACH[m] - c[m]) * 0.4 * sstep(0.3, 1, s);
    }
    // Occlusion: inner layers and roots darker (round 4: never black at the root).
    const ao = (0.5 + 0.5 * o.depth) * (0.6 + 0.4 * sstep(0, 0.3, s));
    // How far the lock has come up to the outer surface here.
    const rise = o.outer ? riseAt(s * o.len, o.src) : 0;
    for (let e = 0; e < 2; e++) {
      const sg = e * 2 - 1;
      for (let j = 0; j < 3; j++) cE[j] = ch.pts[k * 3 + j] + cW[j] * hw * sg;
      // (Round 8: over the top a card's edges keep to the dome too: tilted corners stood up as steps.)
      if (cE[1] > 45) {
        // The locks of the outer layer also come up to it (a third of their difference stays: enough
        // to layer them, too little to notch the outline where they are seen end on).
        const lift = rise * sstep(0.55, 1, rise) * sstep(45, 68, cE[1]);
        if (lift > 0) {
          const m = (hairHeight(cE) - 0.8 - headSdf(cE[0], cE[1], cE[2])) * 0.68 * lift;
          headGrad(cE[0], cE[1], cE[2], cG);
          for (let j = 0; j < 3; j++) cE[j] += cG[j] * m;
        }
        settle(cE, 0.6, 1);
      } else if (o.ear) {
        // (The locks in front of the ears lie on the cheek: their edges stay on it too.)
        const d = headSdf(cE[0], cE[1], cE[2]);
        if (d < 0.4) {
          headGrad(cE[0], cE[1], cE[2], cG);
          for (let j = 0; j < 3; j++) cE[j] += cG[j] * (0.4 - d);
        }
      }
      const [x, y, z] = cE;
      A.P.push(x, y, z);
      // Volume normal: out from inside the skull, mixed with the lock's own, turned out over its
      // width (the round lock's light and shade).
      cV[0] = x;
      cV[1] = y - 15;
      cV[2] = z + 10;
      norm(cV);
      // (Flatter on top, where round ones side by side were a row of ropes.)
      const rd = (0.4 - 0.16 * sstep(45, 75, y)) * sg;
      // (Round 12: mostly the head's own direction, which every lock shares: where two cards run through each
      // other the light no longer steps, so the cut does not show as a square chip.)
      const nx = 0.85 * cV[0] + 0.1 * Nx + 0.22 * cO[0] + rd * cW[0];
      const ny = 0.85 * cV[1] + 0.1 * Ny + 0.22 * cO[1] + rd * cW[1];
      const nz = 0.85 * cV[2] + 0.1 * Nz + 0.22 * cO[2] + rd * cW[2];
      const nl = Math.hypot(nx, ny, nz) || 1;
      A.N.push(nx / nl, ny / nl, nz / nl);
      A.UV.push(e * CARD_U, s);
      // The shine runs along a direction the locks share too: down the head, with a third of the lock's own.
      {
        const w = o.keepW ? 0 : 0.62 * sstep(0.92, 0.6, Math.abs(cV[1]));
        const g = cT2[1] > 0.2 ? -1 : 1;
        for (let j = 0; j < 3; j++) cG[j] = (1 - w) * cT2[j] + w * g * ((j === 1 ? -1 : 0) + cV[1] * cV[j]);
        norm(cG);
        A.T.push(cG[0], cG[1], cG[2]);
      }
      A.C.push(c[0], c[1], c[2]);
      A.AO.push(ao);
      A.ID.push(o.sid);
      // Sway weight (0 at the root, growing toward the tip, by the lock's length) and phase.
      // Round 5: the whole lock swings from its root (not only the last few centimetres).
      // (Round 7: the locks over the top lie on the head; the wind only stirs them: lifted one by one they stood up as steps.)
      A.SW.push((Math.pow(s, 1.15) * o.len * (1 - 0.9 * sstep(20, 70, y))) / 130, o.swayPh);
      A.D.push(o.keepW ? o.depth : shade(cE));
      A.RF.push(o.rf);
      strapPress(x, y, z, cPr);
      A.PR.push(cPr[0], cPr[1], cPr[2]);
    }
  }
  // Pressed to the dome point by point the edges got small corners: relax each once along the card.
  if (!o.keepW && seg > 3) {
    const Q = A.P.slice(base * 3);
    for (let i = 2; i < seg * 2; i++) {
      for (let j = 0; j < 3; j++) A.P[(base + i) * 3 + j] = 0.6 * Q[i * 3 + j] + 0.2 * (Q[(i - 2) * 3 + j] + Q[(i + 2) * 3 + j]);
    }
  }
  for (let k = 0; k < seg; k++) {
    const a = base + k * 2;
    A.I.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
  }
}

/**
 * Build the hair for a level: the locks, the inner locks and the hairline rows, then the scalp
 * layer and the shell (level 3: the shell only).
 * @returns {{ position: Float32Array, normal: Float32Array, uv: Float32Array, color: Float32Array, ao: Float32Array, tangent: Float32Array, strand: Float32Array, sway: Float32Array, depth: Float32Array, press: Float32Array, index: Uint32Array, cards: number, shellTris: number }}
 */
export function buildHair(level = 0) {
  const L = HAIR_LEVELS[Math.min(3, Math.max(0, level))];
  const guides = groomGuides();
  const A = { P: [], N: [], UV: [], C: [], AO: [], T: [], ID: [], SW: [], D: [], PR: [], RF: [], I: [] };
  // Three lists of triangles, joined below in the order that hides the most (round 9).
  const outerI = A.I;
  const innerI = [];
  const shellI = [];
  let cards = 0;
  if (L.body > 0) {
    for (let gi = 0; gi < guides.length; gi++) {
      const G = guides[gi];
      if (G.drop) continue;
      // Level 1 keeps the rows behind the hairline, not the finest baby hairs; level 2 neither.
      if (G.line && (level >= 2 || (level === 1 && (G.len < 17 || gi % 2)))) continue;
      if (G.curtain ? level > G.curtain.tier : !G.line && !G.inner && !G.fwd && !G.ear && !G.keep && gi >= L.n) continue;
      if (G.inner && !G.keep && gi % L.inner) continue;
      // The finer stray locks are specks far off (level 1 keeps them: they vanished at its border).
      if (G.fwd && level > 1 && G.wide < 0.7) continue;
      const crnd = rng(31337 + gi * 7);
      // Value differs lock by lock, more at the far levels, where it is what separates them; there the
      // waves' crests are a little lighter too (their turning toward the light, below the pixel).
      const spread = [0.07, 0.16, 0.24, 0][level];
      const tint = 1 - spread + 2 * spread * crnd();
      const crest = [0.06, 0.16, 0.28, 0][level];
      const bleach = crnd() < 0.04;
      const swayPh = G.phase + (crnd() - 0.5) * 0.6;
      // (Sixteenths: the shader rounds the interpolated id back to one, headHairShade.js.)
      const hid = Math.round((((gi * 0.6180339) % 1) * 100 + 1) * 16) / 16;
      // Root fade (round 4 fix): the first 6 to 12 mm of a card fade in, as a fraction of its length.
      const lineD = G.root[1] - rootLineY(Math.atan2(G.root[0], G.root[2]));
      const fadeMm = G.line ? (G.len < 17 ? 7 : 11) : G.inner ? 9 : G.ear ? 30 : G.curtain ? (G.curtain.under ? 22 : 15) : lineD < 22 ? 11 : 6;
      const rf = Math.min(0.55, fadeMm / G.len);
      A.I = G.inner ? innerI : outerI;
      if (G.line) {
        // Baby hairs (the first row: fine strands, roots faded, negative id); the rows behind
        // and the part edges are small locks lying back over the hairline.
        const seg = G.len < 17 ? 3 : 5;
        const [ch] = guideChildren(G, gi, 1, seg, false);
        const baby = G.len < 17;
        const w = baby ? 3 : 5;
        emitCard(A, ch, seg, { keepW: true, w0: w, w1: w * 0.5, sid: baby ? -hid : KIND_KID + hid, depth: baby ? 0.85 : 0.7, tint: baby ? tint * 1.45 : tint * 1.15, bleach: false, len: G.len, swayPh, rf });
        cards++;
        continue;
      }
      if (G.inner) {
        // Inner locks: one wide card lying over the scalp and the ears, under the outer locks.
        const [ch] = guideChildren(G, gi, 1, L.iseg, false, L.wave);
        const wi = L.bw0 * 1.4 * (0.85 + 0.3 * crnd()) * (1 + 0.3 * (L.inner - 1));
        emitCard(A, ch, L.iseg, { w0: wi, w1: wi * 0.5, sid: KIND_KID + hid, depth: 0.4, tint: tint * 0.95, crest, bleach: false, len: G.len, swayPh, rf });
        cards++;
        continue;
      }
      const nKids = G.fwd && L.kids ? 3 : G.curtain ? (G.curtain.fine ? 0 : Math.min(1, L.kids)) : L.kids;
      const kids = guideChildren(G, gi, 1 + nKids, 8, L.strays, L.wave, G.curtain && level === 1 ? CURTAIN_1 : L);
      // Wider and more varied (0.75 to 1.4), the top broadest (broad waves, not ribbons).
      const wv = (0.75 + 0.65 * crnd() * crnd() + 0.1 * crnd()) * (1 - 0.06 * Math.min(1, G.region.top + G.region.front)) * G.wide * L.wide;
      // (Never a slab: at most 34 mm at the root, 18 at the tip, whatever the level.)
      // (The far levels draw a third of the locks; on top, where nothing hangs over them, each is wider for it.)
      const tw = level > 0 && !G.fwd && !G.curtain ? 1 + 0.75 * Math.min(1, G.region.top + G.region.front) : 1;
      const bw0 = Math.min(34 * L.wide * tw, L.bw0 * wv * tw * (G.fwd && nKids ? 0.8 : 1));
      const bw1 = Math.min(18 * L.wide * tw, L.bw1 * wv * tw);
      // Depth in the volume: the layer the lock runs in.
      const dep = 0.5 + 0.5 * sstep(0.4, 1, G.layer);
      emitCard(A, kids[0], kids[0].seg, { w0: bw0, w1: bw1, src: G.src, outer: !G.fwd && !G.curtain, ear: G.ear, sid: hid, depth: dep, tint, crest, bleach, len: G.len, swayPh, rf });
      cards++;
      for (let c = 1; c < kids.length; c++) {
        const ch = kids[c];
        const kw = G.curtain ? 0.62 : ch.stray ? 0.45 : G.fwd ? 0.62 * Math.sqrt(G.wide) : 1;
        emitCard(A, ch, ch.seg, { src: G.src, outer: !G.fwd && !G.curtain, ear: G.ear, w0: L.kw0 * kw, w1: L.kw1 * kw, sid: KIND_KID + hid + c * 0.5625, depth: ch.stray ? 1 : ch.depth, tint: tint * (0.95 + 0.1 * crnd()), bleach, len: G.len * ch.lfac, swayPh: swayPh + 0.3 * c, rf: Math.min(0.55, rf / ch.lfac) });
        cards++;
      }
    }
  }
  // The shader discards, so it cannot write depth early: draw order is what saves the work. Round 9:
  // the solid shell first (it hides every lock on the far side of the head, half of them), then the
  // outer locks, then the inner locks and the scalp layer, mostly under what is there already.
  A.I = innerI;
  const scalpTris = L.scalp ? buildScalp(A, L.scalp[0], L.scalp[1]) : 0;
  A.I = shellI;
  const shellTris = buildShell(guides, A, level >= 1);
  // Level 1 carries level 2 with it (the bake posts the game-camera groom once; the far groom
  // rides along, structured-cloned).
  const far = level === 1 ? buildHair(2) : undefined;
  return {
    far,
    position: Float32Array.from(A.P),
    normal: Float32Array.from(A.N),
    uv: Float32Array.from(A.UV),
    color: Float32Array.from(A.C),
    ao: Float32Array.from(A.AO),
    tangent: Float32Array.from(A.T),
    strand: Float32Array.from(A.ID),
    sway: Float32Array.from(A.SW),
    depth: Float32Array.from(A.D),
    press: Float32Array.from(A.PR),
    rootFade: Float32Array.from(A.RF),
    index: Uint32Array.from([...shellI, ...outerI, ...innerI]),
    cards,
    shellTris,
    scalpTris,
  };
}

// --- Shell ---------------------------------------------------------------------------------
const SO = [0, 5, -10];
const SCOLS = 36;
const SROWS = 20;
const EL0 = (86 * Math.PI) / 180;
const EL1 = (-62 * Math.PI) / 180;

let shellCache = null;
/**
 * Inner hair surface by direction from SO: a low percentile of the distance of the hair points
 * (the guides' children at full resolution) in each direction cell, smoothed; cells without
 * hair stay empty (the scalloped lower edge), cells on the scalp hug it.
 */
function shellField(guides) {
  if (shellCache) return shellCache;
  const bins = Array.from({ length: SCOLS * SROWS }, () => []);
  const cell = (x, y, z) => {
    const dx = x - SO[0];
    const dy = y - SO[1];
    const dz = z - SO[2];
    const r = Math.hypot(dx, dy, dz);
    const el = Math.asin(dy / r);
    const az = Math.atan2(dx, dz);
    const ci = Math.round(((az + Math.PI) / (2 * Math.PI)) * SCOLS) % SCOLS;
    const ri = Math.round(((EL0 - el) / (EL0 - EL1)) * (SROWS - 1));
    if (ri < 0 || ri >= SROWS) return -1;
    return [ri * SCOLS + ci, r];
  };
  for (let gi = 0; gi < guides.length; gi++) {
    const G = guides[gi];
    if (G.fwd || G.line || G.drop) continue;
    const kids = guideChildren(G, gi, 5, 24, false);
    for (const ch of kids) {
      for (let k = 2; k <= 24; k++) {
        const c = cell(ch.pts[k * 3], ch.pts[k * 3 + 1], ch.pts[k * 3 + 2]);
        if (c === -1) continue;
        bins[c[0]].push(c[1]);
      }
    }
  }
  // Where the locks that cover a direction run (round 9): the solid mass stays under them.
  const cover = new Float32Array(SCOLS * SROWS);
  const rho = new Float32Array(SCOLS * SROWS);
  const skin = new Float32Array(SCOLS * SROWS);
  const has = new Uint8Array(SCOLS * SROWS);
  for (let ri = 0; ri < SROWS; ri++) {
    const el = EL0 + (EL1 - EL0) * (ri / (SROWS - 1));
    for (let ci = 0; ci < SCOLS; ci++) {
      const az = (ci / SCOLS) * 2 * Math.PI - Math.PI;
      const d = [Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)];
      const t = shootInward(SO[0], SO[1], SO[2], d[0], d[1], d[2], 240);
      const i = ri * SCOLS + ci;
      skin[i] = t;
      const b = bins[i];
      const sp = [SO[0] + d[0] * t, SO[1] + d[1] * t, SO[2] + d[2] * t];
      const onScalp = t > 0 && hairRootMask(sp[0], sp[1], sp[2]) > 0.7;
      if (b.length >= 6) {
        b.sort((x, y) => x - y);
        // (Round 7: fuller over the top, so no daylight shows under the crown's locks.)
        rho[i] = b[Math.floor(b.length * (0.25 + 0.2 * sstep(30, 70, SO[1] + d[1] * b[b.length >> 1])))];
        cover[i] = b[Math.floor(b.length * 0.4)];
        has[i] = 1;
      } else if (onScalp) {
        rho[i] = t + 1;
        has[i] = 1;
      }
    }
  }
  // Smooth over filled neighbours (twice), never inside the skin.
  for (let pass = 0; pass < 2; pass++) {
    const nr = rho.slice();
    for (let ri = 0; ri < SROWS; ri++) {
      for (let ci = 0; ci < SCOLS; ci++) {
        const i = ri * SCOLS + ci;
        if (!has[i]) continue;
        let s = 0;
        let w = 0;
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const r2 = ri + dr;
            if (r2 < 0 || r2 >= SROWS) continue;
            const j = r2 * SCOLS + ((ci + dc + SCOLS) % SCOLS);
            if (!has[j]) continue;
            const ww = dr === 0 && dc === 0 ? 2 : 1;
            s += rho[j] * ww;
            w += ww;
          }
        }
        nr[i] = s / w;
      }
    }
    rho.set(nr);
  }
  for (let i = 0; i < rho.length; i++) if (has[i] && skin[i] > 0) rho[i] = Math.max(rho[i] - 3, skin[i] + 0.8);
  // Edge cells (a missing neighbour) tuck in halfway to the skin: no hard rim under the cards.
  const edge = new Uint8Array(rho.length);
  for (let ri = 0; ri < SROWS; ri++) {
    for (let ci = 0; ci < SCOLS; ci++) {
      const i = ri * SCOLS + ci;
      if (!has[i]) continue;
      for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const r2 = ri + dr;
        if (r2 < 0 || r2 >= SROWS) continue;
        if (!has[r2 * SCOLS + ((ci + dc + SCOLS) % SCOLS)]) edge[i] = 1;
      }
    }
  }
  // Which cells lie over the scalp (the near levels draw only these: a cap under the hair; the
  // far levels add the skirt down the sides and the back).
  const scalp = new Uint8Array(rho.length);
  for (let ri = 0; ri < SROWS; ri++) {
    const el = EL0 + (EL1 - EL0) * (ri / (SROWS - 1));
    for (let ci = 0; ci < SCOLS; ci++) {
      const i = ri * SCOLS + ci;
      const az = (ci / SCOLS) * 2 * Math.PI - Math.PI;
      const t = skin[i];
      if (t <= 0) continue;
      const x = SO[0] + Math.cos(el) * Math.sin(az) * t;
      const y = SO[1] + Math.sin(el) * t;
      const z = SO[2] + Math.cos(el) * Math.cos(az) * t;
      // The near cap stops above the nape (below it the hanging hair stands off the neck and
      // would show the cap's edge).
      scalp[i] = hairRootMask(x, y, z) > 0.3 && y > -22 ? 1 : 0;
    }
  }
  // Round 8: over the top the solid mass fills up to 4 mm under the locks' own surface (closer
  // in the part, a loose one: a shallow valley of hair, no bare line), so no sky and no scalp shows between the locks of the crown.
  for (let ri = 0; ri < SROWS; ri++) {
    const el = EL0 + (EL1 - EL0) * (ri / (SROWS - 1));
    for (let ci = 0; ci < SCOLS; ci++) {
      const i = ri * SCOLS + ci;
      if (!has[i] || !scalp[i] || edge[i]) continue;
      const az = (ci / SCOLS) * 2 * Math.PI - Math.PI;
      const w = sstep(42, 66, SO[1] + Math.sin(el) * skin[i]);
      if (w <= 0) continue;
      const p = [0, 0, 0];
      let r = skin[i];
      for (let it = 0; it < 6; it++) {
        p[0] = SO[0] + Math.cos(el) * Math.sin(az) * r;
        p[1] = SO[1] + Math.sin(el) * r;
        p[2] = SO[2] + Math.cos(el) * Math.cos(az) * r;
        // (Round 9: and only as fast as the first locks beside the part come up, never over them.)
        const open = sstep(0, 48, p[2] > WHORL[2] ? Math.abs(p[0] - partX(p[2])) : Math.hypot(p[0] - WHORL[0], p[2] - WHORL[2]));
        r += Math.max(0.8, hairHeight(p) * 0.92 * open - 4) - headSdf(p[0], p[1], p[2]);
      }
      let c = 0;
      let cn = 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const j = (ri + dr) * SCOLS + ((ci + dc + SCOLS) % SCOLS);
          if (!cover[j]) continue;
          const ww = dr || dc ? 1 : 3;
          c += cover[j] * ww;
          cn += ww;
        }
      }
      if (cn) r = Math.min(r, c / cn - 5);
      rho[i] += (Math.max(skin[i] + 0.8, r) - rho[i]) * w;
    }
  }
  // Edge cells: on the scalp they slide under the skin (the cap comes out from under it a cell
  // inside the hairline, never a rim); elsewhere they drop out (the skirt ends inside the cards'
  // cover) and the new edge tucks in halfway to the skin.
  for (let i = 0; i < rho.length; i++) {
    if (!edge[i]) continue;
    // On the scalp the cap's edge slides under the skin (no hard rim at the hairline).
    if (scalp[i] && skin[i] > 0) rho[i] = skin[i] - 1.5;
    else has[i] = 0;
  }
  for (let ri = 0; ri < SROWS; ri++) {
    for (let ci = 0; ci < SCOLS; ci++) {
      const i = ri * SCOLS + ci;
      if (!has[i] || skin[i] <= 0 || edge[i]) continue;
      let open = false;
      for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const r2 = ri + dr;
        if (r2 >= 0 && r2 < SROWS && !has[r2 * SCOLS + ((ci + dc + SCOLS) % SCOLS)]) open = true;
      }
      if (open) rho[i] = Math.max(skin[i] + 0.8, rho[i] - 0.5 * (rho[i] - skin[i]));
    }
  }
  shellCache = { rho, has, skin, scalp, edge };
  return shellCache;
}

/** Append the shell to the arrays; returns its triangle count. */
function buildShell(guides, A, fat) {
  const { rho, has, scalp, edge } = shellField(guides);
  const base = A.P.length / 3;
  const pos = [];
  for (let ri = 0; ri < SROWS; ri++) {
    const el = EL0 + (EL1 - EL0) * (ri / (SROWS - 1));
    for (let ci = 0; ci < SCOLS; ci++) {
      const az = (ci / SCOLS) * 2 * Math.PI - Math.PI;
      const i = ri * SCOLS + ci;
      // The far levels draw the shell fuller; near levels tuck the skirt 3 mm in under the locks.
      // Round 4: over the scalp the far levels stay close to it (no slab at the hairline; the
      // scalp layer and the locks carry the hairline), and the cap's edge stays under the skin.
      const front = Math.abs(az) < 1.3;
      const r = rho[i] + (edge[i] && scalp[i] ? 0 : fat ? (scalp[i] ? (front ? 1 : 2.5) : 6) : scalp[i] ? 0 : -3);
      pos.push([SO[0] + Math.cos(el) * Math.sin(az) * r, SO[1] + Math.sin(el) * r, SO[2] + Math.cos(el) * Math.cos(az) * r]);
    }
  }
  const at = (ri, ci) => pos[ri * SCOLS + ((ci + SCOLS) % SCOLS)];
  const nrm = [0, 0, 0];
  for (let ri = 0; ri < SROWS; ri++) {
    for (let ci = 0; ci < SCOLS; ci++) {
      const p = at(ri, ci);
      const a = at(ri, ci + 1);
      const b = at(ri, ci - 1);
      const c = at(Math.min(SROWS - 1, ri + 1), ci);
      const d = at(Math.max(0, ri - 1), ci);
      const du = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
      const dv = [c[0] - d[0], c[1] - d[1], c[2] - d[2]];
      nrm[0] = du[1] * dv[2] - du[2] * dv[1];
      nrm[1] = du[2] * dv[0] - du[0] * dv[2];
      nrm[2] = du[0] * dv[1] - du[1] * dv[0];
      norm(nrm);
      // Outward.
      if (nrm[0] * (p[0] - SO[0]) + nrm[1] * (p[1] - SO[1]) + nrm[2] * (p[2] - SO[2]) < 0) {
        nrm[0] = -nrm[0];
        nrm[1] = -nrm[1];
        nrm[2] = -nrm[2];
      }
      A.P.push(p[0], p[1], p[2]);
      A.N.push(nrm[0], nrm[1], nrm[2]);
      A.UV.push(SHELL_U, ri / (SROWS - 1));
      // Tangent: down the hair (toward the next row).
      const tl = Math.hypot(dv[0], dv[1], dv[2]) || 1;
      A.T.push(dv[0] / tl, dv[1] / tl, dv[2] / tl);
      const sc = fat ? 1.25 : 1.15;
      A.C.push(SHELL[0] * sc, SHELL[1] * sc, SHELL[2] * sc);
      A.AO.push(0.6);
      A.ID.push(ci);
      const s = ri / (SROWS - 1);
      A.SW.push(0.25 * s * s, ci * 0.4);
      A.D.push(shade(p));
      A.RF.push(0);
      strapPress(p[0], p[1], p[2], cPr);
      A.PR.push(cPr[0], cPr[1], cPr[2]);
    }
  }
  let tris = 0;
  // (Round 11: the pole closed; the ring round it lay open as a small hole in the crown.)
  for (let ci = 1; ci < SCOLS - 1; ci++) {
    if (!(has[0] && has[ci] && has[ci + 1])) continue;
    A.I.push(base, base + ci, base + ci + 1);
    tris++;
  }
  for (let ri = 0; ri < SROWS - 1; ri++) {
    for (let ci = 0; ci < SCOLS; ci++) {
      const i00 = ri * SCOLS + ci;
      const i01 = ri * SCOLS + ((ci + 1) % SCOLS);
      const i10 = (ri + 1) * SCOLS + ci;
      const i11 = (ri + 1) * SCOLS + ((ci + 1) % SCOLS);
      if (!(has[i00] && has[i01] && has[i10] && has[i11])) continue;
      // Near levels: the skirt from the ears back (beside the face its edge would show).
      const azc = ((ci + 0.5) / SCOLS) * 2 * Math.PI - Math.PI;
      if (!fat && !(scalp[i00] && scalp[i01] && scalp[i10] && scalp[i11])) {
        if (Math.abs(azc) < 1.45) continue;
      }
      // Far levels: over the front of the scalp the cap stops a cell inside the hairline (its edge read
      // as a slab on the forehead; the scalp layer carries the hairline there).
      if (fat && Math.abs(azc) < 1.2 && (scalp[i00] || scalp[i01] || scalp[i10] || scalp[i11]) && (edge[i00] || edge[i01] || edge[i10] || edge[i11])) continue;
      // Outward winding (checked against the normal in the tests).
      A.I.push(base + i00, base + i01, base + i10, base + i01, base + i11, base + i10);
      tris += 2;
    }
  }
  return tris;
}

// --- Scalp layer (round 4 fix) ----------------------------------------------------------------
const SCALP_LIFT = 1.8;
/**
 * A fine layer of hair lying on the scalp, 1.8 mm over the skin: coverage from scalpCover (a
 * soft, uneven 11 mm edge at the hairline, the sideburn, round the ear and at the nape), its
 * tangent along the flow field. The shader draws it as fine strands that thin out toward the
 * edge, so the hairline is hair, not the edge of a cap or the face's paint. Returns triangles.
 */
function buildScalp(A, cols, rows) {
  const base = A.P.length / 3;
  const el0 = (88 * Math.PI) / 180;
  const el1 = (-66 * Math.PI) / 180;
  const cov = new Float32Array(cols * rows);
  const ok = new Uint8Array(cols * rows);
  const n = [0, 0, 0];
  const fl = [0, 0, 0];
  for (let ri = 0; ri < rows; ri++) {
    const el = el0 + (el1 - el0) * (ri / (rows - 1));
    for (let ci = 0; ci < cols; ci++) {
      const az = (ci / cols) * 2 * Math.PI - Math.PI;
      const d = [Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)];
      const t = shootInward(SO[0], SO[1], SO[2], d[0], d[1], d[2], 240);
      const i = ri * cols + ci;
      let p = [SO[0], SO[1], SO[2]];
      if (t > 0) {
        p = [SO[0] + d[0] * t, SO[1] + d[1] * t, SO[2] + d[2] * t];
        // Round 5: the height over the root line (mm); the shader adds each hair's own unevenness.
        cov[i] = scalpLineD(p[0], p[1], p[2]);
        ok[i] = 1;
      }
      headGrad(p[0], p[1], p[2], n);
      flowDir(p, n, fl);
      // On the steep forehead and temples the sweep's "back" lies along the normal: the hairs
      // there grow up off the hairline (round 4: no sideways dashes along the front line).
      {
        const up = 1.4 * sstep(0.2, 0.75, n[2]) * sstep(20, 50, p[1]);
        fl[1] += up;
        const dn = fl[0] * n[0] + fl[1] * n[1] + fl[2] * n[2];
        for (let j = 0; j < 3; j++) fl[j] -= n[j] * dn;
        const l = Math.hypot(fl[0], fl[1], fl[2]) || 1;
        for (let j = 0; j < 3; j++) fl[j] /= l;
      }
      // Slant of the hairs against the meridian (round 5): the shader draws them along
      // across - slope * along, so they sweep up and back away from the part instead of
      // standing as parallel verticals.
      const eac = [Math.cos(az), 0, -Math.sin(az)];
      const eal = [Math.sin(el) * Math.sin(az), -Math.cos(el), Math.sin(el) * Math.cos(az)];
      const fa = fl[0] * eac[0] + fl[2] * eac[2];
      const fb = fl[0] * eal[0] + fl[1] * eal[1] + fl[2] * eal[2];
      const slope = Math.max(-1.3, Math.min(1.3, fa / (Math.abs(fb) < 0.3 ? Math.sign(fb || 1) * 0.3 : fb)));
      A.P.push(p[0] + n[0] * SCALP_LIFT, p[1] + n[1] * SCALP_LIFT, p[2] + n[2] * SCALP_LIFT);
      A.N.push(n[0], n[1], n[2]);
      // Strand frame for the shader (mm): along the meridians (up the forehead, back over the top,
      // down the sides and the back, as the groom flows) and across them.
      const rr = t > 0 ? t : 90;
      A.UV.push(SHELL_U, (-el * rr) / 100);
      A.T.push(fl[0], fl[1], fl[2]);
      const c = sstep(-1.5, 8, cov[i]);
      A.C.push(SCALP[0] * (0.85 + 0.15 * c), SCALP[1] * (0.85 + 0.15 * c), SCALP[2] * (0.85 + 0.15 * c));
      A.AO.push(0.55);
      A.ID.push(KIND_SCALP - ci);
      A.SW.push(0, az * rr * Math.cos(el));
      A.D.push(cov[i]);
      A.RF.push(slope);
      A.PR.push(0, 0, 0);
    }
  }
  let tris = 0;
  for (let ri = 0; ri < rows - 1; ri++) {
    for (let ci = 0; ci < cols; ci++) {
      const i00 = ri * cols + ci;
      const i01 = ri * cols + ((ci + 1) % cols);
      const i10 = (ri + 1) * cols + ci;
      const i11 = (ri + 1) * cols + ((ci + 1) % cols);
      if (!(ok[i00] && ok[i01] && ok[i10] && ok[i11])) continue;
      if (Math.max(cov[i00], cov[i01], cov[i10], cov[i11]) < -9) continue;
      A.I.push(base + i00, base + i01, base + i10, base + i01, base + i11, base + i10);
      tris += 2;
    }
  }
  return tris;
}

/** Signed distance check helper for tests: how far a point is outside the head field. */
export function hairClearance(x, y, f) {
  return headSdf(x, y, f);
}
