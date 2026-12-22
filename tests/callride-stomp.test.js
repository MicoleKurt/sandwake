import { describe, it, expect } from 'vitest';
import { stompPose, createStompPose, footHeight, STOMP_LIFT, STOMP_KEYS, applyStompPose } from '../src/call/stompPose.js';
import { ringRadius, RING_REACH, RING_LIFE, discCircle, DISC_RADIUS } from '../src/call/sandRings.js';
import { STOMP_TIMES } from '../src/game/ride.js';

describe('stomping call: pose', () => {
  it('the foot is down at each stomp and at its peak at u = 0.75', () => {
    for (const t of STOMP_TIMES) expect(footHeight(t)).toBe(0);
    expect(footHeight(0.6 * 0.75)).toBeCloseTo(STOMP_LIFT[0], 6);
    expect(footHeight(0.6 + 0.6 * 0.75)).toBeCloseTo(STOMP_LIFT[1], 6);
    expect(footHeight(1.2 + 0.6 * 0.75)).toBeCloseTo(STOMP_LIFT[2], 6);
    expect(STOMP_LIFT[2]).toBeGreaterThan(STOMP_LIFT[0]);
  });

  it('never deeper than 4 cm, the stance foot always on the ground, finite everywhere', () => {
    const p = createStompPose();
    for (let t = 0; t <= 2.4; t += 0.005) {
      stompPose(t, p, 1, false);
      expect(p.fRy).toBeGreaterThanOrEqual(-0.04 - 1e-9);
      expect(p.fLy).toBe(0);
      expect(p.gndL).toBe(1);
      for (const k of STOMP_KEYS) expect(Number.isFinite(p[k])).toBe(true);
    }
    // A cancel sets the raised foot down with no impact.
    stompPose(0.45, p, 1, false, 0.3);
    expect(p.fRy).toBe(0);
  });

  it('the body drops at impact, deeper on the third, half as deep on a steep face', () => {
    const p = createStompPose();
    stompPose(0.42, p);
    const peak = p.pelY;
    stompPose(0.6, p);
    const first = p.pelY;
    stompPose(1.8, p);
    const third = p.pelY;
    stompPose(1.8, p, 1, true);
    const steep = p.pelY;
    expect(first).toBeLessThan(peak - 0.05);
    expect(third).toBeLessThan(first);
    expect(steep).toBeGreaterThan(third);
  });

  it('allocates nothing per call (10,000 calls on one frozen object)', () => {
    const p = Object.seal(createStompPose());
    const layer = new Float32Array(40);
    const CH = {};
    STOMP_KEYS.forEach((k, i) => (CH[k] = i));
    for (let i = 0; i < 10000; i++) {
      stompPose((i % 240) / 100, p);
      applyStompPose(layer, CH, p, 0.5);
    }
    expect(Object.keys(p).length).toBe(STOMP_KEYS.length);
  });
});

describe('stomping call: rings', () => {
  it('the front grows monotonically from 0 to the reach', () => {
    for (let k = 0; k < 3; k++) {
      let last = -1;
      for (let a = 0; a <= RING_LIFE[k] + 1e-9; a += 0.01) {
        const r = ringRadius(a, RING_REACH[k], RING_LIFE[k]);
        expect(r).toBeGreaterThanOrEqual(last);
        last = r;
      }
      expect(ringRadius(0, RING_REACH[k], RING_LIFE[k])).toBe(0);
      expect(ringRadius(RING_LIFE[k], RING_REACH[k], RING_LIFE[k])).toBeCloseTo(RING_REACH[k], 6);
    }
    expect(RING_REACH[0]).toBe(15);
    expect(RING_REACH[2]).toBe(30);
    expect(discCircle(24, 25)).toBeCloseTo(DISC_RADIUS, 6);
  });
});
