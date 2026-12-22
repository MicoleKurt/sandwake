import { describe, it, expect } from 'vitest';
import { foldProfile, restDepth, hemJitterBand, foldDepth, gatherAt, createDrape, applyDrape, edgeThickness, DRAPE } from '../src/player/body/drape.js';
import { createLocalWind, squallEnvelope, meanWind } from '../src/player/body/wind.js';
import { createPosture, windLean, POSTURE } from '../src/player/body/posture.js';
import { armPose, createParams, gaitParams } from '../src/player/body/gait.js';
import { bootRadius, slouch, shaftY, hoodRelief, HOOD_KEYS } from '../src/player/body/forms.js';
import { bodyTierOf, patchBodyShader } from '../src/player/body/shading.js';
import { printHeight } from '../src/player/footprints.js';

describe('body: cloak drape', () => {
  it('folds are tubes: broad crests, narrow valleys', () => {
    expect(foldProfile(0)).toBeCloseTo(1, 6);
    expect(foldProfile(Math.PI)).toBeCloseTo(0, 6);
    // More than half the cycle sits above the mid value (broad crests).
    let above = 0;
    for (let i = 0; i < 360; i++) if (foldProfile((i / 360) * 2 * Math.PI) > 0.5) above++;
    expect(above / 360).toBeGreaterThan(0.6);
  });

  it('fold depth grows down the cloak: 2.7 cm at mid-back, 6.5 cm at the hem', () => {
    expect(restDepth(0)).toBe(0);
    expect(restDepth(0.5)).toBeCloseTo(0.0273, 3);
    expect(restDepth(1)).toBeCloseTo(0.065, 4);
  });

  it('squeezed rows fold deeper (up to 0.09 f); stretched rows flatten', () => {
    const lam = 0.15;
    const f = 1;
    const G = gatherAt(f);
    const rest = foldDepth(f, G, lam, G);
    const squeezed = foldDepth(f, G * 1.4, lam, G);
    const stretched = foldDepth(f, 1.02, lam, G);
    expect(rest).toBeCloseTo(restDepth(1), 3);
    expect(squeezed).toBeGreaterThan(rest);
    expect(squeezed).toBeLessThanOrEqual(DRAPE.depthSqueeze * f + 1e-9);
    expect(stretched).toBeLessThan(0.015);
  });

  it('the hem jitter is band-limited (no aliasing on a 13-column grid)', () => {
    // Sampled on 13 columns and on 400, the low-pass reconstruction stays close: no term
    // above cols / 4 cycles.
    let maxStep = 0;
    for (let c = 1; c < 13; c++) maxStep = Math.max(maxStep, Math.abs(hemJitterBand(c / 12) - hemJitterBand((c - 1) / 12)));
    expect(maxStep).toBeLessThan(0.03);
    for (let u = 0; u <= 1; u += 0.01) expect(Math.abs(hemJitterBand(u))).toBeLessThanOrEqual(0.034 + 1e-9);
  });

  it('relief is outward only, and zero on the yoke', () => {
    const cols = 13;
    const rows = 10;
    const upCols = 61;
    const upRows = 28;
    const pos = new Float32Array(cols * rows * 3);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) pos.set([c * 0.06, -r * 0.12, 0], (r * cols + c) * 3);
    const restSeg = new Float32Array(rows * (cols - 1)).fill(0.06);
    const D = createDrape({ upCols, upRows, rows, cols, vPin: 3 / 9 });
    const out = new Float32Array(upCols * upRows * 3);
    const nrm = new Float32Array(upCols * upRows * 3);
    for (let i = 0; i < upCols * upRows; i++) nrm[i * 3 + 2] = 1;
    applyDrape(D, { cols, rows, pos, time: 0.1 }, restSeg, upCols, upRows, out, nrm);
    let minZ = Infinity;
    let maxHem = 0;
    for (let i = 0; i < upCols * upRows; i++) minZ = Math.min(minZ, out[i * 3 + 2]);
    for (let q = 0; q < upCols; q++) maxHem = Math.max(maxHem, out[((upRows - 1) * upCols + q) * 3 + 2]);
    expect(minZ).toBeGreaterThanOrEqual(0);
    expect(maxHem).toBeGreaterThan(0.04);
    for (let q = 0; q < upCols; q++) expect(out[q * 3 + 2]).toBe(0);
    for (const v of D.fold) expect(v).toBeGreaterThanOrEqual(0), expect(v).toBeLessThanOrEqual(1);
  });

  it('the hem and free edges are doubled', () => {
    const t = edgeThickness(10, 8);
    expect(t[7 * 10 + 5]).toBeCloseTo(DRAPE.thickEdge, 6);
    expect(t[3 * 10 + 0]).toBeCloseTo(DRAPE.thickEdge, 6);
    expect(t[3 * 10 + 5]).toBeCloseTo(DRAPE.thick, 6);
  });
});

describe('body: local wind', () => {
  it('mean speed 2 m/s on a normal day, 16 at the height of a storm', () => {
    expect(meanWind(0.3, 0)).toBeCloseTo(2, 6);
    expect(meanWind(0.8, 1)).toBeCloseTo(16, 6);
  });

  it('squall envelope: 0.2 s attack, 0.3 s hold, 1.1 s decay', () => {
    expect(squallEnvelope(-0.1)).toBe(0);
    expect(squallEnvelope(0.2)).toBeCloseTo(1, 6);
    expect(squallEnvelope(0.45)).toBe(1);
    expect(squallEnvelope(1.7)).toBe(0);
  });

  it('is deterministic and finite; squalls only in a storm', () => {
    const a = createLocalWind();
    const b = createLocalWind();
    let squalls = 0;
    for (let i = 0; i < 1200; i++) {
      a.update(1 / 60, 0.5, 0.9, 1, 0);
      b.update(1 / 60, 0.5, 0.9, 1, 0);
      expect(a.x).toBe(b.x);
      expect(Number.isFinite(a.x + a.y + a.z)).toBe(true);
      if (a.squall > 0.99) squalls++;
    }
    expect(squalls).toBeGreaterThan(0);
    const c = createLocalWind();
    for (let i = 0; i < 1200; i++) {
      c.update(1 / 60, 0.3, 0, 1, 0);
      expect(c.squall).toBe(0);
    }
  });
});

describe('body: posture', () => {
  const CH = {};
  ['pelX', 'pelY', 'pelZ', 'pelPitch', 'pelYaw', 'pelRoll', 'spPitch', 'spYaw', 'spRoll', 'chPitch', 'chYaw', 'chRoll', 'nkPitch', 'hdPitch', 'hdYaw', 'hdRoll', 'shLp', 'shLr', 'shLy', 'elL', 'wrLp', 'wrLr', 'shRp', 'shRr', 'shRy', 'elR', 'wrRp', 'wrRr', 'breath', 'fLx', 'fLy', 'fLz', 'fRx', 'fRy', 'fRz', 'toeL', 'toeR', 'gndL', 'gndR'].forEach((k, i) => (CH[k] = i));
  const N = Object.keys(CH).length;

  it('wind lean is bounded', () => {
    expect(windLean(0, 0)).toBeCloseTo(0.02, 6);
    expect(windLean(1, 1)).toBeLessThanOrEqual(0.26);
  });

  it('arms swing opposite each other, a little further forward than back on the trunk; the hand comes back to the hip', () => {
    const P = createParams();
    const r = { sh: 0, el: 0, out: 0, twist: 0, wr: 0, q: 0 };
    const l = { sh: 0, el: 0, out: 0, twist: 0, wr: 0, q: 0 };
    for (const v of [2.6, 4.25, 7.65]) {
      gaitParams(v, P);
      let maxR = -1;
      let minR = 1;
      let behind = 1;
      for (let i = 0; i < 64; i++) {
        armPose(i / 64, v, 1, P.r, r);
        armPose(i / 64, v, -1, P.r, l);
        expect(r.sh * l.sh).toBeLessThanOrEqual(1e-9);
        maxR = Math.max(maxR, r.sh);
        minR = Math.min(minR, r.sh);
        // On a trunk leaning forward by P.lean.
        behind = Math.min(behind, 0.28 * Math.sin(r.sh - P.lean) + 0.26 * Math.sin(r.sh - P.lean + r.el));
      }
      const bias = ((maxR + minR) / 2) * (180 / Math.PI);
      expect(bias).toBeGreaterThan(0.5);
      expect(bias).toBeLessThan(6);
      expect(behind).toBeLessThan(0.08);
    }
  });

  it('idle feet move only while lifted, one at a time, and every output stays finite', () => {
    const P = createPosture();
    const wind = { dx: 1, dz: 0, squallBody: 0, gust: 1 };
    const L = new Float32Array(N);
    const prev = { 1: null, [-1]: null };
    let steps = 0;
    for (let i = 0; i < 60 * 40; i++) {
      const dt = 1 / 60;
      const storm = i > 60 * 20 ? 0.8 : 0;
      P.weight(dt, true);
      L.fill(0);
      P.apply(L, CH, dt, 0, 0, 0, 0, 0, 0.3, { storm, wind: { strength: 0.4 } }, wind, false);
      for (let k = 0; k < N; k++) expect(Number.isFinite(L[k])).toBe(true);
      let lifted = 0;
      for (const s of [1, -1]) {
        const f = P.feet[s];
        if (f.lift > 0) lifted++;
        if (prev[s] && f.lift === 0 && f.t < 0) {
          // Planted: its place did not change this frame.
          expect(Math.abs(f.z - prev[s].z)).toBeLessThan(1e-3);
          expect(Math.abs(f.x - prev[s].x)).toBeLessThan(1e-3);
        }
        if (prev[s] && f.t >= 0 && prev[s].t < 0) steps++;
        prev[s] = { z: f.z, x: f.x, t: f.t };
      }
      expect(lifted).toBeLessThanOrEqual(1);
    }
    // Several weight shifts (6 to 11 s apart) and the storm stance were all taken by steps.
    expect(steps).toBeGreaterThanOrEqual(4);
    expect(POSTURE.stepLift).toBeGreaterThan(0.03);
  });

  it('the storm brace bends the knees and raises a shielding arm into the wind', () => {
    const P = createPosture();
    const L = new Float32Array(N);
    // Wind in the face: facing -z (yaw 0), the air going +z.
    const wind = { dx: 0, dz: 1, squallBody: 0, gust: 1 };
    for (let i = 0; i < 300; i++) {
      L.fill(0);
      P.apply(L, CH, 1 / 60, 0, 0, 0, 0, 0, 0, { storm: 1, wind: { strength: 0.8 } }, wind, false);
    }
    expect(L[CH.pelY]).toBeLessThan(-0.04);
    expect(L[CH.spPitch]).toBeLessThan(-0.15);
    expect(Math.max(L[CH.shRp], L[CH.shLp])).toBeGreaterThan(1.5);
  });
});

describe('body: forms', () => {
  it('calf wider than ankle by about 2 cm a side', () => {
    const ankle = bootRadius(0.11, Math.PI / 2);
    const calf = bootRadius(0.33, Math.PI / 2);
    expect(calf - ankle).toBeGreaterThan(0.018);
    // Belly behind.
    expect(bootRadius(0.31, Math.PI)).toBeGreaterThan(bootRadius(0.31, 0));
  });

  it('slouch folds live round the ankle only', () => {
    expect(slouch(0.05, 0)).toBe(0);
    expect(slouch(0.3, 0)).toBe(0);
    let m = 0;
    for (let y = 0.1; y < 0.22; y += 0.002) m = Math.max(m, slouch(y, 0));
    expect(m).toBeGreaterThan(0.5);
  });

  it('shaft rings run monotonically and gather toward the ankle', () => {
    let last = -1;
    for (let t = 0; t <= 1.0001; t += 0.05) {
      const y = shaftY(Math.min(1, t), 0.05, 0.476);
      expect(y).toBeGreaterThan(last);
      last = y;
    }
    expect(shaftY(0.6, 0.05, 0.476)).toBeCloseTo(0.22, 3);
  });

  it('the hood is a cone onto the yoke with nape folds', () => {
    const base = HOOD_KEYS[HOOD_KEYS.length - 1];
    const skull = HOOD_KEYS[4];
    expect(base[2] * 2).toBeGreaterThan(0.32);
    expect(skull[2] * 2).toBeLessThan(0.23);
    expect(hoodRelief(Math.PI, 0.66)).toBeGreaterThan(0.02);
    expect(hoodRelief(0.3, 0.66)).toBeLessThan(0.005);
  });
});

describe('body: shading', () => {
  it('maps quality presets to shader tiers', () => {
    expect(bodyTierOf('low')).toBe(0);
    expect(bodyTierOf('medium')).toBe(1);
    expect(bodyTierOf('high')).toBe(2);
    expect(bodyTierOf('ultra')).toBe(3);
  });

  it('leaves a shader alone when the body uniforms are missing', () => {
    const sh = { vertexShader: 'x', uniforms: {} };
    expect(patchBodyShader(sh, 'fs', { key: 'cloak' }, 1)).toBe('fs');
  });
});

describe('body: footprints', () => {
  it('a print is a bowl with a rim, flat at the quad border', () => {
    const c = printHeight(0, 0.26, false);
    expect(c.h).toBeLessThan(-0.015);
    let rim = -1;
    for (let x = 0.05; x < 0.11; x += 0.002) rim = Math.max(rim, printHeight(x, 0.24, false).h);
    expect(rim).toBeGreaterThan(0.002);
    // (The shader's border window takes the last of the rim to zero.)
    for (const [x, y] of [[-0.15, 0.25], [0.15, 0.25], [0, 0.0], [0, 0.5]]) expect(Math.abs(printHeight(x, y, false).h)).toBeLessThan(0.002);
  });

  it('sprint prints dig the toe, jog prints the heel', () => {
    expect(printHeight(0, 0.15, true).h).toBeLessThan(printHeight(0, 0.15, false).h);
    expect(printHeight(0, 0.34, false).h).toBeLessThan(printHeight(0, 0.34, true).h);
  });
});
