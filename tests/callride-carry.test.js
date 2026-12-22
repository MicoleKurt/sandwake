import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { BELT, HOOK_DROP, MIN_BAR_PX, beltLowest, readScale } from '../src/rideRig/hookCarry.js';
import { buildHookGeometry, eyePoint } from '../src/rideRig/hookGeometry.js';

describe('hook carry (review round 1)', () => {
  it('HOOK_DROP matches the built hook: eye centre to its lowest vertex', () => {
    const g = buildHookGeometry('ultra');
    const p = g.attributes.position;
    let lo = Infinity;
    for (let i = 0; i < p.count; i++) lo = Math.min(lo, p.getY(i));
    const eye = eyePoint(new THREE.Vector3()).y;
    expect(Math.abs(eye - lo - HOOK_DROP)).toBeLessThan(0.01);
  });

  it('a belt-carried hook stays at least 0.35 m off the ground over its whole swing', () => {
    for (let a = -BELT.swing; a <= BELT.swing + 1e-9; a += BELT.swing / 4) expect(beltLowest(a)).toBeGreaterThanOrEqual(0.35);
  });

  it('the belt carry rakes under 15 degrees and sits outside the thigh', () => {
    expect(BELT.rake).toBeLessThan((15 * Math.PI) / 180);
    expect(BELT.x).toBeGreaterThan(0.19);
  });

  it('a set hook keeps a readable bar at the riding camera and is unscaled up close', () => {
    const o = { x: 0, y: 0, z: 0 };
    readScale(2, 45, 900, o);
    expect(o).toEqual({ x: 1, y: 1, z: 1 });
    readScale(19, 60, 900, o);
    const pxPerM = 900 / (2 * 19 * Math.tan(Math.PI / 6));
    expect(0.024 * o.x * pxPerM).toBeGreaterThanOrEqual(MIN_BAR_PX - 1e-6);
    expect(o.y).toBeGreaterThan(1);
    expect(o.z).toBeLessThan(o.x);
  });
});
