import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.setConfig({ testTimeout: 60000 });
import * as wormMesh from '../src/worm/wormMesh.js';
import { toothLayout, lipPoint, lipFrame, lipThick, gulletWall, JAWS, LIP, LOBES, LIP_ROOT_S, buildToothGeometry, buildLipGeometry, TOOTH_GRID, LIP_GRID } from '../src/worm/wormMesh.js';
import { TOOTH_SPEC } from '../src/worm/mouth/toothLayout.js';
import { toothDraw, TOOTH_LOD } from '../src/worm/mouth/mouthLod.js';
import { MOUTH, createMouthState, mouthTarget, stepMouth } from '../src/worm/mouth/mouthDriver.js';
import { MOUTH_DEAD } from '../src/worm/wormMaterial.js';
import { toothPoints, hideFrameAt } from '../src/worm/mouth/toothTwin.js';

// The mouth (docs/notes/v2-mouth.md, docs/specs/waker-worm-design.md section 2 Head): four thick
// jaws, 600 to 900 teeth (big uneven ones on the rims and clefts, short thick curved ones in spiral
// rows on the jaws and down the gullet), and a mouth driver that swings it wide on the breach, the
// arrival and near the Caller. The outline has its own tests in worm-head.test.js, the bite that
// shuts the jaws in worm-jaw-shut.test.js.

const L = toothLayout();

describe('teeth: count and shape', () => {
  it('lays 600 to 900 teeth at High; Low draws at least 85% of them with the cheap far tooth', () => {
    expect(L.count).toBeGreaterThanOrEqual(600);
    expect(L.count).toBeLessThanOrEqual(900);
    const low = buildToothGeometry('low', L).instanceCount;
    expect(low).toBeGreaterThanOrEqual(Math.ceil(0.85 * L.count));
    expect(TOOTH_GRID.low).toEqual(TOOTH_GRID.far);
    const d = toothDraw('low', 1, 30, 1, L.count);
    expect(d.count).toBeGreaterThanOrEqual(Math.ceil(0.85 * L.count));
    expect(d.tier).toBe('far');
    expect(d.fat).toBeGreaterThanOrEqual(1.15);
    // A mouth full of far teeth stays cheap: under 20k triangles in the one draw.
    const g = buildToothGeometry('far', L);
    expect((g.index.count / 3) * d.count).toBeLessThan(20000);
    expect(buildToothGeometry('high', L).instanceCount).toBe(L.count);
  });

  it('teeth are thick, never needles: spiral rows 0.4..4 m long, front teeth up to 9 m', () => {
    let rimRow = 0;
    for (let i = 0; i < L.count; i++) {
      const rb = L.S[i * 4];
      const len = L.S[i * 4 + 1];
      const broken = L.S[i * 4 + 3] >= 1;
      if (!broken) {
        const front = L.meta.zone[i] === 2;
        const out = len - L.meta.sink[i];
        expect(rb / out).toBeGreaterThanOrEqual(front ? 0.16 : 0.25);
        expect(len).toBeGreaterThanOrEqual(0.4);
        expect(out).toBeLessThanOrEqual(front ? 9 : 4);
      }
      if (!broken && L.meta.zone[i] === 0 && L.meta.ring[i] <= 1) {
        rimRow++;
        expect(len).toBeGreaterThanOrEqual(2.5);
      }
      if (!broken && L.meta.ring[i] === TOOTH_SPEC.LIP_RINGS + TOOTH_SPEC.N_BAND.length - 1) expect(len - TOOTH_SPEC.SINK).toBeLessThanOrEqual(0.5);
    }
    expect(rimRow).toBeGreaterThan(60);
  });

  it('is not a flat ring round a hole: many rings, a third of the teeth down the throat, a long generator', () => {
    const rings = new Set(L.meta.ring);
    expect(rings.size).toBeGreaterThanOrEqual(16);
    expect(L.throat / L.count).toBeGreaterThanOrEqual(0.35);
    let mMin = Infinity;
    let mMax = -Infinity;
    for (let i = 0; i < L.count; i++) {
      mMin = Math.min(mMin, L.meta.m[i]);
      mMax = Math.max(mMax, L.meta.m[i]);
    }
    expect(mMax - mMin).toBeGreaterThan(35);
  });

  it('rows run in spirals: every ring turns the same fraction of a spacing the same way', () => {
    // Ring-to-ring offset of the (unjittered) slots, modulo one spacing.
    const shift = new Map();
    for (let i = L.front; i < L.count; i++) shift.set(L.meta.ring[i], L.meta.slot[i] % 1);
    const ringsSorted = [...shift.keys()].sort((a, b) => a - b);
    const steps = [];
    for (let k = 1; k < ringsSorted.length; k++) {
      if (ringsSorted[k] !== ringsSorted[k - 1] + 1) continue;
      let d = shift.get(ringsSorted[k]) - shift.get(ringsSorted[k - 1]);
      d -= Math.floor(d);
      steps.push(d);
    }
    expect(steps.length).toBeGreaterThan(15);
    for (const d of steps) expect(Math.abs(d - TOOTH_SPEC.SIGMA)).toBeLessThan(1e-4);
  });

  it('every attribute is finite, and the base mesh is a thick oval cone at every preset', () => {
    for (const arr of [...L.C, ...L.D, L.S]) for (const x of arr) expect(Number.isFinite(x)).toBe(true);
    for (const p of Object.keys(TOOTH_GRID)) {
      const g = buildToothGeometry(/** @type {any} */ (p), L);
      for (const x of g.getAttribute('position').array) expect(Number.isFinite(x)).toBe(true);
    }
  });

  it('throat teeth stay inside the gullet, points down the throat', () => {
    for (let i = 0; i < L.count; i++) {
      if (L.meta.zone[i] !== 1) continue;
      const c = [0, 1, 2].map((j) => L.C[0][i * 3 + j]);
      const d = [0, 1, 2].map((j) => L.D[0][i * 3 + j]);
      const tip = c.map((x, j) => x + d[j] * L.S[i * 4 + 1]);
      // The gullet is no round pipe: the point must lie inside the wall as it is there.
      const s = Math.max(LIP_ROOT_S, c[2]);
      let inside = false;
      for (let k = 0; k < 96; k++) {
        const [a, b] = [gulletWall((k / 96) * 2 * Math.PI, s), gulletWall(((k + 1) / 96) * 2 * Math.PI, s)];
        if (a[1] > tip[1] !== b[1] > tip[1] && tip[0] < a[0] + ((b[0] - a[0]) * (tip[1] - a[1])) / (b[1] - a[1])) inside = !inside;
      }
      expect(inside, `tooth ${i}`).toBe(true);
      expect(tip[2]).toBeGreaterThan(c[2]);
    }
  });

  it('from rest to wide open no tooth of the spiral rows pokes out through the hide of its jaw', () => {
    for (const jaw of [0, 0.15, 0.2, 0.3, 0.45, 0.6, 0.8, 1]) {
      let worst = -Infinity;
      for (let i = 0; i < L.count; i++) {
        if (L.meta.zone[i] !== 0) continue;
        const { p, n } = hideFrameAt(L.meta.lobe[i], L.meta.a[i], L.meta.v[i], jaw);
        for (const q of toothPoints(L, i, jaw, [0, 0.25, 0.5, 0.75, 1], 8)) {
          worst = Math.max(worst, (q[0] - p[0]) * n[0] + (q[1] - p[1]) * n[1] + (q[2] - p[2]) * n[2]);
        }
      }
      expect(worst, `jaw ${jaw}`).toBeLessThan(0);
    }
  });

  it('teeth are bared in every pose, rest included: rim teeth well clear of the gum', () => {
    for (const jaw of [0, MOUTH.CRUISE, MOUTH.NEAR]) {
      let clear = 0;
      let rim = 0;
      for (let i = 0; i < L.count; i++) {
        if (L.meta.zone[i] !== 0 || L.meta.ring[i] > 2 || L.S[i * 4 + 3] >= 1) continue;
        rim++;
        const { p, n } = hideFrameAt(L.meta.lobe[i], L.meta.a[i], L.meta.v[i], jaw);
        const tip = toothPoints(L, i, jaw, [1], 1)[0];
        // Depth of the point below the hide, against the gum's own depth there.
        const deep = -((tip[0] - p[0]) * n[0] + (tip[1] - p[1]) * n[1] + (tip[2] - p[2]) * n[2]);
        if (deep > lipThick(L.meta.lobe[i], L.meta.v[i]) + 1) clear++;
      }
      expect(rim).toBeGreaterThan(80);
      expect(clear / rim, `jaw ${jaw}`).toBeGreaterThan(0.6);
    }
  });
});

describe('jaws', () => {
  it('has exactly four jaws: above, right, below and left, none quite square on', () => {
    expect(LOBES).toBe(4);
    const off = [];
    for (let li = 0; li < 4; li++) {
      const p = lipPoint(li, 0, 0.5, 2).p;
      const d = Math.atan2(p[0], p[1]) - (li * Math.PI) / 2;
      off.push(Math.atan2(Math.sin(d), Math.cos(d)));
      expect(Math.abs(off[li])).toBeLessThan(0.3);
    }
    expect(Math.max(...off) - Math.min(...off)).toBeGreaterThan(0.02);
  });

  it('swings from a parted maw to a rim over 48 m across', () => {
    // Middle of the torn rim at the jaw centres, across the mouth.
    const across = (key) => {
      const [top, right, bottom, left] = [0, 1, 2, 3].map((li) => {
        const f = lipFrame(li, 0, 1, key);
        const T = lipThick(li, 1) / 2;
        return [f.p[0] - f.n[0] * T, f.p[1] - f.n[1] * T];
      });
      return 0.5 * (Math.hypot(top[0] - bottom[0], top[1] - bottom[1]) / 0.94 + Math.hypot(right[0] - left[0], right[1] - left[1]) / 1.06);
    };
    expect(across(2)).toBeGreaterThanOrEqual(48);
    expect(across(2)).toBeLessThanOrEqual(70);
    expect(across(1)).toBeGreaterThan(across(0) + 2);
    expect(across(2)).toBeGreaterThan(across(1) + 4);
  });

  it('jaws are thick and heavy, and one piece near the hinge', () => {
    for (let li = 0; li < 4; li++) {
      expect(lipThick(li, 1)).toBeGreaterThanOrEqual(3);
      expect(lipThick(li, 0)).toBeGreaterThanOrEqual(4);
      const nb = (li + 1) % 4;
      for (const y of [0, 1.3, LIP.WEB]) {
        for (const key of [0, 1, 2]) {
          const p = lipPoint(li, 1, y / JAWS.jaws[li].len, /** @type {any} */ (key)).p;
          const q = lipPoint(nb, -1, y / JAWS.jaws[nb].len, /** @type {any} */ (key)).p;
          expect(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])).toBeLessThan(1e-6);
        }
      }
    }
  });

  it('lobes are solid: no open edge above the root in any key pose, and joined corners are welded', () => {
    for (const pr of ['low', 'high']) {
      const g = buildLipGeometry(/** @type {any} */ (pr));
      const A = g.getAttribute('aLip').array;
      const I = g.index.array;
      for (const key of ['position', 'aMid', 'aOpen']) {
        const P = g.getAttribute(key).array;
        const n = P.length / 3;
        // Merge vertices by position (mm), then count edges used by one triangle only.
        const id = new Int32Array(n);
        const seen = new Map();
        for (let i = 0; i < n; i++) {
          const k = `${Math.round(P[i * 3] * 1000)},${Math.round(P[i * 3 + 1] * 1000)},${Math.round(P[i * 3 + 2] * 1000)}`;
          if (!seen.has(k)) seen.set(k, i);
          id[i] = seen.get(k);
        }
        const E = new Map();
        for (let t = 0; t < I.length; t += 3) {
          for (let e = 0; e < 3; e++) {
            const a = id[I[t + e]];
            const b = id[I[t + ((e + 1) % 3)]];
            if (a === b) continue;
            const k = a < b ? a * n + b : b * n + a;
            E.set(k, (E.get(k) || 0) + 1);
          }
        }
        let open = 0;
        for (const [k, c] of E) {
          const a = Math.floor(k / n);
          const b = k % n;
          if (c === 1 && (A[a * 4 + 2] > 0.02 || A[b * 4 + 2] > 0.02)) open++;
        }
        expect(open, `${pr} ${key}`).toBe(0);
        // Flesh corners below the web: every one shared by the neighbouring lobe.
        const fc = [];
        for (let i = 0; i < n; i++) if (A[i * 4 + 1] === 1 && Math.abs(A[i * 4 + 3]) === 1 && A[i * 4 + 2] <= 3.0 / 24) fc.push(i);
        expect(fc.length).toBeGreaterThanOrEqual(8);
        for (const i of fc) {
          let best = Infinity;
          for (const j of fc) if (A[j * 4 + 3] !== A[i * 4 + 3]) best = Math.min(best, Math.hypot(P[i * 3] - P[j * 3], P[i * 3 + 1] - P[j * 3 + 1], P[i * 3 + 2] - P[j * 3 + 2]));
          expect(best).toBeLessThan(1e-3);
        }
      }
    }
  });

  it('the half pose is four parted jaws, not a round hole: the clefts open to over 3 m at the rim', () => {
    for (let li = 0; li < 4; li++) {
      const p = lipPoint(li, 1, 1, 1).p;
      const q = lipPoint((li + 1) % 4, -1, 1, 1).p;
      expect(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])).toBeGreaterThan(3);
    }
  });

  it('lip geometry carries the gum rows at every preset', () => {
    for (const pr of Object.keys(LIP_GRID)) {
      const g = buildLipGeometry(/** @type {any} */ (pr));
      const gum = g.getAttribute('aGum');
      expect(gum.count).toBe(g.getAttribute('position').count);
      let max = -Infinity;
      for (const x of gum.array) {
        expect(Number.isFinite(x)).toBe(true);
        max = Math.max(max, x);
      }
      expect(max).toBeGreaterThan(TOOTH_SPEC.LIP_RINGS - 2);
    }
  });
});

describe('teeth level of detail', () => {
  const n = L.count;
  it('from behind draws the front teeth only, fewer with distance, never more than the layout', () => {
    for (const p of ['low', 'medium', 'high']) {
      // At rest a share of the inner teeth, rising without a step to all of them as it opens.
      let last = 0;
      for (let open = 0; open <= 0.5; open += 0.01) {
        const c = toothDraw(/** @type {any} */ (p), open, 30, 1, n, 'near', L.front).count;
        expect(c).toBeGreaterThanOrEqual(last);
        if (open > 0) expect(c - last).toBeLessThan(0.05 * n);
        last = c;
      }
      expect(last).toBe(toothDraw(/** @type {any} */ (p), 1, 30, 1, n, 'near', L.front).count);
    }
    expect(toothDraw('low', 0, 30, 1, n, 'near', L.front).count).toBeLessThan(0.2 * n);
    expect(toothDraw('high', 1, 30, -0.9, n, 'near', L.front).count).toBe(L.front);
    expect(toothDraw('high', 1, 2000, 1, n).count).toBe(0);
    let prev = Infinity;
    for (const d of [30, 200, 400, 900]) {
      const c = toothDraw('high', 1, d, 1, n).count;
      expect(c).toBeLessThanOrEqual(prev);
      expect(c).toBeLessThanOrEqual(n);
      expect(c).toBeGreaterThan(0);
      prev = c;
    }
    expect(toothDraw('high', 1, 30, 1, n).tier).toBe('near');
    expect(toothDraw('high', 1, 200, 1, n).tier).toBe('far');
    expect(toothDraw('high', 1, 900, 1, n).fat).toBeCloseTo(TOOTH_LOD.KNOTS[TOOTH_LOD.KNOTS.length - 1][2], 6);
    for (const p of ['low', 'medium', 'high', 'ultra']) expect(toothDraw(/** @type {any} */ (p), 1, 30, 1, n).count).toBeLessThanOrEqual(n);
  });

  it('count and fat change smoothly with distance: no step over 2% between metres', () => {
    for (const p of ['low', 'medium', 'high']) {
      let prev = null;
      for (let d = 20; d <= TOOTH_LOD.CULL - 1; d += 1) {
        const r = toothDraw(/** @type {any} */ (p), 1, d, 1, n);
        if (prev) {
          expect(Math.abs(r.count - prev.count), `${p} count at ${d} m`).toBeLessThanOrEqual(Math.ceil(0.02 * n));
          expect(Math.abs(r.fat - prev.fat), `${p} fat at ${d} m`).toBeLessThanOrEqual(0.02);
        }
        prev = { count: r.count, fat: r.fat };
      }
    }
    // Beyond 150 m the far tooth is drawn fatter (at least 1.2) so it never reads as a needle.
    for (const d of [160, 250, 400, 800]) expect(toothDraw('high', 1, d, 1, n).fat).toBeGreaterThanOrEqual(1.2);
  });

  it('the near/far tooth swap has hysteresis: no flicker on the 150 m line', () => {
    const N = TOOTH_LOD.NEAR;
    expect(toothDraw('high', 1, N + 3, 1, n, 'near').tier).toBe('near');
    expect(toothDraw('high', 1, N - 3, 1, n, 'far').tier).toBe('far');
    expect(toothDraw('high', 1, N * 1.1, 1, n, 'near').tier).toBe('far');
    expect(toothDraw('high', 1, N * 0.9, 1, n, 'far').tier).toBe('near');
    // Walking a camera back and forth by 2 m across the line swaps at most once.
    let tier = /** @type {any} */ ('none');
    let swaps = 0;
    for (let k = 0; k < 200; k++) {
      const d = N - 1 + 2 * (k % 2);
      const r = toothDraw('high', 1, d, 1, n, tier);
      if (tier !== 'none' && r.tier !== tier) swaps++;
      tier = r.tier;
    }
    expect(swaps).toBeLessThanOrEqual(1);
  });

  it('inner teeth thin out one by one as the camera goes round behind the head, not all at once', () => {
    expect(TOOTH_LOD.BEHIND[0]).toBeLessThanOrEqual(-0.45);
    for (const p of ['low', 'medium', 'high', 'ultra']) {
      const at = (f) => toothDraw(/** @type {any} */ (p), 1, 40, f, n, 'near', L.front).count;
      expect(at(-0.3)).toBe(at(1));
      expect(at(-0.86)).toBe(L.front);
      for (let f = -1; f < 1; f += 0.01) {
        expect(at(f + 0.01)).toBeGreaterThanOrEqual(at(f));
        expect(at(f + 0.01) - at(f)).toBeLessThan(0.04 * n);
      }
    }
  });
});

describe('mouth driver', () => {
  const base = () => ({ phase: 'approach', sub: 'far', ridden: false, rear: 0, roar: false, breachOpen: false, dist: 2000, facing: 0, emergence: 0.12, speed: 20, time: 0 });
  const run = (m, inp, secs, each) => {
    const dt = 1 / 60;
    let peak = 0;
    for (let k = 0; k < Math.round(secs / dt); k++) {
      inp.time += dt;
      if (each) each(inp, k * dt);
      const v = stepMouth(m, mouthTarget(m, inp, dt), dt);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
      peak = Math.max(peak, v);
    }
    return peak;
  };

  it('cruises parted, a little above the rest pose, breathing', () => {
    const m = createMouthState();
    const inp = base();
    for (const ridden of [false, true]) {
      inp.phase = ridden ? 'ridden' : 'approach';
      inp.ridden = ridden;
      expect(run(m, inp, 10)).toBeLessThan(0.2);
      expect(m.value).toBeGreaterThan(MOUTH_DEAD);
    }
  });

  it('breach: wide open within 0.8 s, back near rest 1.2 s after the launch window ends', () => {
    const m = createMouthState();
    const inp = { ...base(), phase: 'breach', ridden: true, breachOpen: true };
    run(m, inp, 0.8);
    expect(m.value).toBeGreaterThanOrEqual(0.95);
    run(m, inp, 1.5);
    inp.breachOpen = false;
    inp.phase = 'ridden';
    run(m, inp, 1.2);
    expect(m.value).toBeLessThan(0.25);
  });

  it('called arrival with the rear opens wide; a ridden roar peaks at 0.69', () => {
    const m = createMouthState();
    const inp = { ...base(), sub: 'pass', dist: 150, emergence: 0.5, rear: 0.8, roar: true };
    run(m, inp, 1.5);
    expect(m.value).toBeGreaterThanOrEqual(0.95);
    const r = createMouthState();
    const ri = { ...base(), phase: 'ridden', ridden: true, roar: true };
    const peak = run(r, ri, 1.4);
    expect(peak).toBeGreaterThan(0.6);
    expect(peak).toBeLessThanOrEqual(MOUTH.ROAR_RIDDEN + 1e-9);
  });

  it('opens as it passes the Caller and toward a Caller it surfaces near', () => {
    const m = createMouthState();
    const inp = { ...base(), sub: 'pass', dist: 200, emergence: 0.5 };
    expect(run(m, inp, 2)).toBeGreaterThan(0.3);
    const n = createMouthState();
    const ni = { ...base(), phase: 'circle', sub: '', dist: 300, facing: 0.9, emergence: 0.5 };
    run(n, ni, 2);
    ni.dist = 100;
    expect(run(n, ni, 2)).toBeGreaterThanOrEqual(0.5);
    // Then swings back to rest and keeps its cooldown.
    run(n, ni, 6);
    expect(n.value).toBeLessThan(0.2);
  });

  it('gapes now and then at rest', () => {
    const m = createMouthState();
    const inp = { ...base(), phase: 'idle', sub: '', dist: 300, speed: 0, emergence: 0.5 };
    expect(run(m, inp, 45)).toBeGreaterThan(0.45);
  });

  it('never overshoots the target', () => {
    const m = createMouthState();
    let over = 0;
    for (let k = 0; k < 600; k++) {
      const target = k % 120 < 40 ? 1 : MOUTH.CRUISE;
      const before = m.value;
      const v = stepMouth(m, target, 1 / 30);
      if ((before <= target && v > target + 1e-9) || (before >= target && v < target - 1e-9)) over++;
    }
    expect(over).toBe(0);
  });
});

describe('design guard (mouth)', () => {
  it('four lobes; no beak, tongue, plate, fin, sail-shaped, horn or crest parts; banned words absent', () => {
    expect(LOBES).toBe(4);
    // PLATE_RINGS is the legacy name of the ring layout (the plates are long gone).
    for (const k of Object.keys(wormMesh).filter((x) => x !== 'PLATE_RINGS')) expect(/beak|tongue|tentacle|plate|fin(?!d)|horn|crest|petal/i.test(k)).toBe(false);
    const dir = path.resolve(__dirname, '../src/worm');
    const files = [];
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (p.endsWith('.js')) files.push(p);
      }
    };
    walk(dir);
    const banned = [['thu', 'mper'].join(''), ['maker', ' hook'].join('')];
    for (const f of files) {
      const s = fs.readFileSync(f, 'utf8').toLowerCase();
      for (const w of banned) expect(s.includes(w), `${w} in ${f}`).toBe(false);
    }
  });
});
