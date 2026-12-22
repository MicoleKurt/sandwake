import { describe, it, expect, vi } from 'vitest';
import { WORM, BREACH_T, REAR_H, AI, SCALE, createWormSim, bodyRadius } from '../src/worm/wormSim.js';
import { mulberry32 } from '../src/core/rng.js';

vi.setConfig({ testTimeout: 30000 });

const DT = 1 / 60;
const N = WORM.NODE;
const flat = { heightAt: () => 0, rockDistance: () => 600 };

function cmd(o = {}) {
  return { steer: 0, throttle: 0, surge: false, breach: false, roar: false, ...o };
}

function drain(sim) {
  const out = [];
  sim.drainEvents((t, p) => out.push([t, p]));
  return out;
}

function px(sim, i) {
  return [sim.spine[i * 4], sim.spine[i * 4 + 1], sim.spine[i * 4 + 2]];
}

function fwd(sim, i) {
  const o = (N + i) * 4;
  return [sim.spine[o], sim.spine[o + 1], sim.spine[o + 2]];
}

/** Worst segment-length ratio error and worst adjacent-frame angle of the spine. */
function bodyShape(sim) {
  let stretch = 0;
  let kink = 0;
  for (let i = 0; i < N - 1; i++) {
    const a = px(sim, i);
    const b = px(sim, i + 1);
    const len = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    stretch = Math.max(stretch, Math.abs(len / WORM.DS - 1));
    const f = fwd(sim, i);
    const g = fwd(sim, i + 1);
    const d = Math.min(1, f[0] * g[0] + f[1] * g[1] + f[2] * g[2]);
    kink = Math.max(kink, Math.acos(d));
  }
  return { stretch, kink };
}

describe('breach shape', () => {
  it('segments keep DS within 10% and frames never kink more than 0.25 rad', () => {
    const sim = createWormSim(flat, mulberry32(7));
    sim.spawn(0, 0, 0, { phase: 'idle', emergence: 0.5, speed: 14 });
    sim.setRidden(true);
    for (let i = 0; i < 720; i++) sim.step(DT, cmd({ throttle: 1 }));
    sim.step(DT, cmd({ throttle: 1, breach: true }));
    expect(sim.state.phase).toBe('breach');
    let worstStretch = 0;
    let worstKink = 0;
    let peakSaddle = 0;
    for (let i = 0; i < Math.round((BREACH_T + 2) / DT); i++) {
      sim.step(DT, cmd({ throttle: 1 }));
      const { stretch, kink } = bodyShape(sim);
      worstStretch = Math.max(worstStretch, stretch);
      worstKink = Math.max(worstKink, kink);
      peakSaddle = Math.max(peakSaddle, sim.state.saddle[1]);
    }
    expect(worstStretch).toBeLessThan(0.1);
    expect(worstKink).toBeLessThan(0.25);
    // The rider goes up with the airborne front (the old 30 m, scaled with the apex).
    expect(peakSaddle).toBeGreaterThan(30 * SCALE.RAD_K);
  });
});

describe('rear', () => {
  function rearing() {
    const sim = createWormSim(flat, mulberry32(9));
    sim.setTarget(0, -120 * SCALE.LEN_K);
    sim.spawn(60 * SCALE.LEN_K, 0, -Math.PI / 2, { phase: 'idle', emergence: 0.5, speed: 3 });
    for (let i = 0; i < 120; i++) sim.step(DT, cmd());
    sim.roar();
    return sim;
  }

  it('towers about REAR_H (110 m), is staged and never moves the head too fast', () => {
    const sim = rearing();
    let top = 0;
    let tTop = 0;
    let maxV = 0;
    let prev = px(sim, 0);
    let worstStretch = 0;
    for (let i = 0; i < 600; i++) {
      sim.step(DT, cmd());
      const h = px(sim, 0);
      maxV = Math.max(maxV, Math.hypot(h[0] - prev[0], h[1] - prev[1], h[2] - prev[2]) / DT);
      prev = h;
      if (h[1] > top) {
        top = h[1];
        tTop = (i + 1) * DT;
      }
      worstStretch = Math.max(worstStretch, bodyShape(sim).stretch);
    }
    expect(top).toBeGreaterThan(REAR_H - 15);
    expect(top).toBeLessThan(REAR_H + 15);
    // Full height takes about 3-4 s, not one.
    expect(tTop).toBeGreaterThan(2.8);
    // The old 30 m/s cap for a 45 m rear, scaled with the height (same timing, taller column).
    expect(maxV).toBeLessThan(30 * (REAR_H / 45));
    expect(worstStretch).toBeLessThan(0.1);
  });

  it('ridden roar only lifts the head: nothing at or behind the saddle pitches', () => {
    const sim = createWormSim(flat, mulberry32(4));
    sim.spawn(0, 0, 0, { phase: 'idle', emergence: 0.5, speed: 8 });
    sim.setRidden(true);
    // Up to the mounted set speed first: the body rides higher as it speeds up.
    for (let i = 0; i < 360; i++) sim.step(DT, cmd());
    const saddleY0 = sim.state.saddle[1];
    sim.step(DT, cmd({ roar: true }));
    expect(drain(sim).some(([t]) => t === 'worm:roar')).toBe(true);
    let headUp = 0;
    for (let i = 0; i < 240; i++) {
      sim.step(DT, cmd());
      expect(sim.state.rear).toBe(0);
      expect(Math.abs(sim.state.saddle[1] - saddleY0)).toBeLessThan(0.6);
      expect(sim.state.saddleUp[1]).toBeGreaterThan(0.95);
      headUp = Math.max(headUp, sim.state.y);
    }
    expect(headUp).toBeGreaterThan(sim.state.y + 2);
  });
});

describe('approach watchdog', () => {
  it('a Waker spawned on rock gives up and leaves within 15 s', () => {
    // Rock everywhere except a far-away strip: the head can never make progress.
    const rocky = { heightAt: () => 0, rockDistance: (x) => (x < 1000 ? 0 : 600) };
    const sim = createWormSim(rocky, mulberry32(2));
    sim.setTarget(0, 0);
    sim.spawn(400, 0, -Math.PI / 2, { phase: 'approach', emergence: 0.12, speed: 30 });
    let left = -1;
    for (let i = 0; i < 15 / DT && left < 0; i++) {
      sim.step(DT, cmd());
      if (drain(sim).some(([t]) => t === 'worm:leave')) left = i * DT;
    }
    expect(left).toBeGreaterThan(0);
    expect(sim.state.present).toBe(false);
  });
});

describe('circle near rock', () => {
  it('rock 45 m from the player: no node comes within R + 4 m of the player', () => {
    // A rock disc of radius 55 centred 100 m north: the player at the origin is 45 m away.
    const disc = { heightAt: () => 0, rockDistance: (x, z) => Math.max(0, Math.hypot(x, z - 100) - 55) };
    const r0 = AI.ORBIT_MIN;
    for (const start of [
      [r0, 0, Math.PI],
      [-r0, 0, 0],
      [0, -r0, Math.PI / 2],
    ]) {
      const sim = createWormSim(disc, mulberry32(5));
      sim.setTarget(0, 0);
      sim.spawn(start[0], start[1], start[2], { phase: 'circle', emergence: 0.5, speed: AI.V_CIRCLE, center: { x: 0, z: 0 } });
      let worst = Infinity;
      for (let i = 0; i < 40 / DT; i++) {
        sim.step(DT, cmd());
        for (let k = 0; k < N; k++) {
          const d = Math.hypot(sim.spine[k * 4], sim.spine[k * 4 + 2]) - sim.spine[k * 4 + 3];
          worst = Math.min(worst, d);
        }
      }
      expect(worst).toBeGreaterThan(4);
    }
  });
});

describe('rock sensing cost', () => {
  it('riding around a butte calls rockDistance rarely once the cache is warm', () => {
    let calls = 0;
    // A 60 m butte, ridden round 40 m off its foot on the old animal; the gap scales with the
    // turn radius (rock sensing distances do).
    const bx = 400;
    const orbit = 60 + 40 * SCALE.TURN_K;
    const butte = {
      heightAt: () => 0,
      rockDistance: (x, z) => {
        calls++;
        return Math.max(0, Math.hypot(x - bx, z) - 60);
      },
    };
    const sim = createWormSim(butte, mulberry32(8));
    sim.spawn(bx - orbit, 0, 0, { phase: 'idle', emergence: 0.5, speed: 20 });
    sim.setRidden(true);
    sim.state.vSet = WORM.V_CRUISE;
    let worstStep = 0;
    let total = 0;
    let steps = 0;
    for (let lap = 0; lap < 2; lap++) {
      for (let i = 0; i < 40 / DT; i++) {
        calls = 0;
        // Steer to orbit the butte.
        const s = sim.state;
        const ang = Math.atan2(s.x - bx, s.z);
        const want = ang + Math.PI / 2 + (Math.hypot(s.x - bx, s.z) - orbit) * 0.02;
        const err = Math.atan2(Math.sin(want - s.heading), Math.cos(want - s.heading));
        sim.step(DT, cmd({ throttle: 1, steer: Math.max(-1, Math.min(1, 2 * err)) }));
        if (lap === 1) {
          worstStep = Math.max(worstStep, calls);
          total += calls;
          steps++;
        }
      }
    }
    expect(total / steps).toBeLessThan(0.3);
    expect(worstStep).toBeLessThanOrEqual(8);
  });
});

describe('bodyRadius sanity', () => {
  it('is positive everywhere', () => {
    for (let s = 0; s <= WORM.LENGTH; s += 1) expect(bodyRadius(s)).toBeGreaterThan(1);
  });
});
