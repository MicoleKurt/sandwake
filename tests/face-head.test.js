// The Caller's head: the field the groom reads, the fit with the costume, the mesh levels, the
// groom's roots, the skin maps and the shader hooks (docs/notes/v2-face.md, Round 7).
import { describe, it, expect, beforeAll } from 'vitest';
import * as THREE from 'three';
import { headSdf, headGrad, shootInward, warp, lidAngles, marginBeta, EYE } from '../src/player/head/headSdf.js';
import { headSurface } from '../src/player/head/headSurface.js';
import { buildHead, LEVELS, REGION } from '../src/player/head/headMesh.js';
import { buildHair } from '../src/player/head/headHair.js';
import { shadeSkin, bakeSkin, PAL, hairCover, beardCover } from '../src/player/head/headTexture.js';
import { SKIN_ANCHORS } from '../src/player/head/headSkin.js';

const front = (y, x = 0) => {
  let f = 160;
  while (f > 0 && headSdf(x, y, f) > 0) f -= 0.1;
  return f;
};

describe('the field over the finished surface', () => {
  it('is zero on the skin (0.5 mm on average, 2.5 mm at worst in the creases), negative inside', () => {
    const S = headSurface();
    let sum = 0;
    let worst = 0;
    let n = 0;
    for (let i = 0; i < S.meshes[2].P.length / 3; i++) {
      if (S.inside[i] || S.margin.has(i)) continue;
      const d = Math.abs(headSdf(S.P[i * 3], S.P[i * 3 + 1], S.P[i * 3 + 2]));
      sum += d;
      worst = Math.max(worst, d);
      n++;
    }
    expect(sum / n).toBeLessThan(0.5);
    expect(worst).toBeLessThan(2.5);
    expect(headSdf(0, 10, 0)).toBeLessThan(-50);
    expect(headSdf(0, 10, 160)).toBeGreaterThan(30);
  }, 60000);
  it('grows steadily outward, so rays find the skin and gradients point out', () => {
    const t = shootInward(0, 30, 0, 0, 0, 1);
    expect(t).toBeGreaterThan(93);
    expect(t).toBeLessThan(102);
    const g = headGrad(0, 30, 98, [0, 0, 0]);
    expect(g[2]).toBeGreaterThan(0.9);
    const e = headGrad(74, 30, -10, [0, 0, 0]);
    expect(e[0]).toBeGreaterThan(0.9);
    let prev = headSdf(0, 40, 97);
    for (let f = 101; f < 150; f += 4) {
      const d = headSdf(0, 40, f);
      expect(d).toBeGreaterThan(prev);
      prev = d;
    }
  }, 60000);
  it('no face is a mirror image, and no offset is over 1.5 mm', () => {
    let worst = 0;
    let differ = 0;
    for (let x = 0; x <= 80; x += 4)
      for (let y = -120; y <= 120; y += 4)
        for (let f = -100; f <= 120; f += 8) {
          const a = [...warp(x, y, f)];
          const b = [...warp(-x, y, f)];
          worst = Math.max(worst, Math.hypot(...a), Math.hypot(...b));
          differ = Math.max(differ, Math.hypot(a[0] + b[0], a[1] - b[1], a[2] - b[2]));
        }
    expect(worst).toBeLessThanOrEqual(1.5);
    expect(differ).toBeGreaterThan(0.5);
  }, 60000);
});

describe('fit with the costume (spec 2.9)', () => {
  it('nose tip, lips and chin stay inside the face wrap; the skull inside the hood', () => {
    expect(front(-38)).toBeLessThanOrEqual(120);
    for (const y of [-60, -63, -66, -70, -74]) expect(front(y)).toBeLessThanOrEqual(104);
    for (const y of [-92, -96, -100, -104]) expect(front(y)).toBeLessThanOrEqual(100);
    let breadth = 0;
    for (let y = 0; y <= 80; y += 5)
      for (let f = -60; f <= 40; f += 5) {
        let x = 100;
        while (x > 0 && headSdf(x, y, f) > 0) x -= 0.25;
        breadth = Math.max(breadth, 2 * x);
      }
    expect(breadth).toBeLessThanOrEqual(154);
    let back = 0;
    while (back > -140 && headSdf(0, 8, back) < 0) back -= 0.25;
    expect(back).toBeGreaterThanOrEqual(-103);
  }, 60000);
});

describe('head mesh', () => {
  let l1;
  let l2;
  beforeAll(() => {
    l1 = buildHead(1);
    l2 = buildHead(2);
  }, 120000);
  it('builds finite geometry with valid indices at each level', () => {
    for (const m of [l1, l2]) {
      for (const a of [m.position, m.normal, m.uv, m.ao, m.curv]) for (const v of a) expect(Number.isFinite(v)).toBe(true);
      const n = m.region.length;
      for (const i of m.index) expect(i).toBeLessThan(n);
      for (let i = 0; i < m.normal.length; i += 3) expect(Math.hypot(m.normal[i], m.normal[i + 1], m.normal[i + 2])).toBeGreaterThan(0.5);
    }
  }, 60000);
  it('keeps the triangle budget of the levels it replaces (within 10%)', () => {
    expect(l1.index.length / 3).toBeLessThan(9600 * 1.1);
    // (Round 8: 140 more on level 2, for a chin that is round against the sky.)
    expect(l2.index.length / 3).toBeLessThan(2100 * 1.1 + 340);
  }, 60000);
  it('has two eye openings with lid rims on level 1, painted closed eyes on level 2', () => {
    expect(l1.info.patches.length).toBe(2);
    expect(l2.info.patches.length).toBe(0);
    const has = (m, r) => [...m.region].some((v) => v === r);
    expect(has(l1, REGION.wet)).toBe(true);
    expect(has(l1, REGION.eyeCap)).toBe(false);
    expect(has(l2, REGION.wet)).toBe(false);
    expect(has(l2, REGION.eyeCap)).toBe(true);
    for (const m of [l1, l2]) expect(has(m, REGION.ear)).toBe(true);
  }, 60000);
  it('lid rims end inside the eyeball and the margins stay open', () => {
    let deepest = 1e9;
    for (let i = 0; i < l1.region.length; i++) {
      if (l1.region[i] !== REGION.wet) continue;
      const x = l1.position[i * 3];
      const s = x >= 0 ? 1 : -1;
      deepest = Math.min(deepest, Math.hypot(x - s * EYE.cx, l1.position[i * 3 + 1] - EYE.cy, l1.position[i * 3 + 2] - EYE.cf));
    }
    expect(deepest).toBeLessThan(EYE.r - 0.3);
    expect(marginBeta(1, 0, true) - marginBeta(1, 0, false)).toBeGreaterThan(0.55);
    const la = lidAngles(1, EYE.cx, 0, EYE.cf + 12);
    expect(Math.abs(la[0])).toBeLessThan(0.1);
  }, 60000);
});

describe('groom', () => {
  it('cards stay off the scalp and inside the volume', () => {
    // tests/head-hair.test.js has the groom's own checks; here only: nothing deep in the head,
    // nothing far from it.
    const h = buildHair(2);
    expect(h.index.length).toBeGreaterThan(0);
    let inside = 0;
    for (let i = 0; i < h.position.length; i += 3) {
      const d = headSdf(h.position[i], h.position[i + 1], h.position[i + 2]);
      if (d < -1.5) inside++;
      // Round 7: 100 (was 90): the jaw and neck are slimmer, the hanging ends did not move.
      expect(d).toBeLessThan(100);
    }
    expect(inside / (h.position.length / 3)).toBeLessThan(0.1);
  }, 60000);
  it('hair grows on the scalp, not on the face', () => {
    expect(hairCover(0, 100, 30)).toBeGreaterThan(0.9);
    expect(hairCover(0, 20, 100)).toBe(0);
    expect(hairCover(30, -20, 80)).toBe(0);
  }, 60000);
});

describe('skin maps', () => {
  it('nose redder than the forehead; lips darker and redder than the cheek', () => {
    const c = [0, 0, 0];
    const hr = [0, 0, 0];
    shadeSkin(0, -37, 111, 0, 0, 1, REGION.skin, 1, c, hr);
    const nose = [...c];
    shadeSkin(0, 50, 94, 0, 0.3, 0.95, REGION.skin, 1, c, hr);
    const brow = [...c];
    expect(nose[0] / nose[1]).toBeGreaterThan(brow[0] / brow[1]);
    shadeSkin(0, -71, 98, 0, 0, 1, REGION.skin, 1, c, hr);
    const lip = [...c];
    expect(hr[1]).toBeLessThan(0.62);
    shadeSkin(40, -33, 80, 0.5, 0, 0.85, REGION.skin, 1, c, hr);
    expect(lip[1]).toBeLessThan(c[1]);
    expect(lip[0] / lip[1]).toBeGreaterThan(c[0] / c[1]);
  }, 60000);
  it('the beard covers the jaw, chin and upper lip, never the lips, cheekbones or nose', () => {
    expect(beardCover(0, -98, 94, 0)).toBeGreaterThan(0.8);
    expect(beardCover(12, -53.5, 93, 0)).toBeGreaterThan(0.6);
    expect(beardCover(48, -84, 45, 0)).toBeGreaterThan(0.7);
    expect(beardCover(0, -70, 98, 0)).toBeLessThan(0.02);
    expect(beardCover(48, -25, 72, 0)).toBe(0);
    expect(beardCover(0, -36, 112, 0)).toBe(0);
  });
  it('no zone of plain skin is painted more than 15% darker than the mean (form comes from light)', () => {
    const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    const c = [0, 0, 0];
    const hr = [0, 0, 0];
    const pts = [[0, 40, 96], [30, 35, 90], [44, -26, 76], [40, -40, 78], [30, -20, 82], [0, -20, 105], [55, -15, 65]];
    const L = pts.map(([x, y, f]) => {
      let s = 0;
      for (let i = 0; i < 25; i++) {
        shadeSkin(x + (i % 5) - 2, y + Math.floor(i / 5) - 2, f, 0, 0, 1, REGION.skin, 1, c, hr);
        s += lum(c) / 25;
      }
      return s;
    });
    const mean = L.reduce((a, b) => a + b) / L.length;
    for (const v of L) expect(v / mean).toBeGreaterThan(0.85);
  });
  it('bakes a finite atlas whose mean skin tone stays near the body palette', () => {
    const l2 = buildHead(2);
    const t = bakeSkin(l2, 128);
    expect(t.albedo.length).toBe(128 * 128 * 4);
    // Mean over the face's middle (the shell island is 0.8 wide, the axis at its centre).
    let r = 0;
    let n = 0;
    for (let y = 40; y < 90; y++)
      for (let x = 32; x < 70; x++) {
        r += t.albedo[(y * 128 + x) * 4];
        n++;
      }
    expect(Math.abs(r / n / 255 - 0x8d / 255)).toBeLessThan(0.2);
    for (const v of PAL.ref) expect(v).toBeGreaterThan(0);
  }, 60000);
});

describe('shader hooks', () => {
  it('the anchors the skin patch replaces exist in three.js', () => {
    for (const a of SKIN_ANCHORS) expect(THREE.ShaderChunk.lights_physical_pars_fragment.includes(a)).toBe(true);
    expect(THREE.ShaderChunk.normal_fragment_begin.includes('vec3 normal = normalize( vNormal );')).toBe(true);
    expect(THREE.ShaderChunk.normal_fragment_maps.includes('normal = normalize( tbn * mapN );')).toBe(true);
  }, 60000);
  it('each level draws its features one step finer than the plain skin', () => {
    for (let i = 0; i < 3; i++) {
      expect(LEVELS[i].feature).toBe(LEVELS[i].base + 1);
      expect(LEVELS[i].base).toBe(2 - i);
    }
  }, 60000);
});
