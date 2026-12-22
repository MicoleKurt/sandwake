import { describe, it, expect } from 'vitest';
import { tutorialReduce, initialTutorial, hornToast, MIN_SHOW, wantedPrompt } from '../src/game/tutorial.js';
import { createRideMachine, HORN_TIME } from '../src/game/ride.js';

const base = {
  mode: 'foot', look: 0, moved: 0, surface: 'rock', rockDistance: 10, speed: 0, vigor: 100,
  steer: false, throttle: false, nearBeacon: false, saddleDist: 999,
};

function run(state, inputs) {
  const effects = [];
  let s = state;
  for (const inp of inputs) {
    const r = tutorialReduce(s, inp);
    s = r.state;
    effects.push(...r.effects);
  }
  return { state: s, effects };
}
const ev = (name, payload) => ({ type: 'event', name, payload });
const tick = (over = {}, dt = 0.1) => ({ type: 'tick', dt, sample: { ...base, ...over } });
const ticks = (n, over, dt) => Array.from({ length: n }, () => tick(over, dt));

describe('tutorial reducer', () => {
  it('walks the happy path 1 → 12', () => {
    let s = initialTutorial();
    const steps = [];
    const go = (inputs) => {
      const r = run(s, inputs);
      s = r.state;
      steps.push(s.step);
      return r.effects;
    };
    go([ev('game:start'), ...ticks(20)]);
    expect(s.step).toBe(1);
    go(ticks(5, { look: 10 }));
    expect(s.step).toBe(2);
    go(ticks(15, { moved: 1 }));
    expect(s.step).toBe(3);
    go(ticks(3, { surface: 'sand', rockDistance: 80 }));
    expect(s.step).toBe(4);
    go([ev('horn:sound', { ok: true })]);
    expect(s.step).toBe(5);
    const fx = go([ev('worm:summoned', { eta: 20 })]);
    expect(fx).toContainEqual({ type: 'toast', text: 'Wait. Watch the sand.' });
    go([ev('worm:arrive')]);
    expect(s.step).toBe(6);
    go([ev('ride:mount:done')]);
    expect(s.step).toBe(7);
    go([...ticks(30, { mode: 'riding', throttle: true }), ...ticks(70, { mode: 'riding', steer: true })]);
    expect(s.step).toBe(8);
    go([ev('worm:surge:start')]);
    expect(s.step).toBe(9);
    go([ev('worm:breach:start')]);
    expect(s.step).toBe(10);
    go(ticks(2, { mode: 'riding', nearBeacon: true }));
    expect(s.step).toBe(11);
    go([ev('ride:dismount')]);
    expect(s.step).toBe(12);
    const end = go([ev('beacon:lit', { id: 'x', litCount: 1, total: 7 })]);
    expect(s.done).toBe(true);
    expect(end).toContainEqual({ type: 'toast', text: 'Six remain. Call again.' });
  });

  it('skips ahead on ride:mount:done from step 2', () => {
    const s = run(initialTutorial(), [ev('game:start'), ...ticks(5, { look: 20 }), ev('ride:mount:done')]).state;
    expect(s.step).toBe(7);
  });

  it('returns to the horn when the Waker leaves at step 6', () => {
    const r = run(initialTutorial({ step: 6 }), [ev('game:start'), ev('worm:leave')]);
    expect(r.state.step).toBe(4);
    expect(r.effects).toContainEqual({ type: 'toast', text: 'It will come again. Stomp the sand.' });
  });

  it('explains a failed horn by reason, from the ride machine, tutorial or not', () => {
    expect(hornToast('rock')).toBe('Rock carries nothing. Stomp on open sand.');
    expect(hornToast('cooldown')).toBe('Not yet. Let the last call fade.');
    expect(hornToast('whatever')).toBe('The ground will not carry it here.');
    // The reducer no longer toasts (the ride machine does, so there is exactly one toast).
    const r = run(initialTutorial({ step: 4 }), [ev('game:start'), ev('horn:sound', { ok: false, reason: 'cooldown' })]);
    expect(r.effects).toEqual([]);
    const m = createRideMachine();
    const toasts = [];
    const sound = (o) => {
      for (let i = 0; i <= Math.ceil(HORN_TIME / 0.01) + 1; i++)
        for (const e of m.update(0.01, { hornDown: true, use: false, surface: 'sand', rockDistance: 300, wormPresent: false, wormPhase: 'none', wormSub: '', saddleDist: Infinity, emergence: 0, speed: 0, ...o }))
          if (e.type === 'ui:toast') toasts.push(e.payload.text);
      m.update(0.01, { hornDown: false, use: false, surface: 'sand', rockDistance: 300, wormPresent: false, wormPhase: 'none', wormSub: '', saddleDist: Infinity, emergence: 0, speed: 0 });
    };
    sound({ surface: 'rock' });
    expect(toasts).toEqual(['Rock carries nothing. Stomp on open sand.']);
    sound({});
    expect(toasts[1]).toBe('Not yet. Let the last call fade.');
  });

  it('a dismount before the ride lessons does not skip them; first mount names the goal', () => {
    const r = run(initialTutorial({ step: 6 }), [ev('game:start'), ev('ride:mount:done')]);
    expect(r.state.step).toBe(7);
    expect(r.effects).toContainEqual({ type: 'toast', text: 'Ride to the diamond on the compass: a sleeping beacon.' });
    const d = run(r.state, [ev('ride:dismount')]);
    expect(d.state.step).toBe(7);
    const again = run(d.state, [ev('ride:mount:done')]);
    expect(again.effects.filter((e) => e.type === 'toast')).toEqual([]);
  });

  it('asks to wake the beacon only beside a sleeping one', () => {
    const s = { ...initialTutorial({ step: 12 }), t: 3 };
    expect(wantedPrompt(s, { ...base, mode: 'foot', nearBeacon: false })).toBeNull();
    expect(wantedPrompt(s, { ...base, mode: 'foot', nearBeacon: true })?.k).toBe('wake');
  });

  it('does nothing once done', () => {
    const r = run(initialTutorial({ step: 12, done: true }), [ev('game:start'), ...ticks(50), ev('worm:leave'), ev('horn:sound', { ok: false })]);
    expect(r.effects).toEqual([]);
  });

  it('never re-emits a completed step and shows one prompt at a time', () => {
    const r = run(initialTutorial(), [ev('game:start'), ...ticks(20), ...ticks(5, { look: 20 }), ...ticks(200, { moved: 0.1 }), ...ticks(40, { surface: 'sand', rockDistance: 90 })]);
    let shown = 0;
    let max = 0;
    const seen = new Set();
    for (const e of r.effects) {
      if (e.type === 'prompt') {
        shown++;
        max = Math.max(max, shown);
        seen.add(e.id);
      }
      if (e.type === 'clear') shown--;
    }
    expect(max).toBe(1);
    expect([...seen]).toEqual(['tut:look', 'tut:move', 'tut:sand', 'tut:horn']);
    const ids = r.effects.filter((e) => e.type === 'prompt').map((e) => e.id);
    expect(ids.indexOf('tut:look')).toBe(ids.lastIndexOf('tut:look'));
  });

  it('keeps a prompt on screen for the minimum time', () => {
    const r = run(initialTutorial(), [ev('game:start'), ...ticks(16), ...ticks(1, { look: 50 }), ...ticks(5)]);
    const clearAt = r.effects.findIndex((e) => e.type === 'clear');
    expect(clearAt).toBe(-1);
    const later = run(r.state, ticks(Math.ceil(MIN_SHOW / 0.1)));
    expect(later.effects.some((e) => e.type === 'clear' && e.id === 'tut:look')).toBe(true);
  });

  describe('the walk hint', () => {
    const jog = { surface: 'sand', rockDistance: 90, speed: 3.5 };
    const shows = (r) => r.effects.filter((e) => e.type === 'prompt').map((e) => e.id);

    it('comes once, the first time he moves over open sand, then gives way to the call', () => {
      const r = run(initialTutorial({ step: 3 }), [ev('game:start'), ...ticks(300, jog)]);
      expect(shows(r)).toEqual(['tut:horn', 'tut:walk', 'tut:horn']);
      expect(r.effects.find((e) => e.id === 'tut:walk')).toMatchObject({ key: 'C' });
      expect(r.state.soft).toBe(true);
    });

    it('goes as soon as he walks, and never comes if he already does', () => {
      const a = run(initialTutorial({ step: 4 }), [ev('game:start'), ...ticks(45, jog)]);
      expect(a.state.shown).toBe('soft');
      const b = run(a.state, ticks(30, { ...jog, speed: 1.5, walk: true }));
      expect(b.state.shown).toBe('horn');
      const c = run(initialTutorial({ step: 4 }), [ev('game:start'), ...ticks(300, { ...jog, walk: true })]);
      expect(shows(c)).not.toContain('tut:walk');
    });

    it('still comes in a game saved with every step done, clears, and is not repeated', () => {
      const r = run(initialTutorial({ step: 12, done: true }), [ev('game:start'), ...ticks(30, jog), ev('horn:start'), ...ticks(300, jog)]);
      expect(r.effects.map((e) => [e.type, e.id])).toEqual([['prompt', 'tut:walk'], ['clear', 'tut:walk']]);
      const again = run(initialTutorial({ step: 12, done: true, soft: r.state.soft }), [ev('game:start'), ...ticks(300, jog)]);
      expect(again.effects).toEqual([]);
    });

    it('keeps quiet on rock, standing, riding or with the Waker about', () => {
      for (const over of [{ surface: 'rock' }, { speed: 0 }, { mode: 'riding' }, { saddleDist: 200 }]) {
        const r = run(initialTutorial({ step: 12, done: true }), [ev('game:start'), ...ticks(200, { ...jog, ...over })]);
        expect(shows(r)).toEqual([]);
      }
    });
  });

  it('survives a JSON round-trip', () => {
    const a = run(initialTutorial(), [ev('game:start'), ...ticks(20), ...ticks(5, { look: 20 })]).state;
    const b = JSON.parse(JSON.stringify(a));
    expect(run(b, ticks(150, { moved: 0.2 })).state.step).toBe(run(a, ticks(150, { moved: 0.2 })).state.step);
  });

  it('can update in place without allocating a new state', () => {
    const s = initialTutorial();
    const r = tutorialReduce(s, ev('game:start'), s);
    expect(r.state).toBe(s);
    expect(s.active).toBe(true);
  });
});

describe('wantedPrompt', () => {
  it('shows the on-foot look and walk lessons only on foot', () => {
    const s1 = { ...initialTutorial(), step: 1, t: 3 };
    expect(wantedPrompt(s1, { ...base, mode: 'foot' })).not.toBeNull();
    expect(wantedPrompt(s1, { ...base, mode: 'riding' })).toBeNull();
    const s2 = { ...initialTutorial(), step: 2, t: 3, acc: 0 };
    expect(wantedPrompt(s2, { ...base, mode: 'foot' })).not.toBeNull();
    expect(wantedPrompt(s2, { ...base, mode: 'riding' })).toBeNull();
  });
});
