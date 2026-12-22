// The Caller's round-3 groom (docs/notes/v2-face.md, "Round 3", 4 and 5.2): medium-long,
// wavy-to-curly hair from guides; cards and shell per level; motion without allocation.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import * as THREE from 'three';
import { buildHair, groomGuides, HAIR_LEVELS, CARD_U, KIND_SCALP, guideChildren, strapAt, strapPress, STRAP } from '../src/player/head/headHair.js';
import { GROOM, curlAt, hairRootMask, partX, rootLineY, faceKeepF } from '../src/player/head/hairGroom.js';
import { headSdf } from '../src/player/head/headSdf.js';
import { patchHairMaterial, createHairMotion } from '../src/player/head/headHairShade.js';

const K = GROOM.steps;
const tip = (g) => [g.curl[K * 3], g.curl[K * 3 + 1], g.curl[K * 3 + 2]];
const main = () => groomGuides().filter((g) => !g.fwd && !g.line);

describe('groom guides', () => {
  it('lengths and tips: jaw at the sides, collar at the back, nothing over the eyes', () => {
    const gs = main();
    // Fewer, thicker locks (round 3 fix).
    expect(gs.length).toBeGreaterThanOrEqual(100);
    const lens = gs.map((g) => g.len).sort((a, b) => a - b);
    const med = lens[lens.length >> 1];
    // Round 4 fix: longer (the curls take up length): jaw at the sides, over the collar behind.
    expect(med).toBeGreaterThan(120);
    expect(med).toBeLessThan(175);
    const low = Math.min(...gs.map((g) => tip(g)[1]));
    expect(low).toBeGreaterThan(-145);
    expect(low).toBeLessThan(-100);
    const side = gs.filter((g) => g.region.side > 0.5 && g.region.top < 0.3);
    const inBand = side.filter((g) => tip(g)[1] >= -114 && tip(g)[1] <= -58).length;
    expect(inBand / side.length).toBeGreaterThan(0.8);
    // Loose front locks (round 7: two on his right, one at his left temple) end over the brows,
    // never across the eyes.
    expect(groomGuides().filter((h) => h.fwd).length).toBe(3);
    for (const g of groomGuides().filter((h) => h.fwd)) {
      const [x, y] = tip(g);
      expect(y).toBeGreaterThan(20);
      expect(y).toBeLessThan(62);
      expect(Math.abs(x)).toBeGreaterThan(8);
      expect(Math.abs(x)).toBeLessThan(66);
    }
  }, 60000);

  it('roots stay on the scalp: none on the forehead below the hairline', () => {
    for (const g of groomGuides()) {
      const [x, y, f] = g.root;
      // Hairline at y 63 in the middle (13 mm lower than the first round-3 line).
      if (Math.abs(x) < 40 && f > 40) expect(y).toBeGreaterThan(56);
      // Baby hairs sit right on the (soft) hairline; the locks inside it.
      expect(hairRootMask(x, y, f)).toBeGreaterThan(g.line ? 0.02 : 0.15);
    }
  }, 60000);

  it('waves open into curls toward the tips, both ways round', () => {
    const gs = main().filter((g) => g.region.side + g.region.back > 0.6);
    const P = [0, 0, 0];
    const off = (g, s) => {
      curlAt(g, s, 1, P);
      const k = Math.min(K, Math.round(s * K));
      return Math.hypot(P[0] - g.pts[k * 3], P[1] - g.pts[k * 3 + 1], P[2] - g.pts[k * 3 + 2]);
    };
    let first = 0;
    let last = 0;
    for (const g of gs) {
      for (let i = 0; i < 6; i++) {
        first += off(g, (i / 6) * 0.33);
        last += off(g, 0.67 + (i / 6) * 0.33);
      }
    }
    expect(last / first).toBeGreaterThan(2.5);
    const tips = gs.map((g) => g.atip);
    expect(Math.min(...tips)).toBeGreaterThanOrEqual(6);
    expect(Math.max(...tips)).toBeLessThanOrEqual(14.5);
    // Wavelength at the tip about four to seven centimetres (round 11: looser, big soft curls).
    for (const g of gs) {
      expect(g.lamTip).toBeGreaterThanOrEqual(28);
      expect(g.lamTip).toBeLessThanOrEqual(74);
    }
    // Neighbours do not run parallel: phases of close locks differ.
    let diff = 0;
    let pairs = 0;
    for (const g of gs) {
      for (const h of gs) {
        if (g === h || Math.hypot(g.root[0] - h.root[0], g.root[1] - h.root[1], g.root[2] - h.root[2]) > 25) continue;
        diff += Math.abs(Math.sin((g.phase2 - h.phase2) / 2));
        pairs++;
      }
    }
    expect(diff / pairs).toBeGreaterThan(0.25);
    expect(gs.some((g) => g.hand > 0) && gs.some((g) => g.hand < 0)).toBe(true);
  }, 60000);

  it('the front hairline is M-shaped: corners recede above the outer brows, temples come down', () => {
    expect(rootLineY(0.44) - rootLineY(0)).toBeGreaterThan(4);
    expect(rootLineY(0.44) - rootLineY(0.67)).toBeGreaterThan(8);
  });

  it('the top waves line up across neighbouring locks (broad waves, one hand)', () => {
    const top = main().filter((g) => !g.inner && Math.min(1, g.region.top + g.region.front) > 0.5);
    expect(top.length).toBeGreaterThan(20);
    expect(top.every((g) => g.hand === 1)).toBe(true);
    let diff = 0;
    let pairs = 0;
    for (const g of top) {
      for (const h of top) {
        if (g === h || Math.abs(g.root[2] - h.root[2]) > 4 || Math.hypot(g.root[0] - h.root[0], g.root[1] - h.root[1]) > 30) continue;
        diff += Math.abs(Math.sin((g.phase2 - h.phase2) / 2));
        pairs++;
      }
    }
    expect(diff / Math.max(1, pairs)).toBeLessThan(0.3);
  }, 60000);

  it('curl families: a few neighbours share one wave, the next bunch another (round 7)', () => {
    const gs = main().filter((g) => !g.inner && Math.min(1, g.region.top + g.region.front) < 0.5);
    const fam = new Set(gs.map((g) => g.family));
    expect(fam.size).toBeGreaterThan(8);
    expect(fam.size).toBeLessThan(gs.length * 0.6);
    for (const id of fam) {
      const m = gs.filter((g) => g.family === id);
      for (const g of m) {
        expect(g.hand).toBe(m[0].hand);
        expect(Math.abs(g.phase2 - m[0].phase2)).toBeLessThan(1.31);
      }
    }
  }, 60000);

  it('the locks over the top lie in the volume: no loops standing off the crown (round 7)', () => {
    for (const g of main()) {
      for (let k = 0; k <= K; k++) {
        const [x, y, f] = [g.curl[k * 3], g.curl[k * 3 + 1], g.curl[k * 3 + 2]];
        if (y > 78) expect(headSdf(x, y, f)).toBeLessThan(33);
      }
    }
  }, 60000);

  it('the part is on his left; each side sweeps away from it', () => {
    expect(partX(70)).toBeLessThan(-15);
    const top = main().filter((g) => g.region.front > 0.5 && g.root[2] > 30);
    let away = 0;
    for (const g of top) {
      // (Round 11: some locks start a few millimetres across the part, so it has no bare line.)
      const side = g.curtain?.side ?? (g.root[0] > partX(g.root[2]) ? 1 : -1);
      if ((tip(g)[0] - g.root[0]) * side > 0) away++;
    }
    expect(away / top.length).toBeGreaterThan(0.8);
  }, 60000);
});

describe('groom geometry', () => {
  const H = [0, 1, 2, 3].map((l) => buildHair(l));

  it('is deterministic and finite, with the attributes the shader needs', () => {
    const again = buildHair(1);
    expect(again.position.length).toBe(H[1].position.length);
    for (let i = 0; i < again.position.length; i += 97) expect(again.position[i]).toBe(H[1].position[i]);
    for (const h of H) {
      const n = h.position.length / 3;
      for (const k of ['normal', 'tangent', 'color', 'press']) expect(h[k].length).toBe(n * 3);
      expect(h.uv.length).toBe(n * 2);
      expect(h.sway.length).toBe(n * 2);
      for (const k of ['ao', 'strand', 'depth']) expect(h[k].length).toBe(n);
      for (const k of ['position', 'normal', 'tangent', 'uv', 'sway', 'depth']) for (const v of h[k]) expect(Number.isFinite(v)).toBe(true);
      for (const i of h.index) expect(i).toBeLessThan(n);
    }
  }, 120000);

  it('locks are rounded strips: their normals turn from one edge to the other (round 7)', () => {
    const h = H[0];
    let n = 0;
    let turn = 0;
    for (let i = 1; i < h.strand.length - 1 && n < 400; i++) {
      // (Two columns since round 9: the shader turns the light between them.)
      if (h.uv[i * 2] > 1e-4 || h.uv[i * 2 + 1] < 0.3 || h.uv[i * 2 + 3] !== h.uv[i * 2 + 1]) continue;
      const a = i * 3;
      const b = (i + 1) * 3;
      turn += h.normal[a] * h.normal[b] + h.normal[a + 1] * h.normal[b + 1] + h.normal[a + 2] * h.normal[b + 2];
      n++;
    }
    expect(n).toBeGreaterThan(300);
    // (Round 12: less than before, 0.5: the locks share the head's own direction, so that no card shows its cut.)
    expect(turn / n).toBeLessThan(0.8);
  });

  it('locks bend as curves: no sharp turn between drawn segments (round 9)', () => {
    // Centre line of each lock card: the middle of its two columns, along equal strand ids.
    for (const [level, lim] of [[0, 20], [1, 28]]) {
      const h = H[level];
      const at = (i) => [0, 1, 2].map((j) => (h.position[i * 3 + j] + h.position[i * 3 + 3 + j]) / 2);
      const turns = [];
      for (let i = 4; i + 3 < h.strand.length; i += 2) {
        const id = h.strand[i];
        // Outer lock bodies only (child cards and the finest rows have ids of their own).
        if (h.uv[i * 2] > 1e-4 || id < 0 || id >= 1000 || h.strand[i - 2] !== id || h.strand[i + 2] !== id) continue;
        if (!(h.uv[i * 2 - 3] < h.uv[i * 2 + 1] && h.uv[i * 2 + 5] > h.uv[i * 2 + 1])) continue;
        const [a, b, c] = [at(i - 2), at(i), at(i + 2)];
        const u = b.map((v, j) => v - a[j]);
        const w = c.map((v, j) => v - b[j]);
        const lu = Math.hypot(...u);
        const lw = Math.hypot(...w);
        if (lu < 1 || lw < 1) continue;
        turns.push((Math.acos(Math.min(1, (u[0] * w[0] + u[1] * w[1] + u[2] * w[2]) / (lu * lw))) * 180) / Math.PI);
      }
      turns.sort((p, q) => p - q);
      expect(turns.length).toBeGreaterThan(1500);
      // (One in a hundred may be sharper: where a lock is pushed off an ear or the collar.)
      expect(turns[Math.floor(turns.length * 0.99)], `level ${level}`).toBeLessThan(lim);
    }
  });

  it('triangle counts per level stay in budget', () => {
    const tris = H.map((h) => h.index.length / 3);
    // Round 4 fix: more segments toward the curled ends, inner locks, rows round the ears and
    // the scalp layer; two child cards per lock instead of four.
    expect(tris[0]).toBeLessThan(36000);
    expect(tris[1]).toBeLessThan(15000);
    expect(tris[2]).toBeLessThan(5600);
    expect(tris[3]).toBeLessThan(1000);
    for (const h of H) expect(h.shellTris).toBeLessThan(1000);
    expect(H[0].cards).toBeGreaterThan(H[1].cards);
    expect(H[1].cards).toBeGreaterThan(H[2].cards);
    expect(HAIR_LEVELS[3].body).toBe(0);
  }, 60000);

  it('no strand point inside the head; nothing in front of the face below the brows', () => {
    for (const h of H.slice(0, 3)) {
      const n = h.position.length / 3;
      let inside = 0;
      let cardPts = 0;
      for (let i = 0; i < n; i++) {
        const x = h.position[i * 3];
        const y = h.position[i * 3 + 1];
        const f = h.position[i * 3 + 2];
        // (The scalp layer lies on the skin, clear at the hairline: only the hanging hair counts.)
        if (Math.abs(x) < 45 && f > 40 && h.strand[i] > KIND_SCALP + 0.5) expect(y).toBeGreaterThan(14);
        // Round 5: the face keep-out: beside and under the face no hair forward of the cheek plane
        // (card edges may reach a lock's half width past it).
        if (y < 10 && Math.abs(x) > 30 && h.strand[i] > KIND_SCALP + 0.5 && h.uv[i * 2] <= CARD_U + 0.005) expect(f).toBeLessThan(faceKeepF(y) + 16);
        if (h.uv[i * 2] > CARD_U + 0.005 || h.uv[i * 2 + 1] < 0.02) continue;
        cardPts++;
        if (headSdf(x, y, f) < -1) inside++;
      }
      expect(inside / cardPts).toBeLessThan(0.002);
    }
  }, 120000);

  it('children clump to their guide and keep out of the cowl', () => {
    const gs = groomGuides();
    for (let gi = 0; gi < gs.length; gi += 7) {
      // (Round 7: the under-layer goes down inside the collar.)
      if (gs[gi].inner) continue;
      for (const ch of guideChildren(gs[gi], gi, 4, 12, false)) {
        for (let k = 1; k <= 12; k++) {
          const x = ch.pts[k * 3];
          const y = ch.pts[k * 3 + 1];
          const f = ch.pts[k * 3 + 2];
          // The upper cowl turn's core (no point within its tube).
          const a = Math.atan2(x, f + 11);
          const fr = 0.5 + 0.5 * Math.cos(a);
          const R = Math.hypot(Math.sin(a) * (84 + 10 * fr), Math.cos(a) * (79 + 20 * fr));
          const rr = Math.hypot(x, f + 11) - R;
          const dy = y - (-117 - 30 * fr); // (the turns sit 25 mm lower since the face merge)
          expect((rr / 18) ** 2 + (dy / 22) ** 2).toBeGreaterThan(0.95);
        }
      }
    }
  }, 120000);

  it('the far level keeps the silhouette of the close one', () => {
    const extent = (h, y0, y1) => {
      let w = 0;
      let low = 0;
      for (let i = 0; i < h.position.length; i += 3) {
        const y = h.position[i + 1];
        if (y > y0 && y < y1) w = Math.max(w, Math.abs(h.position[i]));
        low = Math.min(low, y);
      }
      return [w, low];
    };
    // Round 7: round at the ears and in again at the jaw, never a bell flaring over the collar.
    expect(extent(H[0], -95, -80)[0]).toBeLessThan(extent(H[0], -15, 5)[0] + 8); // (round 11: the ends turn out a little)
    const [w0, low0] = extent(H[0], -45, -35);
    const [w2, low2] = extent(H[2], -45, -35);
    expect(w2).toBeGreaterThan(0.85 * w0);
    expect(Math.abs(low2 - low0)).toBeLessThan(12);
    // Full at the sides: the hair stands 25 mm or more outside the skull at ear level.
    expect(w0 * 2).toBeGreaterThan(190);
    expect(w0 * 2).toBeLessThan(250);
    let skull = 0;
    for (let x = 50; x < 100; x += 0.5) if (headSdf(x, -5, 0) < 0) skull = x;
    const [we] = extent(H[0], -10, 0);
    expect(we - skull).toBeGreaterThan(25);
    expect(extent(H[1], -10, 0)[0] - skull).toBeGreaterThan(25);
  }, 60000);
});

describe('goggle strap in the groom', () => {
  it('presses the hair in onto the strap at the temples, lets it fall over the strap behind, never over the face', () => {
    const out = [0, 0, 0];
    // Round 4: at the temples a point 20 mm outside the strap is pressed in (and bulges above it);
    // behind the ears the strap runs on the skull under the hair, which falls over it untouched.
    for (const a of [1.1, 1.25]) {
      const S = strapAt(a);
      const x = Math.sin(a) * (S.rx + 20);
      const f = STRAP.f0 + Math.cos(a) * (S.rf + 20);
      strapPress(x, S.y, f, out);
      const r0 = Math.hypot(x, f - STRAP.f0);
      const r1 = Math.hypot(x + out[0], f + out[2] - STRAP.f0);
      expect(r1).toBeLessThan(r0 - 4);
      strapPress(x, S.y + 20, f, out);
      expect(Math.hypot(x + out[0], f + out[2] - STRAP.f0)).toBeGreaterThan(r0);
    }
    for (const a of [2.2, Math.PI]) {
      const S = strapAt(a);
      strapPress(Math.sin(a) * (S.rx + 20), S.y, STRAP.f0 + Math.cos(a) * (S.rf + 20), out);
      expect(Math.hypot(...out)).toBe(0);
    }
    // Over the face and inside the strap: untouched.
    strapPress(20, 10, 110, out);
    expect(Math.hypot(...out)).toBe(0);
    strapPress(40, 30, -20, out);
    expect(Math.hypot(...out)).toBe(0);
    // Over the ears (tops at y 21) the strap is above them.
    expect(strapAt(Math.PI / 2 + 0.1).y).toBeGreaterThan(28);
  });
  it('every level carries the press attribute', () => {
    const h = buildHair(1);
    let moved = 0;
    for (let i = 0; i < h.press.length; i += 3) if (Math.hypot(h.press[i], h.press[i + 1], h.press[i + 2]) > 2) moved++;
    expect(moved).toBeGreaterThan(30);
  }, 60000);
});

describe('groom motion', () => {
  it('drives the uniforms in place, limited, with no new objects per frame', () => {
    const mat = new THREE.MeshStandardMaterial();
    const U = patchHairMaterial(mat, { high: true, low: false });
    const bone = new THREE.Bone();
    bone.updateMatrixWorld(true);
    const motion = createHairMotion(U, bone, new THREE.Matrix4());
    const lag = U.uHairLag.value;
    const wind = U.uHairWind.value;
    const ctx = { world: { wind: { dir: { x: 1, y: 0 }, strength: 1 }, storm: 0 }, state: { mode: 'foot' } };
    for (let i = 0; i < 120; i++) {
      bone.position.x += 0.08; // running, 4.8 m/s
      bone.updateMatrixWorld(true);
      motion.update(1 / 60, ctx, 0);
    }
    expect(U.uHairLag.value).toBe(lag);
    expect(U.uHairWind.value).toBe(wind);
    expect(lag.length()).toBeGreaterThan(0.005);
    // Round 5: a run moves the whole mass (limit 4 cm on foot, 7 cm riding or in a storm).
    expect(lag.length()).toBeGreaterThan(0.02);
    expect(lag.length()).toBeLessThanOrEqual(0.0401);
    expect(wind.length()).toBeLessThanOrEqual(0.0401);
    // Trails the motion.
    expect(lag.x).toBeLessThan(0);
    ctx.state.mode = 'riding';
    for (let i = 0; i < 120; i++) {
      bone.position.x += 0.25;
      bone.updateMatrixWorld(true);
      motion.update(1 / 60, ctx, 1);
    }
    expect(lag.length()).toBeGreaterThan(0.04);
    expect(lag.length()).toBeLessThanOrEqual(0.0701);
    expect(U.uGoggle.value).toBe(1);
    // Setting the debug (a view's reset) stills the hair at once.
    motion.debug = null;
    expect(lag.length()).toBe(0);
    expect(wind.length()).toBe(0);
  });
  it('at the Waker\'s cruise the hair still trails, swings with the sway, and its ends follow late (round 10)', () => {
    const U = patchHairMaterial(new THREE.MeshStandardMaterial(), { high: true, low: false });
    const bone = new THREE.Bone();
    const motion = createHairMotion(U, bone, new THREE.Matrix4());
    const ctx = { world: { wind: { dir: { x: 1, y: 0 }, strength: 0 }, storm: 0 }, state: { mode: 'riding' } };
    const at = { lag: [], trail: [] };
    for (let i = 0; i < 600; i++) {
      const t = i / 60;
      // 32 m/s ahead, 0.4 m from side to side every 2.5 s.
      bone.position.set(0.4 * Math.sin((2 * Math.PI * t) / 2.5), 0, -32 * t);
      bone.updateMatrixWorld(true);
      motion.update(1 / 60, ctx, 0);
      if (i >= 300) {
        at.lag.push(U.uHairLag.value.x);
        at.trail.push(U.uHairTrail.value.x);
        expect(U.uHairLag.value.z).toBeGreaterThan(0.02); // blown back, never still
        expect(U.uHairLag.value.length()).toBeLessThanOrEqual(0.0701);
        expect(U.uHairTrail.value.length()).toBeLessThanOrEqual(0.0701);
      }
    }
    const swing = (a) => Math.max(...a) - Math.min(...a);
    expect(swing(at.lag)).toBeGreaterThan(0.012);
    expect(swing(at.trail)).toBeGreaterThan(0.012);
    // The ends are late: within one period their peak comes after the lengths' peak.
    const peak = (a, from) => a.slice(from, from + 150).indexOf(Math.max(...a.slice(from, from + 150))) + from;
    const p0 = peak(at.lag, 0);
    const p1 = peak(at.trail, p0);
    expect(p1 - p0).toBeGreaterThan(3);
    expect(p1 - p0).toBeLessThan(40);
    // A teleport does not throw it.
    bone.position.x += 500;
    bone.updateMatrixWorld(true);
    motion.update(1 / 60, ctx, 0);
    expect(U.uHairLag.value.length()).toBeLessThanOrEqual(0.0701);
  });
});

describe('names', () => {
  it('the head sources never use the two banned prop names', () => {
    const banned = [['thu', 'mper'].join(''), ['maker', ' hook'].join('')];
    const dir = new URL('../src/player/head/', import.meta.url);
    for (const f of readdirSync(dir)) {
      const t = readFileSync(new URL(f, dir), 'utf8').toLowerCase();
      for (const b of banned) expect(t.includes(b)).toBe(false);
    }
  });
});
