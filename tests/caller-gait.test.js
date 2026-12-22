import { describe, expect, it } from 'vitest';
import { advanceGait, footCycle, phaseLock, stanceShape, stepLength, twoBoneAngles } from '../src/player/riderMesh.js';
import { createParams, gaitParams, footPose } from '../src/player/body/gait.js';

describe('Caller gait', () => {
  it('step length follows the v2-motion table and clamps', () => {
    expect(stepLength(4.25)).toBeCloseTo(1.44, 5);
    expect(stepLength(7.65)).toBeCloseTo(2.09, 5);
    expect(stepLength(5)).toBeCloseTo(1.63, 5);
    expect(stepLength(9)).toBeCloseTo(2.15, 5);
    expect(stepLength(1.4)).toBeCloseTo(0.74, 5);
    expect(stepLength(0)).toBeCloseTo(0.3, 5);
    expect(stepLength(30)).toBeCloseTo(2.15, 5);
  });

  it('phase advances exactly 2*pi per two step lengths travelled', () => {
    for (const v of [1.2, 4.25, 5, 7.65, 9]) {
      const s = stepLength(v);
      const time = (2 * s) / v;
      const steps = 600;
      let phi = 0;
      for (let i = 0; i < steps; i++) phi = advanceGait(phi, v, time / steps);
      expect(phi).toBeCloseTo(2 * Math.PI, 6);
    }
  });

  it('phase lock pulls toward the nearest footfall', () => {
    expect(phaseLock(Math.PI + 0.4, 0.35)).toBeCloseTo(Math.PI + 0.4 * 0.65, 6);
    expect(phaseLock(2 * Math.PI - 0.2, 1)).toBeCloseTo(2 * Math.PI, 6);
  });

  it('a planted heel moves back by exactly the distance the body travels (closed form)', () => {
    const P = createParams();
    const out = { f: 0, y: 0, x: 0, pitch: 0, planted: false, sp: 0, w: 0, heel: 0 };
    for (const v of [1.4, 2, 4.25, 7.65, 9]) {
      gaitParams(v, P);
      const { stance } = stanceShape(v);
      expect(stance).toBeCloseTo(P.beta, 6);
      // Stance lasts beta of a cycle; the cycle covers two steps.
      const bodyTravel = P.beta * 2 * P.step;
      footPose(0, P, 1, out);
      const h0 = out.heel;
      footPose(P.beta - 1e-9, P, 1, out);
      expect(h0 - out.heel).toBeCloseTo(bodyTravel, 5);
    }
  });

  it('the foot cycle is continuous and grounded in stance', () => {
    const out = { f: 0, h: 0, planted: false, w: 0 };
    const { reach, stance } = stanceShape(5);
    let prevF = null;
    let prevH = null;
    for (let i = 0; i <= 1000; i++) {
      const u = i / 1000;
      footCycle(u % 1, stance, reach, 0.12, 0.05, out);
      if (out.planted) expect(out.h).toBe(0);
      expect(out.h).toBeGreaterThanOrEqual(0);
      if (prevF !== null) {
        expect(Math.abs(out.f - prevF)).toBeLessThan(0.05);
        expect(Math.abs(out.h - prevH)).toBeLessThan(0.05);
      }
      prevF = out.f;
      prevH = out.h;
    }
  });

  it('two-bone IK reaches the target and straightens at full reach', () => {
    const a = 0.43;
    const b = 0.42;
    expect(twoBoneAngles(a, b, a + b).knee).toBeCloseTo(0, 1);
    expect(twoBoneAngles(a, b, 2).knee).toBeCloseTo(0, 1);
    for (const d of [0.3, 0.5, 0.7, 0.84]) {
      const { hip, knee } = twoBoneAngles(a, b, d);
      // Thigh at `hip` from the target line, shin bent by `knee`: the end lands at distance d.
      const kx = a * Math.cos(hip);
      const ky = a * Math.sin(hip);
      const shinAngle = hip - knee;
      const ex = kx + b * Math.cos(shinAngle);
      const ey = ky + b * Math.sin(shinAngle);
      expect(ex).toBeCloseTo(d, 4);
      expect(ey).toBeCloseTo(0, 4);
    }
  });
});
