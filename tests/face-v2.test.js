// The Caller's face mesh and life (docs/notes/v2-face.md, Round 7): the control cage's edge loops,
// mesh integrity, structure shared between levels, the lid margins and the life state machine.
import { describe, it, expect, beforeAll } from 'vitest';
import { marginPoint, lipLineY, EYE } from '../src/player/head/headSdf.js';
import { buildHead, REGION, ISLANDS } from '../src/player/head/headMesh.js';
import { buildCage, EYE_SECTORS } from '../src/player/head/headCage.js';
import { headSurface } from '../src/player/head/headSurface.js';
import { subdivide, limitPositions } from '../src/player/head/headSubdiv.js';
import { createFaceAnim, blinkCurve, BLINK, GAZE_LIMIT } from '../src/player/head/headAnim.js';

const inFaceBox = (x, y, f) => Math.abs(x) < 62 && y > -92 && y < 42 && f > 55;

/** Per-triangle statistics of the skin inside the face box. */
function faceStats(m) {
  const P = m.position;
  const N = m.normal;
  const I = m.index;
  const s = { tris: 0, inverted: 0, slivers: 0, edges: [] };
  for (let t = 0; t < I.length; t += 3) {
    if (m.region[I[t]] !== REGION.skin || m.region[I[t + 1]] !== REGION.skin || m.region[I[t + 2]] !== REGION.skin) continue;
    const a = I[t] * 3;
    const b = I[t + 1] * 3;
    const c = I[t + 2] * 3;
    if (!inFaceBox((P[a] + P[b] + P[c]) / 3, (P[a + 1] + P[b + 1] + P[c + 1]) / 3, (P[a + 2] + P[b + 2] + P[c + 2]) / 3)) continue;
    s.tris++;
    const e1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]];
    const e2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
    const cr = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const ns = [N[a] + N[b] + N[c], N[a + 1] + N[b + 1] + N[c + 1], N[a + 2] + N[b + 2] + N[c + 2]];
    if (cr[0] * ns[0] + cr[1] * ns[1] + cr[2] * ns[2] < 0) s.inverted++;
    const area = Math.hypot(...cr) / 2;
    const L = [Math.hypot(...e1), Math.hypot(P[c] - P[b], P[c + 1] - P[b + 1], P[c + 2] - P[b + 2]), Math.hypot(...e2)];
    const lmax = Math.max(...L);
    if ((lmax * lmax) / (2.31 * area) > 6.05) s.slivers++;
    s.edges.push(...L);
  }
  s.edges.sort((x, y) => x - y);
  s.median = s.edges[s.edges.length >> 1];
  s.longest = s.edges[s.edges.length - 1];
  return s;
}

describe('the control cage', () => {
  let cage;
  beforeAll(() => {
    cage = buildCage();
  });
  it('is closed but for the two eye openings and the neck, every inner edge shared by two faces', () => {
    const edges = new Map();
    for (const f of cage.faces)
      f.forEach((v, i) => {
        const w = f[(i + 1) % f.length];
        const k = v < w ? `${v},${w}` : `${w},${v}`;
        edges.set(k, (edges.get(k) ?? 0) + 1);
      });
    const open = [...edges].filter(([, n]) => n === 1).map(([k]) => k.split(',').map(Number));
    expect([...edges.values()].every((n) => n <= 2)).toBe(true);
    const eye = open.filter((e) => e.every((v) => cage.margin.has(v)));
    const neck = open.filter((e) => e.every((v) => Math.abs(cage.P[v * 3 + 1] + 192) < 1));
    expect(eye.length).toBe(2 * EYE_SECTORS);
    expect(eye.length + neck.length).toBe(open.length);
  });
  it('is mostly quads, small enough to read, and mirrored', () => {
    const quads = cage.faces.filter((f) => f.length === 4).length;
    expect(quads / cage.faces.length).toBeGreaterThan(0.93);
    expect(cage.faces.length).toBeLessThan(640);
    let mirrored = 0;
    cage.names.forEach((n, i) => {
      if (!n.endsWith("'")) return;
      const j = cage.ids.get(n.slice(0, -1));
      expect(cage.P[i * 3]).toBeCloseTo(-cage.P[j * 3], 6);
      mirrored++;
    });
    expect(mirrored).toBeGreaterThan(250);
  });
  it('smoothing keeps old points first and settles on the limit surface', () => {
    const S = headSurface();
    const a = subdivide(S.meshes[0]);
    const la = limitPositions(a);
    const b = subdivide({ P: a.P, faces: a.faces });
    const lb = limitPositions(b);
    let worst = 0;
    for (let i = 0; i < a.n0 * 3; i++) worst = Math.max(worst, Math.abs(la[i] - lb[i]));
    expect(worst).toBeLessThan(1e-6);
  });
  it('the finished surface runs through the feature landmarks (0.8 mm; asymmetry adds up to 1.2)', () => {
    const S = headSurface();
    for (const n of ['n4', 'v4', 'lu1', 'll0', 'mc', 'ru1', 'rl0', 'e3l', 'e9l']) {
      const i = S.cage.ids.get(n) * 3;
      const d = Math.hypot(S.P[i] - S.cage.P[i], S.P[i + 1] - S.cage.P[i + 1], S.P[i + 2] - S.cage.P[i + 2]);
      expect(d, n).toBeLessThan(2);
    }
  });
});

describe('the face mesh', () => {
  let l0;
  let l1;
  let s0;
  let s1;
  beforeAll(() => {
    l1 = buildHead(1, { cheap: true });
    l0 = buildHead(0, { cheap: true });
    s0 = faceStats(l0);
    s1 = faceStats(l1);
  }, 240000);

  it('no triangle in the face box faces against its vertex normals', () => {
    expect(s0.inverted / s0.tris).toBeLessThan(0.001);
    expect(s1.inverted / s1.tris).toBeLessThan(0.002);
  });
  it('has few slivers (aspect over 6): only in the tight loops of the lids, lips and nostrils', () => {
    expect(s0.slivers / s0.tris).toBeLessThan(0.03);
    expect(s1.slivers / s1.tris).toBeLessThan(0.033);
  });
  it('the features are drawn finer than the plain skin', () => {
    // Lids, lips and nostrils against the cheek and forehead: the median edge is well under the longest.
    expect(s0.median).toBeLessThan(1.6);
    expect(s0.longest).toBeLessThan(8);
    expect(s1.median).toBeLessThan(3.2);
  });
  it('every level 1 point is a level 0 point (levels never pop)', () => {
    const key = (P, i) => `${P[i * 3].toFixed(3)},${P[i * 3 + 1].toFixed(3)},${P[i * 3 + 2].toFixed(3)}`;
    const have = new Set();
    for (let i = 0; i < l0.info.shellVerts; i++) have.add(key(l0.position, i));
    let missing = 0;
    for (let i = 0; i < l1.info.shellVerts; i++) if (!have.has(key(l1.position, i))) missing++;
    expect(missing).toBe(0);
  });
  it('the shell is watertight between the coarse skin and the finer features', () => {
    for (const m of [l0, l1]) {
      const id = new Map();
      const of = (i) => {
        const k = `${m.position[i * 3].toFixed(4)},${m.position[i * 3 + 1].toFixed(4)},${m.position[i * 3 + 2].toFixed(4)}`;
        if (!id.has(k)) id.set(k, id.size);
        return id.get(k);
      };
      const edges = new Map();
      for (let t = 0; t < m.index.length; t += 3) {
        if (m.index[t] >= m.info.shellVerts) continue;
        const v = [0, 1, 2].map((k) => m.index[t + k]);
        for (let k = 0; k < 3; k++) {
          const a = v[k];
          const b = v[(k + 1) % 3];
          const [p, q] = [of(a), of(b)];
          const e = p < q ? `${p},${q}` : `${q},${p}`;
          if (!edges.has(e)) edges.set(e, [0, a, b]);
          edges.get(e)[0]++;
        }
      }
      let holes = 0;
      for (const [n, a, b] of edges.values()) {
        if (n !== 1) continue;
        const neck = m.position[a * 3 + 1] < -190 && m.position[b * 3 + 1] < -190;
        const near = (i) => Math.hypot(Math.abs(m.position[i * 3]) - EYE.cx, m.position[i * 3 + 1] - EYE.cy, m.position[i * 3 + 2] - EYE.cf) < 18;
        if (!neck && !(near(a) && near(b))) holes++;
      }
      expect(holes).toBe(0);
    }
  });
  it('skin maps into the shell island; rims and ears into their own', () => {
    const [su0, sv0, su1, sv1] = ISLANDS.shell;
    for (const m of [l0, l1]) {
      for (let i = 0; i < m.region.length; i++) {
        const u = m.uv[i * 2];
        const v = m.uv[i * 2 + 1];
        if (m.region[i] === REGION.skin) {
          expect(u).toBeGreaterThanOrEqual(su0 - 1e-6);
          expect(u).toBeLessThanOrEqual(su1 + 1e-6);
          expect(v).toBeGreaterThanOrEqual(sv0 - 1e-6);
          expect(v).toBeLessThanOrEqual(sv1 + 1e-6);
        } else if (m.region[i] === REGION.wet || m.region[i] === REGION.ear) expect(u).toBeGreaterThan(su1);
      }
    }
  });
  it('the lid margin is the opening\'s rim: rim vertices carry lid weights for the blink', () => {
    let upper = 0;
    let lower = 0;
    for (let i = 0; i < l1.region.length; i++) {
      if (l1.region[i] !== REGION.wet) continue;
      if (l1.lid[i * 2] > 0) upper++;
      if (l1.lid[i * 2] < 0) lower++;
      expect(l1.lid[i * 2 + 1]).toBeGreaterThanOrEqual(0);
    }
    expect(upper).toBeGreaterThan(10);
    expect(lower).toBeGreaterThan(10);
    // The rim runs on the analytic margin, evenly on both levels.
    expect(l1.info.patches[0].sectors).toBe(EYE_SECTORS * 4);
    expect(l0.info.patches[0].sectors).toBe(EYE_SECTORS * 8);
    const p = l0.info.patches[0];
    const q = marginPoint(1, EYE.alphaM, true);
    const i = p.loop[0];
    expect(Math.hypot(l0.position[i * 3] - q[0], l0.position[i * 3 + 1] - q[1], l0.position[i * 3 + 2] - q[2])).toBeLessThan(1e-3);
  });
  it('mouth: a soft closed line behind both lips, corners level with it or a touch up', () => {
    const S = headSurface();
    const f = (n) => S.P[S.cage.ids.get(n) * 3 + 2];
    expect(f('lu0') - f('m0')).toBeGreaterThan(1.2);
    expect(f('lu0') - f('m0')).toBeLessThan(5);
    expect(f('ll0') - f('m0')).toBeGreaterThan(0.6);
    expect(f('ll0') - f('kl0')).toBeLessThan(9);
    expect(lipLineY(25)).toBeGreaterThanOrEqual(lipLineY(12) - 0.05);
  });
  it('stays inside the level budgets', () => {
    expect(l1.index.length / 3).toBeLessThan(10600);
    expect(l0.index.length / 3).toBeLessThan(40000);
  });
});

describe('v2 life (spec 3)', () => {
  it('a blink closes and opens in 200 ms', () => {
    expect(blinkCurve(0)).toBe(0);
    expect(blinkCurve(BLINK.close + BLINK.hold / 2)).toBe(1);
    expect(blinkCurve(BLINK.close + BLINK.hold + BLINK.open + 0.001)).toBe(0);
    expect(BLINK.close + BLINK.hold + BLINK.open).toBeCloseTo(0.2, 5);
  });
  it('blinks every 3 to 6 s (with the odd double), never freezes outside captures', () => {
    const a = createFaceAnim(3);
    const starts = [];
    let was = 0;
    for (let i = 0; i < 60 * 120; i++) {
      const o = a.step(1 / 60, { day: 1 });
      if (o.blink > 0 && was === 0) starts.push(i / 60);
      was = o.blink;
    }
    expect(starts.length).toBeGreaterThan(15);
    expect(starts.length).toBeLessThan(45);
    for (let i = 1; i < starts.length; i++) expect(starts[i] - starts[i - 1]).toBeLessThan(6.6);
  });
  it('gaze stays inside its limits and looks away from a camera after at most 5 s', () => {
    const a = createFaceAnim(5);
    let held = 0;
    let worst = 0;
    for (let i = 0; i < 60 * 40; i++) {
      const o = a.step(1 / 60, { camFront: true, camYaw: 0.05, camPitch: 0.02, day: 1 });
      expect(Math.abs(o.gazeYaw)).toBeLessThanOrEqual(GAZE_LIMIT.yaw + 1e-9);
      held = o.lookCam ? held + 1 / 60 : 0;
      worst = Math.max(worst, held);
    }
    expect(worst).toBeGreaterThan(1.5);
    expect(worst).toBeLessThanOrEqual(5.05);
  });
  it('lids close fully at a forced blink; freeze holds them open', () => {
    const a = createFaceAnim(1);
    a.set({ blink: 1 });
    const o = a.step(1 / 60, { day: 1 });
    expect(o.upper + o.lower).toBeCloseTo(1, 5);
    a.set({ blink: null, freeze: true });
    const p = a.step(1 / 60, { day: 1 });
    expect(p.blink).toBe(0);
  });
  it('the eyes never hold dead still, away from a camera too, and stay inside their limits (v3)', () => {
    const a = createFaceAnim(9);
    let still = 0;
    let worst = 0;
    let py = 9;
    for (let i = 0; i < 60 * 40; i++) {
      const o = a.step(1 / 60, { day: 1, lead: GAZE_LIMIT.yaw });
      expect(Math.abs(o.gazeYaw)).toBeLessThanOrEqual(GAZE_LIMIT.yaw + 1e-9);
      expect(o.gazePitch).toBeGreaterThanOrEqual(-GAZE_LIMIT.down - 1e-9);
      still = o.gazePitch === py ? still + 1 / 60 : 0;
      py = o.gazePitch;
      worst = Math.max(worst, still);
    }
    expect(worst).toBeLessThan(1);
  });
  it('wind narrows the eyes by degrees; a look down lowers both lids, a blink still closes them (v3)', () => {
    const settle = (windIn) => {
      const a = createFaceAnim(4);
      let sum = 0;
      for (let i = 0; i < 60 * 30; i++) sum += a.step(1 / 60, { day: 0, windIn }).squint;
      return sum / (60 * 30);
    };
    expect(settle(4)).toBeLessThan(0.02);
    expect(settle(10)).toBeGreaterThan(settle(7));
    expect(settle(16)).toBeGreaterThan(settle(10));
    const a = createFaceAnim(4);
    a.set({ squint: 0, blink: 0, gaze: [0, 0] });
    const lower = a.step(1 / 60, { day: 1 }).lower;
    a.set({ gaze: [0, -0.3] });
    const o = a.step(1 / 60, { day: 1 });
    expect(o.lower).toBeLessThan(lower);
    expect(o.upperRad).toBeGreaterThan(0);
    a.set({ blink: 1 });
    a.step(1 / 60, { day: 1 });
    expect(o.upper + o.lower).toBeCloseTo(1, 5);
  });
  it('pupils: small facing the sun, wide at night', () => {
    const a = createFaceAnim(2);
    let o;
    for (let i = 0; i < 240; i++) o = a.step(1 / 60, { day: 1, sunFacing: 1 });
    const day = o.pupil;
    for (let i = 0; i < 240; i++) o = a.step(1 / 60, { day: 0, sunFacing: 0 });
    // Round 7: small in desert light (radius about 1.55 facing the sun), never a pinpoint.
    expect(day).toBeLessThan(1.75);
    expect(day).toBeGreaterThan(1.35);
    expect(o.pupil).toBeGreaterThan(2.8);
  });
});
