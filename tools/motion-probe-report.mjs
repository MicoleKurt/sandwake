/**
 * Report on a motion probe run (tools/motion-probe.mjs): pelvis range and frame-to-frame
 * jumps, frames with no foot down, swing heights, knee and thigh angles, arm timing against
 * the opposite thigh, and each strike with the ankle ahead of the hip along the travel.
 *   node tools/motion-probe-report.mjs <name> [t0] [t1]
 */
import fs from 'node:fs';
const name = process.argv[2]; const t0 = +(process.argv[3] ?? 0), t1 = +(process.argv[4] ?? 1e9);
const d = JSON.parse(fs.readFileSync(`shots/probe/m-${name}.json`));
const R = d.rec.filter((r) => r.T >= t0 && r.T <= t1);
const deg = (a) => (a * 180) / Math.PI;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.hypot(...a);
const knee = (f) => { const t = sub(f.kn, f.hip), s = sub(f.an, f.kn); return deg(Math.acos(Math.max(-1, Math.min(1, dot(t, s) / len(t) / len(s))))); };
let dirx = d.dir.dx, dirz = d.dir.dz;
const fwdOf = (r) => { const v = Math.hypot(r.vx, r.vz); if (v > 0.3) { dirx = r.vx / v; dirz = r.vz / v; } return [dirx, dirz]; };
const thigh = (f, fw) => { const t = sub(f.kn, f.hip); return deg(Math.atan2(t[0] * fw[0] + t[2] * fw[1], -t[1])); };
let prev = null; const strikes = []; let jumps3 = 0, jumps6 = 0; const jl = []; let pmin = 9, pmax = -9; let flight = 0, n = 0; let noFootRun = 0, worstNoFoot = 0, worstNoFootT = 0;
let maxRise = 0; const kneeStance = { '-1': [], 1: [] }; let thMax = { '-1': -99, 1: -99 }; let kneeSwingMax = 0; let ankleOverHip = -9; let ankleOverHipT = 0;
const arm = [], thL = [];
for (const r of R) {
  const fw = fwdOf(r); const v = Math.hypot(r.vx, r.vz);
  const pel = r.pel[1] - r.y; pmin = Math.min(pmin, pel); pmax = Math.max(pmax, pel);
  if (prev) { const dj = Math.abs(pel - (prev.pel[1] - prev.y)); if (dj > 0.03) { jumps3++; } if (dj > 0.06) { jumps6++; jl.push(`${r.T.toFixed(2)}:${(100 * (pel - (prev.pel[1] - prev.y))).toFixed(1)}`); } }
  const pl = [-1, 1].filter((s) => r.f[s].pl).length; n++;
  if (r.og && pl === 0) { flight++; noFootRun += 1; } else noFootRun = 0;
  if (noFootRun > worstNoFoot) { worstNoFoot = noFootRun; worstNoFootT = r.T; }
  for (const s of [-1, 1]) {
    const f = r.f[s];
    const k = knee(f); const th = thigh(f, fw);
    if (!f.pl) { maxRise = Math.max(maxRise, f.an[1] - r.y); kneeSwingMax = Math.max(kneeSwingMax, k); }
    else kneeStance[s].push(k);
    thMax[s] = Math.max(thMax[s], th);
    const ah = f.an[1] - Math.max(r.f[-1].hip[1], r.f[1].hip[1]); if (ah > ankleOverHip) { ankleOverHip = ah; ankleOverHipT = r.T; }
    if (prev && f.pl && !prev.f[s].pl) {
      const a = (f.an[0] - f.hip[0]) * fw[0] + (f.an[2] - f.hip[2]) * fw[1];
      strikes.push({ T: r.T, s, ahead: +a.toFixed(3), knee: +k.toFixed(0), v: +v.toFixed(2) });
    }
  }
  // arm: right wrist forward of right shoulder along travel; left thigh angle
  arm.push((r.wR[0] - r.shR[0]) * fw[0] + (r.wR[2] - r.shR[2]) * fw[1]); thL.push(thigh(r.f[-1], fw));
  prev = r;
}
const corr = (a, b, lag) => { let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0, m = 0; for (let i = 0; i + lag < a.length; i++) { const x = a[i + lag], y = b[i]; sa += x; sb += y; saa += x * x; sbb += y * y; sab += x * y; m++; } const ca = saa / m - (sa / m) ** 2, cb = sbb / m - (sb / m) ** 2; return (sab / m - (sa / m) * (sb / m)) / Math.sqrt(ca * cb); };
const pct = (a, q) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(q * (s.length - 1))] : NaN; };
console.log(`${name} [${t0},${t1}] frames ${n} pel ${pmin.toFixed(3)}..${pmax.toFixed(3)} jumps>3cm ${jumps3} >6cm ${jumps6} ${jl.slice(0, 8).join(' ')}`);
console.log(` flight(no foot,og) ${(100 * flight / n).toFixed(0)}% longest no-foot run ${worstNoFoot} frames ending T=${worstNoFootT}`);
console.log(` swing ankle max above root ${maxRise.toFixed(3)}  swing knee max ${kneeSwingMax.toFixed(0)}  thigh max L ${thMax[-1].toFixed(0)} R ${thMax[1].toFixed(0)}  ankle-hip max ${ankleOverHip.toFixed(2)} @${ankleOverHipT}`);
console.log(` stance knee min/median L ${pct(kneeStance[-1], 0).toFixed(0)}/${pct(kneeStance[-1], 0.5).toFixed(0)} R ${pct(kneeStance[1], 0).toFixed(0)}/${pct(kneeStance[1], 0.5).toFixed(0)}`);
let best = -2, bl = 0; for (let l = 0; l < 40; l++) { const c = corr(arm, thL, l); if (c > best) { best = c; bl = l; } }
console.log(` arm(R wrist fwd) vs L thigh corr lag0 ${corr(arm, thL, 0).toFixed(2)} best ${best.toFixed(2)} at lag ${bl} frames`);
console.log(' strikes', strikes.slice(0, 40).map((s) => `${s.T.toFixed(2)}${s.s > 0 ? 'R' : 'L'}${s.ahead}`).join(' '));
