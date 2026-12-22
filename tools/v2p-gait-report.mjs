/**
 * Gait numbers from a motion probe run, against the movement reference (v2-play part 3):
 * pace, cadence, stride, duty factor, pelvis bob and side sway, pelvis and chest yaw, list,
 * lean, arm arc, elbow, knee at strike / loading / mid-stance / swing, foot slide of planted
 * feet, peak acceleration, and the largest frame-to-frame jump of the pelvis.
 *   node tools/v2p-gait-report.mjs <name> [t0] [t1]        (reads shots/probe/m-<name>.json)
 */
import fs from 'node:fs';
import path from 'node:path';
const [name, a0, a1] = process.argv.slice(2);
const d = JSON.parse(fs.readFileSync(path.resolve('shots/probe', `m-${name}.json`), 'utf8'));
const t0 = +(a0 ?? 0);
const t1 = +(a1 ?? 1e9);
const R = d.rec.filter((r) => r.T >= t0 && r.T <= t1);
const DEG = 180 / Math.PI;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.hypot(...a);
const ang = (a, b) => DEG * Math.acos(Math.max(-1, Math.min(1, dot(a, b) / (len(a) * len(b) || 1))));
const mean = (a) => a.reduce((x, y) => x + y, 0) / (a.length || 1);
const range = (a) => Math.max(...a) - Math.min(...a);
const f1 = (x) => (Number.isFinite(x) ? x.toFixed(1) : '-');
const dt = R.length > 1 ? R[1].T - R[0].T : 1 / 60;

const speed = R.map((r) => Math.hypot(r.vx, r.vz));
let acc = 0;
for (let i = 3; i < R.length; i++) acc = Math.max(acc, Math.hypot(R[i].vx - R[i - 3].vx, R[i].vz - R[i - 3].vz) / (R[i].T - R[i - 3].T));
const fwdOf = (r) => { const v = Math.hypot(r.vx, r.vz); return v > 0.3 ? [r.vx / v, r.vz / v] : [-Math.sin(r.yaw), -Math.cos(r.yaw)]; };

const bob = []; const sway = []; const pelYaw = []; const shYaw = []; const list = []; const lean = []; const headUp = []; const headYaw = [];
const armAng = { L: [], R: [] }; const elbow = { L: [], R: [] };
const strikes = []; const stance = { '-1': [], 1: [] }; const swing = { '-1': [], 1: [] }; const thighF = { '-1': [], 1: [] };
let flight = 0; let dbl = 0; let slide = 0; const slides = []; let d2 = 0; let d2T = 0; const open = { '-1': null, 1: null };
const unwrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
R.forEach((r, i) => {
  const fw = fwdOf(r); const rt = [-fw[1], fw[0]];
  const along = (v) => v[0] * fw[0] + v[2] * fw[1];
  const side = (v) => v[0] * rt[0] + v[2] * rt[1];
  bob.push(r.pel[1] - r.y); headUp.push(r.head[1] - r.y);
  sway.push(side([r.pel[0] - r.x, 0, r.pel[2] - r.z]));
  const hv = sub(r.f[1].hip, r.f[-1].hip); const sv = sub(r.shR, r.shL);
  pelYaw.push(DEG * Math.atan2(along(hv), side(hv))); shYaw.push(DEG * Math.atan2(along(sv), side(sv)));
  list.push(DEG * Math.atan2(hv[1], Math.hypot(hv[0], hv[2])));
  const tr = sub(r.chest, r.pel); lean.push(DEG * Math.atan2(along(tr), tr[1]));
  for (const s of ['L', 'R']) {
    const up = sub(r['el' + s], r['sh' + s]); const lo = sub(r['w' + s], r['el' + s]);
    armAng[s].push(DEG * Math.atan2(along(up), -up[1])); elbow[s].push(ang(up, lo));
  }
  let pl = 0;
  for (const s of [-1, 1]) {
    const f = r.f[s]; const knee = ang(sub(f.kn, f.hip), sub(f.an, f.kn)); if (f.pl) pl++;
    const th = sub(f.kn, f.hip); thighF[s].push(DEG * Math.atan2(along(th), -th[1]));
    if (f.pl && !open[s]) {
      open[s] = { T: r.T, x: r.x, z: r.z, heel: f.heel, knees: [], sl: 0, ahead: along(sub(f.an, f.hip)), wh: r.f };
      strikes.push({ T: r.T, s, x: f.heel[0], z: f.heel[2], knee, ahead: open[s].ahead, pi: f.pi });
    }
    if (f.pl) {
      const o = open[s]; o.knees.push([f.sp, knee]);
      // Slide: the heel while flat or toe-up, the ball once the heel rises.
      const q = f.pi >= -0.02 ? f.heel : f.ball; const kind = f.pi >= -0.02 ? 'h' : 'b';
      if (o.kind === kind && o.q) { const s1 = Math.hypot(q[0] - o.q[0], q[2] - o.q[2]); o.sl += s1; slide = Math.max(slide, s1 / dt); }
      o.kind = kind; o.q = q;
    } else {
      if (open[s] && open[s].knees.length > 2) { slides.push(open[s].sl); stance[s].push(open[s].knees); }
      open[s] = null; swing[s].push(knee);
    }
  }
  if (r.og && !pl) flight++; if (pl === 2) dbl++;
  if (i > 1) { const j = Math.abs(bob[i] - 2 * bob[i - 1] + bob[i - 2]); if (j > d2) { d2 = j; d2T = r.T; } }
});
const v = mean(speed);
const S = strikes.slice(1);
const cad = S.length > 1 ? (60 * (S.length - 1)) / (S[S.length - 1].T - S[0].T) : NaN;
const alt = S.slice(1).every((q, i) => q.s !== S[i].s);
const at = (arr, lo, hi, fn) => { const k = arr.flatMap((a) => a.filter((q) => q[0] >= lo && q[0] <= hi).map((q) => q[1])); return k.length ? fn(k) : NaN; };
const all = [...stance[-1], ...stance[1]];
const mx = (k) => Math.max(...k);
const width = []; for (let i = 1; i < S.length; i++) { const fw = [R[0].vx, R[0].vz]; const l = Math.hypot(...fw) || 1; width.push(Math.abs(((S[i].x - S[i - 1].x) * -fw[1] + (S[i].z - S[i - 1].z) * fw[0]) / l)); }
const lag = (a, b) => { const m = Math.round((2 * 60) / cad / dt); const ma = mean(a), mb = mean(b); let best = -2, bl = 0; for (let l = -Math.floor(m / 2); l <= Math.floor(m / 2); l++) { let s = 0, n = 0; for (let i = 0; i < a.length; i++) { const j = i + l; if (j < 0 || j >= b.length) continue; s += (a[i] - ma) * (b[j] - mb); n++; } if (n && s / n > best) { best = s / n; bl = l; } } return bl / m; };
console.log(`${name} [${t0}, ${Math.min(t1, R[R.length - 1].T).toFixed(1)}] ${Math.round(1 / dt)} Hz`);
console.log(`  speed ${v.toFixed(2)} (max ${Math.max(...speed).toFixed(2)}) m/s  accel peak ${acc.toFixed(1)}  cadence ${f1(cad)}/min  stride ${((v * 120) / cad).toFixed(2)} m  duty ${(mean([-1, 1].map((s) => R.filter((r) => r.f[s].pl).length / R.length))).toFixed(2)}  flight ${f1((100 * flight) / R.length)}%  double ${f1((100 * dbl) / R.length)}%  alternate ${alt}`);
console.log(`  bob ${f1(100 * range(bob))} cm  head bob ${f1(100 * range(headUp))} cm  sway ${f1(100 * range(sway))} cm  list ${f1(range(list))} deg p-p  pelvis 2nd diff ${(100 * d2).toFixed(2)} cm @${d2T}  step width ${f1(100 * mean(width))} cm`);
const rel = pelYaw.map((q, i) => q - shYaw[i]);
console.log(`  pelvis yaw ${f1(range(pelYaw))} p-p  shoulders ${f1(range(shYaw))} p-p  twist ${f1(range(rel))} p-p  shoulder lag ${lag(pelYaw, shYaw).toFixed(2)} cycle  lean ${f1(mean(lean))} (${f1(Math.min(...lean))}..${f1(Math.max(...lean))}) deg`);
console.log(`  arm arc R ${f1(range(armAng.R))} (${f1(Math.min(...armAng.R))}..${f1(Math.max(...armAng.R))}) L ${f1(range(armAng.L))} (${f1(Math.min(...armAng.L))}..${f1(Math.max(...armAng.L))})  elbow R ${f1(mean(elbow.R))} (${f1(Math.min(...elbow.R))}..${f1(Math.max(...elbow.R))})  R arm vs L thigh lag ${lag(thighF[-1], armAng.R).toFixed(2)} cycle`);
console.log(`  knee strike ${f1(mean(S.map((q) => q.knee)))} loading ${f1(at(all, 0.05, 0.35, mx))} mid ${f1(at(all, 0.4, 0.6, mean))} min ${f1(at(all, 0, 1.2, (k) => Math.min(...k)))}  swing max ${f1(Math.max(0, ...swing[-1], ...swing[1]))}  thigh fwd ${f1(Math.max(...thighF[-1]))} back ${f1(Math.min(...thighF[-1]))}  strike ahead of hip ${mean(S.map((q) => q.ahead)).toFixed(2)} m pitch ${f1(DEG * mean(S.map((q) => q.pi)))}`);
console.log(`  foot slide per stance: mean ${f1(1000 * mean(slides))} mm, max ${f1(1000 * Math.max(0, ...slides))} mm`);
