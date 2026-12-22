import { describe, expect, it } from 'vitest';
import * as hf from '../src/world/heightfield.js';
import { mulberry32 } from '../src/core/rng.js';
import {
  BUDGET,
  FIELD_QUOTA,
  FIELD_TABLE,
  KIND,
  RECHARGE_TIME,
  REGROW_TIME,
  SHATTER_TIME,
  bloomFieldsFor,
  bloomPetals,
  bloomScale,
  computeBloomFields,
  inPickupRange,
  layoutField,
  stepCharge,
} from '../src/world/glassbloom.js';

import { computeDressingLayout, landmarksOf } from '../src/world/dressing.js';

const dressing = landmarksOf(computeDressingLayout(hf, { seed: hf.WORLD_SEED, beacons: hf.BEACON_SITES, camp: { x: 0, z: 0 }, waterLevel: hf.WATER_LEVEL }));
const fields = computeBloomFields(hf, hf.WORLD_SEED, dressing);

describe('glassbloom field placement', () => {
  it('places 14 fields with the regional quotas', () => {
    expect(fields.length).toBe(14);
    for (const [id, quota] of FIELD_QUOTA) expect(fields.filter((f) => f.region === id).length).toBe(quota);
  });

  it('keeps fields on sand, apart, away from camp and inside the chart', () => {
    for (const f of fields) {
      expect(hf.surfaceAt(f.x, f.z)).toBe('sand');
      expect(Math.hypot(f.x, f.z)).toBeGreaterThanOrEqual(800);
      expect(Math.abs(f.x)).toBeLessThanOrEqual(hf.CHART_HALF);
      expect(Math.abs(f.z)).toBeLessThanOrEqual(hf.CHART_HALF);
      expect(f.r).toBeGreaterThanOrEqual(35);
      expect(f.r).toBeLessThanOrEqual(60);
      for (const g of fields) {
        if (g !== f) expect(Math.hypot(f.x - g.x, f.z - g.z)).toBeGreaterThanOrEqual(700);
      }
    }
  });

  it('is deterministic for a seed', () => {
    expect(computeBloomFields(hf, hf.WORLD_SEED, dressing)).toEqual(fields);
  });

  it('keeps every field clear of the dressing landmarks (none inside a Ribs nave)', () => {
    const skeletons = dressing.filter((l) => l.type === 'skeleton');
    expect(skeletons.length).toBeGreaterThan(0);
    for (const f of fields) {
      for (const l of dressing) expect(Math.hypot(f.x - l.x, f.z - l.z)).toBeGreaterThanOrEqual(l.r + f.r);
    }
  });

  it('matches the precomputed field table used at boot', () => {
    expect(fields).toEqual(FIELD_TABLE);
    expect(bloomFieldsFor(hf, hf.WORLD_SEED)).toEqual(fields);
  });

  it('lays out the same blooms every time, inside the field', () => {
    const a = layoutField(fields[0], 120);
    expect(layoutField(fields[0], 120)).toEqual(a);
    expect(a.length).toBe(120);
    for (const b of a) {
      expect(b.h).toBeGreaterThan(0.03);
      expect(b.h).toBeLessThanOrEqual(1.5);
      expect(b.petals).toBeGreaterThanOrEqual(1);
      expect(b.petals).toBeLessThanOrEqual(14);
      expect(Math.hypot(b.x - fields[0].x, b.z - fields[0].z)).toBeLessThan(fields[0].r * 1.6);
    }
  });

  it('mixes forms and keeps a lower budget a prefix of a higher one', () => {
    const big = layoutField(fields[1], BUDGET.ultra);
    expect(layoutField(fields[1], BUDGET.low)).toEqual(big.slice(0, BUDGET.low));
    const kinds = new Set(big.map((b) => b.kind));
    for (const k of Object.values(KIND)) expect(kinds.has(k)).toBe(true);
    const litter = big.filter((b) => b.kind === KIND.litter).length / big.length;
    expect(litter).toBeGreaterThan(0.08);
    expect(litter).toBeLessThan(0.25);
  });

  it('gives each form its own petal shape', () => {
    const rnd = mulberry32(5);
    const blades = bloomPetals({ h: 1, petals: 8, yaw: 0, kind: KIND.blades }, rnd);
    const fan = bloomPetals({ h: 1, petals: 4, yaw: 0, kind: KIND.fan }, rnd);
    const litter = bloomPetals({ h: 0.1, petals: 2, yaw: 0, kind: KIND.litter }, rnd);
    expect(blades.length).toBe(8);
    for (const p of blades) expect(p.width).toBeLessThan(0.5);
    for (const p of fan) expect(p.width).toBeGreaterThan(1.5);
    for (const p of litter) expect(p.lean).toBeGreaterThan(1.3);
  });
});

describe('charge and regrowth', () => {
  it('recharges over 180 s', () => {
    let c = 0;
    for (let i = 0; i < 179; i++) c = stepCharge(c, 1);
    expect(c).toBeLessThan(1);
    c = stepCharge(c, 1);
    expect(c).toBeCloseTo(1, 6);
    expect(stepCharge(1, 5)).toBe(1);
  });

  it('shatters fast, stays gone, then eases back in the last 30 s', () => {
    expect(bloomScale(-1)).toBe(1);
    expect(bloomScale(0)).toBe(1);
    expect(bloomScale(SHATTER_TIME)).toBe(0);
    expect(bloomScale(100)).toBe(0);
    const mid = bloomScale(RECHARGE_TIME - REGROW_TIME / 2);
    expect(mid).toBeGreaterThan(0.5);
    expect(mid).toBeLessThan(1);
    expect(bloomScale(RECHARGE_TIME)).toBe(1);
  });

  it('picks up within the field radius plus the radius of the Waker head (20 m)', () => {
    const f = fields[0];
    expect(inPickupRange(f, f.x + f.r + 19, f.z)).toBe(true);
    expect(inPickupRange(f, f.x + f.r + 22, f.z)).toBe(false);
  });
});
