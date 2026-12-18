import { describe, expect, it } from 'vitest';
import { CAPSULE, CLOAK_PARAMS, CLOTH_BUDGET, SPHERE, cloakPanels, createCloth, solveSector, stepCloth } from '../src/player/cloth.js';
import { arcFrame, wearState } from '../src/player/riderMesh.js';

/** Cloak grid hung round a body axis at the origin, facing -z, like the Caller's (pins at shoulder height). */
function cloak(cols, rows) {
  const a0 = 1.85;
  const rest = [];
  for (let r = 0; r < rows; r++) {
    const v = r / (rows - 1);
    for (let c = 0; c < cols; c++) {
      const a = a0 + (2 * Math.PI - 2 * a0) * (c / (cols - 1));
      const rx = 0.27 + 0.05 * v;
      const rz = 0.14 + 0.05 * v;
      rest.push(Math.sin(a) * rx, 1.3 - 0.9 * v, -Math.cos(a) * rz);
    }
  }
  const pinned = [];
  for (let c = 0; c < cols; c++) pinned.push(c);
  const P = CLOAK_PARAMS;
  return createCloth({ cols, rows, rest, pinned, damp: P.damp, cDrag: P.cDrag, dragPow: P.dragPow, dragRef: P.dragRef, flutterEdge: P.flutterEdge, iters: 4, flutter: P.flutter, bendK: P.bendK, bend2K: P.bend2K, bendKu: P.bendKu, bend2Ku: P.bend2Ku, maxAccel: P.maxAccel, hang: P.hang, upDamp: P.upDamp });
}

function anchorsOf(c) {
  const a = new Float32Array(c.pins.length * 3);
  for (let p = 0; p < c.pins.length; p++) a.set(c.pos.subarray(c.pins[p] * 3, c.pins[p] * 3 + 3), p * 3);
  return a;
}

describe('Caller cloak', () => {
  it('has at least 3 strands in each side panel and the back panel at every preset', () => {
    for (const b of Object.values(CLOTH_BUDGET)) {
      const p = cloakPanels(b.cloakCols, 1.85, 0.55);
      expect(p.right).toBeGreaterThanOrEqual(3);
      expect(p.left).toBeGreaterThanOrEqual(3);
      expect(p.back).toBeGreaterThanOrEqual(3);
      expect(p.right + p.back + p.left).toBe(b.cloakCols);
      // The old hem names still resolve to the cloak grid.
      expect(b.hemCols).toBe(b.cloakCols);
      expect(b.hemRows).toBe(b.cloakRows);
    }
  });

  it('keeps the collider slots the rider and the old contract use', () => {
    expect(SPHERE.pelvis).toBe(0);
    expect(SPHERE.pack).toBe(1);
    for (const k of ['torso', 'thighL', 'thighR', 'shinL', 'shinR', 'thighFrontL', 'thighFrontR', 'armL', 'armR', 'foreL', 'foreR']) {
      expect(typeof CAPSULE[k]).toBe('number');
    }
    expect(new Set(Object.values(CAPSULE)).size).toBe(Object.keys(CAPSULE).length);
  });

  it('sector constraint moves particles out of the front cone, keeping radius and height', () => {
    const c = createCloth({ cols: 2, rows: 2, rest: [0, 2, 0.3, 0.1, 2, 0.3, 0.05, 1, -0.3, 0.2, 1, 0.25], pinned: [0, 1] });
    const sec = { x: 0, z: 0, fx: 0, fz: -1, lo: 1.15 };
    const before = Float32Array.from(c.pos);
    solveSector(c, sec);
    // Particle 2 was straight in front: now at the cone edge.
    const x = c.pos[6];
    const z = c.pos[8];
    const bearing = Math.atan2(x, -z);
    expect(Math.abs(bearing)).toBeCloseTo(1.15, 5);
    expect(Math.hypot(x, z)).toBeCloseTo(Math.hypot(before[6], before[8]), 6);
    expect(c.pos[7]).toBe(before[7]);
    // Particle 3 was behind: untouched.
    expect(c.pos[9]).toBe(before[9]);
    expect(c.pos[11]).toBe(before[11]);
  });

  it('stays outside the body and behind it while running and turning', () => {
    const c = cloak(16, 9);
    const anchors = anchorsOf(c);
    // Torso and pelvis as capsules round the axis; a running body moving along -z.
    const capsules = new Float32Array([0, 0.95, 0, 0, 1.4, 0, 0.13, 0.095, 0.93, 0, 0.095, 0.5, 0, 0.085, -0.095, 0.93, 0, -0.095, 0.5, 0, 0.085]);
    const sector = { x: 0, z: 0, fx: 0, fz: -1, lo: 1.15 };
    const env = { anchors, wind: [0, 0, 0], capsules, capsuleCount: 3, sector, ground: { x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 } };
    let yaw = 0;
    for (let f = 0; f < 240; f++) {
      const dt = 1 / 60;
      // Run at 9 m/s, swinging the facing back and forth by 90 degrees.
      const v = 9 * dt;
      const nyaw = Math.sin(f / 30) * (Math.PI / 2);
      const dy = nyaw - yaw;
      yaw = nyaw;
      const cs = Math.cos(dy);
      const sn = Math.sin(dy);
      const fx = -Math.sin(yaw);
      const fz = -Math.cos(yaw);
      for (let p = 0; p < c.pins.length; p++) {
        const k = p * 3;
        const x = anchors[k] - sector.x;
        const z = anchors[k + 2] - sector.z;
        anchors[k] = sector.x + x * cs + z * sn + fx * v;
        anchors[k + 2] = sector.z - x * sn + z * cs + fz * v;
      }
      sector.x += fx * v;
      sector.z += fz * v;
      sector.fx = fx;
      sector.fz = fz;
      for (let q = 0; q < 3; q++) {
        capsules[q * 7] += fx * v;
        capsules[q * 7 + 2] += fz * v;
        capsules[q * 7 + 3] += fx * v;
        capsules[q * 7 + 5] += fz * v;
      }
      // Rotate the leg capsules with the body.
      for (let q = 1; q < 3; q++) {
        for (const e of [0, 3]) {
          const k = q * 7 + e;
          const x = capsules[k] - sector.x;
          const z = capsules[k + 2] - sector.z;
          capsules[k] = sector.x + x * cs + z * sn;
          capsules[k + 2] = sector.z - x * sn + z * cs;
        }
      }
      stepCloth(c, dt, env);
      for (let i = 0; i < c.n; i++) {
        if (c.invMass[i] === 0) continue;
        const dx = c.pos[i * 3] - sector.x;
        const dz = c.pos[i * 3 + 2] - sector.z;
        const y = c.pos[i * 3 + 1];
        // Never in front of the body.
        const fwd = dx * sector.fx + dz * sector.fz;
        expect(fwd).toBeLessThanOrEqual(Math.hypot(dx, dz) * Math.cos(1.15) + 1e-4);
        // Never inside the torso.
        if (y > 0.97 && y < 1.38) expect(Math.hypot(dx, dz)).toBeGreaterThan(0.13 - 0.01);
        expect(Number.isFinite(c.pos[i * 3])).toBe(true);
      }
    }
  });

  it('swings back when running but stays well short of horizontal', () => {
    const c = cloak(16, 9);
    // The sprint's air speed on sand (9 * 0.85 m/s).
    const env = { anchors: anchorsOf(c), wind: [0, 0, 7.65] };
    for (let t = 0; t < 3; t += 1 / 60) stepCloth(c, 1 / 60, env);
    // Back panel: column in the middle, top pin to the last row.
    const col = 8;
    const top = col * 3;
    const bot = ((c.rows - 1) * c.cols + col) * 3;
    const angle = Math.atan2(c.pos[bot + 2] - c.pos[top + 2], c.pos[top + 1] - c.pos[bot + 1]);
    expect(angle).toBeGreaterThan((15 * Math.PI) / 180);
    expect(angle).toBeLessThan((65 * Math.PI) / 180);
  });
});

describe('Caller wear and horn frame', () => {
  it('raises the cowl and wrap in storms, goggles while riding', () => {
    expect(wearState('foot', 0, null)).toEqual({ cowl: false, goggles: false });
    expect(wearState('foot', 0.31, null)).toEqual({ cowl: true, goggles: true });
    expect(wearState('foot', 0.3, null)).toEqual({ cowl: false, goggles: false });
    expect(wearState('riding', 0, null)).toEqual({ cowl: false, goggles: true });
    expect(wearState('mounting', 0, null).goggles).toBe(true);
    expect(wearState('foot', 0, { storm: true })).toEqual({ cowl: true, goggles: true });
    expect(wearState('foot', 0, { goggles: true })).toEqual({ cowl: false, goggles: true });
  });

  it('lays an arc from p0 toward p1, bulging toward pm', () => {
    const A = (100 * Math.PI) / 180;
    const R = 0.5 / A;
    const pt = (t) => ({ x: R * Math.sin(t * A), y: R * (1 - Math.cos(t * A)) });
    const p0 = { x: 0.12, y: 1.548, z: -0.035 };
    const pm = { x: 0.035, y: 1.462, z: 0.152 };
    const p1 = { x: -0.16, y: 1.33, z: 0.175 };
    const m = arcFrame(p0, pm, p1, pt(1));
    const apply = (p) => ({
      x: m[0] * p.x + m[4] * p.y + m[12],
      y: m[1] * p.x + m[5] * p.y + m[13],
      z: m[2] * p.x + m[6] * p.y + m[14],
    });
    const s = apply({ x: 0, y: 0 });
    expect(s.x).toBeCloseTo(p0.x, 9);
    const e = apply(pt(1));
    const d1 = [e.x - p0.x, e.y - p0.y, e.z - p0.z];
    const d2 = [p1.x - p0.x, p1.y - p0.y, p1.z - p0.z];
    const l1 = Math.hypot(...d1);
    const l2 = Math.hypot(...d2);
    expect((d1[0] * d2[0] + d1[1] * d2[1] + d1[2] * d2[2]) / (l1 * l2)).toBeCloseTo(1, 6);
    // The arc's midpoint lies on pm's side of the chord.
    const mid = apply(pt(0.5));
    const chordMid = { x: (s.x + e.x) / 2, y: (s.y + e.y) / 2, z: (s.z + e.z) / 2 };
    const toArc = [mid.x - chordMid.x, mid.y - chordMid.y, mid.z - chordMid.z];
    const toPm = [pm.x - chordMid.x, pm.y - chordMid.y, pm.z - chordMid.z];
    expect(toArc[0] * toPm[0] + toArc[1] * toPm[1] + toArc[2] * toPm[2]).toBeGreaterThan(0);
    // A proper rotation (no mirror): det of the 3 x 3 part is +1.
    const det =
      m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]);
    expect(det).toBeCloseTo(1, 6);
  });
});
