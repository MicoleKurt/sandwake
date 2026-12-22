/**
 * What the player sees when Begin or Continue lifts its cover (docs/specs/loading.md L11).
 *
 *   node tools/brand/shoot-arrival.mjs --spot salt:-4083,382,0.4 [--spot name:x,z,time[,yaw]] ...
 *        [--begin] [--quality high] [--label after] [--dist <dir>] [--dead-worker] [--slow-worker <ms>]
 *        [--escape] [--double] [--reduced] [--no-ground]
 *
 * Serves the built `dist/`, stores a save at each spot, loads the game once per spot, presses
 * Continue (or Begin) and records every drawn frame until the cover has lifted and some seconds more: the cover's
 * opacity, the mode, `terrain.stats`, and an independent check of the ground itself: the share
 * of points on the ground ahead of the camera (5 m to 3 km) that lie under a drawn terrain
 * tile, the size of the tile under the player, and how far that drawn ground is off the true one. Exact canvas frames are kept from inside the frame loop (not a later screenshot): the
 * first frame after the cover starts to lift, then 0.4 s and 1.2 s later, and a settled one.
 *
 *   --no-ground     afterwards draws the settled view again with the terrain hidden, to show
 *                   what stands behind missing tiles
 *   --dead-worker   replaces the terrain worker by one that stops answering at the click
 *   --slow-worker   delays every terrain worker answer by this many ms after the click
 *   --escape        presses Escape 300 ms after the cover is black
 *   --double        clicks three times in a row
 *
 * Writes shots/loading/arrival-<label>-<spot>-<n>.png and prints one JSON line per spot.
 */
import { preview } from 'vite';
import { chromium } from 'playwright-core';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const outDir = path.join(root, 'shots', 'loading');
const argv = process.argv.slice(2);
const has = (k) => argv.includes(k);
const opt = (k, d) => (has(k) ? argv[argv.indexOf(k) + 1] : d);

const label = opt('--label', 'run');
const spots = argv
  .flatMap((a, i) => (a === '--spot' ? [argv[i + 1]] : []))
  .map((s) => {
    const [name, rest] = s.split(':');
    const [x, z, time = 0.4, yaw = 0.6] = rest.split(',').map(Number);
    return { name, x, z, time, yaw };
  });
if (has('--begin')) spots.push({ name: 'camp', begin: true });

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

/** Runs before the page's scripts: the save, and a tap on the terrain workers. */
function prepare({ save, quality }) {
  if (save) localStorage.setItem('sandwake:save', JSON.stringify(save));
  if (quality) localStorage.setItem('sandwake.settings.v1', JSON.stringify({ quality }));
  const Real = window.Worker;
  const tap = { dead: false, delay: 0 };
  /** @type {any} */ (window).__workerTap = tap;
  window.Worker = class extends Real {
    constructor(url, o) {
      super(url, o);
      if (!/terrain\.worker/.test(String(url))) return;
      let handler = null;
      super.addEventListener('message', (e) => {
        if (tap.dead) return;
        if (tap.delay) setTimeout(() => handler?.(e), tap.delay);
        else handler?.(e);
      });
      Object.defineProperty(this, 'onmessage', { get: () => handler, set: (f) => (handler = f) });
    }
  };
}

/** Runs on the live title: records each drawn frame from inside the frame loop. */
function record() {
  const ctx = window.__sandwake;
  const fade = document.getElementById('fade');
  const rec = { rows: [], shots: [], events: [], t0: 0, liftAt: 0 };
  window.__arrival = rec;
  const t = () => performance.now();
  for (const n of ['game:start', 'player:teleport', 'region:enter', 'ui:prompt', 'game:pause', 'horn:start'])
    ctx.events.on(n, (p) => rec.events.push([n, Math.round(t() - rec.t0), p?.id ?? p?.name ?? '']));
  // Capture phase: before the menu's own click handler runs.
  document.querySelector('#title nav').addEventListener('click', () => (rec.t0 ||= t()), true);
  const covered = () => {
    const boxes = [];
    for (const m of ctx.scene.getObjectByName('terrain').children) {
      if (m.visible && m.geometry?.boundingBox) boxes.push([m.position.x, m.position.z, m.geometry.boundingBox.max.x]);
    }
    const c = ctx.camera.position;
    const e = ctx.camera.matrixWorld.elements;
    const yaw = Math.atan2(-e[8], -e[10]);
    let hit = 0;
    let near = 0;
    let n = 0;
    let nn = 0;
    for (let d = 5; d < 3000; d *= 1.35)
      for (let a = -0.7; a <= 0.71; a += 0.1) {
        const x = c.x + Math.sin(yaw + a) * d;
        const z = c.z + Math.cos(yaw + a) * d;
        const ok = boxes.some((b) => x >= b[0] && x <= b[0] + b[2] && z >= b[1] && z <= b[1] + b[2]);
        n++;
        if (ok) hit++;
        if (d < 200) {
          nn++;
          if (ok) near++;
        }
      }
    return [+(hit / n).toFixed(3), +(near / nn).toFixed(3)];
  };
  /** Height of the drawn terrain at (x, z) from the finest visible tile (48 x 48 grid), or null. */
  const drawnAt = (x, z) => {
    let best = null;
    for (const m of ctx.scene.getObjectByName('terrain').children) {
      const size = m.visible && m.geometry?.boundingBox ? m.geometry.boundingBox.max.x : 0;
      const u = x - m.position.x;
      const v = z - m.position.z;
      if (!size || u < 0 || v < 0 || u > size || v > size || (best && best[1] <= size)) continue;
      const e = size / 48;
      const i = Math.min(47, Math.floor(u / e));
      const j = Math.min(47, Math.floor(v / e));
      const a = m.geometry.getAttribute('position').array;
      const h = (p, q) => a[(q * 49 + p) * 3 + 1];
      const fu = u / e - i;
      const fv = v / e - j;
      best = [(h(i, j) * (1 - fu) + h(i + 1, j) * fu) * (1 - fv) + (h(i, j + 1) * (1 - fu) + h(i + 1, j + 1) * fu) * fv, size];
    }
    return best;
  };
  const post = ctx.systems.post;
  const update = post.update;
  const want = [0, 400, 1200];
  post.update = function (dt, el) {
    const r = update.call(this, dt, el);
    if (!rec.t0 || t() - rec.t0 > 70000) return r;
    const on = fade.classList.contains('on');
    const s = ctx.systems.world.terrain.stats;
    const fs = ctx.systems.world.terrain.farShadow.state;
    const p = ctx.state.player.position;
    const [far, near] = covered();
    const c = ctx.camera.position;
    const under = drawnAt(p.x, p.z);
    const cam = drawnAt(c.x, c.z);
    const wait = document.querySelector('#arrival');
    rec.rows.push({
      ms: Math.round(t() - rec.t0),
      on,
      op: +(+getComputedStyle(fade).opacity).toFixed(2),
      mode: ctx.state.mode,
      ready: s.ready,
      pending: s.pending,
      far,
      near,
      tile: under ? under[1] : 0, // size (m) of the tile drawn under the player, 0 = none
      off: under ? +(under[0] - ctx.world.heightAt(p.x, p.z)).toFixed(1) : null, // drawn minus true ground
      eye: cam ? +(c.y - cam[0]).toFixed(1) : null, // camera above the drawn ground (negative: under it)
      shadow: !(fs.near.busy || fs.far.busy),
      day: ctx.world.time.t,
      y: +(p.y - ctx.world.heightAt(p.x, p.z)).toFixed(2),
      camD: Math.round(Math.hypot(ctx.camera.position.x - p.x, ctx.camera.position.z - p.z)),
      line: wait && !wait.hidden ? wait.textContent.trim() : '',
      locked: ctx.input.locked,
    });
    if (!on && ctx.state.mode !== 'title') {
      rec.liftAt ||= t();
      if (want.length && t() - rec.liftAt >= want[0]) {
        want.shift();
        rec.shots.push([rec.rows.length - 1, ctx.renderer.domElement.toDataURL('image/png')]);
      }
    }
    return r;
  };
}

const HIDE = '#sandwake-debug{display:none!important}';
await mkdir(outDir, { recursive: true });
const server = await preview({ root, logLevel: 'error', build: { outDir: path.resolve(opt('--dist', path.join(root, 'dist'))) }, preview: { port: 0, host: '127.0.0.1' } });
const port = server.httpServer.address().port;
const browser = await launchBrowser();
try {
  for (const spot of spots) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, reducedMotion: has('--reduced') ? 'reduce' : 'no-preference' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'warning' && /arrival/.test(m.text()) && errors.push(m.text()));
    const save = spot.begin
      ? null
      : { v: 1, seed: 0x5a4d7a1e, savedAt: 1, playSeconds: 60, player: { x: spot.x, z: spot.z, yaw: spot.yaw }, time: spot.time, beacons: { lit: [], known: [] }, tutorial: { step: 1, done: false } };
    await page.addInitScript(prepare, { save, quality: opt('--quality', '') });
    await page.goto(`http://127.0.0.1:${port}/?debug=1`, { waitUntil: 'commit', timeout: 120000 });
    await page.waitForFunction(() => window.__sandwakeLoad?.state === 'done' && !!window.__sandwake, null, { timeout: 300000, polling: 500 });
    await page.addStyleTag({ content: HIDE });
    await page.waitForTimeout(1500);
    await page.evaluate(record);
    await page.evaluate(({ dead, delay }) => Object.assign(window.__workerTap, { dead, delay }), { dead: has('--dead-worker'), delay: Number(opt('--slow-worker', 0)) });
    const sel = `#title [data-act=${spot.begin ? 'begin' : 'continue'}]`;
    await page.click(sel, { timeout: 60000, clickCount: has('--double') ? 3 : 1 });
    if (has('--escape')) {
      await page.waitForFunction(() => window.__arrival.rows.at(-1)?.mode === 'foot', null, { timeout: 30000, polling: 30 });
      await page.waitForTimeout(300);
      await page.keyboard.press('Escape');
    }
    if (has('--dead-worker') || has('--slow-worker')) {
      await page.waitForTimeout(2600);
      await page.screenshot({ path: path.join(outDir, `arrival-${label}-${spot.name}-wait.png`) });
    }
    // Until the cover has lifted (it always does), then long enough for the kept frames.
    await page.waitForFunction(() => window.__arrival.liftAt > 0, null, { timeout: 60000, polling: 200 }).catch(() => errors.push('cover still up after 60 s'));
    await page.waitForTimeout(Number(opt('--after', 6000)));
    const out = await page.evaluate((noGround) => {
      const ctx = window.__sandwake;
      const rec = window.__arrival;
      const grab = () => {
        ctx.systems.post.update(0.016, performance.now() / 1000);
        return ctx.renderer.domElement.toDataURL('image/png');
      };
      rec.shots.push(['settled', grab()]);
      if (noGround) {
        const g = ctx.scene.getObjectByName('terrain');
        g.visible = false;
        rec.shots.push(['noground', grab()]);
        g.visible = true;
      }
      return { ...rec, preset: ctx.quality.name, paused: ctx.state.mode, dialog: !document.getElementById('pause').hidden, note: window.__sandwakeArrival ?? null, load: { doneMs: window.__sandwakeLoad.times.done, soft: window.__sandwakeLoad.soft, saved: window.__sandwakeLoad.saved ?? null } };
    }, has('--no-ground'));
    for (const [n, url] of out.shots) await writeFile(path.join(outDir, `arrival-${label}-${spot.name}-${n}.png`), Buffer.from(url.split(',')[1], 'base64'));
    const start = out.events.find((e) => e[0] === 'game:start')?.[1] ?? 0;
    const after = out.rows.filter((r) => r.ms >= start);
    const lift = after.find((r) => !r.on);
    const lifted = after.filter((r) => !r.on);
    // Good: ground everywhere ahead, true under the feet, the camera above it.
    const good = (r) => r.near >= 0.999 && r.tile > 0 && (r.tile <= 96 || Math.abs(r.off) < 0.4) && r.eye > 0.3;
    const firstGood = after.find(good);
    const summary = {
      spot: spot.name,
      preset: out.preset,
      moveMs: start,
      liftMs: lift?.ms,
      coverAfterMoveMs: lift && lift.ms - start,
      groundCompleteMs: firstGood?.ms,
      firstLiftFrame: lift,
      framesShownWrong: lifted.filter((r) => !good(r)).length,
      shownWrongUntilMs: lifted.filter((r) => !good(r)).at(-1)?.ms ?? null,
      framesStaleReady: after.filter((r) => r.ready && !good(r)).length,
      line: [...new Set(after.map((r) => r.line).filter(Boolean))],
      lineMs: (() => {
        const l = after.filter((r) => r.line);
        return l.length ? [l[0].ms - start, l.at(-1).ms - start] : null;
      })(),
      endMode: out.paused,
      dialog: out.dialog,
      lockedAtEnd: out.rows.at(-1)?.locked,
      events: out.events,
      note: out.note,
      load: out.load, // ms from start to the title, and the saved spot's tiles built before it
      shots: out.shots.map((s) => s[0]),
      errors,
    };
    await writeFile(path.join(outDir, `arrival-${label}-${spot.name}.json`), JSON.stringify({ summary, rows: out.rows }, null, 1));
    console.log(JSON.stringify(summary));
    await context.close();
  }
} finally {
  await browser.close();
  await new Promise((res) => server.httpServer.close(res));
}
