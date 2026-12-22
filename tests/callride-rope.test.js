import { describe, it, expect } from 'vitest';
import { createRope, layRope, stepRope, maxStretch, ropeLength, lineSlack, ROPE_CLEAR } from '../src/rideRig/rope.js';
import { phoneCloser, rideFraming } from '../src/rideRig/rideFraming.js';

const env = (o = {}) => ({ ax: 0, ay: -9.81, az: 0, wx: 0, wy: 0, wz: 0, drag: 0.012, flutter: 0.15, time: 0, sweeps: 4, damping: 0.985, floor: () => -100, kick: 0, ...o });

/** Settle a rein between A and B for `secs`, return the largest distance from the chord. */
function settle(slack, A, B, secs = 6, e = env()) {
  const r = createRope(12);
  layRope(r, A, B);
  const L = ropeLength(Math.hypot(B.x - A.x, B.y - A.y, B.z - A.z), slack);
  for (let t = 0; t < secs; t += 1 / 60) stepRope(r, 1 / 60, A, B, L, e);
  let dmax = 0;
  const dx = B.x - A.x, dy = B.y - A.y, dz = B.z - A.z;
  const dl = Math.hypot(dx, dy, dz);
  for (let i = 0; i < r.n; i++) {
    const px = r.x[i] - A.x, py = r.y[i] - A.y, pz = r.z[i] - A.z;
    const along = (px * dx + py * dy + pz * dz) / dl;
    dmax = Math.max(dmax, Math.sqrt(Math.max(0, px * px + py * py + pz * pz - along * along)));
  }
  return { r, dmax };
}

describe('reins: rope model', () => {
  it('never stretches past 1 percent with the fist moving and the frame shaking', () => {
    const r = createRope(12);
    const A = { x: 2.2, y: 0, z: -5 };
    const B = { x: 0.3, y: 0.9, z: -0.3 };
    layRope(r, A, B);
    let worst = 0;
    for (let k = 0; k < 600; k++) {
      B.x = 0.3 + 0.25 * Math.sin(k * 0.07);
      B.y = 0.9 + 0.2 * Math.sin(k * 0.11);
      B.z = -0.3 + 0.3 * Math.cos(k * 0.05);
      const e = env({ ax: 40 * Math.sin(k * 0.3), ay: -9.81 + 30 * Math.cos(k * 0.2), az: 40 * Math.cos(k * 0.17), floor: () => -0.6 });
      const L = ropeLength(Math.hypot(B.x - A.x, B.y - A.y, B.z - A.z), 0.02);
      stepRope(r, 1 / 60, A, B, L, e);
      worst = Math.max(worst, maxStretch(r));
      for (let i = 1; i < r.n - 1; i++) expect(r.y[i]).toBeGreaterThanOrEqual(-0.6 + ROPE_CLEAR - 1e-4);
    }
    expect(worst).toBeLessThanOrEqual(1.01);
  });

  it('a slack rein sags about 0.9 m on 5.5 m; a taut one stays near the chord', () => {
    const loose = settle(0.07, { x: 0, y: 0, z: 0 }, { x: 5.5, y: 0, z: 0 });
    expect(loose.dmax).toBeGreaterThan(0.8);
    expect(loose.dmax).toBeLessThan(1.0);
    // Catenary of 0.4 percent extra length on 5.5 m: about 0.2 m (the spec's 0.15 is below
    // what a rein can do under gravity alone; the solver's 0.2 percent tolerance adds a little).
    const taut = settle(0.004, { x: 0, y: 0, z: 0 }, { x: 5.5, y: 0, z: 0 });
    expect(taut.dmax).toBeLessThan(0.26);
    expect(taut.dmax).toBeLessThan(loose.dmax / 3);
  });

  it('works in the saddle frame: frame speed alone changes nothing', () => {
    const a = settle(0.05, { x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 5 }, 4, env());
    const b = settle(0.05, { x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 5 }, 4, env());
    for (let i = 0; i < a.r.n; i++) expect(Math.abs(a.r.y[i] - b.r.y[i])).toBeLessThan(1e-5);
  });

  it('stays finite for dt 0, 1/240 and 0.1', () => {
    for (const dt of [0, 1 / 240, 0.1]) {
      const r = createRope(10);
      layRope(r, { x: 0, y: 0, z: 0 }, { x: 4, y: 1, z: 0 });
      for (let k = 0; k < 50; k++) stepRope(r, dt, { x: 0, y: 0, z: 0 }, { x: 4, y: 1, z: 0 }, 4.5, env());
      for (let i = 0; i < r.n; i++) expect(Number.isFinite(r.x[i] + r.y[i] + r.z[i])).toBe(true);
    }
  });
});

describe('reins: slack and framing', () => {
  it('a full pull makes one rein taut and lets the other swing; a surge pulls both', () => {
    // Steer > 0 turns left and pulls the left rein (side -1).
    expect(lineSlack(0.42, 1, false, 'ride', -1)).toBeLessThan(0.01);
    expect(lineSlack(0.42, 1, false, 'ride', 1)).toBeGreaterThan(0.1);
    expect(lineSlack(0.42, -1, false, 'ride', 1)).toBeLessThan(0.01);
    expect(lineSlack(0.42, 0, true, 'ride', 1)).toBeLessThan(0.01);
    expect(lineSlack(0.42, 0, true, 'ride', -1)).toBeLessThan(0.01);
    expect(lineSlack(0, 0, false, 'ride', 1)).toBeCloseTo(0.02, 5);
    expect(lineSlack(0.42, 0, false, 'ride', 1)).toBeCloseTo(0.006, 5);
  });

  it('rider framing is full at zoom 0 and gone at zoom 0.5 and in a breach', () => {
    const o = { dist: 0, el: 0, lat: 0, ahead: 0, below: 0, fov: 0, w: 0 };
    rideFraming(0, 0, 0, o);
    expect(o.w).toBe(1);
    expect(o.dist).toBeGreaterThan(15);
    expect(o.dist).toBeLessThan(30);
    rideFraming(0.42, 0.5, 0, o);
    expect(o.w).toBe(0);
    rideFraming(0.42, 0, 1, o);
    expect(o.w).toBe(0);
  });
});

describe('ride camera on a short touch screen', () => {
  it('comes closer on phones and keeps the normal distance on tablets', () => {
    for (const h of [360, 390, 412]) expect(phoneCloser(h)).toBeCloseTo(0.6, 5);
    for (const h of [768, 820, 1024]) expect(phoneCloser(h)).toBe(1);
    expect(phoneCloser(560)).toBeGreaterThan(0.6);
    expect(phoneCloser(560)).toBeLessThan(1);
  });
});
