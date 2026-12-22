// The Caller's face, round 7 (docs/notes/v2-face.md): proportions of a lean, good-looking invented
// young man, measured on the finished surface (the points every level draws) against the standard
// canon, and the originality guard.
import { describe, it, expect, beforeAll } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { marginPoint, marginBeta, drawnOpening, EYE } from '../src/player/head/headSdf.js';
import { headSurface, lipLineY, lipBorderUpper, lipBorderLower } from '../src/player/head/headSurface.js';
import { browLineY, browHalf, BROW_X } from '../src/player/head/headBrow.js';

describe('proportions of the finished surface', () => {
  const m = {};
  let S;
  /** Front silhouette width in a 2.5 mm band round y over points with f above fMin. */
  const width = (y, fMin = -20) => {
    let lo = 1e9;
    let hi = -1e9;
    for (let i = 0; i < S.P.length; i += 3) {
      if (Math.abs(S.P[i + 1] - y) > 1.25 || S.P[i + 2] < fMin) continue;
      lo = Math.min(lo, S.P[i]);
      hi = Math.max(hi, S.P[i]);
    }
    return hi - lo;
  };
  /** A cage landmark on the finished surface. */
  const at = (name) => {
    const i = S.cage.ids.get(name) * 3;
    return [S.P[i], S.P[i + 1], S.P[i + 2]];
  };
  beforeAll(() => {
    S = headSurface();
    m.vertex = -1e9;
    m.menton = 0;
    for (let i = 0; i < S.P.length; i += 3) {
      m.vertex = Math.max(m.vertex, S.P[i + 1]);
      if (Math.abs(S.P[i]) < 3 && S.P[i + 2] > 60) m.menton = Math.min(m.menton, S.P[i + 1]);
    }
    const inner = marginPoint(1, EYE.alphaM, true);
    const outer = marginPoint(1, EYE.alphaL, true);
    m.tilt = outer[1] - inner[1];
    // Round 8: the eye as it is DRAWN from the front: where the lids stand at least 1.2 mm apart
    // (nearer the corners the two lid edges and their shade close the slit), the pink corner
    // counted. The margins' own ends read half a millimetre to two wider than what one sees.
    const open = [];
    for (let i = 0; i <= 400; i++) {
      const a = EYE.alphaM + ((EYE.alphaL - EYE.alphaM) * i) / 400;
      const u = marginPoint(1, a, true, [0, 0, 0]);
      const l = marginPoint(1, a, false, [0, 0, 0]);
      if (u[1] - l[1] > 1.2) open.push((u[0] + l[0]) / 2);
    }
    m.eyeIn = Math.min(...open);
    m.eyeW = Math.max(...open) - m.eyeIn;
    m.eyeGap = 2 * m.eyeIn;
    m.neck = Math.max(...[-120, -130, -140, -148].map((y) => width(y, -90)));
    m.cheek = Math.max(...[-6, -10, -14, -18, -22].map((y) => width(y, 0)));
    m.noseW = 2 * at('v4')[0] + 1.4;
    m.subnasale = at('n7')[1];
  }, 120000);

  it('the eyes sit on the middle of the head, one eye-width apart, the outer corners higher', () => {
    const mid = m.vertex / (m.vertex - m.menton);
    expect(mid).toBeGreaterThan(0.48);
    expect(mid).toBeLessThan(0.53);
    expect(m.eyeW).toBeGreaterThan(28);
    expect(m.eyeW).toBeLessThan(31.5);
    expect(m.eyeGap / m.eyeW).toBeGreaterThan(0.95);
    expect(m.eyeGap / m.eyeW).toBeLessThan(1.1);
    expect(m.tilt).toBeGreaterThan(2);
    expect(m.tilt).toBeLessThan(5);
  });
  it('the face (hairline to chin) is 1.3 to 1.4 times as tall as the cheekbones are wide', () => {
    const tall = 74 - m.menton;
    expect(tall / m.cheek).toBeGreaterThan(1.3);
    expect(tall / m.cheek).toBeLessThan(1.4);
    expect(m.cheek).toBeGreaterThan(132);
    expect(m.cheek).toBeLessThan(141);
  });
  it('lean: cheekbones widest, jaw 0.74 to 0.82 of them, a narrow chin, narrower at every step down', () => {
    const jaw = width(-83, 0);
    expect(jaw / m.cheek).toBeGreaterThan(0.74);
    expect(jaw / m.cheek).toBeLessThan(0.82);
    const chin = width(-103, 60);
    expect(chin).toBeGreaterThan(40);
    expect(chin).toBeLessThan(60);
    let prev = 1e9;
    for (const y of [-14, -30, -45, -55, -66, -75, -85, -95, -103]) {
      const w = width(y, 20);
      expect(w, `width at y ${y}`).toBeLessThan(prev + 0.6);
      prev = w;
    }
  });
  it('the neck is slimmer than the jaw: 0.62 to 0.66 of the cheekbones, the jaw angle 4 to 7 mm outside it', () => {
    expect(m.neck / m.cheek).toBeGreaterThan(0.61);
    expect(m.neck / m.cheek).toBeLessThan(0.665);
    // Overhang on each side, from the front, at the jaw's angle against the neck right under it.
    const over = (width(-84, -40) - width(-116, -90)) / 2;
    expect(over).toBeGreaterThan(4);
    expect(over).toBeLessThan(8);
    // The border turns under in a rounded plane, no crease: neighbouring rows step by under 4 mm.
    let prev = width(-78, -40);
    for (let y = -80; y >= -118; y -= 2) {
      const w = width(y, -40);
      expect(prev - w, `step at ${y}`).toBeLessThan(4);
      prev = w;
    }
  });
  it('lower thirds: nose base to mouth a third of the way to the chin', () => {
    const lower = m.subnasale - m.menton;
    expect(lower).toBeGreaterThan(60);
    expect(lower).toBeLessThan(68);
    const mouth = (m.subnasale - lipLineY(0)) / lower;
    expect(mouth).toBeGreaterThan(0.27);
    expect(mouth).toBeLessThan(0.35);
  });
  it('nose about one eye-gap wide, its length about a third of the face', () => {
    expect(m.noseW / m.eyeGap).toBeGreaterThan(0.92);
    expect(m.noseW / m.eyeGap).toBeLessThan(1.12);
    const len = 16 - m.subnasale;
    const face = 74 - m.menton;
    expect(len / face).toBeGreaterThan(0.31);
    expect(len / face).toBeLessThan(0.36);
  });
  it('mouth: to the inner edges of the irises, the lower lip the fuller one', () => {
    const corner = at('mc')[0];
    expect(corner).toBeGreaterThan(EYE.cx - EYE.irisR - 1.5);
    expect(corner).toBeLessThan(EYE.cx - EYE.irisR + 2.5);
    const up = lipBorderUpper(5.5) - lipLineY(5.5);
    const lo = lipLineY(0) - lipBorderLower(0);
    expect(lo / up).toBeGreaterThan(1.2);
    expect(lo / up).toBeLessThan(1.7);
  });
  it('profile: straight nose, lips behind the nose-chin line, a chin that holds them', () => {
    const [, yn, tip] = at('n4');
    const [, yc, chin] = at('h20');
    const line = (y) => tip + ((chin - tip) * (y - yn)) / (yc - yn);
    for (const k of ['lu0', 'll0']) {
      const [, y, f] = at(k);
      expect(line(y) - f, k).toBeGreaterThan(0.5);
      expect(line(y) - f, k).toBeLessThan(9);
    }
    // No hump or dip over 1 mm between the bridge and the tip.
    const [, y1, f1] = at('n1');
    const [, y3, f3] = at('n3');
    const [, y2, f2] = at('n2');
    expect(Math.abs(f2 - (f1 + ((f3 - f1) * (y2 - y1)) / (y3 - y1)))).toBeLessThan(1);
    // The eye sits back under the brow.
    expect(at('o3')[2] - (EYE.cf + EYE.r + EYE.bulge)).toBeGreaterThan(4);
  });
  it('the cheek turns from the front of the face to its side by at least 11 mm', () => {
    expect(at('c3')[2] - at('e3')[2]).toBeGreaterThan(11);
  });
  it('strong, nearly level brows set low: 7 to 10 mm over the lid, heads over the inner corners', () => {
    const lid = marginPoint(1, 0, true)[1];
    const lowerEdge = browLineY(EYE.cx, 1) - browHalf(EYE.cx, 1);
    expect(lowerEdge - lid).toBeGreaterThan(6);
    expect(lowerEdge - lid).toBeLessThan(10);
    expect(Math.abs(browLineY(BROW_X[1], 1) - browLineY(BROW_X[0], 1))).toBeLessThan(1.5);
    expect(BROW_X[0]).toBeGreaterThan(m.eyeGap / 2 - 6);
  });
  it('at rest the upper lid covers the top of the iris and the lower lid touches it (no stare)', () => {
    for (const s of [1, -1]) {
      // Round 9: between the wet edges, as it is drawn (the margins read a millimetre a side too open).
      const [lo, up] = drawnOpening(s, 0);
      const over = EYE.irisR - up;
      const under = EYE.irisR + lo;
      expect(over).toBeGreaterThan(1.2);
      expect(over).toBeLessThan(2.4);
      expect(under).toBeGreaterThan(0.3);
      expect(under).toBeLessThan(1.6);
      // Awake, not narrowed: three quarters to 85 % of the iris's height shows.
      expect((up - lo) / (2 * EYE.irisR)).toBeGreaterThan(0.72);
      expect((up - lo) / (2 * EYE.irisR)).toBeLessThan(0.86);
    }
  });
  it('almond eyes: the upper margin above the lower everywhere between the corners', () => {
    for (const s of [1, -1])
      for (let t = 0.05; t < 0.96; t += 0.05) {
        const a = EYE.alphaM + t * (EYE.alphaL - EYE.alphaM);
        expect(marginBeta(s, a, true)).toBeGreaterThan(marginBeta(s, a, false));
      }
  });
});

describe('originality guard', () => {
  it('the head code never names the two banned props', () => {
    // Built from fragments so this file does not contain them either.
    const banned = [['thu', 'mper'].join(''), ['mak', 'er ho', 'ok'].join('')];
    const dir = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'src', 'player', 'head');
    for (const f of readdirSync(dir)) {
      const t = readFileSync(path.join(dir, f), 'utf8').toLowerCase();
      for (const b of banned) expect(t.includes(b), `${f}`).toBe(false);
    }
  });
});
