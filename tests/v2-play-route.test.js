import { describe, it, expect, vi } from 'vitest';
import * as HF from '../src/world/heightfield.js';
import { rideRoom } from '../tools/ride-room.mjs';
import { AI, MOUNT_RANGE, createWormSim } from '../src/worm/wormSim.js';
import { mulberry32 } from '../src/core/rng.js';
import { safeSpot } from '../src/core/save.js';
import { tourOf, runSeconds, BEFORE, MEASURED } from '../tools/route-model.mjs';

vi.setConfig({ testTimeout: 180000 });

const OLD_SITES = [
  ['low-hum', 3208, -3570], ['quiet-tooth', -1636, -4085], ['salt-bell', -4183, 382], ['rib-lantern', -2880, 3057],
  ['ash-choir', 4061, -1073], ['narrow-voice', 24, 4200], ['ember-reed', 2948, 2991],
].map(([id, x, z]) => ({ id, x, z }));

const ring = (s, r, n, fn) => {
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2;
    fn(s.x + Math.cos(a) * r, s.z + Math.sin(a) * r);
  }
};

describe('v2-play: the beacons are nearer and stand well', () => {
  it('each 3.0 to 4.0 km out, in its own region, spread round the camp', () => {
    const ang = [];
    for (const s of HF.BEACON_SITES) {
      const d = Math.hypot(s.x, s.z);
      expect(d).toBeGreaterThan(3000);
      expect(d).toBeLessThan(4000);
      const r = HF.regionAt(s.x, s.z);
      expect(r.id).toBe(s.region);
      expect(r.weights[r.index]).toBeGreaterThan(s.id === 'narrow-voice' ? 0.5 : 0.85);
      ang.push((Math.atan2(s.z, s.x) * 180) / Math.PI);
      for (const o of HF.BEACON_SITES) if (o !== s) expect(Math.hypot(o.x - s.x, o.z - s.z)).toBeGreaterThan(1800);
    }
    ang.sort((a, b) => a - b);
    for (let i = 0; i < ang.length; i++) {
      const gap = i ? ang[i] - ang[i - 1] : ang[0] + 360 - ang[ang.length - 1];
      expect(gap).toBeGreaterThan(30);
    }
  });

  it('stands on the ground: sand all round at its foot, neither buried nor on a pedestal', () => {
    for (const s of HF.BEACON_SITES) {
      ring(s, 45, 16, (x, z) => {
        expect(['sand', 'salt']).toContain(HF.surfaceAt(x, z));
        const under = s.y - HF.heightAt(x, z);
        expect(under).toBeGreaterThan(4);
        expect(under).toBeLessThan(9.5);
      });
      // No cliff where the plinth meets the ground (one site first chosen had an 11 m one).
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2;
        for (let r = 16; r < 75; r += 1) {
          const h = (q) => HF.heightAt(s.x + Math.cos(a) * q, s.z + Math.sin(a) * q);
          expect(Math.abs(h(r + 1) - h(r))).toBeLessThan(0.9);
        }
      }
      // Room for the Waker on more than half of the ground round it; Narrow Voice stands in the
      // mouth of a canyon (the next test looks at the way in and out).
      let open = 0;
      for (const r of [110, 150, 190]) ring(s, r, 16, (x, z) => { if (HF.surfaceAt(x, z) !== 'rock' && HF.rockDistance(x, z) > 60) open++; });
      expect(open / 48).toBeGreaterThan(s.id === 'narrow-voice' ? 0.15 : 0.6);
    }
  });

  it('the Waker can be ridden up to every one from the open sand, turned round and ridden away', () => {
    // It needs a 95 m circle: a pocket of a canyon (the first two spots of Narrow Voice) lets it in
    // and not out. Of the ways it can stand beside the spire, nearly all lead back out in the open;
    // in the canyon mouth of Narrow Voice those side-on or facing out do (29 %), nose-in it scrapes round.
    for (const s of HF.BEACON_SITES) {
      const r = rideRoom(HF, s);
      expect(r.in, s.id).toBeGreaterThan(1900);
      expect(r.away / r.in, s.id).toBeGreaterThan(s.id === 'narrow-voice' ? 0.25 : 0.7);
      expect(r.far, s.id).toBeLessThan(2500);
    }
    // The canyon pocket fails.
    const pocket = rideRoom(HF, { x: -713, z: 3150 });
    expect(pocket.away / Math.max(1, pocket.in)).toBeLessThan(0.1);
  });

  it('Ember Reed is the first and the tour takes in all seven', () => {
    const t = tourOf(HF.BEACON_SITES);
    expect(t.order[0]).toBe('ember-reed');
    expect(new Set(t.order).size).toBe(7);
    expect(t.order).toEqual(tourOf(OLD_SITES).order);
    expect(tourOf(OLD_SITES).total).toBeGreaterThan(26000);
    expect(t.total).toBeGreaterThan(19500);
    expect(t.total).toBeLessThan(21500);
  });
});

describe('v2-play: old saves', () => {
  it('a position on a new spire, or where an old one stood, continues on open ground', () => {
    const w = { surfaceAt: HF.surfaceAt, heightAt: HF.heightAt, normalAt: HF.normalAt };
    for (const s of [...HF.BEACON_SITES, ...OLD_SITES]) {
      for (const [dx, dz] of [[0, 0], [6, -4], [-12, 3]]) {
        const p = safeSpot(w, HF.BEACON_SITES, null, s.x + dx, s.z + dz);
        expect(Math.hypot(p.x - s.x - dx, p.z - s.z - dz)).toBeLessThan(81);
        for (const b of HF.BEACON_SITES) expect(Math.hypot(p.x - b.x, p.z - b.z)).toBeGreaterThanOrEqual(14);
        expect(HF.surfaceAt(p.x, p.z)).not.toBe('water');
        expect(HF.normalAt(p.x, p.z, { x: 0, y: 0, z: 0 }).y).toBeGreaterThan(Math.cos((34 * Math.PI) / 180));
      }
    }
  });
});

describe('v2-play: a first run is about 30 minutes', () => {
  it('by the route model (and 37 to 45 before)', () => {
    const now = runSeconds(tourOf(HF.BEACON_SITES).total, 7);
    expect(now.first / 60).toBeGreaterThan(27);
    expect(now.first / 60).toBeLessThan(32);
    // With the Waker still waiting at half of the beacons he is a little quicker.
    const half = runSeconds(tourOf(HF.BEACON_SITES).total, 7, { called: 0.5 });
    expect(half.first / 60).toBeGreaterThan(27);
    expect(half.first / 60).toBeLessThan(now.first / 60);
    const was = runSeconds(tourOf(OLD_SITES).total, 7, BEFORE);
    expect(was.first / 60).toBeGreaterThan(37);
    expect(was.first / 60).toBeLessThan(45);
  });

  it('the model gives the time of the scripted run within a tenth', () => {
    const { seconds, ...m } = MEASURED;
    const run = runSeconds(tourOf(HF.BEACON_SITES).total, 7, { ...m, start: 0, lessons: 0, finale: 0, chart: 0 });
    expect(Math.abs(run.clean / seconds - 1)).toBeLessThan(0.1);
  });

  it('the wait: a call to hooks in range takes about half a minute, never over a minute', () => {
    const flat = { heightAt: () => 0, rockDistance: () => 600 };
    const cmd = { steer: 0, throttle: 0, surge: false, breach: false, roar: false };
    const DT = 1 / 20;
    const times = [];
    for (let seed = 1; seed <= 12; seed++) {
      const rng = mulberry32(seed);
      const sim = createWormSim(flat, rng);
      const p = { x: 0, z: 0 };
      const a = rng() * Math.PI * 2;
      const d = AI.SPAWN_MIN + rng() * (AI.SPAWN_MAX - AI.SPAWN_MIN);
      sim.setTarget(0, 0);
      sim.spawn(Math.sin(a) * d, Math.cos(a) * d, a + Math.PI, { phase: 'approach', emergence: 0.12, speed: AI.V_FAR });
      let passed = -1;
      let t = 0;
      for (; t < 120; t += DT) {
        const s = sim.state;
        const dx = s.saddle[0] - p.x;
        const dz = s.saddle[2] - p.z;
        const l = Math.hypot(dx, dz);
        const near = Math.hypot(l, s.saddle[1]);
        const phaseOk = s.phase === 'circle' || (s.phase === 'approach' && s.sub === 'pass');
        if (phaseOk && near <= MOUNT_RANGE && s.emergence >= 0.35 && s.speed <= 14 && s.rear < 0.05) break;
        if (passed < 0 && Math.hypot(s.x - p.x, s.z - p.z) < AI.PASS_NEAR) passed = t;
        // He watches it go by, then walks for the saddle.
        if (passed >= 0 && t > passed + 12) {
          p.x += (dx / l) * 3.5 * DT;
          p.z += (dz / l) * 3.5 * DT;
          sim.setTarget(p.x, p.z);
        }
        sim.step(DT, cmd);
      }
      times.push(t);
    }
    times.sort((x, y) => x - y);
    expect(times[6]).toBeLessThan(36);
    expect(times[11]).toBeLessThan(60);
  });
});
