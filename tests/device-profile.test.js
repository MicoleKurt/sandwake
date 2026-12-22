import { describe, it, expect, vi } from 'vitest';
import {
  MOBILE_QUALITY, PIXEL_BUDGET, autoCeilingFor, classifyDevice, device, parseFlags, pixelRatioFor, startRungFor, tierFor, tuneForDevice, workersFor,
} from '../src/core/device.js';
import { AUTO, AUTO_LADDER, AUTO_MOBILE, QUALITY_PRESETS, createAutoTuner, createQuality, frameTiming } from '../src/core/quality.js';
import { LOST_WAIT, RELOAD_GAP, lostStep } from '../src/touch/platform.js';

const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  ipad: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
  linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  chromebook: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
};
const phoneEnv = { ua: UA.android, maxTouchPoints: 5, coarse: true, dpr: 3, screenW: 390, screenH: 844, cores: 8, memoryGB: 8 };
const profileOf = (env) => {
  const p = classifyDevice(env);
  return { ...p, autoStartRung: startRungFor(p.tier), autoCeiling: autoCeilingFor(p), force: new Set(), viewport: { w: 844, h: 390 }, caps: { maxTextureSize: 8192 } };
};
const desktop = profileOf({ ua: UA.windows, dpr: 1.5, screenW: 1920, screenH: 1080, cores: 12 });

describe('what kind of device this is', () => {
  it('knows phones and tablets', () => {
    expect(classifyDevice(phoneEnv)).toMatchObject({ mobile: true, os: 'android', screen: 'phone', browser: 'chrome' });
    expect(classifyDevice({ ua: UA.iphone, maxTouchPoints: 5, coarse: true, screenW: 390, screenH: 844 })).toMatchObject({ mobile: true, os: 'ios', screen: 'phone', tier: 'mid' });
    expect(classifyDevice({ ua: UA.ipad, maxTouchPoints: 5, coarse: true, screenW: 820, screenH: 1180, cores: 8 })).toMatchObject({ mobile: true, os: 'ipados', screen: 'tablet', tier: 'high' });
  });
  it('knows an Android tablet that asks for desktop sites', () => {
    expect(classifyDevice({ ua: UA.linux, maxTouchPoints: 10, coarse: true, screenW: 1280, screenH: 800, cores: 8 })).toMatchObject({ mobile: true, os: 'android', screen: 'tablet' });
  });
  it('leaves every PC alone, with or without a touch screen', () => {
    for (const env of [
      { ua: UA.windows },
      { ua: UA.windows, maxTouchPoints: 10, coarse: false },
      { ua: UA.windows, maxTouchPoints: 10, coarse: true },
      { ua: UA.linux },
      { ua: UA.linux, maxTouchPoints: 10, coarse: false },
      { ua: UA.chromebook, maxTouchPoints: 10, coarse: true },
      { ua: UA.ipad, maxTouchPoints: 0 }, // a Mac
    ]) expect(classifyDevice({ screenW: 1920, screenH: 1080, ...env })).toMatchObject({ mobile: false, screen: 'desktop' });
  });
  it('guesses the tier from memory, cores and GPU', () => {
    const p = { os: 'android', cores: 8, memoryGB: 8 };
    expect(tierFor(p, 'Adreno (TM) 506')).toBe('low');
    expect(tierFor(p, 'Adreno (TM) 619')).toBe('mid');
    expect(tierFor(p, 'Adreno (TM) 740')).toBe('high');
    expect(tierFor(p, 'Mali-G52 MC2')).toBe('low');
    expect(tierFor(p, 'Mali-G710')).toBe('high');
    expect(tierFor({ ...p, memoryGB: 2 }, 'Adreno (TM) 740')).toBe('low');
    expect(tierFor({ os: 'ios', cores: 6, memoryGB: null }, 'Apple GPU')).toBe('mid');
  });
  it('reads the URL flags and drops nonsense', () => {
    const f = parseFlags('?touch=1&device=phone-low&safe=0,47,21,47&caps=nohdr,bogus');
    expect(f).toMatchObject({ touch: true, device: 'phone-low', safe: [0, 47, 21, 47] });
    expect([...f.caps]).toEqual(['nohdr']);
    expect(parseFlags('?device=toString&safe=1,2')).toMatchObject({ touch: null, device: null, safe: null });
  });
});

describe('a desktop keeps exactly the old values', () => {
  it('no preset field changes', () => {
    for (const name of Object.keys(QUALITY_PRESETS)) {
      const values = { ...structuredClone(QUALITY_PRESETS[name]), preset: name, name, auto: false };
      expect(tuneForDevice(structuredClone(values), desktop)).toEqual(values);
    }
  });
  it('the Auto numbers are the ones from before', () => {
    expect(AUTO).toEqual({
      targetLowMs: 25, targetMs: 1000 / 55, downBand: 1.15, upBand: 0.85, window: 3, minSamples: 24, holdScale: 1.5, holdPreset: 4,
      holdDisturb: 1.5, firstLook: 2, gpuIdle: 0.6, cpuHold: 9, upHold: 6, backoff: 45, backoffMax: 600, hitchMs: 250, vsyncSlack: 1.1, probeMs: Infinity,
    });
  });
  it('workers have no limit of their own', () => {
    for (const cores of [1, 2, 4, 8, 32]) {
      expect(Math.max(1, Math.min(3, cores - 1, workersFor(desktop, 'terrain')))).toBe(Math.max(1, Math.min(3, cores - 1)));
      expect(Math.max(1, Math.min(4, cores - 2, workersFor(desktop, 'map')))).toBe(Math.max(1, Math.min(4, cores - 2)));
    }
  });
  it('the module singleton is a desktop outside a browser', () => {
    expect(device.mobile).toBe(false);
  });
});

describe('phone numbers', () => {
  it('stays inside the pixel budget and follows the turn', () => {
    for (const tier of ['low', 'mid', 'high']) {
      const p = { screen: 'phone', tier, dpr: 3 };
      const wide = pixelRatioFor(844, 390, 1, p);
      expect(844 * 390 * wide * wide).toBeLessThanOrEqual(PIXEL_BUDGET.phone[tier] * 1e6 + 1);
      expect(pixelRatioFor(390, 844, 1, p)).toBeCloseTo(wide);
      // Every Auto step draws a different picture.
      expect(pixelRatioFor(844, 390, 0.6, p)).toBeLessThan(pixelRatioFor(844, 390, 0.75, p));
    }
  });
  it('writes the phone values and the extra limits of a weak phone', () => {
    const mid = tuneForDevice({ ...structuredClone(QUALITY_PRESETS.high), preset: 'high', name: 'high' }, profileOf(phoneEnv));
    expect(mid).toMatchObject({ msaa: 0, fxaa: true, shadowMapSize: MOBILE_QUALITY.high.shadowMapSize, sunShafts: false });
    const low = tuneForDevice({ ...structuredClone(QUALITY_PRESETS.ultra), preset: 'ultra', name: 'ultra' }, profileOf({ ...phoneEnv, memoryGB: 2 }));
    expect(low).toMatchObject({ msaa: 0, shadowMapSize: 1024, shadowCascades: [22, 320] });
  });
  it('uses few workers', () => {
    expect(workersFor(profileOf(phoneEnv), 'terrain')).toBe(2);
    expect(workersFor(profileOf(phoneEnv), 'map')).toBe(1);
    expect(workersFor(profileOf({ ...phoneEnv, memoryGB: 2 }), 'terrain')).toBe(1);
  });
});

describe('Auto on a phone', () => {
  const gpu = 'Some phone GPU';
  function load(profile, stored = null, quality = 'auto') {
    const m = new Map(stored ? [['sandwake.auto.v1', JSON.stringify(stored)]] : []);
    vi.stubGlobal('localStorage', { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) });
    const handlers = new Map();
    const seen = [];
    const events = {
      emit(type, payload) {
        seen.push(type);
        for (const fn of handlers.get(type) ?? []) fn(payload);
      },
      on(type, fn) {
        handlers.set(type, [...(handlers.get(type) ?? []), fn]);
        return () => {};
      },
    };
    frameTiming.gpuName = '';
    frameTiming.gpuTimer = false;
    const q = createQuality({ events, settings: { get: () => quality, on: () => () => {} }, profile });
    frameTiming.gpuName = gpu;
    events.emit('render:gpu', gpu);
    events.emit('game:start');
    seen.length = 0;
    return { q, seen, memory: () => (m.has('sandwake.auto.v1') ? AUTO_LADDER[JSON.parse(m.get('sandwake.auto.v1')).rung] : null) };
  }
  const play = (q, seconds, ms) => {
    for (let t = 0; t < seconds; t += ms / 1000) q.update(ms / 1000);
  };
  const tierProfile = (tier, screen = 'phone') => ({ ...profileOf(phoneEnv), tier, screen, autoStartRung: startRungFor(tier), autoCeiling: autoCeilingFor({ tier, screen }) });

  it('first load: weak on Low, none above Medium', () => {
    expect(load(tierProfile('low')).q.values).toMatchObject({ preset: 'low', renderScale: 0.6, viewDistance: MOBILE_QUALITY.low.viewDistance });
    expect(load(tierProfile('mid')).q.values).toMatchObject({ preset: 'low', renderScale: 0.75 });
    expect(load(tierProfile('high')).q.values).toMatchObject({ preset: 'medium', renderScale: 0.85, msaa: 0 });
    expect(load(tierProfile('high', 'tablet')).q.values.preset).toBe('medium');
  });
  it('is content with 30 frames a second', () => {
    for (const tier of ['low', 'mid', 'high']) {
      const { q, seen } = load(tierProfile(tier));
      const before = q.values.renderScale;
      play(q, 120, 33.3);
      expect(q.values.renderScale).toBe(before);
      expect(seen).not.toContain('quality:change');
    }
  });
  it('softens the picture when it is slow, and never changes the preset in play', () => {
    const { q, seen, memory } = load(tierProfile('high'));
    play(q, 200, 60);
    expect(q.values.renderScale).toBeCloseTo(0.6);
    expect(seen).not.toContain('quality:change');
    expect(memory().preset).toBe('low');
  });
  it('never wishes for more than its ceiling, and ignores a stored wish above it', () => {
    const fast = load(tierProfile('low'));
    play(fast.q, 400, 16.7);
    expect(fast.q.values).toMatchObject({ preset: 'low', renderScale: 0.85 });
    expect(fast.memory().preset).toBe('low');
    const mid = load(tierProfile('mid'));
    play(mid.q, 400, 16.7);
    expect(mid.memory().preset).toBe('medium');
    expect(load(tierProfile('mid'), { rung: 7, gpu }).q.values.preset).toBe('medium');
    expect(load(tierProfile('low'), { rung: 7, gpu }).q.values.preset).toBe('low');
  });
  it('a preset the player picked stays, with the phone values', () => {
    const { q } = load(tierProfile('low'), null, 'high');
    expect(q.values).toMatchObject({ preset: 'high', auto: false, msaa: 0, shadowMapSize: 1024 });
  });
  it('the slower targets reach the tuner only on a phone', () => {
    const run = (cfg) => {
      const t = createAutoTuner({ start: 5, cfg });
      for (let i = 0; i < 1500; i++) t.sample(33.3);
      return t.rung;
    };
    expect(run(AUTO_MOBILE)).toBe(5);
    expect(run(undefined)).toBeLessThan(5);
  });
});

describe('reading the graphics context', () => {
  it('leaves the renderer state alone (resetState would switch reversed depth off)', () => {
    const calls = [];
    const gl = new Proxy({}, {
      get(_, k) {
        if (k === 'FRAMEBUFFER_COMPLETE') return 1;
        if (k === 'checkFramebufferStatus') return () => 1;
        if (k === 'getParameter') return (p) => (p === 'TEXTURE_BINDING_2D' ? 'tex0' : p === 'FRAMEBUFFER_BINDING' ? 'fb0' : 8);
        if (k === 'getShaderPrecisionFormat') return () => ({ precision: 23 });
        if (k === 'bindTexture' || k === 'bindFramebuffer') return (_t, v) => calls.push([k, v]);
        return /^[A-Z0-9_]+$/.test(String(k)) ? k : () => ({});
      },
    });
    const resetState = vi.fn();
    device.probe({ getContext: () => gl, resetState });
    expect(resetState).not.toHaveBeenCalled();
    expect(calls.filter((c) => c[0] === 'bindTexture').at(-1)[1]).toBe('tex0');
    expect(calls.filter((c) => c[0] === 'bindFramebuffer').at(-1)[1]).toBe('fb0');
    expect(device.caps.halfFloatColor).toBe(true);
  });
});

describe('a lost graphics context', () => {
  const s = { hidden: false, restored: false, waited: 0, loaded: true, sinceReload: Infinity };
  it('waits for its return, also while the page is hidden', () => {
    expect(lostStep(s)).toBe('wait');
    expect(lostStep({ ...s, hidden: true, restored: true, waited: 1e6 })).toBe('wait');
  });
  it('loads again once it is back or the wait is over', () => {
    expect(lostStep({ ...s, restored: true })).toBe('reload');
    expect(lostStep({ ...s, waited: LOST_WAIT })).toBe('reload');
  });
  it('shows the message instead of going round in circles', () => {
    expect(lostStep({ ...s, restored: true, loaded: false })).toBe('message');
    expect(lostStep({ ...s, restored: true, sinceReload: RELOAD_GAP - 1 })).toBe('message');
  });
});
