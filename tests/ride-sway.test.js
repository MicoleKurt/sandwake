// v3 rider: the real Caller and the real hook rig on the real Waker simulation (no renderer).
import { describe, it, expect, beforeAll } from 'vitest';
import { WORM, createWormSim } from '../src/worm/wormSim.js';
import { padPoint, padLift, saddleHeave, PAD_S0, PAD_S1 } from '../src/rideRig/footing.js';
import { createSway, stepSway } from '../src/rideRig/rideSway.js';
import { rideTrack, dunes } from './helpers/rideTrack.js';
import { dismountTrack } from './helpers/dismountTrack.js';

const amp = (rows, k) => Math.max(...rows.map((r) => r[k])) - Math.min(...rows.map((r) => r[k]));
const mean = (rows, k) => rows.reduce((a, r) => a + r[k], 0) / rows.length;

describe('the pad under his boots', () => {
  it('both boots stand on the flat of the pad, and it heaves with the swell', () => {
    for (const [x, z] of [[-0.29, -0.2], [0.29, 0.24]]) {
      expect(WORM.SADDLE_S + z).toBeGreaterThan(PAD_S0 + 0.3);
      expect(WORM.SADDLE_S + z).toBeLessThan(PAD_S1 - 0.3);
      expect(padLift(WORM.SADDLE_S + z, x / 20)).toBeGreaterThan(0.24);
    }
  });
});

describe('riding: boots, lean, knees', () => {
  /** @type {Record<number, any[]>} */
  const T = {};
  beforeAll(async () => {
    for (const fps of [20, 60, 144]) T[fps] = await rideTrack(fps);
  }, 240000);

  it('the soles stay on the pad: no gap, no slide, no boot through it, at any frame rate', () => {
    for (const fps of [20, 60, 144]) {
      for (const r of T[fps]) {
        for (const k of ['L', 'R']) {
          expect(Math.abs(r[`gap${k}`]), `${fps} fps, ${r.t.toFixed(2)} s, ${k}`).toBeLessThan(0.012);
          expect(r[`slide${k}`]).toBeLessThan(0.015);
          expect(r[`tilt${k}`]).toBeLessThan(0.03);
        }
      }
    }
  });

  it('he faces along the back and looks into the bend', () => {
    for (const r of T[60]) expect(r.face).toBeLessThan(0.01);
    const left = T[60].filter((r) => r.t > 5 && r.t < 6);
    const right = T[60].filter((r) => r.t > 9 && r.t < 10);
    expect(mean(left, 'look')).toBeGreaterThan(0.1);
    expect(mean(right, 'look')).toBeLessThan(-0.1);
  });

  it('leans to the inside of the bend, hips toward that leg', () => {
    const left = T[60].filter((r) => r.t > 5 && r.t < 6);
    const right = T[60].filter((r) => r.t > 9.3 && r.t < 10);
    expect(mean(left, 'pelX')).toBeLessThan(-0.08);
    expect(mean(right, 'pelX')).toBeGreaterThan(0.08);
    expect(mean(left, 'chestX')).toBeLessThan(mean(left, 'pelX'));
    expect(mean(right, 'chestX')).toBeGreaterThan(mean(right, 'pelX'));
  });

  it('the knees work all the time, deepest at a landing, and he is thrown back when it surges', () => {
    const cruise = T[60].filter((r) => r.t > 1 && r.t < 3);
    expect(amp(cruise, 'pelY')).toBeGreaterThan(0.08);
    expect(amp(cruise, 'pelY')).toBeLessThan(0.4);
    const land = T[60].filter((r) => r.landed);
    expect(land.length).toBeGreaterThan(10);
    expect(Math.min(...land.map((r) => r.pelY))).toBeLessThan(Math.min(...cruise.map((r) => r.pelY)) - 0.05);
    const before = T[60].filter((r) => r.t > 11.5 && r.t < 12);
    const surge = T[60].filter((r) => r.t > 12.1 && r.t < 13);
    expect(Math.max(...surge.map((r) => r.pelZ))).toBeGreaterThan(mean(before, 'pelZ') + 0.06);
  });

  it('gives the same ride at 20, 60 and 144 fps, without jitter', () => {
    const at = (rows, t, k) => {
      const i = rows.findIndex((r) => r.t >= t);
      return rows[i][k];
    };
    for (const fps of [20, 144]) {
      for (const [k, tol] of [['pelX', 0.07], ['pelY', 0.09]]) {
        let e = 0;
        let n = 0;
        for (let t = 1; t < 14; t += 0.25) {
          e += Math.abs(at(T[fps], t, k) - at(T[60], t, k));
          n++;
        }
        expect(e / n, `${k} at ${fps} fps`).toBeLessThan(tol);
      }
    }
    // No single-frame snap of the hips over the pad at 144 fps (metres per frame).
    for (let i = 2; i < T[144].length; i++) {
      for (const k of ['pelX', 'pelY', 'pelZ']) expect(Math.abs(T[144][i][k] - T[144][i - 1][k])).toBeLessThan(0.02);
    }
  });

  it('never repeats like a machine', () => {
    const S = createSway();
    const X = { x: 1, y: 0, z: 0 };
    const Y = { x: 0, y: 1, z: 0 };
    const Z = { x: 0, y: 0, z: 1 };
    const p = { x: 0, y: 0, z: 0 };
    const v = [];
    for (let i = 0; i < 60 * 40; i++) {
      p.z -= 32 / 60;
      stepSway(S, 1 / 60, p, X, Y, Z, 0.42, 0);
      v.push(S.side);
    }
    for (let lag = 60; lag < 600; lag += 5) {
      let d = 0;
      for (let i = 600; i < 1800; i++) d += Math.abs(v[i] - v[i + lag]);
      expect(d / 1200).toBeGreaterThan(0.002);
    }
  });

  it('stays bounded under a violent back and forgets a teleport', () => {
    const S = createSway();
    const X = { x: 1, y: 0, z: 0 };
    const Y = { x: 0, y: 1, z: 0 };
    const Z = { x: 0, y: 0, z: 1 };
    const p = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < 400; i++) {
      p.y = 3 * Math.sin(i * 1.7);
      p.x = 2 * Math.sin(i * 2.3);
      stepSway(S, 1 / 20, p, X, Y, Z, 1, 1);
      expect(S.heave).toBeGreaterThan(-0.28);
      expect(S.heave).toBeLessThan(0.11);
      expect(Math.abs(S.lat)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(S.side)).toBeLessThan(0.18);
    }
    p.x += 5000;
    stepSway(S, 1 / 60, p, X, Y, Z, 0, 0);
    expect(Math.abs(S.heave)).toBeLessThan(0.03);
    expect(Math.abs(S.lat)).toBeLessThan(0.02);
  });
});

it('getting on and off: no jump of the hips onto or off the pad', async () => {
  const from = { x: 0, y: 3, z: 0 };
  const D = { side: 1, k: 0, root: null, up: null };
  const rows = await rideTrack(60, {
    seconds: 3.5,
    stage(t, ctx, w) {
      const R = ctx.state.ride;
      const P = ctx.state.player.position;
      if (t < 1) {
        // The end of the flight: down to the seat, as ride.js flies him.
        ctx.state.mode = 'mounting';
        R.phase = 'mounting';
        R.mountT = Math.min(1, Math.max(0, t));
        const k = (1 - R.mountT) ** 2;
        P.x += from.x * k;
        P.y += from.y * k;
        P.z += from.z * k;
      } else if (t < 2.5) {
        ctx.state.mode = 'riding';
        R.phase = 'riding';
      } else {
        R.phase = 'dismounting';
        D.k = Math.min(0.26, (t - 2.5) / 1.55);
        // ride.js keeps his boots on the drawn hide.
        D.root = padPoint(ctx.systems.worm.spine, 0, 0, { x: 0, y: 0, z: 0 });
        D.up = w.saddleUp;
        R.dismount = D;
        R.t = t - 2.5;
      }
    },
  });
  for (let i = 10; i < rows.length; i++) {
    for (const k of ['pelX', 'pelY', 'pelZ']) {
      expect(Math.abs(rows[i][k] - rows[i - 1][k]), `${k} at ${rows[i].t.toFixed(2)} s`).toBeLessThan(0.11);
    }
  }
}, 120000);

describe('the back does not twitch under his boots', () => {
  it('each boot spot moves smoothly across the back, into a turn and over the place it was spawned', () => {
    for (const v of [8, 20, 32]) {
      const sim = createWormSim({ heightAt: dunes, rockDistance: () => 500 }, () => 0.5);
      sim.spawn(0, 0, 0, { phase: 'circle', emergence: 0.5, speed: v, center: { x: 100, z: 0 } });
      sim.setRidden(true);
      const s = sim.state;
      s.vSet = v;
      const cmd = { steer: 0, throttle: 0, surge: false, breach: false, roar: false };
      const p = { x: 0, y: 0, z: 0 };
      const last = [NaN, NaN];
      for (let i = 0; i < 60 * 14; i++) {
        cmd.steer = i > 120 && i < 300 ? 1 : i > 360 && i < 540 ? -1 : 0;
        sim.step(1 / 60, cmd);
        sim.drainEvents(() => {});
        const [fx, fy, fz] = s.saddleFwd;
        const [ux, uy, uz] = s.saddleUp;
        for (const k of [0, 1]) {
          padPoint(sim.spine, k ? 0.29 : -0.29, k ? 0.24 : -0.2, p);
          const x = (p.x - s.saddle[0]) * (fy * uz - fz * uy) + (p.y - s.saddle[1]) * (fz * ux - fx * uz) + (p.z - s.saddle[2]) * (fx * uy - fy * ux);
          // It was up to 0.06 m here and 0.14 m in the game.
          if (i > 30) expect(Math.abs(x - last[k]), `${v} m/s, ${(i / 60).toFixed(2)} s`).toBeLessThan(0.006);
          last[k] = x;
        }
      }
    }
  });
});

describe('getting off: weight on the hide', () => {
  it('no ankle, knee or hip goes into the hide, and no knee snaps, down to the first steps', async () => {
    for (const [side, wait] of [[1, 2], [-1, 2.6], [1, 3.1]]) {
      const rows = await dismountTrack(side, wait);
      expect(rows.some((r) => r.phase === 'dismounting')).toBe(true);
      expect(rows[rows.length - 1].mode).toBe('foot');
      for (let i = 1; i < rows.length; i++) {
        const r = rows[i];
        const at = `side ${side}, ${r.t.toFixed(2)} s`;
        for (const k of ['L', 'R']) {
          if (r.phase === 'dismounting') {
            expect(r[`ankle${k}`], at).toBeGreaterThan(0.06);
            expect(r[`knee${k}`], at).toBeGreaterThan(0.15);
            expect(r[`hip${k}`], at).toBeGreaterThan(0.12);
          }
          expect(Math.abs(r[`bend${k}`] - rows[i - 1][`bend${k}`]), at).toBeLessThan(18);
        }
      }
    }
  }, 120000);
});

it('saddleHeave is the live radius over the rest one', () => {
  const N = WORM.NODE;
  const sp = new Float32Array(N * 4 * 3);
  const i = WORM.SADDLE_S / WORM.DS;
  for (let k = 0; k < N; k++) {
    sp[k * 4 + 3] = 19 * 1.02;
    sp[(N + k) * 4 + 2] = 1;
    sp[(2 * N + k) * 4 + 1] = 1;
  }
  expect(saddleHeave(sp)).toBeCloseTo(0.94 * 19 * 0.02, 4);
  const o = { x: 0, y: 0, z: 0 };
  padPoint(sp, 0, 0, o);
  expect(o.y).toBeCloseTo((0.94 * (19 + padLift(76, 0))) * 1.02, 3);
  expect(i).toBe(38);
});
