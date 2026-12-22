import { describe, it, expect } from 'vitest';
import { WORM, bodyRadius } from '../src/worm/wormSim.js';
import { buildLipGeometry, toothLayout, toothAxis, JAWS, LIP_ROOT_S, LIP } from '../src/worm/wormMesh.js';
import { TOOTH_SPEC } from '../src/worm/mouth/toothLayout.js';
import { SHUT, formK, lowerTeeth, shutTo } from '../src/worm/mouth/jawShut.js';
import { BITE, createBiteState, resetBiteState, stepBite } from '../src/worm/mouth/jawBite.js';
import { rast } from './helpers/jawRaster.js';
import { createMouthState, mouthTarget } from '../src/worm/mouth/mouthDriver.js';

// The shut jaws (src/worm/mouth/jawShut.js says why they look like this). An old closed head, a
// smooth taper to a dome, read as something obscene. The jaws may shut only as a blunt, broken,
// toothed trap, and never for long. Do not relax a test here to get a tidier mouth.

const L = toothLayout();
const G = buildLipGeometry('high');
const A = G.getAttribute('aShut').array;
const lip = G.getAttribute('aLip').array;
const P = [];
for (let i = 0; i < A.length; i += 4) P.push([A[i], A[i + 1], LIP_ROOT_S - A[i + 2], A[i + 3], lip[i + 1], lip[i + 2]]);
const hide = P.filter((p) => p[4] < 0.05);
/** A front tooth shut: points along it, x, y, metres ahead of the root. */
const tooth = (i) => {
  const c = [0, 1, 2].map((k) => L.C[3][i * 4 + k]);
  const d = [0, 1, 2].map((k) => L.D[3][i * 4 + k]);
  return toothAxis(c, d, L.S[i * 4 + 1] * L.D[3][i * 4 + 3], [0, 0.25, 0.5, 0.75, 1]).map((p) => [p[0], p[1], LIP_ROOT_S - p[2]]);
};
const whole = Array.from({ length: L.front }, (_, i) => i).filter((i) => L.S[i * 4 + 3] < 1);
const azimuth = (p) => ((Math.atan2(p[0], p[1]) * 180) / Math.PI + 360) % 360;
/** Jaw whose sector (between its two clefts) a point of the front lies in, by the seams themselves. */
const inside = (li, x, y) => {
  const S = JAWS.shut.seams;
  const R = JAWS.shut.rims[li];
  const a = S[(li + 3) % 4];
  const b = S[li];
  const poly = [...a.slice(0, 3), ...R, ...b.slice(0, 3).reverse()];
  for (let k = 1; k < 8; k++) {
    const j = JAWS.jaws[li];
    const t = j.c + j.w - (2 * j.w * k) / 8;
    poly.push([Math.sin(t) * 40, Math.cos(t) * 40]);
  }
  let odd = false;
  for (let i = 0, k = poly.length - 1; i < poly.length; k = i++) {
    const [p, q] = [poly[i], poly[k]];
    if (p[1] > y !== q[1] > y && x < ((q[0] - p[0]) * (y - p[1])) / (q[1] - p[1]) + p[0]) odd = !odd;
  }
  return odd;
};

describe('the shut front is blunt: no taper, no dome, no neck', () => {
  it('is as wide and as high as the trunk or more, right up to the front', () => {
    for (const from of [6, 8]) {
      const F = P.filter((p) => p[2] > from);
      const span = (k) => Math.max(...F.map((p) => p[k])) - Math.min(...F.map((p) => p[k]));
      const r = bodyRadius(LIP_ROOT_S);
      expect(span(0), `width past ${from} m`).toBeGreaterThanOrEqual(2 * 1.06 * r);
      expect(span(1), `height past ${from} m`).toBeGreaterThanOrEqual(2 * 0.94 * r * 0.98);
    }
    expect(2 * bodyRadius(LIP_ROOT_S)).toBeGreaterThanOrEqual(2 * WORM.R_TRUNK - 1e-6);
  });

  it('has no groove or waist behind it: the walls only widen from the root to the shoulder', () => {
    for (let li = 0; li < 4; li++) {
      for (const a of [-0.6, 0, 0.6]) {
        let last = 0;
        for (let v = 0; v < 0.3; v += 0.03) {
          const p = JAWS.shut.crown(li, a, v, 0).p;
          const r = Math.hypot(p[0] / 1.06, p[1] / 0.94);
          expect(r).toBeGreaterThan(last - 1e-6);
          last = r;
        }
      }
    }
  });

  it('the middle is no summit: the shoulders reach as far forward as the centre', () => {
    const top = (F) => Math.max(...F.map((p) => p[2]));
    const mid = top(hide.filter((p) => Math.hypot(p[0], p[1]) < 7));
    const rim = top(hide.filter((p) => Math.hypot(p[0], p[1]) > 13));
    expect(mid - rim).toBeLessThan(2.5);
    expect(rim - mid).toBeLessThan(6);
  });

  it('is no smooth cap: slabs at four heights, each of them broken', () => {
    const h = [...SHUT.SHOULDER].sort((a, b) => a - b);
    expect(h[3] - h[0]).toBeGreaterThan(4);
    for (let li = 0; li < 4; li++) {
      const z = hide.filter((p) => p[3] === li && p[5] > 0.5).map((p) => p[2]);
      const m = z.reduce((s, x) => s + x, 0) / z.length;
      expect(Math.sqrt(z.reduce((s, x) => s + (x - m) ** 2, 0) / z.length), `jaw ${li}`).toBeGreaterThan(0.5);
    }
  });
});

describe('the seams: an uneven, off-centre X', () => {
  it('meets in two places, neither on the axis nor level with the other', () => {
    const [p, q] = SHUT.MEET;
    for (const m of SHUT.MEET) expect(Math.hypot(m[0], m[1])).toBeGreaterThan(4);
    expect(Math.abs(p[1] - q[1])).toBeGreaterThan(3);
  });

  it('every seam zigzags: no straight slit anywhere', () => {
    for (const S of [...JAWS.shut.seams, [SHUT.MEET[1], ...SHUT.MID, SHUT.MEET[0]]]) {
      let turns = 0;
      let last = 0;
      for (let i = 2; i < S.length; i++) {
        const c = (S[i - 1][0] - S[i - 2][0]) * (S[i][1] - S[i - 1][1]) - (S[i - 1][1] - S[i - 2][1]) * (S[i][0] - S[i - 1][0]);
        if (last && Math.sign(c) !== Math.sign(last)) turns++;
        last = c;
      }
      expect(turns).toBeGreaterThanOrEqual(2);
    }
  });
});

describe('teeth over the seams', () => {
  it('at least 24 whole teeth, 4 or more of every jaw, end over a neighbour', () => {
    const n = [0, 0, 0, 0];
    for (const i of whole) {
      const T = tooth(i);
      const li = L.meta.lobe[i];
      if (T.slice(2).some((p) => !inside(li, p[0], p[1]))) n[li]++;
    }
    expect(Math.min(...n), n.join(' ')).toBeGreaterThanOrEqual(4);
    expect(n.reduce((s, x) => s + x, 0), n.join(' ')).toBeGreaterThanOrEqual(24);
  });

  it('they stand proud of the front and are found all the way round it', () => {
    const front = Math.max(...hide.map((p) => p[2]));
    expect(whole.filter((i) => Math.max(...tooth(i).map((p) => p[2])) > front).length).toBeGreaterThanOrEqual(6);
    const around = new Set(whole.map((i) => Math.floor(azimuth(tooth(i)[3]) / 45)));
    expect(around.size).toBeGreaterThanOrEqual(7);
  });

  it('big ones cross the face of the upper jaw high up, where a slope of sand leaves them in view', () => {
    // Over the axis: more than the sand hides on a slope. In front of the slab, one from either side.
    const high = whole.filter((i) => {
      const T = tooth(i);
      return L.meta.lobe[i] % 2 === 1 && T.slice(2).every((p) => p[1] > 6.5 && p[2] > 12) && T[4][1] > 9 && Math.abs(T[4][0]) < 8 && L.S[i * 4] > 0.9;
    });
    expect(high.length).toBeGreaterThanOrEqual(2);
    expect(new Set(high.map((i) => L.meta.lobe[i])).size).toBe(2);
  });

  it('every tooth laid by hand is there, with its tip where it should be', () => {
    for (const [li, a, v, to] of TOOTH_SPEC.FRONT.SHUT_HAND) {
      const i = whole.find((n) => L.meta.lobe[n] === li && Math.abs(L.meta.a[n] - a) < 0.006 && Math.abs(L.meta.v[n] - v) < 0.006);
      expect(i, `${li} ${a} ${v}`).toBeDefined();
      const T = tooth(i);
      expect(Math.hypot(...T[4].map((x, m) => x - to[m])), `${li} ${a}`).toBeLessThan(0.5);
      expect(L.D[3][i * 4 + 3], 'no needle').toBeLessThan(1.75);
    }
  });

  it('none stands up off the flank like a horn', () => {
    for (const i of whole) {
      for (const p of tooth(i)) expect(Math.hypot(p[0] / 1.06, p[1] / 0.94), `tooth ${i}`).toBeLessThan(bodyRadius(LIP_ROOT_S) + 7.5);
    }
  });
});

describe('from parted to shut', () => {
  it('keeps the root and web of the jaws in place, in every preset', () => {
    for (const q of ['low', 'medium', 'high', 'ultra']) {
      const g = buildLipGeometry(/** @type {any} */ (q));
      const [s, r, l] = ['aShut', 'position', 'aLip'].map((k) => g.getAttribute(k).array);
      for (const x of s) expect(Number.isFinite(x)).toBe(true);
      for (let i = 0; i < r.length / 3; i++) {
        if (l[i * 4 + 1] !== 0 || l[i * 4 + 2] > 0.5 * (LIP.WEB / 24.1)) continue;
        expect(Math.hypot(s[i * 4] - r[i * 3], s[i * 4 + 1] - r[i * 3 + 1], s[i * 4 + 2] - r[i * 3 + 2])).toBeLessThan(0.5);
      }
    }
  });

  it('starts at the parted pose, ends at the shut one and bows forward between', () => {
    const [a, b] = [[30, 0, -10], [5, 0, -8]];
    expect(shutTo(a, b, 0)).toEqual(a);
    expect(shutTo(a, b, 1)).toEqual(b);
    expect(shutTo(a, b, 0.5)[2]).toBeLessThan(-12);
  });
});

describe('what is seen of it, from the drawn jaws and teeth', () => {
  const ALL = (k) => [k, k, k, k];

  it('shut, no hole is left in the front and no sky shows through the middle, in every preset', () => {
    for (const q of ['low', 'medium', 'high', 'ultra']) {
      const r = rast(q, ALL(1), 'front');
      expect(r.deep, `${q}: open mouth, m2`).toBeLessThan(1);
      // Between the teeth that cross the notches of the outline a little sky is left; none further in.
      expect(r.sky, `${q}: sky, m2`).toBeLessThan(4);
      for (const h of r.holes) expect(Math.hypot(h[0], h[1]), q).toBeGreaterThan(19);
    }
  });

  it('on the way no tooth stands over the head like a horn', () => {
    for (const q of ['low', 'high']) {
      for (const k of [0.15, 0.3, 0.45, 0.6, 0.75, 0.9, 1]) {
        for (const view of ['front', 'side']) expect(rast(q, ALL(k), view).horn, `${q} ${k} ${view}`).toBeLessThan(2);
      }
    }
  });

  it('on the way the open feet of the teeth stay in the flesh', () => {
    for (const q of ['low', 'high']) {
      for (const k of [ALL(0.25), ALL(0.5), ALL(0.75), [0.95, 0.85, 0.62, 0.75], ALL(1)]) {
        for (const view of ['front', 'side', 'three']) {
          // Of some 1200 m2 of head.
          expect(rast(q, k, view).root, `${q} ${k} ${view}`).toBeLessThan(7);
        }
      }
    }
  });

  /** The pieces of the picture, m2, the largest first. */
  const pieces = (r, px = 0.25) => {
    const done = new Uint8Array(r.map.length);
    const out = [];
    for (let p = 0; p < r.map.length; p++) {
      if (done[p] || !r.map[p]) continue;
      const todo = [p];
      done[p] = 1;
      let n = 0;
      while (todo.length) {
        const q = todo.pop();
        n++;
        for (const d of [1, -1, r.W, -r.W, r.W + 1, r.W - 1, 1 - r.W, -1 - r.W]) if (r.map[q + d] && !done[q + d]) (done[q + d] = 1), todo.push(q + d);
      }
      out.push(n * px * px);
    }
    return out.sort((x, y) => y - x);
  };
  /** Those that hang on nothing: all but the head itself. */
  const loose = (r) => pieces(r).slice(1);
  // Height of the sand on the head, metres from its axis: riding high, middling and deep.
  const SAND = [-11.5, -8, -4];

  it('halfway the lower jaw is out of sight: it has its shut shape before it shows again', () => {
    const [p, s] = [G.getAttribute('position').array, A];
    for (const k of [0.12, 0.2, 0.35, 0.5]) {
      let top = -1e9;
      for (let i = 0; i < s.length / 4; i++) {
        // Its hinge stays on the throat.
        if (s[i * 4 + 3] !== 2 || LIP_ROOT_S - s[i * 4 + 2] < 3.2 + SHUT.LOWER.HOLD) continue;
        top = Math.max(top, shutTo([p[i * 3], p[i * 3 + 1], p[i * 3 + 2]], [s[i * 4], s[i * 4 + 1], s[i * 4 + 2]], k, 2)[1]);
      }
      expect(top, `${k}`).toBeLessThan(SAND[0]);
    }
    expect(formK(SHUT.LOWER.RISE[0], 2)).toBe(1);
  });

  it('it comes out of the sand as one wide slab, not as single peaks', () => {
    for (const q of ['low', 'high']) {
      for (const y of [-11.5, -8]) {
        for (let k = 0.5; k < 1.005; k += 0.025) {
          const l = pieces(rast(q, ALL(k), 'front', 0.25, y, 0, 2));
          // As it breaks the surface, less than a metre high, it may still be in parts.
          if (l.reduce((m, x) => m + x, 0) < 20) continue;
          expect(l[0] / l.reduce((m, x) => m + x, 0), `${q} ${k.toFixed(3)} sand ${y}: ${l}`).toBeGreaterThan(0.9);
        }
      }
    }
  });

  it('nothing lies loose on the sand on the way, and no tooth leaves the sand before its jaw', () => {
    for (const q of ['low', 'high']) {
      for (const y of SAND) {
        for (const k of [0.06, 0.12, 0.2, 0.35, 0.5, 0.6, 0.7, 0.8, 0.9]) {
          for (const view of ['front', 'side']) {
            const l = loose(rast(q, ALL(k), view, 0.25, y));
            // The first broken points of the slab, as it breaks the surface.
            expect(l[0] || 0, `${q} ${k} ${view} sand ${y}`).toBeLessThan(k > 0.6 && k < 0.8 ? 5 : 2);
          }
        }
      }
    }
    for (let k = SHUT.LOWER.SINK[1]; k < SHUT.LOWER.TEETH[0]; k += 0.05) expect(lowerTeeth(k)).toBeLessThan(0.05);
    expect(lowerTeeth(1)).toBe(1);
    expect(lowerTeeth(0)).toBe(1);
  });

  it('shut, no small tooth of the inner rows comes out through the hide, and the flanks have no horns', () => {
    for (const q of ['low', 'high']) {
      for (const view of ['side', 'left', 'top']) {
        const r = rast(q, ALL(1), view, 0.25, -1e9, L.count);
        let n = 0;
        // Through the clefts a glimpse of them is left.
        for (const x of r.map) if (Math.abs(x) >= 100 + L.front) n++;
        expect(n * 0.0625, `${q} ${view}`).toBeLessThan(3);
      }
    }
    const R = bodyRadius(LIP_ROOT_S);
    for (const i of whole) {
      if (Math.abs(L.meta.a[i]) < 1) continue;
      const T = tooth(i);
      const tip = T[T.length - 1];
      expect(Math.hypot(tip[0] / 1.06, tip[1] / 0.94), `tooth ${i}`).toBeLessThan(R + 0.8);
    }
  });

  it('long teeth break the outline of the shut head from the side', () => {
    const front = Math.max(...hide.map((p) => p[2]));
    expect(whole.filter((i) => Math.max(...tooth(i).map((p) => p[2])) > front + 1.5).length).toBeGreaterThanOrEqual(3);
  });
});

describe('the bite', () => {
  const dt = 1 / 60;
  const calm = () => ({ calm: true, roar: false, breachOpen: false, phase: 'ridden', time: 0 });
  /** Runs it; returns every bite as {at, met, open} in seconds and the longest time shut. */
  const run = (b, inp, secs, each, step = dt) => {
    const bites = [];
    let shut = 0;
    let longest = 0;
    let last = [...b.k];
    for (let k = 0; k < Math.round(secs / step); k++) {
      const was = b.on;
      if (each) each(inp, inp.time);
      const met = stepBite(b, inp, step);
      inp.time += step;
      if (b.on && !was) bites.push({ at: inp.time, met: 0, order: [0, 0, 0, 0] });
      const now = bites[bites.length - 1];
      if (met) now.met = inp.time;
      b.k.forEach((x, j) => {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(BITE.MAX);
        expect(Math.abs(x - last[j]), 'no jump').toBeLessThan(0.16);
        if (now && b.on && !now.order[j] && x > 0.5) now.order[j] = inp.time;
      });
      last = [...b.k];
      shut = Math.max(...b.k) > 0.5 ? shut + step : 0;
      longest = Math.max(longest, shut);
    }
    return { bites, longest };
  };

  it('comes some seconds into the calm, then every 10 to 18 s, unevenly', () => {
    const { bites, longest } = run(createBiteState(), calm(), 200);
    expect(bites[0].at).toBeGreaterThan(3);
    expect(bites[0].at).toBeLessThan(8);
    const gap = bites.slice(1).map((x, i) => x.at - bites[i].at);
    expect(Math.min(...gap)).toBeGreaterThanOrEqual(9.9);
    expect(Math.max(...gap)).toBeLessThanOrEqual(18.1);
    expect(Math.max(...gap) - Math.min(...gap)).toBeGreaterThan(2);
    // Never shut for long.
    expect(longest).toBeLessThan(5);
  });

  it('is quick and heavy: jaw after jaw, together within 0.3 to 0.7 s, a little too far and back', () => {
    const b = createBiteState();
    let most = 0;
    const { bites } = run(b, calm(), 40, () => (most = Math.max(most, ...b.k)));
    for (const x of bites) {
      expect(x.met - x.at).toBeGreaterThan(0.3);
      expect(x.met - x.at).toBeLessThan(0.7);
      const o = [...x.order].sort((p, q) => p - q);
      expect(o[3] - o[0]).toBeGreaterThan(0.04);
      expect(o[3] - o[0]).toBeLessThan(0.25);
    }
    expect(most).toBeGreaterThan(1.005);
  });

  it('opens slower than it shuts, every jaw at its own pace', () => {
    const b = createBiteState();
    const inp = calm();
    while (!b.on) (stepBite(b, inp, dt), (inp.time += dt));
    while (b.on) (stepBite(b, inp, dt), (inp.time += dt));
    const t0 = inp.time;
    const at = [0, 0, 0, 0];
    for (let k = 0; k < 300; k++) {
      stepBite(b, inp, dt);
      inp.time += dt;
      b.k.forEach((x, j) => !at[j] && x < 0.2 && (at[j] = inp.time - t0));
    }
    expect(Math.min(...at)).toBeGreaterThan(0.8);
    expect(Math.max(...at)).toBeLessThan(3);
    expect(Math.max(...at) - Math.min(...at)).toBeGreaterThan(0.3);
  });

  it('lets go at once when the mouth has to open, and stays open as long as it must', () => {
    const b = createBiteState();
    const inp = calm();
    while (!b.on || b.t < 1) (stepBite(b, inp, dt), (inp.time += dt));
    inp.calm = false;
    run(b, inp, 0.6);
    expect(Math.max(...b.k)).toBeLessThan(0.05);
    run(b, inp, 40);
    expect(Math.max(...b.k)).toBe(0);
  });

  it('bites soon after a roar', () => {
    const b = createBiteState();
    const inp = Object.assign(calm(), { roar: true, calm: false });
    run(b, inp, 1.4);
    expect(b.on).toBe(false);
    Object.assign(inp, { roar: false, calm: true });
    const t0 = inp.time;
    const { bites } = run(b, inp, 3);
    expect(bites.length).toBe(1);
    expect(bites[0].at - t0).toBeLessThan(1.2);
  });

  it('never shuts as it dives away, and lets go of a bite when it leaves', () => {
    const b = createBiteState();
    const inp = calm();
    while (!b.on || b.t < 1) (stepBite(b, inp, dt), (inp.time += dt));
    inp.phase = 'leaving';
    run(b, inp, 0.6);
    expect(Math.max(...b.k)).toBeLessThan(0.05);
    expect(run(b, inp, 40).bites.length).toBe(0);
    expect(Math.max(...b.k)).toBe(0);
  });

  it('stays open for seconds after a breach', () => {
    const b = createBiteState();
    const inp = Object.assign(calm(), { breachOpen: true, calm: false, phase: 'breach' });
    run(b, inp, 6);
    Object.assign(inp, { breachOpen: false });
    run(b, inp, 1);
    Object.assign(inp, { calm: true, phase: 'ridden' });
    expect(run(b, inp, BITE.FIRST[0] - 0.1).bites.length).toBe(0);
    expect(run(b, inp, 5).bites.length).toBe(1);
  });

  it('the mouth driver calls it calm only when nothing asks for an open mouth', () => {
    const base = { phase: 'ridden', sub: '', ridden: true, rear: 0, roar: false, breachOpen: false, dist: 0, facing: 0, emergence: 0.6, speed: 20, time: 0, surging: false };
    const is = (o) => {
      const m = createMouthState();
      mouthTarget(m, { ...base, ...o }, dt);
      return m.calm;
    };
    expect(is({})).toBe(true);
    expect(is({ ridden: false, phase: 'idle', dist: 60, facing: -1, speed: 0 })).toBe(true);
    expect(is({ surging: true })).toBe(false);
    expect(is({ raised: true })).toBe(false);
    expect(is({ roar: true })).toBe(false);
    expect(is({ phase: 'breach', breachOpen: true })).toBe(false);
    expect(is({ phase: 'stunned' })).toBe(false);
    expect(is({ ridden: false, phase: 'approach', sub: 'far', dist: 900 })).toBe(false);
    expect(is({ ridden: false, phase: 'approach', sub: 'pass', dist: 100 })).toBe(false);
    // Never with the head raised, ridden or not.
    for (const rear of [0.06, 0.15, 0.2, 0.5, 1]) {
      expect(is({ rear })).toBe(false);
      expect(is({ ridden: false, phase: 'circle', dist: 900, rear })).toBe(false);
      expect(is({ ridden: false, phase: 'idle', dist: 60, facing: -1, speed: 0, rear })).toBe(false);
    }
  });

  it('is the same every time, much the same at any frame rate, and open again after a load', () => {
    const at = (step) => run(createBiteState(), calm(), 60, null, step).bites.map((x) => x.at);
    expect(at(dt)).toEqual(at(dt));
    const [p, q] = [at(1 / 60), at(1 / 120)];
    expect(p.length).toBe(q.length);
    p.forEach((x, i) => expect(Math.abs(x - q[i])).toBeLessThan(0.1));
    const b = createBiteState();
    run(b, calm(), 6);
    expect(Math.max(...b.k)).toBeGreaterThan(0.5);
    resetBiteState(b);
    expect(b.k).toEqual([0, 0, 0, 0]);
    expect(b.on).toBe(false);
  });
});
