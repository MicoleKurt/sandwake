import { it } from 'vitest';
import { makeCape, drive, hemAngle, lcg } from './cape-helpers.js';
it('table', () => {
  const rnd = lcg();
  const J = () => 1 / 60 + (rnd() - 0.5) * 0.006;
  const rows = [
    ['idle 60', () => 1 / 60, 0], ['idle 144', () => 1 / 144, 0], ['idle jit', J, 0],
    ['walk 60', () => 1 / 60, 4.25],
    ['run 60', () => 1 / 60, 7.65], ['run jit', J, 7.65], ['run 144', () => 1 / 144, 7.65], ['run 24', () => 1 / 24, 7.65], ['run 30', () => 1 / 30, 7.65],
    ['ride 60', () => 1 / 60, 62], ['ride jit', J, 62], ['ride 144', () => 1 / 144, 62], ['ride 24', () => 1 / 24, 62],
    ['run hitch', (i) => (i % 120 === 119 ? 0.25 : 1 / 60), 7.65], ['ride hitch', (i) => (i % 120 === 119 ? 0.25 : 1 / 60), 62],
  ];
  for (const [l, d, v] of rows) {
    const c = makeCape();
    const s = drive(c, { dtOf: d, v: () => v, legs: true });
    console.log(l.padEnd(12), s.mean.toFixed(2).padStart(8), s.max.toFixed(0).padStart(7), hemAngle(c).toFixed(0).padStart(4), s.nan ? 'NaN' : '');
  }
});
