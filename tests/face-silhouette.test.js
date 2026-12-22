// What is drawn, not what is sculpted (docs/notes/v2-face.md, Round 7): the level 1 mesh's
// silhouettes (front and three-quarter), the levels against each other, the far level's painted
// eyes and the eye opening the lids leave over the eyeball.
import { describe, it, expect, beforeAll } from 'vitest';
import { buildHead, REGION } from '../src/player/head/headMesh.js';
import { lipLineY, EYE, marginPoint, drawnOpening } from '../src/player/head/headSdf.js';
import { bakeSkin } from '../src/player/head/headTexture.js';

const TH = (40 * Math.PI) / 180;
/** Silhouette extremes of the skin (no ears) seen from azimuth th, by 8 mm bands of height. */
function outline(m, th, y0 = -100, y1 = 60) {
  const out = [];
  for (let y = y0; y <= y1; y += 8) {
    let lo = 1e9;
    let hi = -1e9;
    for (let t = 0; t < m.index.length; t += 3) {
      for (let k = 0; k < 3; k++) {
        const i = m.index[t + k];
        const j = m.index[t + ((k + 1) % 3)];
        if (m.region[i] === REGION.ear || m.region[j] === REGION.ear) continue;
        const ya = m.position[i * 3 + 1];
        const yb = m.position[j * 3 + 1];
        if ((ya - y) * (yb - y) > 0 || ya === yb) continue;
        const a = (y - ya) / (yb - ya);
        const x = m.position[i * 3] + (m.position[j * 3] - m.position[i * 3]) * a;
        const f = m.position[i * 3 + 2] + (m.position[j * 3 + 2] - m.position[i * 3 + 2]) * a;
        const u = x * Math.cos(th) - f * Math.sin(th);
        lo = Math.min(lo, u);
        hi = Math.max(hi, u);
      }
    }
    out.push([lo, hi]);
  }
  return out;
}

describe('drawn silhouettes', () => {
  let l0;
  let l1;
  let l2;
  beforeAll(() => {
    l0 = buildHead(0, { cheap: true });
    l1 = buildHead(1, { cheap: true });
    l2 = buildHead(2, { cheap: true });
  }, 240000);

  it('levels 0, 1 and 2 share their outline from the front and at 40 degrees (no pop)', () => {
    for (const th of [0, TH]) {
      const a = outline(l0, th);
      const b = outline(l1, th);
      const c = outline(l2, th);
      for (let i = 0; i < a.length; i++) {
        for (const k of [0, 1]) {
          expect(Math.abs(a[i][k] - b[i][k]), `L1 band ${i}`).toBeLessThan(1.2);
          expect(Math.abs(a[i][k] - c[i][k]), `L2 band ${i}`).toBeLessThan(3);
        }
      }
    }
  }, 60000);
  it('the face narrows from the eyes to the mouth by a fifth or so', () => {
    const w = (y) => {
      const [[lo, hi]] = outline(l1, 0, y, y);
      return hi - lo;
    };
    const r = w(lipLineY(0)) / w(0);
    expect(r).toBeGreaterThan(0.78);
    expect(r).toBeLessThan(0.87);
  });
  it('three-quarter view: the lips sit inside the far cheek line (no muzzle)', () => {
    const y = lipLineY(0);
    const [[sil]] = outline(l1, TH, y, y);
    let lip = 1e9;
    for (let i = 0; i < l1.region.length; i++) {
      if (l1.region[i] !== REGION.skin || Math.abs(l1.position[i * 3 + 1] - y) > 1.5 || Math.abs(l1.position[i * 3]) > 20 || l1.position[i * 3 + 2] < 80) continue;
      lip = Math.min(lip, l1.position[i * 3] * Math.cos(TH) - l1.position[i * 3 + 2] * Math.sin(TH));
    }
    expect(lip - sil).toBeGreaterThan(-0.6);
  });
});

describe('the far level (no eye geometry)', () => {
  it('bakes its own map with the eyes painted on closed lids: a dark almond, a lighter corner', () => {
    const l2 = buildHead(2);
    const t = bakeSkin(l2, 256, { far: true });
    let pale = 0;
    let dark = 0;
    let n = 0;
    for (let i = 0; i < l2.index.length; i += 3) {
      if (l2.region[l2.index[i]] !== REGION.eyeCap) continue;
      const u = (l2.uv[l2.index[i] * 2] + l2.uv[l2.index[i + 1] * 2] + l2.uv[l2.index[i + 2] * 2]) / 3;
      const v = (l2.uv[l2.index[i] * 2 + 1] + l2.uv[l2.index[i + 1] * 2 + 1] + l2.uv[l2.index[i + 2] * 2 + 1]) / 3;
      const o = (Math.floor(v * 256) * 256 + Math.floor(u * 256)) * 4;
      const [r, g, b] = [t.albedo[o], t.albedo[o + 1], t.albedo[o + 2]];
      n++;
      if (b > 90 && r - b < 45) pale++;
      if (r < 110 && g < 120) dark++;
    }
    expect(n).toBeGreaterThan(60);
    expect(pale).toBeGreaterThan(8);
    expect(dark).toBeGreaterThan(8);
  }, 120000);
});

describe('the eye opening (lids over the eyeball)', () => {
  const open = [];
  beforeAll(() => {
    for (let t = 0; t <= 1.0001; t += 0.005) {
      const a = EYE.alphaM + t * (EYE.alphaL - EYE.alphaM);
      const u = marginPoint(1, a, true);
      const l = marginPoint(1, a, false);
      open.push({ x: (u[0] + l[0]) / 2, h: u[1] - l[1], up: u[1], lo: l[1] });
    }
  }, 60000);
  it('about one eye-width between the eyes (0.95 to 1.25), measured on the visible opening', () => {
    const vis = open.filter((o) => o.h > 2);
    const inner = Math.min(...vis.map((o) => o.x));
    const outer = Math.max(...vis.map((o) => o.x));
    const w = outer - inner;
    expect(w).toBeGreaterThan(27);
    expect((2 * inner) / w).toBeGreaterThan(0.95);
    expect((2 * inner) / w).toBeLessThan(1.25);
    // Almond: the lids stand 0.32 to 0.45 of the width apart (round 9: the wet edges take a millimetre
    // of that on each side, so what is seen is 0.27 to 0.37).
    const hMax = Math.max(...open.map((o) => o.h));
    expect(hMax / w).toBeGreaterThan(0.32);
    expect(hMax / w).toBeLessThan(0.45);
  });
  it('at rest the upper lid covers 1.4 to 2.2 mm of the iris and the lower lid crosses it (no white above or below)', () => {
    const o = open.reduce((b, v) => (Math.abs(v.x - EYE.cx) < Math.abs(b.x - EYE.cx) ? v : b));
    const [lo, up] = drawnOpening(1, 0); // (Round 9: between the wet edges, as drawn.)
    const cover = EYE.irisR - up;
    expect(cover).toBeGreaterThan(1.4);
    expect(cover).toBeLessThan(2.2);
    expect(lo).toBeGreaterThan(-EYE.irisR);
    expect(lo).toBeLessThan(-EYE.irisR + 1.6);
    // The upper lid arches more than the lower one sags.
    const mid = (open[0].up + open[open.length - 1].up) / 2;
    expect(o.up - mid).toBeGreaterThan(-(o.lo - mid));
  });
  it('the globe reaches both corners: the white fills at least 25 mm of the opening', () => {
    let lo = 1e9;
    let hi = -1e9;
    for (const v of open) {
      const y = (v.up + v.lo) / 2;
      const d = Math.hypot(v.x - EYE.cx, y - EYE.cy);
      if (d < EYE.r && v.h > 1.5) {
        lo = Math.min(lo, v.x);
        hi = Math.max(hi, v.x);
      }
    }
    expect(hi - lo).toBeGreaterThan(25);
  });
});
