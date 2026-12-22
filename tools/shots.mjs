/**
 * Headless screenshot harness. Starts its own Vite dev server on a free port, opens the
 * game with the debug API in the locally installed Chrome (or Edge), captures a set of
 * named views and writes PNGs to ./shots, then shuts everything down.
 *
 *   npm run shots                       all default views
 *   npm run shots -- dunes-golden rock  only the named views
 *   npm run shots -- --views my.json    views from a JSON file (same shape as VIEWS)
 *   SHOTS_GPU=low                       on the integrated GPU (default: the high-performance one)
 *   ... --preset=low                    every view on this preset, with the page started on it
 *   ... --prefix=r2-                    put this in front of the file names
 *
 * Each feature adds its own views in tools/views/<feature>.json (a JSON array of View
 * objects); they are picked up automatically.
 *
 * Console errors and warnings (including GLSL compile errors) are printed, and the
 * process exits non-zero if the page logged an error.
 */
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'shots');
/** Longest wait for terrain and shadow bakes, ms (SHOTS_READY_S=60 when other tools load the machine). */
const READY_MS = 1000 * Number(process.env.SHOTS_READY_S || 180);

/**
 * @typedef {object} View
 * @property {string} name     file name (without extension)
 * @property {number} x        player x (metres)
 * @property {number} z        player z (metres)
 * @property {number} time     day fraction 0..1 (0.25 sunrise, 0.5 noon, 0.75 sunset)
 * @property {number} yaw      camera yaw (radians)
 * @property {number} pitch    camera pitch (radians)
 * @property {string} [js]     extra JavaScript run in the page after positioning (`ctx` in scope)
 * @property {number} [settle] extra seconds to wait before the capture
 */

/** @type {View[]} */
const VIEWS = [
  { name: 'camp-dawn', x: 0, z: 0, time: 0.27, yaw: 0, pitch: 0.1 },
  { name: 'dunes-golden', x: -1350, z: -1350, time: 0.71, yaw: 0.6, pitch: 0.12 },
  { name: 'dunes-noon', x: -1350, z: -1350, time: 0.5, yaw: 2.6, pitch: 0.3 },
  { name: 'dunes-sunset-low', x: -900, z: 600, time: 0.745, yaw: 1.6, pitch: 0.02 },
  { name: 'dunes-night', x: -1350, z: -1350, time: 0.0, yaw: 0.6, pitch: 0.12 },
  { name: 'rock-highland', x: -1560, z: -3930, time: 0.68, yaw: 0.45, pitch: 0.15 }, // Quiet Tooth's butte country
  { name: 'salt-pan', x: -3396, z: 616, time: 0.4, yaw: 1.2, pitch: 0.1 },
  { name: 'ribs', x: -2700, z: 2900, time: 0.7, yaw: 2.6, pitch: 0.1, js: 'ctx.debug.dressing?.finish?.()' }, // faces the skeleton at (-2931, 3283)
  { name: 'mesas', x: 3354, z: -1326, time: 0.3, yaw: 5.0, pitch: 0.12 },
  { name: 'narrows', x: 24, z: 4100, time: 0.6, yaw: 0.0, pitch: 0.1 },
  { name: 'oasis', x: 3491, z: -3433, time: 0.66, yaw: 5.5, pitch: 0.1, js: 'ctx.debug.dressing?.finish?.()' }, // Tharn Hollow water (dressing)
  { name: 'ember-dusk', x: 2216, z: 2664, time: 0.76, yaw: 5.5, pitch: 0.08 },
];

/** Default views plus every JSON array of views in tools/views/*.json. */
async function allViews() {
  const dir = path.join(root, 'tools', 'views');
  const files = (await readdir(dir).catch(() => [])).filter((f) => f.endsWith('.json')).sort();
  const extra = [];
  for (const f of files) extra.push(...JSON.parse(await readFile(path.join(dir, f), 'utf8')));
  return [...VIEWS, ...extra];
}

async function loadViews(argv) {
  const i = argv.indexOf('--views');
  if (i >= 0) return JSON.parse(await readFile(path.resolve(argv[i + 1]), 'utf8'));
  const all = await allViews();
  const names = argv.filter((a) => !a.startsWith('--'));
  if (!names.length) return all;
  const missing = names.filter((n) => !all.some((v) => v.name === n));
  if (missing.length) throw new Error(`Unknown view(s): ${missing.join(', ')}`);
  return all.filter((v) => names.includes(v.name));
}

async function launchBrowser() {
  const args = ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio'];
  if (process.env.SHOTS_GPU !== 'low') args.push('--force_high_performance_gpu');
  for (const channel of ['chrome', 'msedge']) {
    try {
      return await chromium.launch({ channel, headless: true, args });
    } catch {
      /* try the next installed browser */
    }
  }
  throw new Error('Neither Chrome nor Edge could be launched for screenshots.');
}

const option = (/** @type {string} */ n, /** @type {string} */ d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
const PRESET = option('preset', 'high');
const PREFIX = option('prefix', '');
const views = await loadViews(process.argv.slice(2));
await mkdir(outDir, { recursive: true });

const server = await createServer({ root, logLevel: 'error', server: { port: 0, host: '127.0.0.1', hmr: false, watch: null } });
await server.listen();
const port = server.httpServer.address().port;
const browser = await launchBrowser();
let errors = 0;

try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
  page.setDefaultTimeout(600000); // a busy machine draws a frame in seconds
  page.on('console', (m) => {
    const type = m.type();
    const text = m.text();
    // Missing optional files (favicon, the player's own music) are reported by URL below.
    if (text.startsWith('Failed to load resource')) return;
    if (type === 'error' || type === 'warning') {
      if (type === 'error') errors++;
      console.log(`[page ${type}] ${text}`);
    }
  });
  page.on('response', (r) => {
    if (r.status() < 400) return;
    const url = r.url();
    if (url.endsWith('/favicon.ico') || url.includes('/music/')) return;
    errors++;
    console.log(`[page ${r.status()}] ${url}`);
  });
  page.on('pageerror', (e) => {
    errors++;
    console.log(`[page exception] ${e.message}`);
  });

  if (PRESET !== 'high') {
    // Start on the preset (the head bakes for the tier it starts on), as a player who chose it.
    await page.addInitScript((q) => {
      let o = {};
      try {
        o = JSON.parse(localStorage.getItem('sandwake.settings') ?? '{}');
      } catch {
        /* a fresh profile */
      }
      localStorage.setItem('sandwake.settings', JSON.stringify({ ...o, quality: q }));
    }, PRESET);
  }
  await page.goto(`http://127.0.0.1:${port}/?debug=1&quality=${PRESET}${option('query', '') && `&${option('query', '')}`}`, { waitUntil: 'load', timeout: 600000 });
  await page.waitForFunction(() => !!window.__sandwake, null, { timeout: 600000 });
  await page.addStyleTag({ content: '#sandwake-debug{display:none!important}' });
  // Nothing in src reads `?quality=`, and Auto drops to Low on slow headless frames: set the
  // preset through settings (views may still override it with their own `js`).
  await page.evaluate((q) => window.__sandwake.settings.set('quality', q), PRESET);
  // Start the game the way a click would, without needing pointer lock.
  await page.mouse.click(800, 450);
  await page.waitForTimeout(500);

  for (const v of views) {
    await page.evaluate(([view, preset]) => {
      const ctx = window.__sandwake;
      // Views run in one page: release what an earlier view may have pinned (the rocks
      // views hold a fixed camera pose until release(); weather views hold the wind).
      ctx.debug.rocks?.release?.();
      ctx.debug.wind?.(null);
      // ... and the state an earlier view left behind: a storm the scheduler started mid-run,
      // a quality preset a view switched to, and HUD cards, toasts and prompts.
      ctx.debug.calm?.();
      if (ctx.settings.get('quality') !== preset) ctx.settings.set('quality', preset);
      ctx.debug.ui?.clear?.();
      // ... and a ride or a held call a callride view left running (its Waker, seat and camera
      // stayed for every view after it).
      ctx.debug.call?.freeze?.(null);
      ctx.debug.rideHold?.(null);
      if (ctx.systems.camera.__o) ctx.systems.camera.update = ctx.systems.camera.__o;
      if (ctx.state.mode === 'riding' || (ctx.systems.ride?.machine?.state?.phase ?? 'foot') !== 'foot') {
        ctx.systems.worm.remove?.();
        ctx.systems.ride.machine.state.phase = 'foot';
        ctx.state.mode = 'foot';
        ctx.systems.camera.setMode?.('foot');
      }
      if (ctx.state.mode === 'title') ctx.state.mode = 'foot';
      ctx.debug.teleport(view.x, view.z);
      ctx.debug.setTime(view.time);
      const cam = ctx.systems.camera;
      cam.yaw = view.yaw;
      cam.pitch = view.pitch;
      if (view.js) new Function('ctx', view.js)(ctx);
    }, [v, PRESET]);
    // Let terrain tiles stream in and the camera spring settle, then wait for every wanted
    // tile (terrain.stats.ready) and the far terrain shadow bakes (wp/sand) before capturing.
    // On a busy machine no frame may be drawn in that time, and `ready` would still speak of
    // the last place: wait for 12 frames at the new one first.
    await page.waitForTimeout(1500);
    await page.evaluate(() => new Promise((done) => {
      let n = 12;
      const tick = () => (--n > 0 ? requestAnimationFrame(tick) : done());
      requestAnimationFrame(tick);
    }));
    await page
      .waitForFunction(
        () => {
          const t = window.__sandwake.systems.world.terrain;
          const fs = t.farShadow?.state;
          return t.stats?.ready !== false && !(fs?.near?.busy || fs?.far?.busy);
        },
        null,
        { timeout: READY_MS, polling: 100 },
      )
      .catch(() => console.log(`[shots] ${v.name}: terrain or far-shadow bake not ready after ${READY_MS / 1000} s`));
    // The Caller's head: its close-up level and maps come from a worker.
    await page.waitForFunction(() => window.__sandwake.debug.face?.state?.().ready !== false, null, { timeout: 60000, polling: 200 }).catch(() => console.log(`[shots] ${v.name}: the head's bake not ready after 60 s`));
    await page.waitForTimeout(1000 + (v.settle ?? 0) * 1000);
    const file = path.join(outDir, `${PREFIX}${v.name}.png`);
    await page.screenshot({ path: file });
    console.log(`saved ${path.relative(root, file)}`);
  }
} finally {
  await browser.close();
  await server.close();
}

if (errors) {
  console.log(`${errors} page error(s) logged.`);
  process.exit(1);
}
process.exit(0); // (a leftover server handle must not keep a finished run alive)
