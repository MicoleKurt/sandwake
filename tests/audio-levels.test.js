import { describe, it, expect } from 'vitest';
import { PEAK_TARGET_DB, PEAK_TOLERANCE_DB, STEP_MAKEUP_DB, STEP_SURFACES, ONE_SHOTS } from '../src/audio/synths.js';
import { LEVEL_TRIM_DB, LEAD_TONE, LAYERS, pluckPartials, PLUCK_TAUS } from '../src/audio/music.js';

describe('one-shot level targets', () => {
  it('every footstep surface has a target and a make-up gain', () => {
    for (const s of STEP_SURFACES) {
      expect(PEAK_TARGET_DB[`step:${s}`]).toBeTypeOf('number');
      expect(STEP_MAKEUP_DB[s]).toBeTypeOf('number');
    }
  });
  it('targets name real one-shots and sit within the spec range', () => {
    for (const [name, db] of Object.entries(PEAK_TARGET_DB)) {
      const base = name.split(':')[0];
      expect(ONE_SHOTS).toContain(base);
      expect(db).toBeLessThan(0);
      expect(db).toBeGreaterThanOrEqual(-34);
    }
    expect(PEAK_TOLERANCE_DB).toBe(3);
  });
});

describe('score balance against footsteps', () => {
  it('every level has a trim; only on foot is the score pulled back', () => {
    for (const level of Object.keys(LAYERS)) expect(LEVEL_TRIM_DB[level]).toBeTypeOf('number');
    expect(LEVEL_TRIM_DB.foot).toBeLessThanOrEqual(-4);
    expect(LEVEL_TRIM_DB.foot).toBeGreaterThanOrEqual(-6);
    expect(LEVEL_TRIM_DB.surge).toBe(0);
  });
  it('the on-foot lead is softer and darker than elsewhere', () => {
    expect(LEAD_TONE.foot.db).toBeLessThan(LEAD_TONE.default.db);
    expect(LEAD_TONE.foot.bright).toBeLessThan(LEAD_TONE.default.bright);
    expect(LEAD_TONE.foot.tek).toBeLessThan(0);
  });
});

describe('source budget helpers', () => {
  it('drops pluck partials above 4 while masked', () => {
    expect(pluckPartials(8, false)).toBe(8);
    expect(pluckPartials(8, true)).toBe(4);
    expect(pluckPartials(4, true)).toBe(4);
    expect(PLUCK_TAUS).toBe(4);
  });
});
