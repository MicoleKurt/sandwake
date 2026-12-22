/**
 * Frame time in front of a cliff (docs/notes/v2-rocks.md 5.2), for A/B runs of two checkouts.
 *   node tools/v2r-probe.mjs [--root=other/checkout] [--preset=low] [--gpu=high]
 * Prints the median GPU and frame interval over four 2.5 s windows, 30 m from a butte wall,
 * once its near geometry is built. Integrated GPU unless --gpu=high.
 */
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const opt = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
const root = path.resolve(opt('root', path.join(path.dirname(fileURLToPath(import.meta.url)), '..')));
const preset = opt('preset', 'low');
const server = await createServer({ root, logLevel: 'error', server: { port: 0, host: '127.0.0.1', hmr: false, watch: null } });
await server.listen();
const args = ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--disable-gpu-vsync', '--disable-frame-rate-limit'];
if (opt('gpu', '') === 'high') args.push('--force_high_performance_gpu');
const browser = await chromium.launch({ channel: 'chrome', headless: true, args });
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  page.setDefaultTimeout(300000);
  await page.addInitScript((q) => localStorage.setItem('sandwake.settings', JSON.stringify({ quality: q })), preset);
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?debug=1&quality=${preset}`, { timeout: 300000 });
  await page.waitForFunction(() => window.__sandwake?.debug?.rocks && window.__sandwake.systems?.scatter, null, { timeout: 300000 });
  const out = await page.evaluate(async () => {
    const ctx = /** @type {any} */ (window).__sandwake;
    const { frameTiming } = await import('/src/core/quality.js');
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    if (ctx.state.mode === 'title') ctx.state.mode = 'foot';
    ctx.debug.ui?.clear?.();
    ctx.debug.teleport(-1272, -3560);
    ctx.debug.setTime(0.5);
    ctx.debug.rocks.view({ x: -1262, z: -3560, eye: 1.7, yaw: 0.25, pitch: 0.22, fov: 65 });
    for (let i = 0; i < 240; i++) {
      const s = ctx.systems.scatter;
      for (let k = 0; k < 40; k++) s.update(0, performance.now() / 1000);
      if (ctx.debug.rocks.near(-1272, -3830, 'butte')[0]?.lod === 0 && i > 40) break;
      await wait(100);
    }
    await wait(5000);
    const win = [];
    for (let w = 0; w < 4; w++) {
      const g = [];
      const f = [];
      let seq = frameTiming.gpuSeq;
      const t0 = performance.now();
      while (performance.now() - t0 < 2500) {
        await new Promise((r) => requestAnimationFrame(r));
        f.push(frameTiming.intervalMs);
        if (frameTiming.gpuSeq !== seq) g.push(frameTiming.gpuMs);
        seq = frameTiming.gpuSeq;
      }
      const med = (a) => a.sort((x, y) => x - y)[a.length >> 1]?.toFixed(2) ?? null;
      win.push({ gpu: med(g), frame: med(f), n: f.length });
    }
    return { lod: ctx.debug.rocks.near(-1272, -3830, 'butte')[0]?.lod, win };
  });
  console.log(root.split(/[\\/]/).pop(), preset, JSON.stringify(out));
} finally {
  await browser.close();
  await server.close();
}
