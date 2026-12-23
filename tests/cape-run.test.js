// Heavy cloth at a run on the real Caller (review round 2): in still air a 7.65 m/s sprint
// trails the cape at about 35 degrees with its top rows still on the back (the body keeps the
// head wind off the upper back), not streaming out flat; a 62 m/s ride still lays it out near
// horizontal.
import { describe, it, expect, beforeAll } from 'vitest';
import { buildCaller, pose } from './cape-rig-helpers.js';

/** Mean over 60 frames: the back-centre column's angle from vertical (pin line to hem), degrees,
 * and the clearance to the body of the first two hanging rows (back centre, 7 columns), metres. */
function measure(c, pv) {
  pose(c, pv, 150);
  let ang = 0;
  const gap = [0, 0];
  const n = 60;
  for (let f = 0; f < n; f++) {
    pose(c, pv, 1);
    const cl = c.cape.pieces[0];
    const s = cl.sim;
    const cols = s.cols;
    const P = cl.pinRows;
    const p = s.render;
    const mid = Math.floor(cols / 2);
    const a = ((P - 1) * cols + mid) * 3;
    const b = ((s.rows - 1) * cols + mid) * 3;
    ang += (Math.atan2(p[b + 2] - p[a + 2], p[a + 1] - p[b + 1]) * 180) / Math.PI / n;
    for (let k = 0; k < 2; k++) for (let q = mid - 3; q <= mid + 3; q++) gap[k] += cl.clear[((P + k) * cols + q) * 4] / (7 * n);
  }
  return { ang, gap };
}

describe('cape at a run (real rider, still air)', () => {
  let c;
  let rest;
  beforeAll(async () => {
    c = await buildCaller('high');
    c.ctx.world.wind.strength = 0;
    c.ctx.world.wind.gust = 0;
    rest = measure(c, { mode: 'foot', speed: 0 });
  }, 60000);

  it('a 7.65 m/s sprint trails the cape at 30 to 42 degrees, the top rows near the back', () => {
    const m = measure(c, { mode: 'foot', speed: 7.65 });
    console.log(`sprint: ${m.ang.toFixed(1)} deg, first rows ${(m.gap[0] * 100).toFixed(1)} / ${(m.gap[1] * 100).toFixed(1)} cm (rest ${(rest.gap[0] * 100).toFixed(1)} / ${(rest.gap[1] * 100).toFixed(1)})`);
    expect(m.ang).toBeGreaterThan(30);
    expect(m.ang).toBeLessThan(42);
    // The first hanging row lifts at most 2.5 cm off its rest clearance, the second at most 6.
    expect(m.gap[0] - rest.gap[0]).toBeLessThan(0.025);
    expect(m.gap[1] - rest.gap[1]).toBeLessThan(0.06);
  }, 60000);

  it('a jog (4.25 m/s) lifts it 10 to 22 degrees; a 62 m/s ride lays it out past 70', () => {
    const w = measure(c, { mode: 'foot', speed: 4.25 });
    const r = measure(c, { mode: 'ride', speed: 62, saddle: true });
    console.log(`walk ${w.ang.toFixed(1)} deg, ride 62 m/s ${r.ang.toFixed(1)} deg`);
    expect(w.ang).toBeGreaterThan(10);
    expect(w.ang).toBeLessThan(22); // 20.8 with the driving stride, which leans the trunk more
    expect(r.ang).toBeGreaterThan(70);
  }, 60000);
});
