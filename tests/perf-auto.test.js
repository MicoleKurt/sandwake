import { describe, it, expect } from 'vitest';
import { AUTO, AUTO_LADDER, QUALITY_PRESETS, autoStartRung, createAutoTuner, createQuality, frameTiming, rungLabel, sessionLadder } from '../src/core/quality.js';

/** Feed `seconds` of frames at `ms` each (and an optional measured cost); return decisions. */
function run(t, seconds, ms, cost = null) {
  const out = [];
  for (let s = 0; s < seconds * 1000; s += ms) {
    const d = t.sample(ms, typeof cost === 'function' ? cost(t.rung) : cost);
    if (d) out.push(d);
  }
  return out;
}

function fakeDeps(initial = 'auto') {
  const handlers = new Map();
  const emitted = [];
  const store = { quality: initial, renderScale: 1 };
  const setHandlers = new Map();
  return {
    emitted,
    settings: {
      get: (k) => store[k],
      set: (k, v) => {
        store[k] = v;
        for (const fn of setHandlers.get(k) || []) fn(v);
      },
      on: (k, fn) => {
        if (!setHandlers.has(k)) setHandlers.set(k, new Set());
        setHandlers.get(k).add(fn);
        return () => setHandlers.get(k).delete(fn);
      },
    },
    events: {
      emit: (type, payload) => {
        emitted.push({ type, payload });
        for (const fn of handlers.get(type) || []) fn(payload);
      },
      on: (type, fn) => {
        if (!handlers.has(type)) handlers.set(type, new Set());
        handlers.get(type).add(fn);
        return () => handlers.get(type).delete(fn);
      },
    },
  };
}

describe('Auto ladder', () => {
  it('climbs from a 0.6 render-scale floor on Low to Ultra, presets in order', () => {
    expect(AUTO_LADDER[0]).toMatchObject({ preset: 'low', scale: 0.6 });
    expect(AUTO_LADDER.at(-1).preset).toBe('ultra');
    const order = ['low', 'medium', 'high', 'ultra'];
    for (let i = 1; i < AUTO_LADDER.length; i++) {
      const a = AUTO_LADDER[i - 1];
      const b = AUTO_LADDER[i];
      expect(order.indexOf(b.preset)).toBeGreaterThanOrEqual(order.indexOf(a.preset));
      if (a.preset === b.preset) expect(b.scale).toBeGreaterThan(a.scale);
      expect(b.cost).toBeGreaterThan(1);
      expect(QUALITY_PRESETS[b.preset]).toBeTruthy();
    }
  });
  it('starts integrated GPUs on Low and others on Medium', () => {
    expect(AUTO_LADDER[autoStartRung('ANGLE (Intel, Intel(R) UHD Graphics (0x0000A7A8) Direct3D11)')].preset).toBe('low');
    expect(AUTO_LADDER[autoStartRung('ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Laptop GPU Direct3D11)')].preset).toBe('medium');
    expect(autoStartRung('Google SwiftShader')).toBe(0);
  });
  it('labels rungs for the toast', () => {
    expect(rungLabel({ preset: 'low', scale: 0.67 })).toBe('Low, 67% resolution');
    expect(rungLabel({ preset: 'high', scale: 1 })).toBe('High');
  });
});

describe('Auto tuner', () => {
  it('steps down quickly when slow, one rung at a time, down to the floor and no further', () => {
    const t = createAutoTuner({ start: 5 });
    const d = run(t, 60, 50); // 20 fps everywhere
    expect(d.length).toBeGreaterThan(2);
    for (const x of d) {
      expect(x.why).toBe('down');
      expect(x.prev - x.rung).toBe(1);
    }
    expect(t.rung).toBe(0);
  });
  it('makes its first decision within the first seconds of play', () => {
    const t = createAutoTuner({ start: 5 });
    let at = -1;
    let clock = 0;
    for (let i = 0; i < 400 && at < 0; i++) {
      clock += 40;
      if (t.sample(40)) at = clock / 1000;
    }
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(AUTO.holdPreset + AUTO.firstLook + 1);
  });
  it('holds a rung that meets its target', () => {
    const t = createAutoTuner({ start: 2 });
    expect(run(t, 60, 22, 22)).toEqual([]); // Low at 45 fps: inside the band
    const m = createAutoTuner({ start: 5 });
    expect(run(m, 60, 16.7, 15)).toEqual([]); // Medium at 60 fps, 15 ms: no room for High
  });
  it('steps up only with sustained, predicted headroom', () => {
    const t = createAutoTuner({ start: 0 });
    const d = run(t, 120, 16.7, (r) => 4 * [1, 1.2, 1.44, 1.8, 2.6, 3.4, 6.1, 8][r]);
    expect(d.length).toBeGreaterThan(0);
    expect(d.every((x) => x.why === 'up')).toBe(true);
    // Never past a rung whose predicted cost misses its target.
    for (const x of d) {
      const r = AUTO_LADDER[x.rung];
      const target = r.preset === 'low' ? AUTO.targetLowMs : AUTO.targetMs;
      expect(4 * [1, 1.2, 1.44, 1.8, 2.6, 3.4, 6.1, 8][x.prev] * r.cost).toBeLessThan(target);
    }
  });
  it('does not oscillate: a rung it had to leave is retried only after a growing backoff', () => {
    // Without a timer and pinned at vsync, Auto probes up; the probe is too slow and fails.
    const t = createAutoTuner({ start: 5 });
    const costAt = (r) => (r >= 6 ? 30 : 16.7);
    const changes = [];
    for (let s = 0; s < 600 * 1000; s += 16.7) {
      const ms = costAt(t.rung);
      const d = t.sample(ms, null);
      if (d) changes.push({ at: s / 1000, ...d });
    }
    const ups = changes.filter((c) => c.why === 'up');
    expect(ups.length).toBeGreaterThan(0);
    expect(ups.length).toBeLessThanOrEqual(5); // 45 + 90 + 180 + 360 s of backoff in 10 min
    for (let i = 1; i < ups.length; i++) expect(ups[i].at - ups[i - 1].at).toBeGreaterThan(AUTO.backoff);
    expect(t.rung).toBe(5);
  });
  it('ignores hitches and waits after a disturbance', () => {
    const t = createAutoTuner({ start: 5 });
    run(t, 10, 16.7, 10);
    // A tab switch (one 3 s frame) and then a few slow loading frames are not a verdict.
    expect(t.sample(3000)).toBeNull();
    expect(t.info.state).toBe('disturbed');
    for (let i = 0; i < 20; i++) expect(t.sample(60)).toBeNull();
    t.disturb(2);
    for (let i = 0; i < 30; i++) expect(t.sample(60)).toBeNull();
  });
});

describe('createQuality on Auto', () => {
  it('emits quality:scale for a render-scale step, with a toast in play', () => {
    globalThis.localStorage?.clear?.();
    const deps = fakeDeps('auto');
    const q = createQuality(deps);
    deps.events.emit('render:gpu', 'ANGLE (Intel, Intel(R) UHD Graphics Direct3D11)');
    expect(q.values.preset).toBe('low');
    expect(q.values.auto).toBe(true);
    deps.events.emit('game:start');
    deps.emitted.length = 0;
    frameTiming.gpuTimer = false;
    for (let i = 0; i < 2000; i++) q.update(0.05); // 20 fps on Low
    const types = deps.emitted.map((e) => e.type);
    expect(types).toContain('quality:scale');
    expect(types).toContain('ui:toast');
    expect(q.values.renderScale).toBeCloseTo(0.6);
    q.dispose();
  });
  it('keeps manual presets as chosen', () => {
    const deps = fakeDeps('medium');
    const q = createQuality(deps);
    for (let i = 0; i < 2000; i++) q.update(0.1);
    expect(q.values.preset).toBe('medium');
    expect(q.values.auto).toBe(false);
    deps.settings.set('quality', 'low');
    expect(q.values.preset).toBe('low');
    q.dispose();
  });
  it('does not measure while paused or with the map open', () => {
    const deps = fakeDeps('auto');
    const q = createQuality(deps);
    deps.events.emit('render:gpu', 'NVIDIA GeForce');
    const start = q.values.preset;
    deps.events.emit('game:pause');
    for (let i = 0; i < 2000; i++) q.update(0.2);
    expect(q.values.preset).toBe(start);
    deps.events.emit('game:resume');
    deps.events.emit('map:open');
    for (let i = 0; i < 2000; i++) q.update(0.2);
    expect(q.values.preset).toBe(start);
    q.dispose();
  });

  /** localStorage for one test, so the remembered rung can be read and reused. */
  function withStore(fn) {
    const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const m = new Map();
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), clear: () => m.clear() } });
    try {
      fn(() => AUTO_LADDER[JSON.parse(m.get('sandwake.auto.v1')).rung]);
    } finally {
      if (had) Object.defineProperty(globalThis, 'localStorage', had);
      else delete globalThis.localStorage;
      frameTiming.gpuTimer = false;
      frameTiming.gpuName = '';
    }
  }
  const start = (gpu) => {
    const deps = fakeDeps('auto');
    const q = createQuality(deps);
    frameTiming.gpuName = gpu;
    deps.events.emit('render:gpu', gpu);
    deps.events.emit('game:start');
    deps.emitted.length = 0;
    return { deps, q };
  };
  const changes = (deps) => deps.emitted.filter((e) => e.type === 'quality:change').length;

  it('never changes the preset during play, however slow: it softens, remembers a lower preset and loads with it', () => {
    withStore((stored) => {
      const a = start('NVIDIA GeForce');
      expect(a.q.values.preset).toBe('medium');
      for (let i = 0; i < 6000; i++) a.q.update(0.06);
      expect(changes(a.deps)).toBe(0);
      expect(a.q.values.preset).toBe('medium');
      expect(a.q.values.renderScale).toBeCloseTo(0.6);
      expect(stored().preset).toBe('low');
      expect(a.deps.emitted.filter((e) => e.type === 'ui:toast' && /next start/.test(e.payload.text)).length).toBe(1);
      // Speed comes back: the picture sharpens again, the stored wish stays.
      for (let i = 0; i < 9000; i++) a.q.update(0.0125);
      expect(changes(a.deps)).toBe(0);
      expect(a.q.values.renderScale).toBeGreaterThan(0.6);
      expect(stored().preset).toBe('low');
      a.q.dispose();
      const b = start('NVIDIA GeForce');
      expect(b.q.values.preset).toBe('low');
      b.q.dispose();
    });
  });
  it('never changes the preset during play, however fast: it remembers a higher one for the next load', () => {
    withStore((stored) => {
      const a = start('NVIDIA GeForce');
      for (let i = 0; i < 20000; i++) a.q.update(0.004);
      expect(changes(a.deps)).toBe(0);
      expect(a.q.values.preset).toBe('medium');
      expect(a.q.values.renderScale).toBe(1);
      expect(stored().preset).toBe('high');
      a.q.dispose();
      const b = start('NVIDIA GeForce');
      expect(b.q.values.preset).toBe('high');
      b.q.dispose();
    });
  });
  it('gives every preset a session ladder that rises in scale and cost', () => {
    for (const p of ['low', 'medium', 'high', 'ultra']) {
      const own = sessionLadder(p, { below: false, above: false });
      expect(own.every((r) => r.preset === p)).toBe(true);
      for (let i = 1; i < own.length; i++) {
        expect(own[i].scale).toBeGreaterThan(own[i - 1].scale);
        expect(own[i].cost).toBeGreaterThan(1);
      }
      const full = sessionLadder(p);
      expect(full.length).toBe(own.length + (p === 'low' ? 0 : 1) + (p === 'ultra' ? 0 : 1));
    }
  });
});
