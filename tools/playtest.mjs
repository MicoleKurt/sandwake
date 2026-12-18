/**
 * Scripted play-through. Starts its own Vite dev server on a free port, opens the game with
 * `?debug=1` in the locally installed Chrome (or Edge), and plays the whole loop with real
 * keyboard and mouse input: title, walking, the horn, the Waker's arrival, the tether mount,
 * riding, dismounting, waking a Beacon Spire, the map, pause and settings, save and
 * Continue, a storm, a day-night cycle, all seven beacons and the finale, and the audio
 * graph. The debug API is only used to shorten travel for the later beacons (teleport), to
 * start a storm or set the time of day, and to read state for the assertions; what the player
 * is told (prompts, toasts, the hold ring) is read from the screen. The first loop is played
 * with no teleport at all (walk to sand, call, miss the pass, chase and tether, ride to the
 * spire, dismount, walk up and wake it), and a last step replays the basics without
 * `?debug=1`. Each step saves a capture to shots/playtest/NN-name.png and prints PASS or FAIL.
 *
 *   npm run playtest
 *   npm run playtest -- --headed      watch it in a window
 *
 * Exits non-zero on any FAIL or on any page error (exception, console error, failed
 * request).
 */
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import { mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { WORM, AI, SCALE, DISMOUNT_OUT, turnRateAt } from '../src/worm/wormSim.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'shots', 'playtest');
const headed = process.argv.includes('--headed');
const W = 1600;
const H = 900;
/** Camera radians per mouse pixel at sensitivity 1 (player/camera.js SENSITIVITY). */
const LOOK_RAD_PER_PX = 0.0022;

async function launchBrowser() {
  const args = ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio'];
  for (const channel of ['chrome', 'msedge']) {
    try {
      return await chromium.launch({ channel, headless: !headed, args });
    } catch {
      /* try the next installed browser */
    }
  }
  throw new Error('Neither Chrome nor Edge could be launched for the play-through.');
}

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

const server = await createServer({ root, logLevel: 'error', server: { port: 0, host: '127.0.0.1' } });
await server.listen();
const port = server.httpServer.address().port;
const url = `http://127.0.0.1:${port}/?debug=1`;
const browser = await launchBrowser();

/** Page errors in order of arrival. */
const pageErrors = [];
/** @type {Array<{n: number, name: string, ok: boolean, detail: string, secs: number}>} */
const results = [];
let stepNo = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class StepFail extends Error {}
function expect(cond, msg) {
  if (!cond) throw new StepFail(msg);
}

const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
page.on('console', (m) => {
  const type = m.type();
  const text = m.text();
  if (text.startsWith('Failed to load resource')) return; // reported by URL below
  if (type === 'error') pageErrors.push(`console: ${text}`);
});
page.on('response', (r) => {
  if (r.status() < 400) return;
  const u = r.url();
  if (u.endsWith('/favicon.ico') || u.includes('/music/')) return;
  pageErrors.push(`HTTP ${r.status()} ${u}`);
});
page.on('pageerror', (e) => pageErrors.push(`exception: ${e.message}`));

/** Evaluate in the page with `ctx` (window.__sandwake) as the first argument. */
const ev = (fn, arg) => page.evaluate(`(${fn})(window.__sandwake, ${JSON.stringify(arg ?? null)})`);

/** Wait until `fn(ctx, arg)` is truthy in the page; returns its value. */
async function until(fn, arg, timeoutMs, what) {
  const t0 = Date.now();
  for (;;) {
    const v = await ev(fn, arg);
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) throw new StepFail(`timed out after ${(timeoutMs / 1000).toFixed(0)} s waiting for ${what}`);
    await sleep(100);
  }
}

/** Install the event recorder (again after a reload). */
async function installRecorder() {
  await page.waitForFunction(() => !!window.__sandwake, null, { timeout: 120000 });
  await ev((ctx) => {
    if (window.__pt) return;
    window.__pt = { events: [], marks: { map: [], mini: [] }, gameT: 0 };
    // Game clock (the loop clamps dt, so on a loaded machine game time runs slower than the
    // wall clock): holds that the game times (horn, wake, steering) wait on this.
    const ride = ctx.systems.ride;
    const upd = ride.update;
    ride.update = (dt, el) => {
      window.__pt.gameT = el;
      return upd.call(ride, dt, el);
    };
    const emit = ctx.events.emit;
    ctx.events.emit = (name, payload) => {
      if (!name.startsWith('beacon:wake:progress') && name !== 'player:step') {
        let p = null;
        try {
          p = payload == null ? null : JSON.parse(JSON.stringify(payload));
        } catch {
          p = '[unserialisable]';
        }
        window.__pt.events.push({ name, t: performance.now(), p });
      }
      return emit(name, payload);
    };
  });
  await installDomRecorder();
  // Record what the chart and the minimap draw (same module instance as the game's).
  await page.evaluate(async () => {
    const m = await import('/src/ui/map.js');
    const G = m.glyphs;
    if (G.__pt) return;
    G.__pt = true;
    const rec = (kind, extra) =>
      function (g, x, y, a3) {
        const c = g.canvas;
        const bucket = c?.classList?.contains('sw-minimap__canvas') ? 'mini' : c?.closest?.('.sw-map') || c?.parentElement?.classList?.contains('sw-map') ? 'map' : 'other';
        const list = window.__pt.marks[bucket];
        if (list) {
          const t = g.getTransform();
          list.push({ kind, x: t.a * x + t.c * y + t.e, y: t.b * x + t.d * y + t.f, ...(extra ? extra(a3) : {}) });
          if (list.length > 4000) list.splice(0, 2000);
        }
      };
    for (const [k, extra] of [
      ['beacon', (lit) => ({ lit: !!lit })],
      ['player', null],
      ['camp', null],
    ]) {
      const orig = G[k];
      const r = rec(k, extra);
      G[k] = function (...a) {
        r(...a);
        return orig.apply(this, a);
      };
    }
  });
}

/**
 * Record what the player actually sees: every toast that goes up (#hud-toast gets `on`),
 * every prompt shown (#hud-prompt), and whether the hold ring was drawn. Works without the
 * debug API (only the DOM).
 */
async function installDomRecorder(p = page) {
  await p.waitForSelector('#hud-toast', { state: 'attached', timeout: 30000 });
  await p.evaluate(() => {
    if (window.__dom) return;
    const rec = (window.__dom = { toasts: [], prompts: [], ring: [] });
    const toast = document.getElementById('hud-toast');
    const prompt = document.getElementById('hud-prompt');
    const ring = prompt.querySelector('svg.hold');
    let lastToast = '';
    new MutationObserver(() => {
      const on = toast.classList.contains('on');
      const text = toast.textContent || '';
      if (on && text && text !== lastToast) rec.toasts.push({ t: performance.now(), text });
      lastToast = on ? text : '';
    }).observe(toast, { attributes: true, childList: true, characterData: true, subtree: true });
    let lastPrompt = '';
    new MutationObserver(() => {
      const on = prompt.classList.contains('on');
      const keys = [...prompt.querySelectorAll('kbd')].map((k) => k.textContent).filter(Boolean).join(' ');
      const text = prompt.querySelector('.ptext')?.textContent || '';
      const k = on ? `${keys}|${text}` : '';
      if (k && k !== lastPrompt) rec.prompts.push({ t: performance.now(), keys, text });
      lastPrompt = k;
    }).observe(prompt, { attributes: true, childList: true, characterData: true, subtree: true });
    new MutationObserver(() => {
      if (ring.classList.contains('on')) rec.ring.push(performance.now());
    }).observe(ring, { attributes: true });
  });
}

/** Toasts / prompts the player saw since `since`. */
const domSince = (kind, since, p = page) => p.evaluate((a) => window.__dom[a.kind].filter((e) => (typeof e === 'number' ? e : e.t) >= a.since), { kind, since });
/** The prompt on screen right now, from the DOM ({on, keys, text}). */
const domPrompt = (p = page) =>
  p.evaluate(() => {
    const el = document.getElementById('hud-prompt');
    return {
      on: el.classList.contains('on'),
      keys: [...el.querySelectorAll('kbd')].map((k) => k.textContent).filter(Boolean).join(' '),
      text: el.querySelector('.ptext')?.textContent || '',
    };
  });
/** Wait for a toast matching `re` to go up on screen. */
async function waitToast(re, since, timeoutMs, p = page) {
  const t0 = Date.now();
  for (;;) {
    const list = await domSince('toasts', since, p);
    const hit = list.find((e) => re.test(e.text));
    if (hit) return hit.text;
    if (Date.now() - t0 > timeoutMs) throw new StepFail(`no toast matching ${re} within ${(timeoutMs / 1000).toFixed(0)} s (saw: ${list.map((e) => `"${e.text}"`).join(', ') || 'none'})`);
    await sleep(100);
  }
}

/** Events recorded since `since` (performance.now() ms in the page). */
const eventsSince = (since, name) => ev((ctx, a) => window.__pt.events.filter((e) => e.t >= a.since && (!a.name || e.name === a.name)), { since, name });
const pageNow = () => page.evaluate(() => performance.now());

async function waitEvent(name, since, timeoutMs) {
  return until((ctx, a) => window.__pt.events.find((e) => e.name === a.name && e.t >= a.since) || null, { name, since }, timeoutMs, `event ${name}`);
}

/** Snapshot of the game state the steps assert on. */
const snap = () =>
  ev((ctx) => {
    const p = ctx.state.player;
    const w = ctx.state.worm;
    const cam = ctx.camera.position;
    return {
      mode: ctx.state.mode,
      x: p.position.x,
      y: p.position.y,
      z: p.position.z,
      ground: ctx.world.heightAt(p.position.x, p.position.z),
      // What the feet stand on: pavement and formation aprons included (scatter.groundAt).
      groundTop: Math.max(ctx.world.heightAt(p.position.x, p.position.z), ctx.systems.scatter?.groundAt?.(p.position.x, p.position.z) ?? -Infinity),
      hSpeed: Math.hypot(p.velocity.x, p.velocity.z),
      onGround: p.onGround,
      stamina: p.stamina,
      yaw: p.yaw,
      surface: ctx.world.surfaceAt(p.position.x, p.position.z),
      camYaw: ctx.systems.camera.yaw,
      camDist: cam.distanceTo(p.position),
      time: ctx.world.time.t,
      storm: ctx.world.storm,
      locked: ctx.input.locked,
      worm: {
        present: w.present,
        phase: w.phase,
        x: w.position.x,
        y: w.position.y,
        z: w.position.z,
        heading: w.heading,
        speed: w.speed,
        vigor: w.vigor,
        saddle: w.saddle.toArray(),
        saddleUp: w.saddleUp.toArray(),
      },
      ride: ctx.state.ride ? { phase: ctx.state.ride.phase } : null,
      lit: ctx.state.objectives.beacons.filter((b) => b.lit).map((b) => b.id),
      litCount: ctx.state.objectives.litCount,
      complete: !!ctx.state.objectives.complete,
    };
  });

// ---- Real input ------------------------------------------------------------------------

let cursorX = W / 2;
const cursorY = H / 2;

/** Relative mouse movement under pointer lock, in steps the game accepts. */
async function mouseDelta(dx) {
  let left = dx;
  while (Math.abs(left) > 0.5) {
    const step = Math.max(-120, Math.min(120, left));
    if (cursorX + step > W - 60 || cursorX + step < 60) {
      // Recentre with one large jump: the input system drops movements above 400 px as
      // pointer-lock spikes, so this jump does not turn the camera.
      const back = cursorX > W / 2 ? 60 : W - 60;
      await page.mouse.move(back, cursorY);
      cursorX = back;
      await sleep(40);
      continue;
    }
    cursorX += step;
    await page.mouse.move(cursorX, cursorY);
    left -= step;
    await sleep(16);
  }
  await sleep(60);
}

/** Click a control, then bring the mouse back to the centre (the next look starts from there). */
async function click(selector) {
  await page.click(selector);
  await page.mouse.move(W / 2, cursorY);
  cursorX = W / 2;
  await sleep(80);
}

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/** Turn the foot camera with the mouse so W walks toward (x, z). */
async function faceToward(x, z) {
  for (let i = 0; i < 4; i++) {
    const s = await ev((ctx) => ({ px: ctx.state.player.position.x, pz: ctx.state.player.position.z, yaw: ctx.systems.camera.yaw, sens: ctx.settings.get('mouseSensitivity') || 1 }));
    // The foot camera sits at focus + (sin yaw, cos yaw) * arm and looks back at the
    // Caller, so W walks along (-sin yaw, -cos yaw).
    const want = Math.atan2(-(x - s.px), -(z - s.pz));
    const d = wrap(s.yaw - want);
    if (Math.abs(d) < 0.06) return;
    // yaw -= dx * LOOK_RAD_PER_PX * sens
    await mouseDelta(d / (LOOK_RAD_PER_PX * s.sens));
  }
}

/** Walk with W (re-aiming with the mouse) until within `radius` of (x, z). */
async function walkTo(x, z, radius, timeoutMs, sprint = false) {
  const t0 = Date.now();
  let held = false;
  try {
    for (;;) {
      const s = await snap();
      const d = Math.hypot(x - s.x, z - s.z);
      if (d <= radius) return d;
      if (Date.now() - t0 > timeoutMs) throw new StepFail(`could not walk to (${x.toFixed(0)}, ${z.toFixed(0)}): still ${d.toFixed(1)} m away`);
      await faceToward(x, z);
      if (!held) {
        await page.keyboard.down('KeyW');
        if (sprint) await page.keyboard.down('ShiftLeft');
        held = true;
      }
      await sleep(d > 8 ? 250 : 60);
    }
  } finally {
    if (held) {
      await page.keyboard.up('KeyW');
      if (sprint) await page.keyboard.up('ShiftLeft');
    }
  }
}

async function hold(key, ms) {
  await page.keyboard.down(key);
  await sleep(ms);
  await page.keyboard.up(key);
}

/** Game seconds elapsed (see installRecorder). */
const gameNow = () => page.evaluate(() => window.__pt?.gameT ?? 0);

/** Wait until `secs` of game time have passed since `from` (wall-clock cap `maxMs`). */
async function untilGame(from, secs, maxMs = 30000) {
  const t0 = Date.now();
  while ((await gameNow()) - from < secs && Date.now() - t0 < maxMs) await sleep(50);
}

/** Hold `key` for `secs` of game time. */
async function holdGame(key, secs, maxMs) {
  await page.keyboard.down(key);
  await untilGame(await gameNow(), secs, maxMs);
  await page.keyboard.up(key);
}

/**
 * Wait for terrain tiles to finish streaming (`terrain.stats.ready`) and the far terrain
 * shadow bakes to land (wp/sand: `farShadow.state.near/far.busy` false).
 */
const terrainSettled = (timeoutMs = 20000) =>
  until(
    (ctx) => {
      const t = ctx.systems.world.terrain;
      const fs = t.farShadow?.state;
      return (t.stats?.pending ?? 0) === 0 && t.stats?.ready !== false && !(fs?.near?.busy || fs?.far?.busy);
    },
    null,
    timeoutMs,
    'terrain tiles and far-shadow bakes',
  );

/** Debug teleport (travel only), then let the ground stream in. */
async function teleport(x, z) {
  await ev((ctx, a) => ctx.debug.teleport(a.x, a.z), { x, z });
  await terrainSettled();
  await sleep(300);
}

/** A sand spot near (x, z) with clear sand all round (horn needs >= 40 m from rock). */
const findOpenSand = (x, z, minRock = 90) =>
  ev(
    (ctx, a) => {
      const w = ctx.world;
      for (let r = 0; r <= 3000; r += 60) {
        const n = Math.max(1, Math.round((2 * Math.PI * r) / 60));
        for (let i = 0; i < n; i++) {
          const ang = (i / n) * Math.PI * 2;
          const x = a.x + Math.sin(ang) * r;
          const z = a.z + Math.cos(ang) * r;
          if (w.surfaceAt(x, z) !== 'sand') continue;
          if (w.rockDistance(x, z) < a.minRock) continue;
          return { x, z, rock: w.rockDistance(x, z) };
        }
      }
      return null;
    },
    { x, z, minRock },
  );

/**
 * Make sure the Caller is on foot and playing (a failed step must not block the next), with
 * the player's own controls only: a stuck pause or chart is a failure, not something to
 * paper over.
 */
async function ensureFoot() {
  const s = await snap();
  if (s.mode === 'paused') {
    await click('#pause .side nav button:has-text("Resume")');
    await until((ctx) => ctx.state.mode !== 'paused', null, 3000, 'Resume to leave the pause');
  }
  if (s.mode === 'map') {
    await page.keyboard.press('KeyM');
    await until((ctx) => ctx.state.mode !== 'map', null, 3000, 'M to close the chart');
  }
  if (s.mode === 'riding' || s.mode === 'mounting') {
    await page.keyboard.down('KeyS');
    await sleep(3000);
    await page.keyboard.up('KeyS');
    await page.keyboard.press('KeyE');
    await sleep(1500);
  }
  if (!(await ev((ctx) => ctx.input.locked))) {
    await page.mouse.click(W / 2, H / 2);
    await sleep(300);
  }
}

// ---- Steps -------------------------------------------------------------------------------

async function step(name, fn) {
  stepNo++;
  const n = stepNo;
  const errBefore = pageErrors.length;
  const t0 = Date.now();
  let ok = true;
  let detail = '';
  try {
    detail = (await fn()) ?? '';
  } catch (e) {
    ok = false;
    detail = e instanceof StepFail ? e.message : `${e?.stack ?? e}`;
  }
  const errs = pageErrors.slice(errBefore);
  if (errs.length) {
    ok = false;
    detail = `${detail}${detail ? ' | ' : ''}page errors: ${errs.slice(0, 3).join(' ; ')}${errs.length > 3 ? ` (+${errs.length - 3})` : ''}`;
  }
  const file = path.join(outDir, `${String(n).padStart(2, '0')}-${name}.png`);
  try {
    await page.screenshot({ path: file });
  } catch (e) {
    ok = false;
    detail += ` | capture failed: ${e.message}`;
  }
  const secs = (Date.now() - t0) / 1000;
  results.push({ n, name, ok, detail, secs });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${String(n).padStart(2, '0')} ${name.padEnd(22)} ${secs.toFixed(1).padStart(5)} s  ${detail}`);
  return ok;
}

const memo = {};

try {
  await page.goto(url, { waitUntil: 'load', timeout: 120000 });
  await installRecorder();
  await page.addStyleTag({ content: '#sandwake-debug{display:none!important}' });

  await step('title', async () => {
    await page.waitForSelector('#title.ready', { timeout: 30000 });
    const s = await page.evaluate(() => {
      const t = document.getElementById('title');
      const r = t.getBoundingClientRect();
      const begin = /** @type {HTMLButtonElement} */ (document.querySelector('#title [data-act=begin]'));
      const cont = /** @type {HTMLButtonElement} */ (document.querySelector('#title [data-act=continue]'));
      return {
        mode: window.__sandwake.state.mode,
        visible: !t.hidden && r.width > 0 && getComputedStyle(t).visibility !== 'hidden',
        logo: !!document.querySelector('#title svg.logo'),
        beginEnabled: !!begin && !begin.disabled,
        continueHidden: !!cont?.hidden,
        hud: getComputedStyle(document.getElementById('hud')).display,
      };
    });
    expect(s.mode === 'title', `mode is ${s.mode}, expected title`);
    expect(s.visible && s.logo, 'title screen or logo not visible');
    expect(s.beginEnabled, 'Begin button is not enabled');
    expect(s.continueHidden, 'Continue shows on a fresh profile');
    return 'title visible, Begin enabled, no Continue on a fresh profile';
  });

  await step('begin', async () => {
    const since = await pageNow();
    await click('#title [data-act=begin]');
    await until((ctx) => ctx.state.mode === 'foot', null, 5000, 'mode foot');
    await waitEvent('game:start', since, 3000);
    await sleep(800);
    const s = await page.evaluate(() => {
      const hud = document.getElementById('hud');
      const obj = document.querySelector('#hud-objective .label');
      const title = document.getElementById('title');
      return {
        uiMode: document.getElementById('ui').dataset.mode,
        hudShown: getComputedStyle(hud).display !== 'none' && getComputedStyle(hud).visibility !== 'hidden' && Number(getComputedStyle(hud).opacity) > 0,
        objective: obj?.textContent ?? '',
        compass: (document.querySelector('#hud-compass canvas')?.getBoundingClientRect().width ?? 0) > 0,
        titleHidden: title.hidden || getComputedStyle(title).display === 'none',
        locked: window.__sandwake.input.locked,
        ac: window.__sandwake.systems.audio.ac?.state ?? 'none',
      };
    });
    memo.audioAfterClick = s.ac;
    expect(s.titleHidden, 'title screen still shown');
    expect(s.uiMode === 'foot' && s.hudShown, `HUD not shown (ui mode ${s.uiMode})`);
    expect(s.objective === 'Beacons 0 / 7', `objective reads "${s.objective}"`);
    expect(s.compass, 'compass missing');
    expect(s.locked, 'pointer lock not taken on Begin');
    // The camp shelf is paved on the first frames (no raw-terrain polygon sliding off).
    const pave = await ev((ctx) => {
      let tris = 0;
      ctx.scene.traverse((o) => {
        if (o.name === 'pavement-near' && o.visible && o.geometry?.index) tris += o.geometry.index.count / 3;
      });
      return tris;
    });
    expect(pave > 1000, `only ${pave} pavement triangles near camp 0.8 s after Begin`);
    return `HUD up, "${s.objective}", pointer locked, audio ${s.ac}, camp paved (${Math.round(pave)} tris)`;
  });

  await step('tutorial-prompt', async () => {
    const p = await until(
      () => {
        const el = document.getElementById('hud-prompt');
        const text = el?.querySelector('.ptext')?.textContent ?? '';
        const shown = el?.classList.contains('on') && getComputedStyle(el).display !== 'none';
        return shown && text ? text : null;
      },
      null,
      8000,
      'a tutorial prompt',
    );
    const tut = await ev((ctx) => window.__pt.events.filter((e) => e.name === 'ui:prompt' && String(e.p?.id).startsWith('tut:')).map((e) => e.p.id));
    expect(tut.length > 0, 'no tutorial prompt event (ids tut:*)');
    return `prompt "${p}" (${tut.join(', ')})`;
  });

  await step('look', async () => {
    const a = await snap();
    await mouseDelta(220);
    await sleep(150);
    const b = await snap();
    const turned = wrap(a.camYaw - b.camYaw);
    expect(Math.abs(turned - 220 * LOOK_RAD_PER_PX) < 0.08, `mouse moved 220 px right, camera yaw changed by ${turned.toFixed(3)} rad (expected ${(220 * LOOK_RAD_PER_PX).toFixed(3)})`);
    await mouseDelta(-220);
    return `camera yaw turned ${turned.toFixed(2)} rad for 220 px`;
  });

  /**
   * Hold F for the full horn time and report what the player saw: the hold ring, the
   * horn's own prompt, and the toasts that followed.
   */
  async function hornAndWatch() {
    const since = await pageNow();
    const g0 = await gameNow();
    await page.keyboard.down('KeyF');
    await untilGame(g0, 1.0);
    const mid = await domPrompt();
    await untilGame(g0, 2.3);
    await page.keyboard.up('KeyF');
    const sound = await waitEvent('horn:sound', since, 2000);
    const ring = (await domSince('ring', since)).length;
    return { since, sound: sound.p, mid, ring };
  }

  await step('horn-on-rock', async () => {
    // Still on the First Camp shelf (rock): the horn must say why it will not sound.
    const s0 = await snap();
    const h = await hornAndWatch();
    expect(h.sound?.ok === false, `horn on ${s0.surface} sounded: ${JSON.stringify(h.sound)}`);
    expect(h.ring > 0, 'no hold ring while F was held');
    expect(h.mid.on && h.mid.keys === 'F', `horn prompt while holding F: ${JSON.stringify(h.mid)}`);
    const t = await waitToast(/open sand/i, h.since, 4000);
    return `on ${s0.surface}: ring and "${h.mid.text}" while held, toast "${t}"`;
  });

  await step('walk', async () => {
    // Walk off the camp shelf toward open sand so the next steps start on the dunes.
    const sand = await findOpenSand(0, 0, 90);
    expect(sand, 'no open sand near First Camp');
    memo.sand = sand;
    await faceToward(sand.x, sand.z);
    const a = await snap();
    await page.keyboard.down('KeyW');
    let maxGap = 0;
    let maxCam = 0;
    const speeds = [];
    for (let i = 0; i < 12; i++) {
      await sleep(150);
      const s = await snap();
      if (s.onGround) maxGap = Math.max(maxGap, Math.abs(s.y - s.groundTop));
      maxCam = Math.max(maxCam, s.camDist);
      if (i >= 3) speeds.push(s.hSpeed);
    }
    await page.keyboard.up('KeyW');
    await sleep(300);
    const b = await snap();
    const moved = Math.hypot(b.x - a.x, b.z - a.z);
    expect(moved > 4, `W for 1.8 s moved the Caller only ${moved.toFixed(2)} m`);
    expect(b.onGround && Math.abs(b.y - b.groundTop) < 0.3, `not on the ground after walking (y ${b.y.toFixed(2)}, ground ${b.groundTop.toFixed(2)})`);
    expect(maxGap < 0.3, `left the ground while walking (gap ${maxGap.toFixed(2)} m)`);
    expect(maxCam < 9, `camera fell behind (${maxCam.toFixed(1)} m from the Caller)`);
    // Speed from the game's own velocity (wall-clock distance is wrong when frames are clamped).
    memo.walkSpeed = speeds.reduce((s, v) => s + v, 0) / speeds.length;
    return `moved ${moved.toFixed(1)} m at ${memo.walkSpeed.toFixed(1)} m/s, ground gap <= ${maxGap.toFixed(2)} m, camera within ${maxCam.toFixed(1)} m`;
  });

  await step('sprint-jump', async () => {
    await page.keyboard.down('ShiftLeft');
    await page.keyboard.down('KeyW');
    const speeds = [];
    for (let i = 0; i < 12; i++) {
      await sleep(150);
      if (i >= 3) speeds.push((await snap()).hSpeed);
    }
    await page.keyboard.up('KeyW');
    await page.keyboard.up('ShiftLeft');
    const b = await snap();
    const sprintSpeed = speeds.reduce((s, v) => s + v, 0) / speeds.length;
    expect(sprintSpeed > memo.walkSpeed * 1.3, `sprint ${sprintSpeed.toFixed(2)} m/s is not faster than walking ${memo.walkSpeed.toFixed(2)} m/s`);
    expect(b.stamina < 90, `stamina did not drain while sprinting (${b.stamina.toFixed(0)})`);
    await sleep(400);
    const since = await pageNow();
    await page.keyboard.press('Space');
    let peak = 0;
    for (let i = 0; i < 10; i++) {
      const s = await snap();
      peak = Math.max(peak, s.y - s.groundTop);
      await sleep(40);
    }
    await sleep(600);
    const ev1 = await eventsSince(since);
    const names = ev1.map((e) => e.name);
    expect(names.includes('player:jump'), 'no player:jump');
    expect(names.includes('player:land'), 'no player:land');
    expect(peak > 0.4, `jump peaked only ${peak.toFixed(2)} m above the ground`);
    const c = await snap();
    expect(c.onGround, 'not back on the ground after the jump');
    return `sprint ${sprintSpeed.toFixed(1)} m/s vs walk ${memo.walkSpeed.toFixed(1)} m/s (game velocity), stamina ${b.stamina.toFixed(0)}, jump ${peak.toFixed(2)} m`;
  });

  await step('horn-arrive', async () => {
    // Walk (no teleport) out to open sand, then call.
    const sand = memo.sand ?? (await findOpenSand(0, 0, 90));
    await walkTo(sand.x, sand.z, 4, 90000, true);
    const s0 = await snap();
    expect(s0.surface === 'sand', `walked onto ${s0.surface}, expected sand`);
    const h = await hornAndWatch();
    expect(h.sound?.ok === true, `horn failed: ${JSON.stringify(h.sound)}`);
    expect(h.ring > 0, 'no hold ring while F was held');
    const summoned = await waitEvent('worm:summoned', h.since, 2000);
    const s1 = await snap();
    expect(s1.worm.present, 'no Waker after the horn');
    const d0 = Math.hypot(s1.worm.x - s1.x, s1.worm.z - s1.z);
    const limit = (summoned.p.eta + 25) * 1000;
    await waitEvent('worm:arrive', h.since, limit);
    const s2 = await snap();
    const d1 = Math.hypot(s2.worm.x - s2.x, s2.worm.z - s2.z);
    // worm:arrive fires as the head comes within AI.ARRIVE on its pass (45 m beside the Caller).
    expect(d1 < AI.ARRIVE + 40, `worm:arrive with the Waker ${d1.toFixed(0)} m away`);
    expect(d0 >= AI.SPAWN_MIN - 50, `spawned only ${d0.toFixed(0)} m away (spawn ring ${AI.SPAWN_MIN}-${AI.SPAWN_MAX} m)`);
    // Look at it for the capture.
    await faceToward(s2.worm.x, s2.worm.z);
    await sleep(500);
    memo.arrivedAt = h.since;
    return `walked ${Math.hypot(sand.x, sand.z).toFixed(0)} m to sand; spawned ${d0.toFixed(0)} m away (eta ${summoned.p.eta.toFixed(1)} s), arrived at ${d1.toFixed(0)} m`;
  });

  /**
   * Chase the saddle by sight and tether when the prompt says so (read from the screen).
   * While the tether flies and for a second after, keep tapping E the way an eager player
   * does. Returns details.
   */
  async function chaseAndMount(timeoutMs) {
    const since = await pageNow();
    const t0 = Date.now();
    let mounted = false;
    let wDown = false;
    let minD = Infinity;
    let promptAt = 0;
    try {
      while (Date.now() - t0 < timeoutMs) {
        const s = await ev((ctx, a) => {
          const p = ctx.state.player.position;
          const w = ctx.state.worm;
          // Walk for the sand beside the saddle on the Caller's side (the saddle is on top of a
          // 38 m wide body: heading straight for it walks into the flank behind it).
          const f = w.saddleFwd || { x: Math.sin(w.heading), z: Math.cos(w.heading) };
          let rx = f.z;
          let rz = -f.x;
          const rl = Math.hypot(rx, rz) || 1;
          rx /= rl;
          rz /= rl;
          const side = (p.x - w.saddle.x) * rx + (p.z - w.saddle.z) * rz >= 0 ? 1 : -1;
          return {
            d: w.present ? p.distanceTo(w.saddle) : Infinity,
            sx: w.saddle.x + rx * side * a.out,
            sz: w.saddle.z + rz * side * a.out,
            px: p.x,
            pz: p.z,
            mode: ctx.state.mode,
            present: w.present,
          };
        }, { out: DISMOUNT_OUT });
        minD = Math.min(minD, s.d);
        if (s.mode === 'mounting' || s.mode === 'riding') {
          mounted = true;
          break;
        }
        if (!s.present) throw new StepFail(`the Waker left before a tether (closest saddle distance ${minD.toFixed(1)} m)`);
        const pr = await domPrompt();
        if (pr.on && pr.keys === 'E' && /tether/i.test(pr.text)) {
          if (!promptAt) promptAt = Date.now() - t0;
          if (wDown) {
            await page.keyboard.up('KeyW');
            wDown = false;
          }
          await page.keyboard.press('KeyE');
          await sleep(120);
          continue;
        }
        await faceToward(s.sx, s.sz);
        // The prompt shows within tether range; keep walking until it does.
        const gap = Math.hypot(s.sx - s.px, s.sz - s.pz);
        if (gap > 4 && !wDown) {
          await page.keyboard.down('KeyW');
          wDown = true;
        } else if (gap <= 4 && wDown) {
          await page.keyboard.up('KeyW');
          wDown = false;
        }
        await sleep(120);
      }
    } finally {
      if (wDown) await page.keyboard.up('KeyW');
    }
    expect(mounted, `no tether prompt within ${(timeoutMs / 1000).toFixed(0)} s of chasing (closest saddle distance ${minD.toFixed(1)} m)`);
    // Stray E taps during the tether flight and just after landing on the saddle.
    await waitEvent('ride:mount:start', since, 1000);
    for (;;) {
      await page.keyboard.press('KeyE');
      await sleep(120);
      const done = await ev((ctx, a) => window.__pt.events.find((e) => e.name === 'ride:mount:done' && e.t >= a), since);
      if (done) break;
      if (Date.now() - t0 > timeoutMs + 5000) throw new StepFail('mount never completed');
    }
    // Stray taps over the first 1.5 s of game time on the saddle (E arms after 2 s of game
    // time; on a loaded machine eight wall-clock taps could run past that).
    const gDone = await gameNow();
    for (let i = 0; i < 8 && (await gameNow()) - gDone < 1.5; i++) {
      await page.keyboard.press('KeyE');
      await sleep(120);
    }
    await sleep(300);
    const dis = await eventsSince(since, 'ride:dismount');
    expect(dis.length === 0, 'a stray E during or right after the tether dismounted the Caller');
    const s = await snap();
    expect(s.mode === 'riding' && s.ride?.phase === 'riding', `mode ${s.mode}, ride phase ${s.ride?.phase} after the tether`);
    expect(s.worm.phase === 'ridden', `Waker phase ${s.worm.phase}, expected ridden`);
    return { since, minD, promptAt };
  }

  await step('tether-mount', async () => {
    // Miss the arrival pass on purpose (stand still), then chase the circling saddle.
    const t0 = Date.now();
    await until((ctx) => ctx.state.worm.phase === 'circle' || !ctx.state.worm.present, null, 60000, 'the Waker to start circling');
    // Let the ring settle (the first ten seconds of the circle are still the pass).
    await sleep(11000);
    const circling = await ev((ctx) => ctx.state.worm.phase);
    expect(circling === 'circle', `Waker phase ${circling} after missing the pass`);
    const m = await chaseAndMount(60000);
    const tut = await domSince('prompts', m.since);
    expect(!tut.some((p) => /wake the beacon/i.test(p.text)), 'the tutorial skipped to "wake the beacon" after the mount');
    const told = await waitToast(/diamond on the compass/i, m.since, 8000);
    return `missed the pass, caught the circling saddle after ${((Date.now() - t0) / 1000).toFixed(0)} s (closest ${m.minD.toFixed(1)} m); stray E taps ignored; toast "${told}"`;
  });

  /** Distance from the Caller to the saddle seat right now. */
  const seatGap = () =>
    ev((ctx) => {
      const w = ctx.state.worm;
      const seat = w.saddle.clone().addScaledVector(w.saddleUp, 0.9);
      return ctx.state.player.position.distanceTo(seat);
    });

  await step('ride-cruise-steer', async () => {
    let maxSeat = 0;
    const sample = async () => {
      maxSeat = Math.max(maxSeat, await seatGap());
      return snap();
    };
    const a = await sample();
    await page.keyboard.down('KeyW');
    let s = a;
    let ys = [];
    for (let i = 0; i < 40; i++) {
      await sleep(150);
      s = await sample();
      ys.push(s.worm.y - (await ev((ctx) => ctx.world.heightAt(ctx.state.worm.position.x, ctx.state.worm.position.z))));
    }
    await page.keyboard.up('KeyW');
    const cruise = s.worm.speed;
    expect(cruise >= 0.85 * WORM.V_CRUISE, `holding W for 6 s reached only ${cruise.toFixed(1)} m/s (cruise is ${WORM.V_CRUISE})`);
    const travelled = Math.hypot(s.worm.x - a.worm.x, s.worm.z - a.worm.z);
    expect(travelled > 60, `the Waker covered only ${travelled.toFixed(0)} m`);
    // Over the dunes: the head stays near the sand surface (the old 12 m, scaled with the head).
    const off = Math.max(...ys.map(Math.abs));
    expect(off < 12 * SCALE.HEAD_K, `head strayed ${off.toFixed(1)} m from the dune surface`);
    // Steer one way then the other (full lock settles to the 95 m minimum radius at cruise, 32 / 95 rad/s;
    // the thresholds are the old ones for 0.38 rad/s, scaled by the new full-lock rate).
    const lock = turnRateAt(WORM.V_CRUISE) / 0.38;
    // At 420 m the Waker's rock feelers reach hundreds of metres: turn first toward the side
    // with more open sand, then back, so rock avoidance does not overrule the second key.
    // A turns toward rightH = (cos h, 0, -sin h) (heading increases).
    const clear = await ev((ctx) => {
      const w = ctx.state.worm;
      const h = w.heading;
      const rx = Math.cos(h);
      const rz = -Math.sin(h);
      const at = (k) => ctx.world.rockDistance(w.position.x + (rx * k + Math.sin(h) * 150) , w.position.z + (rz * k + Math.cos(h) * 150));
      return { right: at(300), left: at(-300) };
    });
    const [k1, k2] = clear.right >= clear.left ? ['KeyA', 'KeyD'] : ['KeyD', 'KeyA'];
    const h0 = s.worm.heading;
    const g1 = await gameNow();
    await page.keyboard.down(k1);
    let rate1 = 0;
    const w1 = Date.now();
    while ((await gameNow()) - g1 < 3 && Date.now() - w1 < 20000) {
      await sleep(150);
      rate1 = Math.max(rate1, Math.abs(await ev((ctx) => ctx.state.worm.yawRate || 0)));
      maxSeat = Math.max(maxSeat, await seatGap());
    }
    await page.keyboard.up(k1);
    const s1 = await sample();
    const d1 = wrap(s1.worm.heading - h0);
    await holdGame(k2, 3.5);
    const s2 = await sample();
    const d2 = wrap(s2.worm.heading - s1.worm.heading);
    expect(Math.abs(d1) > 0.35 * lock, `${k1} for 3 s turned the Waker only ${d1.toFixed(2)} rad`);
    expect(rate1 > 0.3 * lock, `${k1} reached a yaw rate of only ${rate1.toFixed(2)} rad/s`);
    expect(Math.abs(d2) > 0.25 * lock && Math.sign(d2) === -Math.sign(d1), `${k2} did not turn the other way (${k1} ${d1.toFixed(2)}, ${k2} ${d2.toFixed(2)} rad)`);
    const dA = k1 === 'KeyA' ? d1 : d2;
    const dD = k1 === 'KeyA' ? d2 : d1;
    const rateA = rate1;
    memo.steerSignA = Math.sign(dA);
    expect(maxSeat < 0.6, `rider left the saddle by ${maxSeat.toFixed(2)} m`);
    return `cruise ${cruise.toFixed(1)} m/s, ${travelled.toFixed(0)} m covered, ${k1} first; A ${dA.toFixed(2)} (${k1} peak ${rateA.toFixed(2)} rad/s) / D ${dD.toFixed(2)} rad, rider within ${maxSeat.toFixed(2)} m of the seat`;
  });

  await step('ride-surge', async () => {
    const since = await pageNow();
    await page.keyboard.down('KeyW');
    await page.keyboard.down('ShiftLeft');
    let peak = 0;
    let maxSeat = 0;
    for (let i = 0; i < 16; i++) {
      await sleep(150);
      const s = await snap();
      peak = Math.max(peak, s.worm.speed);
      maxSeat = Math.max(maxSeat, await seatGap());
    }
    await page.keyboard.up('ShiftLeft');
    await page.keyboard.up('KeyW');
    await waitEvent('worm:surge:start', since, 500);
    const s = await snap();
    expect(peak > WORM.V_CRUISE + 6, `surge peaked at ${peak.toFixed(1)} m/s`);
    expect(s.worm.vigor < 100, 'surge did not spend vigor');
    expect(maxSeat < 0.6, `rider left the saddle by ${maxSeat.toFixed(2)} m during the surge`);
    return `surge peak ${peak.toFixed(1)} m/s, vigor ${s.worm.vigor.toFixed(0)}`;
  });

  /** Hold the steering keys so the Waker heads for (x, z); returns when `done(s)` or on timeout. */
  async function rideToward(x, z, done, timeoutMs, surge = false) {
    let turnKey = '';
    const setTurn = async (k) => {
      if (k === turnKey) return;
      if (turnKey) await page.keyboard.up(turnKey);
      if (k) await page.keyboard.down(k);
      turnKey = k;
    };
    let shift = false;
    const t0 = Date.now();
    let s = null;
    // Like a player, go round what blocks the way: no 40 m of progress in 20 s means a detour
    // at right angles for 12 s, alternating sides.
    let bestD = Infinity;
    let bestAt = Date.now();
    let detourUntil = 0;
    let detourSide = 1;
    let tx = x;
    let tz = z;
    await page.keyboard.down('KeyW');
    try {
      while (Date.now() - t0 < timeoutMs) {
        s = await ev((ctx) => {
          const w = ctx.state.worm;
          return { h: w.heading, x: w.position.x, z: w.position.z, sx: w.saddle.x, sz: w.saddle.z, vigor: w.vigor, speed: w.speed, rd: ctx.world.rockDistance(w.position.x, w.position.z), mode: ctx.state.mode };
        });
        if (s.mode !== 'riding' || done(s)) break;
        const dNow = Math.hypot(x - s.x, z - s.z);
        if (dNow < bestD - 40) {
          bestD = dNow;
          bestAt = Date.now();
        }
        if (Date.now() > detourUntil) {
          tx = x;
          tz = z;
          if (Date.now() - bestAt > 20000) {
            const b = Math.atan2(x - s.x, z - s.z) + (detourSide * Math.PI) / 2;
            tx = s.x + Math.sin(b) * 400;
            tz = s.z + Math.cos(b) * 400;
            detourSide = -detourSide;
            detourUntil = Date.now() + 12000;
            bestAt = Date.now();
            bestD = dNow;
          }
        }
        const err = wrap(Math.atan2(tx - s.x, tz - s.z) - s.h);
        await setTurn(Math.abs(err) < 0.08 ? '' : Math.sign(err) === (memo.steerSignA ?? 1) ? 'KeyA' : 'KeyD');
        const wantShift = surge && s.vigor > 40 && Math.abs(err) < 0.3;
        if (wantShift !== shift) {
          if (wantShift) await page.keyboard.down('ShiftLeft');
          else await page.keyboard.up('ShiftLeft');
          shift = wantShift;
        }
        await sleep(100);
      }
    } finally {
      await setTurn('');
      if (shift) await page.keyboard.up('ShiftLeft');
      await page.keyboard.up('KeyW');
    }
    return s;
  }

  await step('ride-avoid-rock', async () => {
    // Steer the Waker straight at the nearest rock and keep W held: it must turn aside.
    const rock = await ev((ctx) => {
      const w = ctx.state.worm;
      let best = null;
      // From 300 m (beyond the feelers of a 420 m animal at rest) out to 1.2 km.
      for (let r = 300; r <= 1200 && !best; r += 50) {
        for (let i = 0; i < 72; i++) {
          const a = (i / 72) * Math.PI * 2;
          const x = w.position.x + Math.sin(a) * r;
          const z = w.position.z + Math.cos(a) * r;
          // Blocking rock (what the Waker senses), not just a rock-coloured surface.
          if (ctx.world.rockDistance(x, z) < 2) {
            best = { x, z, r, a };
            break;
          }
        }
      }
      return best;
    });
    expect(rock, 'no rock within 1.2 km to test avoidance');
    const since = await pageNow();
    let minRock = Infinity;
    let nearSince = 0;
    // "Near" is the old 50 m scaled with the turn radius (rock sensing distances are).
    const NEAR = 50 * SCALE.TURN_K;
    await rideToward(
      rock.x,
      rock.z,
      (s) => {
        minRock = Math.min(minRock, s.rd);
        if (s.rd < NEAR && !nearSince) nearSince = Date.now();
        // Keep pressing on toward the rock for 8 s once within NEAR of it.
        return nearSince && Date.now() - nearSince > 8000;
      },
      // Up to 1.2 km at cruise plus the turn onto the line (game time runs slow on a loaded GPU).
      90000,
    );
    const hits = await eventsSince(since, 'worm:collide');
    const s = await snap();
    expect(minRock < NEAR, `never got near the rock (closest ${minRock.toFixed(0)} m)`);
    expect(hits.length === 0, `the Waker hit rock ${hits.length} time(s)`);
    expect(minRock > AI.COLLIDE, `the head came within ${minRock.toFixed(1)} m of rock`);
    expect(s.mode === 'riding', `mode ${s.mode} after the rock run`);
    return `aimed at rock ${rock.r} m away and held course for 8 s at under ${NEAR.toFixed(0)} m; closest head-to-rock ${minRock.toFixed(1)} m, no collision`;
  });

  await step('ride-map-pause', async () => {
    // The chart and the pause while riding: both freeze the world and hand it back.
    let s0 = await snap();
    expect(s0.mode === 'riding', `mode ${s0.mode}, expected riding`);
    const since = await pageNow();
    await page.keyboard.press('KeyM');
    await waitEvent('map:open', since, 2000);
    const a = await snap();
    await sleep(1500);
    const b = await snap();
    expect(b.mode === 'map', `mode ${b.mode} with the chart open`);
    const moved = Math.hypot(b.worm.x - a.worm.x, b.worm.z - a.worm.z);
    expect(moved < 0.5, `the Waker moved ${moved.toFixed(1)} m under the chart`);
    expect(Math.abs(b.time - a.time) < 1e-6, `the day clock ran under the chart (${a.time} -> ${b.time})`);
    await page.keyboard.press('KeyM');
    await until((ctx) => ctx.state.mode === 'riding', null, 3000, 'M to close the chart back to riding');
    await page.keyboard.press('Escape');
    await until((ctx) => ctx.state.mode === 'paused', null, 2000, 'Esc to pause while riding');
    await click('#pause .side nav button:has-text("Resume")');
    await until((ctx) => ctx.state.mode === 'riding', null, 3000, 'Resume back to riding');
    const c = await snap();
    expect(c.locked, 'pointer lock not retaken on Resume');
    s0 = c;
    return `chart froze the ride (Waker moved ${moved.toFixed(2)} m, clock still) and closed to riding; pause and Resume back to riding`;
  });

  /** The gentlest way in to a spire: a point `r` m out on its easiest side. */
  const approachPoint = (spire, r) =>
    ev(
      (ctx, a) => {
        let best = null;
        for (let i = 0; i < 24; i++) {
          const ang = (i / 24) * Math.PI * 2;
          const x = a.x + Math.sin(ang) * a.r;
          const z = a.z + Math.cos(ang) * a.r;
          let rise = 0;
          for (let k = 1; k <= 16; k++) {
            const u = k / 16;
            const u0 = (k - 1) / 16;
            const h1 = ctx.world.heightAt(x + (a.x - x) * u, z + (a.z - z) * u);
            const h0 = ctx.world.heightAt(x + (a.x - x) * u0, z + (a.z - z) * u0);
            rise = Math.max(rise, Math.abs(h1 - h0) / ((a.r / 16) || 1));
          }
          const sand = ctx.world.surfaceAt(x, z) === 'sand' ? 0 : 1;
          const rd = ctx.world.rockDistance(x, z);
          const score = rise + sand + (rd < a.rock ? 1 : 0);
          if (!best || score < best.score) best = { x, z, rise, score, rd };
        }
        return best;
      },
      { ...spire, r, rock: r > 100 ? 2 * WORM.R_TRUNK + 20 : 50 },
    );

  await step('ride-to-spire', async () => {
    // Ride to the nearest sleeping spire (the diamond on the compass) and stop near it.
    const s0 = await snap();
    const spires = await ev((ctx) => ctx.systems.beacons.spires.map((s) => ({ id: s.id, x: s.x, z: s.z })));
    spires.sort((a, b) => Math.hypot(a.x - s0.worm.x, a.z - s0.worm.z) - Math.hypot(b.x - s0.worm.x, b.z - s0.worm.z));
    // Of the three nearest, the one with the most open sand to stop on (a rider picks a
    // spire they can reach).
    let spire = spires[0];
    let ap = null;
    // Stop about 300 m out (the old 150 m, with room for the 420 m body to slow and the flank
    // to clear the plinth); the walk in stays under the 400 m legal-dismount distance.
    const STOP_R = 300;
    for (const sp of spires.slice(0, 3)) {
      const p = await approachPoint(sp, STOP_R);
      if (!ap || p.rd > ap.rd) {
        spire = sp;
        ap = p;
      }
    }
    memo.firstSpire = spire;
    memo.approach = ap;
    const t0 = Date.now();
    const s = await rideToward(ap.x, ap.z, (q) => Math.hypot(q.sx - ap.x, q.sz - ap.z) < 150, 240000, true);
    const d = Math.hypot(s.sx - spire.x, s.sz - spire.z);
    expect(s.mode === 'riding', `mode ${s.mode} on the way`);
    expect(d < 460, `rode for ${((Date.now() - t0) / 1000).toFixed(0)} s and is still ${d.toFixed(0)} m from ${spire.id}`);
    return `rode ${Math.hypot(spire.x - s0.worm.x, spire.z - s0.worm.z).toFixed(0)} m toward ${spire.id} in ${((Date.now() - t0) / 1000).toFixed(0)} s; saddle ${d.toFixed(0)} m from the spire`;
  });

  await step('dismount', async () => {
    await page.keyboard.down('KeyS');
    await until((ctx) => ctx.state.worm.speed < 11, null, 12000, 'the Waker to slow below 11 m/s').finally(() => page.keyboard.up('KeyS'));
    await page.keyboard.up('KeyS');
    await until(() => {
      const el = document.getElementById('hud-prompt');
      return el.classList.contains('on') && /dismount/i.test(el.querySelector('.ptext')?.textContent || '');
    }, null, 4000, 'the Dismount prompt on screen');
    const since = await pageNow();
    await page.keyboard.press('KeyE');
    await waitEvent('ride:dismount', since, 2000);
    const at = await snap();
    await until((ctx) => ctx.state.mode === 'foot', null, 3000, 'mode foot');
    await sleep(1200);
    const s = await snap();
    const fromSaddle = Math.hypot(s.x - at.worm.saddle[0], s.z - at.worm.saddle[2]);
    expect(s.onGround && Math.abs(s.y - s.groundTop) < 0.35, `not standing on the ground (y ${s.y.toFixed(2)}, ground ${s.groundTop.toFixed(2)})`);
    // Lands at saddle + right * (R + 6), plus what the slide and the last of the Waker's speed add.
    expect(fromSaddle < DISMOUNT_OUT + 15, `${fromSaddle.toFixed(1)} m from where the Waker stopped`);
    expect(s.camDist < 9, `camera ${s.camDist.toFixed(1)} m from the Caller after dismount`);
    // Still controllable on foot.
    const a = await snap();
    await hold('KeyW', 800);
    const b = await snap();
    expect(Math.hypot(b.x - a.x, b.z - a.z) > 1, 'cannot walk after dismounting');
    return `standing ${fromSaddle.toFixed(1)} m from the saddle, on ${s.surface}`;
  });

  /** Walk up to a spire, check the prompt on screen and hold E. Returns the beacon id. */
  async function wakeAt(spire, walkMs) {
    await walkTo(spire.x, spire.z, 3.6, walkMs, true);
    await sleep(300);
    const pr = await domPrompt();
    expect(pr.on && pr.keys === 'E' && /wake the spire/i.test(pr.text), `prompt at the spire: ${JSON.stringify(pr)}`);
    expect(!/\bE\b/.test(pr.text), `the key is named twice: "[${pr.keys}] ${pr.text}"`);
    const since = await pageNow();
    await holdGame('KeyE', 3.2);
    const lit = await waitEvent('beacon:lit', since, 2000);
    return lit.p?.id;
  }

  /** Wake one spire for travel: teleport 22 m out on its gentlest side, walk in, hold E. */
  async function wakeSpire(spire) {
    const spot = await approachPoint(spire, 22);
    await teleport(spot.x, spot.z);
    return wakeAt(spire, 25000);
  }

  await step('wake-beacon', async () => {
    // From where the ride ended, on foot, no teleport.
    const spire = memo.firstSpire;
    const s0 = await snap();
    const dist = Math.hypot(spire.x - s0.x, spire.z - s0.z);
    // First the easy approach point, then straight in.
    // (The Waker now idles on the approach point: only walk there if not already beside it.)
    if (memo.approach && dist > 60) await walkTo(memo.approach.x, memo.approach.z, DISMOUNT_OUT + 10, 180000, true);
    const id = await wakeAt(spire, 180000);
    expect(id === spire.id, `lit ${id}, expected ${spire.id}`);
    await sleep(1500);
    const s = await snap();
    expect(s.litCount === 1 && s.lit.includes(spire.id), `litCount ${s.litCount}, lit ${s.lit.join(',')}`);
    const hud = await page.evaluate(() => ({
      label: document.querySelector('#hud-objective .label')?.textContent,
      lit: [...document.querySelectorAll('#hud-objective .dia')].filter((d) => d.classList.contains('lit')).length,
    }));
    expect(hud.label === 'Beacons 1 / 7' && hud.lit === 1, `HUD tally "${hud.label}", ${hud.lit} lit diamond(s)`);
    // The beacon's light and beam are on.
    const glow = await ev((ctx) => {
      let light = 0;
      ctx.scene.traverse((o) => {
        if (o.isPointLight && o.intensity > light) light = o.intensity;
      });
      return light;
    });
    expect(glow > 0, 'no beacon light after waking');
    // The minimap draws it lit (recorded glyph calls).
    await ev(() => (window.__pt.marks.mini.length = 0));
    await sleep(400);
    const mini = await ev(() => window.__pt.marks.mini.filter((m) => m.kind === 'beacon'));
    expect(mini.some((m) => m.lit), `minimap shows no lit beacon (${mini.length} beacon glyph(s))`);
    const tut = await ev(() => window.__sandwake.systems.tutorial.getState());
    expect(tut.done, `tutorial not done after the first beacon (step ${tut.step})`);
    return `walked ${dist.toFixed(0)} m from the dismount and woke ${spire.id}: tally 1/7, light ${glow.toFixed(0)}, minimap lit glyph`;
  });

  await step('horn-after-tutorial', async () => {
    // The tutorial is done: the horn still explains itself (on the plinth, near rock), shows
    // its ring, and a good call says so.
    const onPlinth = await hornAndWatch();
    expect(onPlinth.sound?.ok === false, `horn on the plinth sounded: ${JSON.stringify(onPlinth.sound)}`);
    expect(onPlinth.ring > 0, 'no hold ring on the plinth');
    const t1 = await waitToast(/open sand/i, onPlinth.since, 4000);
    // Sand, but within 40 m of rock.
    const near = await ev(
      (ctx, a) => {
        const w = ctx.world;
        let best = null;
        for (let r = 30; r <= 260 && !best; r += 10) {
          for (let i = 0; i < 48; i++) {
            const ang = (i / 48) * Math.PI * 2;
            const x = a.x + Math.sin(ang) * r;
            const z = a.z + Math.cos(ang) * r;
            if (w.surfaceAt(x, z) !== 'sand') continue;
            const rd = w.rockDistance(x, z);
            if (rd > 12 && rd < 32) {
              best = { x, z, rd };
              break;
            }
          }
        }
        return best;
      },
      memo.firstSpire,
    );
    expect(near, 'no sand within 32 m of rock near the spire');
    await sleep(3200); // the failed horn's short cooldown
    await walkTo(near.x, near.z, 3, 60000, true);
    const nearRock = await hornAndWatch();
    expect(nearRock.sound?.ok === false && nearRock.sound?.reason === 'near-rock', `horn ${near.rd.toFixed(0)} m from rock: ${JSON.stringify(nearRock.sound)}`);
    const t2 = await waitToast(/away from rock/i, nearRock.since, 4000);
    // Open sand: a good call, and the player is told it worked.
    const open = await findOpenSand(near.x, near.z, 60);
    await sleep(3200);
    await walkTo(open.x, open.z, 4, 90000, true);
    const good = await hornAndWatch();
    expect(good.sound?.ok === true, `horn on open sand failed: ${JSON.stringify(good.sound)}`);
    const t3 = await waitToast(/sand answers|turns back/i, good.since, 20000);
    return `plinth: "${t1}"; ${near.rd.toFixed(0)} m from rock: "${t2}"; open sand: "${t3}"; ring shown each time`;
  });

  await step('ride-reload', async () => {
    // Mount the called Waker, then reload mid-ride and Continue.
    await until((ctx) => ctx.state.worm.present && ['circle', 'idle', 'approach'].includes(ctx.state.worm.phase), null, 60000, 'the Waker to come');
    // From the horn: a 900-1400 m approach at cruise, the pass, then the circle.
    await chaseAndMount(180000);
    await page.keyboard.down('KeyW');
    await sleep(3000);
    await page.keyboard.up('KeyW');
    await ev((ctx) => ctx.systems.save.saveNow('pagehide'));
    const before = await snap();
    await page.reload({ waitUntil: 'load', timeout: 120000 });
    cursorX = W / 2;
    await installRecorder();
    await page.addStyleTag({ content: '#sandwake-debug{display:none!important}' });
    await page.waitForSelector('#title.ready', { timeout: 30000 });
    await click('#title [data-act=continue]');
    await until((ctx) => ctx.state.mode === 'foot', null, 5000, 'mode foot after Continue');
    await sleep(800);
    const s = await snap();
    const d = Math.hypot(s.x - before.worm.saddle[0], s.z - before.worm.saddle[2]);
    expect(d < 25, `continued ${d.toFixed(1)} m from the saddle`);
    expect(s.onGround, 'not standing after Continue');
    return `reloaded mid-ride; continued on foot ${d.toFixed(1)} m from the saddle spot`;
  });

  await step('map', async () => {
    await ensureFoot();
    const s0 = await snap();
    const since = await pageNow();
    await ev(() => (window.__pt.marks.map.length = 0));
    // Open with W held (walking): the held key must not pan the chart away.
    await page.keyboard.down('KeyW');
    await page.keyboard.press('KeyM');
    await waitEvent('map:open', since, 2000);
    await sleep(1500);
    await page.keyboard.up('KeyW');
    const st = await page.evaluate(() => {
      const v = document.querySelector('.sw-map');
      const c = v?.querySelector('canvas');
      const r = c?.getBoundingClientRect();
      return { mode: window.__sandwake.state.mode, shown: !!v && !v.hidden && getComputedStyle(v).display !== 'none', rect: r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null, sheet: window.__sandwake.debug.map.sheetRect() };
    });
    expect(st.mode === 'map' && st.shown, `map not open (mode ${st.mode})`);
    const marks = await ev(() => window.__pt.marks.map.slice(-200));
    const player = marks.filter((m) => m.kind === 'player').pop();
    const camp = marks.filter((m) => m.kind === 'camp').pop();
    expect(player && camp, 'player or camp marker not drawn on the chart');
    // Canvas pixels to CSS pixels.
    const dprX = await page.evaluate(() => {
      const c = document.querySelector('.sw-map canvas');
      return c.width / c.getBoundingClientRect().width;
    });
    const px = player.x / dprX;
    const py = player.y / dprX;
    // The player's mark is on screen and the whole sheet is in view (centred when it fits).
    expect(px > 0 && px < st.rect.w && py > 0 && py < st.rect.h, `player marker off screen at (${px.toFixed(0)}, ${py.toFixed(0)})`);
    const sh = st.sheet;
    expect(sh.x >= -1 && sh.y >= -1 && sh.x + sh.w <= sh.viewW + 1 && sh.y + sh.h <= sh.fitH + 1, `sheet hangs off the view: ${JSON.stringify(sh)}`);
    // Bearing from the player marker to the camp marker matches the world (x east, z south).
    const sx = camp.x - player.x;
    const sy = camp.y - player.y;
    const wx = 0 - s0.x;
    const wz = 0 - s0.z;
    const angErr = Math.abs(wrap(Math.atan2(sy, sx) - Math.atan2(wz, wx)));
    expect(angErr < 0.05, `camp bearing on the chart is off by ${(angErr * 57.3).toFixed(1)} degrees`);
    // The woken spire is drawn lit.
    const beacons = marks.filter((m) => m.kind === 'beacon');
    expect(beacons.some((b) => b.lit), 'woken spire not drawn lit on the chart');
    // Fog of war: revealed where the Caller has been, hidden far away.
    const fog = await ev((ctx, a) => {
      const f = ctx.systems.map.getFog();
      const half = ctx.world.CHART_HALF;
      const at = (x, z) => f.bits[Math.floor(((z + half) / (2 * half)) * f.h) * f.w + Math.floor(((x + half) / (2 * half)) * f.w)];
      let seen = 0;
      for (const b of f.bits) seen += b;
      return { here: at(a.x, a.z), camp: at(0, 0), sand: at(a.sx, a.sz), far: at(-half * 0.9, half * 0.9), frac: seen / f.bits.length };
    }, { x: s0.x, z: s0.z, sx: memo.sand.x, sz: memo.sand.z });
    expect(fog.here === 1 && fog.camp === 1 && fog.sand === 1, `fog not revealed where the Caller has been (here ${fog.here}, camp ${fog.camp}, dunes ${fog.sand})`);
    expect(fog.far === 0 && fog.frac < 0.5, `fog revealed where nobody has been (far corner ${fog.far}, ${(fog.frac * 100).toFixed(0)}% seen)`);
    await page.screenshot({ path: path.join(outDir, `${String(stepNo).padStart(2, '0')}-map-open.png`) });
    const since2 = await pageNow();
    await page.keyboard.press('KeyM');
    await waitEvent('map:close', since2, 2000);
    await sleep(400);
    const s1 = await snap();
    expect(s1.mode === 'foot', `mode ${s1.mode} after closing the map`);
    return `chart opened with W held and closed with M; sheet fully in view, marker on screen, camp bearing within ${(angErr * 57.3).toFixed(1)} deg; ${(fog.frac * 100).toFixed(1)}% revealed`;
  });

  await step('pause-map-button', async () => {
    await ensureFoot();
    await page.keyboard.press('Escape');
    await until((ctx) => ctx.state.mode === 'paused', null, 2000, 'mode paused');
    await click('#pause .side nav button:has-text("Map")');
    await until((ctx) => ctx.state.mode === 'map', null, 4000, 'the chart from the pause menu').catch(async () => {
      throw new StepFail(`pause → Map left the game in mode ${(await snap()).mode}`);
    });
    const shown = await page.evaluate(() => {
      const v = document.querySelector('.sw-map');
      return !!v && !v.hidden && getComputedStyle(v).display !== 'none';
    });
    expect(shown, 'chart not visible after pause → Map');
    await page.keyboard.press('KeyM');
    await until((ctx) => ctx.state.mode === 'foot', null, 3000, 'M to close the chart');
    return 'pause → Map opened the chart; M closed it to play';
  });

  await step('pause-settings', async () => {
    await ensureFoot();
    const since = await pageNow();
    await page.keyboard.press('Escape');
    await until((ctx) => ctx.state.mode === 'paused', null, 2000, 'mode paused');
    await waitEvent('game:pause', since, 1000);
    const shown = await page.evaluate(() => !document.getElementById('pause').hidden);
    expect(shown, 'pause dialog not shown');
    await click('#pause .side nav button:has-text("Settings")');
    await page.waitForSelector('#pause .panel[data-panel=settings]:not([hidden])', { timeout: 2000 });
    // Invert Y (checkbox) and Master volume (slider, keyboard) changed with real input.
    // Settings are in tabs (src/ui/polish/tabs.js).
    await page.locator('#pause [role=tab]', { hasText: 'Controls' }).first().click();
    const invert = page.locator('#pause .panel .field.check', { hasText: 'Invert Y' }).locator('input');
    await invert.click();
    await page.locator('#pause [role=tab]', { hasText: 'Sound' }).first().click();
    const vol = page.locator('#pause .panel .field.range', { hasText: 'Master volume' }).locator('input');
    await vol.focus();
    for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowLeft');
    await sleep(200);
    const set = await ev((ctx) => ({
      invertY: ctx.settings.get('invertY'),
      master: ctx.settings.get('masterVolume'),
      stored: JSON.parse(localStorage.getItem('sandwake.settings.v1') || '{}'),
    }));
    expect(set.invertY === true, 'Invert Y did not change');
    expect(Math.abs(set.master - 0.7) < 0.011, `master volume ${set.master} after 10 steps down from 0.8`);
    expect(set.stored.invertY === true && Math.abs(set.stored.masterVolume - set.master) < 1e-9, 'settings not persisted to localStorage');
    memo.master = set.master;
    await page.screenshot({ path: path.join(outDir, `${String(stepNo).padStart(2, '0')}-settings-panel.png`) });
    await click('#pause .side nav button:has-text("Resume")');
    await until((ctx) => ctx.state.mode === 'foot', null, 3000, 'resume to foot');
    await sleep(300);
    const s = await snap();
    expect(s.locked, 'pointer lock not retaken on Resume');
    const pauseHidden = await page.evaluate(() => document.getElementById('pause').hidden);
    expect(pauseHidden, 'pause dialog still shown after Resume');
    // Time runs again.
    const t0 = s.time;
    await sleep(1500);
    const t1 = (await snap()).time;
    expect(t1 !== t0, 'time of day frozen after Resume');
    return `paused with Esc; Invert Y on, master ${set.master.toFixed(2)} (saved); resumed with lock`;
  });

  await step('reload-continue', async () => {
    await ensureFoot();
    // Move somewhere distinctive and set a time to restore.
    await ev((ctx) => ctx.debug.setTime(0.62));
    await hold('KeyW', 600);
    await sleep(300);
    const before = await snap();
    await page.reload({ waitUntil: 'load', timeout: 120000 });
    cursorX = W / 2;
    await installRecorder();
    await page.addStyleTag({ content: '#sandwake-debug{display:none!important}' });
    await page.waitForSelector('#title.ready', { timeout: 30000 });
    const hasContinue = await page.evaluate(() => !document.querySelector('#title [data-act=continue]').hidden);
    expect(hasContinue, 'no Continue button after reload');
    await click('#title [data-act=continue]');
    await until((ctx) => ctx.state.mode === 'foot', null, 5000, 'mode foot after Continue');
    await sleep(800);
    const s = await snap();
    const dist = Math.hypot(s.x - before.x, s.z - before.z);
    expect(dist < 3, `restored ${dist.toFixed(1)} m from where the game was left`);
    expect(Math.abs(wrap((s.time - before.time) * 2 * Math.PI)) < 0.05, `time ${s.time.toFixed(3)} restored, was ${before.time.toFixed(3)}`);
    expect(s.litCount === 1 && s.lit.includes(memo.firstSpire.id), `woken beacons not restored (${s.lit.join(',') || 'none'})`);
    const set = await ev((ctx) => ({ invertY: ctx.settings.get('invertY'), master: ctx.settings.get('masterVolume') }));
    expect(set.invertY === true && Math.abs(set.master - memo.master) < 1e-9, 'settings not kept across the reload');
    const hud = await page.evaluate(() => document.querySelector('#hud-objective .label')?.textContent);
    expect(hud === 'Beacons 1 / 7', `HUD tally "${hud}" after Continue`);
    // Put Invert Y back for the rest of the run.
    await ev((ctx) => ctx.settings.set('invertY', false));
    return `Continue restored position (${dist.toFixed(2)} m), time ${s.time.toFixed(3)}, beacon ${memo.firstSpire.id}, settings`;
  });

  await step('storm', async () => {
    await ensureFoot();
    const since = await pageNow();
    await ev((ctx) => ctx.debug.storm(10, 3));
    await waitEvent('storm:start', since, 10000);
    // The storm ramps in over 12 s (weather.js STORM_TIMING.RAMP_IN) and lasts at least 27 s.
    let peak = 0;
    const t0 = Date.now();
    while (Date.now() - t0 < 25000 && peak < 0.95) {
      peak = Math.max(peak, (await snap()).storm);
      await sleep(200);
    }
    await page.screenshot({ path: path.join(outDir, `${String(stepNo).padStart(2, '0')}-storm-inside.png`) });
    await waitEvent('storm:end', since, 90000);
    await until((ctx) => ctx.world.storm < 0.02, null, 30000, 'the storm to clear');
    const s = await snap();
    expect(peak > 0.5, `storm peaked at only ${peak.toFixed(2)}`);
    expect(s.mode === 'foot', `mode ${s.mode} after the storm`);
    return `storm rose to ${peak.toFixed(2)} and cleared`;
  });

  await step('day-night', async () => {
    const sunY = [];
    for (let i = 0; i <= 40; i++) {
      await ev((ctx, t) => ctx.debug.setTime(t), i / 40);
      await sleep(120);
      sunY.push(await ev((ctx) => ctx.world.sunDir.y));
    }
    await ev((ctx) => ctx.debug.setTime(0.5));
    const lo = Math.min(...sunY);
    const hi = Math.max(...sunY);
    expect(hi > 0.5 && lo < -0.1, `sun height ranged ${lo.toFixed(2)}..${hi.toFixed(2)} over the day`);
    return `sun height ${lo.toFixed(2)}..${hi.toFixed(2)} through 0..1`;
  });

  await step('all-beacons-finale', async () => {
    await ensureFoot();
    const spires = await ev((ctx) => ctx.systems.beacons.spires.map((s) => ({ id: s.id, x: s.x, z: s.z })));
    const since = await pageNow();
    const lit = [];
    for (const sp of spires) {
      const already = await ev((ctx, id) => ctx.state.objectives.beacons.find((b) => b.id === id).lit, sp.id);
      if (already) continue;
      const id = await wakeSpire(sp);
      expect(id === sp.id, `lit ${id} at ${sp.id}`);
      lit.push(id);
      await sleep(400);
    }
    const s = await snap();
    expect(s.litCount === 7, `${s.litCount} of 7 lit`);
    expect(s.complete, 'objectives.complete not set after the seventh');
    await waitEvent('game:complete', since, 8000);
    // The finale card goes up straight after game:complete.
    const card = await until(
      () => {
        const t = document.querySelector('#hud-card .card-title')?.textContent;
        return document.getElementById('hud-card').classList.contains('in') && t === 'All seven sing' ? t : null;
      },
      null,
      4000,
      'the "All seven sing" card',
    ).catch(async () => page.evaluate(() => document.querySelector('#hud-card .card-title')?.textContent));
    expect(card === 'All seven sing', `finale card reads "${card}"`);
    await sleep(2000);
    // Sane state: still on foot, still controllable, no storm.
    let a = await snap();
    expect(a.mode === 'foot', `mode ${a.mode} after the finale`);
    // Turn away from the spire just woken (W would walk into its pedestal), then walk.
    const last = spires.find((sp) => sp.id === lit[lit.length - 1]) ?? spires[0];
    const away = Math.atan2(a.x - last.x, a.z - last.z);
    await faceToward(a.x + Math.sin(away) * 50, a.z + Math.cos(away) * 50);
    a = await snap();
    await hold('KeyW', 800);
    const b = await snap();
    expect(Math.hypot(b.x - a.x, b.z - a.z) > 1, 'cannot move after the finale');
    const hud = await page.evaluate(() => document.querySelector('#hud-objective .label')?.textContent);
    expect(hud === 'Beacons 7 / 7', `HUD tally "${hud}"`);
    return `woke ${lit.length} more (teleport for travel, prompt read from the screen at each: ${lit.join(', ')}); game:complete fired; still playable`;
  });

  await step('audio', async () => {
    const a = await ev((ctx) => {
      const au = ctx.systems.audio;
      const G = au.buses;
      const g = (n) => (G?.[n]?.gain ? G[n].gain.value : -1);
      return {
        state: au.ac?.state ?? 'none',
        ready: au.ready,
        master: g('master'),
        musicVol: g('musicVol'),
        musicBus: g('musicBus'),
        score: g('score'),
        fxVol: g('fxVol'),
        world: g('world'),
        creature: g('creature'),
        ui: g('ui'),
      };
    });
    expect(memo.audioAfterClick === 'running', `audio context was "${memo.audioAfterClick}" right after the first click`);
    expect(a.ready && a.state === 'running', `audio context ${a.state}`);
    for (const k of ['master', 'musicVol', 'musicBus', 'score', 'fxVol', 'world', 'creature', 'ui']) expect(a[k] > 0, `bus ${k} gain ${a[k]}`);
    // The "use my own music" control in Settings.
    await page.keyboard.press('Escape');
    await until((ctx) => ctx.state.mode === 'paused', null, 2000, 'pause');
    await click('#pause .side nav button:has-text("Settings")');
    await page.locator('#pause [role=tab]', { hasText: 'Sound' }).first().click();
    const btn = await page.waitForSelector('#pause .panel .field.music button:visible', { timeout: 2000 });
    const info = await btn.evaluate((b) => ({ text: b.textContent, disabled: b.disabled }));
    expect(/own music/i.test(info.text) && !info.disabled, `music control "${info.text}" disabled=${info.disabled}`);
    await page.screenshot({ path: path.join(outDir, `${String(stepNo).padStart(2, '0')}-audio-settings.png`) });
    await click('#pause .side nav button:has-text("Resume")');
    await until((ctx) => ctx.state.mode === 'foot', null, 3000, 'resume');
    return `context running; master ${a.master.toFixed(2)}, music ${a.musicVol.toFixed(2)}, effects ${a.fxVol.toFixed(2)}; "${info.text}" enabled`;
  });

  await step('no-debug', async () => {
    // A fresh profile without ?debug=1 (no debug API, resume waits for real pointer lock):
    // Begin, walk, pause, Resume, pause → Map, close — DOM only.
    const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
    const p2 = await context.newPage();
    const errs = [];
    p2.on('pageerror', (e) => errs.push(`exception: ${e.message}`));
    p2.on('console', (m) => {
      if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errs.push(`console: ${m.text()}`);
    });
    try {
      await p2.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load', timeout: 120000 });
      await p2.waitForSelector('#title.ready', { timeout: 40000 });
      const dbg = await p2.evaluate(() => typeof window.__sandwake);
      expect(dbg === 'undefined', 'debug API exposed without ?debug=1');
      await installDomRecorder(p2);
      await p2.click('#title [data-act=begin]');
      await p2.mouse.move(W / 2, H / 2);
      await p2.waitForFunction(() => document.getElementById('ui').dataset.mode === 'foot', null, { timeout: 8000 });
      await p2.keyboard.down('KeyW');
      await sleep(1200);
      await p2.keyboard.up('KeyW');
      await p2.keyboard.press('Escape');
      await p2.waitForFunction(() => !document.getElementById('pause').hidden, null, { timeout: 4000 });
      await p2.click('#pause .side nav button:has-text("Resume")');
      await p2.waitForFunction(() => document.getElementById('pause').hidden && document.getElementById('ui').dataset.mode === 'foot', null, { timeout: 4000 });
      await p2.keyboard.press('Escape');
      await p2.waitForFunction(() => !document.getElementById('pause').hidden, null, { timeout: 4000 });
      await p2.click('#pause .side nav button:has-text("Map")');
      await p2.waitForFunction(
        () => {
          const v = document.querySelector('.sw-map');
          return !!v && !v.hidden && getComputedStyle(v).display !== 'none' && document.getElementById('pause').hidden;
        },
        null,
        { timeout: 5000 },
      );
      await p2.screenshot({ path: path.join(outDir, `${String(stepNo).padStart(2, '0')}-no-debug-map.png`) });
      await p2.keyboard.press('KeyM');
      await p2.waitForFunction(() => document.getElementById('ui').dataset.mode === 'foot', null, { timeout: 4000 });
    } finally {
      await context.close();
    }
    expect(errs.length === 0, `page errors without debug: ${errs.slice(0, 3).join(' ; ')}`);
    return 'no debug API; Begin, walk, pause/Resume (real pointer lock), pause → Map, M close; no errors';
  });
} catch (e) {
  console.log(`playtest aborted: ${e?.stack ?? e}`);
  results.push({ n: ++stepNo, name: 'aborted', ok: false, detail: String(e?.message ?? e), secs: 0 });
} finally {
  await browser.close();
  await server.close();
}

const failed = results.filter((r) => !r.ok);
console.log('');
console.log(`${results.length - failed.length}/${results.length} steps passed; ${pageErrors.length} page error(s).`);
for (const e of pageErrors.slice(0, 10)) console.log(`  ${e}`);
if (failed.length || pageErrors.length) process.exit(1);
