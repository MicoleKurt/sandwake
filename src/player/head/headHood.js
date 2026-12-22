/**
 * The Caller's hair under the raised storm hood (round 8): the game-camera groom, pressed flat
 * inside the cloth and the face wrap, and only what can be seen through the face opening (the
 * hairline, the temples and the locks in front of the ears). Built once in the bake worker from the
 * level 1 groom, so it costs nothing in the shader and about a quarter of the level's triangles.
 *
 * Pure module: millimetres in the head frame H (headSdf.js), no three.js.
 */
import { HOOD_KEYS } from '../body/forms.js';
import { headSdf, headGrad } from './headSdf.js';

/** Head centre in the rig (riderMesh.js HC), metres. */
const HC_Y = 1.635;
const HC_Z = -0.005;
/** The face wrap (riderMesh.js): its upper edge at the sides, and its radii, rig metres / mm. */
const WRAP = { y: 1.628, rx: 88, rf: 92 };
/** Below this height (rig metres) everything is behind the wrap. */
const CUT_Y = 1.596;

const sstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const ell = (a, rf, rx) => 1 / Math.hypot(Math.cos(a) / rf, Math.sin(a) / rx);

/**
 * Inner radius of the cloth (mm) from its own axis at rig height y and angle a (0 front), with the
 * axis' forward offset f0 in H: [radius, f0, half-gap of the opening]. Clear of the folds.
 */
export function hoodInner(y, a, out = [0, 0, 0]) {
  let i = 0;
  while (i < HOOD_KEYS.length - 2 && y < HOOD_KEYS[i + 1][1]) i++;
  const A = HOOD_KEYS[i];
  const B = HOOD_KEYS[i + 1];
  const t = Math.min(1, Math.max(0, (A[1] - y) / (A[1] - B[1])));
  const mix = (k) => A[k] + (B[k] - A[k]) * t;
  out[0] = ell(a, mix(3), mix(2)) * 1000 - 7;
  out[1] = (HC_Z - mix(4)) * 1000;
  out[2] = mix(5);
  // Down at the wrap the hair goes in under it.
  const w = 1 - sstep(WRAP.y, WRAP.y + 0.05, y);
  if (w > 0) out[0] += (Math.min(out[0], ell(a, WRAP.rf - out[1], WRAP.rx)) - out[0]) * w;
  return out;
}

/** @param {object} h a buildHair() level (typed arrays) @returns {object} the same shape, for the hood */
export function hoodHair(h) {
  const n = h.position.length / 3;
  const P = h.position.slice();
  const keep = new Uint8Array(n);
  const lim = [0, 0, 0];
  const g = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    let x = P[i * 3];
    let y = P[i * 3 + 1];
    let f = P[i * 3 + 2];
    const yr = HC_Y + y / 1000;
    hoodInner(yr, 0, lim);
    const a = Math.atan2(x, f - lim[1]);
    hoodInner(yr, a, lim);
    keep[i] = Math.abs(a) < lim[2] + 0.55 && yr > CUT_Y && yr < 1.765 ? 1 : 0;
    if (!keep[i]) continue;
    // Pressed: the last 26 mm of room take whatever stood outside, in the order it had.
    const r = Math.hypot(x, f - lim[1]);
    const soft = lim[0] - 26;
    const e = r - soft;
    if (e > 0) {
      const k = (soft + (26 * e) / (e + 26)) / r;
      x *= k;
      f = lim[1] + (f - lim[1]) * k;
    }
    // Flat on the head: half its standing height over the brow and temples, never in the skin.
    const d = headSdf(x, y, f);
    const want = d > 4 ? 4 + (d - 4) * 0.6 : Math.max(1.6, d);
    headGrad(x, y, f, g);
    P[i * 3] = x + g[0] * (want - d);
    P[i * 3 + 1] = y + g[1] * (want - d);
    P[i * 3 + 2] = f + g[2] * (want - d);
  }
  // Only the triangles in the opening, on a compact vertex list.
  const map = new Int32Array(n).fill(-1);
  const src = [];
  const idx = [];
  for (let t = 0; t < h.index.length; t += 3) {
    const [a, b, c] = [h.index[t], h.index[t + 1], h.index[t + 2]];
    if (!keep[a] || !keep[b] || !keep[c]) continue;
    for (const v of [a, b, c]) {
      if (map[v] < 0) {
        map[v] = src.length;
        src.push(v);
      }
      idx.push(map[v]);
    }
  }
  const take = (arr, w) => {
    const o = new Float32Array(src.length * w);
    for (let i = 0; i < src.length; i++) for (let k = 0; k < w; k++) o[i * w + k] = arr[src[i] * w + k];
    return o;
  };
  return {
    position: take(P, 3),
    normal: take(h.normal, 3),
    uv: take(h.uv, 2),
    color: take(h.color, 3),
    ao: take(h.ao, 1),
    tangent: take(h.tangent, 3),
    strand: take(h.strand, 1),
    // No wind inside the hood.
    sway: new Float32Array(src.length * 2),
    depth: take(h.depth, 1),
    press: take(h.press, 3),
    rootFade: take(h.rootFade, 1),
    index: Uint32Array.from(idx),
  };
}
