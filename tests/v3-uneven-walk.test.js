/**
 * v3-gait: the uneven walk over open sand, on the pure pattern and on the real player and rig.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { PHRASES, STEPS, createSandPattern, fadeSandPattern, applySandPattern } from '../src/player/body/sandPattern.js';
import { createParams, gaitParams } from '../src/player/body/gait.js';
import { createPlayerRig } from './helpers/playerRig.js';

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const spread = (a) => Math.sqrt(mean(a.map((x) => (x - mean(a)) ** 2))) / mean(a);

describe('sand pattern', () => {
  it('phrases name known steps and never run a long step after the foot was set down close', () => {
    for (const a of PHRASES) {
      for (const s of a) expect(STEPS[s]).toBeTruthy();
      for (const b of PHRASES) {
        const both = [...a, ...b];
        for (let i = 1; i < both.length; i++) if (both[i] === 'long') expect(['brush', 'settle']).not.toContain(both[i - 1]);
      }
    }
  });

  it('no phrase comes twice running, and all of them come', () => {
    const st = createSandPattern();
    const P = createParams();
    st.w = 1;
    const seen = [];
    let last = -1;
    for (let i = 0; i < 1200; i++) {
      gaitParams(1.57, P, 0);
      applySandPattern(st, P, i / 2 + 0.25);
      if (st.at === 0) {
        expect(st.phrase).not.toBe(last);
        seen.push((last = st.phrase));
      }
    }
    expect(new Set(seen).size).toBe(PHRASES.length);
  });

  it('changes nothing until he has walked steadily, comes in over a second and leaves in an eighth', () => {
    const st = createSandPattern();
    const P = createParams();
    const Q = createParams();
    gaitParams(1.57, P, 0);
    gaitParams(1.57, Q, 0);
    applySandPattern(st, P, 3.3);
    expect(P).toEqual(Q);
    for (let i = 0; i < 29; i++) fadeSandPattern(st, 1, 1 / 60);
    expect(st.w).toBe(0);
    for (let i = 0; i < 60; i++) fadeSandPattern(st, 1, 1 / 60);
    expect(st.w).toBe(1);
    for (let i = 0; i < 8; i++) fadeSandPattern(st, 0, 1 / 60);
    expect(st.w).toBeCloseTo(0, 6);
  });

  it('a run is left as it is', () => {
    const st = createSandPattern();
    st.w = 1;
    const P = createParams();
    const Q = createParams();
    for (const phi of [1.2, 1.7, 2.2]) {
      gaitParams(6.97, P, 1);
      gaitParams(6.97, Q, 1);
      applySandPattern(st, P, phi);
      expect(P.step).toBe(Q.step);
      expect(P.K1).toBe(Q.K1);
      expect(P.push).toBe(0);
    }
  });
});

describe('the uneven walk on the drawn skeleton', () => {
  let rig;
  beforeAll(async () => {
    rig = await createPlayerRig();
  }, 60000);
  const W = () => ['KeyW'];
  const walk = (o) => rig.run({ end: 14, keys: W, walk: true, ...o });
  const strikes = (rec, t0 = 2.2) => {
    const out = [];
    for (let i = 1; i < rec.length; i++) for (const s of [-1, 1]) if (rec[i].t > t0 && rec[i].planted[s] && !rec[i - 1].planted[s]) out.push({ t: rec[i].t, s });
    return out;
  };
  const gaps = (st) => st.slice(1).map((x, i) => x.t - st[i].t);

  it('on sand the time between steps varies by 14 percent or more, on rock by under 3', () => {
    const sand = strikes(walk({}));
    expect(spread(gaps(sand))).toBeGreaterThan(0.14);
    expect(spread(gaps(sand))).toBeLessThan(0.3);
    for (let i = 1; i < sand.length; i++) expect(sand[i].s).toBe(-sand[i - 1].s);
    expect(spread(gaps(strikes(walk({ surface: 'rock' }))))).toBeLessThan(0.03);
  });

  it('the body goes on at one even speed, the same pace as before', () => {
    const v = walk({}).filter((r) => r.t > 2).map((r) => r.v);
    expect(Math.min(...v)).toBeGreaterThan(1.57);
    expect(Math.max(...v)).toBeLessThan(1.58);
  });

  it('a foot is always down, planted feet stay put, the knee does not snap', () => {
    for (const hz of [30, 60, 144]) {
      const rec = walk({ hz }).filter((r) => r.t > 2);
      let slide = 0;
      let dip = 0;
      for (let i = 1; i < rec.length - 1; i++) {
        expect(rec[i].planted[-1] || rec[i].planted[1], `${hz} Hz t ${rec[i].t}`).toBe(true);
        for (const s of [-1, 1]) {
          if (rec[i].planted[s] && rec[i - 1].planted[s]) slide = Math.max(slide, Math.hypot(rec[i].lock[s].x - rec[i - 1].lock[s].x, rec[i].lock[s].z - rec[i - 1].lock[s].z));
          dip = Math.max(dip, Math.min(rec[i - 1].knee[s], rec[i + 1].knee[s]) - rec[i].knee[s]);
        }
      }
      // Only the push-off slip in loose sand (1.5 cm in all) moves a planted foot.
      expect(slide, `${hz} Hz`).toBeLessThan(0.012);
      expect(dip, `${hz} Hz`).toBeLessThan(10);
    }
  });

  it('the same steps at 30, 60 and 144 Hz', () => {
    const a = gaps(strikes(walk({ hz: 144 }), 3));
    for (const hz of [30, 60]) {
      const b = gaps(strikes(walk({ hz }), 3));
      // One may start a step earlier than the other: the best of three alignments.
      let best = 9;
      for (const k of [-1, 0, 1]) {
        let worst = 0;
        for (let i = 1; i < 18; i++) worst = Math.max(worst, Math.abs(a[i] - b[i + k]));
        best = Math.min(best, worst);
      }
      expect(best, `${hz} Hz`).toBeLessThan(1.6 / hz + 0.012);
    }
  });

  it('keys released mid-phrase he stands as soon as from an even walk', () => {
    const stop = (surface) => {
      const rec = rig.run({ end: 8, surface, walk: true, keys: (t) => (t < 5.3 ? ['KeyW'] : []) });
      return rec.find((r) => r.t > 5.3 && r.v < 0.05).t - 5.3;
    };
    expect(stop('sand')).toBeLessThan(stop('rock') + 0.02);
  });

  it('strikes tell how hard the foot came down and which one brushed the sand', () => {
    const w = [];
    const off = rig.events.on('player:step', (e) => w.push(e));
    walk({});
    off();
    expect(Math.min(...w.map((e) => e.weight))).toBeLessThan(0.45);
    expect(Math.max(...w.map((e) => e.weight))).toBeCloseTo(1, 5);
    const brushed = w.filter((e) => e.drag > 0.5).length;
    expect(brushed).toBeGreaterThan(1);
    expect(brushed).toBeLessThan(w.length / 4);
  });
});
