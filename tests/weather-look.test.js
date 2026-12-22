import { describe, it, expect } from 'vitest';
import { mulberry32 } from '../src/core/rng.js';
import { createStormSchedule, wallDistance, WALL_SPEED, APPROACH } from '../src/world/weather.js';
import { canopyCover, zenithCover, keyFactor, visibility, stepDeposit, stormDensity, fogGustMul, tailFog, tailWeight } from '../src/world/weatherLook/stormLight.js';
import { frontFace, frontH, FRONT, columnU } from '../src/world/weatherLook/haboob.js';
import { cellToTexel, createLevelState, cellsEntering } from '../src/world/weatherLook/groundWindow.js';
import { gustAt, sampleR8, advancePhase, GUST_N, GUST_S, fieldCoords } from '../src/world/weatherLook/gustField.js';
import { bakeGust } from '../src/world/weatherLook/noiseBake.js';
import { WEATHER_TIERS, tierFor } from '../src/world/weatherLook/tiers.js';
import { brinkDrop, brinkTangent, createBrinkScanner } from '../src/world/weatherLook/crests.js';
import { stormEnvelope } from '../src/world/weather.js';

const W = { x: 1, z: 0 };

describe('canopy cover', () => {
  it('is 0 far upwind and 1 once the front has passed', () => {
    expect(canopyCover(0, 1, 0, W, 2500, 1)).toBe(0);
    expect(zenithCover(2500, 1)).toBe(0);
    expect(zenithCover(-600, 1)).toBeCloseTo(1, 5);
    expect(canopyCover(0, 1, 0, W, -600, 0)).toBe(0);
  });
  it('grows monotonically as the front closes in', () => {
    let prev = -1;
    for (let d = 3000; d >= -800; d -= 25) {
      const c = canopyCover(-0.5, 0.5, 0, W, d, 1);
      expect(c).toBeGreaterThanOrEqual(prev - 1e-12);
      prev = c;
    }
  });
  it('covers the upwind sky before the downwind sky', () => {
    const up = canopyCover(-0.9, 0.3, 0, W, 100, 1);
    const down = canopyCover(0.9, 0.3, 0, W, 100, 1);
    expect(up).toBeGreaterThan(0.9);
    expect(down).toBeLessThan(0.05);
  });
});

describe('front clock', () => {
  it('is on the horizon from APPROACH seconds before the ramp and closes continuously at WALL_SPEED', () => {
    const s = createStormSchedule(mulberry32(3));
    s.trigger(75, 20);
    s.countdown = APPROACH + 30;
    s.phase = 'calm';
    expect(wallDistance(s)).toBe(Infinity);
    const dt = 0.05;
    let prev = Infinity;
    let first = true;
    for (let i = 0; i < Math.round((APPROACH + 60) / dt); i++) {
      s.update(dt, true);
      const d = wallDistance(s);
      if (!Number.isFinite(d)) continue;
      if (!first) {
        expect(prev - d).toBeGreaterThan(WALL_SPEED * dt * 0.98);
        expect(prev - d).toBeLessThan(WALL_SPEED * dt * 1.02);
      }
      first = false;
      prev = d;
      if (s.phase === 'storm' && s.stormTime > 20) break;
    }
    expect(prev).toBeLessThan(0);
    expect(WALL_SPEED).toBe(28);
  });
});

describe('front shape', () => {
  it('holds the foot back behind the nose and leans back with height', () => {
    for (const u of [0, 300, 1100, 2000]) {
      expect(frontFace(u, 0, false)).toBeGreaterThan(frontFace(u, 0.14, false));
      expect(frontFace(u, 0.6, false)).toBeGreaterThan(frontFace(u, 0.3, false));
      expect(frontFace(u, 1, false)).toBeGreaterThan(frontFace(u, 0.6, false));
    }
  });
  it('varies in height around 620 m and repeats with the bake period', () => {
    for (let u = 0; u < 2560; u += 97) {
      const h = frontH(u);
      expect(h).toBeGreaterThan(FRONT.H0 * 0.8);
      expect(h).toBeLessThan(FRONT.H0 * 1.2);
      expect(frontH(u + FRONT.PERIOD)).toBeCloseTo(h, 3);
      expect(frontFace(u + FRONT.PERIOD, 0.5)).toBeCloseTo(frontFace(u, 0.5), 3);
    }
  });
});

describe('front span', () => {
  it('runs to the horizon on both sides of the player at any distance and turn of the head', () => {
    for (const fd of [2716, 2500, 1200, 400, 60, -80]) {
      // The last column sits at 88 degrees from straight upwind (or 40 km along the front,
      // whichever is nearer): there the wall is a degree tall and long gone into the haze.
      const span = Math.max(fd, 300);
      const uEnd = columnU(1, fd);
      expect(uEnd).toBeGreaterThan(Math.min(FRONT.HALF, 8 * span) - 1e-6);
      expect(columnU(-1, fd)).toBeCloseTo(-uEnd, 6);
      // Columns are evenly spread in azimuth: equal steps of t are equal angles.
      const a = (t) => Math.atan2(columnU(t, fd), span);
      expect(a(0.5) - a(0.25)).toBeCloseTo(a(0.25) - a(0), 6);
      expect(columnU(0, fd)).toBe(0);
    }
  });
});

describe('ground window addressing', () => {
  it('maps cells to texels toroidally', () => {
    expect(cellToTexel(0)).toBe(0);
    expect(cellToTexel(127)).toBe(127);
    expect(cellToTexel(128)).toBe(0);
    expect(cellToTexel(-1)).toBe(127);
  });
  it('fills nearest first, never writes a cell twice, and rewrites only cells that enter', () => {
    const st = createLevelState(16);
    const writes = new Map();
    const write = (x, z) => writes.set(`${x},${z}`, (writes.get(`${x},${z}`) || 0) + 1);
    st.center(0, 0);
    const first = [];
    st.fill(5, (x, z) => {
      first.push(Math.max(Math.abs(x), Math.abs(z)));
      write(x, z);
    });
    expect(first[0]).toBe(0);
    for (let i = 0; i < 200; i++) st.fill(64, write);
    expect(writes.size).toBe(256);
    for (const n of writes.values()) expect(n).toBe(1);
    // Move by one cell: exactly the entering strip is written.
    writes.clear();
    st.center(1, 0);
    for (let i = 0; i < 50; i++) st.fill(64, write);
    const enter = cellsEntering(0, 0, 1, 0, 16);
    expect(writes.size).toBe(enter.length);
    for (const [x, z] of enter) expect(writes.get(`${x},${z}`)).toBe(1);
  });
  it('a recentre resumes the scan at the first ring that can hold a gap, whatever the move', () => {
    // Walk the window about (single steps, diagonals, a jump larger than the window): after
    // every move it must end up holding exactly its own cells, each written once per entry.
    const st = createLevelState(16);
    const fillAll = () => {
      let n = 0;
      for (let i = 0; i < 80; i++) n += st.fill(64, () => {});
      return n;
    };
    expect(fillAll()).toBe(256);
    let cx = 0;
    let cz = 0;
    for (const [dx, dz] of [[1, 0], [0, -1], [1, 1], [-3, 2], [5, -5], [0, 0], [-40, 7], [2, 2]]) {
      const enter = cellsEntering(cx, cz, cx + dx, cz + dz, 16).length;
      cx += dx;
      cz += dz;
      st.center(cx, cz);
      expect(fillAll()).toBe(enter);
      for (let z = cz - 8; z < cz + 8; z++) for (let x = cx - 8; x < cx + 8; x++) expect(st.has(x, z)).toBe(true);
      expect(st.ring).toBe(9);
    }
  });
});

describe('gust field', () => {
  const bytes = bakeGust(GUST_N);
  it('stays in 0..1 and moves continuously under small steps', () => {
    let phase = 0;
    let prev = gustAt(bytes, 120, -40, phase);
    for (let i = 0; i < 2000; i++) {
      phase = advancePhase(phase, 18, 1 / 60, GUST_S);
      const g = gustAt(bytes, 120, -40, phase);
      expect(g).toBeGreaterThanOrEqual(0);
      expect(g).toBeLessThanOrEqual(1);
      expect(Math.abs(g - prev)).toBeLessThan(0.05);
      prev = g;
    }
  });
  it('the CPU sample equals the texel maths', () => {
    // At a texel centre the bilinear sample is that texel.
    const v = sampleR8(bytes, GUST_N, (5 + 0.5) / GUST_N, (9 + 0.5) / GUST_N);
    expect(v).toBeCloseTo(bytes[9 * GUST_N + 5] / 255, 6);
    const { s, r } = fieldCoords(10, 20);
    expect(Number.isFinite(s) && Number.isFinite(r)).toBe(true);
  });
  it('flow phases wrap without a jump', () => {
    let p = GUST_S - 0.1;
    p = advancePhase(p, 10, 0.02, GUST_S);
    expect(p).toBeCloseTo(0.1, 6);
  });
});

describe('tiers', () => {
  const keys = Object.keys(WEATHER_TIERS.medium);
  it('every preset has every key; unknown presets fall back to medium', () => {
    for (const t of Object.values(WEATHER_TIERS)) expect(Object.keys(t).sort()).toEqual([...keys].sort());
    expect(tierFor('nonsense')).toBe(WEATHER_TIERS.medium);
  });
  it('counts never decrease from Low to Ultra', () => {
    const order = ['low', 'medium', 'high', 'ultra'];
    for (const k of ['groundCells', 'wallSteps', 'wallErosion', 'skyTaps', 'sheetShells', 'sheetRadius', 'specks', 'ribbons', 'grit', 'brinks', 'plumeSprites']) {
      for (let i = 1; i < order.length; i++) expect(WEATHER_TIERS[order[i]][k]).toBeGreaterThanOrEqual(WEATHER_TIERS[order[i - 1]][k]);
    }
    for (let i = 1; i < order.length; i++) expect(WEATHER_TIERS[order[i]].airSlices.length).toBeGreaterThanOrEqual(WEATHER_TIERS[order[i - 1]].airSlices.length);
  });
});

describe('brinks', () => {
  it('finds a transverse lip and rejects a ridge along the wind and a round swell', () => {
    // Transverse dune: gentle windward ramp to x = 0, then a 30-degree slip face.
    const lip = (x) => (x <= 0 ? 10 + 0.15 * x : 10 - 0.6 * x);
    expect(brinkDrop((x) => lip(x), 0, 0, W)).toBeGreaterThan(1.2);
    // Same profile across the wind: a ridge running along it.
    expect(brinkDrop((x, z) => lip(z), 0, 0, W)).toBe(0);
    // Broad swell, radius ~200 m.
    expect(brinkDrop((x, z) => 10 - (x * x + z * z) / 400, 0, 0, W)).toBe(0);
  });
  it('gives every brink the tangent of its crest, to the left of the wind', () => {
    const lip = (x) => (x <= 0 ? 10 + 0.15 * x : 10 - 0.6 * x);
    // Crest straight across the wind: the tangent is the crosswind axis.
    const t0 = brinkTangent((x) => lip(x), 0, 0, W);
    expect(t0.x).toBeCloseTo(0, 6);
    expect(t0.z).toBeCloseTo(1, 6);
    // Crest skewed 30 degrees: the tangent follows it and stays a unit vector.
    const c = Math.cos(Math.PI / 6);
    const s = Math.sin(Math.PI / 6);
    const t1 = brinkTangent((x, z) => lip(x * c + z * s), 0, 0, W);
    expect(Math.hypot(t1.x, t1.z)).toBeCloseTo(1, 6);
    expect(t1.x).toBeCloseTo(-s, 4);
    expect(t1.z).toBeCloseTo(c, 4);
    // Flat or unknown ground: the crosswind axis, never NaN.
    const t2 = brinkTangent(() => 3, 0, 0, W);
    expect(t2).toEqual({ x: -0, z: 1 });
    const t3 = brinkTangent(() => NaN, 0, 0, W);
    expect(Number.isFinite(t3.x) && Number.isFinite(t3.z)).toBe(true);
  });
  it('the scanner keeps the nearest brinks with tangents and counts its passes', () => {
    const lip = (x) => (x <= 0 ? 10 + 0.15 * x : 10 - 0.6 * x);
    const sc = createBrinkScanner(8);
    const cand = [];
    for (let z = -40; z <= 40; z += 2.5) for (let x = -10; x <= 10; x += 2.5) cand.push({ x, z, key: cand.length });
    expect(sc.version).toBe(0);
    let done = false;
    for (let i = 0; i < 20 && !done; i++) done = sc.step(cand.length, (k) => cand[k], (x) => lip(x), W, { x: 0, z: 0 }, 100, 60);
    expect(done).toBe(true);
    expect(sc.version).toBe(1);
    expect(sc.brinks.length).toBe(8);
    for (let i = 1; i < sc.brinks.length; i++) expect(sc.brinks[i].d2).toBeGreaterThanOrEqual(sc.brinks[i - 1].d2);
    for (const b of sc.brinks) {
      expect(b.tz).toBeCloseTo(1, 6);
      expect(Math.abs(b.x)).toBeLessThan(2.6);
    }
  });
});

describe('storm light', () => {
  it('visibility is 3.912 / beta', () => {
    expect(visibility(0.025)).toBeCloseTo(156.48, 2);
  });
  it('the key factor never brightens past the clear key and never doubles the table dimming', () => {
    for (const storm of [0, 0.3, 0.7, 1])
      for (const dens of [0, 0.5, 1])
        for (const sc of [0, 0.5, 1]) {
          const { K, apply } = keyFactor(dens, sc, storm);
          expect(K).toBeLessThanOrEqual(1);
          // Final key = table (1 - 0.75 storm) x apply = K x clear key.
          expect(Math.max(1 - 0.75 * storm, 0.25) * apply).toBeCloseTo(K, 9);
        }
  });
  it('density, fog gust and the dust tail behave', () => {
    expect(stormDensity(1, 0)).toBeCloseTo(0.45);
    expect(stormDensity(1, 1)).toBeCloseTo(1);
    expect(fogGustMul(0.5, 0)).toBe(1);
    // A lull opens the view to a third of the table's density, a band nearly doubles it.
    expect(fogGustMul(0, 1)).toBeCloseTo(0.3);
    expect(fogGustMul(1, 1)).toBeCloseTo(1.9);
    expect(tailFog(0)).toBe(1);
    expect(tailFog(1)).toBeCloseTo(3);
    expect(tailWeight(false, 1, Infinity)).toBe(0);
    expect(tailWeight(false, 0, Infinity)).toBe(0);
    expect(tailWeight(false, 0, 130)).toBe(0);
  });
  it('the dust tail is continuous through the end of a storm: the haze never clears and comes back', () => {
    // A 60 s storm sampled at 20 Hz through its ramp-out, its end and the two minutes after.
    const dur = 60;
    const dt = 0.05;
    // Fog the sky would write for an envelope value (clear 2e-4, full storm 3e-2).
    const table = (s) => 2e-4 + (3e-2 - 2e-4) * s;
    let prevW = null;
    let prevFog = null;
    let since = Infinity;
    for (let t = dur * 0.5 + dt; t < dur + 125; t += dt) {
      const storm = stormEnvelope(t, dur);
      if (storm <= 0) since = Number.isFinite(since) ? since + dt : 0;
      const w = tailWeight(true, storm, since);
      const fog = table(storm) * tailFog(w) + (tailFog(w) - 1) * 1.2e-3 * (1 - storm);
      expect(w).toBeGreaterThanOrEqual(0);
      expect(w).toBeLessThanOrEqual(1);
      if (prevW !== null) {
        // No step in the weight (the old tail jumped 0 -> 1 on the frame the storm ended) ...
        expect(Math.abs(w - prevW)).toBeLessThan(0.02);
        // ... and the air only ever clears: fog never rises again after the hold.
        expect(fog).toBeLessThanOrEqual(prevFog * 1.0001);
        // Visibility never jumps by more than 6% in a frame.
        expect(prevFog / fog).toBeLessThan(1.06);
      }
      prevW = w;
      prevFog = fog;
    }
    expect(prevW).toBe(0);
  });
  it('the deposit integrator stays in 0..1', () => {
    let c = 0;
    for (let i = 0; i < 6000; i++) {
      c = stepDeposit(c, i < 3000 ? 1 : 0, 0.1);
      expect(c).toBeGreaterThanOrEqual(0);
      expect(c).toBeLessThanOrEqual(1);
    }
  });
});

describe('blowing-sand sheet', () => {
  it('takes the colour of the sand it runs over', async () => {
    const T = await import('three');
    const { createSaltation } = await import('../src/world/weatherLook/saltation.js');
    const { sampleTerrain } = await import('../src/world/heightfield.js');
    const scene = new T.Scene();
    const camera = new T.PerspectiveCamera();
    const sheet = createSaltation({ scene, camera }, /** @type {any} */ ({ sheetShells: 1, sheetRadius: 100 }));
    const at = (x, z) => {
      camera.position.set(x, 10, z);
      sheet.update({ visible: true, alpha: 0.5 });
      return /** @type {any} */ (scene.getObjectByName('sand-sheet')).material.uniforms.uSheetAlb.value.clone();
    };
    expect(sampleTerrain(2316, 2774).red).toBeGreaterThan(0.9); // Emberfall
    const pale = at(-1350, -1350);
    const red = at(2316, 2774);
    expect(red.g / red.r).toBeLessThan(0.65 * (pale.g / pale.r));
    sheet.dispose();
  });
});
