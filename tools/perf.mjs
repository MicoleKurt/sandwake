/**
 * Frame-time harness (scale/perf). Starts its own Vite dev server on a free port, opens the
 * game with the debug API in the locally installed Chrome (or Edge) on the real GPU, and for
 * every quality preset and a few fixed scenes measures the median and 95th-percentile frame
 * time over a window after warm-up. It then switches systems off one at a time and reports
 * how much each one costs (baseline median minus the median without it).
 *
 *   npm run perf                                   every preset, every scene, with attribution
 *   npm run perf -- --presets low,medium           only those presets
 *   npm run perf -- --scenes dunes,ride            only those scenes (dunes, camp, ride, storm)
 *   npm run perf -- --no-attrib                    baselines only
 *   npm run perf -- --seconds 5 --toggle-seconds 3 --warmup 4
 *   npm run perf -- --size 1920x1080               window size (default 1920x1080, DPR 1)
 *   npm run perf -- --vsync                        keep the 60 Hz cap (default: uncapped)
 *   npm run perf -- --auto 40                      run Auto from a fresh profile for 40 s on the
 *                                                  dunes and log what it picks
 *   npm run perf -- --probe                        list the scene's top-level objects and triangles
 *   npm run perf -- --cpu                          per-system JavaScript time of the loop (ms per
 *                                                  frame) for the chosen presets and scenes
 *   npm run perf -- --json out.json                also write the raw numbers
 *   npm run perf -- --wait-idle 10                 wait up to 10 min for other headless
 *                                                  browsers (other tools) to finish first
 *   npm run perf -- --repeat 3                     measure each window 3 times and keep the fastest
 *                                                  (other GPU users only ever add time)
 *   npm run perf -- --root ../other-checkout       measure another checkout of the game (a "before"
 *                                                  tree); without core/quality.js frameTiming it
 *                                                  times requestAnimationFrame instead (no GPU column)
 *   npm run perf -- --shots                        save one capture per preset and scene to
 *                                                  shots/perf/<preset>-<scene>.png
 *
 * Frames are uncapped (--disable-gpu-vsync --disable-frame-rate-limit) so a frame that takes
 * 6 ms reads 6 ms, not 16.7. "gpu" is the GPU time of the whole frame from
 * EXT_disjoint_timer_query_webgl2 when the browser exposes it ("-" otherwise); "cpu" is the
 * JavaScript time of the game loop. The frame time is what the player gets. "best" is the
 * lowest median of any one-second slice of the window: on a quiet machine it equals the
 * median; when other programs take the GPU for part of the window it is the frame time the
 * game reaches with the GPU to itself. Rows measured while another headless browser was
 * running are marked with *.
 */
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import { mkdir, writeFile } from 'node:fs/promises';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---------------------------------------------------------------------------------------
// Arguments

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[i + 1] : def;
};
const PRESETS = opt('presets', 'low,medium,high,ultra').split(',');
// Riding last: there is no instant dismount, and each preset reloads the page anyway.
const SCENE_NAMES = opt('scenes', 'dunes,camp,storm,ride').split(',');
const SECONDS = Number(opt('seconds', 5));
const TOGGLE_SECONDS = Number(opt('toggle-seconds', 3));
const WARMUP = Number(opt('warmup', 4));
const [W, H] = opt('size', '1920x1080').split('x').map(Number);
const ATTRIB = !flag('no-attrib');
const VSYNC = flag('vsync');
const AUTO = flag('auto') ? Number(opt('auto', 40)) || 40 : 0;
const PROBE = flag('probe');
const CPU = flag('cpu');
const SHOTS = flag('shots');
const JSON_OUT = opt('json', null);
const REPEAT = Math.max(1, Number(opt('repeat', 1)));
const WAIT_IDLE = flag('wait-idle') ? Number(opt('wait-idle', 10)) || 10 : 0;
const root = opt('root', null) ? path.resolve(opt('root', null)) : here;

/**
 * Systems switched off one at a time. `match` picks top-level scene objects by name; `js`
 * runs extra page code with `ctx` and `on` (false = switch off) in scope.
 */
const CATEGORIES = {
  terrain: { match: /^terrain$/ },
  shadows: { js: 'ctx.renderer.shadowMap.autoUpdate = on; ctx.renderer.shadowMap.needsUpdate = on;' },
  post: { js: 'ctx.systems.post.bypass = !on;' },
  character: {
    match: /^caller/,
    js: 'const r = ctx.systems.player.rider; if (!on) { r.__u = r.__u || r.update; r.update = () => {}; } else if (r.__u) { r.update = r.__u; }',
  },
  creature: { match: /^waker/ },
  scatter: { match: /^(rocks|dressing|glassbloom|spire-|beacon-)/ },
  particles: { match: /^(particles|footprints|ground-drift|crest-streamers|dust-devil|birds|dust-motes|storm-)/ },
};

/** Scene setups (run once per preset). `hold` keys stay pressed while measuring. */
const SCENES = {
  dunes: { label: 'dunes on foot', x: -1350, z: -1350, time: 0.62, yaw: 0.6, pitch: 0.12 },
  camp: { label: 'camp rock', x: 0, z: 0, time: 0.3, yaw: 0, pitch: 0.1 },
  ride: { label: 'riding at cruise', x: -1350, z: -1350, time: 0.6, yaw: 0.6, pitch: 0.15, ride: true },
  storm: { label: 'storm', x: -1350, z: -1350, time: 0.55, yaw: 0.6, pitch: 0.12, storm: true },
};

// ---------------------------------------------------------------------------------------
// Helpers

/** Other headless Chrome GPU processes running on this machine (other tools on the GPU). */
function headlessGpuProcesses() {
  try {
    const out = execSync(
      'powershell -NoProfile -Command "(Get-CimInstance Win32_Process -Filter \\"Name=\'chrome.exe\' or Name=\'msedge.exe\'\\" | Where-Object { $_.CommandLine -match \'--headless\' -and $_.CommandLine -match \'gpu-process\' }).Count"',
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    );
    return Number(out.trim()) || 0;
  } catch {
    return 0;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmt = (v, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? '-' : v.toFixed(d));
const pad = (s, n) => String(s).padStart(n);
const padR = (s, n) => String(s).padEnd(n);

async function launchBrowser() {
  const args = ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio'];
  if (!VSYNC) args.push('--disable-gpu-vsync', '--disable-frame-rate-limit');
  for (const channel of ['chrome', 'msedge']) {
    try {
      return await chromium.launch({ channel, headless: true, args });
    } catch {
      /* try the next installed browser */
    }
  }
  throw new Error('Neither Chrome nor Edge could be launched.');
}

// ---------------------------------------------------------------------------------------
// Main

if (WAIT_IDLE) {
  const until = Date.now() + WAIT_IDLE * 60000;
  let n = headlessGpuProcesses();
  while (n > 0 && Date.now() < until) {
    console.log(`[perf] ${n} other headless browser(s) on the GPU; waiting...`);
    await sleep(15000);
    n = headlessGpuProcesses();
  }
  if (n > 0) console.log(`[perf] still ${n} other headless browser(s) after ${WAIT_IDLE} min: numbers will be noisy`);
}
const othersAtStart = headlessGpuProcesses();

const server = await createServer({
  root,
  logLevel: 'error',
  server: { port: 0, host: '127.0.0.1' },
  ...(root !== here ? { cacheDir: path.join(root, '.vite-perf') } : {}),
});
await server.listen();
const port = server.httpServer.address().port;
const browser = await launchBrowser();
let errors = 0;
const results = [];

try {
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  page.on('console', (m) => {
    const text = m.text();
    if (text.startsWith('Failed to load resource')) return;
    if (m.type() === 'error') {
      errors++;
      console.log(`[page error] ${text}`);
    }
    if (text.startsWith('[quality]')) console.log(`[page] ${text}`);
  });
  page.on('pageerror', (e) => {
    errors++;
    console.log(`[page exception] ${e.message}`);
  });

  // Each preset gets a fresh page load with the preset pinned in the URL (no Auto, no
  // mid-run rebuild, no state left over from riding). A fresh profile starts on Auto.
  let info = { gpu: '', timer: false };
  async function loadPage(preset) {
    const q = preset ? `&quality=${preset}` : '';
    await page.goto(`http://127.0.0.1:${port}/?debug=1${q}`, { waitUntil: 'load', timeout: 120000 });
    await page.waitForFunction(() => !!window.__sandwake, null, { timeout: 240000 });
    // The loading screen skips drawing while it builds: measured frames must come after it.
    await page.waitForFunction(() => document.querySelector('#title')?.classList.contains('ready'), null, { timeout: 240000, polling: 250 });
    await page.addStyleTag({ content: '#sandwake-debug{display:none!important}' });
    await page.evaluate(async () => {
      const ft = (await import('/src/core/quality.js')).frameTiming;
      if (ft) {
        window.__ft = ft;
        return;
      }
      // A checkout without the engine's frame timing: time requestAnimationFrame callbacks.
      const fb = (window.__ft = { gpuName: '', gpuTimer: false, rec: null });
      const raf = window.requestAnimationFrame.bind(window);
      let last = 0;
      window.requestAnimationFrame = (cb) =>
        raf((t) => {
          const t0 = performance.now();
          const iv = last ? t0 - last : 0;
          last = t0;
          cb(t);
          if (fb.rec && iv > 0) {
            fb.rec.iv.push(iv);
            fb.rec.cpu.push(performance.now() - t0);
          }
        });
    });
    info = await page.evaluate(() => ({ gpu: window.__ft.gpuName, timer: window.__ft.gpuTimer }));
    await page.mouse.click(W / 2, H / 2);
    await sleep(500);
  }
  await loadPage(AUTO || PROBE ? null : PRESETS[0]);
  console.log(`[perf] GPU: ${info.gpu || 'unknown'}; GPU timer queries: ${info.timer ? 'yes' : 'no'}; window ${W}x${H}; ${VSYNC ? 'vsync' : 'uncapped'}; other headless browsers on the GPU: ${othersAtStart}`);

  /** Run in the page: position the player, camera, time and weather for a scene. */
  async function setupScene(s) {
    await page.evaluate((s) => {
      const ctx = window.__sandwake;
      ctx.debug.calm?.();
      ctx.debug.ui?.clear?.();
      if (ctx.state.mode === 'title') ctx.state.mode = 'foot';
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW' }));
      ctx.debug.teleport(s.x, s.z);
      ctx.debug.setTime(s.time);
      const cam = ctx.systems.camera;
      cam.yaw = s.yaw;
      cam.pitch = s.pitch;
      if (s.storm) ctx.debug.storm(600, 0);
    }, s);
    if (s.ride) {
      await sleep(1500);
      await page.evaluate(() => {
        const ctx = window.__sandwake;
        ctx.debug.mount();
      });
      await sleep(800);
      await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' })));
    }
    await waitReady();
    if (s.storm) await page.waitForFunction(() => window.__sandwake.world.storm > 0.8, null, { timeout: 40000, polling: 250 }).catch(() => console.log('[perf] storm did not build past 0.8'));
    await sleep(WARMUP * 1000);
    if (s.ride) {
      const v = await page.evaluate(() => ({ mode: window.__sandwake.state.mode, speed: window.__sandwake.state.worm.speed }));
      if (v.mode !== 'riding' || v.speed < 20) console.log(`[perf] ride: mode ${v.mode}, speed ${v.speed.toFixed(1)} m/s`);
    }
  }

  async function waitReady() {
    await page
      .waitForFunction(
        () => {
          const t = window.__sandwake.systems.world.terrain;
          const fs = t.farShadow?.state;
          return t.stats?.ready !== false && !(fs?.near?.busy || fs?.far?.busy);
        },
        null,
        { timeout: 30000, polling: 200 },
      )
      .catch(() => console.log('[perf] terrain not ready after 30 s'));
  }

  /**
   * Measure REPEAT windows of `seconds` and keep the one with the lowest median. `busy` is
   * set when another headless browser was on the GPU when the kept window ended.
   */
  async function measure(seconds) {
    let best = null;
    for (let i = 0; i < REPEAT; i++) {
      const m = await measureOnce(seconds);
      if (!best || m.med < best.med) best = m;
    }
    best.busy = headlessGpuProcesses() - 1 > 0;
    return best;
  }

  /**
   * Measure frames for `seconds`. The engine records every frame into `frameTiming.rec`
   * while this waits on a plain timer (a second rAF loop here would starve the task that
   * delivers GPU timer results). Returns the median and 95th percentile over the whole
   * window and `best`: the lowest median of any one-second slice of it. On a machine that
   * is doing nothing else the two medians agree; when something else takes the GPU for part
   * of the window, `best` is the frame time the game reaches when it has the GPU to itself
   * (other users only ever add time), which is the number the cost columns use.
   */
  async function measureOnce(seconds) {
    return page.evaluate(async (seconds) => {
      const ft = window.__ft;
      const q = (a, p) => {
        if (!a.length) return null;
        const s = [...a].sort((x, y) => x - y);
        return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))];
      };
      const all = { iv: [], cpu: [], gpu: [] };
      let best = Infinity;
      const slices = Math.max(1, Math.round(seconds));
      for (let i = 0; i < slices; i++) {
        const rec = (ft.rec = { iv: [], cpu: [], gpu: [] });
        await new Promise((resolve) => setTimeout(resolve, (seconds * 1000) / slices));
        ft.rec = null;
        all.iv.push(...rec.iv);
        all.cpu.push(...rec.cpu);
        all.gpu.push(...rec.gpu);
        if (rec.iv.length >= 3) best = Math.min(best, q(rec.iv, 0.5));
      }
      const ctx = window.__sandwake;
      const r = ctx.renderer.info.render;
      return {
        frames: all.iv.length,
        med: q(all.iv, 0.5),
        p95: q(all.iv, 0.95),
        best: Number.isFinite(best) ? best : q(all.iv, 0.5),
        cpu: q(all.cpu, 0.5),
        gpu: q(all.gpu, 0.5),
        // The fastest frames: what the GPU needs when no other program holds it.
        gpuLow: q(all.gpu, 0.05),
        gpuN: all.gpu.length,
        calls: r.calls,
        tris: r.triangles,
        scale: ctx.renderer.getPixelRatio(),
      };
    }, seconds);
  }

  async function toggle(cat, on) {
    await page.evaluate(
      ({ cat, on, match, js }) => {
        const ctx = window.__sandwake;
        if (match) {
          const re = new RegExp(match);
          for (const o of ctx.scene.children) {
            if (!re.test(o.name)) continue;
            if (!on) {
              o.userData.__perfVis = o.visible;
              o.visible = false;
            } else if (o.userData.__perfVis !== undefined) {
              o.visible = o.userData.__perfVis;
              delete o.userData.__perfVis;
            }
          }
        }
        if (js) new Function('ctx', 'on', js)(ctx, on);
      },
      { cat, on, match: CATEGORIES[cat].match?.source ?? null, js: CATEGORIES[cat].js ?? null },
    );
  }

  if (PROBE) {
    await setupScene(SCENES.dunes);
    const list = await page.evaluate(() => {
      const ctx = window.__sandwake;
      const out = [];
      for (const o of ctx.scene.children) {
        let tris = 0;
        let meshes = 0;
        o.traverse((m) => {
          if (!m.isMesh || !m.geometry) return;
          meshes++;
          const g = m.geometry;
          const n = g.index ? g.index.count / 3 : (g.attributes.position?.count ?? 0) / 3;
          tris += n * (m.isInstancedMesh ? m.count : 1);
        });
        out.push({ name: o.name || o.type, type: o.type, visible: o.visible, meshes, tris: Math.round(tris) });
      }
      return out;
    });
    for (const o of list) console.log(`${padR(o.name, 28)} ${padR(o.type, 14)} ${o.visible ? 'on ' : 'off'} meshes ${pad(o.meshes, 4)} tris ${pad(o.tris, 9)}`);
  } else if (CPU) {
    // Per-system JavaScript time: every system's update is wrapped for the window. The
    // "post" row is the render itself (draw-call submission for every pass).
    for (const [pi, preset] of PRESETS.entries()) {
      if (pi > 0) await loadPage(preset);
      for (const name of SCENE_NAMES) {
        await setupScene(SCENES[name]);
        const rows = await page.evaluate(async (seconds) => {
          const ctx = window.__sandwake;
          const S = ctx.systems;
          const acc = {};
          const orig = {};
          for (const k of Object.keys(S)) {
            const sys = S[k];
            if (!sys || typeof sys.update !== 'function') continue;
            acc[k] = [];
            orig[k] = sys.update;
            sys.update = function (dt, t) {
              const t0 = performance.now();
              const r = orig[k].call(this, dt, t);
              acc[k].push(performance.now() - t0);
              return r;
            };
          }
          await new Promise((r) => setTimeout(r, seconds * 1000));
          for (const k of Object.keys(orig)) S[k].update = orig[k];
          const med = (a) => (a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : 0);
          const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
          return Object.keys(acc).map((k) => ({ k, med: med(acc[k]), mean: mean(acc[k]), n: acc[k].length }));
        }, SECONDS);
        rows.sort((a, b) => b.mean - a.mean);
        const total = rows.reduce((x, r) => x + r.mean, 0);
        console.log(`\n[cpu] ${preset} ${name}: ${fmt(total)} ms per frame in system updates (${rows[0]?.n ?? 0} frames)`);
        for (const r of rows) if (r.mean >= 0.05) console.log(`  ${padR(r.k, 12)} mean ${pad(fmt(r.mean, 2), 7)}  median ${pad(fmt(r.med, 2), 7)}`);
        results.push({ cpu: true, preset, scene: name, rows });
      }
    }
  } else if (AUTO) {
    await setupScene(SCENES.dunes);
    const t0 = Date.now();
    let last = '';
    while (Date.now() - t0 < AUTO * 1000) {
      const s = await page.evaluate(() => {
        const q = window.__sandwake.quality;
        return `${q.preset} scale ${q.renderScale.toFixed(2)} ${q.autoInfo ? q.autoInfo.state + ' ' + (q.autoInfo.medMs ?? 0).toFixed(1) + ' ms' : ''}`;
      });
      if (s !== last) console.log(`[auto] ${((Date.now() - t0) / 1000).toFixed(1)} s: ${s}`);
      last = s;
      await sleep(500);
    }
    const m = await measure(SECONDS);
    console.log(`[auto] settled: frame ${fmt(m.med)} ms median, ${fmt(m.p95)} ms p95 (${fmt(1000 / m.med, 0)} fps)`);
    results.push({ auto: true, final: last, ...m });
  } else {
    if (SHOTS) await mkdir(path.join(root, 'shots', 'perf'), { recursive: true });
    for (const [pi, preset] of PRESETS.entries()) {
      if (pi > 0) await loadPage(preset);
      await sleep(1500);
      for (const name of SCENE_NAMES) {
        const s = SCENES[name];
        await setupScene(s);
        const base = await measure(SECONDS);
        const row = { preset, scene: name, ...base, cost: {} };
        if (SHOTS) await page.screenshot({ path: path.join(root, 'shots', 'perf', `${preset}-${name}.png`) });
        if (ATTRIB) {
          for (const cat of Object.keys(CATEGORIES)) {
            await toggle(cat, false);
            await sleep(700);
            const m = await measure(TOGGLE_SECONDS);
            await toggle(cat, true);
            await sleep(400);
            row.cost[cat] = base.best - m.best;
            if (m.busy) row.busy = true;
          }
        }
        results.push(row);
        console.log(
          `[perf] ${padR(preset, 6)} ${padR(name, 6)} frame ${fmt(base.med)} ms (p95 ${fmt(base.p95)}, best second ${fmt(base.best)}) cpu ${fmt(base.cpu)} gpu ${fmt(base.gpu)}${row.busy ? ' *busy' : ''}` +
            (ATTRIB ? ' | ' + Object.entries(row.cost).map(([k, v]) => `${k} ${fmt(v)}`).join(' ') : ''),
        );
      }
    }

    // Table
    const cats = ATTRIB ? Object.keys(CATEGORIES) : [];
    const head = ['preset', 'scene', 'fps', 'med ms', 'p95 ms', 'best ms', 'cpu', 'gpu', 'calls', 'tris k', ...cats];
    const widths = [7, 7, 5, 7, 7, 7, 6, 6, 6, 7, ...cats.map((c) => Math.max(6, c.length))];
    const line = (cells) => '| ' + cells.map((c, i) => (i < 2 ? padR(c, widths[i]) : pad(c, widths[i]))).join(' | ') + ' |';
    console.log('');
    console.log(`Frame time at ${W}x${H}, ${VSYNC ? 'vsync' : 'uncapped'}, ${SECONDS} s after ${WARMUP} s warm-up; GPU: ${info.gpu || 'unknown'}. "best" is the lowest one-second median (the frame time with the GPU to itself), fps is 1000 / best; cost columns: ms of "best" saved when that system is off.`);
    console.log(line(head));
    console.log('|' + widths.map((w) => '-'.repeat(w + 2)).join('|') + '|');
    for (const r of results)
      console.log(
        line([r.preset, r.scene + (r.busy ? '*' : ''), fmt(1000 / r.best, 0), fmt(r.med), fmt(r.p95), fmt(r.best), fmt(r.cpu), fmt(r.gpu), r.calls, fmt(r.tris / 1000, 0), ...cats.map((c) => fmt(r.cost[c]))]),
      );
    const busy = results.filter((r) => r.busy).length;
    if (busy) console.log(`\n* ${busy} of ${results.length} rows were measured while another headless browser was using the GPU: read "best", not "med".`);
  }
  if (JSON_OUT) await writeFile(path.resolve(JSON_OUT), JSON.stringify({ gpu: info.gpu, size: [W, H], vsync: VSYNC, results }, null, 2));
} finally {
  await browser.close();
  await server.close();
}

if (errors) {
  console.log(`${errors} page error(s) logged.`);
  process.exit(1);
}
process.exit(0); // (a leftover server handle must not keep a finished run alive)
