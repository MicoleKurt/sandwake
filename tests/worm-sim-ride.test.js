import { describe, it, expect } from 'vitest';
import { createRideMachine, HORN_TIME, MOUNT_TIME, DISMOUNT_TIME, MOUNT_RANGE } from '../src/game/ride.js';

const DT = 1 / 100;

function inp(o = {}) {
  return {
    hornDown: false,
    use: false,
    surface: 'sand',
    rockDistance: 300,
    wormPresent: false,
    wormPhase: 'none',
    wormSub: '',
    saddleDist: Infinity,
    emergence: 0,
    speed: 0,
    ...o,
  };
}

const READY = { wormPresent: true, wormPhase: 'circle', saddleDist: 10, emergence: 0.5, speed: 10 };

/** Run for `seconds`; returns every event type in order. */
function run(m, seconds, o) {
  const types = [];
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) for (const e of m.update(DT, inp(o))) types.push(e);
  return types;
}

function horn(m, seconds, o = {}) {
  const evs = run(m, seconds, { hornDown: true, ...o });
  return evs.concat(run(m, DT, o));
}

describe('ride machine: horn', () => {
  it('cancel before 1.8 s, sound at 1.8 s', () => {
    const a = createRideMachine();
    const ea = horn(a, 1.79).map((e) => e.type);
    expect(ea).toEqual(['horn:start', 'call:stomp', 'call:stomp', 'horn:cancel']);
    expect(a.state.phase).toBe('foot');
    const b = createRideMachine();
    const eb = run(b, HORN_TIME + DT, { hornDown: true });
    expect(eb.map((e) => e.type)).toEqual(['horn:start', 'call:stomp', 'call:stomp', 'call:stomp', 'horn:sound', '_summon']);
    expect(eb[4].payload).toEqual({ ok: true });
    expect(b.state.phase).toBe('waiting');
  });

  it('failure reasons and cooldowns', () => {
    const reason = (o, m = createRideMachine()) => horn(m, HORN_TIME + DT, o).find((e) => e.type === 'horn:sound').payload.reason;
    expect(reason({ surface: 'rock' })).toBe('surface');
    expect(reason({ rockDistance: 20 })).toBe('near-rock');
    const m = createRideMachine();
    expect(reason({ surface: 'rock' }, m)).toBe('surface');
    expect(m.state.cooldown).toBeCloseTo(3, 1);
    expect(reason({}, m)).toBe('cooldown');
    run(m, 3.1, {});
    const ok = horn(m, HORN_TIME + DT, {}).find((e) => e.type === 'horn:sound').payload;
    expect(ok.ok).toBe(true);
    expect(m.state.cooldown).toBeGreaterThan(19);
    // A horn while a Waker is present re-calls it.
    run(m, 21, READY);
    const again = horn(m, HORN_TIME + DT, READY).map((e) => e.type);
    expect(again).toContain('_recall');
  });
});

describe('ride machine: mount, ride, dismount', () => {
  function waiting() {
    const m = createRideMachine();
    run(m, HORN_TIME + DT, { hornDown: true });
    return m;
  }

  it('mount needs every condition', () => {
    for (const bad of [
      { saddleDist: MOUNT_RANGE + 1 },
      { wormPhase: 'leaving' },
      { wormPhase: 'approach', wormSub: 'far' },
      { emergence: 0.2 },
      { speed: 20 },
    ]) {
      const m = waiting();
      run(m, 0.1, { ...READY, ...bad, use: true });
      expect(m.state.phase).toBe('waiting');
    }
    const m = waiting();
    const evs = run(m, DT, { ...READY, wormPhase: 'approach', wormSub: 'pass', use: true }).map((e) => e.type);
    expect(evs).toContain('ride:mount:start');
    expect(m.state.phase).toBe('mounting');
  });

  it('mount lasts MOUNT_TIME, start then done', () => {
    const m = waiting();
    const types = [];
    let tStart = -1;
    let tDone = -1;
    let t = 0;
    for (let i = 0; i < Math.round((MOUNT_TIME + 1.4) / DT); i++) {
      t += DT;
      for (const e of m.update(DT, inp({ ...READY, use: i === 0 }))) {
        types.push(e.type);
        if (e.type === 'ride:mount:start') tStart = t;
        if (e.type === 'ride:mount:done') tDone = t;
      }
    }
    expect(types.indexOf('ride:mount:start')).toBeLessThan(types.indexOf('ride:mount:done'));
    expect(Math.abs(tDone - tStart - MOUNT_TIME)).toBeLessThan(DT * 1.5);
    expect(m.state.phase).toBe('riding');
  });

  it('dismount refused when fast or breaching, toast at most every 3 s; remount from idle', () => {
    const m = createRideMachine();
    m.mountNow();
    const fast = run(m, 2.5, { ...READY, wormPhase: 'ridden', speed: 20, use: true });
    expect(fast.filter((e) => e.type === 'ui:toast').length).toBe(1);
    expect(m.state.phase).toBe('riding');
    run(m, 0.1, { ...READY, wormPhase: 'breach', speed: 8, use: true });
    expect(m.state.phase).toBe('riding');
    const evs = run(m, DT, { ...READY, wormPhase: 'ridden', speed: 8, use: true }).map((e) => e.type);
    expect(evs).toContain('ride:dismount');
    const done = run(m, DISMOUNT_TIME + 0.1, { ...READY, wormPhase: 'ridden', speed: 8 }).map((e) => e.type);
    expect(done).toContain('_dismounted');
    expect(m.state.phase).toBe('waiting');
    run(m, DT, { ...READY, wormPhase: 'idle', speed: 0, use: true });
    expect(m.state.phase).toBe('mounting');
  });

  it('E is ignored for the first 2 s after a mount (a tap left over from the tether)', () => {
    const m = createRideMachine();
    m.mountNow();
    const early = run(m, 1.5, { ...READY, wormPhase: 'ridden', speed: 5, use: true });
    expect(early.map((e) => e.type)).not.toContain('ride:dismount');
    expect(early.some((e) => e.type === 'ui:prompt' && e.payload.id === 'dismount')).toBe(false);
    expect(m.state.phase).toBe('riding');
    const later = run(m, 0.6, { ...READY, wormPhase: 'ridden', speed: 5, use: true }).map((e) => e.type);
    expect(later).toContain('ride:dismount');
  });

  it('E is ignored for those 2 s also when the Waker is fast at the landing and then slows', () => {
    const m = createRideMachine();
    m.mountNow();
    const evs = [...run(m, 0.5, { ...READY, wormPhase: 'ridden', speed: 15, use: true }), ...run(m, 1.3, { ...READY, wormPhase: 'ridden', speed: 8, use: true })];
    expect(evs.map((e) => e.type)).not.toContain('ride:dismount');
    expect(evs.some((e) => e.type === 'ui:toast')).toBe(false);
    expect(m.state.phase).toBe('riding');
  });

  it('worm:leave returns to foot; mountNow emits both events in order', () => {
    const m = waiting();
    m.wormLeft();
    expect(m.state.phase).toBe('foot');
    const n = createRideMachine();
    const evs = n.mountNow().map((e) => e.type);
    expect(evs).toEqual(['ride:mount:start', 'ride:mount:done']);
    expect(n.state.phase).toBe('riding');
  });
});

describe('ride machine: review fixes', () => {
  it('no tether prompt while the Waker is rearing', () => {
    const m = createRideMachine();
    m.state.phase = 'waiting';
    expect(m.mountReady(inp({ ...READY, rear: 0.4 }))).toBe(false);
    expect(m.mountReady(inp({ ...READY, rear: 0.01 }))).toBe(true);
    const evs = run(m, 0.2, { ...READY, rear: 0.6, use: true }).map((e) => e.type);
    expect(evs).not.toContain('ride:mount:start');
    expect(m.state.phase).toBe('waiting');
  });

  it('a failed summon returns to foot with the short cooldown and says so', () => {
    const m = createRideMachine();
    const evs = horn(m, HORN_TIME + 0.05).map((e) => e.type);
    expect(evs).toContain('_summon');
    const f = m.summonFailed().map((e) => e.type);
    expect(f).toContain('ui:toast');
    expect(m.state.phase).toBe('foot');
    expect(m.state.cooldown).toBeLessThanOrEqual(3);
  });
});
