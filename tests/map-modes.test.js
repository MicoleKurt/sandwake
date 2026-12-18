import { describe, it, expect } from 'vitest';
import { createChartModes } from '../src/ui/map.js';
import { createGrids, sampleClasses, hachureStrokes } from '../src/ui/map-survey.js';

/** A fake ctx slice: input with pointer lock and one-frame key presses, settings, mode. */
function rig({ hudOwnsTab = false } = {}) {
  const state = { mode: 'foot' };
  const pressed = new Set();
  const calls = { lock: 0, unlock: 0, shown: 0, hidden: 0, events: [] };
  const input = {
    locked: true,
    pressed: (code) => pressed.has(code),
    exitLock() {
      input.locked = false;
      calls.unlock++;
    },
    requestLock() {
      input.locked = true;
      calls.lock++;
    },
  };
  const store = { minimap: true };
  const settings = { get: (k) => store[k], set: (k, v) => (store[k] = v) };
  const modes = createChartModes({
    state,
    input,
    settings,
    ownsTab: () => hudOwnsTab,
    show: () => calls.shown++,
    hide: () => calls.hidden++,
    emit: (name) => calls.events.push(name),
  });
  /** One frame with these keys pressed this frame. */
  const frame = (...keys) => {
    pressed.clear();
    keys.forEach((k) => pressed.add(k));
    modes.update();
    pressed.clear();
  };
  return { state, input, store, modes, calls, frame };
}

describe('Tab toggles the minimap', () => {
  it('works while the pointer is locked (input polled, not the DOM event)', () => {
    const r = rig();
    expect(r.input.locked).toBe(true);
    r.frame('Tab');
    expect(r.store.minimap).toBe(false);
    r.frame();
    expect(r.store.minimap).toBe(false);
    r.frame('Tab');
    expect(r.store.minimap).toBe(true);
  });

  it('leaves Tab to the HUD when the HUD owns it', () => {
    const r = rig({ hudOwnsTab: true });
    r.frame('Tab');
    expect(r.store.minimap).toBe(true);
  });

  it('does nothing outside play', () => {
    const r = rig();
    r.state.mode = 'title';
    r.frame('Tab');
    expect(r.store.minimap).toBe(true);
  });
});

describe('chart open, close, pause and resume', () => {
  it('opens on M, closes on Esc and returns to the play mode', () => {
    const r = rig();
    expect(r.modes.key('KeyM', false)).toBe(true);
    expect(r.state.mode).toBe('map');
    expect(r.input.locked).toBe(false);
    expect(r.modes.key('Escape', false)).toBe(true);
    expect(r.state.mode).toBe('foot');
    expect(r.input.locked).toBe(true);
    expect(r.calls.events).toEqual(['map:open', 'map:close']);
  });

  it('survives pause and resume: Esc still closes the chart and play resumes', () => {
    const r = rig();
    r.state.mode = 'riding';
    r.modes.key('KeyM', false);
    // pauseGame stores 'map' as the mode to return to and sets 'paused'.
    r.state.mode = 'paused';
    r.frame();
    expect(r.modes.isOpen).toBe(false);
    expect(r.state.mode).toBe('paused');
    // resumeGame puts 'map' back.
    r.state.mode = 'map';
    r.frame();
    expect(r.modes.isOpen).toBe(true);
    expect(r.calls.shown).toBe(2);
    expect(r.modes.key('Escape', false)).toBe(true);
    expect(r.state.mode).toBe('riding');
    expect(r.modes.isOpen).toBe(false);
    // And M opens it again.
    expect(r.modes.key('KeyM', false)).toBe(true);
    expect(r.state.mode).toBe('map');
  });

  it('ignores Esc when the chart is closed (the pause menu keeps it)', () => {
    const r = rig();
    expect(r.modes.key('Escape', false)).toBe(false);
    expect(r.state.mode).toBe('foot');
  });
});

describe('region washes', () => {
  it('blend across a region border by the world weights', () => {
    const half = 6000;
    const G = createGrids(half, 65);
    const world = {
      regions: [
        { id: 'erg', name: 'The Vael Erg' },
        { id: 'emberfall', name: 'Emberfall Shelf' },
      ],
      surfaceAt: () => 'sand',
      // A 600 m wide blend centred on x = 0.
      regionAt: (x) => {
        const t = Math.min(1, Math.max(0, (x + 300) / 600));
        return { id: t < 0.5 ? 'erg' : 'emberfall', name: '', index: t < 0.5 ? 0 : 1, weights: [1 - t, t] };
      },
    };
    sampleClasses(world, G, 0, G.NC * G.NC);
    const NC = G.NC;
    const j = (NC - 1) / 2;
    const blue = (i) => G.WASH[(j * NC + i) * 4 + 2];
    const west = blue(0);
    const east = blue(NC - 1);
    const mid = blue((NC - 1) / 2);
    // Emberfall's wash (#D08A5E) has far less blue than the Erg's (#E3C690); the border is
    // in between, not a step.
    expect(west).toBeGreaterThan(east + 30);
    expect(mid).toBeLessThan(west - 5);
    expect(mid).toBeGreaterThan(east + 5);
  });
});

describe('hachures', () => {
  it('run down the fall line of a steep rock face, in rows', () => {
    const half = 6000;
    const G = createGrids(half, 65);
    G.S.fill(1); // all rock
    // A 40 m high step facing north (ground rises to the south) over a 60 m wide band.
    const sp = 10;
    const w = 40;
    const H = new Float32Array(w * w);
    for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) H[j * w + i] = 40 * Math.min(1, Math.max(0, (j * sp - 170) / 60));
    const out = hachureStrokes(G, { H, w, h: w, x0: 0, z0: 0, sp }, { x0: 0, z0: 0, mpp: 2, pitch: 4, dhPx: 4, maxLen: 8 });
    const n = out.length / 5;
    expect(n).toBeGreaterThan(40);
    for (let s = 0; s < n; s++) {
      const dx = out[s * 5 + 2] - out[s * 5];
      const dy = out[s * 5 + 3] - out[s * 5 + 1];
      // Downhill is north (-y): strokes point straight up the page.
      expect(Math.abs(dx)).toBeLessThan(0.2);
      expect(dy).toBeLessThan(0);
      // Only on the face.
      expect(out[s * 5 + 1] * 2).toBeGreaterThanOrEqual(170 - 1);
      expect(out[s * 5 + 1] * 2).toBeLessThanOrEqual(230 + 1);
    }
  });
});
