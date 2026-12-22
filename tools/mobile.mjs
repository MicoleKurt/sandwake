/**
 * The touch test: a scripted play-through on an emulated phone or tablet, with real touches
 * (docs/specs/mobile.md section 8). Starts its own Vite dev server on a free port, opens the
 * game with `?debug=1` in the locally installed Chrome (or Edge) as a touch device, and plays
 * with fingers sent through the browser's protocol (`Input.dispatchTouchEvent`), two at once
 * where a player would use two. No key and no mouse is ever used.
 *
 * Where to press is asked from the page (`ctx.debug.touch.layout()`, `getBoundingClientRect()`),
 * never written here as numbers. The debug API only shortens travel (teleport) and, when a part
 * is run alone, gets the game to where that part starts; every such help is named in the step's
 * line, so a PASS says what the fingers did and what they did not.
 *
 *   npm run mobile                             the phone (iphone), every step
 *   npm run mobile -- --device android         iphone, android, tablet, or all
 *   npm run mobile -- --step ride,dismount     only those steps (the start always runs)
 *   npm run mobile -- --headed                 watch it in a window
 *   SHOTS_GPU=low npm run mobile               on the integrated GPU
 *
 * Each step prints PASS or FAIL and saves shots/mobile/<device>/NN-name.png. Exits non-zero on
 * any FAIL or on any page error (exception, console error, failed request). What this can and
 * cannot prove about a real phone: docs/notes/device-touch.md.
 */
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { AI, DISMOUNT_OUT } from '../src/worm/wormSim.js';
import { LOOK } from '../src/touch/stick.js';
import { createPlayClock } from './play-clock.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Camera radians per mouse pixel at sensitivity 1 (player/camera.js SENSITIVITY). */
const LOOK_RAD_PER_PX = 0.0022;
/** Smallest side of a control a thumb can hit, CSS px. */
const MIN_TARGET = 44;

const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
};
/** `safe` is the `?safe=` flag: top, right, bottom, left insets (the notch, the home bar). */
const DEVICES = {
  iphone: { w: 844, h: 390, dpr: 3, ua: UA.iphone, safe: '0,47,21,47', screen: 'phone' },
  android: { w: 800, h: 360, dpr: 3, ua: UA.android, safe: '', screen: 'phone' },
  tablet: { w: 1180, h: 820, dpr: 2, ua: UA.ipad, safe: '0,0,20,0', screen: 'tablet' },
};

// ---- Command line ------------------------------------------------------------------------

/** `--name value` or `--name=value`. */
function option(name) {
  const a = process.argv;
  const eq = a.find((s) => s.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  const i = a.indexOf(`--${name}`);
  return i >= 0 && a[i + 1] && !a[i + 1].startsWith('--') ? a[i + 1] : '';
}
const headed = process.argv.includes('--headed');
const deviceArg = option('device') || 'iphone';
const deviceNames = deviceArg === 'all' ? Object.keys(DEVICES) : deviceArg.split(',');
for (const d of deviceNames) {
  if (!DEVICES[d]) {
    console.error(`Unknown device "${d}". Use ${Object.keys(DEVICES).join(', ')} or all.`);
    process.exit(2);
  }
}
const STEPS = ['title', 'begin', 'words', 'walk', 'walk-look', 'jump', 'stomp', 'hook', 'ride', 'dismount', 'chart', 'pause', 'beacon', 'turn', 'reload', 'words-all'];
const ALWAYS = new Set(['title', 'begin']);
const only = new Set((option('step') || option('steps')).split(',').filter(Boolean));
for (const s of only) {
  if (!STEPS.includes(s)) {
    console.error(`Unknown step "${s}". Steps: ${STEPS.join(', ')}.`);
    process.exit(2);
  }
}

// ---- Small helpers -----------------------------------------------------------------------

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
class StepFail extends Error {}
function expect(cond, msg) {
  if (!cond) throw new StepFail(msg);
}

async function launchBrowser() {
  const args = ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio'];
  // Without it Chrome takes the integrated chip of a laptop with two; SHOTS_GPU=low keeps that.
  if (process.env.SHOTS_GPU !== 'low') args.push('--force_high_performance_gpu');
  for (const channel of ['chrome', 'msedge']) {
    try {
      return await chromium.launch({ channel, headless: !headed, args });
    } catch {
      /* try the next installed browser */
    }
  }
  throw new Error('Neither Chrome nor Edge could be launched for the touch test.');
}

/**
 * Words that name a key or a mouse, looked for in every text the player can see. Runs in the
 * page (installed as `window.__words`): samples the interface every 0.6 s and keeps each
 * offending text once, with the element it is in and the game mode.
 */
function installWordWatch() {
  if (/** @type {any} */ (window).__words) return;
  const W = (/** @type {any} */ (window).__words = { bad: [], seen: new Set(), scan: null });
  const NAMES = /\b(mouse|clicks?|clicking|wheel|keyboard|keys?|press(?:es|ed|ing)?|esc|escape|wasd|shift|ctrl)\b/i;
  // "Hold F", "[E]", "Hold A or D", "W A S D": single letters used as keys.
  const LETTERS = /\b(?:hold|tap|push|use|with)\s+(?:[A-Z]|space|enter)\b(?!['’])|\[[A-Z]\]|\b[A-Z] or [A-Z]\b|\bW\s?A\s?S\s?D\b/;
  const shown = (el) => {
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight;
  };
  W.scan = () => {
    const now = [];
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const text = (n.nodeValue || '').replace(/\s+/g, ' ').trim();
      const el = n.parentElement;
      if (!text || !el || el.closest('#sandwake-debug, script, style, noscript, title')) continue;
      const cap = el.closest('kbd');
      if (!cap && !NAMES.test(text) && !LETTERS.test(text)) continue;
      if (!shown(el)) continue;
      const box = el.closest('[id]');
      now.push({ text: cap ? `key cap "${text}"` : text.slice(0, 120), where: box ? `#${box.id}` : el.tagName.toLowerCase(), mode: /** @type {any} */ (window).__sandwake?.state.mode ?? 'loading' });
    }
    for (const b of now) {
      const k = `${b.where}|${b.text}`;
      if (!W.seen.has(k)) {
        W.seen.add(k);
        W.bad.push(b);
      }
    }
    return now;
  };
  setInterval(W.scan, 600);
}

// ---- One device ----------------------------------------------------------------------------

/**
 * @param {import('playwright-core').Browser} browser
 * @param {number} port
 * @param {string} deviceName
 */
async function runDevice(browser, port, deviceName) {
  const D = DEVICES[deviceName];
  const outDir = path.join(root, 'shots', 'mobile', deviceName);
  await mkdir(outDir, { recursive: true });
  const started = Date.now();
  console.log(`\n${deviceName}: ${D.w} x ${D.h}, ratio ${D.dpr}, ${D.screen}`);

  /** Page errors in order of arrival. */
  const pageErrors = [];
  /** @type {Array<{ n: number, name: string, ok: boolean, detail: string, secs: number }>} */
  const results = [];
  const context = await browser.newContext({ viewport: { width: D.w, height: D.h }, screen: { width: D.w, height: D.h }, deviceScaleFactor: D.dpr, isMobile: true, hasTouch: true, userAgent: D.ua });
  const page = await context.newPage();
  page.setDefaultTimeout(180000);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  page.on('console', (m) => {
    const text = m.text();
    if (text.startsWith('Failed to load resource')) return; // reported by URL below
    if (m.type() === 'error') pageErrors.push(`console: ${text}`);
  });
  page.on('response', (r) => {
    if (r.status() < 400) return;
    const u = r.url();
    if (u.endsWith('/favicon.ico') || u.includes('/music/')) return;
    pageErrors.push(`HTTP ${r.status()} ${u}`);
  });
  page.on('pageerror', (e) => pageErrors.push(`exception: ${e.message}`));

  // ---- The clock (tools/play-clock.mjs): slow frames do not use up a limit --------------------
  const playClock = createPlayClock(() => performance.now());
  const clock = playClock.read;
  let finished = false;
  (async () => {
    while (!finished) {
      await pause(500);
      playClock.sample(
        await page
          .evaluate(() => {
            const c = /** @type {any} */ (window).__sandwake;
            const playing = !!c && !['title', 'paused', 'map'].includes(c.state.mode) && !c.systems.menus.arrival.holding;
            return { g: /** @type {any} */ (window).__pt?.gameT ?? -1, w: performance.now() / 1000, playing };
          })
          .catch(() => null),
      );
    }
  })();

  /** Wait `ms` on that clock (short waits stay on the wall clock). */
  async function sleep(ms) {
    if (ms < 400) return pause(ms);
    const t0 = clock();
    while (clock() - t0 < ms) await pause(Math.min(100, ms));
  }

  /** Evaluate in the page with `ctx` as the first argument. */
  const ev = (fn, arg) => page.evaluate(`(${fn})(window.__sandwake, ${JSON.stringify(arg ?? null)})`);

  /** Wait until `fn(ctx, arg)` is truthy in the page; returns its value. */
  async function until(fn, arg, timeoutMs, what) {
    const t0 = clock();
    for (;;) {
      const v = await ev(fn, arg);
      if (v) return v;
      if (clock() - t0 > timeoutMs) throw new StepFail(`timed out after ${(timeoutMs / 1000).toFixed(0)} s waiting for ${what}`);
      await sleep(80);
    }
  }

  const gameNow = () => page.evaluate(() => /** @type {any} */ (window).__pt?.gameT ?? 0);
  const pageNow = () => page.evaluate(() => performance.now());
  /** Let `secs` of game time go by. */
  async function sleepGame(secs, maxMs = 30000) {
    const from = await gameNow();
    const t0 = clock();
    while ((await gameNow()) - from < secs && clock() - t0 < maxMs) await pause(40);
  }
  const eventsSince = (since, name) => ev((ctx, a) => window.__pt.events.filter((e) => e.t >= a.since && (!a.name || e.name === a.name)), { since, name });
  const waitEvent = (name, since, timeoutMs) => until((ctx, a) => window.__pt.events.find((e) => e.name === a.name && e.t >= a.since) || null, { name, since }, timeoutMs, `event ${name}`);

  /** Install the event recorder, the game clock and the word watch (again after a reload). */
  async function installRecorder() {
    await page.waitForFunction(() => !!(/** @type {any} */ (window).__sandwake), null, { timeout: 600000 });
    await ev((ctx) => {
      if (window.__pt) return;
      window.__pt = { events: [], gameT: 0 };
      const ride = ctx.systems.ride;
      const upd = ride.update;
      ride.update = (dt, el) => {
        window.__pt.gameT = el;
        return upd.call(ride, dt, el);
      };
      const emit = ctx.events.emit;
      ctx.events.emit = (name, payload) => {
        if (name !== 'beacon:wake:progress' && name !== 'player:step') {
          let p = null;
          try {
            p = payload == null ? null : JSON.parse(JSON.stringify(payload));
          } catch {
            p = '[unserialisable]';
          }
          window.__pt.events.push({ name, t: performance.now(), g: window.__pt.gameT, p });
        }
        return emit(name, payload);
      };
    });
    await page.evaluate(installWordWatch);
    await page.addStyleTag({ content: '#sandwake-debug{display:none!important}' });
  }

  const snap = () =>
    ev((ctx) => {
      const p = ctx.state.player;
      const w = ctx.state.worm;
      const o = ctx.state.objectives;
      return {
        mode: ctx.state.mode,
        x: p.position.x,
        z: p.position.z,
        speed: Math.hypot(p.velocity.x, p.velocity.z),
        onGround: p.onGround,
        surface: ctx.world.surfaceAt(p.position.x, p.position.z),
        yaw: ctx.systems.camera.yaw,
        locked: ctx.input.locked,
        input: ctx.input.mode,
        worm: { present: w.present, phase: w.phase, x: w.position.x, z: w.position.z, heading: w.heading, speed: w.speed, vigor: w.vigor, saddle: w.saddle.toArray(), saddleDist: p.position.distanceTo(w.saddle) },
        lit: o.beacons.filter((b) => b.lit).map((b) => b.id),
      };
    });

  // ---- Fingers ----------------------------------------------------------------------------------
  // In this protocol touchStart and touchMove carry every finger that is down, and touchEnd
  // carries the fingers that lift (an empty list lifts all of them).

  /** Fingers down now: id -> position. @type {Map<number, { x: number, y: number }>} */
  const fingers = new Map();
  const point = (id, p) => ({ id, x: p.x, y: p.y, radiusX: 12, radiusY: 12, force: 1 });
  const send = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  const allFingers = () => [...fingers].map(([id, p]) => point(id, p));

  async function down(id, x, y) {
    fingers.set(id, { x, y });
    await send('touchStart', allFingers());
  }
  /** Move one or more fingers in one event. @param {Record<number, [number, number]>} to */
  async function moveTo(to) {
    for (const id in to) fingers.set(Number(id), { x: to[id][0], y: to[id][1] });
    await send('touchMove', allFingers());
  }
  async function up(id) {
    const p = fingers.get(id);
    if (!p) return;
    fingers.delete(id);
    await send('touchEnd', [point(id, p)]);
  }
  /** Lift everything (a step that failed must not leave a finger down for the next). */
  async function liftAll() {
    if (!fingers.size) return;
    fingers.clear();
    await send('touchEnd', []).catch(() => {});
  }
  /** A tap; `id` lets it happen while other fingers are down. */
  async function tap(x, y, id = 5, ms = 90) {
    await down(id, x, y);
    await pause(ms);
    await up(id);
  }
  /** Drag finger `id` from a to b in `steps` moves over about `ms`. */
  async function drag(a, b, ms = 300, id = 2, steps = 12) {
    await down(id, a[0], a[1]);
    for (let i = 1; i <= steps; i++) {
      await pause(ms / steps);
      await moveTo({ [id]: [a[0] + ((b[0] - a[0]) * i) / steps, a[1] + ((b[1] - a[1]) * i) / steps] });
    }
    await pause(40);
    await up(id);
  }

  const STICK = 1;
  const LOOKER = 2;
  const layout = () => ev((ctx) => ctx.debug.touch.layout());
  const touchState = () => ev((ctx) => ctx.debug.touch.state());

  /** Put the stick thumb down (or move it) to `x` right, `y` forward, in throw radii. */
  async function stick(x, y) {
    const L = await layout();
    const { rest, r } = L.stick;
    if (!fingers.has(STICK)) {
      expect(L.stick.visible, 'the move stick is not on screen');
      await down(STICK, rest.x, rest.y);
      await pause(30);
    }
    const o = (await layout()).stick; // the origin floats to where the thumb landed
    // Two moves: the browser swallows the first few px of a new touch.
    await moveTo({ [STICK]: [o.x + (x * r) / 2, o.y - (y * r) / 2] });
    await moveTo({ [STICK]: [o.x + x * r, o.y - y * r] });
  }
  const stickOff = () => up(STICK);

  /** A button by any of its ids (the call button was Horn before it was Stomp). */
  async function button(...ids) {
    const L = await layout();
    for (const id of ids) if (L.buttons[id]?.visible) return { id, ...L.buttons[id] };
    return null;
  }
  async function needButton(...ids) {
    const b = await button(...ids);
    const L = b ? null : await layout();
    expect(b, `no ${ids.join(' or ')} button on screen (there are: ${Object.entries(L?.buttons ?? {}).filter(([, v]) => v.visible).map(([k]) => k).join(', ') || 'none'})`);
    return b;
  }

  /** The middle of a visible element, by selector and optional text; checks nothing covers it. */
  async function middle(selector, text = '') {
    const r = await page.evaluate(
      (a) => {
        const el = [...document.querySelectorAll(a.selector)].find((e) => e.checkVisibility({ visibilityProperty: true }) && (!a.text || (e.textContent || '').trim().startsWith(a.text)));
        if (!el) return null;
        el.scrollIntoView({ block: 'nearest' });
        const b = el.getBoundingClientRect();
        const x = b.left + b.width / 2;
        const y = b.top + b.height / 2;
        const top = document.elementFromPoint(x, y);
        return { x, y, w: b.width, h: b.height, clear: !!top && (el.contains(top) || top.contains(el)), cover: top ? `${top.tagName.toLowerCase()}#${top.id}.${top.className}` : 'nothing (off screen)' };
      },
      { selector, text },
    );
    expect(r, `${selector}${text ? ` "${text}"` : ''} is not on screen`);
    expect(r.clear, `${text || selector} is covered by ${r.cover}`);
    return r;
  }
  /** Tap a menu button like a finger does. */
  async function tapMenu(selector, text = '') {
    const m = await middle(selector, text);
    await tap(m.x, m.y);
    return m;
  }

  /** Turn the foot camera by dragging on the look side until forward points at (x, z). */
  async function faceToward(x, z) {
    for (let i = 0; i < 12; i++) {
      const s = await snap();
      const d = wrap(s.yaw - Math.atan2(-(x - s.x), -(z - s.z)));
      if (Math.abs(d) < 0.07) return;
      const L = await layout();
      // A slow drag has gain LOOK.H; the slop at its start is lost.
      const want = d / (LOOK_RAD_PER_PX * LOOK.H * (D.screen === 'tablet' ? 0.85 : 1));
      const len = Math.sign(want) * Math.min(Math.abs(want) + LOOK.SLOP, L.lookZone.w * 0.45);
      const y = L.lookPoint.y;
      const x0 = L.lookZone.x + L.lookZone.w * 0.45 - len / 2;
      await drag([x0, y], [x0 + len, y], Math.max(140, Math.abs(len) * 2.2), LOOKER, Math.max(6, Math.round(Math.abs(len) / 12)));
      await sleepGame(0.12);
    }
  }

  // ---- Travel and state help (debug API) -------------------------------------------------------------
  /** What the debug API did for the step that runs, for its line. @type {string[]} */
  let helped = [];

  const terrainSettled = () =>
    until(
      (ctx) => {
        const t = ctx.systems.world.terrain;
        return (t.stats?.pending ?? 0) === 0 && t.stats?.ready !== false;
      },
      null,
      60000,
      'the ground to be built',
    );
  async function teleport(x, z, why) {
    await ev((ctx, a) => ctx.debug.teleport(a.x, a.z), { x, z });
    helped.push(why);
    await pause(250);
    await terrainSettled();
    await sleepGame(0.3);
  }
  /** Sand near (x, z) at least `minRock` from rock. */
  const findOpenSand = (x, z, minRock) =>
    ev(
      (ctx, a) => {
        const w = ctx.world;
        for (let r = 0; r <= 3000; r += 60) {
          const n = Math.max(1, Math.round((2 * Math.PI * r) / 60));
          for (let i = 0; i < n; i++) {
            const ang = (i / n) * Math.PI * 2;
            const px = a.x + Math.sin(ang) * r;
            const pz = a.z + Math.cos(ang) * r;
            if (w.surfaceAt(px, pz) === 'sand' && w.rockDistance(px, pz) >= a.minRock) return { x: px, z: pz };
          }
        }
        return null;
      },
      { x, z, minRock },
    );
  /** The loading screen fades out over the title; a picture taken before that shows both. */
  const loadingGone = () => until(() => !document.getElementById('boot')?.checkVisibility({ opacityProperty: true, visibilityProperty: true }), null, 15000, 'the loading screen to fade out');
  const coverLifted = () => until((ctx) => !ctx.systems.menus.arrival.active, null, 60000, 'the black cover to lift');

  /** On foot and playing, with taps where the interface offers one. */
  async function ensureFoot() {
    let s = await snap();
    if (s.mode === 'map') {
      const c = (await layout()).chart.close;
      await tap(c.x, c.y);
      await until((ctx) => ctx.state.mode !== 'map', null, 3000, 'Close to shut the chart');
    } else if (s.mode === 'paused') {
      await tapMenu('#pause .side nav button', 'Resume');
      await until((ctx) => ctx.state.mode !== 'paused', null, 4000, 'Resume to leave the pause');
    }
    s = await snap();
    if (s.mode === 'mounting') await until((ctx) => ctx.state.mode === 'riding', null, 15000, 'the mount to end');
    if ((await snap()).mode === 'riding') await getOff();
    expect((await snap()).mode === 'foot', `mode ${(await snap()).mode}, wanted foot`);
  }
  async function ensureOpenSand() {
    await ensureFoot();
    const s = await snap();
    const ok = await ev((ctx, a) => ctx.world.surfaceAt(a.x, a.z) === 'sand' && ctx.world.rockDistance(a.x, a.z) >= 150, s);
    if (ok) return;
    const p = await findOpenSand(s.x, s.z, 200);
    expect(p, 'no open sand found');
    await teleport(p.x, p.z, 'teleport to open sand');
  }
  async function ensureRiding() {
    const s = await snap();
    if (s.mode === 'riding') return;
    await ensureOpenSand();
    await ev((ctx) => ctx.debug.mount());
    helped.push('mounted by the debug API');
    await until((ctx) => ctx.state.mode === 'riding', null, 8000, 'mode riding');
    await sleepGame(1);
  }

  /** Pull the stick back until slow, then tap the use button while the thumb holds a side. */
  async function getOff(side = 0) {
    await stick(0, -1);
    await until((ctx) => ctx.state.worm.speed < 11, null, 20000, 'the Waker to slow below 11 m/s with the stick pulled back');
    await stickOff();
    await until((ctx) => {
      const u = ctx.debug.touch.layout().buttons.use;
      return u.visible && !u.dim;
    }, null, 6000, 'the use button to light up for Dismount');
    const b = await needButton('use');
    const since = await pageNow();
    if (side) {
      await stick(side, 0);
      await pause(120);
    }
    await tap(b.x, b.y);
    await waitEvent('ride:dismount', since, 2500);
    await sleepGame(0.5);
    await stickOff();
    await until((ctx) => ctx.state.mode === 'foot', null, 8000, 'mode foot after Dismount');
    return { label: b.label, since };
  }

  /** The controls on screen: big enough, inside the safe area, not on top of each other. */
  async function checkControls(what) {
    const L = await layout();
    const on = Object.entries(L.buttons).filter(([, b]) => b.visible).map(([id, b]) => ({ id, ...b }));
    const bad = [];
    for (const b of on) {
      if (b.r * 2 < MIN_TARGET - 0.5) bad.push(`${b.id} is ${(b.r * 2).toFixed(0)} px`);
      if (b.x - b.r < L.box.x0 - 0.5 || b.x + b.r > L.box.x1 + 0.5 || b.y - b.r < L.box.y0 - 0.5 || b.y + b.r > L.box.y1 + 0.5) bad.push(`${b.id} leaves the safe area`);
      for (const c of on) if (c.id > b.id && Math.hypot(b.x - c.x, b.y - c.y) < b.r + c.r) bad.push(`${b.id} and ${c.id} overlap`);
      if (L.map.visible && b.x + b.r > L.map.x && b.x - b.r < L.map.x + L.map.w && b.y + b.r > L.map.y && b.y - b.r < L.map.y + L.map.h) bad.push(`${b.id} covers the small map`);
    }
    expect(!bad.length, `controls ${what}: ${bad.join('; ')}`);
    return on.map((b) => b.id);
  }

  // ---- Steps ---------------------------------------------------------------------------------------
  let stepNo = 0;
  const shotName = (name) => path.join(outDir, `${String(stepNo).padStart(2, '0')}-${name}.png`);
  const shoot = (name) => page.screenshot({ path: shotName(name), scale: 'css' });

  async function step(name, fn) {
    stepNo++;
    if (only.size && !only.has(name) && !ALWAYS.has(name)) return;
    const errBefore = pageErrors.length;
    const t0 = Date.now();
    helped = [];
    let ok = true;
    let detail = '';
    try {
      detail = (await fn()) ?? '';
    } catch (e) {
      ok = false;
      detail = e instanceof StepFail ? e.message : `${e?.stack ?? e}`;
    }
    // Captured with the fingers as they are, then lifted.
    try {
      await shoot(name);
    } catch (e) {
      ok = false;
      detail += ` | capture failed: ${e.message}`;
    }
    await liftAll();
    const errs = pageErrors.slice(errBefore);
    if (errs.length) {
      ok = false;
      detail = `${detail}${detail ? ' | ' : ''}page errors: ${errs.slice(0, 3).join(' ; ')}${errs.length > 3 ? ` (+${errs.length - 3})` : ''}`;
    }
    if (helped.length) detail += ` [debug help: ${[...new Set(helped)].join(', ')}]`;
    const secs = (Date.now() - t0) / 1000;
    results.push({ n: stepNo, name, ok, detail, secs });
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${String(stepNo).padStart(2, '0')} ${name.padEnd(10)} ${secs.toFixed(1).padStart(5)} s  ${detail}`);
    if (!ok && ALWAYS.has(name)) throw new Error(`the start failed at "${name}"`);
  }

  try {
    await page.goto(`http://127.0.0.1:${port}/?debug=1${D.safe ? `&safe=${D.safe}` : ''}`, { waitUntil: 'load', timeout: 600000 });
    await installRecorder();
    await page.waitForSelector('#title.ready', { timeout: 180000 });
    const firstLoad = ((Date.now() - started) / 1000).toFixed(0);

    await step('title', async () => {
      await page.waitForSelector('#title.ready', { timeout: 180000 });
      await loadingGone();
      await sleep(500);
      const t = await page.evaluate(() => {
        const root = document.documentElement;
        const buttons = [...document.querySelectorAll('#title button')].filter((b) => b.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
        return {
          mobile: root.hasAttribute('data-mobile'),
          device: root.getAttribute('data-device'),
          orient: root.getAttribute('data-orient'),
          wide: root.scrollWidth > innerWidth + 1,
          view: [innerWidth, innerHeight],
          buttons: buttons.map((b) => {
            const r = b.getBoundingClientRect();
            return { text: (b.textContent || '').trim(), l: r.left, t: r.top, r: r.right, b: r.bottom };
          }),
        };
      });
      expect(t.mobile && t.device === D.screen, `the game took this for ${t.device ?? 'a PC'} (data-mobile ${t.mobile}), expected ${D.screen}`);
      expect(t.orient === 'landscape', `data-orient is ${t.orient}`);
      expect(!t.wide, 'the page scrolls sideways');
      const small = t.buttons.filter((b) => b.b - b.t < MIN_TARGET - 0.5);
      expect(!small.length, `title buttons under ${MIN_TARGET} px high: ${small.map((b) => `${b.text} ${(b.b - b.t).toFixed(0)}`).join(', ')}`);
      const out = t.buttons.filter((b) => b.l < 0 || b.t < 0 || b.r > t.view[0] || b.b > t.view[1]);
      expect(!out.length, `title buttons off screen: ${out.map((b) => b.text).join(', ')}`);
      return `known as a ${t.device}; buttons ${t.buttons.map((b) => b.text).join(', ')} (loaded in ${firstLoad} s)`;
    });

    await step('begin', async () => {
      await tapMenu('#title [data-act=begin]');
      await until((ctx) => ctx.state.mode === 'foot', null, 10000, 'mode foot after a tap on Begin');
      await coverLifted();
      await until((ctx) => ctx.debug.touch.layout().visible, null, 8000, 'the touch controls');
      await sleep(800);
      const s = await snap();
      expect(s.input === 'touch', `input mode is ${s.input}`);
      expect(s.locked, 'input is not live after Begin');
      const p = await page.evaluate(() => ({ lock: !!document.pointerLockElement, audio: /** @type {any} */ (window).__sandwake.systems.audio?.ac?.state ?? 'none' }));
      expect(!p.lock, 'the pointer was locked on a touch device');
      expect(p.audio === 'running', `sound is ${p.audio} after the tap`);
      const on = await checkControls('on foot');
      const L = await layout();
      expect(L.stick.visible, 'the move stick is not on screen');
      for (const id of ['jump', 'pause']) expect(on.includes(id), `no ${id} button`);
      expect(on.includes('horn') || on.includes('stomp'), 'no Stomp button');
      expect(L.map.visible, 'the small map cannot be tapped');
      return `playing by touch, sound running, stick, ${on.join(', ')} and the small map on screen`;
    });

    await step('words', async () => {
      // On screen now; what the rest of the run shows is collected and judged in words-all.
      await until(() => document.getElementById('hud-prompt')?.classList.contains('on'), null, 10000, 'the first hint');
      await sleep(600);
      const bad = await page.evaluate(() => (/** @type {any} */ (window).__words.scan(), /** @type {any} */ (window).__words.bad));
      expect(!bad.length, `key or mouse words: ${bad.map((b) => `"${b.text}" in ${b.where} (${b.mode})`).join('; ')}`);
      const text = await page.evaluate(() => document.querySelector('#hud-prompt .ptext')?.textContent ?? '');
      return `title and first hint clean ("${text}")`;
    });

    await step('walk', async () => {
      await ensureOpenSand();
      const a = await snap();
      await stick(0, 1);
      const speeds = [];
      for (let i = 0; i < 8; i++) {
        await sleepGame(0.25);
        speeds.push((await snap()).speed);
      }
      await shoot('walk-held');
      const b = await snap();
      const fast = Math.max(...speeds);
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const along = -(dx * Math.sin(a.yaw) + dz * Math.cos(a.yaw));
      expect(along > 4, `stick forward for 2 s moved the Caller ${along.toFixed(1)} m ahead (${Math.hypot(dx, dz).toFixed(1)} m in all)`);
      // A light push walks slower.
      await stick(0, 0.4);
      await sleepGame(1.2);
      const slow = (await snap()).speed;
      expect(slow > 0.2 && slow < fast * 0.85, `a light push gives ${slow.toFixed(1)} m/s against ${fast.toFixed(1)} m/s for a full one`);
      // Past the ring: sprint.
      await stick(0, 1.7);
      await sleepGame(1.2);
      const run = await snap();
      const st = await touchState();
      expect(st.stick.sprint, 'the stick past its ring does not sprint');
      expect(run.speed > fast * 1.1, `sprint gives ${run.speed.toFixed(1)} m/s against ${fast.toFixed(1)}`);
      await stickOff();
      await sleepGame(1);
      const still = (await snap()).speed;
      expect(still < 0.5, `still moving at ${still.toFixed(1)} m/s after the thumb lifted`);
      return `${along.toFixed(1)} m ahead; ${slow.toFixed(1)} m/s light, ${fast.toFixed(1)} full, ${run.speed.toFixed(1)} sprint; stops when let go`;
    });

    await step('walk-look', async () => {
      await ensureOpenSand();
      const a = await snap();
      await stick(0, 1);
      await sleepGame(0.5);
      const m = await snap();
      const L = await layout();
      const len = Math.min(200, L.lookZone.w * 0.4);
      const x0 = L.lookPoint.x;
      await down(LOOKER, x0, L.lookPoint.y);
      for (let i = 1; i <= 16; i++) {
        await pause(45);
        await moveTo({ [LOOKER]: [x0 + (len * i) / 16, L.lookPoint.y] });
      }
      await sleepGame(0.2);
      const both = await touchState();
      await shoot('walk-look-held');
      await up(LOOKER);
      await sleepGame(0.3);
      const b = await snap();
      const turned = wrap(m.yaw - b.yaw);
      const base = len * LOOK.H * (D.screen === 'tablet' ? 0.85 : 1) * LOOK_RAD_PER_PX;
      expect(both.pointers >= 2, `the game held ${both.pointers} finger(s) while two were down`);
      expect(turned > base * 0.6 && turned < base * (1 + LOOK.ACCEL) * 1.15, `a ${len.toFixed(0)} px drag to the right turned the view ${turned.toFixed(2)} rad (expected ${base.toFixed(2)} to ${(base * (1 + LOOK.ACCEL)).toFixed(2)})`);
      expect(b.speed > 1, `the walk stopped while looking (${b.speed.toFixed(1)} m/s)`);
      const after = await touchState();
      expect(after.pointers === 1, `lifting the look finger left ${after.pointers} finger(s), expected the stick's`);
      return `turned ${turned.toFixed(2)} rad for ${len.toFixed(0)} px while walking ${Math.hypot(b.x - a.x, b.z - a.z).toFixed(1)} m; the walk goes on`;
    });

    await step('jump', async () => {
      await ensureOpenSand();
      const since = await pageNow();
      const b = await needButton('jump');
      await tap(b.x, b.y);
      await waitEvent('player:jump', since, 2000);
      await sleepGame(0.2);
      await shoot('jump-air');
      await until((ctx) => ctx.state.player.onGround, null, 5000, 'the landing');
      const n = (await eventsSince(since, 'player:jump')).length;
      expect(n === 1, `one tap jumped ${n} times`);
      return 'one tap, one jump, landed';
    });

    await step('stomp', async () => {
      await ensureOpenSand();
      await sleepGame(0.6); // standing still: a moving Caller cancels the call
      const b = await needButton('stomp', 'horn');
      const since = await pageNow();
      const g0 = await gameNow();
      await down(3, b.x, b.y);
      await sleepGame(1);
      await shoot('stomp-held');
      await until((ctx, a) => window.__pt.events.some((e) => e.name === 'horn:sound' && e.t >= a), since, 6000, 'the call after three stomps (button held)').catch(async (err) => {
        const l = (await eventsSince(since)).filter((e) => /^(horn|call):/.test(e.name)).map((e) => `${e.name} ${(e.g - g0).toFixed(1)}`);
        throw new StepFail(`${err.message} (saw: ${l.join(', ') || 'nothing'})`);
      });
      await up(3);
      const sound = (await eventsSince(since, 'horn:sound'))[0];
      expect(sound.p?.ok, `the ground refused the call: ${JSON.stringify(sound.p)}`);
      const stomps = (await eventsSince(since, 'call:stomp')).length;
      expect(stomps === 3, `${stomps} stomps, expected 3`);
      const sum = await waitEvent('worm:summoned', since, 3000);
      await waitEvent('worm:arrive', since, ((sum.p?.eta ?? 30) + 25) * 1000);
      const s = await snap();
      const d = Math.hypot(s.worm.x - s.x, s.worm.z - s.z);
      expect(d < AI.ARRIVE + 40, `the Waker "arrived" ${d.toFixed(0)} m away`);
      await faceToward(s.worm.x, s.worm.z);
      return `button "${b.label}" held: 3 stomps, a Waker came in ${((await gameNow()) - g0).toFixed(0)} game s`;
    });

    await step('hook', async () => {
      await ensureFoot();
      let s = await snap();
      if (!s.worm.present) {
        await ensureOpenSand();
        await ev((ctx) => ctx.debug.summon());
        helped.push('Waker summoned near by');
      }
      const useUp = (ms) =>
        until((ctx) => {
          const u = ctx.debug.touch.layout().buttons.use;
          return u.visible ? u : null;
        }, null, ms, 'the use button near the saddle');
      // It passes 45 m beside the Caller, within reach. Missed: go and stand beside the saddle.
      let u = await useUp(14000).catch(() => null);
      for (let i = 0; !u && i < 4; i++) {
        s = await snap();
        expect(s.worm.present, 'the Waker left before the hooks were thrown');
        const p = await ev((ctx, out) => {
          const w = ctx.state.worm;
          const f = w.saddleFwd;
          const l = Math.hypot(f.x, f.z) || 1;
          const pl = ctx.state.player.position;
          const side = (pl.x - w.saddle.x) * f.z - (pl.z - w.saddle.z) * f.x >= 0 ? 1 : -1;
          // A little ahead of the saddle: it comes by while the ground loads.
          return { x: w.saddle.x + ((f.z * side) / l) * (out + 8) + (f.x / l) * w.speed, z: w.saddle.z - ((f.x * side) / l) * (out + 8) + (f.z / l) * w.speed };
        }, DISMOUNT_OUT);
        await teleport(p.x, p.z, 'teleport beside the saddle');
        u = await useUp(5000).catch(() => null);
      }
      s = await snap();
      expect(u, `the use button never came up (Waker ${s.worm.phase} at ${s.worm.speed.toFixed(1)} m/s, saddle ${s.worm.saddleDist.toFixed(0)} m away)`);
      await shoot('hook-button');
      const since = await pageNow();
      await tap(u.x, u.y);
      await waitEvent('ride:mount:start', since, 2500);
      await waitEvent('ride:mount:done', since, 20000);
      s = await snap();
      expect(s.mode === 'riding', `mode ${s.mode} after the mount`);
      await sleepGame(0.4);
      const on = await checkControls('while riding');
      expect(on.includes('surge') && !on.includes('jump'), `riding buttons: ${on.join(', ')}`);
      return `tap on "${u.label}" threw the hooks; riding with ${on.join(', ')}`;
    });

    await step('ride', async () => {
      await ensureRiding();
      const a = await snap();
      await stick(0, 1);
      await sleepGame(4);
      const b = await snap();
      expect(b.worm.speed > a.worm.speed + 4 || b.worm.speed > 24, `stick forward for 4 s: ${a.worm.speed.toFixed(1)} to ${b.worm.speed.toFixed(1)} m/s`);
      // Near rock the Waker steers itself away and overrules the rider, so each try turns first to
      // the side with more open sand, and a try that rock spoils is made again further on. What
      // the thumb sends must reach the game every time.
      /** Stick x, game x, turn rate, rock distance every half second, told when a turn fails. */
      const steerLog = [];
      const turn = async (side) => {
        const h0 = (await snap()).worm.heading;
        await stick(side, 0.35);
        const log = [];
        for (let i = 0; i < 6; i++) {
          await sleepGame(0.5);
          log.push(await ev((ctx) => [ctx.debug.touch.state().stick.x, ctx.input.move.x, ctx.state.worm.yawRate ?? 0, ctx.world.rockDistance(ctx.state.worm.position.x, ctx.state.worm.position.z)]));
        }
        steerLog.push(`${side < 0 ? 'left' : 'right'} ${log.map((q) => `${q[1].toFixed(2)}/${q[2].toFixed(2)}/${q[3].toFixed(0)}`).join(' ')}`);
        expect(log.every((q) => q[1] * side > 0.6), `the stick held to the side did not reach the game (move/rate/rock: ${steerLog.at(-1)})`);
        return wrap((await snap()).worm.heading - h0);
      };
      let d1 = 0;
      let d2 = 0;
      let tries = 0;
      for (let good = false; !good && tries < 3; tries++) {
        if (tries) {
          await stick(0, 1);
          await sleepGame(3);
        }
        const room = await ev((ctx) => {
          const w = ctx.state.worm;
          const h = w.heading;
          const at = (k) => ctx.world.rockDistance(w.position.x + Math.cos(h) * k + Math.sin(h) * 150, w.position.z - Math.sin(h) * k + Math.cos(h) * 150);
          return { left: at(300), right: at(-300) }; // steering left raises the heading
        });
        const first = room.left >= room.right ? -1 : 1;
        d1 = await turn(first);
        d2 = await turn(-first);
        good = Math.sign(d1) === -first && Math.abs(d1) > 0.12 && Math.sign(d2) === first && Math.abs(d2) > 0.08;
        if (!good && tries === 2) expect(false, `the Waker did not follow the stick in 3 tries: ${d1.toFixed(2)} then ${d2.toFixed(2)} rad, left is + (move/rate/rock: ${steerLog.join(' | ')})`);
      }
      await shoot('ride-steer');
      // Surge with the other thumb while the stick stays forward.
      await stick(0, 1);
      const v0 = (await snap()).worm.speed;
      const sb = await needButton('surge');
      const since = await pageNow();
      await down(4, sb.x, sb.y);
      await waitEvent('worm:surge:start', since, 3000);
      await sleepGame(2);
      const st = await touchState();
      const v1 = (await snap()).worm.speed;
      await shoot('ride-surge');
      await up(4);
      expect(st.pointers >= 2, `the game held ${st.pointers} finger(s) with stick and Surge down`);
      expect(v1 > v0 + 1, `Surge: ${v0.toFixed(1)} to ${v1.toFixed(1)} m/s`);
      await waitEvent('worm:surge:end', since, 4000);
      await stickOff();
      return `speed ${a.worm.speed.toFixed(0)} to ${b.worm.speed.toFixed(0)} m/s; steer ${d1.toFixed(2)} then ${d2.toFixed(2)} rad${tries > 1 ? ` (try ${tries}; before: ${steerLog.slice(0, -2).join(' | ')})` : ''}; Surge ${v0.toFixed(0)} to ${v1.toFixed(0)} m/s with two thumbs`;
    });

    await step('dismount', async () => {
      await ensureRiding();
      const got = await getOff(1);
      const side = await ev((ctx) => ctx.state.ride?.dismount?.side ?? 0);
      const blocked = (await eventsSince(got.since, 'ui:toast')).some((e) => /side/i.test(e.p?.text ?? ''));
      await sleepGame(1);
      const s = await snap();
      expect(side === 1 || blocked, `held the stick to the right but got off on side ${side} with no word why`);
      expect(s.onGround, 'not standing on the ground');
      await stick(0, 1);
      await sleepGame(1);
      const v = (await snap()).speed;
      await stickOff();
      expect(v > 0.5, 'cannot walk after getting off');
      return `slowed with the stick, tap on "${got.label}", off on ${side === 1 ? 'his right as asked' : 'the free side'}, walking again`;
    });

    await step('chart', async () => {
      await ensureFoot();
      const L = await layout();
      expect(L.map.visible, 'the small map cannot be tapped');
      await tap(L.map.x + L.map.w / 2, L.map.y + L.map.h / 2);
      await until((ctx) => ctx.state.mode === 'map' && ctx.debug.touch.layout().chart.open, null, 5000, 'the chart after a tap on the small map');
      await sleep(1200);
      const sheet = () => ev((ctx) => ctx.debug.map.sheetRect());
      const r0 = await sheet();
      const mx = r0.viewW / 2;
      const my = r0.viewH / 2;
      const fits = r0.w <= r0.viewW + 1 && r0.h <= r0.viewH + 1;
      await drag([mx + 60, my + 30], [mx - 60, my - 30], 350);
      await sleep(400);
      const r1 = await sheet();
      if (!fits) expect(Math.hypot(r1.x - r0.x, r1.y - r0.y) > 20, 'dragging did not move the chart');
      // Pinch out: two fingers apart, both moving.
      await down(1, mx - 45, my);
      await down(2, mx + 45, my);
      for (let i = 1; i <= 14; i++) {
        await pause(30);
        await moveTo({ 1: [mx - 45 - i * 6, my], 2: [mx + 45 + i * 6, my] });
      }
      await sleep(400);
      await shoot('chart-pinch');
      await up(1);
      await up(2);
      await sleep(300);
      const r2 = await sheet();
      expect(r2.w > r1.w * 1.3, `pinching out changed the chart from ${r1.w.toFixed(0)} to ${r2.w.toFixed(0)} px wide`);
      await drag([mx + 70, my + 30], [mx - 70, my - 30], 350);
      await sleep(400);
      const r3 = await sheet();
      const moved = Math.hypot(r3.x - r2.x, r3.y - r2.y);
      expect(moved > 40, `dragging 152 px moved the zoomed chart ${moved.toFixed(0)} px`);
      const zoom = await page.evaluate(() => window.visualViewport?.scale ?? 1);
      expect(Math.abs(zoom - 1) < 0.001, `the page itself zoomed to ${zoom}`);
      await shoot('chart-open');
      const c = (await layout()).chart.close;
      expect(Math.min(c.w, c.h) >= MIN_TARGET - 0.5, `the Close button is ${Math.min(c.w, c.h).toFixed(0)} px`);
      await tap(c.x, c.y);
      await until((ctx) => ctx.state.mode === 'foot' && ctx.input.locked, null, 4000, 'play after a tap on Close');
      return `opened from the small map; drag ${fits ? '(whole sheet in view, nothing to pan)' : 'pans'}, pinch ${(r2.w / r1.w).toFixed(1)} times larger, drag moved it ${moved.toFixed(0)} px, closed`;
    });

    await step('pause', async () => {
      await ensureFoot();
      const b = await needButton('pause');
      await tap(b.x, b.y);
      await until((ctx) => ctx.state.mode === 'paused' && !document.getElementById('pause').hidden, null, 4000, 'the pause menu after a tap on Pause');
      await sleep(700);
      const list = await page.evaluate(() =>
        [...document.querySelectorAll('#pause .side nav button')]
          .filter((e) => e.checkVisibility({ visibilityProperty: true }))
          .map((e) => ({ text: (e.textContent || '').trim(), h: e.getBoundingClientRect().height })),
      );
      const small = list.filter((e) => e.h < MIN_TARGET - 0.5);
      expect(!small.length, `pause buttons under ${MIN_TARGET} px: ${small.map((e) => `${e.text} ${e.h.toFixed(0)}`).join(', ')}`);
      await page.evaluate(() => /** @type {any} */ (window).__words.scan());
      await shoot('pause-menu');
      const held = (await touchState()).held;
      expect(!held.length, `still held in the pause: ${held.join(', ')}`);
      await tapMenu('#pause .side nav button', 'Resume');
      await until((ctx) => ctx.state.mode === 'foot' && ctx.input.locked, null, 4000, 'play after a tap on Resume');
      await until((ctx) => ctx.debug.touch.layout().visible, null, 3000, 'the controls after Resume');
      return `${list.map((e) => e.text).join(', ')}; Resume goes back to play`;
    });

    await step('beacon', async () => {
      await ensureFoot();
      const s0 = await snap();
      const spot = await ev(
        (ctx, a) => {
          const list = ctx.systems.beacons.spires.filter((s) => !a.lit.includes(s.id)).sort((p, q) => Math.hypot(p.x - a.x, p.z - a.z) - Math.hypot(q.x - a.x, q.z - a.z));
          const s = list[0];
          if (!s) return null;
          let best = null;
          for (let i = 0; i < 24; i++) {
            const ang = (i / 24) * Math.PI * 2;
            let rise = 0;
            let h0 = null;
            for (let k = 0; k <= 12; k++) {
              const r = 12 - k * 0.75;
              const h = ctx.world.heightAt(s.x + Math.sin(ang) * r, s.z + Math.cos(ang) * r);
              if (h0 !== null) rise = Math.max(rise, Math.abs(h - h0));
              h0 = h;
            }
            if (!best || rise < best.rise) best = { rise, x: s.x + Math.sin(ang) * 12, z: s.z + Math.cos(ang) * 12 };
          }
          return { id: s.id, sx: s.x, sz: s.z, x: best.x, z: best.z };
        },
        s0,
      );
      expect(spot, 'no sleeping beacon left');
      await teleport(spot.x, spot.z, 'teleport 12 m from the beacon');
      await faceToward(spot.sx, spot.sz);
      await stick(0, 0.75);
      const t0 = clock();
      let u = null;
      while (!u && clock() - t0 < 15000) {
        await pause(80);
        const b = await button('use');
        if (b && /wake/i.test(b.label)) u = b;
      }
      await stickOff();
      const s1 = await snap();
      expect(u, `no Wake button beside the beacon (${Math.hypot(s1.x - spot.sx, s1.z - spot.sz).toFixed(1)} m from it)`);
      await sleepGame(0.4);
      u = await needButton('use');
      const since = await pageNow();
      await down(3, u.x, u.y);
      await sleepGame(1.5);
      await shoot('beacon-held');
      const lit = await waitEvent('beacon:lit', since, 6000);
      await up(3);
      expect(lit.p?.id === spot.id, `woke ${lit.p?.id}, expected ${spot.id}`);
      await sleepGame(1);
      expect((await snap()).lit.includes(spot.id), 'the beacon is not counted as woken');
      return `walked up with the stick, held "${u.label}": ${spot.id} woke`;
    });

    await step('turn', async () => {
      await ensureFoot();
      await stick(0, 1); // turning the phone with a thumb down must not leave it walking
      await sleepGame(0.4);
      await page.setViewportSize({ width: D.h, height: D.w });
      await until(() => document.documentElement.getAttribute('data-orient') === 'portrait', null, 5000, 'the game to see portrait');
      await sleep(900);
      const banner = () => page.evaluate(() => !!document.getElementById('touch-rotate')?.checkVisibility({ visibilityProperty: true }));
      const s = await snap();
      const phone = D.screen === 'phone';
      if (phone) {
        expect(s.mode === 'paused', `mode ${s.mode} in portrait, expected paused`);
        expect(await banner(), 'no "turn your phone" banner');
      }
      const wide = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
      expect(!wide, 'the page scrolls sideways in portrait');
      const st = await touchState();
      expect(!st.held.length && st.stick.x === 0 && st.stick.y === 0, `still held after turning: ${JSON.stringify(st.held)} stick ${st.stick.x},${st.stick.y}`);
      if (!phone && s.mode === 'foot') await checkControls('on foot in portrait');
      await page.evaluate(() => /** @type {any} */ (window).__words.scan());
      await shoot('turn-portrait');
      await liftAll();
      await page.setViewportSize({ width: D.w, height: D.h });
      await until(() => document.documentElement.getAttribute('data-orient') === 'landscape', null, 5000, 'the game to see landscape');
      await sleep(500);
      expect(!(await banner()), 'the banner stays after turning back');
      if ((await snap()).mode === 'paused') await tapMenu('#pause .side nav button', 'Resume');
      await until((ctx) => ctx.state.mode === 'foot' && ctx.input.locked && ctx.debug.touch.layout().visible, null, 5000, 'play after turning back');
      await checkControls('after turning back');
      return phone ? 'portrait pauses and asks to turn; landscape and Resume go back to play' : `portrait: mode ${s.mode}, controls fit; back in landscape and playing`;
    });

    await step('reload', async () => {
      // Continue moves a Caller saved beside a spire or on steep rock to clear ground
      // (safeSpot in core/save.js), so the place is only comparable on open sand.
      await ensureOpenSand();
      await stick(0, 1);
      await sleepGame(0.8);
      await stickOff();
      await sleepGame(0.8);
      const a = await snap();
      const words = await page.evaluate(() => /** @type {any} */ (window).__words.bad);
      seenWords.push(...words);
      const w0 = Date.now();
      await page.reload({ waitUntil: 'load', timeout: 600000 });
      await installRecorder();
      await page.waitForSelector('#title.ready', { timeout: 180000 });
      const loadS = ((Date.now() - w0) / 1000).toFixed(0);
      await loadingGone();
      await sleep(400);
      await shoot('reload-title');
      const c = await tapMenu('#title [data-act=continue]');
      expect(c.h >= MIN_TARGET - 0.5, `Continue is ${c.h.toFixed(0)} px high`);
      await until((ctx) => ctx.state.mode === 'foot', null, 10000, 'mode foot after a tap on Continue');
      await coverLifted();
      await until((ctx) => ctx.debug.touch.layout().visible, null, 8000, 'the touch controls after Continue');
      await sleep(600);
      const b = await snap();
      const d = Math.hypot(b.x - a.x, b.z - a.z);
      expect(d < 5, `Continue put the Caller ${d.toFixed(1)} m from where he was`);
      expect(b.lit.length === a.lit.length, `${b.lit.length} woken beacon(s) after Continue, ${a.lit.length} before`);
      expect(b.input === 'touch' && b.locked, `input ${b.input}, live ${b.locked}`);
      return `Continue: ${d.toFixed(1)} m from where he was, ${b.lit.length} beacon(s) kept, controls up (loaded in ${loadS} s)`;
    });

    await step('words-all', async () => {
      const now = await page.evaluate(() => (/** @type {any} */ (window).__words.scan(), /** @type {any} */ (window).__words.bad));
      const all = [...seenWords, ...now];
      const uniq = [...new Map(all.map((b) => [`${b.where}|${b.text}`, b])).values()];
      expect(!uniq.length, `key or mouse words during the run: ${uniq.map((b) => `"${b.text}" in ${b.where} (${b.mode})`).join('; ')}`);
      return 'no key or mouse word on screen in anything this run showed';
    });
  } catch (e) {
    console.log(`${deviceName} aborted: ${e?.message ?? e}`);
    results.push({ n: ++stepNo, name: 'aborted', ok: false, detail: String(e?.message ?? e), secs: 0 });
  } finally {
    finished = true;
    await context.close().catch(() => {});
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`${deviceName}: ${results.length - failed.length}/${results.length} steps passed in ${((Date.now() - started) / 1000).toFixed(0)} s; ${pageErrors.length} page error(s).`);
  for (const e of pageErrors.slice(0, 10)) console.log(`  ${e}`);
  const { rates } = playClock;
  if (rates.length) {
    rates.sort((p, q) => p - q);
    console.log(`  game time ran at ${(100 * rates[rates.length >> 1]).toFixed(0)} % of the wall clock (median), ${(100 * rates[0]).toFixed(0)} % at the slowest; longest freeze in play ${playClock.longestFreeze.toFixed(1)} s.`);
  }
  return failed.length + pageErrors.length;
}

/** Offending words collected before a reload (the page's own list goes with the page). */
const seenWords = [];

const server = await createServer({ root, logLevel: 'error', server: { port: 0, host: '127.0.0.1', hmr: false, watch: null } });
await server.listen();
let bad = 0;
const browser = await launchBrowser();
try {
  for (const name of deviceNames) {
    seenWords.length = 0;
    bad += await runDevice(browser, server.httpServer.address().port, name); // one page at a time
  }
} finally {
  await browser.close();
  await server.close();
}
// Exit outright: a leftover handle of the dev server can keep a finished run alive.
process.exit(bad ? 1 : 0);
