import { describe, it, expect } from 'vitest';
import { STAGES } from '../src/ui/loading/stages.js';
import { createProgress, easeShown } from '../src/ui/loading/progress.js';

function clockP() {
  let t = 0;
  const p = createProgress(STAGES, { now: () => t });
  return { p, set: (v) => (t = v) };
}

describe('loading progress', () => {
  it('weights sum to 100', () => {
    expect(STAGES.reduce((a, s) => a + s.weight, 0)).toBe(100);
  });

  it('is monotonic under any call order and never 100 before complete()', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let run = 0; run < 50; run++) {
      const { p } = clockP();
      let last = 0;
      for (let i = 0; i < 300; i++) {
        const s = STAGES[Math.floor(rnd() * STAGES.length)];
        const k = rnd();
        if (k < 0.4) p.sync(s.id, Math.floor(rnd() * 10), 1 + Math.floor(rnd() * 10));
        else if (k < 0.8) {
          const keys = Object.keys(s.parts);
          if (keys.length) p.async(s.id, keys[Math.floor(rnd() * keys.length)], rnd() * 5, 5);
        } else if (k < 0.85) p.finish(s.id, rnd() < 0.5);
        expect(p.value()).toBeGreaterThanOrEqual(last);
        expect(p.percent()).toBeLessThanOrEqual(99);
        last = p.value();
      }
      for (const s of STAGES) p.finish(s.id);
      expect(p.percent()).toBe(99);
      p.complete();
      expect(p.percent()).toBe(100);
    }
  });

  it('a growing total holds the fraction instead of lowering it', () => {
    const { p } = clockP();
    p.async('terrain', 'tiles', 5, 10);
    const a = p.fraction('terrain');
    p.async('terrain', 'tiles', 5, 40);
    expect(p.fraction('terrain')).toBe(a);
    p.async('terrain', 'tiles', 39, 40);
    expect(p.fraction('terrain')).toBeGreaterThan(a);
  });

  it('a stage only finishes when sync and every async part are done', () => {
    const { p } = clockP();
    p.sync('textures', 1, 1);
    p.async('textures', 'sand', 1, 1);
    p.async('textures', 'near', 1, 1);
    expect(p.isDone('textures')).toBe(false);
    p.async('textures', 'far', 1, 1);
    expect(p.isDone('textures')).toBe(false); // the rock bakes are not replayed yet
    p.async('textures', 'rock', 8, 8);
    expect(p.isDone('textures')).toBe(true);
    expect(p.isSoft('textures')).toBe(false);
    p.finish('caller', true);
    expect(p.isSoft('caller')).toBe(true);
  });

  it('label: the active boot stage while unfinished, else the earliest unfinished', () => {
    const { p } = clockP();
    expect(p.label()).toBe('Downloading the game');
    p.finish('module');
    p.finish('engine');
    p.sync('terrain', 6, 6); // async tiles still open
    p.enter('scenery');
    expect(p.stageId()).toBe('scenery');
    for (const s of STAGES.slice(4)) p.finish(s.id);
    expect(p.stageId()).toBe('terrain');
    p.finish('terrain');
    p.finish('textures');
    expect(p.label()).toBe('Rehearsing the first moments'); // all done, final checks
    p.complete();
    expect(p.label()).toBe('Ready');
  });

  it('the stall clock ignores time with the tab hidden and restarts on progress', () => {
    const { p, set } = clockP();
    set(1000);
    p.clock(1000, false);
    expect(p.stalledFor(1000)).toBe(1000);
    set(2000);
    p.clock(2000, false);
    p.clock(12000, true); // 10 s hidden
    expect(p.stalledFor(12000)).toBe(2000);
    set(13000);
    p.sync('module', 1, 1);
    expect(p.stalledFor(13000)).toBe(0);
    p.restartClock(20000);
    expect(p.stalledFor(20500)).toBe(500);
  });

  it('display easing never runs ahead of the real value and never goes down', () => {
    let shown = 0;
    let real = 0;
    for (let i = 0; i < 200; i++) {
      real = Math.min(1, real + (i % 17 === 0 ? 0.2 : 0.001));
      const next = easeShown(shown, real, 1 / 60);
      expect(next).toBeLessThanOrEqual(real);
      expect(next).toBeGreaterThanOrEqual(shown);
      expect(next - shown).toBeLessThanOrEqual(0.4 / 60 + 1e-12);
      shown = next;
    }
    expect(easeShown(0.5, 0.3, 1)).toBe(0.5);
  });
});
