/**
 * v2-play part 3 (docs/notes/v2-play.md section 3): paces, the walk-run latch, sway and list,
 * starts and stops, arms, shoulders against hips, turning, landing, sand.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  BRAKE, INITIATE, LAND, LATCH, LEG, SAND_SINK, STANCE, SWING, armPose, chestLag, createFeet, createFeetInput, createParams, gaitParams,
  listCurve, pelYawAmp, pelvisBase, pelvisCurve, sandSink, stepCritical, stepLatch, stepSpring, swayCurve, terrainParams, updateFeet,
} from '../src/player/body/gait.js';
import { ACCEL, PACE, approachVelocity, approachYaw, paceSpeed } from '../src/player/player.js';

const DEG = 180 / Math.PI;
const SAND = 0.85;
const P = createParams();

describe('v2-play motion: paces', () => {
  it('keyboard: a 3.5 m/s jog, a 7 m/s run, a 1.6 m/s walk on sand', () => {
    const st = { jog: false };
    expect(paceSpeed(1, false, false, st) * SAND).toBeCloseTo(3.49, 1);
    expect(paceSpeed(1, true, false, st) * SAND).toBeCloseTo(6.97, 1);
    expect(paceSpeed(1, false, true, st) * SAND).toBeCloseTo(1.57, 1);
    // The run wins over the walk toggle while Shift is held.
    expect(paceSpeed(1, true, true, st)).toBe(PACE.run);
    expect(paceSpeed(0, true, false, st)).toBe(0);
  });

  it('a stick picks a pace: never a steady speed between the walk and the jog, monotone, no chatter', () => {
    const st = { jog: false };
    let last = 0;
    for (let a = 0.02; a <= 1.0001; a += 0.01) {
      const v = paceSpeed(a, false, false, st);
      expect(v).toBeGreaterThanOrEqual(last - 1e-9);
      expect(v > PACE.walk + 1e-9 && v < 2.6).toBe(false);
      last = v;
    }
    expect(last).toBeCloseTo(PACE.jog, 6);
    // A thumb trembling round the threshold keeps the pace it has.
    const jog = { jog: true };
    const walk = { jog: false };
    for (const a of [0.54, 0.56, 0.53, 0.57]) {
      expect(paceSpeed(a, false, false, jog)).toBeGreaterThanOrEqual(PACE.jogMin);
      expect(paceSpeed(a, false, false, walk)).toBeLessThanOrEqual(PACE.walk);
    }
  });
});

describe('v2-play motion: walk and run', () => {
  it('a 0 - 4 - 0 m/s ramp crosses once each way, up at 2.2 and down at 1.9, mixed within 0.35 s', () => {
    const st = { on: false, w: 0 };
    const dt = 1 / 120;
    let up = NaN;
    let down = NaN;
    let flips = 0;
    let mix = 0;
    let worstMix = 0;
    let was = false;
    for (let t = 0; t < 8; t += dt) {
      const v = t < 4 ? t : 8 - t;
      stepLatch(st, v, dt);
      if (st.on !== was) {
        flips++;
        if (st.on) up = v;
        else down = v;
        was = st.on;
      }
      mix = st.w > 0.05 && st.w < 0.95 ? mix + dt : 0;
      worstMix = Math.max(worstMix, mix);
      gaitParams(v, P, st.w);
      if (v > 1.2 && (st.w === 0 || st.w === 1)) {
        let lo = 9;
        let hi = -9;
        for (let k = 0; k < 64; k++) {
          const y = pelvisCurve(k / 64, P);
          lo = Math.min(lo, y);
          hi = Math.max(hi, y);
        }
        expect(hi - lo, `bob at ${v.toFixed(2)}`).toBeGreaterThan(0.025);
      }
    }
    expect(flips).toBe(2);
    expect(Math.abs(up - LATCH.up)).toBeLessThan(0.05);
    expect(Math.abs(down - LATCH.down)).toBeLessThan(0.05);
    expect(worstMix).toBeLessThan(0.35);
  });

  it('at 2.0 m/s both a walk (double support) and a run (flight) exist, and nothing between', () => {
    gaitParams(2, P, 0);
    expect(P.beta).toBeGreaterThan(0.5);
    gaitParams(2, P, 1);
    expect(P.beta).toBeLessThan(0.45);
  });

  it('cadence: an unhurried 108 at a 1.4 m/s walk (long strides), then the reference: 170 and 205 steps a minute at 3.5 and 7 m/s', () => {
    for (const [v, spm] of [[1.4, 108], [3.5, 170], [7, 205]]) {
      gaitParams(v, P);
      // The rig is 1.015 of its tables in the world.
      expect(Math.abs((60 * P.cadence) / 1.015 / spm - 1), `${v} m/s`).toBeLessThan(0.04);
    }
  });

  it('sway and list are one sine a stride: left the mirror of right, no step at a strike', () => {
    for (const v of [1.4, 3.5, 7]) {
      gaitParams(v, P);
      const dPhi = P.cadence / 2 / 60;
      const sway = (v < 2 ? 0.0195 : 0.012) * 1000;
      const list = (v < 2 ? 0.075 : 0.03) * DEG;
      for (let k = 0; k < 240; k++) {
        const u = k / 240;
        expect(swayCurve(u + 0.5, P.beta)).toBeCloseTo(-swayCurve(u, P.beta), 6);
        expect(listCurve(u + 0.5)).toBeCloseTo(-listCurve(u), 6);
        expect(Math.abs(swayCurve(u + dPhi, P.beta) - swayCurve(u, P.beta)) * sway).toBeLessThan(v < 2 ? 2 : 2.3);
        expect(Math.abs(listCurve(u + dPhi) - listCurve(u)) * list).toBeLessThan(0.45);
      }
      // Over the left foot in the middle of its stance.
      expect(swayCurve(P.beta / 2, P.beta)).toBeCloseTo(-1, 6);
    }
  });

  it('the shoulders lag the hips: 100 to 120 degrees at a walk, 180 at a run, 6 to 13 degrees of twist', () => {
    expect(chestLag(1.5, 0) * 360).toBeGreaterThan(100);
    expect(chestLag(1.5, 0) * 360).toBeLessThan(120);
    expect(chestLag(3.5, 1) * 360).toBeCloseTo(180, 6);
    let lo = 9;
    let hi = -9;
    for (let k = 0; k < 360; k++) {
      const a = (2 * Math.PI * k) / 360;
      const d = pelYawAmp(1.4) * (Math.cos(a) - 0.85 * Math.cos(a - 2 * Math.PI * chestLag(1.4, 0))) * DEG;
      lo = Math.min(lo, d);
      hi = Math.max(hi, d);
    }
    expect(hi - lo).toBeGreaterThan(6);
    expect(hi - lo).toBeLessThan(13);
  });
});

describe('v2-play motion: arms', () => {
  const a = { sh: 0, el: 0, out: 0, twist: 0, wr: 0, q: 0 };
  const arc = (v, side) => {
    gaitParams(v, P);
    let lo = 9;
    let hi = -9;
    let el = 0;
    let shAt = 0;
    let elAt = 0;
    let elHi = -9;
    for (let k = 0; k < 400; k++) {
      armPose(k / 400, v, side, P.r, a, P.beta);
      if (a.sh > hi) shAt = k / 400;
      hi = Math.max(hi, a.sh);
      lo = Math.min(lo, a.sh);
      el += a.el / 400;
      if (a.el > elHi) {
        elHi = a.el;
        elAt = k / 400;
      }
    }
    return { arc: (hi - lo) * DEG, el: el * DEG, lag: (elAt - shAt + 1) % 1 };
  };
  it('arcs of 26 to 32, 44 to 58 and 72 to 90 degrees; elbows near 90 at a run', () => {
    for (const [v, lo, hi] of [[1.4, 26, 32], [3.5, 44, 58], [7, 72, 90]]) {
      const m = (arc(v, 1).arc + arc(v, -1).arc) / 2;
      expect(m, `${v} m/s`).toBeGreaterThan(lo);
      expect(m, `${v} m/s`).toBeLessThan(hi);
    }
    for (const v of [3.5, 7]) {
      expect(arc(v, 1).el).toBeGreaterThan(80);
      expect(arc(v, 1).el).toBeLessThan(100);
    }
    expect(arc(1.4, 1).el).toBeLessThan(20);
  });

  it('the forearm follows the upper arm by an eighth of a cycle; the sides differ by 5 to 15 percent', () => {
    for (const v of [1.4, 3.5, 7]) {
      const R = arc(v, 1);
      const L = arc(v, -1);
      expect(R.lag).toBeCloseTo(0.12, 1);
      const d = Math.abs(R.arc - L.arc) / ((R.arc + L.arc) / 2);
      expect(d).toBeGreaterThan(0.05);
      expect(d).toBeLessThan(0.15);
    }
  });

  it('hung as a pendulum they swing on after a stop and settle within 1.5 s', () => {
    const st = { x: 0, v: 0 };
    for (let t = 0; t < 0.4; t += 1 / 60) stepSpring(st, 0.17, 1 / 60, 6.5, 0.4);
    let over = 0;
    for (let t = 0; t < 1.5; t += 1 / 60) over = Math.min(over, stepSpring(st, 0, 1 / 60, 6.5, 0.4));
    expect(over).toBeLessThan(-0.02);
    expect(Math.abs(st.x)).toBeLessThan(0.01);
  });
});

/** Drive the feet with the player's own kinematics along -Z; `wish(t)` is the wanted speed. */
function live(wish, T, hz, opts = {}) {
  const F = createFeet();
  const I = createFeetInput();
  const p = createParams();
  const K = { kStep: 1, slopeLean: 0, base: 0, arms: 1, armsOut: 0 };
  const st = { on: false, w: 0 };
  I.S = 1.015;
  I.sand = !!opts.sand;
  I.slip = I.sand;
  if (opts.idle) for (const s of [-1, 1]) Object.assign(I.idle[s], opts.idle[s]);
  I.loadSide = opts.loadSide ?? 0;
  const vel = { x: 0, z: 0 };
  let vg = 0;
  let vm = 0;
  let vyAir = 0;
  const dt = 1 / hz;
  const brake = opts.brake ?? ACCEL.brake;
  for (let t = dt; t < T; t += dt) {
    const w = wish(t);
    approachVelocity(vel, 0, -w, true, false, dt, brake);
    const v = Math.hypot(vel.x, vel.z);
    I.z += vel.z * dt;
    vm += (v - vm) * (1 - Math.exp(-10 * dt));
    vg += (vm - vg) * (1 - Math.exp(-6 * dt));
    gaitParams(vg, p, stepLatch(st, v, dt));
    terrainParams(p, 0, I.sand, false, K);
    I.dt = dt;
    I.ds = v * dt;
    I.v = vm;
    I.vg = vg;
    I.vStop = v;
    I.decel = brake;
    I.go = w > 0.3;
    I.stop = w < 0.3 && v > 0.05;
    I.m = vm > 0.25 ? 1 : 0;
    I.onGround = opts.air ? !opts.air(t) : true;
    if (!I.onGround) vyAir += dt;
    I.pelY = pelvisCurve(F.Phi % 1, p, K.base);
    updateFeet(F, I, p, null);
    opts.onFrame?.(F, I, p, t, v);
  }
  return { F, I, v: Math.hypot(vel.x, vel.z) };
}

describe('v2-play motion: starts, stops and landings', () => {
  it('no foot lifts in the first 0.15 s of a start (or 0.1 m of travel), then the unloaded foot goes first', () => {
    // At rest: the weight on the right foot, the left ahead and out.
    const idle = { [-1]: { x: -0.135, f: 0.1 }, [1]: { x: 0.105, f: -0.02 } };
    for (const hz of [30, 60, 144]) {
      let first = NaN;
      let side = 0;
      let moved = 0;
      const p0 = {};
      live(() => 3.49, 1, hz, {
        idle,
        loadSide: 1,
        onFrame: (F, I, p, t) => {
          for (const s of [-1, 1]) {
            const f = F.feet[s];
            if (!Number.isNaN(first)) continue;
            if (f.mode === SWING) {
              first = t;
              side = s;
            } else {
              if (p0[s] !== undefined) moved = Math.max(moved, Math.abs(f.lz - p0[s]));
              p0[s] = f.lz;
            }
          }
          if (Number.isNaN(first)) expect(F.standSide).toBe(1);
        },
      });
      expect(first).toBeGreaterThanOrEqual(INITIATE.hold - 1.5 / hz);
      expect(first).toBeLessThan(INITIATE.hold + 0.08);
      expect(side).toBe(-1);
      expect(moved).toBe(0);
    }
  });

  it('stopping from a run: strides that strike ahead, then timed steps with a foot always down, standing within 0.4 s of the stop', () => {
    for (const sand of [false, true]) {
      for (const v0 of [1.57, 3.49, 6.97]) {
        for (const hz of [30, 60]) {
          let air = 0;
          let stood = NaN;
          let slide = 0;
          const locks = {};
          live((t) => (t < 3 ? v0 : 0), 5.2, hz, {
            sand,
            onFrame: (F, I, p, t, v) => {
              const down = [-1, 1].filter((s) => F.feet[s].mode === STANCE);
              if (t > 3 && v < 2 && !down.length) air++;
              if (v === 0 && down.length === 2 && Number.isNaN(stood)) stood = t;
              for (const s of [-1, 1]) {
                const f = F.feet[s];
                if (f.mode === STANCE && locks[s] !== undefined) slide = Math.max(slide, Math.abs(f.lz - locks[s]));
                locks[s] = f.mode === STANCE ? f.lz : undefined;
              }
            },
          });
          const tag = `sand ${sand} v ${v0} ${hz} Hz`;
          expect(air, tag).toBe(0);
          expect(stood - (3 + v0 / ACCEL.brake), tag).toBeLessThan(0.4);
          if (!sand) expect(slide, tag).toBeLessThan(1e-9);
        }
      }
    }
  });

  it('F pressed at a run plants him: under 1.5 m/s within 0.45 s on sand', () => {
    const vel = { x: 0, z: -PACE.run * SAND };
    let t = 0;
    while (Math.hypot(vel.x, vel.z) > 1.5) {
      approachVelocity(vel, 0, 0, true, false, 1 / 60, ACCEL.call);
      t += 1 / 60;
    }
    expect(t).toBeLessThanOrEqual(0.45);
    expect(BRAKE.call).toBe(ACCEL.call);
    expect(BRAKE.decel).toBe(ACCEL.brake);
  });

  it('a running jump lands on feet under him, toes first, flat 0.1 s later', () => {
    let z0 = NaN;
    let checked = 0;
    live(() => 3.49, 3, 60, {
      air: (t) => t > 1.5 && t < 2.05,
      onFrame: (F, I, p, t) => {
        if (t < 2.05 || Number.isFinite(z0)) return;
        z0 = I.z;
        for (const s of [-1, 1]) {
          const f = F.feet[s];
          expect(Math.abs(f.ax - I.x)).toBeLessThan(0.25);
          expect(Math.abs(f.az - I.z)).toBeLessThan(0.5);
          if (f.mode === STANCE) {
            expect(f.pitch).toBeLessThan(LAND.pitch * 0.5);
            checked++;
          }
        }
      },
    });
    expect(checked).toBeGreaterThan(0);
  });

  it('landing at a run the leading foot takes the weight: no longer off the ground than in a stride', () => {
    for (const v of [3.49, 6.97]) {
      const P = createParams();
      const F = createFeet();
      const I = createFeetInput();
      Object.assign(I, { dt: 1 / 60, S: 1.015, sand: true, v, vg: v, ds: v / 60, vStop: v, go: true });
      gaitParams(v, P);
      let up = 0;
      let worst = 0;
      for (let t = 0; t < 4; t += I.dt) {
        I.z -= I.ds;
        I.onGround = t < 2 || t > 2.5;
        const pel = pelvisCurve(F.Phi - Math.floor(F.Phi), P);
        I.pelY = pel - SAND_SINK;
        updateFeet(F, I, P, null);
        if (t < 2.52) continue;
        up = F.feet[-1].mode === STANCE || F.feet[1].mode === STANCE ? 0 : up + I.dt;
        worst = Math.max(worst, up);
      }
      expect(worst, `${v} m/s`).toBeLessThan(0.2);
    }
  });

  it('landing compression: 13.8 cm at 0.125 s on firm ground, 14.7 cm at 0.2 s on sand, at any frame rate', () => {
    for (const [v, w, depth, at] of [[-3, 8, 0.138, 0.125], [-2, 5, 0.147, 0.2]]) {
      for (const hz of [30, 60, 144]) {
        const st = { x: 0, v };
        let low = 0;
        let tl = 0;
        for (let t = 1 / hz; t < 1; t += 1 / hz) {
          stepCritical(st, 0, 1 / hz, w);
          if (st.x < low) {
            low = st.x;
            tl = t;
          }
        }
        expect(Math.abs(-low - depth)).toBeLessThan(0.004);
        expect(Math.abs(tl - at)).toBeLessThan(0.02);
      }
    }
  });
});

describe('v2-play motion: turning and sand', () => {
  it('turning right round on the spot takes 0.6 to 1.2 s', () => {
    for (const hz of [30, 60, 144]) {
      let yaw = 0;
      let t = 0;
      while (Math.abs(Math.PI - yaw) > 0.05 && t < 3) {
        yaw = approachYaw(yaw, Math.PI - 1e-6, 0, 1 / hz);
        t += 1 / hz;
      }
      expect(t).toBeGreaterThan(0.6);
      expect(t).toBeLessThan(1.2);
    }
  });

  it('a foot in the air is not mirrored through the body when his travel turns right round', () => {
    const F = createFeet();
    const I = createFeetInput();
    gaitParams(0, P);
    I.S = 1.015;
    I.dt = 1 / 60;
    I.onGround = true;
    // A quarter metre behind its idle place: the left foot steps.
    I.idle[-1] = { x: -0.13, f: 0 };
    I.idle[1] = { x: 0.1, f: 0 };
    updateFeet(F, I, P, null);
    I.idle[-1] = { x: -0.13, f: 0.25 };
    for (let k = 0; k < 40 && F.feet[-1].mode !== SWING; k++) updateFeet(F, I, P, null);
    expect(F.feet[-1].mode).toBe(SWING);
    for (let k = 0; k < 12; k++) {
      const x = F.feet[-1].ax;
      const z = F.feet[-1].az;
      if (k === 4) {
        I.tx = -I.tx;
        I.tz = -I.tz;
      }
      updateFeet(F, I, P, null);
      expect(Math.hypot(F.feet[-1].ax - x, F.feet[-1].az - z)).toBeLessThan(0.05);
    }
  });

  it('one sand sink for the body and the feet; the heel is half in at the strike and all in by a fifth of the stance', () => {
    expect(SAND_SINK).toBe(0.04);
    for (const f of ['src/player/player.js', 'src/player/riderMesh.js']) {
      const s = readFileSync(f, 'utf8');
      expect(s).toMatch(/SAND_SINK/);
      expect(s).not.toMatch(/(SAND_SINK|sandSink)\s*[:=]\s*0?\.\d/);
    }
    expect(sandSink(0, true)).toBeCloseTo(0.02, 6);
    expect(sandSink(0.2, true)).toBeCloseTo(0.04, 6);
    expect(sandSink(0, false)).toBeCloseTo(0.04, 6);
  });

  it('steps on sand vary a little, the same way every time', () => {
    const run = () => {
      const steps = [];
      let last = NaN;
      live(() => 1.57, 8, 60, {
        sand: true,
        onFrame: (F, I, p, t) => {
          for (const s of [-1, 1]) {
            const f = F.feet[s];
            if (f.mode === STANCE && f.tStance === 0 && t > 2) {
              if (Number.isFinite(last)) steps.push(Math.abs(f.lz - last));
              last = f.lz;
            }
          }
        },
      });
      return steps;
    };
    const a = run();
    expect(a).toEqual(run());
    const m = a.reduce((x, y) => x + y, 0) / a.length;
    const spread = Math.max(...a) - Math.min(...a);
    expect(spread / m).toBeGreaterThan(0.005);
    expect(spread / m).toBeLessThan(0.12);
  });

  it('the leg reach and the pelvis base stay consistent: a walk never asks more than 1 cm past the leg at mid-stance', () => {
    for (const v of [0.7, 1.4, 1.85]) {
      gaitParams(v, P, 0);
      const top = pelvisCurve(P.beta / 2, P);
      expect(LEG.hipY + top - LEG.ankleH).toBeLessThan(LEG.max + 0.01);
      expect(top).toBeGreaterThan(pelvisBase(P));
    }
  });
});
