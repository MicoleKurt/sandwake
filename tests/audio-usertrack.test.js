import { describe, it, expect } from 'vitest';
import { creditLine, cleanName, chooseSource, probeAccepts, xfade, xfadeCurve, acceptFile } from '../src/audio/userTrack.js';

describe('credit line', () => {
  it('uses the exact PLAN 3.9 wording', () => {
    expect(creditLine('a.mp3')).toBe('Music: a.mp3 — supplied by the player. © its respective owners. Not distributed with Sandwake.');
  });
  it('truncates long names to 60 characters plus an ellipsis', () => {
    const n = cleanName('x'.repeat(100));
    expect(n).toBe(`${'x'.repeat(60)}…`);
    expect(cleanName('y'.repeat(60))).toBe('y'.repeat(60));
  });
  it('strips control characters and trims', () => {
    expect(cleanName('  my\u0000 song\u001b.mp3\n ')).toBe('my song.mp3');
  });
});

describe('source choice', () => {
  it('truth table', () => {
    for (const hasStored of [false, true]) {
      for (const hasProbe of [false, true]) {
        expect(chooseSource({ setting: 'original', hasStored, hasProbe })).toBe('original');
        expect(chooseSource({ setting: 'auto', hasStored, hasProbe })).toBe(hasStored ? 'stored' : hasProbe ? 'probe' : 'original');
      }
    }
  });
  it('probe decision', () => {
    expect(probeAccepts({ ok: true, contentType: 'audio/mpeg' })).toBe(true);
    expect(probeAccepts({ ok: true, contentType: 'text/html; charset=utf-8' })).toBe(false);
    expect(probeAccepts({ ok: false, contentType: 'audio/mpeg' })).toBe(false);
    expect(probeAccepts({ ok: true, contentType: null })).toBe(true);
  });
  it('file acceptance', () => {
    expect(acceptFile({ type: 'audio/flac' }, () => '')).toBe(true);
    expect(acceptFile({ type: 'video/mp4' }, () => 'maybe')).toBe(true);
    expect(acceptFile({ type: 'image/png' }, () => '')).toBe(false);
    expect(acceptFile({ type: '' }, () => 'maybe')).toBe(false);
  });
});

describe('crossfade', () => {
  it('is equal power', () => {
    for (const x of [0, 0.25, 0.5, 0.75, 1]) {
      const [a, b] = xfade(x);
      expect(a * a + b * b).toBeCloseTo(1, 10);
    }
    expect(xfade(0)).toEqual([1, 0]);
  });
  it('curves run from the current position to the target in 33 points', () => {
    const c = xfadeCurve(0, 1, 1);
    expect(c).toHaveLength(33);
    expect(c[0]).toBeCloseTo(0);
    expect(c[32]).toBeCloseTo(1);
    const back = xfadeCurve(0.5, 0, 0);
    expect(back[0]).toBeCloseTo(Math.SQRT1_2);
    expect(back[32]).toBeCloseTo(1);
  });
});
