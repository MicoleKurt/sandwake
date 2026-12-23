/**
 * v2-motion (docs/specs/v2-motion.md section 18): gait tables, closed form, reach, flight,
 * pelvis, arms, the foot state machine (no sliding), step events, slopes and sand,
 * determinism, and the player's movement feel.
 */
import { describe, expect, it } from 'vitest';
import {
  WALK_GAIT, RUN_GAIT, LEG, BRAKE, SAND_SINK, createParams, gaitParams, terrainParams, footPose, pelvisCurve, pelvisLimit, armPose, rollAnkle,
  createGroundSpeed, updateGroundSpeed, footGroundClamp, createFeet, createFeetInput, updateFeet, resetFeet, stepLean, stepLatch, STANCE, SWING,
} from '../src/player/body/gait.js';
import { ACCEL, approachVelocity, approachYaw } from '../src/player/player.js';

/** The player's own acceleration and braking (v2-play 3.4), used by every path below. */
const UP = ACCEL.up;
const DN = BRAKE.decel;
/** Facing turn rate on the spot, rad/s. */
const TURN = 5;

const P = createParams();
const smoothArm = (rate, cadence, dt) => {
  // A sine at the arm frequency (one cycle per two steps) through the exponential smoother.
  const f = cadence / 2;
  let y = 0;
  let max = 0;
  for (let t = 0; t < 6; t += dt) {
    const x = Math.sin(2 * Math.PI * f * t);
    y += (x - y) * (1 - Math.exp(-rate * dt));
    if (t > 3) max = Math.max(max, Math.abs(y));
  }
  return max;
};

describe('v2-motion: tables', () => {
  it('step is monotone; duty factor crosses 0.5 between walk and run; cadence in range', () => {
    for (const T of [WALK_GAIT, RUN_GAIT]) for (let i = 1; i < T.step.length; i++) expect(T.step[i]).toBeGreaterThan(T.step[i - 1]);
    for (let v = 0.3; v <= 9; v += 0.05) {
      gaitParams(v, P);
      if (v < 1.9) expect(P.beta).toBeGreaterThan(0.5);
      if (v > 2.3) expect(P.beta).toBeLessThan(0.5);
      if (v >= 0.7) {
        expect(P.cadence).toBeGreaterThan(1.3);
        expect(P.cadence).toBeLessThan(4.6);
      }
    }
  });

  it('contact length, contact and flight times as section 4', () => {
    const rows = [
      [0.7, 0.695, 0.99, 0],
      [1.4, 0.895, 0.64, 0],
      [2.6, 0.705, 0.271, 0.094],
      [4.25, 0.783, 0.184, 0.155],
      [7.65, 0.885, 0.116, 0.158],
      [9.0, 0.885, 0.098, 0.141],
    ];
    for (const [v, lc, contact, flight] of rows) {
      gaitParams(v, P);
      expect(P.Lc).toBeCloseTo(lc, 3);
      const cycle = (2 * P.step) / v;
      const tc = P.beta * cycle;
      expect(Math.abs(tc - contact) / contact).toBeLessThan(0.06);
      const tf = Math.max(0, cycle / 2 - tc);
      if (flight === 0) expect(tf).toBe(0);
      else expect(Math.abs(tf - flight)).toBeLessThan(0.012);
    }
  });
});

describe('v2-motion: closed form', () => {
  const fp = { f: 0, y: 0, x: 0, pitch: 0, planted: false, sp: 0, w: 0, heel: 0 };
  it('never asks a leg to be longer than LEG_MAX with the pelvis curve', () => {
    let worst = 0;
    for (let v = 0.3; v <= 9.001; v += 0.05) {
      gaitParams(v, P);
      for (let k = 0; k < 200; k++) {
        const Phi = k / 200;
        const pel = pelvisCurve(Phi, P);
        for (const side of [-1, 1]) {
          footPose(Phi + (side > 0 ? 0.5 : 0), P, side, fp);
          if (!fp.planted) continue;
          const hy = LEG.hipY + pel;
          const d = Math.hypot(fp.f, hy - fp.y, fp.x - side * LEG.hipX);
          worst = Math.max(worst, d - LEG.max);
        }
      }
    }
    // The pelvis clamp in riderMesh absorbs the rest; the table must stay close.
    expect(worst).toBeLessThan(0.03);
  });

  it('the roll gives (0.075, 0.08) flat and keeps the sole on the ground', () => {
    const r = { x: 0, y: 0 };
    rollAnkle(0, r);
    expect(r.x).toBeCloseTo(0.075, 6);
    expect(r.y).toBeCloseTo(0.08, 6);
    rollAnkle(-1, r);
    expect(r.y).toBeGreaterThan(0.08);
  });

  it('flight at a run, double support at a walk', () => {
    for (const [v, flight] of [[1.4, false], [4.25, true], [7.65, true]]) {
      gaitParams(v, P);
      let none = 0;
      let both = 0;
      for (let k = 0; k < 400; k++) {
        const Phi = k / 400;
        const L = footPose(Phi, P, -1, { ...fp }).planted;
        const R = footPose(Phi + 0.5, P, 1, { ...fp }).planted;
        if (!L && !R) none++;
        if (L && R) both++;
      }
      if (flight) expect(none).toBeGreaterThan(0);
      else {
        expect(none).toBe(0);
        expect(both).toBeGreaterThan(0);
      }
    }
  });

  it('the pelvis vaults at a walk and bounces at a run', () => {
    gaitParams(1.4, P);
    const mid = pelvisCurve(P.beta / 2, P);
    const dbl = pelvisCurve(P.beta / 2 + 0.25, P);
    expect(mid).toBeGreaterThan(dbl);
    expect(Math.abs(mid - dbl - 0.044)).toBeLessThan(0.044 * 0.15);
    gaitParams(4.25, P);
    const mid2 = pelvisCurve(P.beta / 2, P);
    const fl = pelvisCurve(P.beta / 2 + 0.25, P);
    expect(mid2).toBeLessThan(fl);
    expect(Math.abs(fl - mid2 - 0.058)).toBeLessThan(0.058 * 0.15);
  });
});

describe('v2-motion: arms', () => {
  const a = { sh: 0, el: 0, out: 0, twist: 0, wr: 0, q: 0 };
  it('opposite each other, right arm forward at left strike, driven further back than forward, the elbow well behind the ribs', () => {
    gaitParams(4.25, P);
    const r0 = armPose(0.04, 4.25, 1, P.r, { ...a });
    const l0 = armPose(0.04, 4.25, -1, P.r, { ...a });
    expect(r0.sh).toBeGreaterThan(0);
    expect(l0.sh).toBeLessThan(0);
    for (const v of [2.6, 4.25, 7.65]) {
      gaitParams(v, P);
      let fwd = 0;
      let back = 0;
      for (let k = 0; k < 100; k++) {
        const o = armPose(k / 100, v, 1, P.r, a);
        fwd = Math.max(fwd, o.sh);
        back = Math.min(back, o.sh);
      }
      const deg = (0.5 * (fwd + back) * 180) / Math.PI;
      expect(deg).toBeGreaterThan(-16);
      expect(deg).toBeLessThan(-6);
      // The elbow goes 15 cm or more behind the shoulder, on a trunk leaning forward.
      expect(-0.29 * Math.sin(back - P.lean), `elbow v ${v}`).toBeGreaterThan(0.15);
      // The hand comes back to the hip: upper arm at sh (+ forward) on a trunk leaning forward,
      // the forearm turned forward from it by the elbow flexion.
      let hand = 9;
      for (let k = 0; k < 100; k++) {
        const o = armPose(k / 100, v, 1, P.r, a);
        const sh = o.sh - P.lean;
        hand = Math.min(hand, 0.28 * Math.sin(sh) + 0.26 * Math.sin(sh + o.el));
      }
      expect(hand, `v ${v}`).toBeLessThan(0.0);
    }
  });

  it('the smoother keeps at least 92 percent of the swing at 4.5 steps per second', () => {
    expect(smoothArm(45, 4.5, 1 / 60)).toBeGreaterThan(0.92);
    expect(smoothArm(45, 4.5, 1 / 144)).toBeGreaterThan(0.92);
  });
});

// ---------------------------------------------------------------------------------------
// The foot state machine, driven along paths.

const S = 1.015;
/** Ground: flat (rock), or a plane. */
const flat = () => 0;

/**
 * Drive the feet along a path. `path(t)` gives { x, z, yaw, onGround? } in world; returns
 * the worst planted-foot slide (metres), strike positions per side and flight/double counts.
 */
function drive(path, T, hz, opts = {}) {
  const F = createFeet();
  const I = createFeetInput();
  const G = createGroundSpeed();
  const Pp = createParams();
  const T2 = { kStep: 1, slopeLean: 0, base: 0, arms: 1, armsOut: 0 };
  I.S = S;
  const raw = opts.ground ?? flat;
  // As riderMesh: a ledge is clamped near the root, a slope is not.
  I.ground = opts.clamp ? (x, z) => footGroundClamp(raw(x, z), I.y, Math.hypot(x - I.x, z - I.z)) : raw;
  if (opts.normal) I.normal = opts.normal;
  I.sand = !!opts.sand;
  I.slip = !!opts.sand;
  let vg = 0;
  let lastV = 0;
  let aLong = 0;
  const latch = { on: false, w: 0 };
  const locks = { [-1]: null, [1]: null };
  let worst = 0;
  let worstSlip = 0;
  const strikes = [];
  let flightFrames = 0;
  let doubleFrames = 0;
  let maxJump = 0;
  const prevA = { [-1]: null, [1]: null };
  let t = 0;
  let k = 0;
  const p0 = path(0);
  I.x = p0.x;
  I.z = p0.z;
  I.yaw = p0.yaw;
  updateGroundSpeed(G, p0.x, p0.z, p0.yaw, 0);
  const onStrike = (foot, rep) => {
    if (rep) strikes.push({ side: foot.side, x: F.last.x, z: F.last.z, t });
  };
  while (t < T) {
    let dt = 1 / hz;
    if (opts.jitter) dt *= 0.5 + ((k * 7919) % 100) / 100;
    k++;
    t += dt;
    const p = path(t);
    updateGroundSpeed(G, p.x, p.z, p.yaw, dt);
    const v = G.speed;
    vg += (v - vg) * (1 - Math.exp(-6 * dt));
    aLong += (((v - lastV) / dt) - aLong) * (1 - Math.exp(-5 * dt));
    lastV = v;
    gaitParams(vg, Pp, stepLatch(latch, p.vs ?? v, dt));
    terrainParams(Pp, opts.rise ?? 0, I.sand, false, T2);
    I.dt = dt;
    I.x = p.x;
    I.z = p.z;
    // On sand the root stands down in it as deep as the planted feet sink (player.js).
    I.y = raw(p.x, p.z) - (I.sand ? SAND_SINK : 0);
    I.go = !!p.go;
    if (p.decel) I.decel = p.decel;
    // Stopping (keys released or reversed) and the body's own speed, as riderMesh fills them.
    I.stop = !!p.stop;
    I.vStop = p.vs ?? v;
    I.yaw = p.yaw;
    I.tx = G.dirX;
    I.tz = G.dirZ;
    I.ds = G.ds;
    I.v = v;
    I.vg = vg;
    I.aLong = aLong;
    I.onGround = p.onGround ?? true;
    I.m = v > 0.25 ? 1 : 0;
    I.pelY = pelvisCurve(F.Phi % 1, Pp, T2.base);
    updateFeet(F, I, Pp, onStrike);
    if (opts.onFrame) opts.onFrame(F, I, Pp, t, p);
    let planted = 0;
    for (const s of [-1, 1]) {
      const f = F.feet[s];
      if (prevA[s] && f.mode !== 2) maxJump = Math.max(maxJump, Math.hypot(f.ax - prevA[s].x, f.az - prevA[s].z) - v * dt);
      prevA[s] = { x: f.ax, z: f.az };
      if (f.mode === STANCE) {
        planted++;
        if (!locks[s]) locks[s] = { x: f.lx, z: f.lz };
        const d = Math.hypot(f.lx - locks[s].x, f.lz - locks[s].z);
        if (opts.sand) worstSlip = Math.max(worstSlip, d);
        else worst = Math.max(worst, d);
      } else locks[s] = null;
    }
    if (t > 1.5) {
      if (planted === 0) flightFrames++;
      if (planted === 2) doubleFrames++;
    }
  }
  return { worst, worstSlip, strikes, flightFrames, doubleFrames, F, maxJump };
}

const straight = (v, accelT = 0) => (t) => {
  // Accelerate to v, then hold.
  const ta = v / UP;
  const d = t < ta ? 0.5 * UP * t * t : 0.5 * UP * ta * ta + v * (t - ta);
  return { x: 0, z: -d, yaw: 0 };
};

describe('v2-motion: foot state machine', () => {
  it('a planted foot does not move on rock: straight runs at several speeds and frame rates', () => {
    for (const v of [1.4, 1.57, 3.49, 4.25, 6.97, 7.65, 9]) {
      for (const hz of [30, 60, 144]) {
        const r = drive(straight(v), 5, hz);
        expect(r.worst, `v ${v} hz ${hz}`).toBeLessThan(1e-9);
        expect(r.strikes.length).toBeGreaterThan(4);
      }
      const j = drive(straight(v), 5, 60, { jitter: true });
      expect(j.worst).toBeLessThan(1e-9);
    }
  });

  it('strikes alternate and are spaced by the step length within 4 percent', () => {
    for (const v of [1.4, 4.25, 7.65]) {
      // At 240 Hz: a strike is seen on a whole frame, and at 60 Hz a frame of a run is 6 percent of a step.
      const r = drive(straight(v), 6, 240);
      const late = r.strikes.filter((s) => s.t > 2.5);
      expect(late.length).toBeGreaterThan(4);
      gaitParams(v, P);
      for (let i = 1; i < late.length; i++) {
        expect(late[i].side).toBe(-late[i - 1].side);
        const d = Math.abs(late[i].z - late[i - 1].z);
        expect(Math.abs(d - P.step * S) / (P.step * S)).toBeLessThan(0.04);
      }
    }
  });

  it('flight at a run, double support at a walk, on the live feet', () => {
    expect(drive(straight(4.25), 5, 60).flightFrames).toBeGreaterThan(5);
    expect(drive(straight(7.65), 5, 60).flightFrames).toBeGreaterThan(5);
    const w = drive(straight(1.4), 6, 60);
    expect(w.flightFrames).toBe(0);
    expect(w.doubleFrames).toBeGreaterThan(5);
  });

  it('no slide on an S-curve, through a stop and through a reversal', () => {
    const s = (t) => {
      const v = 4.25;
      const yaw = 0.6 * Math.sin(t * 1.3);
      return { x: 3 * Math.sin(t * 0.8), z: -v * t, yaw };
    };
    expect(drive(s, 6, 60).worst).toBeLessThan(1e-9);
    // Run 2 s, brake to a stand.
    const stop = (t) => {
      const v = 7.65;
      if (t < 2) return { x: 0, z: -v * t, yaw: 0 };
      const tb = Math.min(t - 2, v / DN);
      return { x: 0, z: -v * 2 - (v * tb - 0.5 * DN * tb * tb), yaw: 0 };
    };
    const r = drive(stop, 4, 60);
    expect(r.worst).toBeLessThan(1e-9);
    // Ends standing with both feet down.
    expect(r.F.feet[-1].mode).toBe(STANCE);
    expect(r.F.feet[1].mode).toBe(STANCE);
    const rev = (t) => {
      const v = 7.65;
      if (t < 2) return { x: 0, z: -v * t, yaw: 0 };
      const tt = t - 2;
      const tb = v / DN;
      if (tt < tb) return { x: 0, z: -v * 2 - (v * tt - 0.5 * DN * tt * tt), yaw: 0 };
      const z1 = -v * 2 - (v * tb - 0.5 * DN * tb * tb);
      const t3 = tt - tb;
      const ta = v / UP;
      const d = t3 < ta ? 0.5 * UP * t3 * t3 : 0.5 * UP * ta * ta + v * (t3 - ta);
      return { x: 0, z: z1 + d, yaw: Math.min(Math.PI, t3 * TURN) };
    };
    for (const hz of [30, 144]) expect(drive(rev, 5, hz).worst).toBeLessThan(1e-9);
  });

  it('on sand only the push-off slip moves a planted foot, by at most 3 cm', () => {
    for (const v of [1.57, 3.49, 6.97]) {
      const r = drive(straight(v), 5, 60, { sand: true });
      expect(r.worstSlip).toBeGreaterThan(0.008);
      expect(r.worstSlip).toBeLessThan(0.03);
    }
  });

  it('a foot on a tilted plane stands on the plane', () => {
    const plane = (x, z) => 0.3 * x - 0.2 * z;
    const r = drive(straight(4.25), 4, 60, { ground: plane });
    for (const s of [-1, 1]) {
      const f = r.F.feet[s];
      if (f.mode === STANCE) expect(f.ly).toBeCloseTo(plane(f.lx, f.lz), 6);
    }
    expect(r.worst).toBeLessThan(1e-9);
  });

  it('a long frame does not launch a foot', () => {
    const r = drive(straight(7.65), 4, 60, { jitter: true });
    expect(r.maxJump).toBeLessThan(0.3);
  });

  it('is deterministic and finite for dt 0, dt 0.1, speed 0 and 30', () => {
    const a = drive(straight(4.25), 3, 60);
    const b = drive(straight(4.25), 3, 60);
    expect(a.strikes).toEqual(b.strikes);
    for (const v of [0, 30]) {
      const r = drive(straight(v), 2, 10);
      for (const s of [-1, 1]) {
        const f = r.F.feet[s];
        for (const k of ['ax', 'ay', 'az', 'pitch', 'fyaw']) expect(Number.isFinite(f[k])).toBe(true);
      }
    }
    const F = createFeet();
    const I = createFeetInput();
    I.S = S;
    gaitParams(0, P);
    I.dt = 0;
    updateFeet(F, I, P, null);
    resetFeet(F, I);
    for (const s of [-1, 1]) expect(Number.isFinite(F.feet[s].ax)).toBe(true);
  });
});

describe('v2-motion: terrain factors', () => {
  it('uphill: shorter steps (not a scurry), higher swing, forward lean; downhill: low swing, more stance, lean back', () => {
    const T = { kStep: 1, slopeLean: 0, base: 0, arms: 1, armsOut: 0 };
    gaitParams(3, P);
    const step0 = P.step;
    const k10 = P.K1;
    terrainParams(P, 0.4, false, false, T);
    expect(T.kStep).toBeCloseTo(0.7845, 3);
    expect(P.step).toBeLessThan(step0);
    expect(P.K1).toBeCloseTo(k10 * 0.6, 5);
    // 0.3 degrees a degree of slope, at most 8.
    expect(T.slopeLean).toBeCloseTo(0.3 * Math.atan(0.4), 5);
    gaitParams(3, P);
    const beta0 = P.beta;
    terrainParams(P, -0.4, false, false, T);
    expect(T.kStep).toBeCloseTo(0.84, 5);
    expect(P.K1).toBeCloseTo(k10 * 0.56, 5);
    expect(P.beta).toBeGreaterThan(beta0);
    expect(T.slopeLean).toBeCloseTo(-0.3 * Math.atan(0.4), 5);
    expect(T.base).toBeCloseTo(-0.006, 5);
    gaitParams(3, P);
    terrainParams(P, 0, true, false, T);
    // A runner's stride on sand is short already at the slower pace he has there.
    expect(T.kStep).toBeCloseTo(1, 5);
    expect(T.arms).toBeCloseTo(1, 5);
    // A walker keeps his step on sand; the knee comes up more in both.
    gaitParams(1.57, P);
    const k1 = P.K1;
    terrainParams(P, 0, true, false, T);
    expect(T.kStep).toBeCloseTo(1, 5);
    expect(P.K1).toBeCloseTo(k1 * 1.15, 5);
    // A gentle rise: the walk keeps its step, the run gives up at most 6 percent.
    gaitParams(1.57, P);
    terrainParams(P, 0.2, false, false, T);
    expect(T.kStep).toBeCloseTo(1, 5);
    gaitParams(3.5, P);
    terrainParams(P, 0.2, false, false, T);
    expect(T.kStep).toBeGreaterThanOrEqual(0.94);
  });
});

describe('v2-motion: helpers', () => {
  it('ground speed ignores teleports and gives the travel direction', () => {
    const G = createGroundSpeed();
    updateGroundSpeed(G, 0, 0, 0, 0);
    for (let i = 0; i < 60; i++) updateGroundSpeed(G, (i + 1) * 0.05, 0, 0, 1 / 60);
    expect(G.speed).toBeGreaterThan(2.5);
    expect(G.dirX).toBeCloseTo(1, 3);
    updateGroundSpeed(G, 500, 0, 0, 1 / 60);
    expect(G.teleported).toBe(true);
    expect(G.ds).toBe(0);
  });

  it('the lean spring overshoots about 10 percent and settles', () => {
    const st = { x: 0, v: 0 };
    let max = 0;
    for (let i = 0; i < 120; i++) max = Math.max(max, stepLean(st, 0.2, 1 / 60));
    expect(max).toBeGreaterThan(0.2 * 1.05);
    expect(max).toBeLessThan(0.2 * 1.15);
    expect(st.x).toBeCloseTo(0.2, 3);
  });
});

describe('v2-motion: player movement feel', () => {
  const run = (v0, target, T, hz = 60) => {
    const vel = { x: 0, z: -v0 };
    let d = 0;
    let t = 0;
    let tStop = null;
    while (t < T) {
      const dt = 1 / hz;
      approachVelocity(vel, target.x, target.z, true, false, dt);
      d += Math.hypot(vel.x, vel.z) * dt;
      t += dt;
      if (tStop === null && Math.hypot(vel.x, vel.z) < 1e-3) tStop = t;
    }
    return { vel, d, tStop };
  };
  it('stand to a 3.49 m/s jog in 0.58 s; run to a stand in 0.87 s over 3.0 m, jog in 0.44 s over 0.76 m', () => {
    const vel = { x: 0, z: 0 };
    let t = 0;
    while (Math.hypot(vel.x, vel.z) < 3.49 - 1e-6 && t < 2) {
      approachVelocity(vel, 0, -3.49, true, false, 1 / 120);
      t += 1 / 120;
    }
    expect(Math.abs(t - 0.582) / 0.582).toBeLessThan(0.05);
    const s = run(6.97, { x: 0, z: 0 }, 1.5, 120);
    expect(Math.abs(s.tStop - 0.871) / 0.871).toBeLessThan(0.05);
    expect(Math.abs(s.d - 3.04) / 3.04).toBeLessThan(0.05);
    const j = run(3.49, { x: 0, z: 0 }, 1, 120);
    expect(Math.abs(j.tStop - 0.436) / 0.436).toBeLessThan(0.06);
    expect(Math.abs(j.d - 0.76) / 0.76).toBeLessThan(0.06);
  });

  it('the turn rate is limited: 5 rad/s standing, 2.5 at a run', () => {
    let yaw = 0;
    yaw = approachYaw(yaw, Math.PI * 0.9, 0, 1 / 60);
    expect(yaw).toBeLessThanOrEqual(5 / 60 + 1e-9);
    let y2 = 0;
    y2 = approachYaw(y2, Math.PI * 0.9, 7.65, 1 / 60);
    expect(y2).toBeLessThanOrEqual(2.5 / 60 + 1e-9);
  });
});

// ---------------------------------------------------------------------------------------
// Review round 1: reversals, stops, coarse frames, arm timing, the walk, steep descents.

/** Knee flexion (radians) of a two-bone leg whose hip and ankle are `d` apart (rig units). */
const kneeOf = (d) => {
  const a = LEG.thigh;
  const b = LEG.shin;
  const dd = Math.min(d, a + b);
  return Math.PI - Math.acos(Math.max(-1, Math.min(1, (a * a + b * b - dd * dd) / (2 * a * b))));
};

/** Run along -Z at v, release at t = 2 and brake to a stand (stop flagged). */
const brakePath = (v, dec = DN) => {
  const ta = v / UP;
  const d0 = (t) => (t < ta ? 0.5 * UP * t * t : 0.5 * UP * ta * ta + v * (t - ta));
  return (t) => {
    if (t < 2) return { x: 0, z: -d0(t), yaw: 0, vs: Math.min(v, UP * t) };
    const tb = Math.min(t - 2, v / dec);
    return { x: 0, z: -d0(2) - (v * tb - 0.5 * dec * tb * tb), yaw: 0, stop: true, decel: dec, vs: Math.max(0, v - dec * (t - 2)) };
  };
};

/** Run along -Z at v, reverse at t = 2 (brake to a stand, then +Z); the facing turns at TURN rad/s. */
const reversePath = (v) => {
  const tb = v / DN;
  const ta = v / UP;
  const d0 = (t) => (t < ta ? 0.5 * UP * t * t : 0.5 * UP * ta * ta + v * (t - ta));
  let yaw = 0;
  let last = 0;
  return (t) => {
    let z;
    let vel;
    let stop = false;
    if (t < 2) {
      z = -d0(t);
      vel = -Math.min(v, UP * t);
    } else if (t - 2 < tb) {
      const tt = t - 2;
      z = -d0(2) - (v * tt - 0.5 * DN * tt * tt);
      vel = -(v - DN * tt);
      stop = true;
    } else {
      z = -d0(2) - (v * tb - 0.5 * DN * tb * tb) + d0(t - 2 - tb);
      vel = Math.min(v, UP * (t - 2 - tb));
    }
    const dt = t - last;
    last = t;
    if (vel > 0 || Math.abs(vel) < 1.2) {
      const want = vel > 0 ? Math.PI : 0;
      const dy = Math.atan2(Math.sin(want - yaw), Math.cos(want - yaw));
      yaw += Math.max(-TURN * dt, Math.min(TURN * dt, dy));
    }
    return { x: 0, z, yaw, stop, vs: Math.abs(vel), vel };
  };
};

describe('v2-motion: review round 1', () => {
  it('a reversal on an exact axis turns the travel direction within 0.1 s', () => {
    for (const hz of [60, 144]) {
      const G = createGroundSpeed();
      updateGroundSpeed(G, 0, 0, 0, 0);
      let z = 0;
      const dt = 1 / hz;
      for (let t = 0; t < 1; t += dt) updateGroundSpeed(G, 0, (z -= 4.25 * dt), 0, dt);
      expect(G.dirZ).toBeLessThan(-0.99);
      for (let t = 0; t < 0.1; t += dt) updateGroundSpeed(G, 0, (z += 1 * dt), 0, dt);
      expect(G.dirZ, `hz ${hz}`).toBeGreaterThan(0.9);
      expect(G.dirX).toBe(0);
    }
  });

  it('after a reversal every strike lands ahead along the new travel, on rock and sand', () => {
    for (const sand of [false, true]) {
      for (const v of [4.25, 7.65]) {
        for (const hz of [30, 60, 144]) {
          const path = reversePath(v);
          const late = [];
          const r = drive(path, 5, hz, {
            sand,
            onFrame: (F, I, Pp, t, p) => {
              for (const s of [-1, 1]) {
                const f = F.feet[s];
                if (f.mode === STANCE && f.tStance === 0 && t > 2 + v / DN + 0.05) late.push((f.az - I.z) * Math.sign(p.vel));
              }
            },
          });
          expect(r.worst, `slide v ${v} hz ${hz}`).toBeLessThan(sand ? 1 : 1e-9);
          expect(late.length).toBeGreaterThan(4);
          for (const a of late) expect(a, `sand ${sand} v ${v} hz ${hz}`).toBeGreaterThan(0.05);
        }
      }
    }
  });

  it('a stop keeps a foot on the ground: from every pace, at the stop and at the harder plant for a call', () => {
    for (const [sand, dec] of [[false, DN], [true, DN], [true, BRAKE.call]]) {
      for (const v of [1.4, 1.57, 3.49, 4.25, 6.97, 7.65]) {
        for (const hz of [30, 60, 144]) {
          let airborne = 0;
          let worstAir = 0;
          let high = 0;
          let worstHigh = 0;
          const r = drive(brakePath(v, dec), 4, hz, {
            sand,
            onFrame: (F, I, Pp, t, p) => {
              if (t <= 2) return;
              const down = F.feet[-1].mode === STANCE || F.feet[1].mode === STANCE;
              // (A stride still in the air when the timed steps begin lands within 0.1 s.)
              if (p.vs < BRAKE.step - 0.1 * dec) {
                airborne = down ? 0 : airborne + 1;
                worstAir = Math.max(worstAir, airborne);
              }
              if (p.vs === 0) {
                const up = [-1, 1].some((s) => F.feet[s].mode === SWING && F.feet[s].ay - I.ground(F.feet[s].ax, F.feet[s].az) > 0.15);
                high = up ? high + 1 / hz : 0;
                worstHigh = Math.max(worstHigh, high);
              }
            },
          });
          const tag = `sand ${sand} brake ${dec} v ${v} hz ${hz}`;
          expect(worstAir, tag).toBe(0);
          expect(worstHigh, tag).toBeLessThanOrEqual(0.1);
          expect(r.worst, tag).toBeLessThan(sand ? 1 : 1e-9);
          expect(r.F.feet[-1].mode, tag).toBe(STANCE);
          expect(r.F.feet[1].mode, tag).toBe(STANCE);
        }
      }
    }
  });

  it('coarse frames: the reach is tested ahead, so the pelvis clamp never jumps (20 s at 20, 30, 60 Hz)', () => {
    for (const v of [1.4, 4.25, 7.65]) {
      for (const hz of [20, 30, 60]) {
        let last = 0;
        let worstStep = 0;
        drive(straight(v), 20, hz, {
          onFrame: (F, I) => {
            let need = 0;
            for (const s of [-1, 1]) {
              const f = F.feet[s];
              if (f.mode !== STANCE) continue;
              const dx = (f.ax - I.x) / I.S;
              const dz = (f.az - I.z) / I.S;
              const lim = pelvisLimit(Math.hypot(dz, dx - s * LEG.hipX), (f.ay - I.y) / I.S);
              need = Math.max(need, I.pelY + F.pelD - lim);
            }
            worstStep = Math.max(worstStep, Math.abs(need - last));
            last = need;
          },
        });
        expect(worstStep, `v ${v} hz ${hz}`).toBeLessThan(0.03);
      }
    }
  });

  it('at a run the arms swing with the opposite thigh (forward peaks within 0.06 cycle)', () => {
    const fp = { f: 0, y: 0, x: 0, pitch: 0, planted: false, sp: 0, w: 0, heel: 0 };
    const arm = { sh: 0, el: 0, out: 0, twist: 0, wr: 0, q: 0 };
    for (const v of [4.25, 7.65]) {
      gaitParams(v, P);
      let thMax = -9;
      let thAt = 0;
      let armMax = -9;
      let armAt = 0;
      for (let k = 0; k < 1000; k++) {
        const Phi = k / 1000;
        footPose(Phi, P, -1, fp);
        const hy = LEG.hipY + pelvisCurve(Phi, P);
        const d = Math.hypot(fp.f, hy - fp.y);
        // Thigh from vertical: the hip-ankle line plus the thigh's angle off it.
        const off = Math.acos(Math.min(1, (LEG.thigh ** 2 + d * d - LEG.shin ** 2) / (2 * LEG.thigh * d)));
        const th = Math.atan2(fp.f, hy - fp.y) + off;
        if (th > thMax) {
          thMax = th;
          thAt = Phi;
        }
        armPose(Phi, v, 1, P.r, arm, P.beta);
        if (arm.q > armMax) {
          armMax = arm.q;
          armAt = Phi;
        }
      }
      const diff = Math.abs(((armAt - thAt + 1.5) % 1) - 0.5);
      expect(diff, `v ${v}`).toBeLessThan(0.06);
      // A runner's knee lift, not a high-step (thigh about 35 to 55 degrees from vertical).
      expect(thMax).toBeLessThan((v < 5 ? 45 : 58) * (Math.PI / 180));
    }
  });

  it('the walk: a straight leg under the hip at mid-stance, both sides alike, a low swing', () => {
    for (const sand of [false, true]) {
      const knees = { [-1]: [], [1]: [] };
      let rise = 0;
      drive(straight(1.4), 6, 60, {
        sand,
        onFrame: (F, I, Pp, t) => {
          if (t < 2.5) return;
          for (const s of [-1, 1]) {
            const f = F.feet[s];
            const g = I.ground(f.ax, f.az);
            if (f.mode === SWING) rise = Math.max(rise, f.ay - g - LEG.ankleH * I.S);
            if (f.mode !== STANCE || f.sp < 0.4 || f.sp > 0.6) continue;
            // The pelvis as riderMesh solves it: the curve, clamped so the leg reaches.
            const dx = (f.ax - I.x) / I.S;
            const dz = (f.az - I.z) / I.S;
            const ay = (f.ay - I.y) / I.S;
            const dh = Math.hypot(dz, dx - s * LEG.hipX);
            const pel = Math.min(I.pelY + F.pelD, pelvisLimit(dh, ay));
            knees[s].push(kneeOf(Math.hypot(dh, LEG.hipY + pel - ay)));
          }
        },
      });
      const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
      const deg = 180 / Math.PI;
      expect(knees[-1].length).toBeGreaterThan(10);
      expect(mean(knees[-1]) * deg, `sand ${sand}`).toBeLessThan(15);
      expect(mean(knees[1]) * deg, `sand ${sand}`).toBeLessThan(15);
      expect(Math.abs(mean(knees[-1]) - mean(knees[1])) * deg).toBeLessThan(5);
      expect(rise, `sand ${sand}`).toBeLessThan(0.16);
    }
  });

  it('on sand a foot leaves the ground without a jump (it popped up by the sink)', () => {
    for (const v of [1.4, 4.25, 7.65]) {
      const prev = { [-1]: null, [1]: null };
      let worst = 0;
      drive(straight(v), 4, 60, {
        sand: true,
        onFrame: (F) => {
          for (const s of [-1, 1]) {
            const f = F.feet[s];
            const p = prev[s];
            if (p && p.mode === STANCE && f.mode === SWING) worst = Math.max(worst, f.ay - p.ay);
            prev[s] = { mode: f.mode, ay: f.ay };
          }
        },
      });
      // The lift frame rises no more than the swing's own pace (rock: 2.2 cm at a jog, 3.6 at
      // a sprint at 60 Hz), not by the sink.
      expect(worst, `v ${v}`).toBeLessThan(0.04);
    }
  });

  it('down a 0.5 grade the swing ankle stays at least 0.25 m under the hip', () => {
    // Plane falling along -Z (the travel): ground = 0.5 * z.
    const plane = (x, z) => 0.5 * z;
    for (const v of [1.4, 4.25, 7.65]) {
      let worst = -9;
      drive(straight(v), 5, 60, {
        ground: plane,
        rise: -0.5,
        onFrame: (F, I) => {
          const hip = I.y + (LEG.hipY + I.pelY + F.pelD) * I.S;
          for (const s of [-1, 1]) if (F.feet[s].mode === SWING) worst = Math.max(worst, F.feet[s].ay - (hip - 0.25));
        },
      });
      expect(worst, `v ${v}`).toBeLessThan(0);
    }
  });
});

// ---------------------------------------------------------------------------------------
// Review round 2: slopes.

/**
 * Lowest sole point (heel, ball: the toes bend) of a foot above a ground function (metres),
 * with the foot pitched about its own ground plane (normal n, as the mesh poses it).
 */
function soleClear(f, ground, S1) {
  const p = f.pitch;
  const c = Math.cos(p);
  const sn = Math.sin(p);
  const fx = -Math.sin(f.fyaw);
  const fz = -Math.cos(f.fyaw);
  const d = fx * f.nx + fz * f.nz;
  let tx = fx - f.nx * d;
  let ty = -f.ny * d;
  let tz = fz - f.nz * d;
  const l = Math.hypot(tx, ty, tz);
  tx /= l;
  ty /= l;
  tz /= l;
  let worst = Infinity;
  for (const a of [-LEG.heel, LEG.ball]) {
    const u = -LEG.ankleH;
    const fw = (a * c - u * sn) * S1;
    const up = (a * sn + u * c) * S1;
    const x = f.ax + tx * fw + f.nx * up;
    const y = f.ay + ty * fw + f.ny * up;
    const z = f.az + tz * fw + f.nz * up;
    worst = Math.min(worst, y - ground(x, z));
  }
  return worst;
}

/** Uphill run along -Z on a plane of grade g: worst sole depth and worst one-frame ankle jump (vertical, against the root). */
function uphill(g, v, hz = 60, T = 5) {
  const plane = (x, z) => -g * z;
  let under = 0;
  let jump = 0;
  let acc = 0;
  let jw = '';
  let uw = '';
  const prev = { [-1]: NaN, [1]: NaN };
  const prev2 = { [-1]: NaN, [1]: NaN };
  const pm = { [-1]: -1, [1]: -1 };
  drive(straight(v), T, hz, {
    ground: plane,
    clamp: true,
    rise: g,
    normal: (foot) => { const l = Math.hypot(1, g); foot.nx = 0; foot.ny = 1 / l; foot.nz = g / l; },
    onFrame: (F, I, Pp, t) => {
      if (t < 1) return;
      for (const s of [-1, 1]) {
        const f = F.feet[s];
        const rel = f.ay - I.y;
        if (f.mode === SWING && pm[s] === SWING && Math.abs(rel - prev[s]) > jump) {
          jump = Math.abs(rel - prev[s]);
          jw = f.w.toFixed(2);
        }
        if (f.mode === SWING && pm[s] === SWING && Number.isFinite(prev2[s])) acc = Math.max(acc, Math.abs(rel - 2 * prev[s] + prev2[s]));
        prev2[s] = pm[s] === SWING ? prev[s] : NaN;
        prev[s] = rel;
        pm[s] = f.mode;
        const u = f.mode === SWING ? -soleClear(f, plane, I.S) : 0;
        if (u > under) {
          under = u;
          uw = f.w.toFixed(2) + ' p' + f.pitch.toFixed(2);
        }
      }
    },
  });
  return { under, jump, acc, jw, uw };
}
/** Downhill along -Z on a plane of grade g: highest swing ankle against the hip, and the most folded swing knee (degrees). */
function downhill(g, v, hz = 60, T = 5) {
  const plane = (x, z) => g * z;
  let top = -9;
  let fold = 0;
  drive(straight(v), T, hz, {
    ground: plane,
    clamp: true,
    rise: -g,
    normal: (foot) => { const l = Math.hypot(1, g); foot.nx = 0; foot.ny = 1 / l; foot.nz = -g / l; },
    onFrame: (F, I, Pp, t) => {
      if (t < 1) return;
      const hipY = I.y + (LEG.hipY + I.pelY + F.pelD) * I.S;
      for (const s2 of [-1, 1]) {
        const f = F.feet[s2];
        if (f.mode !== SWING) continue;
        top = Math.max(top, f.ay - hipY);
        const hx = I.x + F._rx * s2 * LEG.hipX * I.S + F._fx * I.pelFwd * I.S;
        const hz2 = I.z + F._rz * s2 * LEG.hipX * I.S + F._fz * I.pelFwd * I.S;
        const d = Math.min(LEG.max, Math.hypot(f.ax - hx, f.ay - hipY, f.az - hz2) / I.S);
        const c = (LEG.thigh ** 2 + LEG.shin ** 2 - d * d) / (2 * LEG.thigh * LEG.shin);
        fold = Math.max(fold, 180 - (Math.acos(clampN(c)) * 180) / Math.PI);
      }
    },
  });
  return { top, fold };
}
const clampN = (c) => Math.max(-1, Math.min(1, c));

describe('v2-motion: review round 2 (slopes)', () => {
  it('up a 0.3 and a 0.5 grade the swing sole stays out of the slope and never jumps (60 and 20 Hz)', () => {
    for (const g of [0.3, 0.5]) {
      for (const v of [2.41, 4.25, 7.65]) {
        const r = uphill(g, v, 60);
        expect(r.under, `grade ${g} v ${v}`).toBeLessThan(0.03);
        // Second difference of the swing ankle (against the root): a one-frame jump of the
        // landing guess gave 0.2 to 0.5 m here; the path itself bends by under 3 cm a frame.
        expect(r.acc, `grade ${g} v ${v}`).toBeLessThan(0.08);
        expect(r.jump, `grade ${g} v ${v}`).toBeLessThan(0.1);
        const c = uphill(g, v, 20);
        expect(c.under, `20 Hz grade ${g} v ${v}`).toBeLessThan(0.03);
      }
    }
  });

  it('the ground for a foot clamps a ledge near the root but not a slope further out', () => {
    expect(footGroundClamp(1, 0, 0.1)).toBeCloseTo(0.53, 5);
    expect(footGroundClamp(-1, 0, 0.1)).toBeCloseTo(-0.53, 5);
    // A landing guess 1.2 m up a 0.53 grade is not clamped.
    expect(footGroundClamp(0.636, 0, 1.2)).toBeCloseTo(0.636, 5);
    expect(footGroundClamp(5, 0, 10)).toBeCloseTo(1.65, 5);
  });

  it('down a 0.53 grade at a sprint the swing knee folds no more than on the level, and the ankle stays 0.25 m under the hip', () => {
    for (const v of [4.25, 7.65]) {
      for (const hz of [60, 30]) {
        const r = downhill(0.53, v, hz);
        expect(r.top, `v ${v} ${hz} Hz`).toBeLessThan(-0.25);
        expect(r.fold, `v ${v} ${hz} Hz`).toBeLessThan(126);
      }
    }
  });

  it('climbing a 0.5 grade: at the walk he climbs at and just into the run a foot is always down, short steps, the pelvis steady', () => {
    for (const [v, hz] of [[1.95, 60], [1.95, 30], [2.41, 60], [2.41, 30]]) {
      const g = 0.5;
      const plane = (x, z) => -g * z;
      let pmin = 9;
      let pmax = -9;
      const r = drive(straight(v), 6, hz, {
        ground: plane,
        clamp: true,
        rise: g,
        sand: true,
        normal: (foot) => {
          const l = Math.hypot(1, g);
          foot.nx = 0;
          foot.ny = 1 / l;
          foot.nz = g / l;
        },
        onFrame: (F, I, Pp, t) => {
          if (t < 2) return;
          const p = I.pelY + F.pelD;
          pmin = Math.min(pmin, p);
          pmax = Math.max(pmax, p);
        },
      });
      expect(r.flightFrames, `${v} m/s ${hz} Hz`).toBe(0);
      expect(pmax - pmin).toBeLessThan(0.09);
      const late = r.strikes.filter((q) => q.t > 2);
      let d = 0;
      for (let i = 1; i < late.length; i++) d += Math.abs(late[i].z - late[i - 1].z);
      const step = d / (late.length - 1);
      expect(step).toBeGreaterThan(0.5);
      expect(step).toBeLessThan(0.75);
    }
  });
});

describe('v2-motion: review round 2 (reversal)', () => {
  it('after a reversal the restart keeps a foot down until 3 m/s', () => {
    for (const v of [4.25, 7.65]) {
      for (const hz of [30, 60]) {
        let run = 0;
        let worst = 0;
        drive(reversePath(v), 4, hz, {
          sand: true,
          onFrame: (F, I, Pp, t) => {
            const t0 = 2 + v / DN;
            if (t < t0 || t > t0 + 1) return;
            const down = F.feet[-1].mode === STANCE || F.feet[1].mode === STANCE;
            run = !down && I.v < 3 ? run + 1 / hz : 0;
            worst = Math.max(worst, run);
          },
        });
        
        expect(worst, `v ${v} ${hz} Hz`).toBeLessThan(0.05);
      }
    }
  });
});
