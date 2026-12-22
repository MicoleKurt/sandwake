import { describe, it, expect } from 'vitest';
import { bodyRadius, BODY, WORM } from '../src/worm/wormSim.js';
import { restRadius, buildLipGeometry, toothLayout, ringLayout, lipPoint, lipThick, lipFrame, toothAxis, lipRelief, JAWS, LIP, LIP_ROOT_S } from '../src/worm/wormMesh.js';
import { MOUTH_DEAD, GAPE } from '../src/worm/wormMaterial.js';
import { buildBodyGeometry, DEFAULT_RINGS, RADIAL, LIP_GRID } from '../src/worm/wormMesh.js';
import { toothDraw, TOOTH_LOD } from '../src/worm/mouth/mouthLod.js';
import { MOUTH } from '../src/worm/mouth/mouthDriver.js';
import { jawT, lag, toothPoints } from '../src/worm/mouth/toothTwin.js';

// The outline of the Waker's head (docs/specs/waker-worm-design.md section 2, Head; the reasons
// are in src/worm/mouth/jawShape.js). The old head, a taper to a smooth closed dome behind a
// collar groove, read as something obscene in silhouette. Every test here stands against one of
// the shapes that made it so, for the parted poses. The jaws can bite shut, but only into the blunt
// toothed trap of src/worm/mouth/jawShut.js, which has its own tests in worm-jaw-shut.test.js.

const L = toothLayout();
const G = buildLipGeometry('high');
const REST = MOUTH_DEAD;
const POSES = [REST, 0.15, 0.35, 0.55, 0.8, 1];

/** Every jaw vertex at a mouth-open amount, spine space (x across, y up, s behind the snout). */
function jawPoints(jaw) {
  const t = jawT(jaw);
  const [A, B, C] = ['position', 'aMid', 'aOpen'].map((k) => G.getAttribute(k).array);
  const out = [];
  for (let i = 0; i < A.length; i += 3) out.push(lag([A[i], A[i + 1], A[i + 2]], [B[i], B[i + 1], B[i + 2]], [C[i], C[i + 1], C[i + 2]], t));
  return out;
}

/** Front edge of the outline seen along one axis: metres ahead of the root per 1 m column. */
function frontEdge(points, axis, half = 40) {
  const e = new Array(2 * half).fill(-Infinity);
  const I = G.index.array;
  const n = 5;
  for (let t = 0; t < I.length; t += 3) {
    const [a, b, c] = [points[I[t]], points[I[t + 1]], points[I[t + 2]]];
    for (let i = 0; i <= n; i++) {
      for (let j = 0; j <= n - i; j++) {
        const [u, v] = [i / n, j / n];
        const at = (k) => a[k] + (b[k] - a[k]) * u + (c[k] - a[k]) * v;
        const x = Math.floor(at(axis) + half);
        if (x >= 0 && x < e.length) e[x] = Math.max(e[x], LIP_ROOT_S - at(2));
      }
    }
  }
  return e.filter((x) => x > -Infinity);
}

/** Peaks of a profile that stand at least `drop` metres above the dips between them. */
function peaks(e, drop) {
  let n = 0;
  let hi = -Infinity;
  let lo = Infinity;
  let rising = true;
  for (const x of e) {
    if (rising) {
      hi = Math.max(hi, x);
      if (x < hi - drop) {
        n++;
        rising = false;
        lo = x;
      }
    } else {
      lo = Math.min(lo, x);
      if (x > lo + drop) {
        rising = true;
        hi = x;
      }
    }
  }
  return n + (rising ? 1 : 0);
}

describe('the head is no taper, no dome and no cap', () => {
  it('is as wide as the trunk all the way to the jaws', () => {
    for (let s = 0; s <= WORM.SADDLE_S; s += 0.5) expect(bodyRadius(s)).toBeGreaterThanOrEqual(WORM.R_TRUNK - 1e-6);
    expect(BODY.R_TIP).toBeLessThanOrEqual(21);
  });

  it('has no collar: the groove at the jaw root is shallower than any groove behind it', () => {
    const g = ringLayout().grooves;
    const depth = (q) => q.b + q.d;
    expect(depth(g[0])).toBeLessThan(0.3);
    for (let i = 1; i < 12; i++) expect(depth(g[i])).toBeGreaterThan(depth(g[0]));
    // Nor a step up in front of it: the jaws leave the root within the relief of the hide.
    for (let li = 0; li < 4; li++) for (const a of [-0.9, -0.4, 0, 0.4, 0.9]) expect(Math.abs(lipRelief(li, a, 2))).toBeLessThan(1);
  });

  it('reaches forward blunt: the jaws never curl in to a point', () => {
    const P = jawPoints(REST);
    const rim = P.filter((p) => LIP_ROOT_S - p[2] > 12);
    expect(rim.length).toBeGreaterThan(200);
    // Nothing of the front lies near the axis.
    for (const p of rim) expect(Math.hypot(p[0], p[1])).toBeGreaterThan(9);
  });
});

describe('a parted maw at rest', () => {
  it('leaves at least 12 m clear between opposite jaws in every pose', () => {
    for (const key of [0, 1, 2]) {
      for (const [p, q] of [[0, 2], [1, 3]]) {
        let best = Infinity;
        const gum = (li) => {
          const out = [];
          for (let a = -1; a <= 1.001; a += 0.25) {
            for (let v = 0.2; v <= 1.001; v += 0.1) {
              const f = lipFrame(li, Math.min(1, a), Math.min(1, v), /** @type {any} */ (key));
              const T = lipThick(li, Math.min(1, v));
              out.push(f.p.map((x, j) => x - f.n[j] * T));
            }
          }
          return out;
        };
        const B = gum(q);
        for (const x of gum(p)) for (const y of B) best = Math.min(best, Math.hypot(x[0] - y[0], x[1] - y[1]));
        expect(best, `jaws ${p} and ${q}, pose ${key}`).toBeGreaterThan(12);
      }
    }
  });

  it('splits the jaws by clefts 12 m deep or more that stay open from rest to wide open', () => {
    for (let li = 0; li < 4; li++) {
      const nb = (li + 1) % 4;
      const reach = Math.min(JAWS.length(li, 1), JAWS.length(nb, -1));
      expect(reach - LIP.WEB, `cleft ${li}`).toBeGreaterThanOrEqual(12);
      expect(Math.max(JAWS.jaws[li].len, JAWS.jaws[nb].len) - LIP.WEB).toBeGreaterThanOrEqual(12);
      let last = 0;
      for (const jaw of POSES) {
        const t = jawT(jaw);
        const at = (j, a, y) => lag(...[0, 1, 2].map((k) => lipPoint(j, a, y / JAWS.jaws[j].len, /** @type {any} */ (k)).p), t);
        for (const y of [6, 9, 12]) {
          const p = at(li, 1, y);
          const q = at(nb, -1, y);
          expect(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]), `cleft ${li}, ${y} m out, jaw ${jaw}`).toBeGreaterThan(2);
        }
        const p = at(li, 1, 12);
        const q = at(nb, -1, 12);
        const w = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
        // Opening only ever widens them, a little at a time: no snap, no crossing.
        expect(w).toBeGreaterThan(last - 0.05);
        last = w;
      }
      expect(last).toBeGreaterThan(8);
    }
  });

  it('is uneven: four lengths, the upper jaw longest, the lower next to it, no two clefts alike', () => {
    const len = JAWS.jaws.map((j) => j.len);
    expect(len[0]).toBe(Math.max(...len));
    expect(len[2]).toBeGreaterThan(Math.max(len[1], len[3]));
    const s = [...len].sort((a, b) => a - b);
    for (let i = 1; i < 4; i++) expect(s[i] - s[i - 1]).toBeGreaterThan(0.9);
    const w = JAWS.jaws.map((j) => j.w);
    expect(Math.max(...w) - Math.min(...w)).toBeGreaterThan(0.1);
  });

  it('moves without a jump: under 0.5 m per hundredth of the opening', () => {
    let prev = jawPoints(0);
    for (let jaw = 0.01; jaw <= 1.0001; jaw += 0.01) {
      const now = jawPoints(Math.min(1, jaw));
      let worst = 0;
      for (let i = 0; i < now.length; i += 7) worst = Math.max(worst, Math.hypot(now[i][0] - prev[i][0], now[i][1] - prev[i][1], now[i][2] - prev[i][2]));
      expect(worst, `jaw ${jaw.toFixed(2)}`).toBeLessThan(0.5);
      prev = now;
    }
  });

  it('rest is a parted mouth in the driver too: only a bite (jawBite.js) shuts it', () => {
    expect(GAPE.K[0]).toBe(1);
    expect(MOUTH.CRUISE).toBeGreaterThan(MOUTH_DEAD);
    const a = jawPoints(0);
    const b = jawPoints(MOUTH_DEAD);
    for (let i = 0; i < a.length; i += 50) for (let j = 0; j < 3; j++) expect(a[i][j]).toBeCloseTo(b[i][j], 6);
  });
});

describe('the outline alone reads as jaws', () => {
  for (const jaw of POSES) {
    it(`from above and from the side the front is broken by deep gaps (jaw ${jaw})`, () => {
      const P = jawPoints(jaw);
      // From above: the split upper jaw and a side jaw on either hand. From the side: jaw over jaw.
      const f = (k) => frontEdge(P, k).map((x) => Math.round(x)).join(' ');
      expect(peaks(frontEdge(P, 0), 3), f(0)).toBeGreaterThanOrEqual(3);
      expect(peaks(frontEdge(P, 1), 3), f(1)).toBeGreaterThanOrEqual(3);
    });
  }

  it('from the front it is wider than tall', () => {
    const P = jawPoints(0.15);
    const span = (k) => Math.max(...P.map((p) => p[k])) - Math.min(...P.map((p) => p[k]));
    expect(span(0)).toBeGreaterThan(span(1));
  });

  it('from the saddle, body straight, teeth and open sky break the outline of the hide', () => {
    // The ride camera of player/rideFraming.js at 900 lines: 92 m behind the snout, 26 m up and
    // 4.5 m aside. A straight trunk hides the maw itself, so the torn rim and its teeth have to
    // carry the picture: this view once read as a shaft with two round lobes at its end.
    const [EX, EY, ES, F] = [4.5, 26, 92, 749];
    const see = (p) => [800 + (F * (p[0] - EX)) / (ES - p[2]), 330 - (F * (p[1] - EY)) / (ES - p[2])];
    const W = 1600;
    const H = 900;
    const hide = new Uint8Array(W * H);
    const fill = (a, b, c) => {
      const D = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
      if (Math.abs(D) < 1e-9) return;
      const y1 = Math.min(H - 1, Math.floor(Math.max(a[1], b[1], c[1])));
      const x1 = Math.min(W - 1, Math.floor(Math.max(a[0], b[0], c[0])));
      for (let y = Math.max(0, Math.ceil(Math.min(a[1], b[1], c[1]))); y <= y1; y++) {
        for (let x = Math.max(0, Math.ceil(Math.min(a[0], b[0], c[0]))); x <= x1; x++) {
          const u = ((x - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (y - a[1])) / D;
          const v = ((b[0] - a[0]) * (y - a[1]) - (x - a[0]) * (b[1] - a[1])) / D;
          if (u >= -1e-6 && v >= -1e-6 && u + v <= 1 + 1e-6) hide[y * W + x] = 1;
        }
      }
    };
    const P = jawPoints(0.15).map(see);
    const I = G.index.array;
    for (let t = 0; t < I.length; t += 3) fill(P[I[t]], P[I[t + 1]], P[I[t + 2]]);
    const ring = (s) => Array.from({ length: 49 }, (_, k) => {
      const [t, r] = [(k / 48) * 2 * Math.PI, bodyRadius(s)];
      return see([1.06 * r * Math.sin(t), 0.94 * r * Math.cos(t), s]);
    });
    for (let s = 4; s < 84; s += 4) {
      const [A, B] = [ring(s), ring(s + 4)];
      for (let k = 0; k < 48; k++) {
        fill(A[k], A[k + 1], B[k]);
        fill(B[k], A[k + 1], B[k + 1]);
      }
    }
    // Teeth whose points stand 6 pixels or more clear of any hide, on the left, above and right.
    const clear = ([x, y]) => {
      for (let j = -6; j <= 6; j += 3) for (let i = -6; i <= 6; i += 3) if (hide[Math.round(y + j) * W + Math.round(x + i)]) return false;
      return true;
    };
    const side = [0, 0, 0];
    for (let i = 0; i < L.front; i++) {
      if (L.S[i * 4 + 3] >= 1) continue;
      const q = see(toothPoints(L, i, 0.15, [0.99], 8)[0]);
      if (clear(q)) side[L.meta.lobe[i] === 0 ? 1 : q[0] < 800 ? 0 : 2]++;
    }
    expect(side[1], side.join(' ')).toBeGreaterThanOrEqual(4);
    expect(side[0], side.join(' ')).toBeGreaterThanOrEqual(3);
    expect(side[2], side.join(' ')).toBeGreaterThanOrEqual(3);
    // The split of the upper jaw: a notch of open sky 30 pixels deep or more between its tips.
    const top = [];
    for (let x = 600; x < 1000; x++) {
      let y = 0;
      while (y < H && !hide[y * W + x]) y++;
      top.push(-y);
    }
    expect(peaks(top, 30)).toBeGreaterThanOrEqual(2);
  });

  it('from the rider camera a jaw breaks the outline of the trunk on either side', () => {
    // Camera over the back, 92 m behind the snout and 25 m over the spine; image plane at 1.
    const see = (x, y, s) => [x / (92 - s), (y - 25) / (92 - s)];
    const row = (v) => Math.round(v * 100);
    const edge = new Map();
    for (let s = 4; s < 86; s += 0.5) {
      for (let a = 0; a < 360; a++) {
        const r = bodyRadius(s) + 0.4;
        const [u, v] = see(1.06 * r * Math.sin((a * Math.PI) / 180), 0.94 * r * Math.cos((a * Math.PI) / 180), s);
        edge.set(row(v), Math.max(edge.get(row(v)) ?? 0, Math.abs(u)));
      }
    }
    const out = [0, 0];
    for (const p of jawPoints(0.15)) {
      const [u, v] = see(p[0], p[1], p[2]);
      if (!edge.has(row(v)) || p[1] > 12) continue; // the side jaws, not the upper one
      const k = u > 0 ? 1 : 0;
      out[k] = Math.max(out[k], Math.abs(u) - edge.get(row(v)));
    }
    // About 1 and 1.5 degrees: 15 and 22 pixels on a 900 line screen.
    expect(Math.max(...out)).toBeGreaterThan(0.026);
    expect(Math.min(...out)).toBeGreaterThan(0.017);
  });
});

describe('the big front teeth', () => {
  it('are drawn at rest, at cruise and open, from every side, on every preset, out to 1 km', () => {
    expect(L.front).toBeGreaterThanOrEqual(60);
    for (let i = 0; i < L.count; i++) expect(L.meta.zone[i] === 2).toBe(i < L.front);
    for (const p of ['low', 'medium', 'high', 'ultra']) {
      for (const open of [0, 0.15, 1]) {
        for (const facing of [-1, -0.4, 0, 1]) {
          for (const d of [10, 60, 300, 1000]) {
            const r = toothDraw(/** @type {any} */ (p), open, d, facing, L.count, 'none', L.front);
            expect(r.count).toBeGreaterThanOrEqual(L.front);
            expect(r.count).toBeLessThanOrEqual(L.count);
          }
        }
      }
    }
    expect(TOOTH_LOD.CULL).toBeGreaterThan(1000);
  });

  it('are uneven, never a regular ring: size and spacing wander, some are snapped or gone', () => {
    const len = [];
    let broken = 0;
    for (let i = 0; i < L.front; i++) {
      if (L.S[i * 4 + 3] >= 1) broken++;
      else len.push(L.S[i * 4 + 1]);
    }
    expect(broken).toBeGreaterThan(4);
    const mean = len.reduce((x, y) => x + y, 0) / len.length;
    expect(Math.sqrt(len.reduce((x, y) => x + (y - mean) ** 2, 0) / len.length) / mean).toBeGreaterThan(0.18);
    expect(Math.max(...len)).toBeGreaterThan(5);
    for (let li = 0; li < 4; li++) {
      const a = [];
      for (let i = 0; i < L.front; i++) if (L.meta.lobe[i] === li && L.meta.v[i] === 1) a.push(L.meta.a[i]);
      expect(a.length).toBeGreaterThan(3);
      a.sort((x, y) => x - y);
      const gap = a.slice(1).map((x, k) => x - a[k]);
      expect(Math.max(...gap) / Math.min(...gap)).toBeGreaterThan(1.4);
    }
  });

  it('carry on the line of their jaw: none lies back along the hide, none stands on it like a horn', () => {
    for (let i = 0; i < L.front; i++) {
      if (L.meta.v[i] !== 1) continue;
      const d = [0, 1, 2].map((k) => L.D[0][i * 3 + k]);
      expect(-d[2], `tooth ${i}`).toBeGreaterThan(0.45);
      // Out of the hide, across it: at most 37 degrees off the skin.
      const f = lipFrame(L.meta.lobe[i], L.meta.a[i], 1, 0);
      const up = d[0] * f.n[0] + d[1] * f.n[1] + d[2] * f.n[2];
      expect(up, `tooth ${i} on jaw ${L.meta.lobe[i]}`).toBeLessThan(0.6);
    }
  });

  it('no crest along the upper jaw, nothing hanging off the lower one', () => {
    // The whole curve, foot to point: the direction at the root says little about a curved tooth.
    ['rest', 'half', 'open'].forEach((name, k) => {
      for (let i = 0; i < L.front; i++) {
        const li = L.meta.lobe[i];
        if (li % 2 || L.meta.v[i] !== 1) continue;
        const [C, D] = [L.C[k], L.D[k]].map((B) => [0, 1, 2].map((j) => B[i * 3 + j]));
        const len = L.S[i * 4 + 1];
        const [o, p] = toothAxis(C, D, len, [L.meta.sink[i] / len, 1]);
        const t = [0, 1, 2].map((j) => p[j] - o[j]);
        const n = lipFrame(li, L.meta.a[i], 1, /** @type {0|1|2} */ (k)).n;
        const up = (t[0] * n[0] + t[1] * n[1] + t[2] * n[2]) / Math.hypot(t[0], t[1], t[2]);
        expect(up, `tooth ${i}, ${name}`).toBeLessThan(li ? 0 : 0.45);
      }
    });
  });

  it('none runs through a jaw and out of its hide, at rest or open', () => {
    const I = G.index.array;
    const lip = G.getAttribute('aLip').array;
    const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const bad = [];
    for (const jaw of [0.1, 0.35, 0.6, 1]) {
      const P = jawPoints(jaw);
      const hide = [];
      for (let f = 0; f < I.length; f += 3) {
        if (lip[I[f] * 4 + 1] + lip[I[f + 1] * 4 + 1] + lip[I[f + 2] * 4 + 1] < 1.3) hide.push([P[I[f]], sub(P[I[f + 1]], P[I[f]]), sub(P[I[f + 2]], P[I[f]])]);
      }
      for (let i = 0; i < L.front; i++) {
        if (L.S[i * 4 + 3] >= 1) continue;
        // From just outside the flesh to the point.
        const y0 = (L.meta.sink[i] + 0.75 * L.S[i * 4]) / L.S[i * 4 + 1];
        const axis = [0, 0.25, 0.5, 0.75, 0.99].map((x) => {
          const y = y0 + (1 - y0) * x;
          const q = toothPoints(L, i, jaw, [y], 8);
          return [0, 1, 2].map((k) => q.reduce((s, p) => s + p[k], 0) / q.length);
        });
        for (let k = 1; k < axis.length; k++) {
          const o = axis[k - 1];
          const d = sub(axis[k], o);
          for (const [a, u, v] of hide) {
            if (Math.abs(a[0] - o[0]) > 6 || Math.abs(a[1] - o[1]) > 6 || Math.abs(a[2] - o[2]) > 6) continue;
            if (dot(d, cross(u, v)) <= 0) continue;
            const h = cross(d, v);
            const D = dot(u, h);
            const s = sub(o, a);
            const p = dot(s, h) / D;
            const q = cross(s, u);
            const w = dot(d, q) / D;
            const r = dot(v, q) / D;
            if (p >= 0 && w >= 0 && p + w <= 1 && r >= 0 && r <= 1) bad.push(`tooth ${i} at ${jaw}`);
          }
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it('stand in the flesh of their jaw, on every preset and in every pose: none hangs in the air', () => {
    const bad = [];
    for (const p of ['low', 'medium', 'high']) {
      const g = buildLipGeometry(/** @type {any} */ (p));
      const I = g.index.array;
      const J = g.userData.jaws;
      ['position', 'aMid', 'aOpen'].forEach((k, key) => {
        const P = g.getAttribute(k).array;
        for (let i = 0; i < L.front; i++) {
          const q = [0, 1, 2].map((j) => L.C[key][i * 3 + j]);
          // Winding number of the jaw's surface round the middle of the foot: near 1 inside it.
          let sum = 0;
          for (let t = J[L.meta.lobe[i]]; t < J[L.meta.lobe[i] + 1]; t += 3) {
            const [a, b, c] = [0, 1, 2].map((m) => [0, 1, 2].map((j) => P[I[t + m] * 3 + j] - q[j]));
            const [la, lb, lc] = [a, b, c].map((x) => Math.hypot(x[0], x[1], x[2]));
            const dot = (x, y) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
            const det = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
            sum += 2 * Math.atan2(det, la * lb * lc + dot(a, b) * lc + dot(b, c) * la + dot(c, a) * lb);
          }
          if (Math.abs(sum) / (4 * Math.PI) < 0.5) bad.push(`tooth ${i}, ${p} ${k}`);
        }
      });
    }
    expect(bad).toEqual([]);
  });

  it('are pointed, not rounded pegs', () => {
    const i = Array.from({ length: L.front }, (_, k) => k).find((k) => L.S[k * 4 + 3] < 1);
    const width = (y) => {
      const p = toothPoints(L, i, REST, [y], 8);
      return Math.hypot(p[0][0] - p[4][0], p[0][1] - p[4][1], p[0][2] - p[4][2]);
    };
    expect(width(0.9) / width(0.2)).toBeLessThan(0.3);
    expect(width(0.75) / width(0.2)).toBeLessThan(0.55);
  });
});

describe('reach', () => {
  it('the jaws stay within the rest radius plus their flare, so collision and the bow wave still fit', () => {
    let ahead = 0;
    let r = 0;
    for (const p of jawPoints(0.15)) {
      ahead = Math.max(ahead, LIP_ROOT_S - p[2]);
      r = Math.max(r, Math.hypot(p[0] / 1.06, p[1] / 0.94));
    }
    expect(ahead).toBeLessThan(28);
    // The side jaws swing out 14 m past the trunk. The sim's distance to rock and bone holds the
    // trunk (AI.COLLIDE), so a jaw tip may brush a cliff the flank clears.
    expect(r).toBeLessThan(restRadius(0) + 14);
  });
});

describe('the joint between the jaws and the body', () => {
  // The body tube and the jaws have different corners round the neck, so their edges leave a crack.
  // A skirt of the jaws runs on back under the tube: whoever looks through the crack sees hide.
  const M = { near: RADIAL.near, mid: RADIAL.mid, far: RADIAL.far };
  /** Radius of a closed ring of corners in direction t (the polygon, not the curve). */
  const polar = (ring, t) => {
    for (let i = 0; i < ring.length; i++) {
      const [a, b] = [ring[i], ring[(i + 1) % ring.length]];
      const [dx, dy] = [Math.sin(t), Math.cos(t)];
      const [ex, ey] = [b[0] - a[0], b[1] - a[1]];
      const D = dx * ey - dy * ex;
      if (Math.abs(D) < 1e-12) continue;
      const r = (a[0] * ey - a[1] * ex) / D;
      const k = (a[0] * dy - a[1] * dx) / D;
      if (r > 0 && k >= -1e-9 && k <= 1 + 1e-9) return r;
    }
    return NaN;
  };
  const byAngle = (r) => r.sort((a, b) => Math.atan2(a[0], a[1]) - Math.atan2(b[0], b[1]));

  it('the skirt lies under the end of the body for every preset and body tier', () => {
    for (const p of Object.keys(LIP_GRID)) {
      const g = buildLipGeometry(/** @type {any} */ (p));
      const lip = g.getAttribute('aLip').array;
      const back = LIP_ROOT_S + LIP.SKIRT[0];
      for (const key of ['position', 'aMid', 'aOpen']) {
        const A = g.getAttribute(key).array;
        const at = (s) => {
          const out = [];
          for (let i = 0; i < A.length; i += 3) if (lip[(i / 3) * 4 + 1] === 0 && Math.abs(A[i + 2] - s) < 0.05) out.push([A[i], A[i + 1]]);
          return byAngle(out);
        };
        const skirt = at(back);
        expect(skirt.length, `${p} ${key}`).toBeGreaterThan(16);
        const gape = GAPE.K[['position', 'aMid', 'aOpen'].indexOf(key)];
        for (const [tier, N] of Object.entries(M)) {
          const T = buildBodyGeometry(DEFAULT_RINGS, 0, 1, /** @type {any} */ (tier), N[p], { cap: false }).getAttribute('position').array;
          let s0 = Infinity;
          for (let i = 2; i < T.length; i += 3) s0 = Math.min(s0, T[i]);
          expect(s0).toBeLessThan(LIP_ROOT_S + 0.3);
          // The body at the end of the skirt, coarsest corners, gaped with the jaws.
          const ring = byAngle(Array.from({ length: N[p] }, (_, k) => {
            const t = (k / N[p]) * 2 * Math.PI;
            const r = (restRadius(back) - 0.35) * gape * 0.995;
            return [Math.sin(t) * r * 1.06, Math.cos(t) * r * 0.94];
          }));
          for (let k = 0; k < 180; k++) {
            const t = -Math.PI + ((k + 0.5) / 180) * 2 * Math.PI;
            const gap = polar(ring, t) - polar(skirt, t);
            expect(gap, `${p} ${key} ${tier} at ${t.toFixed(2)}`).toBeGreaterThan(0.1);
            expect(gap).toBeLessThan(2.5);
          }
        }
      }
    }
  });
});

describe('front teeth keep out of each other', () => {
  it('no two front teeth run through one another at rest, half or wide open', () => {
    const bad = [];
    const live = Array.from({ length: L.front }, (_, i) => i).filter((i) => L.S[i * 4 + 3] < 1);
    for (const jaw of [MOUTH_DEAD, 0.55, 1]) {
      // Axis points with their radius, from just above the gum to the point.
      const T = live.map((i) => [0.1, 0.3, 0.5, 0.7, 0.95].map((x) => {
        const y0 = L.meta.sink[i] / L.S[i * 4 + 1];
        const y = y0 + (1 - y0) * x;
        const q = toothPoints(L, i, jaw, [y], 8);
        const c = [0, 1, 2].map((k) => q.reduce((s, p) => s + p[k], 0) / 8);
        return [...c, Math.min(...q.map((p) => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2])))];
      }));
      for (let i = 0; i < T.length; i++) {
        for (let j = i + 1; j < T.length; j++) {
          if (T[i].some((p) => T[j].some((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 0.8 * (p[3] + q[3])))) bad.push(`${live[i]} and ${live[j]} at ${jaw}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });
});
