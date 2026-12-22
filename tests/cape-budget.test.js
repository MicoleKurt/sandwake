// Time budget of the cape on the real rider, per preset: solver and mesh writing per frame at
// 60 fps (one 1/60 s tick a frame), sprinting, both pieces (cloak and sash tail), near band.
// The host runs other work (and the other test files in parallel), so every batch also times a
// fixed reference load (the synthetic 19 x 14 cape solver, one tick) and the bound is on the
// ratio; the best of ten batches of 30 frames is kept. Measured on a quiet host (ms per frame):
// Low 0.58, Medium 0.62, High 1.47, Ultra 2.02 (docs/notes/v2-cape.md section 11).
import { describe, it, expect } from 'vitest';
import { writeFileSync } from 'node:fs';
import { buildCaller, pose } from './cape-rig-helpers.js';
import { makeCape, SECTOR } from './cape-helpers.js';
import { stepCapeSim } from '../src/player/cape/sim.js';

/** Bound on cape cost / reference tick cost per preset. */
const RATIO = { low: 4, medium: 4.5, high: 9, ultra: 12 };
const result = {};

function reference() {
  const cape = makeCape();
  const f = { anchors: cape.anchors, capsules: Float32Array.from([0, 0.9, 0, 0, 1.4, 0, 0.14]), capsuleCount: 1, ground: { x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 }, vel: [0, 0, -7.65], omega: [0, 0, 0], wind: [1, 0, 0.4], gravity: [0, -9.81, 0], sector: SECTOR, resync: false };
  for (let i = 0; i < 30; i++) stepCapeSim(cape.sim, 1 / 60, f);
  return (n) => {
    const t0 = performance.now();
    for (let i = 0; i < n; i++) stepCapeSim(cape.sim, 1 / 60, f);
    return (performance.now() - t0) / n;
  };
}

describe('cape time budget', () => {
  for (const preset of ['low', 'medium', 'high', 'ultra']) {
    it(`${preset}: solver plus mesh per frame within ${RATIO[preset]} reference ticks`, async () => {
      const c = await buildCaller(preset);
      const ref = reference();
      const pv = { mode: 'foot', speed: 7.6 };
      pose(c, pv, 60);
      const st = c.cape.stats;
      let best = { ratio: Infinity };
      for (let b = 0; b < 10; b++) {
        const r = ref(30);
        let step = 0;
        let write = 0;
        for (let f = 0; f < 30; f++) {
          pose(c, pv, 1);
          step += st.step;
          write += st.write;
        }
        const total = (step + write) / 30;
        const ratio = total / Math.max(r, 1e-3);
        if (ratio < best.ratio) best = { ratio, total, step: step / 30, write: write / 30, ref: r };
      }
      result[preset] = best;
      expect(best.ratio).toBeLessThan(RATIO[preset]);
    }, 60000);
  }
  it('reports the table', () => {
    const rows = Object.entries(result).map(([k, v]) => `| ${k} | ${v.step.toFixed(2)} | ${v.write.toFixed(2)} | ${v.total.toFixed(2)} | ${v.ref.toFixed(3)} | ${v.ratio.toFixed(2)} |`);
    if (process.env.CAPE_BUDGET_OUT) writeFileSync(process.env.CAPE_BUDGET_OUT, rows.join('\n'));
    expect(rows.length).toBe(4);
  });
});
