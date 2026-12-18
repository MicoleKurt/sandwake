import { describe, expect, it } from 'vitest';
import { createCloth, stepCloth } from '../src/player/cloth.js';

/** A hanging strip pinned along row 0, hanging down from (0, y0, 0), width along z. */
function strip(cols, rows, length, width, y0 = 2) {
  const rest = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) rest.push(0, y0 - (r / (rows - 1)) * length, (c / (cols - 1) - 0.5) * width);
  }
  const pinned = [];
  for (let c = 0; c < cols; c++) pinned.push(c);
  return createCloth({ cols, rows, rest, pinned, damp: 0.985, cDrag: 5, iters: 4 });
}

function anchorsOf(c) {
  const a = new Float32Array(c.pins.length * 3);
  for (let p = 0; p < c.pins.length; p++) a.set(c.pos.subarray(c.pins[p] * 3, c.pins[p] * 3 + 3), p * 3);
  return a;
}

function run(c, seconds, env) {
  for (let t = 0; t < seconds; t += 1 / 60) stepCloth(c, 1 / 60, env);
}

describe('Caller cloth', () => {
  it('settles in still air with structural constraints within 3% of rest', () => {
    const c = strip(3, 14, 0.98, 0.16);
    const env = { anchors: anchorsOf(c), wind: [0, 0, 0] };
    run(c, 2, env);
    const { a, b, rest, k, count } = c.cons;
    for (let q = 0; q < count; q++) {
      if (k[q] !== 1) continue;
      const i = a[q] * 3;
      const j = b[q] * 3;
      const d = Math.hypot(c.pos[j] - c.pos[i], c.pos[j + 1] - c.pos[i + 1], c.pos[j + 2] - c.pos[i + 2]);
      expect(Math.abs(d - rest[q]) / rest[q]).toBeLessThan(0.03);
    }
  });

  it('survives a 1,000 m anchor jump without NaN or a stretch spike', () => {
    const c = strip(3, 12, 0.8, 0.15);
    const anchors = anchorsOf(c);
    const env = { anchors, wind: [0, 0, 0] };
    run(c, 0.5, env);
    for (let p = 0; p < c.pins.length; p++) anchors[p * 3] += 1000;
    run(c, 0.5, env);
    for (const v of c.pos) expect(Number.isFinite(v)).toBe(true);
    for (let i = 0; i < c.n; i++) expect(c.pos[i * 3]).toBeGreaterThan(990);
  });

  it('never stretches past the long-range limit in 32 m/s wind', () => {
    const c = strip(3, 14, 0.98, 0.16);
    const env = { anchors: anchorsOf(c), wind: [32, 0, 0] };
    for (let t = 0; t < 3; t += 1 / 60) {
      stepCloth(c, 1 / 60, env);
      for (let i = 0; i < c.n; i++) {
        const r = c.lra.root[i];
        if (r < 0) continue;
        const d = Math.hypot(c.pos[i * 3] - c.pos[r * 3], c.pos[i * 3 + 1] - c.pos[r * 3 + 1], c.pos[i * 3 + 2] - c.pos[r * 3 + 2]);
        expect(d).toBeLessThanOrEqual(c.lra.maxLen[i] * 1.06 + 1e-6);
      }
    }
  });

  it('streams downwind at 30 m/s', () => {
    const c = strip(3, 14, 0.98, 0.16);
    // The strip's face is across the flow (its width runs along z, the wind along x).
    const env = { anchors: anchorsOf(c), wind: [30, 0, 0] };
    run(c, 3, env);
    let dx = 0;
    let dy = 0;
    let dz = 0;
    for (let i = 3; i < c.n; i++) {
      const r = c.lra.root[i];
      dx += c.pos[i * 3] - c.pos[r * 3];
      dy += c.pos[i * 3 + 1] - c.pos[r * 3 + 1];
      dz += c.pos[i * 3 + 2] - c.pos[r * 3 + 2];
    }
    const len = Math.hypot(dx, dy, dz);
    const angle = Math.acos(dx / len);
    expect(angle).toBeLessThan((25 * Math.PI) / 180);
  });

  it('keeps every particle above the ground plane', () => {
    const c = strip(3, 14, 0.98, 0.16, 0.6);
    const ground = { x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 };
    const env = { anchors: anchorsOf(c), wind: [3, 0, 1], ground };
    for (let t = 0; t < 2; t += 1 / 60) {
      stepCloth(c, 1 / 60, env);
      for (let i = 0; i < c.n; i++) expect(c.pos[i * 3 + 1]).toBeGreaterThanOrEqual(0);
    }
  });

  it('collides with a capsule', () => {
    const c = strip(3, 14, 0.98, 0.16);
    const capsules = new Float32Array([0, 2.5, 0, 0, 0.5, 0, 0.1]);
    const env = { anchors: anchorsOf(c), wind: [0, 0, 0], capsules, capsuleCount: 1 };
    // Hang the strip right through the capsule axis, then let it resolve.
    run(c, 1, env);
    for (let i = 0; i < c.n; i++) {
      if (c.invMass[i] === 0) continue;
      const r = Math.hypot(c.pos[i * 3], c.pos[i * 3 + 2]);
      expect(r).toBeGreaterThan(0.1);
    }
  });
});

describe('Caller cloth: robe behaviour', () => {
  /** A skirt: a ring of columns pinned at the top, hanging 0.6 m. */
  function skirt(opts = {}) {
    const cols = 16;
    const rows = 6;
    const rest = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const a = (c / cols) * Math.PI * 2;
        const rad = 0.18 + 0.08 * (r / (rows - 1));
        rest.push(Math.sin(a) * rad, 1 - (r / (rows - 1)) * 0.6, -Math.cos(a) * rad);
      }
    }
    const pinned = [];
    for (let c = 0; c < cols; c++) pinned.push(c);
    return createCloth({ cols, rows, rest, pinned, damp: 0.97, cDrag: 0.6, iters: 4, bendK: 0.6, bend2K: 0.3, ...opts });
  }

  it('caps air acceleration, so a sprint swings the hem back well short of horizontal', () => {
    const c = skirt({ maxAccel: 0.6 * 9.81 });
    // 9 m/s sprint plus a breeze: 12 m/s of relative air from the front.
    const env = { anchors: anchorsOf(c), wind: [0, 0, 12] };
    run(c, 3, env);
    // Angle of the hanging columns from vertical (top pin to bottom particle).
    let worst = 0;
    for (let col = 0; col < c.cols; col++) {
      const top = col * 3;
      const bot = ((c.rows - 1) * c.cols + col) * 3;
      const dy = c.pos[top + 1] - c.pos[bot + 1];
      const dh = Math.hypot(c.pos[bot] - c.pos[top], c.pos[bot + 2] - c.pos[top + 2]);
      worst = Math.max(worst, Math.atan2(dh, dy));
    }
    expect(worst).toBeLessThan((55 * Math.PI) / 180);
  });

  it('never rises over its waist (hang limit), even when the body drops fast', () => {
    const c = skirt({ hang: 0.22, upDamp: 0.35 });
    const anchors = anchorsOf(c);
    const env = { anchors, wind: [0, 0, 0] };
    run(c, 1, env);
    // A jump: up 0.9 m in 0.4 s, then a hard fall of 1.4 m in 0.3 s.
    for (let t = 0; t < 0.7; t += 1 / 60) {
      const dy = t < 0.4 ? (0.9 / 0.4) / 60 : -(1.4 / 0.3) / 60;
      for (let p = 0; p < c.pins.length; p++) anchors[p * 3 + 1] += dy;
      stepCloth(c, 1 / 60, env);
      for (let i = c.cols; i < c.n; i++) {
        const r = c.lra.root[i];
        expect(c.pos[i * 3 + 1]).toBeLessThanOrEqual(c.pos[r * 3 + 1] - 0.22 * c.sAlong[i] + 1e-4);
      }
    }
  });

  it('point colliders keep another cloth (a sash tail) outside them', () => {
    const c = strip(3, 10, 0.8, 0.16);
    const pts = new Float32Array([0, 1.6, 0, 0, 1.5, 0, 0, 1.4, 0]);
    const env = { anchors: anchorsOf(c), wind: [0, 0, 0], points: pts, pointCount: 3, pointR: 0.05 };
    run(c, 1, env);
    for (let i = 0; i < c.n; i++) {
      if (c.invMass[i] === 0) continue;
      for (let q = 0; q < 3; q++) {
        const d = Math.hypot(c.pos[i * 3] - pts[q * 3], c.pos[i * 3 + 1] - pts[q * 3 + 1], c.pos[i * 3 + 2] - pts[q * 3 + 2]);
        expect(d).toBeGreaterThan(0.05 - 0.01);
      }
    }
  });

  it('snap moves the cloth rigidly onto moved anchors with no velocity', () => {
    const c = strip(3, 8, 0.6, 0.16);
    const anchors = anchorsOf(c);
    const env = { anchors, wind: [0, 0, 0] };
    run(c, 1, env);
    const before = Float32Array.from(c.pos);
    for (let p = 0; p < c.pins.length; p++) anchors[p * 3] += 1.5;
    stepCloth(c, 1 / 60, { ...env, snap: true });
    for (let i = 0; i < c.n; i++) {
      expect(c.pos[i * 3] - before[i * 3]).toBeCloseTo(1.5, 1);
      expect(Math.abs(c.pos[i * 3] - c.prev[i * 3])).toBeLessThan(0.02);
    }
  });

  it('adds skip-two bend links only when asked', () => {
    expect(skirt({ bend2K: 0 }).cons.count).toBeLessThan(skirt({ bend2K: 0.3 }).cons.count);
  });
});
