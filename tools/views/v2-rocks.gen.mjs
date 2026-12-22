// Writes v2-rocks.json: rock and cliff views at 2 m .. 2 km (docs/notes/v2-rocks.md 5.1).
// `node tools/views/v2-rocks.gen.mjs`. Every view waits for the butte's LOD 0.
import { writeFileSync } from 'node:fs';
const PUMP = 'if (!ctx.__lpPump) ctx.__lpPump = setInterval(() => { const s = ctx.systems.scatter; for (let i = 0; i < 12; i++) s.update(0, performance.now() / 1000); }, 50); const cam=ctx.systems.camera;if(cam.__o)cam.update=cam.__o;ctx.debug.ui?.clear?.();';
const wait = (body) => `${PUMP}const go = () => { const q = []; ctx.systems.scatter.obstaclesNear(-1272, -3330, 520, q); const b = q.find((c) => Math.hypot(c.x + 1272, c.z + 3830) < 3); const lm = ctx.debug.rocks.near(-1272, -3830, 'butte')[0]; if (!b || !lm || lm.lod !== 0) return setTimeout(go, 500); const R = b.r; ${body} }; go();`;
const pose = (x, dz, eye, yaw, pitch, fov = 65) => wait(`ctx.debug.rocks.view({ x: ${x}, z: -3830 + R + ${dz}, eye: ${eye}, yaw: ${yaw}, pitch: ${pitch}, fov: ${fov} });`);
let first = true;
const v = (name, time, js, x = -1272, z = -3640) => {
  const o = { name: `v2r-${name}`, x, z, time, yaw: 0, pitch: 0.1, settle: first ? 60 : 8, js };
  first = false;
  return o;
};
const far = `${PUMP}ctx.debug.rocks.view({ x: 550, z: -2300, eye: 2, yaw: 0.18, pitch: 0.06, fov: 55 });`;
const views = [
  v('wall-30m', 0.5, pose(-1262, 30, 1.7, 0.25, 0.22)),
  v('wall-30m-golden', 0.7, pose(-1262, 30, 1.7, 0.25, 0.22)),
  v('wall-6m', 0.4, pose(-1272, 6, 1.7, 0, 0.25)),
  v('mesa-200m', 0.36, pose(-1272, 200, 2, 0, 0.12)),
  v('apron-feet', 0.5, pose(-1240, 12, 1.7, 1.35, -0.12)),
  v('butte-night', 0.0, pose(-1272, 60, 3, 0, 0.3)),
  v('boulder-2m', 0.36, wait(`const o = []; ctx.systems.scatter.obstaclesNear(-1272, -3560, 90, o); const c = o.filter((e) => e.r > 0.8 && e.r < 1.8).sort((m, n) => Math.hypot(m.x + 1272, m.z + 3580) - Math.hypot(n.x + 1272, n.z + 3580))[0]; if (c) ctx.debug.rocks.view({ x: c.x + 0.6, z: c.z + c.r + 2.2, eye: 1.6, yaw: 0.15, pitch: -0.2, fov: 60 });`)),
  { ...v('mesa-2km', 0.5, far, 550, -2300), settle: 25 },
  v('mesa-2km-golden', 0.72, far, 550, -2300),
];
writeFileSync(new URL('./v2-rocks.json', import.meta.url), `[\n${views.map((o) => `  ${JSON.stringify(o)}`).join(',\n')}\n]\n`);
