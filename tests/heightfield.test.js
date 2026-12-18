import { describe, it, expect } from 'vitest';
import {
  heightAt,
  normalAt,
  surfaceAt,
  rockDistance,
  regionAt,
  sampleTerrain,
  BEACON_SITES,
  FIRST_CAMP,
  CHART_HALF,
  ROCK_SEARCH_MAX,
  REGIONS,
  WATER_LEVEL,
} from '../src/world/heightfield.js';

/** Deterministic pseudo-random points inside the chart. */
function points(n, seed = 1) {
  const pts = [];
  let s = seed;
  for (let i = 0; i < n; i++) {
    s = (s * 16807) % 2147483647;
    const x = ((s / 2147483647) * 2 - 1) * CHART_HALF;
    s = (s * 16807) % 2147483647;
    const z = ((s / 2147483647) * 2 - 1) * CHART_HALF;
    pts.push([x, z]);
  }
  return pts;
}

describe('heightfield', () => {
  it('is deterministic', () => {
    for (const [x, z] of points(300)) {
      expect(heightAt(x, z)).toBe(heightAt(x, z));
    }
  });

  it('is finite and bounded everywhere, including beyond the chart', () => {
    for (const [x, z] of points(3000, 7)) {
      for (const k of [1, 2.5]) {
        const h = heightAt(x * k, z * k);
        expect(Number.isFinite(h)).toBe(true);
        expect(h).toBeGreaterThan(-120);
        expect(h).toBeLessThan(320);
      }
    }
  });

  it('is continuous with bounded slope', () => {
    const step = 0.25;
    let maxStep = 0;
    for (const [x, z] of points(1500, 3)) {
      const h0 = heightAt(x, z);
      const hx = heightAt(x + step, z);
      const hz = heightAt(x, z + step);
      maxStep = Math.max(maxStep, Math.abs(hx - h0), Math.abs(hz - h0));
    }
    // Cliff risers can be near vertical but never a jump: < 8 m per 25 cm.
    expect(maxStep).toBeLessThan(8);
  });

  it('dune fields stay walkable-ish: typical sand slope under the slip-face limit', () => {
    const n = { x: 0, y: 0, z: 0 };
    let steep = 0;
    let count = 0;
    for (const [x, z] of points(2000, 11)) {
      if (surfaceAt(x, z) !== 'sand') continue;
      normalAt(x, z, n);
      count++;
      if (n.y < Math.cos((40 * Math.PI) / 180)) steep++;
    }
    expect(count).toBeGreaterThan(500);
    expect(steep / count).toBeLessThan(0.03);
  });

  it('normalAt returns a unit vector into the given object', () => {
    const out = { x: 0, y: 0, z: 0 };
    expect(normalAt(120, -340, out)).toBe(out);
    expect(Math.hypot(out.x, out.y, out.z)).toBeCloseTo(1, 6);
    expect(out.y).toBeGreaterThan(0);
  });

  it('First Camp is a raised rock shelf at the origin', () => {
    expect(FIRST_CAMP.x).toBe(0);
    expect(FIRST_CAMP.z).toBe(0);
    expect(surfaceAt(0, 0)).toBe('rock');
    expect(rockDistance(0, 0)).toBe(0);
    expect(FIRST_CAMP.y).toBeCloseTo(heightAt(0, 0), 6);
    // Higher than the surrounding sand apron so the erg is in view.
    expect(FIRST_CAMP.y - heightAt(400, 0)).toBeGreaterThan(25);
    expect(regionAt(0, 0).id).toBe('erg');
  });

  it('places seven beacons, one per outer region, on rock plinths inside the chart', () => {
    expect(BEACON_SITES.length).toBe(7);
    const regions = new Set();
    const names = ['Low Hum', 'Quiet Tooth', 'Salt Bell', 'Rib Lantern', 'Ash Choir', 'Narrow Voice', 'Ember Reed'];
    for (const s of BEACON_SITES) {
      expect(names).toContain(s.name);
      expect(Math.abs(s.x)).toBeLessThanOrEqual(CHART_HALF);
      expect(Math.abs(s.z)).toBeLessThanOrEqual(CHART_HALF);
      const d = Math.hypot(s.x, s.z);
      expect(d).toBeGreaterThanOrEqual(1500);
      expect(d).toBeLessThanOrEqual(5000);
      expect(surfaceAt(s.x, s.z)).toBe('rock');
      expect(regionAt(s.x, s.z).id).toBe(s.region);
      // The plinth really raises the ground: top at y, several metres above the sand nearby.
      expect(heightAt(s.x, s.z)).toBeGreaterThan(s.y - 1.5);
      expect(heightAt(s.x + 70, s.z)).toBeLessThan(s.y - 3);
      regions.add(s.region);
    }
    expect(regions.size).toBe(7);
    expect(regions.has('erg')).toBe(false);
  });

  it('every region appears inside the chart', () => {
    const seen = new Set();
    for (const [x, z] of points(4000, 5)) seen.add(regionAt(x, z).id);
    for (const r of REGIONS) expect(seen.has(r.id)).toBe(true);
  });

  it('region weights sum to one', () => {
    for (const [x, z] of points(200, 9)) {
      const r = regionAt(x, z);
      let s = 0;
      for (const w of r.weights) s += w;
      expect(s).toBeCloseTo(1, 6);
    }
  });

  it('surfaceAt and rockDistance agree', () => {
    let rockSeen = 0;
    for (const [x, z] of points(250, 13)) {
      const s = surfaceAt(x, z);
      const d = rockDistance(x, z);
      expect(d).toBeGreaterThanOrEqual(0);
      expect(d).toBeLessThanOrEqual(ROCK_SEARCH_MAX);
      if (s === 'rock') {
        rockSeen++;
        expect(d).toBe(0);
      } else {
        expect(d).toBeGreaterThan(0);
        if (d < ROCK_SEARCH_MAX) {
          // Some point at about that distance really is rock.
          let found = false;
          for (let k = 0; k < 64 && !found; k++) {
            const a = (k / 64) * Math.PI * 2;
            for (const f of [0.98, 1, 1.05]) {
              if (surfaceAt(x + Math.cos(a) * d * f, z + Math.sin(a) * d * f) === 'rock') found = true;
            }
          }
          expect(found).toBe(true);
          // And nothing much closer is rock (approximate: check 30% of the distance).
          for (let k = 0; k < 16; k++) {
            const a = (k / 16) * Math.PI * 2;
            expect(surfaceAt(x + Math.cos(a) * d * 0.3, z + Math.sin(a) * d * 0.3)).not.toBe('rock');
          }
        }
      }
    }
    expect(rockSeen).toBeGreaterThan(5);
  });

  it('has water only in Tharn Hollow, below the water level', () => {
    const t = REGIONS.find((r) => r.id === 'tharn');
    expect(t).toBeTruthy();
    const s = sampleTerrain(3700, -3700);
    expect(s.h).toBeLessThan(WATER_LEVEL);
    expect(surfaceAt(3700, -3700)).toBe('water');
    for (const [x, z] of points(500, 17)) {
      if (surfaceAt(x, z) === 'water') expect(regionAt(x, z).id).toBe('tharn');
    }
  });

  it('has a salt pan in the west', () => {
    expect(surfaceAt(-4700, 300)).toBe('salt');
  });

  it('has no true height steps: any jump shrinks when the interval is bisected', () => {
    // Scan lines through dune country (star dune outlines, butte aprons, region borders).
    let lines = 0;
    for (const [x0, z0] of points(60, 23)) {
      lines++;
      const ang = (x0 * 0.001 + z0 * 0.0007) % (Math.PI * 2);
      const dx = Math.cos(ang);
      const dz = Math.sin(ang);
      let hp = heightAt(x0, z0);
      for (let i = 1; i <= 3000; i++) {
        const h = heightAt(x0 + dx * i * 0.5, z0 + dz * i * 0.5);
        if (Math.abs(h - hp) > 0.3) {
          let lo = (i - 1) * 0.5;
          let hi = i * 0.5;
          let hlo = hp;
          let hhi = h;
          for (let k = 0; k < 24; k++) {
            const m = 0.5 * (lo + hi);
            const hm = heightAt(x0 + dx * m, z0 + dz * m);
            if (Math.abs(hm - hlo) > Math.abs(hhi - hm)) {
              hi = m;
              hhi = hm;
            } else {
              lo = m;
              hlo = hm;
            }
          }
          // 0.5 m / 2^24 apart: a continuous surface differs by far less than 5 cm.
          expect(Math.abs(hhi - hlo)).toBeLessThan(0.05);
        }
        hp = h;
      }
    }
    expect(lines).toBe(60);
  });

  it('every beacon plinth can be walked up from the sand (slope under 38 degrees)', () => {
    const n = { x: 0, y: 0, z: 0 };
    const limit = Math.cos((38 * Math.PI) / 180);
    for (const s of BEACON_SITES) {
      let walkable = 0;
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        let ok = true;
        for (let r = 60; r >= 0 && ok; r -= 0.25) {
          normalAt(s.x + Math.cos(a) * r, s.z + Math.sin(a) * r, n);
          if (n.y < limit) ok = false;
        }
        if (ok) walkable++;
      }
      expect(walkable).toBeGreaterThan(0);
    }
  });

  it('the First Camp ramp is walkable both ways (a straight path under 36 degrees)', () => {
    const n = { x: 0, y: 0, z: 0 };
    const limit = Math.cos((36 * Math.PI) / 180);
    let ok = false;
    for (let deg = 214; deg <= 254 && !ok; deg += 4) {
      const a = (deg * Math.PI) / 180;
      let pathOk = true;
      for (let r = 0; r <= 330 && pathOk; r += 0.5) {
        normalAt(Math.cos(a) * r, Math.sin(a) * r, n);
        if (n.y < limit) pathOk = false;
      }
      // The path really leaves the shelf: it ends well below the camp top.
      if (pathOk && heightAt(Math.cos(a) * 330, Math.sin(a) * 330) < FIRST_CAMP.y - 25) ok = true;
    }
    expect(ok).toBe(true);
  });
});
