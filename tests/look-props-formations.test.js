import { describe, it, expect } from 'vitest';
import * as HF from '../src/world/heightfield.js';
import { planLandmarks, shapeFormation, buildFormationGeometry } from '../src/world/scatter.js';
import { hardnessLod } from '../src/world/rockLook/formationShape.js';
import { hardnessAt, strataY } from '../src/world/rockMaterial.js';

const world = { heightAt: HF.heightAt, normalAt: HF.normalAt, surfaceAt: HF.surfaceAt, rockDistance: HF.rockDistance, regionAt: HF.regionAt };
const run = (g) => {
  let r = g.next();
  while (!r.done) r = g.next();
  return r.value;
};
const specs = run(planLandmarks(world));

/** v2-props review 2: indices welded by position (crease normals give a vertex copies). */
function weld(geo) {
  const p = geo.attributes.position.array;
  const at = new Map();
  const w = new Int32Array(p.length / 3);
  for (let v = 0; v < w.length; v++) {
    const k = `${p[v * 3]},${p[v * 3 + 1]},${p[v * 3 + 2]}`;
    let c = at.get(k);
    if (c === undefined) at.set(k, (c = v));
    w[v] = c;
  }
  return geo.index.array.map((i) => w[i]);
}

/** Edge use counts of an indexed geometry, restricted to edges whose both ends pass `ok`. */
function edgeStats(geo, ok) {
  const idx = weld(geo);
  const rk = geo.attributes.aRock.array;
  const p = geo.attributes.position.array;
  const uses = new Map();
  for (let t = 0; t < idx.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = idx[t + e];
      const b = idx[t + ((e + 1) % 3)];
      if (rk[a * 4 + 3] < 0 || rk[b * 4 + 3] < 0) continue; // apron
      if (!ok(p, a) || !ok(p, b)) continue;
      const k = a < b ? a * 4294967296 + b : b * 4294967296 + a;
      uses.set(k, (uses.get(k) ?? 0) + 1);
    }
  }
  let open = 0;
  let multi = 0;
  for (const n of uses.values()) {
    if (n === 1) open++;
    else if (n > 2) multi++;
  }
  return { edges: uses.size, open, multi };
}

describe('look-props formations (P1a)', () => {
  it('box-filters hardness to the window and matches the LUT for a tiny window', () => {
    let sumDiff = 0;
    let n = 0;
    for (let y = -50; y < 300; y += 0.37) {
      const sy = strataY(120, y, -40);
      const h = hardnessAt(0, 120, y, -40);
      const m = h.macro;
      const lod = hardnessLod(0, sy, 0.05).macro;
      sumDiff += Math.abs(lod - m);
      n++;
    }
    expect(sumDiff / n).toBeLessThan(0.05);
    // A wide window is smooth: neighbouring samples differ little.
    let jump = 0;
    let prev = hardnessLod(0, 0, 6).macro;
    for (let sy = 0.25; sy < 260; sy += 0.25) {
      const v = hardnessLod(0, sy, 6).macro;
      jump = Math.max(jump, Math.abs(v - prev));
      prev = v;
    }
    expect(jump).toBeLessThan(0.06);
  });

  const picks = [];
  for (const kind of ['butte', 'tower', 'spire', 'fin']) {
    const free = specs.filter((s) => s.kind === kind && !s.wrap);
    if (free[0]) picks.push(free[0]);
  }
  const wraps = specs.filter((s) => s.wrap);
  picks.push(wraps[0], wraps[Math.floor(wraps.length / 2)]);

  for (const spec of picks.slice(0, 6)) {
    it(`${spec.kind} ${spec.wrap ? 'wrap' : 'free'} @${Math.round(spec.x)},${Math.round(spec.z)}: closed, solid mesh at every LOD`, { timeout: 60000 }, () => {
      const shape = run(shapeFormation(world, spec));
      for (const lod of [0, 1, 2]) {
        const geo = run(buildFormationGeometry(world, shape, lod));
        // Above the apron line and below the grid top every edge has exactly two triangles.
        let lo = shape.baseY;
        for (let k = 0; k < shape.talus.length; k++) lo = Math.max(lo, shape.gBase[k] + shape.talus[k] + 6);
        lo = Math.min(lo, (shape.baseY + shape.topY) / 2);
        const hi = shape.topY - 2;
        const A = shape.talus.length;
        const footAt = (x, z) => {
          let t = ((Math.atan2(z - spec.z, x - spec.x) / (2 * Math.PI)) * A + A) % A;
          const i = Math.floor(t) % A;
          const j = (i + 1) % A;
          t -= Math.floor(t);
          return Math.max(shape.gBase[i] + shape.talus[i], shape.gBase[j] + shape.talus[j]) + 4;
        };
        const s = edgeStats(geo, (p, v) => p[v * 3 + 1] > footAt(p[v * 3], p[v * 3 + 2]) && p[v * 3 + 1] < hi);
        expect(s.edges).toBeGreaterThan(100);
        // No open borders (holes); surface-nets saddles (an edge shared by four triangles,
        // closed but pinched) stay rare.
        expect(s.open / s.edges).toBeLessThan(0.0005);
        expect(s.multi / s.edges).toBeLessThan(0.015);
        // No tiny loose pieces: every triangle belongs to a piece of 40 or more.
        const idx = weld(geo);
        const parent = new Int32Array(geo.attributes.position.count).map((_, i) => i);
        const find = (i) => {
          while (parent[i] !== i) i = parent[i] = parent[parent[i]];
          return i;
        };
        for (let t = 0; t < idx.length; t += 3) {
          parent[find(idx[t + 1])] = find(idx[t]);
          parent[find(idx[t + 2])] = find(idx[t]);
        }
        const size = new Map();
        for (let t = 0; t < idx.length; t += 3) size.set(find(idx[t]), (size.get(find(idx[t])) ?? 0) + 1);
        for (const n of size.values()) expect(n).toBeGreaterThanOrEqual(40);
        // Normals point out of the rock: a step along the inward normal stays near the wall.
        const n = geo.attributes.normal.array;
        let ok = 0;
        let cnt = 0;
        const p = geo.attributes.position.array;
        const rk = geo.attributes.aRock.array;
        for (let v = 0; v < p.length / 3; v += 7) {
          if (rk[v * 4 + 3] < 0 || p[v * 3 + 1] < lo) continue;
          cnt++;
          const ox = p[v * 3] - spec.x;
          const oz = p[v * 3 + 2] - spec.z;
          if (Math.abs(n[v * 3 + 1]) > 0.6 || n[v * 3] * ox + n[v * 3 + 2] * oz > -0.2 * Math.hypot(ox, oz)) ok++;
        }
        expect(ok / Math.max(1, cnt)).toBeGreaterThan(0.78);
      }
    });
  }
});
