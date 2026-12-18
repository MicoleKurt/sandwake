import { describe, it, expect } from 'vitest';
import {
  degreeHz,
  ROOTS,
  THEME,
  genPhrase,
  DRUMS,
  PLUCK_LINE,
  targetIntensity,
  scoreLevel,
  catchUp,
  restSteps,
  finaleStage,
  barRng,
  STEP,
  BAR_STEPS,
  isNight,
} from '../src/audio/music.js';
import { mulberry32 } from '../src/core/rng.js';

describe('mode and tempo', () => {
  it('degrees are just-intonation overtone ratios on D', () => {
    expect(degreeHz(4, 146.832)).toBeCloseTo(220.25, 2);
    expect(degreeHz(7, 100)).toBeCloseTo(200);
    expect(degreeHz(3, 100)).toBeCloseTo((100 * 11) / 8);
    expect(degreeHz(-3, 100)).toBeCloseTo(75);
    expect(degreeHz(-4, 100)).toBeCloseTo((100 * 11) / 16);
    expect(ROOTS.D3).toBeCloseTo(36.708 * 4, 1);
  });
  it('7/4 at 56 BPM: 14 eighths per 7.5 s bar', () => {
    expect(BAR_STEPS * STEP).toBeCloseTo(7.5, 10);
  });
  it('theme: Call and Answer are 14 eighths each; first interval is D up to A', () => {
    const sum = (a) => a.reduce((s, n) => s + n.dur, 0);
    expect(sum(THEME.call)).toBe(14);
    expect(sum(THEME.answer)).toBe(14);
    expect(THEME.call[0].deg).toBe(0);
    expect(THEME.call[1].deg).toBe(4);
  });
  it('drum patterns and pluck line are one bar long', () => {
    for (const p of Object.values(DRUMS)) expect(p).toHaveLength(14);
    expect(PLUCK_LINE).toHaveLength(14);
  });
});

describe('phrase generator', () => {
  it('is deterministic for a seed', () => {
    expect(genPhrase(mulberry32(42), 0.4)).toEqual(genPhrase(mulberry32(42), 0.4));
    expect(genPhrase(barRng(9, 3), 0.4)).toEqual(genPhrase(barRng(9, 3), 0.4));
  });
  it('obeys the melodic rules over 500 seeds', () => {
    let free = 0;
    let theme = 0;
    for (let seed = 1; seed <= 500; seed++) {
      for (const inten of [0.1, 0.6, 0.95]) {
        const { kind, notes } = genPhrase(mulberry32(seed * 7919), inten);
        if (kind === 'free') free++;
        else theme++;
        expect(notes.length).toBeGreaterThanOrEqual(3);
        expect(notes.length).toBeLessThanOrEqual(6);
        const last = notes[notes.length - 1];
        expect([0, 4, 7]).toContain(last.deg);
        expect(last.dur).toBeGreaterThanOrEqual(6);
        expect(last.dur).toBeLessThanOrEqual(8);
        notes.forEach((n, i) => {
          expect(n.deg).toBeGreaterThanOrEqual(-3);
          expect(n.deg).toBeLessThanOrEqual(9);
          expect(Number.isInteger(n.dur)).toBe(true);
          if (n.deg === 3) {
            expect(i).toBeGreaterThan(0);
            expect(Math.abs(notes[i - 1].deg - 3)).toBe(1);
            expect(notes[i + 1]?.deg).toBe(4);
          }
        });
        if (kind === 'free') {
          for (let i = 1; i < notes.length - 2; i++) {
            const mv = notes[i].deg - notes[i - 1].deg;
            if (Math.abs(mv) >= 3) expect(notes[i + 1].deg - notes[i].deg).toBe(-Math.sign(mv));
          }
        }
      }
    }
    expect(free).toBeGreaterThan(400);
    expect(theme).toBeGreaterThan(400);
  });
  it('rests shrink with intensity and grow at night', () => {
    const avg = (inten, night) => {
      const r = mulberry32(5);
      let s = 0;
      for (let i = 0; i < 400; i++) s += restSteps(r, inten, night);
      return s / 400;
    };
    expect(avg(0.1, false)).toBeGreaterThan(avg(0.9, false));
    expect(avg(0.5, true)).toBeGreaterThan(avg(0.5, false));
    expect(avg(0.2, false) / BAR_STEPS).toBeGreaterThan(2);
  });
});

describe('scheduler', () => {
  it('drops missed steps instead of bursting', () => {
    expect(catchUp(10, 9, 0.5)).toEqual({ next: 10, skipped: 0 });
    const c = catchUp(10, 13.2, 0.5);
    expect(c.skipped).toBe(7);
    expect(c.next).toBeGreaterThanOrEqual(13.2);
    expect(c.next - 0.5).toBeLessThan(13.2);
    expect(catchUp(10, 11, 0.5)).toEqual({ next: 11, skipped: 2 });
  });
  it('finale timeline', () => {
    expect(finaleStage(2)).toMatchObject({ drums: false, shaker: false, done: false });
    expect(finaleStage(10)).toMatchObject({ drums: true, shaker: false });
    expect(finaleStage(40)).toMatchObject({ drums: true, shaker: true, pad: true });
    expect(finaleStage(70).drums).toBe(false);
    expect(finaleStage(90).done).toBe(true);
  });
  it('night outside 0.23–0.77', () => {
    expect(isNight(0.1)).toBe(true);
    expect(isNight(0.5)).toBe(false);
    expect(isNight(0.8)).toBe(true);
  });
});

describe('intensity', () => {
  it('stays within 0..1 and orders foot < riding < surge < finale', () => {
    const foot = targetIntensity({ mode: 'foot' });
    const ride = targetIntensity({ mode: 'riding', speed: 28 });
    const surge = targetIntensity({ mode: 'riding', surging: true });
    const fin = targetIntensity({ mode: 'riding', finale: true });
    expect(foot).toBeLessThan(ride);
    expect(ride).toBeLessThan(surge);
    expect(surge).toBeLessThan(fin);
    for (const s of [
      { mode: 'title' },
      { mode: 'foot', wormPhase: 'approach', wormDist: 0 },
      { mode: 'foot', wormPhase: 'circle', wormDist: 5000 },
      { mode: 'riding', speed: 999 },
      { mode: 'mounting' },
    ]) {
      const v = targetIntensity(s);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
    expect(targetIntensity({ mode: 'foot', wormPhase: 'approach', wormDist: 0 })).toBeCloseTo(0.45);
  });
  it('levels follow state; pause keeps the previous level', () => {
    expect(scoreLevel({ mode: 'title' })).toBe('title');
    expect(scoreLevel({ mode: 'foot' })).toBe('foot');
    expect(scoreLevel({ mode: 'foot', wormPhase: 'approach', wormDist: 300 })).toBe('approach');
    expect(scoreLevel({ mode: 'riding' })).toBe('riding');
    expect(scoreLevel({ mode: 'riding', surging: true })).toBe('surge');
    expect(scoreLevel({ mode: 'paused' }, 'riding')).toBe('riding');
    expect(scoreLevel({ mode: 'foot', finale: true })).toBe('finale');
  });
});
