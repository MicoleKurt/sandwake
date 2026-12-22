// The hair under the raised storm hood (round 8): inside the cloth, seen at the face opening, cheap.
import { describe, it, expect } from 'vitest';
import { buildHair } from '../src/player/head/headHair.js';
import { hoodHair, hoodInner } from '../src/player/head/headHood.js';

describe('hair under the storm hood', () => {
  const full = buildHair(1);
  const hood = hoodHair(full);
  it('keeps the hairline and the temple locks at under a third of the triangles', () => {
    expect(hood.index.length).toBeLessThan(full.index.length / 3);
    let hairline = 0;
    let left = 0;
    let right = 0;
    const P = hood.position;
    for (const i of hood.index) {
      const x = P[i * 3];
      const y = P[i * 3 + 1];
      const f = P[i * 3 + 2];
      if (Math.abs(x) < 40 && y > 40 && f > 50) hairline++;
      if (y > -20 && y < 30 && f > 0) x < -45 ? left++ : x > 45 && right++;
    }
    expect(hairline).toBeGreaterThan(300);
    expect(left).toBeGreaterThan(30);
    expect(right).toBeGreaterThan(30);
  });
  it('stays inside the cloth', () => {
    const P = hood.position;
    const lim = [0, 0, 0];
    let out = 0;
    for (const i of hood.index) {
      const y = 1.635 + P[i * 3 + 1] / 1000;
      hoodInner(y, 0, lim);
      const a = Math.atan2(P[i * 3], P[i * 3 + 2] - lim[1]);
      hoodInner(y, a, lim);
      // (In the opening itself, in front of the cloth's edge, there is none to pass through.)
      if (Math.abs(a) < lim[2]) continue;
      if (Math.hypot(P[i * 3], P[i * 3 + 2] - lim[1]) > lim[0] + 5) out++;
    }
    expect(out / hood.index.length).toBeLessThan(0.01);
  });
});
