/**
 * Stutter report: plays a fixed route (stand, walk, sprint, turn, stream, ride, surge, breach,
 * bite) and looks at every single frame, not at an average. For each part: median, 95th and 99th
 * percentile and longest frame, frames over 50 ms, and for every long frame what happened in it:
 * "shake" is how far the game's time step is from the time between two pictures (motion that is
 * not even although the frames are). The slowest systems, shader programs, geometries and textures that appeared, and the heap
 * falling (a garbage collection). Vsync is on, as for a player.
 *
 *   node tools/stutter.mjs                         this checkout, Low, 1280x720
 *   node tools/stutter.mjs --preset high --size 1920x1080
 *   node tools/stutter.mjs --ab ../other --runs 2  interleaved A/B: other, this, other, this...
 *   node tools/stutter.mjs --alloc                 where the garbage comes from (bytes per frame)
 *   node tools/stutter.mjs --profile               CPU time per system file, and who asks for terrain heights
 *   node tools/stutter.mjs --only walk,ride --cpu 4 (slow the CPU down 4 times, like a phone)
 *   node tools/stutter.mjs --rtx                   the second, faster GPU
 *   node tools/stutter.mjs --json out.json
 */
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const opt = (n, d) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[i + 1] : d;
};
const PRESET = opt('preset', 'low');
const [W, H] = opt('size', '1280x720').split('x').map(Number);
const RUNS = Number(opt('runs', 1));
const OTHER = opt('ab', null);
const CPU = Number(opt('cpu', 1));
const ONLY = opt('only', null)?.split(',');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const key = (page, code, down) => page.evaluate(([c, d]) => window.dispatchEvent(new KeyboardEvent(d ? 'keydown' : 'keyup', { code: c })), [code, down]);
/** Turn the camera steadily for `s` seconds (inside the page, once a frame). */
const turn = (page, rate, s) => page.evaluate(([rate, s]) => {
  const cam = window.__sandwake.systems.camera;
  const t0 = performance.now();
  let last = t0;
  const go = () => {
    const now = performance.now();
    cam.yaw += (rate * (now - last)) / 1000;
    last = now;
    if (now - t0 < s * 1000) requestAnimationFrame(go);
  };
  go();
}, [rate, s]);

/** The route. Each part: what to do, and how many seconds to record. */
const PARTS = [
  { name: 'stand', s: 4 },
  { name: 'walk', s: 8, go: (p) => key(p, 'KeyW', true) },
  { name: 'sprint', s: 10, go: (p) => key(p, 'ShiftLeft', true) },
  { name: 'turn', s: 6, go: (p) => turn(p, 1.4, 6), end: async (p) => { await key(p, 'KeyW', false); await key(p, 'ShiftLeft', false); } },
  { name: 'mount', s: 5, go: (p) => p.evaluate(() => window.__sandwake.debug.mount()) },
  { name: 'ride', s: 14, go: (p) => key(p, 'KeyW', true) },
  { name: 'surge', s: 10, go: (p) => key(p, 'ShiftLeft', true) },
  { name: 'rideturn', s: 8, go: async (p) => { await key(p, 'KeyA', true); await turn(p, 0.8, 8); }, end: async (p) => { await key(p, 'KeyA', false); await key(p, 'ShiftLeft', false); } },
  { name: 'breach', s: 9, go: async (p) => { await key(p, 'Space', true); await sleep(80); await key(p, 'Space', false); } },
];

async function run(root) {
  const server = await createServer({ root, logLevel: 'error', server: { port: 0, host: '127.0.0.1' }, ...(root !== here ? { cacheDir: path.join(root, '.vite-perf') } : {}) });
  await server.listen();
  const args = ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--enable-precise-memory-info'];
  if (flag('rtx')) args.push('--force_high_performance_gpu');
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args });
  const out = [];
  try {
    const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
    page.on('pageerror', (e) => console.log(`[page exception] ${e.message}`));
    const t0 = Date.now();
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?debug=1&quality=${PRESET}`, { waitUntil: 'load', timeout: 180000 });
    await page.waitForFunction(() => document.querySelector('#title')?.classList.contains('ready'), null, { timeout: 400000, polling: 250 });
    const load = (Date.now() - t0) / 1000;
    await page.addStyleTag({ content: '#sandwake-debug{display:none!important}' });
    await page.mouse.click(W / 2, H / 2);
    const cdp = await page.context().newCDPSession(page);
    if (CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
    await page.evaluate(async () => {
      const ft = (await import('/src/core/quality.js')).frameTiming;
      const ctx = window.__sandwake;
      const S = ctx.systems;
      ctx.debug.calm?.();
      ctx.debug.ui?.clear?.();
      if (ctx.state.mode === 'title') ctx.state.mode = 'foot';
      ctx.debug.teleport(-1350, -1350);
      ctx.debug.setTime(0.4);
      S.camera.yaw = 0.6;
      const names = Object.keys(S).filter((k) => typeof S[k]?.update === 'function');
      const cur = new Float64Array(names.length);
      // Shake: how far the game's time step is from the time between the two pictures, ms.
      let shown = 0;
      let shake = null;
      const step = S.input.update;
      S.input.update = function (dt, t) {
        const at = document.timeline.currentTime;
        shake = at - shown > 1 && at - shown < 48 ? Math.abs(dt * 1000 - (at - shown)) : null;
        shown = at;
        return step.call(this, dt, t);
      };
      names.forEach((k, i) => {
        const f = S[k].update;
        S[k].update = function (dt, t) {
          const a = performance.now();
          const r = f.call(this, dt, t);
          cur[i] += performance.now() - a;
          return r;
        };
      });
      // One record per frame, taken at the start of the next one (the input system runs first).
      const info = ctx.renderer.info;
      let lastFrame = -1;
      let prev = null;
      const st = (window.__st = { rows: null, on: false, gpu: ft.gpuName });
      const tick = () => {
        requestAnimationFrame(tick);
        if (ft.frame === lastFrame) return;
        lastFrame = ft.frame;
        const now = { p: info.programs.length, g: info.memory.geometries, x: info.memory.textures, h: performance.memory.usedJSHeapSize };
        if (st.on && prev) {
          // Garbage is only seen when the heap falls; ms is this frame, interval ends at it.
          const top = ft.cpuMs > 14 || ft.intervalMs > 30 ? names.map((k, i) => [k, +cur[i].toFixed(1)]).filter((e) => e[1] > 1.5).sort((a, b) => b[1] - a[1]).slice(0, 5) : null;
          const fresh = now.p > prev.p ? info.programs.slice(prev.p - now.p).map((p) => p.name) : undefined;
          st.rows.push({ fresh, shake, iv: ft.intervalMs, cpu: ft.cpuMs, dp: now.p - prev.p, dg: now.g - prev.g, dx: now.x - prev.x, dh: now.h - prev.h, top });
        }
        prev = now;
        cur.fill(0);
      };
      tick();
    });
    await sleep(7000);
    const gpu = await page.evaluate(() => window.__st.gpu);
    console.log(`[stutter] ${path.basename(root)} on ${gpu}; loaded in ${load.toFixed(1)} s; ${PRESET} ${W}x${H}${CPU > 1 ? ` CPU slowed ${CPU}x` : ''}`);
    for (const part of PARTS) {
      const wanted = !ONLY || ONLY.includes(part.name);
      if (flag('profile') && wanted) {
        await cdp.send('Profiler.enable');
        await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
        await cdp.send('Profiler.start');
      }
      if (flag('alloc') && wanted) await cdp.send('HeapProfiler.startSampling', { samplingInterval: 4096, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
      await page.evaluate(() => { window.__st.rows = []; window.__st.on = true; });
      await part.go?.(page);
      await sleep((wanted ? part.s : Math.min(part.s, 5)) * 1000);
      const rows = await page.evaluate(() => { window.__st.on = false; return window.__st.rows; });
      await part.end?.(page);
      if (flag('alloc') && wanted) report((await cdp.send('HeapProfiler.stopSampling')).profile, part.name, rows.length);
      if (flag('profile') && wanted) cpuReport((await cdp.send('Profiler.stop')).profile, part.name, rows.length);
      if (wanted) out.push({ name: part.name, rows });
    }
  } finally {
    await browser.close();
    await server.close();
  }
  return out;
}

/** Self time per frame by function, and terrain-height time by the code that asked for it. */
function cpuReport(profile, name, frames) {
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  for (const n of profile.nodes) for (const c of n.children || []) nodes.get(c).up = n;
  const self = new Map();
  const asked = new Map();
  const label = (c) => `${c.functionName || '(anonymous)'} ${c.url.replace(/^.*\/(src|node_modules)\//, '').replace(/\?.*$/, '')}:${c.lineNumber + 1}`;
  const field = /world\/(heightfield|regions|structures\/index|scatter|beacons|terrainShadow)\.js|core\/noise\.js|rockLook\/formationShape\.js/;
  profile.samples.forEach((id, i) => {
    const ms = profile.timeDeltas[i] / 1000;
    let n = nodes.get(id);
    const k = label(n.callFrame);
    self.set(k, (self.get(k) || 0) + ms);
    if (!field.test(n.callFrame.url)) return;
    while (n.up && (field.test(n.callFrame.url) || !n.callFrame.url)) n = n.up;
    const a = label(n.callFrame) + ' < ' + (n.up ? label(n.up.callFrame) : '');
    asked.set(a, (asked.get(a) || 0) + ms);
  });
  const show = (m, n) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).forEach(([k, v]) => console.log(`   ${(v / frames).toFixed(2).padStart(6)} ms  ${k}`));
  console.log(`[cpu] ${name}: own time a frame`);
  show(self, 16);
  console.log(`[cpu] ${name}: terrain heights asked for by`);
  show(asked, 12);
  // Bursts: a run of samples inside one system longer than 7 ms, and what it was doing.
  const ofSystem = (n) => {
    const path = [];
    for (; n; n = n.up) path.push(n);
    const i = path.findIndex((p) => p.callFrame.functionName === 'S.<computed>.update');
    return i > 0 ? path.slice(0, i).reverse() : null;
  };
  let run = null;
  const bursts = [];
  const close = () => { if (run && run.ms > 7) bursts.push(run); run = null; };
  profile.samples.forEach((id, i) => {
    const p = ofSystem(nodes.get(id));
    const ms = profile.timeDeltas[i] / 1000;
    const sys = p && p[0].id;
    if (!p || (run && run.sys !== sys)) close();
    if (!p) return;
    run ??= { sys, ms: 0, by: new Map(), name: label(p[0].callFrame) };
    run.ms += ms;
    for (const k of new Set(p.slice(1, 6).map((n) => label(n.callFrame)))) run.by.set(k, (run.by.get(k) || 0) + ms);
  });
  close();
  const kinds = new Map();
  for (const b of bursts) {
    const k = b.name + ' > ' + [...b.by].sort((x, y) => y[1] - x[1]).slice(0, 4).map(([n, v]) => `${n} ${v.toFixed(0)}`).join(', ');
    const id = b.name + [...b.by].sort((x, y) => y[1] - x[1])[0]?.[0];
    const e = kinds.get(id) || { n: 0, ms: 0, k };
    e.n++; e.ms = Math.max(e.ms, b.ms);
    kinds.set(id, e);
  }
  console.log(`[cpu] ${name}: bursts over 7 ms`);
  for (const e of [...kinds.values()].sort((a, b) => b.n * b.ms - a.n * a.ms).slice(0, 10)) console.log(`   ${e.n} times, longest ${e.ms.toFixed(0)} ms: ${e.k}`);
}

/** Bytes per frame by function, own allocations only. */
function report(profile, name, frames) {
  const by = new Map();
  let all = 0;
  const walk = (n) => {
    const c = n.callFrame;
    const b = n.selfSize;
    all += b;
    const id = `${c.functionName || '(anonymous)'} ${c.url.replace(/^.*\/(src|node_modules)\//, '').replace(/\?.*$/, '')}:${c.lineNumber + 1}`;
    if (b) by.set(id, (by.get(id) || 0) + b);
    n.children.forEach(walk);
  };
  walk(profile.head);
  console.log(`[alloc] ${name}: ${(all / frames / 1024).toFixed(1)} KB a frame`);
  for (const [k, v] of [...by].sort((a, b) => b[1] - a[1]).slice(0, 14)) console.log(`   ${(v / frames / 1024).toFixed(2).padStart(7)} KB  ${k}`);
}

const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.round(p * (s.length - 1)))] ?? 0; };
const f1 = (v) => v.toFixed(1).padStart(6);
function table(label, parts, detail) {
  console.log(`\n${label}\n  part       frames    med    p95    p99    max | cpu med   p99    max | >25  >50  | GCs | shake med   p95`);
  for (const { name, rows } of parts) {
    const iv = rows.map((r) => r.iv);
    const cpu = rows.map((r) => r.cpu);
    const sh = rows.map((r) => r.shake).filter((v) => v != null);
    console.log(`  ${name.padEnd(9)} ${String(rows.length).padStart(6)} ${f1(q(iv, 0.5))} ${f1(q(iv, 0.95))} ${f1(q(iv, 0.99))} ${f1(Math.max(...iv))} |  ${f1(q(cpu, 0.5))} ${f1(q(cpu, 0.99))} ${f1(Math.max(...cpu))} | ${String(iv.filter((v) => v > 25).length).padStart(3)}  ${String(iv.filter((v) => v > 50).length).padStart(3)}  | ${String(rows.filter((r) => r.dh < -1e6).length).padStart(3)} |    ${f1(q(sh, 0.5))} ${f1(q(sh, 0.95))}`);
    if (!detail) continue;
    [...rows.entries()].filter(([, r]) => r.iv > 50 || r.cpu > 22).slice(0, 8).forEach(([i, r]) =>
      console.log(`      frame ${i}: ${r.iv.toFixed(0)} ms, cpu ${r.cpu.toFixed(0)}${r.dp ? `, programs ${r.dp} (${(r.fresh || []).join(' ')})` : ''}${r.dg ? `, geometries ${r.dg}` : ''}${r.dx ? `, textures ${r.dx}` : ''}${r.dh < -1e6 ? `, heap ${(r.dh / 1048576).toFixed(0)} MB` : ''} | ${(r.top || []).map((e) => e.join(' ')).join(', ')}`));
  }
}

const roots = OTHER ? [['A ' + OTHER, path.resolve(OTHER)], ['B this', here]] : [['this', here]];
const total = {};
for (let i = 0; i < RUNS; i++) {
  for (const [label, root] of roots) {
    const parts = await run(root);
    table(`${label}, run ${i + 1}`, parts, true);
    (total[label] ??= []).push(parts);
  }
}
if (RUNS > 1) for (const [label, list] of Object.entries(total)) table(`${label}, all runs`, list[0].map((p, i) => ({ name: p.name, rows: list.flatMap((l) => l[i].rows) })), false);
if (opt('json', null)) writeFileSync(path.resolve(opt('json', null)), JSON.stringify(total));
process.exit(0);
