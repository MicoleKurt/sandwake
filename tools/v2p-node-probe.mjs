/**
 * Fast motion probe without a browser (v2-play part 3): the real player system and the real
 * Caller skeleton (no renderer, no GPU) stepped at a fixed rate in Node over the real terrain
 * or flat ground. Takes the scenario file of tools/motion-probe.mjs and writes the same rows,
 * so tools/motion-probe-report.mjs and tools/v2p-gait-report.mjs read them. No pictures.
 *
 *   node tools/v2p-node-probe.mjs tools/v2p-scenarios.json [name ...]
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const canvasCtx = new Proxy(
  {
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
    getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    measureText: () => ({ width: 0 }),
  },
  { get: (t, k) => (k in t ? t[k] : () => {}), set: () => true },
);
globalThis.document ??= { createElement: () => ({ width: 1, height: 1, style: {}, getContext: () => canvasCtx }) };
const load = (p) => import(pathToFileURL(path.join(root, p)).href);
const THREE = await load('node_modules/three/build/three.module.js');
const { createPlayerSystem } = await load('src/player/player.js');
const hf = await load('src/world/heightfield.js');

const listeners = new Map();
const events = {
  on(n, f) {
    if (!listeners.has(n)) listeners.set(n, new Set());
    listeners.get(n).add(f);
    return () => listeners.get(n).delete(f);
  },
  emit(n, p) {
    for (const f of listeners.get(n) ?? []) f(p);
  },
};
const field = hf;
const keys = new Set();
const edges = new Set();
const input = {
  down: (c) => keys.has(c),
  pressed: (c) => edges.has(c),
  released: () => false,
  held: () => 0,
  look: { dx: 0, dy: 0 },
  move: { x: 0, y: 0 },
  walk: false,
};
const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 5000);
const V3 = THREE.Vector3;
const ctx = {
  scene: new THREE.Scene(), camera, renderer: null, events, input, debug: {},
  quality: { preset: 'high' },
  settings: { get: () => 'high', set() {} },
  state: {
    mode: 'foot', t: 0,
    player: { position: new V3(), velocity: new V3(), yaw: 0, onGround: true, stamina: 100, surface: 'sand' },
    worm: { present: false, position: new V3(), saddle: new V3(), saddleUp: new V3(0, 1, 0), heading: 0, speed: 0, phase: 'away' },
    ride: null,
  },
  systems: {},
  world: {
    storm: 0, wind: { strength: 0.3, x: 1, z: 0, dir: new V3(1, 0, 0) },
    sunDir: new V3(0.4, 0.6, 0.3).normalize(), sunColor: new THREE.Color(1, 1, 1), fogColor: new THREE.Color(1, 1, 1),
    heightAt: () => 0, surfaceAt: () => 'sand', normalAt: (x, z, o) => o.set(0, 1, 0),
  },
};
const player = createPlayerSystem(ctx);
const rider = player.rider;
const g = rider.group;
const B = {};
g.traverse((o) => { if (o.isBone) B[o.name] = o; });
const V = new V3();
const pt = (b, x, y, z) => { V.set(x, y, z).applyMatrix4(b.matrixWorld); return [+V.x.toFixed(5), +V.y.toFixed(5), +V.z.toFixed(5)]; };

const file = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const only = process.argv.slice(3);
fs.mkdirSync('shots/probe', { recursive: true });
for (const sc of file) {
  if (only.length && !only.includes(sc.name)) continue;
  const p = ctx.state.player;
  ctx.quality.preset = sc.quality || 'high';
  events.emit('quality:change', ctx.quality.preset);
  keys.clear();
  input.walk = false;
  const W = ctx.world;
  if (sc.flat || !field) {
    W.heightAt = () => 0;
    W.normalAt = (x, z, o) => o.set(0, 1, 0);
  } else {
    W.heightAt = field.heightAt;
    W.normalAt = field.normalAt;
  }
  const surf = sc.surface ?? 'sand';
  W.surfaceAt = () => surf;
  ctx.systems.scatter = sc.flat || !field ? null : { groundAt: () => undefined };
  let dx = 0;
  let dz = -1;
  if (sc.yaw0 !== undefined) { dx = -Math.sin(sc.yaw0); dz = -Math.cos(sc.yaw0); }
  if (sc.slope && field) {
    const h = W.heightAt;
    let gx = (h(sc.x + 3, sc.z) - h(sc.x - 3, sc.z)) / 6;
    let gz = (h(sc.x, sc.z + 3) - h(sc.x, sc.z - 3)) / 6;
    const gl = Math.hypot(gx, gz) || 1;
    gx /= gl; gz /= gl;
    const s = sc.slope === 'up' ? 1 : -1;
    dx = gx * s; dz = gz * s;
  }
  const yaw = Math.atan2(-dx, -dz);
  p.position.set(sc.x, W.heightAt(sc.x, sc.z) - (surf === 'sand' ? 0.05 : 0), sc.z);
  p.velocity.set(0, 0, 0);
  input.move.x = 0;
  input.move.y = 0;
  p.yaw = yaw;
  p.stamina = 100;
  p.onGround = true;
  camera.position.copy(p.position).add(new V3(-dx * 6, 3, -dz * 6));
  camera.lookAt(camera.position.x + dx, camera.position.y, camera.position.z + dz);
  camera.updateMatrixWorld(true);
  events.emit('player:teleport');
  const dt = 1 / (sc.hz || 60);
  let clock = 0;
  for (let i = 0; i < 90; i++) { clock += dt; player.update(dt, clock); }
  rider.gait.feet.count = 0;
  const rec = [];
  const ev = (sc.events || []).slice().sort((a, b) => a[0] - b[0]);
  let ei = 0;
  let T = 0;
  const steps = [];
  const off = events.on('player:step', (e) => steps.push({ T, side: e.side }));
  while (T < sc.end - 1e-9) {
    edges.clear();
    while (ei < ev.length && ev[ei][0] <= T + 1e-9) {
      const [, k, c] = ev[ei++];
      if (k === 'd') { if (!keys.has(c)) edges.add(c); keys.add(c); if (c === 'KeyC') input.walk = !input.walk; }
      else if (k === 'u') keys.delete(c);
      else new Function('ctx', c)(ctx);
    }
    let k = sc.stick ?? 1;
    if (sc.stickRamp) {
      const Q = sc.stickRamp;
      let i = 0;
      while (i < Q.length - 2 && T > Q[i + 1][0]) i++;
      const u = Math.min(1, Math.max(0, (T - Q[i][0]) / (Q[i + 1][0] - Q[i][0])));
      k = Q[i][1] + (Q[i + 1][1] - Q[i][1]) * u;
    }
    const mx = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
    const my = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0);
    const l = Math.max(1, Math.hypot(mx, my));
    input.move.x = (mx / l) * k;
    input.move.y = (my / l) * k;
    if (sc.keepStamina) p.stamina = 100;
    clock += dt;
    // The camera follows (beyond 25 m the rider drops to its distance detail: flat feet).
    camera.position.set(p.position.x - dx * 6, p.position.y + 3, p.position.z - dz * 6);
    camera.updateMatrixWorld(true);
    player.update(dt, clock);
    T += dt;
    g.updateMatrixWorld(true);
    const F = rider.gait.feet.feet;
    const GP = rider.gait.params;
    const row = {
      r: +GP.r.toFixed(3), Phi: +rider.gait.feet.Phi.toFixed(4), st: +GP.step.toFixed(3), be: +GP.beta.toFixed(3), vg: +GP.vg.toFixed(2), T: +T.toFixed(4),
      x: p.position.x, y: p.position.y, z: p.position.z, yaw: p.yaw, vx: p.velocity.x, vz: p.velocity.z, lean: rider.gait.lean, og: p.onGround,
      pel: pt(B.pelvis, 0, 0, 0), head: pt(B.head, 0, 0.1, 0), hf: pt(B.head, 0, 0.1, -0.1), chest: pt(B.chest, 0, 0.13, 0), wL: pt(B.wristL, 0, 0, 0), wR: pt(B.wristR, 0, 0, 0),
      elL: pt(B.elbowL, 0, 0, 0), elR: pt(B.elbowR, 0, 0, 0), shL: pt(B.shoulderL, 0, 0, 0), shR: pt(B.shoulderR, 0, 0, 0), f: {},
    };
    for (const s of [-1, 1]) {
      const a = s > 0 ? B.ankleR : B.ankleL;
      const k1 = s > 0 ? B.kneeR : B.kneeL;
      const h = s > 0 ? B.hipR : B.hipL;
      const heel = pt(a, 0, -0.08, 0.075);
      const ball = pt(a, 0, -0.08, -0.14);
      row.f[s] = {
        pl: !!F[s].planted, md: F[s].mode, sp: +F[s].sp.toFixed(3), w: +F[s].w.toFixed(3), pi: +F[s].pitch.toFixed(3), tim: F[s].timed,
        heel, ball, toe: pt(a, 0, -0.08, -0.21), an: pt(a, 0, 0, 0), kn: pt(k1, 0, 0, 0), hip: pt(h, 0, 0, 0),
        gh: +W.heightAt(heel[0], heel[2]).toFixed(4), gb: +W.heightAt(ball[0], ball[2]).toFixed(4),
      };
    }
    rec.push(row);
  }
  off();
  fs.writeFileSync(`shots/probe/m-${sc.name}.json`, JSON.stringify({ rec, steps, clamp: ctx.debug.motionClamp || null, surface: surf, dir: { dx, dz }, quality: ctx.quality.preset }));
  console.log(`${sc.name}: ${rec.length} steps, clamp ${JSON.stringify(ctx.debug.motionClamp || null)}`);
  ctx.debug.motionClamp = null;
}
process.exit(0);
