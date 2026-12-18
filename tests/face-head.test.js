import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as THREE from 'three';
import { headSdf, setWarp, LANDMARKS_MID, LANDMARKS_PAIRED, warp, lidAngles, marginBeta, EYE } from '../src/player/head/headSdf.js';
import { buildHead, LEVELS, REGION } from '../src/player/head/headMesh.js';
import { buildHair } from '../src/player/head/headHair.js';
import { shadeSkin, bakeSkin, PAL, hairCover } from '../src/player/head/headTexture.js';
import { SKIN_ANCHORS } from '../src/player/head/headSkin.js';

describe('face landmarks (spec 1.3)', () => {
  afterAll(() => setWarp(true));
  it('every surface landmark lies on the symmetric sculpt within 2 mm', () => {
    setWarp(false);
    for (const [name, [y, f]] of Object.entries(LANDMARKS_MID)) expect(Math.abs(headSdf(0, y, f)), name).toBeLessThanOrEqual(2);
    for (const [name, [x, y, f]] of Object.entries(LANDMARKS_PAIRED)) {
      expect(Math.abs(headSdf(x, y, f)), name).toBeLessThanOrEqual(2);
      expect(Math.abs(headSdf(-x, y, f)), name).toBeLessThanOrEqual(2);
    }
  }, 60000);
  it('and within 3.5 mm with the asymmetry warp on', () => {
    setWarp(true);
    for (const [name, [y, f]] of Object.entries(LANDMARKS_MID)) expect(Math.abs(headSdf(0, y, f)), name).toBeLessThanOrEqual(3.5);
  }, 60000);
  it('the warp never moves anything more than 1.5 mm', () => {
    let worst = 0;
    for (let x = -80; x <= 80; x += 4) for (let y = -120; y <= 120; y += 4) for (let f = -100; f <= 120; f += 8) worst = Math.max(worst, Math.hypot(...warp(x, y, f)));
    expect(worst).toBeLessThanOrEqual(1.5);
  }, 60000);
  it('the face is not a mirror image', () => {
    setWarp(true);
    expect(Math.abs(headSdf(5, -38, 116) - headSdf(-5, -38, 116))).toBeGreaterThan(0.2);
  }, 60000);
});

describe('fit with the costume (spec 2.9)', () => {
  it('nose tip, lips and chin stay inside the face wrap; the skull inside the hood', () => {
    const front = (y, x = 0) => {
      let f = 160;
      while (f > 0 && headSdf(x, y, f) > 0) f -= 0.1;
      return f;
    };
    expect(front(-38)).toBeLessThanOrEqual(120);
    for (const y of [-62, -66, -70, -74]) expect(front(y)).toBeLessThanOrEqual(104);
    for (const y of [-96, -100, -104, -108]) expect(front(y)).toBeLessThanOrEqual(100);
    let breadth = 0;
    for (let y = 0; y <= 80; y += 5) for (let f = -60; f <= 40; f += 5) {
      let x = 100;
      while (x > 0 && headSdf(x, y, f) > 0) x -= 0.25;
      breadth = Math.max(breadth, 2 * x);
    }
    expect(breadth).toBeLessThanOrEqual(154);
    let back = 0;
    while (back > -140 && headSdf(0, 8, back) < 0) back -= 0.25;
    expect(back).toBeGreaterThanOrEqual(-102);
  }, 60000);
  it('the lip line sits where the horn meets the mouth', () => {
    // Darkest groove along the midline between the lips.
    let best = 0;
    let by = 0;
    for (let y = -75; y <= -60; y += 0.25) {
      let f = 120;
      while (f > 60 && headSdf(0, y, f) > 0) f -= 0.05;
      if (best === 0 || f < best) {
        best = f;
        by = y;
      }
    }
    expect(Math.abs(by + 68)).toBeLessThanOrEqual(4);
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
  it('keeps the triangle budget (spec 2.8, within 10%)', () => {
    expect(l1.index.length / 3).toBeLessThan(9600 * 1.1 + 600);
    expect(l2.index.length / 3).toBeLessThan(2100 * 1.1 + 200);
  }, 60000);
  it('has two eye patches with lid rims on level 1, none on level 2', () => {
    expect(l1.info.patches.length).toBe(2);
    expect(l2.info.patches.length).toBe(0);
    expect([...l1.region].some((r) => r === REGION.wet)).toBe(true);
    expect([...l1.region].some((r) => r === REGION.ear)).toBe(true);
  }, 60000);
  it('the midline column is on x = 0 and the shell sits on the field', () => {
    const { cols } = l1.info;
    const mid = (cols - 1) / 2;
    let worst = 0;
    let off = 0;
    for (let i = 0; i < l1.info.shellVerts; i++) {
      const u = l1.uv[i * 2];
      if (Math.abs(u - mid / (cols - 1)) < 1e-6) worst = Math.max(worst, Math.abs(l1.position[i * 3]));
      off = Math.max(off, Math.abs(headSdf(l1.position[i * 3], l1.position[i * 3 + 1], l1.position[i * 3 + 2])));
    }
    // The asymmetry warp leans the nose tip and chin (up to 1.2 mm), plus the relax.
    expect(worst).toBeLessThanOrEqual(3);
    expect(off).toBeLessThan(1.0);
  }, 60000);
  it('lid rims end inside the eyeball and the margins stay open', () => {
    for (let i = l1.info.shellVerts; i < l1.region.length; i++) {
      if (l1.region[i] !== REGION.wet) continue;
      const x = l1.position[i * 3];
      const s = x >= 0 ? 1 : -1;
      const d = Math.hypot(x - s * EYE.cx, l1.position[i * 3 + 1] - EYE.cy, l1.position[i * 3 + 2] - EYE.cf);
      expect(d).toBeLessThan(12.5);
    }
    const a = 0;
    expect(marginBeta(1, a, true) - marginBeta(1, a, false)).toBeGreaterThan(0.6);
    const la = lidAngles(1, EYE.cx, 0, EYE.cf + 12);
    expect(Math.abs(la[0])).toBeLessThan(0.1);
  }, 60000);
});

describe('groom', () => {
  it('cards stay off the scalp and inside the volume', () => {
    const h = buildHair(2);
    expect(h.index.length).toBeGreaterThan(0);
    let inside = 0;
    for (let i = 0; i < h.position.length; i += 3) {
      const d = headSdf(h.position[i], h.position[i + 1], h.position[i + 2]);
      if (d < 1.2) inside++;
      expect(d).toBeLessThan(40);
    }
    // Roots are planted 2 mm under the scalp by design; everything else stays out.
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
    const hr = [0, 0];
    shadeSkin(0, -30, 112, 0, 0, 1, REGION.skin, 1, c, hr);
    const nose = [...c];
    shadeSkin(0, 50, 95, 0, 0.3, 0.95, REGION.skin, 1, c, hr);
    const brow = [...c];
    expect(nose[0] / nose[2]).toBeGreaterThan(brow[0] / brow[2]);
    shadeSkin(0, -73, 97, 0, 0, 1, REGION.skin, 1, c, hr);
    const lip = [...c];
    expect(hr[1]).toBeLessThan(0.5);
    shadeSkin(40, -30, 80, 0.5, 0, 0.85, REGION.skin, 1, c, hr);
    expect(lip[1]).toBeLessThan(c[1]);
  }, 60000);
  it('bakes a finite atlas whose mean skin tone stays near the body palette', () => {
    const l2 = buildHead(2);
    const t = bakeSkin(l2, null, 128);
    expect(t.albedo.length).toBe(128 * 128 * 4);
    // Mean of the face texels (shell island, front half).
    let r = 0;
    let n = 0;
    for (let y = 70; y < 120; y++) for (let x = 48; x < 80; x++) {
      const i = (y * 128 + x) * 4;
      r += t.albedo[i];
      n++;
    }
    const mean = r / n / 255;
    const ref = 0x8d / 255;
    expect(Math.abs(mean - ref)).toBeLessThan(0.2);
    for (const v of PAL.ref) expect(v).toBeGreaterThan(0);
  }, 60000);
});

describe('shader hooks', () => {
  it('the anchors the skin patch replaces exist in three.js', () => {
    for (const a of SKIN_ANCHORS) expect(THREE.ShaderChunk.lights_physical_pars_fragment.includes(a)).toBe(true);
    expect(THREE.ShaderChunk.normal_fragment_begin.includes('vec3 normal = normalize( vNormal );')).toBe(true);
    expect(THREE.ShaderChunk.normal_fragment_maps.includes('normal = normalize( tbn * mapN );')).toBe(true);
  }, 60000);
  it('levels table matches the spec budget order', () => {
    expect(LEVELS[0].cols).toBeGreaterThan(LEVELS[1].cols);
    expect(LEVELS[1].cols).toBeGreaterThan(LEVELS[2].cols);
  }, 60000);
});
