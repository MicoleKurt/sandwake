import { describe, it, expect } from 'vitest';
import { WORM, createWormSim } from '../src/worm/wormSim.js';
import { mulberry32 } from '../src/core/rng.js';

// The bite inside the running simulation: jaws shut on a calm ride and at rest, open in a surge, a
// breach climb, a roar and on arrival, and parted again whenever a Waker is placed.

const DT = 1 / 60;
const flat = { heightAt: () => 0, rockDistance: () => 600 };
const cmd = (o = {}) => ({ steer: 0, throttle: 0, surge: false, breach: false, roar: false, ...o });
const most = (sim) => Math.max(...sim.state.shut);
const make = (ridden) => {
  const sim = createWormSim(flat, mulberry32(4));
  sim.spawn(0, 0, 0, { phase: 'idle', emergence: 0.5, speed: ridden ? 14 : 0 });
  sim.setTarget(40, -60);
  if (ridden) sim.setRidden(true);
  return sim;
};

describe('the bite in the simulation', () => {
  it('bites on a calm ride, two or three times in 40 s, and tells the sound each time', () => {
    const sim = make(true);
    let bites = 0;
    let shut = 0;
    for (let i = 0; i < 40 * 60; i++) {
      sim.step(DT, cmd());
      sim.drainEvents((t) => (bites += t === 'worm:bite' ? 1 : 0));
      shut += most(sim) > 0.5 ? DT : 0;
    }
    expect(bites).toBeGreaterThanOrEqual(2);
    expect(bites).toBeLessThanOrEqual(4);
    expect(shut / 40).toBeLessThan(0.4);
  });

  it('is open through a roar, a surge and the climb of a breach', () => {
    for (const o of [{ surge: true, throttle: 1 }, { roar: true }, { breach: true, throttle: 1 }]) {
      const sim = make(true);
      for (let i = 0; i < 60 * 60 && most(sim) < 0.95; i++) sim.step(DT, cmd({ throttle: 1 }));
      expect(most(sim)).toBeGreaterThan(0.95);
      // Out of the bite within 0.7 s, though it had just shut.
      let open = 0;
      for (let i = 0; i < 80; i++) {
        sim.step(DT, cmd({ ...o, roar: !!o.roar && i === 0, breach: !!o.breach && i === 0 }));
        if (i > 42) open = Math.max(open, most(sim));
      }
      expect(open, JSON.stringify(o)).toBeLessThan(0.08);
    }
  });

  it('is parted through a breach, its landing and until the arch behind the head is back in the sand', () => {
    for (const o of [{}, { surge: true }, { throttle: 1 }, { throttle: -1 }]) {
      const sim = make(true);
      for (let i = 0; i < 6 * 60; i++) sim.step(DT, cmd({ throttle: 1 }));
      // One that had just shut lets go first: look from half a second into the climb.
      sim.step(DT, cmd({ throttle: 1, breach: true }));
      expect(sim.state.phase).toBe('breach');
      let high = 0;
      let after = 0;
      let bit = false;
      for (let i = 0; i < 40 * 60; i++) {
        sim.step(DT, cmd(o));
        // The front 200 m of the spine against the sand under it (flat, at 0).
        let top = -Infinity;
        for (let k = 0; k * WORM.DS < 200; k++) top = Math.max(top, sim.spine[k * 4 + 1] - sim.spine[k * 4 + 3]);
        const arch = top > 2;
        if (arch && i > 42) {
          high += DT;
          expect(most(sim), `${JSON.stringify(o)} at ${(i * DT).toFixed(2)} s, ${top.toFixed(1)} m clear`).toBeLessThan(0.02);
          if (sim.state.phase !== 'breach') after += DT;
        }
        bit ||= !arch && most(sim) > 0.9;
      }
      expect(high).toBeGreaterThan(5);
      expect(after, 'the arch outlasts the landing').toBeGreaterThan(0.5);
      if (!o.surge) expect(bit, 'later it bites again').toBe(true);
    }
  });

  it('at rest it bites beside the Caller, never when the Caller is far off', () => {
    for (const [x, near] of [[60, true], [240, false]]) {
      const sim = make(false);
      let top = 0;
      for (let i = 0; i < 25 * 60 && sim.state.phase === 'idle'; i++) {
        sim.setTarget(x, 0);
        sim.step(DT, cmd());
        top = Math.max(top, most(sim));
      }
      if (near) expect(top).toBeGreaterThan(0.9);
      else expect(top).toBe(0);
    }
  });

  it('is parted on arrival and after being placed anew', () => {
    const sim = make(true);
    for (let i = 0; i < 60 * 60 && most(sim) < 0.95; i++) sim.step(DT, cmd());
    sim.spawn(0, 900, Math.PI, { phase: 'approach' });
    sim.setTarget(0, 0);
    expect(most(sim)).toBe(0);
    for (let i = 0; i < 60 * 60 && sim.state.phase === 'approach'; i++) {
      sim.step(DT, cmd());
      if (sim.state.phase === 'approach') expect(most(sim)).toBe(0);
    }
  });
});
