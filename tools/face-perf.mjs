/**
 * What the Caller's head costs (v2/face): time of the whole frame, finished on the GPU, with the head drawn and with
 * it hidden, alternating, per preset and distance. On the integrated GPU unless --rtx.
 *
 *   node tools/face-perf.mjs [--presets low,medium,high] [--rtx] [--rounds 6] [--size 1920x1080] [--root ../other-checkout]
 *
 * Views: close (0.7 m portrait), mid (1.5 m), game (4.6 m, the camera behind the shoulder turned to
 * his face). Prints lower quartiles in ms, with the quarter-to-half spread of the head's own cost
 * over ten blocks; "hair" is the part the hair takes of the head, "L1/h1" the face and hair level drawn.
 */
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(process.argv.includes('--root') ? process.argv[process.argv.indexOf('--root') + 1] : path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const opt = (n, d) => (process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1] : d);
const presets = opt('presets', 'low,medium,high').split(',');
const rounds = Number(opt('rounds', 6));
const [W, H] = opt('size', '1920x1080').split('x').map(Number);
const VIEWS = { close: [0.7, 30], mid: [1.5, 20], game: [4.6, 55] };

const server = await createServer({ root, logLevel: 'error', server: { port: 0, host: '127.0.0.1' } });
await server.listen();
const args = ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--disable-gpu-vsync', '--disable-frame-rate-limit'];
if (process.argv.includes('--rtx')) args.push('--force_high_performance_gpu');
let browser = null;
for (const channel of ['chrome', 'msedge']) {
  browser ??= await chromium.launch({ channel, headless: true, args }).catch(() => null);
}
try {
  for (const preset of presets) {
    const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
    await page.addInitScript((q) => localStorage.setItem('sandwake.settings', JSON.stringify({ quality: q })), preset);
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?debug=1`, { waitUntil: 'load', timeout: 120000 });
    await page.waitForFunction(() => !!window.__sandwake, null, { timeout: 180000 });
    await page.evaluate((q) => window.__sandwake.settings.set('quality', q), preset);
    await page.mouse.click(W / 2, H / 2);
    await page.waitForFunction(() => window.__sandwake.debug.face?.state().ready, null, { timeout: 120000 });
    await page.waitForTimeout(6000);
    for (const [name, [dist, fov]] of Object.entries(VIEWS)) {
      const r = await page.evaluate(
        async ({ dist, fov, rounds }) => {
          const ctx = window.__sandwake;
          const { frameTiming: ft } = await import('/src/core/quality.js');
          if (ctx.state.mode === 'title') ctx.state.mode = 'foot';
          ctx.debug.calm?.();
          ctx.debug.teleport(420, 220);
          ctx.debug.setTime(0.4);
          ctx.debug.face.set({ freeze: true, lod: null });
          const cam = ctx.systems.camera;
          cam.__o ??= cam.update;
          const hb = ctx.debug.caller.rider.sockets.head;
          const V = ctx.camera.position.constructor;
          const hc = new V();
          const S = ctx.world.sunDir;
          const yaw = Math.atan2(-S.x, -S.z) + 0.6;
          ctx.debug.caller.preview({});
          cam.update = (dt, t) => {
            ctx.state.player.yaw = yaw;
            cam.__o.call(cam, dt, t);
            hb.updateWorldMatrix(true, false);
            hc.set(0, 0.078, 0);
            hb.localToWorld(hc);
            const c = ctx.camera;
            const e = hb.matrixWorld.elements;
            const l = Math.hypot(e[8], e[10]);
            c.position.set(hc.x - (e[8] / l) * dist, hc.y + 0.02, hc.z - (e[10] / l) * dist);
            c.lookAt(hc);
            c.fov = fov;
            c.near = 0.05;
            c.updateProjectionMatrix();
          };
          const parts = { skin: [], hair: [] };
          (ctx.scene ?? ctx.world.scene).traverse((o) => {
            if (!o.isMesh) return;
            const n = o.material?.name ?? '';
            if (o.name === 'caller-hair') parts.hair.push(o);
            else if (/^caller-(face|eye|lash|brow)/.test(o.name) || /^caller-(face|eye|lash|brow|skin-head)/.test(n)) parts.skin.push(o);
          });
          const hide = (l, on) => l.forEach((o) => (o.layers.mask = on ? 0 : (o.__mask ??= o.layers.mask)));
          hide([...parts.skin, ...parts.hair], false); // (remembers the masks)
          // Whole frames, each finished on the GPU before the next starts (a pixel is read back), in short
          // turns of the three states so other programs' load falls on all of them alike. (The timer
          // queries of core/quality.js stop answering for long spells on a shared Intel chip.)
          const gl = (ctx.renderer ?? ctx.engine.renderer).getContext();
          const px = new Uint8Array(4);
          let last = 0;
          const frame = () => new Promise((r) => requestAnimationFrame(() => {
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
            const t = performance.now();
            const d = t - last;
            last = t;
            r(d);
          }));
          const sample = async (into) => {
            await frame();
            await frame();
            for (let i = 0; i < 4; i++) into.push(await frame());
          };
          await new Promise((r) => setTimeout(r, 3000));
          const res = { on: [], nohair: [], off: [] };
          for (let i = 0; i < rounds * 10; i++) {
            hide(parts.skin, false);
            hide(parts.hair, false);
            await sample(res.on);
            hide(parts.hair, true);
            await sample(res.nohair);
            hide(parts.skin, true);
            await sample(res.off);
          }
          hide(parts.skin, false);
          hide(parts.hair, false);
          const q = (a, p) => [...a].sort((x, y) => x - y)[Math.floor(a.length * p)];
          const blocks = [];
          for (let b = 0; b < 10; b++) {
            const cut = (a) => a.slice(Math.floor((a.length * b) / 10), Math.floor((a.length * (b + 1)) / 10));
            blocks.push(q(cut(res.on), 0.25) - q(cut(res.off), 0.25));
          }
          // (The lower quartile: other programs only ever add time.)
          const best = (a) => a.sort((x, y) => x - y)[a.length >> 2];
          return { on: best(res.on), nohair: best(res.nohair), off: best(res.off), gpu: ft.gpuName, n: [parts.skin.length, parts.hair.length], level: ctx.debug.face.state().level, hair: ctx.debug.face.state().hairLevel, tris: (parts.hair[0]?.geometry.index?.count ?? 0) / 3, lo: q(blocks, 0.1), hi: q(blocks, 0.9) };
        },
        { dist, fov, rounds },
      );
      const f = (x) => x.toFixed(2).padStart(6);
      console.log(`${preset.padEnd(7)}${name.padEnd(6)} L${r.level}/h${r.hair} ${String(r.tris).padStart(5)} tris  frame ${f(r.on)}  head ${f(r.on - r.off)} [${r.lo.toFixed(1)}..${r.hi.toFixed(1)}]  (hair ${f(r.on - r.nohair)}, skin and eyes ${f(r.nohair - r.off)})  ${JSON.stringify(r.n)} ${/RTX|Intel/.exec(r.gpu ?? '')?.[0] ?? ''}`);
    }
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
