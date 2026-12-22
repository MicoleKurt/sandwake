import { describe, it, expect } from 'vitest';
import { BODY_MAP, BODY_MAP_SIZE, BODY_MAP_GLSL, SCARS, reliefWeight } from '../src/worm/hide/bodyMap.js';
import { HIDE_TILE_M, GRIT_TILE_M, BAKE_SIZE, GRIT_SIZE } from '../src/worm/hide/skinTile.js';
import { HIDE_TIER, SKIN_STEPS, POM_STEPS, SLIDE, slideAt, PALETTE, SPINE_DS } from '../src/worm/wormMaterial.js';
import { ringLayout, ringArc, ringLength, ringOffset, lipRelief, lipSkin, lipThick, lipPoint, JAWS, LIP, LIP_ROOT_S, restRadius } from '../src/worm/wormMesh.js';
import { WORM } from '../src/worm/wormSim.js';

// The hide (docs/notes/v2-worm.md steps 1, 3 and 6): one skin for body and lips, laid out in
// metres, and jaws that wear the body's own skin.

const PRESETS = ['low', 'medium', 'high', 'ultra'];

describe('whole-body skin map', () => {
  it('covers the jaws to past the tail, and every scar lies on the body', () => {
    // The very tips of the upper jaw may use the map's front edge: the shader clamps there.
    for (const j of JAWS.jaws) expect(LIP_ROOT_S - BODY_MAP.S0).toBeGreaterThanOrEqual(j.len - 1e-9);
    expect(BODY_MAP.S0 + BODY_MAP.LEN).toBeGreaterThan(WORM.LENGTH);
    for (const [s, th, len, , hw] of SCARS) {
      expect(s).toBeGreaterThan(8);
      expect(s + len).toBeLessThan(WORM.LENGTH);
      expect(Math.abs(th)).toBeLessThan(Math.PI);
      expect(hw).toBeGreaterThan(0);
      // Nothing under the Caller's feet, the hooks or the pad.
      if (Math.abs(s - WORM.SADDLE_S) < 14) expect(Math.abs(th)).toBeGreaterThan(0.8);
    }
    // Old wounds, not a pattern: at most three begin in any 40 m.
    for (const [s] of SCARS) expect(SCARS.filter((q) => q[0] >= s && q[0] < s + 40).length).toBeLessThanOrEqual(3);
  });

  it('pushes no relief into the back at the saddle, where feet and hooks are placed', () => {
    for (let s = WORM.SADDLE_S - BODY_MAP.SADDLE.FLAT; s <= WORM.SADDLE_S + BODY_MAP.SADDLE.FLAT; s += 1) {
      for (let th = -0.75; th <= 0.75; th += 0.25) expect(reliefWeight(s, th)).toBe(0);
    }
    expect(reliefWeight(200, 0)).toBe(1);
    expect(reliefWeight(WORM.SADDLE_S, 2)).toBe(1);
    expect(reliefWeight(LIP_ROOT_S, 1)).toBe(0);
    expect(BODY_MAP_GLSL).toMatch(/wkReliefW/);
    expect(BODY_MAP_GLSL).toMatch(/wkBodyUv/);
  });

  it('texture sizes and ray steps rise with the preset; Low and Medium march no skin', () => {
    let last = 0;
    for (const p of PRESETS) {
      const px = BODY_MAP_SIZE[p][0] * BODY_MAP_SIZE[p][1] + BAKE_SIZE[p] ** 2 + GRIT_SIZE[p] ** 2;
      expect(px).toBeGreaterThanOrEqual(last);
      last = px;
    }
    // Two maps of 8 bits x 4 with mips: under 100 MB at Ultra, under 6 MB at Low.
    const mb = (p) => ((2 * BODY_MAP_SIZE[p][0] * BODY_MAP_SIZE[p][1] + 2 * BAKE_SIZE[p] ** 2 + GRIT_SIZE[p] ** 2) * 4 * 1.34) / 2 ** 20;
    expect(mb('low')).toBeLessThan(8);
    expect(mb('ultra')).toBeLessThan(100);
    expect([SKIN_STEPS.low, SKIN_STEPS.medium, POM_STEPS.low]).toEqual([0, 0, 0]);
    expect(PRESETS.map((p) => HIDE_TIER[p])).toEqual([0, 1, 2, 3]);
    // Texel of the skin tile at High: finer than half a centimetre.
    expect(HIDE_TILE_M / BAKE_SIZE.high).toBeLessThan(0.005);
    expect(GRIT_TILE_M / GRIT_SIZE.high).toBeLessThan(0.002);
  });
});

describe('skin over the rings', () => {
  const R = ringLayout();
  it('skin arc runs on without a jump from ring to ring and is longer than the straight way', () => {
    for (let i = 0; i < R.count - 1; i++) {
      expect(ringArc(R, i, ringLength(R, i))).toBeCloseTo(ringArc(R, i + 1, 0), 6);
      expect(ringArc(R, i + 1, 0) - ringArc(R, i, 0)).toBeGreaterThan(ringLength(R, i));
    }
  });
  it('rings meet at one height at every angle, fading grooves included', () => {
    for (let i = 0; i < R.count - 1; i++) {
      for (let th = -3; th < 3; th += 0.7) expect(ringOffset(R, i, ringLength(R, i), th)).toBeCloseTo(ringOffset(R, i + 1, 0, th), 6);
    }
  });
  it('rings slide and bunch with the swell, never by the saddle or the lips, and never fold over', () => {
    for (let ph = 0; ph < 1; ph += 0.1) {
      expect(slideAt(LIP_ROOT_S, ph)).toBeCloseTo(0, 6);
      expect(Math.abs(slideAt(WORM.SADDLE_S, ph))).toBeLessThan(1e-6);
      for (let s = 20; s < WORM.LENGTH - 5; s += 1) {
        expect(Math.abs(slideAt(s, ph))).toBeLessThanOrEqual(SLIDE.amp + 1e-9);
        expect(slideAt(s + 1, ph) - slideAt(s, ph)).toBeGreaterThan(-0.4);
      }
    }
  });
});

describe('jaws of hide', () => {
  it('no two jaws alike, a torn rim line, and corners that still meet at the hinge', () => {
    const lines = [0, 1, 2, 3].map((li) => Array.from({ length: 81 }, (_, i) => JAWS.length(li, -1 + i / 40)));
    for (let a = 0; a < 4; a++) {
      for (let b = a + 1; b < 4; b++) expect(Math.max(...lines[a].map((x, i) => Math.abs(x - lines[b][i])))).toBeGreaterThan(1);
      // Torn: metres of difference along one rim.
      expect(Math.max(...lines[a]) - Math.min(...lines[a])).toBeGreaterThan(2.5);
      for (const y of [0, 1.5, LIP.WEB]) expect(lipRelief(a, 1, y)).toBeCloseTo(lipRelief((a + 1) % 4, -1, y), 9);
    }
  });
  it('is thickest part of the way out and still over 3 m at the rim', () => {
    for (let li = 0; li < 4; li++) {
      expect(lipThick(li, 0.45)).toBeGreaterThan(lipThick(li, 0));
      expect(lipThick(li, 1)).toBeGreaterThan(3);
    }
  });
  it('skin runs on from the body, meets round the root and goes over the rim without a jump', () => {
    const TAU = 2 * Math.PI;
    const R = restRadius(LIP_ROOT_S);
    for (let li = 0; li < 4; li++) {
      const d = (lipSkin(li, 1, 0, 0)[0] - lipSkin((li + 1) % 4, -1, 0, 0)[0]) / (R * TAU);
      expect(Math.abs(d - Math.round(d))).toBeLessThan(1e-9);
      expect(lipSkin(li, 0.3, 0, 0)[1]).toBe(0);
      for (const a of [-1, 0, 0.6]) {
        const y = JAWS.length(li, a);
        expect(lipSkin(li, a, y, 1)[1]).toBeGreaterThan(lipSkin(li, a, y, 0)[1]);
        expect(lipSkin(li, a, 0.9 * y, 1)[1]).toBeGreaterThan(lipSkin(li, a, y, 1)[1]);
      }
    }
  });
  it('keeps the size of the skin on the outside of the jaws, so it never draws out into grain', () => {
    const e = 0.02;
    for (let li = 0; li < 4; li++) {
      for (const v of [0.05, 0.2, 0.4]) {
        for (const a of [-0.7, -0.35, 0, 0.35, 0.7]) {
          const P = lipPoint(li, a, v, 0);
          const m = lipSkin(li, a, P.y, 0);
          for (const [dv, da] of [[e, 0], [0, e]]) {
            const Q = lipPoint(li, a + da, v + dv, 0);
            const n = lipSkin(li, a + da, Q.y, 0);
            const metres = Math.hypot(...Q.p.map((x, j) => x - P.p[j]));
            const skin = Math.hypot(n[0] - m[0], n[1] - m[1]);
            expect(skin / metres).toBeGreaterThan(0.5);
            expect(skin / metres).toBeLessThan(1.9);
          }
        }
      }
    }
  });
});

describe('design guard', () => {
  it('one palette of desert browns, no saturated colour in the skin', () => {
    for (const k of ['hide', 'ochre', 'umber', 'dust', 'belly', 'crack']) {
      const n = parseInt(PALETTE[k].slice(1), 16);
      const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
      expect(r).toBeGreaterThanOrEqual(g);
      expect(g).toBeGreaterThanOrEqual(b);
      expect((r - b) / r).toBeLessThan(0.45);
    }
    expect(SPINE_DS).toBeGreaterThan(0);
  });
});
