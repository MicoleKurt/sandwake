import { it } from 'vitest';
import { createCloth, stepCloth, CLOAK_PARAMS as K } from '../src/player/cloth.js';
function cloak(cols = 19, rows = 14, P = 4) {
  const rest = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const a = 0.9 + (2 * Math.PI - 1.8) * (c / (cols - 1));
    const rad = 0.2 + 0.006 * r;
    const y = r < P ? 1.5 - 0.04 * r : 1.38 - (r - P + 1) * (0.95 / (rows - P));
    rest.push(Math.sin(a) * rad, y, -Math.cos(a) * rad);
  }
  const pinned = []; for (let i = 0; i < P * cols; i++) pinned.push(i);
  const c = createCloth({ cols, rows, rest, pinned, damp: K.damp, cDrag: K.cDrag, dragPow: K.dragPow, dragRef: K.dragRef, iters: 3, flutter: K.flutter, flutterEdge: K.flutterEdge, bendK: K.bendK, bend2K: K.bend2K, bendKu: K.bendKu, bend2Ku: K.bend2Ku, maxAccel: K.maxAccel, hang: K.hang, upDamp: K.upDamp });
  return { c, rest: Float32Array.from(rest), P, cols };
}
// frames: fn(i)->dt. body moves +x at speed v. returns stats of body-relative per-frame accel (m/s^2) of free particles
function run(label, dtOf, v, wind, seconds = 6) {
  const { c, rest, P, cols } = cloak();
  const np = P * cols; const anchors = new Float32Array(np * 3);
  const env = { anchors, wind, capsules: new Float32Array(7), capsuleCount: 1, spheres: new Float32Array(4), sphereCount: 0 };
  let x = 0, t = 0, i = 0; const n = c.n;
  let p1 = null, p2 = null, d1 = 0, d2 = 0; let sum = 0, cnt = 0, max = 0, maxStretch = 0, nan = false, jerkSum = 0, lagMax = 0;
  const rel = new Float32Array(n * 3);
  while (t < seconds) {
    const dt = dtOf(i++); t += dt; x += v * dt;
    for (let p = 0; p < np; p++) { anchors[p * 3] = rest[p * 3] + x; anchors[p * 3 + 1] = rest[p * 3 + 1]; anchors[p * 3 + 2] = rest[p * 3 + 2]; }
    env.capsules.set([x, 0.9, 0, x, 1.4, 0, 0.14]);
    stepCloth(c, dt, env);
    for (let k = 0; k < n * 3; k++) { rel[k] = c.pos[k] - (k % 3 === 0 ? x : 0); if (!Number.isFinite(rel[k])) nan = true; }
    // pin lag: how far pinned row is from where the body is this frame
    lagMax = Math.max(lagMax, Math.abs(rel[0] - rest[0]));
    if (t > 2 && p2) {
      for (let q = np; q < n; q++) {
        let a2 = 0;
        for (let k = 0; k < 3; k++) { const v1 = (rel[q * 3 + k] - p1[q * 3 + k]) / dt, v0 = (p1[q * 3 + k] - p2[q * 3 + k]) / d1; const a = (v1 - v0) / (0.5 * (dt + d1)); a2 += a * a; }
        const a = Math.sqrt(a2); sum += a; cnt++; if (a > max) max = a;
      }
    }
    for (let q = np; q < n; q++) { const r = c.lra.root[q]; if (r < 0) continue; const d = Math.hypot(c.pos[q*3]-c.pos[r*3], c.pos[q*3+1]-c.pos[r*3+1], c.pos[q*3+2]-c.pos[r*3+2]); maxStretch = Math.max(maxStretch, d / c.lra.maxLen[q]); }
    p2 = p1; p1 = Float32Array.from(rel); d1 = dt;
  }
  // hem angle from vertical of centre column
  const h = (n - cols + (cols >> 1)) * 3, pr = ((P - 1) * cols + (cols >> 1)) * 3;
  const ang = Math.atan2(Math.hypot(rel[h] - rel[pr], rel[h + 2] - rel[pr + 2]), rel[pr + 1] - rel[h + 1]) * 57.3;
  console.log(label.padEnd(44), 'meanAcc', (sum / cnt).toFixed(1).padStart(8), 'maxAcc', max.toFixed(0).padStart(8), 'pinLagMax(m)', lagMax.toFixed(3), 'stretch', maxStretch.toFixed(3), 'hemAngle', ang.toFixed(0), nan ? 'NaN!' : '');
}
it('measure', () => {
  let s = 12345; const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const breeze = [1.0, 0, 0.4];
  run('idle 60Hz steady, breeze', () => 1 / 60, 0, breeze);
  run('idle 60Hz jitter +-3ms', () => 1 / 60 + (rnd() - 0.5) * 0.006, 0, breeze);
  run('idle 144Hz', () => 1 / 144, 0, breeze);
  run('idle 30Hz', () => 1 / 30, 0, breeze);
  run('idle 24Hz', () => 1 / 24, 0, breeze);
  run('run 7.65 60Hz steady', () => 1 / 60, 7.65, breeze);
  run('run 7.65 60Hz jitter', () => 1 / 60 + (rnd() - 0.5) * 0.006, 7.65, breeze);
  run('run 7.65 144Hz', () => 1 / 144, 7.65, breeze);
  run('run 7.65 24Hz', () => 1 / 24, 7.65, breeze);
  run('ride 62 60Hz steady', () => 1 / 60, 62, breeze);
  run('ride 62 60Hz jitter', () => 1 / 60 + (rnd() - 0.5) * 0.006, 62, breeze);
  run('ride 62 144Hz', () => 1 / 144, 62, breeze);
  run('ride 62 24Hz', () => 1 / 24, 62, breeze);
  run('ride 62 60Hz + 250ms hitch each 2s', (i) => (i % 120 === 119 ? 0.25 : 1 / 60), 62, breeze);
  run('run 7.65 60Hz + 250ms hitch each 2s', (i) => (i % 120 === 119 ? 0.25 : 1 / 60), 7.65, breeze);
});
