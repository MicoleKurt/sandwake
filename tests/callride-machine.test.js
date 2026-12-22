import { describe, it, expect } from 'vitest';
import { createRideMachine, HORN_TIME, STOMP_TIMES, hornToast } from '../src/game/ride.js';
import { ACCEL, PACE, approachVelocity } from '../src/player/player.js';

const base = { hornDown: false, use: false, surface: 'sand', rockDistance: 300, wormPresent: false, wormPhase: 'none', wormSub: '', saddleDist: Infinity, emergence: 0, speed: 0, grounded: true, hSpeed: 0 };
/** Step the machine, recording every event with the machine time it fired at. */
function run(m, seconds, o = {}, dt = 0.01, log = []) {
  let t = 0;
  while (t < seconds - 1e-9) {
    const h = Math.min(dt, seconds - t);
    t += h;
    for (const e of m.update(h, { ...base, ...o })) log.push({ ...e, at: m.state.phase === 'horn' ? m.state.t : -1 });
  }
  return log;
}

describe('stomping call: machine', () => {
  it('holding F on sand: start, three stomps at 0.6, 1.2, 1.8, then the call and the summon', () => {
    const m = createRideMachine();
    const log = [];
    let t = 0;
    const at = {};
    while (t < HORN_TIME + 0.05) {
      t += 0.01;
      for (const e of m.update(0.01, { ...base, hornDown: true })) {
        log.push(e);
        if (e.type === 'call:stomp') at[e.payload.n] = t;
      }
    }
    expect(log.map((e) => e.type)).toEqual(['horn:start', 'call:stomp', 'call:stomp', 'call:stomp', 'horn:sound', '_summon']);
    expect(STOMP_TIMES).toEqual([0.6, 1.2, 1.8]);
    // The phase clock starts on the frame after horn:start.
    expect(at[1] - at[1]).toBe(0);
    expect(at[2] - at[1]).toBeCloseTo(0.6, 1);
    expect(at[3] - at[2]).toBeCloseTo(0.6, 1);
    expect(log[3].payload).toEqual({ n: 3, ok: true });
    expect(log[4].payload).toEqual({ ok: true });
  });

  it('a 0.25 s frame across 0.6 still yields stomp 1', () => {
    const m = createRideMachine();
    m.update(0.01, { ...base, hornDown: true });
    m.update(0.5, { ...base, hornDown: true });
    const evs = m.update(0.25, { ...base, hornDown: true });
    expect(evs.filter((e) => e.type === 'call:stomp').map((e) => e.payload.n)).toEqual([1]);
  });

  it('release at 1.0 s: exactly one stomp, then a cancel', () => {
    const m = createRideMachine();
    const log = run(m, 1.0, { hornDown: true });
    run(m, 0.02, {}, 0.01, log);
    expect(log.filter((e) => e.type === 'call:stomp').length).toBe(1);
    expect(log.map((e) => e.type)).toContain('horn:cancel');
    expect(log.map((e) => e.type)).not.toContain('horn:sound');
    expect(m.state.phase).toBe('foot');
  });

  it('on rock all three stomps carry ok false and the toast says open sand', () => {
    const m = createRideMachine();
    const log = run(m, HORN_TIME + 0.05, { hornDown: true, surface: 'rock' });
    const st = log.filter((e) => e.type === 'call:stomp');
    expect(st.length).toBe(3);
    expect(st.every((e) => e.payload.ok === false)).toBe(true);
    const toast = log.find((e) => e.type === 'ui:toast');
    expect(toast.payload.text).toMatch(/open sand/i);
    expect(hornToast('near-rock')).toMatch(/open sand/i);
  });

  it('never starts off the ground; leaving the ground or walking off cancels', () => {
    const m = createRideMachine();
    expect(run(m, 0.5, { hornDown: true, grounded: false }).map((e) => e.type)).not.toContain('horn:start');
    const a = createRideMachine();
    const la = run(a, 0.3, { hornDown: true });
    run(a, 0.05, { hornDown: true, grounded: false }, 0.01, la);
    expect(la.map((e) => e.type)).toEqual(['horn:start', 'horn:cancel']);
    const b = createRideMachine();
    const lb = run(b, 0.5, { hornDown: true, hSpeed: 3 });
    expect(lb.map((e) => e.type)).toEqual(['horn:start']);
    run(b, 0.35, { hornDown: true, hSpeed: 3 }, 0.01, lb); // 0.55 s to brake from a run
    expect(lb.map((e) => e.type)).toEqual(['horn:start', 'horn:cancel']);
  });

  it.each([60, 20])('a call begun straight out of a run is not dropped while the Caller brakes (%i fps)', (fps) => {
    const m = createRideMachine();
    const vel = { x: 0, z: PACE.run }; // on hard ground: the fastest he can be
    const types = [];
    for (let i = 0; i < Math.round((HORN_TIME + 0.05) * fps); i++) {
      // The machine sees the speed of the frame before, as in the game.
      for (const e of m.update(1 / fps, { ...base, hornDown: true, hSpeed: Math.hypot(vel.x, vel.z) })) types.push(e.type);
      approachVelocity(vel, 0, 0, true, false, 1 / fps, ACCEL.call);
    }
    expect(types).not.toContain('horn:cancel');
    expect(types).toContain('horn:sound');
  });

  it('recall and cooldown behave as before', () => {
    const m = createRideMachine();
    run(m, HORN_TIME + 0.05, { hornDown: true });
    run(m, 0.05, {});
    expect(m.state.cooldown).toBeGreaterThan(19);
    run(m, 21, { wormPresent: true, wormPhase: 'circle', saddleDist: 300, emergence: 0.5, speed: 10 });
    const again = run(m, HORN_TIME + 0.05, { hornDown: true, wormPresent: true, wormPhase: 'circle', saddleDist: 300, emergence: 0.5, speed: 10 }).map((e) => e.type);
    expect(again).toContain('_recall');
  });
});
