/**
 * Stick-figure strips of the Caller's gait from the real player and skeleton in Node: no browser,
 * about two seconds a strip, for judging legs, hips and trunk before filming them.
 *
 *   node tools/gait-strip.mjs <walk|jog|run|start|stop> [--surface sand|rock] [--cells 12] [--from t] [--out file.png]
 *
 * Prints joint angles over one stride of the right leg (thigh from the plumb line, knee, foot
 * pitch, pelvis height) and draws the frames from the side and from behind into shots/probe/.
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import * as THREE from 'three';
import { createPlayerRig } from '../tests/helpers/playerRig.js';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const name = process.argv[2] ?? 'jog';
const surface = arg('surface', 'sand');
const cells = +arg('cells', 12);
const quietRun = name === 'run' || name === 'stop';
const V = (b, y = 0, z = 0, x = 0) => new THREE.Vector3(x, y, z).applyMatrix4(b.matrixWorld);
const log = [];
const rig = await createPlayerRig();
const end = name === 'start' ? 1.5 : name === 'stop' ? 6.2 : 7;
const rec = rig.run({
  end, surface, walk: name === 'walk',
  keys: (t) => (name === 'stop' && t > 5 ? [] : quietRun ? ['KeyW', 'ShiftLeft'] : ['KeyW']),
  each(B, p, t) {
    const o = p.position.clone();
    const at = (b, y, z, x) => V(b, y, z, x).sub(o);
    const j = { t, pel: at(B.pelvis), chest: at(B.chest), neck: at(B.neck), head: at(B.head, 0.12), top: at(B.head, 0.22), L: {}, R: {} };
    for (const s of ['L', 'R']) Object.assign(j[s], {
      sh: at(B['shoulder' + s]), el: at(B['elbow' + s]), wr: at(B['wrist' + s]), hip: at(B['hip' + s]), kn: at(B['knee' + s]), an: at(B['ankle' + s]),
      heel: at(B['ankle' + s], -0.08, 0.075), ball: at(B['ankle' + s], -0.08, -0.14), toe: at(B['ankle' + s], -0.08, -0.21),
    });
    log.push(j);
  },
});
const deg = 180 / Math.PI;
// One stride: from a right strike.
let i0 = rec.findIndex((r, i) => i > 0 && r.t > (name === 'start' ? 0 : 4) && r.planted[1] && !rec[i - 1].planted[1]);
let i1 = rec.findIndex((r, i) => i > Math.max(0, i0) && r.planted[1] && !rec[i - 1].planted[1]);
if (i0 < 0) i0 = 0;
if (arg('from')) { i0 = Math.round(+arg('from') * 60); i1 = i0 + +arg('span', 48); }
else if (name === 'start') { i0 = 0; i1 = 80; } else if (name === 'stop') { i0 = 296; i1 = 365; }
console.log(`${name} on ${surface}: v ${rec[i0].v.toFixed(2)} m/s, stride ${((i1 - i0) / 60).toFixed(3)} s`);
console.log('  %   thigh knee foot  ankle-ahead  pelvis  trunk  hipYaw chestYaw  planted');
const steps = 20;
for (let k = 0; k <= steps; k++) {
  const i = Math.round(i0 + ((i1 - i0) * k) / steps);
  const j = log[i]; const g = j.R;
  const thigh = Math.atan2(-(g.kn.z - g.hip.z), g.hip.y - g.kn.y) * deg;
  const foot = Math.atan2(g.ball.y - g.heel.y, -(g.ball.z - g.heel.z)) * deg;
  const trunk = Math.atan2(-(j.neck.z - j.pel.z), j.neck.y - j.pel.y) * deg;
  const yaw = (a, b) => Math.atan2(b.z - a.z, b.x - a.x) * deg;
  const f = (x, w = 5, d = 0) => x.toFixed(d).padStart(w);
  console.log(`${f((100 * k) / steps, 4)} ${f(thigh)} ${f(rec[i].knee[1])} ${f(foot)} ${f(-(g.an.z - g.hip.z), 9, 3)} ${f(j.pel.y, 9, 3)} ${f(trunk, 7, 1)} ${f(yaw(j.L.hip, j.R.hip), 7, 1)} ${f(yaw(j.L.sh, j.R.sh), 7, 1)}    ${rec[i].planted[-1] ? 'L' : '-'}${rec[i].planted[1] ? 'R' : '-'}`);
}
// Drawing: capsules, far side dark.
const cw = 190; const ch = 300; const W = cw * cells; const H = ch * 2; const px = new Uint8Array(W * H * 3).fill(214);
const K = 145;
function cap(x0, y0, x1, y1, r0, r1, c) {
  const R = Math.max(r0, r1) + 1;
  for (let y = Math.max(0, Math.floor(Math.min(y0, y1) - R)); y <= Math.min(H - 1, Math.max(y0, y1) + R); y++) for (let x = Math.max(0, Math.floor(Math.min(x0, x1) - R)); x <= Math.min(W - 1, Math.max(x0, x1) + R); x++) {
    const dx = x1 - x0; const dy = y1 - y0; const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy || 1)));
    const a = Math.max(0, Math.min(1, r0 + (r1 - r0) * t - Math.hypot(x - x0 - dx * t, y - y0 - dy * t) + 0.5));
    if (a > 0) for (let q = 0; q < 3; q++) { const i = (y * W + x) * 3 + q; px[i] += (c[q] - px[i]) * a; }
  }
}
for (let n = 0; n < cells; n++) {
  const j = log[Math.round(i0 + ((i1 - i0) * n) / cells)];
  for (const view of [0, 1]) {
    const P = (p) => [cw * (n + 0.5) + K * (view ? p.x : -p.z) , ch * (view + 1) - 22 - K * p.y];
    const seg = (a, b, r0, r1, c) => cap(...P(a), ...P(b), r0 * K, r1 * K, c);
    cap(cw * n, ch * (view + 1) - 22 , cw * (n + 1), ch * (view + 1) - 22, 1, 1, [170, 150, 120]);
    const limb = (s, c) => {
      const g = j[s];
      seg(g.hip, g.kn, 0.085, 0.06, c); seg(g.kn, g.an, 0.058, 0.04, c); seg(g.heel, g.ball, 0.03, 0.028, c); seg(g.ball, g.toe, 0.028, 0.02, c); seg(g.an, g.heel, 0.04, 0.03, c);
      seg(g.sh, g.el, 0.05, 0.04, c); seg(g.el, g.wr, 0.038, 0.03, c);
    };
    limb('L', [120, 130, 150]);
    if (view) limb('R', [60, 60, 70]);
    seg(j.pel, j.chest, 0.12, 0.13, [70, 74, 86]); seg(j.chest, j.neck, 0.14, 0.09, [70, 74, 86]); seg(j.neck, j.head, 0.05, 0.05, [150, 110, 90]); seg(j.head, j.top, 0.1, 0.1, [90, 60, 45]);
    if (!view) limb('R', [40, 40, 48]);
  }
}
const raw = Buffer.alloc((W * 3 + 1) * H);
for (let y = 0; y < H; y++) Buffer.from(px.buffer, y * W * 3, W * 3).copy(raw, y * (W * 3 + 1) + 1);
const crcT = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const chunk = (type, data) => { const b = Buffer.concat([Buffer.from(type), data]); let c = ~0; for (const v of b) c = crcT[(c ^ v) & 255] ^ (c >>> 8); const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const e = Buffer.alloc(4); e.writeUInt32BE(~c >>> 0); return Buffer.concat([l, b, e]); };
const head = Buffer.alloc(13); head.writeUInt32BE(W, 0); head.writeUInt32BE(H, 4); head[8] = 8; head[9] = 2;
fs.mkdirSync('shots/probe', { recursive: true });
const file = arg('out', `shots/probe/strip-${name}.png`);
fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
console.log(file);
process.exit(0);
