/**
 * v2-terrain probe (spec v2-terrain-sky.md 2.1 / 3.8.3): dune cross-section statistics from
 * the height function alone, plus the sampleTerrain cost.
 *   node tools/v2-terrain-probe.mjs            table for the five probe squares + timing
 *   node tools/v2-terrain-probe.mjs --json     same, as JSON
 * Along-wind transects every 20 m across 800 m squares, 0.5 m step, on sand only. A crest is
 * a zig-zag maximum rising at least 0.3 m above the trough before it.
 */
import * as HF from '../src/world/heightfield.js';

export const PROBE_SITES = [
  ['erg', -1350, -1350],
  ['erg2', -900, 600],
  ['heart', -2600, -2200],
  ['kessamir', 200, -4700],
  ['pans', 100, -2700],
];

const REV2 = process.argv.includes('--rev2');
const hAt = REV2 ? HF.heightAtV2 : HF.heightAt;
const WX = HF.PREVAILING_WIND.x;
const WZ = HF.PREVAILING_WIND.z;

function median(a) {
  if (!a.length) return NaN;
  const s = Float64Array.from(a).sort();
  return s[Math.floor(s.length / 2)];
}
function pct(a, p) {
  if (!a.length) return NaN;
  const s = Float64Array.from(a).sort();
  return s[Math.min(s.length - 1, Math.floor(s.length * p))];
}

/**
 * @param {number} cx
 * @param {number} cz
 * @param {{ size?: number, lineStep?: number, step?: number }} [o]
 */
export function probeSquare(cx, cz, o = {}) {
  const size = o.size ?? 800;
  const lineStep = o.lineStep ?? 20;
  const step = o.step ?? 0.5;
  const n = Math.round(size / step) + 1;
  const h = new Float64Array(n);
  const sand = new Uint8Array(n);
  const rises = [];
  const foots = [];
  const spacings = [];
  const lees = [];
  const smallLees = [];
  let flat = 0;
  let flatRun = 0;
  let slip = 0;
  let total = 0;
  for (let c = -size / 2; c <= size / 2; c += lineStep) {
    for (let i = 0; i < n; i++) {
      const a = -size / 2 + i * step;
      const x = cx + a * WX - c * WZ;
      const z = cz + a * WZ + c * WX;
      const s = HF.sampleTerrain(x, z);
      sand[i] = s.rock < s.sandTop - 0.05 && s.salt < 0.5 ? 1 : 0;
      h[i] = REV2 ? HF.heightAtV2(x, z) : s.h;
    }
    for (let i = 1; i < n - 1; i++) {
      if (!sand[i]) continue;
      total++;
      const sl = Math.abs(h[i + 1] - h[i - 1]) / (2 * step);
      if (sl < 0.02) flat++;
      // Full gradient: one across-wind sample too.
      const x = cx + (-size / 2 + i * step) * WX - (c + step) * WZ;
      const z = cz + (-size / 2 + i * step) * WZ + (c + step) * WX;
      const hc = hAt(x, z);
      const g2 = ((h[i + 1] - h[i - 1]) / (2 * step)) ** 2 + ((hc - h[i]) / step) ** 2;
      if (g2 > 0.25) slip++;
    }
    // Dead flat (runs): samples inside a 12 m window whose height range is under 0.15 m.
    {
      const wn = Math.round(12 / step);
      const mark = new Uint8Array(n);
      for (let i = 0; i + wn < n; i += 2) {
        let lo = Infinity;
        let hi = -Infinity;
        let ok = true;
        for (let k = i; k <= i + wn; k++) {
          if (!sand[k]) ok = false;
          if (h[k] < lo) lo = h[k];
          if (h[k] > hi) hi = h[k];
        }
        if (ok && hi - lo < 0.15) for (let k = i; k <= i + wn; k++) mark[k] = 1;
      }
      for (let i = 1; i < n - 1; i++) if (sand[i] && mark[i]) flatRun++;
    }
    // Zig-zag extrema with 0.3 m hysteresis.
    const ext = [];
    let dir = 0;
    let ei = 0;
    for (let i = 1; i < n; i++) {
      if (dir >= 0) {
        if (h[i] > h[ei]) ei = i;
        else if (h[ei] - h[i] >= 0.3) {
          if (dir === 1 || ext.length === 0) ext.push([ei, 1]);
          dir = -1;
          ei = i;
        }
      }
      if (dir <= 0 && dir !== 0) {
        if (h[i] < h[ei]) ei = i;
        else if (h[i] - h[ei] >= 0.3) {
          ext.push([ei, -1]);
          dir = 1;
          ei = i;
        }
      }
      if (dir === 0 && h[ei] - h[i] >= 0.3) {
        ext.push([ei, -1]);
        dir = 1;
        ei = i;
      }
    }
    let lastCrest = -1;
    for (let k = 1; k < ext.length - 1; k++) {
      if (ext[k][1] !== 1 || ext[k - 1][1] !== -1 || ext[k + 1][1] !== -1) continue;
      const ic = ext[k][0];
      const i0 = ext[k - 1][0];
      const i1 = ext[k + 1][0];
      if (!sand[ic] || !sand[i0] || !sand[i1]) continue;
      const rise = h[ic] - h[i0];
      if (rise < 0.3) continue;
      rises.push(rise);
      const base = Math.max(h[i0], h[i1]);
      const thr = base + 0.1 * (h[ic] - base);
      let l = ic;
      while (l > i0 && h[l] > thr) l--;
      let r = ic;
      while (r < i1 && h[r] > thr) r++;
      foots.push((r - l) * step);
      if (lastCrest >= 0) spacings.push((ic - lastCrest) * step);
      lastCrest = ic;
      let lee = 0;
      for (let i = ic; i < i1 - 2; i++) lee = Math.max(lee, (h[i] - h[i + 2]) / (2 * step));
      lees.push(lee);
      if (rise < 1.8) smallLees.push(lee);
    }
  }
  return {
    crests: rises.length,
    rise: median(rises),
    p10: pct(rises, 0.1),
    p90: pct(rises, 0.9),
    foot: median(foots),
    spacing: median(spacings),
    under6: rises.filter((r) => r < 6).length / Math.max(1, rises.length),
    lee: median(lees),
    smallLeeMax: smallLees.length ? pct(smallLees, 0.98) : 0,
    flat: flat / Math.max(1, total),
    flatRun: flatRun / Math.max(1, total),
    slip: slip / Math.max(1, total),
  };
}

export function timeSample(count = 400000) {
  let s = 0;
  for (let i = 0; i < 20000; i++) s += HF.sampleTerrain(-3000 + (i * 7.31) % 6000, -3000 + (i * 3.77) % 6000).h;
  const t0 = performance.now();
  for (let i = 0; i < count; i++) {
    const x = -5000 + ((i * 61.803) % 10000);
    const z = -5000 + ((i * 0.37 * 97.13) % 10000);
    s += HF.sampleTerrain(x, z).h;
  }
  const ms = performance.now() - t0;
  return { msPer100k: (ms / count) * 1e5, sink: s };
}

if (process.argv[1] && process.argv[1].endsWith('v2-terrain-probe.mjs')) {
  const rows = {};
  for (const [name, x, z] of PROBE_SITES) rows[name] = probeSquare(x, z);
  const t = timeSample();
  if (process.argv.includes('--json')) {
    process.stdout.write(JSON.stringify({ rows, msPer100k: t.msPer100k }, null, 1) + '\n');
  } else {
    const f = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '-');
    console.log('site      crests rise  p10/p90      foot  spacing under6 lee   smallLee98 flat  flatRun slip');
    for (const [k, r] of Object.entries(rows)) {
      console.log(`${k.padEnd(9)} ${String(r.crests).padStart(6)} ${f(r.rise)}  ${f(r.p10)}/${f(r.p90)}  ${f(r.foot, 1).padStart(5)} ${f(r.spacing, 1).padStart(6)}  ${f(r.under6 * 100, 0)}%   ${f(r.lee)}  ${f(r.smallLeeMax)}       ${f(r.flat * 100, 1)}% ${f(r.flatRun * 100, 1)}%  ${f(r.slip * 100, 1)}%`);
    }
    console.log(`sampleTerrain: ${t.msPer100k.toFixed(1)} ms per 100k`);
  }
}
