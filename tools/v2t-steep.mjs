// Where sand is steeper than 0.7 and revision 2 was not (test 9), with the layer data.
import * as HF from '../src/world/heightfield.js';
let st = 0x2545f491;
const r = () => { st = (st + 0x6d2b79f5) | 0; let t = Math.imul(st ^ (st >>> 15), 1 | st); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const slope = (f, x, z) => Math.hypot(f(x + 0.5, z) - f(x - 0.5, z), f(x, z + 0.5) - f(x, z - 0.5));
let sand = 0, bad = 0; const hist = {};
for (let i = 0; i < 150000; i++) {
  const x = (r() * 2 - 1) * 5900, z = (r() * 2 - 1) * 5900;
  const s = HF.sampleTerrain(x, z);
  const onSand = s.rock < 0.5 || true;
  if (s.rock > s.sandTop - 3) continue;
  sand++;
  const a = slope(HF.heightAt, x, z);
  if (a <= 0.7) continue;
  const b = slope(HF.heightAtV2, x, z);
  if (a > Math.max(0.7, b + 0.02)) { bad++; const k = (Math.round(s.form)) + 'm'; hist[k] = (hist[k] || 0) + 1; if (bad < 25) console.log(Math.round(x), Math.round(z), a.toFixed(2), b.toFixed(2), 'form', s.form.toFixed(1), 'lee', s.lee.toFixed(2)); }
}
console.log('bad', bad, 'sand', sand, (bad / sand * 100).toFixed(3) + '%', JSON.stringify(hist));
