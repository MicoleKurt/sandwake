import { describe, it, expect } from 'vitest';
import { STAGES, stageAtPercent, stageById, BAKE_WAIT_LABEL, HINTS, HINT_AFTER_S, HINT_FIRST_S, hintFor } from '../src/ui/loading/stages.js';
import { parseFlags, heldView } from '../src/ui/loading/flags.js';

describe('loading stages', () => {
  it('has unique ids and a label, weight, share and timeout for each stage', () => {
    expect(new Set(STAGES.map((s) => s.id)).size).toBe(STAGES.length);
    expect(STAGES.length).toBe(11);
    for (const s of STAGES) {
      expect(s.label.length).toBeGreaterThan(3);
      expect(s.weight).toBeGreaterThan(0);
      expect(s.sync).toBeGreaterThanOrEqual(0);
      expect(s.sync).toBeLessThanOrEqual(1);
      expect(s.timeout).toBeGreaterThanOrEqual(10);
      if (s.sync < 1) expect(Object.keys(s.parts).length).toBeGreaterThan(0);
    }
    expect(STAGES[0].id).toBe('module');
    expect(stageById('shaders')?.label).toBe('Preparing light and shadow');
    expect(stageById('nope')).toBe(null);
  });

  it('maps a percentage to the stage it falls in', () => {
    expect(stageAtPercent(0)?.id).toBe('module');
    expect(stageAtPercent(3)?.id).toBe('engine');
    expect(stageAtPercent(10)?.id).toBe('terrain');
    expect(stageAtPercent(30)?.id).toBe('textures');
    expect(stageAtPercent(99)?.id).toBe('frames');
    expect(stageAtPercent(100)).toBe(null);
  });
});

describe('loading flags', () => {
  it('parses loadhold, loadstep and loadfail', () => {
    expect(parseFlags('')).toEqual({ hold: null, step: null, fail: null, wait: false });
    expect(parseFlags('?loadhold=37')).toEqual({ hold: 37, step: null, fail: null, wait: false });
    expect(parseFlags('?loadhold=91&loadwait=1').wait).toBe(true);
    expect(parseFlags('?loadhold=250').hold).toBe(100);
    expect(parseFlags('?loadhold=-4').hold).toBe(0);
    expect(parseFlags('?loadhold=abc').hold).toBe(null);
    expect(parseFlags('?loadstep=waker').step).toBe('waker');
    expect(parseFlags('?loadstep=bogus').step).toBe(null);
    expect(parseFlags('?loadfail=timeout').fail).toBe('timeout');
    expect(parseFlags('?loadfail=boom').fail).toBe(null);
  });

  it('a held screen shows the label of the stage its percentage falls in', () => {
    expect(heldView(parseFlags('?loadhold=37')).label).toBe(stageAtPercent(37)?.label);
    expect(heldView(parseFlags('?loadhold=100')).label).toBe('Ready');
    expect(heldView(parseFlags('?loadhold=37&loadstep=audio')).label).toBe('Tuning the wind');
    expect(heldView(parseFlags('?loadhold=91&loadwait=1'))).toMatchObject({ label: BAKE_WAIT_LABEL, hint: HINTS.first, stageId: 'textures' });
  });

  it('the hint: first visit once it runs long, waits or stalls, later visits only on a stall', () => {
    expect(hintFor({ firstVisit: true, waiting: true, stalledS: 0 })).toBe(HINTS.first);
    expect(hintFor({ firstVisit: true, waiting: false, stalledS: 2 })).toBe('');
    expect(hintFor({ firstVisit: true, waiting: false, stalledS: HINT_AFTER_S + 1 })).toBe(HINTS.first);
    expect(hintFor({ firstVisit: true, waiting: false, stalledS: 0, elapsedS: HINT_FIRST_S - 1 })).toBe('');
    expect(hintFor({ firstVisit: true, waiting: false, stalledS: 0, elapsedS: HINT_FIRST_S + 1 })).toBe(HINTS.first);
    expect(hintFor({ firstVisit: false, waiting: false, stalledS: 0, elapsedS: 60 })).toBe('');
    expect(hintFor({ firstVisit: false, waiting: true, stalledS: 1 })).toBe('');
    expect(hintFor({ firstVisit: false, waiting: true, stalledS: HINT_AFTER_S + 1 })).toBe(HINTS.slow);
    for (const h of Object.values(HINTS)) expect(h.length).toBeLessThan(110);
  });
});
