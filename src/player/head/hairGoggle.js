/**
 * The worn goggles against the new head (round 4 hair fix, docs/notes/v2-face.md): where the lens
 * frame sits so the cups seat on the orbits, and the strap's path, a flat band from the cups'
 * outer rims round the temples (on the skin), over the ears and round the back of the skull
 * just off the scalp, under the hair. Used by riderMesh.js (`// v2/face hook`). Pure; rig space
 * in metres out, H millimetres inside (x his right, y up, f forward).
 */
import { HC, shootInward } from './headSdf.js';

/** Lens frame origin (between the lenses), H mm: in front of the nose bridge (f 98), lashes clear. */
export const GOGGLE = { y: 2, f: 101, toe: 0.33, cupX: 32, cupHalfW: 21.5, cupDepth: 16, band: 1.2 };
const sstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** The worn frame's origin in rig space (m). */
export function wornGoggleOrigin(out = { x: 0, y: 0, z: 0 }) {
  out.x = HC.x;
  out.y = HC.y + GOGGLE.y / 1000;
  out.z = HC.z - GOGGLE.f / 1000;
  return out;
}

/** The outer back rim of a cup (H mm), where the strap leaves it. */
function attach(s) {
  const c = Math.cos(GOGGLE.toe);
  const sn = Math.sin(GOGGLE.toe);
  return [s * (GOGGLE.cupX + GOGGLE.cupHalfW * c), GOGGLE.y, GOGGLE.f - (GOGGLE.cupDepth * c + GOGGLE.cupHalfW * sn)];
}
const F0 = -9;
const A0 = (() => {
  const p = attach(1);
  return Math.atan2(p[0], p[2] - F0);
})();
/** Strap height (H mm) by angle from the front: level at the temples, rising over the ears. */
export function wornStrapY(a) {
  const aa = Math.min(Math.abs(a), 2 * Math.PI - Math.abs(a));
  return GOGGLE.y + 4 + 26 * sstep(0.55, 1.55, aa);
}
const R = new Map();
function skullR(a, y) {
  const k = `${Math.round(a * 200)}:${Math.round(y)}`;
  let r = R.get(k);
  if (r === undefined) {
    r = shootInward(0, y, F0, Math.sin(a), 0, Math.cos(a), 220);
    R.set(k, r);
  }
  return r;
}

/**
 * Strap path for the sweep (t 0..1 from his right cup round the back to his left), written into
 * out with out.set(x, y, z) in rig metres. It hugs the skull 1.2 mm off it (the band's half
 * thickness), so it bends round the temple and over the ear instead of running straight.
 */
export function wornStrapPath(t, out) {
  const a = A0 + (2 * Math.PI - 2 * A0) * t;
  const y = wornStrapY(a);
  const r = skullR(a, y) + GOGGLE.band;
  let x = Math.sin(a) * r;
  let yy = y;
  let f = F0 + Math.cos(a) * r;
  // Near the cups: blend from the cup's outer rim into the line on the skull.
  const side = Math.sin(a) >= 0 ? 1 : -1;
  const da = side > 0 ? a - A0 : 2 * Math.PI - A0 - a;
  const b = 1 - sstep(0, 0.28, da);
  if (b > 0) {
    const p = attach(side);
    x += (p[0] - x) * b;
    yy += (p[1] - yy) * b;
    f += (p[2] - f) * b;
  }
  return out.set(HC.x + x / 1000, HC.y + yy / 1000, HC.z - f / 1000);
}
