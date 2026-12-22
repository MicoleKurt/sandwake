/**
 * Shared set-up for the Caller cloth motion tests: a cloak and a sash tail hung round a body
 * axis like the Caller's, driven along a path at the game's real speeds (jog 4.1 * 0.85 m/s
 * and run 8.2 * 0.85 m/s on sand) with the rig's own parameters, colliders and bearing
 * wedges.
 */
import { describe, expect, it } from 'vitest';
import { CLOAK_PARAMS, SASH_PARAMS, SEPARATION, createCloth, stepCloth, turnResponse } from '../src/player/cloth.js';

const WALK = 4.1 * 0.85;
const SPRINT = 8.2 * 0.85;

const A_PIN = 1.85;

/** Cloak like the Caller's: pin line round the shoulders and upper back, hem at mid-calf. */
function makeCloak(cols = 13, free = 7) {
  const rest = [];
  for (let r = 0; r < free; r++) {
    const v = r / (free - 1);
    for (let c = 0; c < cols; c++) {
      const a = A_PIN + (2 * Math.PI - 2 * A_PIN) * (c / (cols - 1));
      const side = Math.min(1, Math.abs(a - Math.PI) / (Math.PI - A_PIN));
      const yPin = 1.22 + 0.145 * side * side * (3 - 2 * side);
      const rx = 0.272 + 0.07 * v;
      const rz = 0.138 + 0.07 * v;
      rest.push(Math.sin(a) * rx, yPin - (yPin - 0.4) * v, -Math.cos(a) * rz);
    }
  }
  const pinned = [];
  for (let c = 0; c < cols; c++) pinned.push(c);
  const K = CLOAK_PARAMS;
  return createCloth({ cols, rows: free, rest, pinned, damp: K.damp, cDrag: K.cDrag, dragPow: K.dragPow, dragRef: K.dragRef, iters: 2, flutter: K.flutter, flutterEdge: K.flutterEdge, bendK: K.bendK, bend2K: K.bend2K, bendKu: K.bendKu, bend2Ku: K.bend2Ku, maxAccel: K.maxAccel, hang: K.hang, upDamp: K.upDamp });
}

/** Sash tail from a knot at the left hip, hanging down the outside of the left thigh. */
function makeSash() {
  const S = SASH_PARAMS;
  const rest = [];
  const kx = -0.158;
  const kz = -0.066;
  for (let r = 0; r < S.rows; r++) {
    const v = r / (S.rows - 1);
    for (let c = 0; c < S.cols; c++) {
      const x = (c / (S.cols - 1) - 0.5) * S.width;
      // Width along the body side (z), hanging down.
      rest.push(kx - 0.012 - 0.01 * v, 1.036 - v * S.length, kz + x);
    }
  }
  const pinned = [];
  for (let c = 0; c < S.cols; c++) pinned.push(c);
  return createCloth({ cols: S.cols, rows: S.rows, rest, pinned, damp: 0.982, cDrag: S.cDrag, dragPow: S.dragPow, dragRef: S.dragRef, iters: 2, flutter: S.flutter, flutterEdge: 0.5, maxAccel: 2.5 * 9.81, bendK: S.bendK, bendKu: S.bendKu, hang: 0.2 });
}

/** Local offsets of each pin from the body axis (x right, z back), at facing yaw 0. */
function pinLocal(c) {
  const out = [];
  for (const p of c.pins) out.push([c.pos[p * 3], c.pos[p * 3 + 1], c.pos[p * 3 + 2]]);
  return out;
}

/**
 * Drive cloak and sash along a path. `path(t)` returns { x, z, yaw } (yaw about +y, facing
 * -z at 0). Calls `check(state)` every frame after the first `warm` seconds.
 */
function drive(path, seconds, check, { warm = 0.5, dt = 1 / 60, cloth = makeCloak(), sash = makeSash() } = {}) {
  const pieces = [
    { c: cloth, local: pinLocal(cloth), sector: { x: 0, z: 0, fx: 0, fz: -1, lo: SEPARATION.cloakLo } },
    { c: sash, local: pinLocal(sash), sector: { x: 0, z: 0, fx: 0, fz: -1, lo: SEPARATION.sashLo, hi: SEPARATION.sashHi } },
  ];
  const capsules = new Float32Array(7 * 5);
  const spheres = new Float32Array(4 * 3);
  const place = (P) => {
    const cs = Math.cos(P.yaw);
    const sn = Math.sin(P.yaw);
    const w = (lx, ly, lz) => [P.x + cs * lx + sn * lz, ly, P.z - sn * lx + cs * lz];
    // Torso as two capsules, the thighs, hips as spheres.
    const caps = [
      [w(-0.045, 0.99, 0), w(-0.045, 1.42, 0), 0.118],
      [w(0.045, 0.99, 0), w(0.045, 1.42, 0), 0.118],
      [w(-0.095, 0.93, 0), w(-0.095, 0.5, 0), 0.084],
      [w(0.095, 0.93, 0), w(0.095, 0.5, 0), 0.084],
      [w(-0.095, 0.5, 0), w(-0.095, 0.1, 0.02), 0.072],
    ];
    caps.forEach(([a, b, r], i) => capsules.set([...a, ...b, r], i * 7));
    const sph = [
      [w(0, 0.95, 0.02), 0.13],
      [w(-0.085, 0.93, 0.014), 0.148],
      [w(0.085, 0.93, 0.014), 0.148],
    ];
    sph.forEach(([p, r], i) => spheres.set([...p, r], i * 4));
    return w;
  };
  let P = path(0);
  for (const pc of pieces) {
    const w = place(P);
    const { c } = pc;
    // Start on the rest shape placed on the body.
    for (let i = 0; i < c.n; i++) {
      const lx = c.pos[i * 3], ly = c.pos[i * 3 + 1], lz = c.pos[i * 3 + 2];
      const q = w(lx, ly, lz);
      c.pos.set(q, i * 3);
      c.prev.set(q, i * 3);
    }
    pc.anchors = new Float32Array(c.pins.length * 3);
    c.pins.forEach((p, k) => pc.anchors.set(c.pos.subarray(p * 3, p * 3 + 3), k * 3));
    c.anchorPrev.set(pc.anchors);
  }
  let prevP = P;
  for (let t = dt; t <= seconds + 1e-9; t += dt) {
    P = path(t);
    const w = place(P);
    let dYaw = P.yaw - prevP.yaw;
    dYaw = Math.atan2(Math.sin(dYaw), Math.cos(dYaw));
    for (const pc of pieces) {
      pc.local.forEach((l, k) => pc.anchors.set(w(...l), k * 3));
      pc.sector.x = P.x;
      pc.sector.z = P.z;
      pc.sector.fx = -Math.sin(P.yaw);
      pc.sector.fz = -Math.cos(P.yaw);
      stepCloth(pc.c, dt, {
        anchors: pc.anchors,
        wind: [0, 0, 0],
        capsules,
        capsuleCount: 5,
        spheres,
        sphereCount: 3,
        sector: pc.sector,
        spin: { x0: prevP.x, z0: prevP.z, x1: P.x, z1: P.z, a: dYaw },
        ground: { x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 },
      });
    }
    prevP = P;
    if (t >= warm) check({ t, P, cloak: pieces[0].c, sash: pieces[1].c });
  }
}

/** Angle from vertical (degrees) of the back column of the cloak, pin to hem, against the motion. */
function backAngle(c, P) {
  const col = c.cols >> 1;
  const top = col * 3;
  const bot = ((c.rows - 1) * c.cols + col) * 3;
  const fx = -Math.sin(P.yaw);
  const fz = -Math.cos(P.yaw);
  const back = -((c.pos[bot] - c.pos[top]) * fx + (c.pos[bot + 2] - c.pos[top + 2]) * fz);
  const down = c.pos[top + 1] - c.pos[bot + 1];
  return (Math.atan2(back, down) * 180) / Math.PI;
}

/** Largest lift (degrees from hanging straight down) of any cloak column, pin to hem. */
function maxLift(c) {
  let m = 0;
  for (let col = 0; col < c.cols; col++) {
    const top = col * 3;
    const bot = ((c.rows - 1) * c.cols + col) * 3;
    const h = Math.hypot(c.pos[bot] - c.pos[top], c.pos[bot + 2] - c.pos[top + 2]);
    const down = c.pos[top + 1] - c.pos[bot + 1];
    m = Math.max(m, (Math.atan2(h, down) * 180) / Math.PI);
  }
  return m;
}

/** Bearing (radians, 0 ahead) of a point round the body axis. */
function bearing(P, x, z) {
  const fx = -Math.sin(P.yaw);
  const fz = -Math.cos(P.yaw);
  const dx = x - P.x;
  const dz = z - P.z;
  const f = dx * fx + dz * fz;
  const r = dx * -fz + dz * fx;
  return Math.atan2(Math.abs(r), f);
}

/** Paths: straight line, constant circle, S-curve, all at speed v. Facing follows the motion. */
const paths = {
  straight: (v) => (t) => ({ x: 0, z: -v * t, yaw: 0 }),
  circle: (v, R) => (t) => {
    const a = (v * t) / R;
    // Centre at (R, 0): start at the origin heading -z, turning right.
    return { x: R - R * Math.cos(a), z: -R * Math.sin(a), yaw: -a };
  },
  sCurve: (v, R) => (t) => {
    // Integrate heading numerically: heading swings left-right with period ~ 4 s.
    const steps = Math.ceil(t * 120);
    let x = 0, z = 0, yaw = 0;
    const h = t / Math.max(1, steps);
    for (let i = 0; i < steps; i++) {
      const tt = i * h;
      const rate = (v / R) * Math.sin((tt * 2 * Math.PI) / 4);
      yaw += rate * h;
      x += -Math.sin(yaw) * v * h;
      z += -Math.cos(yaw) * v * h;
    }
    return { x, z, yaw };
  },
};

/** Does segment p-q cross triangle a-b-c? (Moller-Trumbore on the segment.) */
function segHitsTri(p, q, a, b, c) {
  const d = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
  const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const h = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]];
  const det = e1[0] * h[0] + e1[1] * h[1] + e1[2] * h[2];
  if (Math.abs(det) < 1e-12) return false;
  const f = 1 / det;
  const s = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const u = f * (s[0] * h[0] + s[1] * h[1] + s[2] * h[2]);
  if (u < 0 || u > 1) return false;
  const qv = [s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]];
  const v = f * (d[0] * qv[0] + d[1] * qv[1] + d[2] * qv[2]);
  if (v < 0 || u + v > 1) return false;
  const t = f * (e2[0] * qv[0] + e2[1] * qv[1] + e2[2] * qv[2]);
  return t >= 0 && t <= 1;
}
const P3 = (c, i) => [c.pos[i * 3], c.pos[i * 3 + 1], c.pos[i * 3 + 2]];

/** Count sash segments (along and across) that pierce a cloak triangle. */
function crossings(cloak, sash) {
  let n = 0;
  const segs = [];
  for (let r = 0; r < sash.rows; r++) {
    for (let c = 0; c < sash.cols; c++) {
      const i = r * sash.cols + c;
      if (c + 1 < sash.cols) segs.push([i, i + 1]);
      if (r + 1 < sash.rows) segs.push([i, i + sash.cols]);
    }
  }
  for (const [i, j] of segs) {
    const p = P3(sash, i);
    const q = P3(sash, j);
    for (let t = 0; t < cloak.tris.length; t += 3) {
      if (segHitsTri(p, q, P3(cloak, cloak.tris[t]), P3(cloak, cloak.tris[t + 1]), P3(cloak, cloak.tris[t + 2]))) n++;
    }
  }
  return n;
}

describe('Caller cloak and sash in motion (real speeds)', () => {
  const mean = (path, secs) => {
    let sum = 0;
    let n = 0;
    drive(path, secs, ({ P, cloak }) => {
      sum += backAngle(cloak, P);
      n++;
    }, { warm: 1.5 });
    return sum / n;
  };

  // v2-play: the default pace fell from 4.25 to 3.49 m/s, so the drag on the cloak fell by (3.49 / 4.25)^2 = 0.67
  // (0.83 at the run, 7.65 to 6.97).
  it('sways gently at a jog (7 to 11 degrees) and streams at a run (30 to 50)', () => {
    const walk = mean(paths.straight(WALK), 4);
    const sprint = mean(paths.straight(SPRINT), 4);
    expect(walk).toBeGreaterThan(7);
    expect(walk).toBeLessThan(11);
    expect(sprint).toBeGreaterThan(30);
    expect(sprint).toBeLessThan(50);
  });

  for (const [name, path, secs] of [
    ['a straight sprint', paths.straight(SPRINT), 3],
    ['a sustained sprint circle', paths.circle(SPRINT, 4), 5],
    ['a tight walking circle', paths.circle(WALK, 2), 5],
    ['an S-curve sprint', paths.sCurve(SPRINT, 3), 6],
  ]) {
    it(`keeps the cloak behind, the sash in front, lift under 70 degrees and no crossing: ${name}`, () => {
      let frame = 0;
      let worstLift = 0;
      let minCloak = Infinity;
      let maxSash = 0;
      let crossed = 0;
      drive(path, secs, ({ P, cloak, sash }) => {
        worstLift = Math.max(worstLift, maxLift(cloak));
        for (let i = 0; i < cloak.n; i++) if (cloak.invMass[i]) minCloak = Math.min(minCloak, bearing(P, cloak.pos[i * 3], cloak.pos[i * 3 + 2]));
        for (let i = 0; i < sash.n; i++) if (sash.invMass[i]) maxSash = Math.max(maxSash, bearing(P, sash.pos[i * 3], sash.pos[i * 3 + 2]));
        if (frame++ % 6 === 0) crossed += crossings(cloak, sash);
        for (let i = 0; i < cloak.n; i++) expect(Number.isFinite(cloak.pos[i * 3])).toBe(true);
      }, { warm: 0.2 });
      expect(worstLift).toBeLessThan(71);
      expect(minCloak).toBeGreaterThanOrEqual(SEPARATION.cloakLo - 1e-4);
      expect(maxSash).toBeLessThanOrEqual(SEPARATION.sashHi + 1e-4);
      expect(crossed).toBe(0);
    });
  }

  it('keeps cloak and sash apart through a run, a hard stop and a reversal', () => {
    // Sprint 2 s, stop dead, stand 1 s, then run back the other way.
    const path = (t) => {
      if (t < 2) return { x: 0, z: -SPRINT * t, yaw: 0 };
      const z0 = -SPRINT * 2;
      if (t < 3) return { x: 0, z: z0, yaw: 0 };
      const k = Math.min(1, (t - 3) / 0.25);
      return { x: 0, z: z0 + SPRINT * (t - 3), yaw: Math.PI * k };
    };
    let crossed = 0;
    let frame = 0;
    drive(path, 5, ({ cloak, sash }) => {
      if (frame++ % 4 === 0) crossed += crossings(cloak, sash);
    }, { warm: 0.1 });
    expect(crossed).toBe(0);
  });

  it('resets only on scripted yaw jumps, never on a fast player turn at a low frame rate', () => {
    // Player yaw eases by 1 - exp(-12 dt): a reversal at 30 fps moves 1.04 rad in a frame.
    expect(turnResponse(Math.PI * (1 - Math.exp(-12 / 30)), 1 / 30)).toBe('none');
    expect(turnResponse(Math.PI * (1 - Math.exp(-12 / 20)), 1 / 20)).toBe('none');
    expect(turnResponse(Math.PI * (1 - Math.exp(-12 / 60)), 1 / 60)).toBe('none');
    // A scripted half-turn in one frame.
    expect(turnResponse(Math.PI, 1 / 60)).toBe('blend');
    expect(turnResponse(0.5, 1 / 60)).toBe('none');
  });
});
