/**
 * Knee at toe-off, from a motion probe run (v2-play part 3): the flexion on the last planted
 * frame, the lowest of the frames around the lift, and the deepest one-frame dip (a frame whose
 * knee is straighter than both its neighbours).
 *   node tools/v2p-knee.mjs [--t0 1.5] [--list] <name ...>        (reads shots/probe/m-<name>.json)
 */
import fs from 'node:fs';
const args = process.argv.slice(2);
let t0 = 1.5;
let list = false;
const names = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--t0') t0 = +args[++i];
  else if (args[i] === '--list') list = true;
  else names.push(args[i]);
}
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len = (a) => Math.hypot(...a);
const flex = (f) => {
  const a = sub(f.kn, f.hip);
  const b = sub(f.an, f.kn);
  return (180 / Math.PI) * Math.acos(Math.max(-1, Math.min(1, (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (len(a) * len(b)))));
};
for (const n of names) {
  const R = JSON.parse(fs.readFileSync(`shots/probe/m-${n}.json`, 'utf8')).rec;
  let offs = 0; let under12 = 0; let under5 = 0; let dips = 0; let worst = 0; let lo = 999; let sum = 0; let jump = 0; let anyDip = 0; let anyT = 0;
  for (const s of [-1, 1]) {
    const k = R.map((r) => flex(r.f[s]));
    for (let i = 2; i < R.length - 3; i++) {
      if (R[i].T < t0) continue;
      const d = Math.min(k[i - 1], k[i + 1]) - k[i];
      if (d > anyDip) { anyDip = d; anyT = R[i].T; }
      jump = Math.max(jump, Math.abs(k[i] - k[i - 1]));
      if (!(R[i - 1].f[s].pl && !R[i].f[s].pl)) continue;
      offs++;
      let m = 999; let dip = 0;
      for (let j = i - 2; j <= i + 2; j++) { m = Math.min(m, k[j]); dip = Math.max(dip, Math.min(k[j - 1], k[j + 1]) - k[j]); }
      if (m < 12) under12++;
      if (m < 5) under5++;
      if (dip > 10) dips++;
      worst = Math.max(worst, dip); lo = Math.min(lo, m); sum += m;
      if (list) console.log(`   ${R[i].T.toFixed(3)} ${s > 0 ? 'R' : 'L'} sp ${R[i - 1].f[s].sp} pitch ${R[i - 1].f[s].pi}  ${k.slice(i - 5, i + 6).map((x, j) => (j === 5 ? '|' : '') + x.toFixed(0)).join(' ')}`);
    }
  }
  console.log(`${n}: ${offs} toe-offs, knee at toe-off mean ${(sum / offs).toFixed(0)} min ${lo.toFixed(0)}, under 12: ${under12}, under 5: ${under5}, dips over 10: ${dips} (worst ${worst.toFixed(0)}); anywhere: dip ${anyDip.toFixed(0)} @${anyT.toFixed(2)}, largest frame change ${jump.toFixed(0)} deg`);
}
