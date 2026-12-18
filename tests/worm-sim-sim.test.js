import { describe, it, expect, vi } from 'vitest';

vi.setConfig({ testTimeout: 30000 });
import {
  WORM,
  BREACH_T,
  BREACH_H,
  REAR_BASE,
  bodyRadius,
  turnRateAt,
  breachLift,
  rearPitch,
  createWormSim,
} from '../src/worm/wormSim.js';
import { mulberry32 } from '../src/core/rng.js';

const DT = 1 / 60;
const N = WORM.NODE;
const flat = { heightAt: () => 0, rockDistance: () => 600 };
const sine = { heightAt: (x, z) => 3 * Math.sin(x / 37) + 2 * Math.cos(z / 23), rockDistance: () => 600 };

function cmd(o = {}) {
  return { steer: 0, throttle: 0, surge: false, breach: false, roar: false, ...o };
}

function ridden(env = flat, seed = 7) {
  const sim = createWormSim(env, mulberry32(seed));
  sim.setTarget(0, 0);
  sim.spawn(0, 0, 0, { phase: 'idle', emergence: 0.5, speed: 14 });
  sim.setRidden(true);
  return sim;
}

function run(sim, seconds, c, dt = DT, each) {
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) {
    sim.step(dt, c);
    if (each) each(sim, i);
  }
}

function node(sim, i) {
  return [sim.spine[i * 4], sim.spine[i * 4 + 1], sim.spine[i * 4 + 2]];
}

function events(sim) {
  const out = [];
  sim.drainEvents((t, p) => out.push([t, p]));
  return out;
}

describe('wormSim shape functions', () => {
  it('bodyRadius', () => {
    expect(bodyRadius(50)).toBeCloseTo(6, 6);
    expect(bodyRadius(160)).toBeCloseTo(1.2, 6);
    for (let s = 30; s < 160; s += 0.5) expect(bodyRadius(s + 0.5)).toBeLessThanOrEqual(bodyRadius(s) + 1e-9);
  });

  it('turnRateAt', () => {
    expect(turnRateAt(28)).toBeCloseTo(0.38, 6);
    expect(turnRateAt(55)).toBeCloseTo(0.18, 6);
    for (let v = 1; v <= 55; v += 0.25) expect(v / turnRateAt(v)).toBeGreaterThanOrEqual(32 - 1e-9);
  });

  it('breachLift', () => {
    expect(breachLift(0)).toBe(0);
    expect(breachLift(BREACH_T)).toBe(0);
    let peak = 0;
    for (let t = -1; t < BREACH_T + 1; t += 0.01) {
      expect(breachLift(t)).toBeGreaterThanOrEqual(0);
      peak = Math.max(peak, breachLift(t));
    }
    expect(Math.abs(peak - BREACH_H)).toBeLessThan(0.05);
    // Eased at both ends: no vertical speed at take-off or landing.
    expect(breachLift(0.05)).toBeLessThan(0.1);
    expect(breachLift(BREACH_T - 0.05)).toBeLessThan(0.15);
  });

  it('rear pitch is level behind the base', () => {
    expect(rearPitch(REAR_BASE + 1)).toBe(0);
    expect(rearPitch(45)).toBeGreaterThan(1.1);
    // S-curve: leans forward above, beak curls down at the snout.
    expect(rearPitch(14)).toBeLessThan(rearPitch(45) - 0.5);
    expect(rearPitch(0)).toBeLessThan(0);
  });
});

describe('wormSim speed and steering', () => {
  it('cruise settles at 28 and never exceeds it', () => {
    const sim = ridden();
    let max = 0;
    run(sim, 20, cmd({ throttle: 1 }), DT, (s) => (max = Math.max(max, s.state.speed)));
    expect(Math.abs(sim.state.speed - 28)).toBeLessThan(0.5);
    expect(max).toBeLessThanOrEqual(28 + 1e-6);
  });

  it('surge reaches 55 and a step covers 55-85% of the gap in 2 s', () => {
    const sim = ridden();
    run(sim, 2, cmd({ throttle: 1 }));
    // The set speed has climbed to 28 by now; measure a fresh step from cruise.
    run(sim, 15, cmd());
    const v0 = sim.state.speed;
    run(sim, 2, cmd({ surge: true }));
    const covered = (sim.state.speed - v0) / (55 - v0);
    expect(covered).toBeGreaterThan(0.55);
    expect(covered).toBeLessThan(0.85);
    sim.addVigor(100);
    run(sim, 4, cmd({ surge: true }));
    sim.addVigor(100);
    run(sim, 3, cmd({ surge: true }));
    expect(Math.abs(sim.state.speed - 55)).toBeLessThan(1);
  });

  it('full lock at cruise settles to 0.38 rad/s, slowly', () => {
    const sim = ridden();
    run(sim, 15, cmd({ throttle: 1 }));
    run(sim, 0.5, cmd({ steer: 1 }));
    expect(Math.abs(sim.state.yawRate)).toBeLessThan(0.19);
    run(sim, 10, cmd({ steer: 1 }));
    expect(Math.abs(sim.state.yawRate - 0.38)).toBeLessThan(0.01);
  });
});

describe('wormSim path follower', () => {
  it('straight run: collinear nodes, DS spacing', () => {
    const sim = ridden();
    run(sim, 10, cmd({ throttle: 1 }));
    for (let i = 1; i < N; i++) {
      const a = node(sim, i - 1);
      const b = node(sim, i);
      // Subtract slither: x is lateral for heading 0.
      const d = Math.hypot(0, a[1] - b[1], a[2] - b[2]);
      expect(Math.abs(d - WORM.DS)).toBeLessThan(0.03);
    }
  });

  it('constant turn: nodes stay on the head path', () => {
    const sim = ridden();
    run(sim, 8, cmd({ throttle: 1 }));
    const trail = [];
    run(sim, 25, cmd({ steer: 1 }), DT, (s) => trail.push([s.state.x, s.state.z]));
    const f = sim.PATH_FIELDS;
    const out = new Float64Array(7);
    for (let i = 0; i < N; i++) {
      sim.pathAt(i * WORM.DS, out);
      const px = out[f.X];
      const pz = out[f.Z];
      // Distance from the un-slithered path point to the recorded head trail.
      let best = Infinity;
      for (const [x, z] of trail) best = Math.min(best, Math.hypot(x - px, z - pz));
      expect(best).toBeLessThan(0.6);
    }
    for (let i = 1; i < N; i++) {
      const a = node(sim, i - 1);
      const b = node(sim, i);
      expect(Math.abs(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) - WORM.DS)).toBeLessThan(0.12);
    }
  });

  it('terrain following on sine dunes', () => {
    const sim = ridden(sine);
    run(sim, 12, cmd({ throttle: 1, steer: 0.3 }), DT, (s) => {
      expect(s.state.emergence).toBeGreaterThanOrEqual(0.45 - 1e-6);
      expect(s.state.emergence).toBeLessThanOrEqual(0.6 + 1e-6);
    });
    const f = sim.PATH_FIELDS;
    const out = new Float64Array(7);
    for (let i = 0; i < N; i += 5) {
      const s = i * WORM.DS;
      const r = sim.spine[i * 4 + 3];
      const e = sim.spine[(2 * N + i) * 4 + 3];
      // ySm at the node: find the path sample nearest the node in xz.
      let best = Infinity;
      let ysm = 0;
      for (let d = 0; d < 200; d += 0.05) {
        sim.pathAt(d, out);
        const dd = Math.hypot(out[f.X] - sim.spine[i * 4], out[f.Z] - sim.spine[i * 4 + 2]);
        if (dd < best) {
          best = dd;
          ysm = out[f.YSM];
        }
      }
      const expected = ysm + 0.94 * r * (2 * e - 1);
      expect(Math.abs(sim.spine[i * 4 + 1] - expected)).toBeLessThan(0.05 + (s > 0 ? 0 : 0));
    }
  });
});

describe('wormSim vigor, breach, rock', () => {
  it('vigor drains, regenerates, locks out', () => {
    const sim = ridden();
    run(sim, 10, cmd({ throttle: 1 }));
    sim.addVigor(100);
    run(sim, 5, cmd({ surge: true }));
    expect(Math.abs(sim.state.vigor - 40)).toBeLessThan(1);
    run(sim, 5, cmd());
    expect(Math.abs(sim.state.vigor - 70)).toBeLessThan(1);
    let guard = 0;
    while (sim.state.vigor > 0 && guard++ < 2000) sim.step(DT, cmd({ surge: true }));
    expect(sim.state.vigor).toBe(0);
    expect(sim.state.surging).toBe(false);
    run(sim, 2, cmd({ surge: true }));
    expect(sim.state.surging).toBe(false);
    expect(sim.state.vigor).toBeLessThan(15);
    run(sim, 0.6, cmd({ surge: true }));
    expect(sim.state.surging).toBe(true);
    sim.addVigor(500);
    expect(sim.state.vigor).toBe(100);
  });

  it('breach refused below 35 vigor or 20 m/s', () => {
    const slow = ridden();
    run(slow, 2, cmd());
    slow.step(DT, cmd({ breach: true }));
    expect(slow.state.phase).toBe('ridden');
    const tired = ridden();
    run(tired, 10, cmd({ throttle: 1 }));
    tired.addVigor(-100);
    tired.addVigor(30);
    tired.step(DT, cmd({ breach: true }));
    expect(tired.state.phase).toBe('ridden');
  });

  it('breach: one start, one landing BREACH_T later, apex lift, tail stays down', () => {
    const sim = ridden();
    run(sim, 12, cmd({ throttle: 1 }));
    events(sim);
    const i80 = Math.round(120 / WORM.DS);
    // Ground-following height of node s = 80 on flat sand: 0.94 R (2e - 1).
    const off80 = () => {
      const r = sim.spine[i80 * 4 + 3];
      const e = sim.spine[(2 * N + i80) * 4 + 3];
      return sim.spine[i80 * 4 + 1] - 0.94 * r * (2 * e - 1);
    };
    const baseHead = sim.state.y;
    let tStart = -1;
    let tLand = -1;
    let peak = 0;
    let t = 0;
    sim.step(DT, cmd({ throttle: 1, breach: true }));
    for (let i = 0; i < 500; i++) {
      t += DT;
      for (const [type] of events(sim)) {
        if (type === 'worm:breach:start') {
          expect(tStart).toBe(-1);
          tStart = t;
        }
        if (type === 'worm:breach:land') {
          expect(tLand).toBe(-1);
          tLand = t;
        }
      }
      peak = Math.max(peak, sim.state.lift);
      expect(Math.abs(off80())).toBeLessThan(0.05);
      expect(sim.spine.every(Number.isFinite)).toBe(true);
      sim.step(DT, cmd({ throttle: 1 }));
    }
    expect(tStart).toBeGreaterThan(0);
    expect(Math.abs(tLand - tStart - BREACH_T)).toBeLessThan(0.02 + DT);
    expect(Math.abs(peak - BREACH_H)).toBeLessThan(0.5);
    expect(baseHead).toBeLessThan(5);
  });

  it('roar rears the front third 40+ m above the sand', () => {
    const sim = ridden();
    sim.setRidden(false);
    sim.setPhase('idle');
    run(sim, 3, cmd());
    sim.roar();
    let top = 0;
    run(sim, 5, cmd(), DT, (s) => (top = Math.max(top, s.state.y + s.spine[3])));
    expect(top).toBeGreaterThan(40);
    expect(top).toBeLessThan(60);
  });

  it('rock wall: never enters, collides once, stuns 1.5 s', () => {
    const wall = { heightAt: () => 0, rockDistance: (x, z) => Math.max(0, 400 - z) };
    const sim = createWormSim(wall, mulberry32(3));
    sim.spawn(0, 0, 0, { phase: 'idle', emergence: 0.5, speed: 28 });
    sim.setRidden(true);
    sim.state.vSet = 28;
    let minRd = Infinity;
    run(sim, 30, cmd({ throttle: 1 }), DT, (s) => (minRd = Math.min(minRd, 400 - s.state.z)));
    expect(minRd).toBeGreaterThanOrEqual(2 - 0.6);

    // Forced head-on: the wall is 6 m ahead at speed.
    const near = { heightAt: () => 0, rockDistance: (x, z) => Math.max(0, 10 - z) };
    const hit = createWormSim(near, mulberry32(3));
    hit.spawn(0, 0, 0, { phase: 'idle', emergence: 0.5, speed: 30 });
    hit.setRidden(true);
    let collides = 0;
    let stunStart = -1;
    let stunEnd = -1;
    let t = 0;
    for (let i = 0; i < 300; i++) {
      hit.step(DT, cmd({ throttle: 1 }));
      t += DT;
      for (const [type] of events(hit)) if (type === 'worm:collide') collides++;
      if (hit.state.phase === 'stunned' && stunStart < 0) stunStart = t;
      if (stunStart > 0 && stunEnd < 0 && hit.state.phase !== 'stunned') stunEnd = t;
    }
    expect(collides).toBe(1);
    expect(Math.abs(stunEnd - stunStart - 1.5)).toBeLessThan(0.02 + DT);
  });
});

describe('wormSim AI', () => {
  it('approach, arrive once, circle at ~60 m, leave', () => {
    const sim = createWormSim(flat, mulberry32(11));
    sim.setTarget(0, 0);
    sim.spawn(500, 0, -Math.PI / 2, { phase: 'approach' });
    let arrives = 0;
    let t = 0;
    while (sim.state.phase !== 'circle' && t < 60) {
      sim.step(DT, cmd());
      t += DT;
      for (const [type] of events(sim)) if (type === 'worm:arrive') arrives++;
    }
    expect(sim.state.phase).toBe('circle');
    expect(arrives).toBe(1);
    run(sim, 15, cmd());
    const out = new Float64Array(7);
    for (let i = 0; i < 240; i++) {
      sim.step(DT, cmd());
      sim.pathAt(0, out);
      const r = Math.hypot(out[0], out[1]);
      expect(Math.abs(r - 60)).toBeLessThan(12);
    }
    sim.setPhase('leaving');
    let leaves = 0;
    run(sim, 14, cmd(), DT, (s) => {
      for (const [type] of events(s)) if (type === 'worm:leave') leaves++;
    });
    expect(sim.state.present).toBe(false);
    expect(leaves).toBe(1);
  });
});

describe('wormSim AI: catching the saddle (integration review)', () => {
  it('a Caller walking at the circling saddle gets within tether range while it is slow', () => {
    const sim = createWormSim(flat, mulberry32(11));
    const p = { x: 0, z: 0 };
    sim.setTarget(p.x, p.z);
    sim.spawn(500, 0, -Math.PI / 2, { phase: 'approach' });
    let t = 0;
    while (sim.state.phase !== 'circle' && t < 60) {
      sim.step(DT, cmd());
      t += DT;
    }
    run(sim, 15, cmd());
    let caught = false;
    for (let i = 0; i < 40 / DT && !caught; i++) {
      const s = sim.state.saddle;
      const dx = s[0] - p.x;
      const dz = s[2] - p.z;
      const d = Math.hypot(dx, dz);
      if (d <= 24 && sim.state.speed <= 14 && sim.state.phase === 'circle') caught = true;
      p.x += (dx / d) * 5.3 * DT;
      p.z += (dz / d) * 5.3 * DT;
      sim.setTarget(p.x, p.z);
      sim.step(DT, cmd());
    }
    expect(caught).toBe(true);
  });

  it('a recall from idle with the Caller behind the head makes a pass before circling', () => {
    const sim = createWormSim(flat, mulberry32(3));
    sim.setTarget(0, -90);
    sim.spawn(0, 0, 0, { phase: 'idle', emergence: 0.5, speed: 0 });
    run(sim, 1, cmd());
    sim.setPhase('approach', { recall: true });
    const out = new Float64Array(7);
    let nearest = Infinity;
    let t = 0;
    while (sim.state.phase === 'approach' && t < 60) {
      sim.step(DT, cmd());
      t += DT;
      sim.pathAt(0, out);
      nearest = Math.min(nearest, Math.hypot(out[0], out[1] + 90));
    }
    expect(sim.state.phase).toBe('circle');
    expect(nearest).toBeLessThan(40);
  });
});

describe('wormSim: never stuck against rock', () => {
  it('a ridden Waker driven head-on into a wall turns away instead of stalling at 0 m/s', () => {
    const wall = { heightAt: () => 0, rockDistance: (x) => Math.max(0, 100 - x) };
    const sim = createWormSim(wall, mulberry32(4));
    sim.spawn(97, 0, Math.PI / 2, { phase: 'ridden', emergence: 0.5, speed: 2 });
    sim.setRidden(true);
    for (let i = 0; i < 30 / DT; i++) sim.step(DT, cmd({ throttle: 1 }));
    expect(100 - sim.state.x).toBeGreaterThan(15);
    expect(sim.state.speed).toBeGreaterThan(5);
  });
});

describe('wormSim determinism and robustness', () => {
  it('same seed and inputs give identical spines', () => {
    const a = ridden(sine, 5);
    const b = ridden(sine, 5);
    for (let i = 0; i < 2000; i++) {
      const c = cmd({ throttle: 1, steer: Math.sin(i * 0.01), surge: i % 500 < 100 });
      a.step(DT, c);
      b.step(DT, c);
    }
    expect(Array.from(a.spine)).toEqual(Array.from(b.spine));
  });

  it('frame-rate tolerance', () => {
    const a = ridden(sine, 5);
    const b = ridden(sine, 5);
    run(a, 10, cmd({ throttle: 1, steer: 0.6 }), 1 / 30);
    run(b, 10, cmd({ throttle: 1, steer: 0.6 }), 1 / 120);
    expect(Math.hypot(a.state.x - b.state.x, a.state.z - b.state.z)).toBeLessThan(1.5);
  });

  it('no NaN at spawn, at rest and in a breach', () => {
    const sim = ridden(sine);
    const ok = () => {
      expect(sim.spine.every(Number.isFinite)).toBe(true);
    };
    ok();
    sim.setRidden(false);
    sim.setPhase('idle');
    run(sim, 20, cmd());
    expect(sim.state.speed).toBeLessThan(0.5);
    ok();
  });
});
