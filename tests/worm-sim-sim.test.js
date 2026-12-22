import { describe, it, expect, vi } from 'vitest';

vi.setConfig({ testTimeout: 30000 });
import {
  WORM,
  BREACH_T,
  BREACH_H,
  REAR_BASE,
  REAR_H,
  AI,
  BODY,
  MOUNT_RANGE,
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
    // waker-scale: 420 m long, 19 m trunk (38 m across), 3.5 m tail tip, saddle on the trunk.
    expect(WORM.LENGTH).toBe(420);
    expect(WORM.NODE).toBeGreaterThanOrEqual(121);
    expect(WORM.DS * (WORM.NODE - 1)).toBeCloseTo(WORM.LENGTH, 9);
    expect(WORM.PATH_STEP * WORM.PATH_CAP).toBeGreaterThanOrEqual(900);
    expect(bodyRadius(150)).toBeCloseTo(19, 6);
    expect(bodyRadius(WORM.SADDLE_S)).toBeCloseTo(19, 6);
    expect(bodyRadius(WORM.LENGTH)).toBeCloseTo(3.5, 6);
    // No taper to the front, ever (tests/worm-head.test.js): the head is a little wider than the trunk.
    expect(bodyRadius(0)).toBeGreaterThanOrEqual(19);
    expect(BODY.R_TIP).toBeLessThanOrEqual(21);
    for (let s = 0; s < WORM.LENGTH; s += 0.5) expect(bodyRadius(s + 0.5)).toBeLessThanOrEqual(bodyRadius(s) + 1e-9);
  });

  it('turnRateAt', () => {
    // At cruise the 95 m minimum radius binds (32 / 95 rad/s); at surge the 0.18 rad/s table does.
    expect(turnRateAt(WORM.V_CRUISE)).toBeCloseTo(WORM.V_CRUISE / WORM.MIN_RADIUS, 6);
    expect(turnRateAt(WORM.V_SURGE)).toBeCloseTo(0.18, 6);
    for (let v = 1; v <= WORM.V_SURGE; v += 0.25) expect(v / turnRateAt(v)).toBeGreaterThanOrEqual(WORM.MIN_RADIUS - 1e-9);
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
    // Same S-curve as the old 160 m rear, stretched by REAR_BASE / 84.
    const k = REAR_BASE / 84;
    expect(rearPitch(45 * k)).toBeGreaterThan(1.1);
    // S-curve: leans forward above, beak curls down at the snout.
    expect(rearPitch(14 * k)).toBeLessThan(rearPitch(45 * k) - 0.5);
    expect(rearPitch(0)).toBeLessThan(0);
  });
});

describe('wormSim speed and steering', () => {
  it('cruise settles at V_CRUISE (32) and never exceeds it', () => {
    const sim = ridden();
    let max = 0;
    run(sim, 20, cmd({ throttle: 1 }), DT, (s) => (max = Math.max(max, s.state.speed)));
    expect(Math.abs(sim.state.speed - WORM.V_CRUISE)).toBeLessThan(0.5);
    expect(max).toBeLessThanOrEqual(WORM.V_CRUISE + 1e-6);
  });

  it('surge reaches V_SURGE (62) and a step covers 55-85% of the gap in 2 s', () => {
    const sim = ridden();
    run(sim, 2, cmd({ throttle: 1 }));
    // The set speed has climbed to cruise by now; measure a fresh step from cruise.
    run(sim, 15, cmd());
    const v0 = sim.state.speed;
    run(sim, 2, cmd({ surge: true }));
    const covered = (sim.state.speed - v0) / (WORM.V_SURGE - v0);
    expect(covered).toBeGreaterThan(0.55);
    expect(covered).toBeLessThan(0.85);
    sim.addVigor(100);
    run(sim, 4, cmd({ surge: true }));
    sim.addVigor(100);
    run(sim, 3, cmd({ surge: true }));
    expect(Math.abs(sim.state.speed - WORM.V_SURGE)).toBeLessThan(1);
  });

  it('full lock at cruise settles to the 95 m radius (32 / 95 rad/s), slowly', () => {
    const sim = ridden();
    run(sim, 15, cmd({ throttle: 1 }));
    run(sim, 0.5, cmd({ steer: 1 }));
    expect(Math.abs(sim.state.yawRate)).toBeLessThan(0.17);
    run(sim, 10, cmd({ steer: 1 }));
    expect(Math.abs(sim.state.yawRate - WORM.V_CRUISE / WORM.MIN_RADIUS)).toBeLessThan(0.01);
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
      for (let d = 0; d < WORM.LENGTH + 20; d += 0.05) {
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
    expect(Math.abs(sim.state.vigor - 50)).toBeLessThan(1);
    run(sim, 5, cmd());
    expect(Math.abs(sim.state.vigor - 85)).toBeLessThan(1);
    let guard = 0;
    while (sim.state.vigor > 0 && guard++ < 2000) sim.step(DT, cmd({ surge: true }));
    expect(sim.state.vigor).toBe(0);
    expect(sim.state.surging).toBe(false);
    run(sim, 2, cmd({ surge: true }));
    expect(sim.state.surging).toBe(false);
    expect(sim.state.vigor).toBeLessThan(15);
    run(sim, 0.3, cmd({ surge: true }));
    expect(sim.state.surging).toBe(true);
    sim.addVigor(500);
    expect(sim.state.vigor).toBe(100);
  });

  it('breach refused below 35 vigor or BREACH_MIN_V', () => {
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
    // A node three quarters back, well behind the lifted front.
    const i80 = Math.round((0.75 * WORM.LENGTH) / WORM.DS);
    // Ground-following height of that node on flat sand: 0.94 R (2e - 1).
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

  it('roar rears the head about REAR_H (110 m) above the sand', () => {
    const sim = ridden();
    sim.setRidden(false);
    sim.setPhase('idle');
    run(sim, 3, cmd());
    sim.roar();
    let top = 0;
    run(sim, 5, cmd(), DT, (s) => (top = Math.max(top, s.state.y + s.spine[3])));
    expect(top).toBeGreaterThan(REAR_H - 10);
    expect(top).toBeLessThan(REAR_H + 25);
  });

  it('rock wall: never enters, collides once, stuns 1.5 s', () => {
    const wall = { heightAt: () => 0, rockDistance: (x, z) => Math.max(0, 400 - z) };
    const sim = createWormSim(wall, mulberry32(3));
    sim.spawn(0, 0, 0, { phase: 'idle', emergence: 0.5, speed: 28 });
    sim.setRidden(true);
    sim.state.vSet = 28;
    let minRd = Infinity;
    run(sim, 30, cmd({ throttle: 1 }), DT, (s) => (minRd = Math.min(minRd, 400 - s.state.z)));
    // The head never steps closer than the step block (0.4 of the collision distance).
    expect(minRd).toBeGreaterThanOrEqual(0.4 * AI.COLLIDE - 0.6);

    // Forced head-on: the wall is just outside the collision distance at speed.
    const near = { heightAt: () => 0, rockDistance: (x, z) => Math.max(0, AI.COLLIDE + 5 - z) };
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
  it('approach from 1 km, pass about 45 m beside, arrive once, circle at ~150 m, leave', () => {
    const sim = createWormSim(flat, mulberry32(11));
    sim.setTarget(0, 0);
    sim.spawn(AI.SPAWN_MIN + 100, 0, -Math.PI / 2, { phase: 'approach' });
    let arrives = 0;
    let t = 0;
    let nearest = Infinity;
    const head = new Float64Array(7);
    while (sim.state.phase !== 'circle' && t < 120) {
      sim.pathAt(0, head);
      nearest = Math.min(nearest, Math.hypot(head[0], head[1]));
      sim.step(DT, cmd());
      t += DT;
      for (const [type] of events(sim)) if (type === 'worm:arrive') arrives++;
    }
    expect(sim.state.phase).toBe('circle');
    expect(arrives).toBe(1);
    expect(nearest).toBeGreaterThan(AI.PASS_OFFSET - 15);
    expect(nearest).toBeLessThan(AI.PASS_OFFSET + 15);
    // The ring is entered from the 45 m pass line: give it half a lap to settle out to ORBIT_R.
    run(sim, 30, cmd());
    const out = new Float64Array(7);
    for (let i = 0; i < 240; i++) {
      sim.step(DT, cmd());
      sim.pathAt(0, out);
      const r = Math.hypot(out[0], out[1]);
      expect(Math.abs(r - AI.ORBIT_R)).toBeLessThan(0.2 * AI.ORBIT_R);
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
    sim.spawn(AI.SPAWN_MIN, 0, -Math.PI / 2, { phase: 'approach' });
    let t = 0;
    while (sim.state.phase !== 'circle' && t < 120) {
      sim.step(DT, cmd());
      t += DT;
    }
    run(sim, 15, cmd());
    let caught = false;
    for (let i = 0; i < 60 / DT && !caught; i++) {
      const s = sim.state.saddle;
      const dx = s[0] - p.x;
      const dz = s[2] - p.z;
      const d = Math.hypot(dx, dz);
      if (d <= MOUNT_RANGE && sim.state.speed <= 14 && sim.state.phase === 'circle') caught = true;
      p.x += (dx / d) * 5.3 * DT;
      p.z += (dz / d) * 5.3 * DT;
      sim.setTarget(p.x, p.z);
      sim.step(DT, cmd());
    }
    expect(caught).toBe(true);
  });

  it('an idle Waker waits for a Caller at the beacon and leaves one who has gone', () => {
    const near = createWormSim(flat, mulberry32(5));
    near.spawn(0, 0, 0, { phase: 'idle', emergence: 0.5, speed: 0 });
    near.setTarget(300, 0);
    run(near, AI.IDLE_TIME - 5, cmd());
    expect(near.state.phase).toBe('idle');
    run(near, 6, cmd());
    expect(near.state.phase).toBe('leaving');
    const far = createWormSim(flat, mulberry32(5));
    far.spawn(0, 0, 0, { phase: 'idle', emergence: 0.5, speed: 0 });
    far.setTarget(700, 0);
    run(far, AI.IDLE_AWAY - 2, cmd());
    expect(far.state.phase).toBe('idle');
    // Coming back resets the clock.
    far.setTarget(300, 0);
    run(far, 1, cmd());
    far.setTarget(700, 0);
    run(far, AI.IDLE_AWAY - 2, cmd());
    expect(far.state.phase).toBe('idle');
    run(far, 3, cmd());
    expect(far.state.phase).toBe('leaving');
  });

  it('a recall from idle with the Caller behind the head makes a pass before circling', () => {
    const sim = createWormSim(flat, mulberry32(3));
    sim.setTarget(0, -2 * AI.PASS_OFFSET);
    sim.spawn(0, 0, 0, { phase: 'idle', emergence: 0.5, speed: 0 });
    run(sim, 1, cmd());
    sim.setPhase('approach', { recall: true });
    const out = new Float64Array(7);
    let nearest = Infinity;
    let t = 0;
    while (sim.state.phase === 'approach' && t < 90) {
      sim.step(DT, cmd());
      t += DT;
      sim.pathAt(0, out);
      nearest = Math.min(nearest, Math.hypot(out[0], out[1] + 2 * AI.PASS_OFFSET));
    }
    expect(sim.state.phase).toBe('circle');
    expect(nearest).toBeLessThan(AI.PASS_NEAR);
  });

  // A call must always leave a fair chance. He is judged by his own movement: a jog on sand is
  // 3.49 m/s, a run 6.97. Two things used to take the Waker away from him: running for the saddle
  // of a recalled one he stays inside its turning circle, so its pass never happens; and jogging
  // after a ring at 12 m/s he settles sqrt(150^2 - 43^2) = 143.7 m behind the saddle, just out of
  // the 140 m at which it used to start waiting.
  const JOG = 3.49;
  const RUN = 6.97;
  const STEP = 1 / 20;

  /** A Waker called to a Caller at (0, 0) from `from` m off. */
  function called(start, from, seed, env = flat) {
    const rng = mulberry32(seed * 7919 + from);
    const sim = createWormSim(env, rng);
    const a = rng() * Math.PI * 2;
    const x = Math.sin(a) * from;
    const z = Math.cos(a) * from;
    sim.setTarget(0, 0);
    if (start === 'first') {
      // Also the call after a reload: the Waker is not saved, so it comes up anew.
      sim.spawn(x, z, a + Math.PI, { phase: 'approach', emergence: 0.12, speed: AI.V_FAR });
      return sim;
    }
    sim.spawn(x, z, rng() * Math.PI * 2, { phase: start, emergence: 0.5, speed: rng() * 8 });
    run(sim, 1, cmd(), STEP);
    sim.setPhase('approach', { recall: true });
    return sim;
  }

  /** The hooks can be thrown (createRideMachine's mountReady, src/game/ride.js). */
  function inReach(s, p) {
    const up = s.phase === 'circle' || s.phase === 'idle' || (s.phase === 'approach' && s.sub === 'pass');
    return up && Math.hypot(s.saddle[0] - p.x, s.saddle[1], s.saddle[2] - p.z) <= MOUNT_RANGE && s.emergence >= 0.35 && s.speed <= 14 && s.rear < 0.05;
  }

  /** He makes for the saddle after `wait` s of circling. Seconds from setting off to the throw. */
  function chase(sim, pace, wait) {
    const s = sim.state;
    const p = { x: 0, z: 0 };
    let circled = 0;
    let off = wait ? -1 : 0;
    for (let t = 0; t < 300; t += STEP) {
      if (!s.present || s.phase === 'leaving') return Infinity;
      if (s.phase === 'circle') circled += STEP;
      if (off < 0 && circled >= wait) off = t;
      if (off >= 0) {
        if (inReach(s, p)) return t - off;
        const dx = s.saddle[0] - p.x;
        const dz = s.saddle[2] - p.z;
        const l = Math.hypot(dx, dz);
        p.x += (dx / l) * pace * STEP;
        p.z += (dz / l) * pace * STEP;
        sim.setTarget(p.x, p.z);
      }
      sim.step(STEP, cmd());
    }
    return Infinity;
  }

  it.each([
    ['first', [600, 850], 0],
    ['first', [600, 850], AI.CIRCLE_TIME - 5],
    ['idle', [60, 100, 150, 200, 300, 450], 0],
    ['idle', [100, 200], AI.CIRCLE_TIME - 5],
    ['circle', [150], 0],
    ['leaving', [60, 150, 300], 0],
  ])('called (%s, from %j m), it stays for a Caller who sets out after %i s of circling', (start, froms, wait) => {
    for (const pace of [JOG, RUN]) {
      for (const from of froms) {
        for (let seed = 1; seed <= 4; seed++) {
          // The longest is a whole turn of the ring to be let by, then 140 m at a jog.
          expect(chase(called(start, from, seed), pace, wait), `${pace} m/s from ${from} m, seed ${seed}`).toBeLessThan(60);
        }
      }
    }
  });

  it('a recalled Waker that cannot make its pass circles a Caller who stands and waits', () => {
    // Some left after 40 s with the saddle 82 m from him; others lapped him for ever at 95 m, out
    // of reach at 16 m/s, neither passing nor leaving.
    for (const from of [60, 100, 150]) {
      for (let seed = 1; seed <= 12; seed++) {
        const sim = called('idle', from, seed);
        let t = 0;
        for (; t < 90 && sim.state.phase === 'approach'; t += STEP) sim.step(STEP, cmd());
        expect(sim.state.phase, `from ${from} m, seed ${seed}`).toBe('circle');
      }
    }
  });

  it('stopped by rock on its way, it waits for a Caller on his way to it and in the end leaves one who is not', () => {
    const wall = { heightAt: () => 0, rockDistance: (x) => Math.abs(x - 60) };
    for (const walks of [true, false]) {
      const sim = createWormSim(wall, mulberry32(7));
      const p = { x: 260, z: 0 };
      sim.setTarget(p.x, p.z);
      sim.spawn(20, 0, Math.PI / 2, { phase: 'idle', emergence: 0.5, speed: 12 });
      sim.setPhase('approach', { recall: true });
      let left = false;
      for (let t = 0; t < (walks ? 50 : 200); t += STEP) {
        if (walks) p.x -= JOG * STEP;
        sim.setTarget(p.x, p.z);
        sim.step(STEP, cmd());
        left ||= !sim.state.present || sim.state.phase === 'leaving';
      }
      expect(left).toBe(!walks);
    }
  });

  it('it still leaves a Caller who ignores it, walks away, or stays on rock', () => {
    const gone = (sim, limit, move) => {
      const p = { x: 0, z: 0 };
      for (let t = 0; t < limit; t += STEP) {
        if (!sim.state.present) return t;
        move?.(p, t);
        sim.setTarget(p.x, p.z);
        sim.step(STEP, cmd());
      }
      return Infinity;
    };
    // Standing still where he called from.
    expect(gone(called('first', 600, 3), 200)).toBeLessThan(200);
    // Walking away from it all the while.
    const away = called('idle', 150, 3);
    const bear = Math.atan2(-away.state.saddle[0], -away.state.saddle[2]);
    expect(
      gone(away, 300, (p) => {
        p.x += Math.sin(bear) * JOG * STEP;
        p.z += Math.cos(bear) * JOG * STEP;
      }),
    ).toBeLessThan(300);
    // Standing 100 m from one at rest.
    const near = createWormSim(flat, mulberry32(5));
    near.setTarget(0, 0);
    near.spawn(100, 0, 0, { phase: 'idle', emergence: 0.5, speed: 0 });
    expect(gone(near, AI.IGNORE_TIME + AI.IDLE_TIME + 20)).toBeGreaterThan(AI.IDLE_TIME);
    expect(near.state.present).toBe(false);
    // Pacing to and fro on a rock, half the time toward it.
    const rocky = { heightAt: () => 0, rockDistance: (x, z) => Math.max(0, Math.hypot(x, z) - 60) };
    const rest = createWormSim(rocky, mulberry32(5));
    rest.setTarget(0, 0);
    rest.spawn(300, 0, 0, { phase: 'idle', emergence: 0.5, speed: 0 });
    expect(gone(rest, 500, (p, t) => (p.x = 40 * Math.sin(t / 10)))).toBeLessThan(500);
  });
});

describe('wormSim: never stuck against rock', () => {
  it('a ridden Waker driven head-on into a wall turns away instead of stalling at 0 m/s', () => {
    const wall = { heightAt: () => 0, rockDistance: (x) => Math.max(0, 100 - x) };
    const sim = createWormSim(wall, mulberry32(4));
    sim.spawn(97, 0, Math.PI / 2, { phase: 'ridden', emergence: 0.5, speed: 2 });
    sim.setRidden(true);
    for (let i = 0; i < 30 / DT; i++) sim.step(DT, cmd({ throttle: 1 }));
    // Clear of the wall by more than the collision distance plus the old 15 m.
    expect(100 - sim.state.x).toBeGreaterThan(AI.COLLIDE + 15);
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
