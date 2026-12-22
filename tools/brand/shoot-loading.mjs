/**
 * Loading-screen captures and load measurements (v2/loading, docs/specs/loading.md L8).
 *
 *   node tools/brand/shoot-loading.mjs                 every view in tools/brand/loading-views.json
 *   node tools/brand/shoot-loading.mjs load-phone-037  only the named views
 *   node tools/brand/shoot-loading.mjs --measure [--runs 3] [--cold] [--phone] [--trace] [--trace-load] [--dist <dir>] [--out <file.json>]
 *
 * Captures use the Vite dev server and write shots/loading/<name>.png. A view is
 * `{ name, width, height, scale?, touch?, reduced?, query, real? }`; `real` views load the game
 * for real and capture at the first paint, near 50 percent and just before the fade
 * (`<name>-a.png`, `-b.png`, `-c.png`).
 *
 * `--cold` starts a new browser (new profile, empty shader cache) for every run; without it
 * only run 1 is a first visit and the later runs reuse its shader cache.
 *
 * `--measure` serves a built `dist/` (or `--dist <dir>`) with `vite preview`, loads the game,
 * and reports per run: first paint of the loading screen (first-contentful-paint), time to
 * the title (`#title.ready`) and to the loader's hand-over (`__sandwakeLoad.state === 'done'`),
 * stage times, then clicks Begin and records every frame interval for 10 s: the longest
 * frame, frames over 50 ms and over 100 ms. The page is opened with `?loadprobe`, so the long
 * frames after Begin come with the slowest systems and the change in programs, textures and
 * geometries (src/core/preload-probe.js), and long tasks outside the frame loop.
 *
 * Checks (exit code 1 when one fails): no whole percent is held longer than HOLD_MAX_MS on the
 * way to 100; no frame over 100 ms in the first 10 s after Begin; no request for the player's
 * own music file (music/soundtrack.mp3) before the first real click (the
 * HEAD probe src/audio/userTrack.js sends on local hosts only is listed but allowed). `--phone` measures at
 * 390x844 with touch. `--trace` records a Chrome trace of the first 12 s after Begin
 * (shots/loading/trace-run<N>.json) and prints the longest tasks per thread from it.
 *
 *   node tools/brand/shoot-loading.mjs --silent-worker terrain.worker [--dist <dir>]
 *
 * loads the built game with the request for that worker script held open (never answered)
 * and checks that the load ends with the download panel instead of handing over a world
 * without it (shots/loading/load-silent-worker.png).
 */
import { createServer, preview } from 'vite';
import { chromium } from 'playwright-core';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const outDir = path.join(root, 'shots', 'loading');
const argv = process.argv.slice(2);
const opt = (k, d) => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : d;
};

async function launchBrowser() {
  const args = ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio'];
  for (const channel of ['chrome', 'msedge']) {
    try {
      return await chromium.launch({ channel, headless: true, args });
    } catch {
      /* try the next installed browser */
    }
  }
  throw new Error('Neither Chrome nor Edge could be launched.');
}

function contextOptions(v) {
  return {
    viewport: { width: v.width, height: v.height },
    deviceScaleFactor: v.scale ?? 1,
    hasTouch: !!v.touch,
    isMobile: !!v.touch && v.width < 768,
    reducedMotion: v.reduced ? 'reduce' : 'no-preference',
  };
}

async function shoot() {
  const all = JSON.parse(await readFile(path.join(root, 'tools', 'brand', 'loading-views.json'), 'utf8'));
  const names = argv.filter((a) => !a.startsWith('--'));
  const views = names.length ? all.filter((v) => names.includes(v.name)) : all;
  await mkdir(outDir, { recursive: true });
  const server = await createServer({ root, logLevel: 'error', server: { port: 0, host: '127.0.0.1' } });
  await server.listen();
  const port = server.httpServer.address().port;
  const browser = await launchBrowser();
  let errors = 0;
  try {
    for (const v of views) {
      const context = await browser.newContext(contextOptions(v));
      const page = await context.newPage();
      page.on('pageerror', (e) => {
        errors++;
        console.log(`[${v.name} exception] ${e.message}`);
      });
      page.on('console', (m) => {
        if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) console.log(`[${v.name} console] ${m.text()}`);
      });
      const url = `http://127.0.0.1:${port}/${v.query ? `?${v.query}` : ''}`;
      if (v.real) {
        await page.goto(url, { waitUntil: 'commit', timeout: 120000 });
        await page.waitForSelector('#boot .b-num', { timeout: 60000 });
        await page.waitForTimeout(400);
        await page.screenshot({ path: path.join(outDir, `${v.name}-a.png`), timeout: 120000 });
        await page.waitForFunction(() => (window.__sandwakeLoad?.percent ?? 0) >= 50, null, { timeout: 240000, polling: 50 });
        await page.screenshot({ path: path.join(outDir, `${v.name}-b.png`), timeout: 120000 });
        await page.waitForFunction(() => (window.__sandwakeLoad?.percent ?? 0) >= 100 || window.__sandwakeLoad?.state === 'failed', null, { timeout: 240000, polling: 20 });
        await page.screenshot({ path: path.join(outDir, `${v.name}-c.png`), timeout: 120000 });
        await page.waitForFunction(() => window.__sandwakeLoad?.state === 'done', null, { timeout: 30000 }).catch(() => {});
        await page.waitForTimeout(1600);
        await page.screenshot({ path: path.join(outDir, `${v.name}-d.png`), timeout: 120000 });
        console.log(`saved ${v.name}-a..d`, JSON.stringify(await page.evaluate(() => ({ t: window.__sandwakeLoad?.times, soft: window.__sandwakeLoad?.soft }))));
      } else {
        await page.goto(url, { waitUntil: 'load', timeout: 120000 });
        await page.waitForTimeout(v.settle ?? 1200);
        const file = path.join(outDir, `${v.name}.png`);
        await page.screenshot({ path: file });
        console.log(`saved ${path.relative(root, file)}`);
      }
      await context.close();
    }
  } finally {
    await browser.close();
    await server.close();
  }
  if (errors) {
    console.log(`${errors} page error(s).`);
    process.exitCode = 1;
  }
}

/** The longest trace slices per thread (over 40 ms), times from the first slice in the trace. */
async function summariseTrace(file) {
  const data = JSON.parse(await readFile(file, 'utf8'));
  const ev = Array.isArray(data) ? data : data.traceEvents;
  const names = new Map();
  for (const e of ev) if (e.ph === 'M' && e.name === 'thread_name') names.set(`${e.pid}:${e.tid}`, e.args?.name);
  let t0 = Infinity;
  for (const e of ev) if (e.ts > 0 && e.ts < t0) t0 = e.ts;
  const long = ev.filter((e) => e.ph === 'X' && e.dur > 40000);
  long.sort((a, b) => b.dur - a.dur);
  const out = [];
  const seen = new Set();
  for (const e of long) {
    const th = names.get(`${e.pid}:${e.tid}`) ?? `${e.pid}:${e.tid}`;
    const key = `${th}|${e.name}|${Math.round((e.ts - t0) / 1e5)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(`  ${th.padEnd(22)} ${String(Math.round(e.dur / 1000)).padStart(5)} ms at ${((e.ts - t0) / 1e6).toFixed(2)} s  ${e.name}${e.args?.data?.url ? ' ' + e.args.data.url : ''}`);
    if (out.length >= 40) break;
  }
  return out;
}

async function measure() {
  const HOLD_MAX_MS = 10000;
  const runs = Number(opt('--runs', 1));
  const phone = argv.includes('--phone');
  const cold = argv.includes('--cold');
  let failures = 0;
  const dist = path.resolve(opt('--dist', path.join(root, 'dist')));
  const server = await preview({ root, logLevel: 'error', build: { outDir: dist }, preview: { port: 0, host: '127.0.0.1' } });
  const port = server.httpServer.address().port;
  let browser = await launchBrowser();
  const results = [];
  try {
    for (let r = 0; r < runs; r++) {
      if (cold && r > 0) {
        await browser.close();
        browser = await launchBrowser();
      }
      const context = await browser.newContext(phone ? contextOptions({ width: 390, height: 844, scale: 2, touch: true }) : { viewport: { width: 1600, height: 900 } });
      const page = await context.newPage();
      page.on('pageerror', (e) => console.log(`[exception] ${e.message}`));
      let clickedAt = 0;
      const musicRequests = [];
      page.on('request', (q) => {
        if (q.url().includes('soundtrack')) musicRequests.push({ url: q.url(), method: q.method(), beforeClick: !clickedAt });
      });
      const loadTrace = argv.includes('--trace-load') ? path.join(outDir, `trace-load-run${r + 1}.json`) : null;
      if (loadTrace) {
        await mkdir(outDir, { recursive: true });
        await browser.startTracing(page, { path: loadTrace, categories: ['toplevel', 'gpu', 'disabled-by-default-gpu.service'] });
      }
      const t0 = Date.now();
      await page.goto(`http://127.0.0.1:${port}/?loadprobe`, { waitUntil: 'commit', timeout: 120000 });
      await page.waitForSelector('#title.ready', { timeout: 300000 });
      const tTitle = Date.now() - t0;
      await page.waitForFunction(() => !window.__sandwakeLoad || window.__sandwakeLoad.state === 'done', null, { timeout: 120000 });
      const tDone = Date.now() - t0;
      if (loadTrace) {
        await browser.stopTracing();
        console.log(`load trace ${path.relative(root, loadTrace)}`);
      }
      await page.waitForTimeout(1500); // the fade
      const load = await page.evaluate(() => {
        const fcp = performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null;
        const fp = performance.getEntriesByName('first-paint')[0]?.startTime ?? null;
        const L = window.__sandwakeLoad || {};
        return { fcp, fp, times: L.times, soft: L.soft, programs: L.programs ?? null, percentAt: L.percentAt, units: L.units, bakes: L.bakes ?? null, settle: L.settle ?? null, warmCompile: L.warmCompile ?? null, warmQuiet: L.warmQuiet ?? null, shadowCapped: L.shadowCapped ?? null };
      });
      // Holds: how long each whole percent stayed on screen before the next one appeared.
      const pts = Object.entries(load.percentAt || {}).map(([k, v]) => [Number(k), v]).sort((a, b) => a[0] - b[0]);
      let hold = { percent: null, ms: 0 };
      for (let i = 0; i + 1 < pts.length; i++) {
        const ms = pts[i + 1][1] - pts[i][1];
        if (ms > hold.ms) hold = { percent: pts[i][0], ms };
      }
      const holds = pts.slice(0, -1).map(([pc, at], i) => [pc, pts[i + 1][1] - at]).filter(([, ms]) => ms > 3000);
      await page.evaluate(() => {
        window.__frames = [];
        window.__frameAt = [];
        let last = performance.now();
        const loop = (t) => {
          window.__frames.push(t - last);
          window.__frameAt.push(t);
          last = t;
          if (window.__frames.length < 100000) requestAnimationFrame(loop);
        };
        requestAnimationFrame((t) => {
          last = t;
          requestAnimationFrame(loop);
        });
      });
      const trace = argv.includes('--trace') ? path.join(outDir, `trace-run${r + 1}.json`) : null;
      if (trace) {
        await mkdir(outDir, { recursive: true });
        await browser.startTracing(page, { path: trace, categories: ['toplevel', 'gpu', 'viz', 'blink', 'v8', 'devtools.timeline', 'disabled-by-default-gpu.service', 'disabled-by-default-devtools.timeline'] });
      }
      clickedAt = Date.now();
      const clickT = await page.evaluate(() => performance.now());
      if (phone) await page.tap('#title [data-act=begin]', { timeout: 30000 });
      else await page.click('#title [data-act=begin]', { timeout: 30000 });
      await page.waitForFunction(() => document.getElementById('ui').dataset.mode !== 'title', null, { timeout: 15000 }).catch(() => {});
      await page.waitForTimeout(10000);
      if (trace) {
        await browser.stopTracing();
        console.log(`trace ${path.relative(root, trace)}`);
        for (const line of await summariseTrace(trace)) console.log(line);
      }
      // Frames that end within the first 10 s after the Begin click.
      const frames = await page.evaluate((c) => window.__frames.filter((_, i) => window.__frameAt[i] >= c && window.__frameAt[i] <= c + 10000), clickT);
      const programsAfterPlay = await page.evaluate(() => window.__sandwakeLoad?.programCount?.() ?? null);
      const probe = await page.evaluate(() => window.__sandwakeProbe ?? null);
      const sorted = [...frames].sort((a, b) => b - a);
      const res = {
        run: r + 1,
        firstPaintMs: load.fp && Math.round(load.fp),
        fcpMs: load.fcp && Math.round(load.fcp),
        titleReadyMs: tTitle,
        handOverMs: tDone,
        stageTimes: load.times,
        soft: load.soft,
        programs: load.programs,
        programsAfter10sPlay: programsAfterPlay,
        longestHold: hold,
        holdsOver3s: holds,
        percentAt: load.percentAt,
        units: load.units,
        bakes: load.bakes,
        settle: load.settle,
        warmCompile: load.warmCompile,
        warmQuiet: load.warmQuiet,
        shadowCapped: load.shadowCapped,
        musicRequests,
        probe: probe && { frames: probe.frames, longTasks: probe.longTasks, count: probe.count },
        afterStart: {
          frames: frames.length,
          longestMs: Math.round(sorted[0] ?? 0),
          top5Ms: sorted.slice(0, 5).map((x) => Math.round(x)),
          over50: frames.filter((x) => x > 50).length,
          over100: frames.filter((x) => x > 100).length,
          medianMs: Math.round(sorted[Math.floor(sorted.length / 2)] ?? 0),
        },
      };
      console.log(JSON.stringify(res));
      const problems = [];
      if (hold.ms > HOLD_MAX_MS) problems.push(`${hold.percent}% held for ${(hold.ms / 1000).toFixed(1)} s (limit ${HOLD_MAX_MS / 1000} s)`);
      if (res.afterStart.over100 > 0) problems.push(`${res.afterStart.over100} frame(s) over 100 ms after Begin`);
      // The HEAD probe of src/audio/userTrack.js runs on local hosts only (never on Pages) and is not
      // a load of the file; a GET before the first click would be.
      if (musicRequests.some((q) => q.beforeClick && q.method !== 'HEAD')) problems.push('music file requested before the first click');
      if (problems.length) {
        failures++;
        console.log(`run ${r + 1} FAILED: ${problems.join('; ')}`);
      } else console.log(`run ${r + 1} passed: longest hold ${hold.percent}% ${(hold.ms / 1000).toFixed(1)} s, longest frame after Begin ${res.afterStart.longestMs} ms`);
      results.push(res);
      await context.close();
    }
  } finally {
    await browser.close();
    await new Promise((res) => server.httpServer.close(res));
  }
  const out = opt('--out', null);
  if (out) await writeFile(out, JSON.stringify(results, null, 2));
  if (failures) process.exitCode = 1;
}

async function silentWorker() {
  const match = opt('--silent-worker', 'terrain.worker');
  const dist = path.resolve(opt('--dist', path.join(root, 'dist')));
  const server = await preview({ root, logLevel: 'error', build: { outDir: dist }, preview: { port: 0, host: '127.0.0.1' } });
  const port = server.httpServer.address().port;
  const browser = await launchBrowser();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    await page.route((u) => u.href.includes(match), () => {}); // never answered
    const t0 = Date.now();
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'commit', timeout: 120000 });
    let s = null;
    for (;;) {
      await page.waitForTimeout(2000);
      s = await page.evaluate(() => ({ state: window.__sandwakeLoad?.state, percent: window.__sandwakeLoad?.percent, failure: window.__sandwakeLoad?.failure, why: window.__sandwakeLoad?.soft?.failure, boot: document.documentElement.getAttribute('data-boot'), focus: document.activeElement?.textContent?.trim() ?? null }));
      if (s.state === 'failed' || s.state === 'done' || Date.now() - t0 > 240000) break;
    }
    await mkdir(outDir, { recursive: true });
    await page.screenshot({ path: path.join(outDir, 'load-silent-worker.png') });
    const ok = s.state === 'failed' && s.failure === 'fetch';
    console.log(JSON.stringify({ seconds: Math.round((Date.now() - t0) / 1000), ...s }));
    console.log(ok ? 'passed: the download panel, no hand-over' : 'FAILED: expected the download panel');
    if (!ok) process.exitCode = 1;
  } finally {
    await browser.close();
    await new Promise((res) => server.httpServer.close(res));
  }
}

if (argv.includes('--measure')) await measure();
else if (argv.includes('--silent-worker')) await silentWorker();
else await shoot();
