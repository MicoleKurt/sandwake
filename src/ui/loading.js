/**
 * Loading screen and start-up failure handling: the first thing a player sees.
 *
 * The markup lives in index.html (`#boot`), with a few critical rules inlined there so the
 * first paint is already this screen; an inline script in the page head flags a missing
 * WebGL2 (`<html data-boot="nogl">`) or a game file that failed to download
 * (`data-boot="fetch"`) before this module ever runs.
 *
 * `startWithLoader(boot)` runs `boot(step)`; boot awaits `step(stage)` between its stages so
 * the screen can paint. The bar follows the real start-up work, with no hooks inside systems:
 *
 *   world      renderer, terrain streaming, sky, weather, sand/rock texture bake (worker)
 *   scatter    rock formations and plants
 *   beacons    the seven beacon spires
 *   glassbloom glassbloom fields
 *   dressing   ruins and landmarks
 *   ambient    ambient life
 *   creatures  the Waker and the Caller (meshes, baked occlusion)
 *   shaders    the scene's materials compiled before the first frame (`compileAsync`,
 *              parallel where the browser supports it, so the page stays responsive);
 *              post-processing and shadow programs are not reached and compile later
 *   frame      the first frame (the remaining shader programs compile here)
 *   terrain    every wanted terrain tile built (`terrain.stats`) and the textures in place
 *   shadow     the first near and far dune-shadow bakes (`terrain.farShadow.state`)
 *   title      the title screen's own final warm-up (`#title.ready`, set by menus.js)
 *
 * It then fades into the title screen. A lost WebGL context (at any time, also while
 * loading), an exception while starting, or a missing WebGL2 replace the screen with a
 * message and next steps. On a touch-only device the note that the game needs a keyboard
 * and mouse comes first, and the world is only built after "Continue anyway".
 *
 * While boot is between stages `window.__sandwake` (debug builds) is withheld until the
 * shaders are compiled, so tools that wait for it get a fully built context. Tools should
 * also wait for `window.__sandwakeLoad.state !== 'loading'` before the first capture.
 *
 * Read-only state for tools and tests: `window.__sandwakeLoad`.
 * @module ui/loading
 */
import './loading.css';
import { getTerrainTextures } from '../world/textures.js';

/** @typedef {'nogl'|'fetch'|'lost'|'error'} FailKind */

/**
 * Stages in order, with their share of the bar (sum 1) and label. Shares follow measured
 * times (headless Chrome, shared GPU, 34 to 61 s in all): scatter and the first frame are
 * single long main-thread tasks (14 to 21 s and 11 to 28 s), the rest is short.
 */
export const STAGES = Object.freeze([
  { id: 'start', w: 0.01, label: 'Loading the game' },
  { id: 'world', w: 0.03, label: 'Baking textures' },
  { id: 'scatter', w: 0.22, label: 'Placing rocks and plants' },
  { id: 'beacons', w: 0.01, label: 'Raising the beacons' },
  { id: 'glassbloom', w: 0.01, label: 'Growing glassbloom' },
  { id: 'dressing', w: 0.01, label: 'Placing ruins' },
  { id: 'ambient', w: 0.01, label: 'Stirring the desert' },
  { id: 'creatures', w: 0.05, label: 'Shaping the Waker' },
  { id: 'shaders', w: 0.09, label: 'Warming up shaders' },
  { id: 'frame', w: 0.36, label: 'Drawing the first frame' },
  { id: 'terrain', w: 0.13, label: 'Building the terrain' },
  { id: 'shadow', w: 0.04, label: 'Baking dune shadows' },
  { id: 'title', w: 0.03, label: 'Preparing the view' },
]);

/** Seconds after which the screen hands over regardless (the game is running by then). */
const GIVE_UP = 60;
/** Longest wait for the shader warm-up before the first frame (s); the rest compiles on use. */
const SHADER_CAP = 20;
/** Seconds the shadow stage may take after the terrain is ready (it may be disabled). */
const SHADOW_CAP = 8;

/**
 * Overall progress from per-stage fractions (0..1 each).
 * @param {Record<string, number>} f
 * @returns {number}
 */
export function overallProgress(f) {
  let p = 0;
  for (const s of STAGES) p += s.w * Math.min(1, Math.max(0, f[s.id] ?? 0));
  return Math.min(1, p);
}

/**
 * Label of the first stage that is not finished.
 * @param {Record<string, number>} f
 * @returns {string}
 */
export function currentLabel(f) {
  for (const s of STAGES) if ((f[s.id] ?? 0) < 1) return s.label;
  return 'Ready';
}

/** True on devices whose only pointer is a finger (phones, tablets). */
function touchOnly() {
  try {
    return matchMedia('(hover: none) and (pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;
  } catch {
    return false;
  }
}

/** Resolve after the browser has painted (or soon, in a background tab that skips frames). */
function afterPaint() {
  return new Promise((resolve) => {
    let done = false;
    const go = () => {
      if (!done) {
        done = true;
        resolve(undefined);
      }
    };
    requestAnimationFrame(() => requestAnimationFrame(go));
    setTimeout(go, 150);
  });
}

/**
 * Create the loading-screen controller over the `#boot` markup.
 */
export function createLoader() {
  const root = document.documentElement;
  const el = /** @type {HTMLElement|null} */ (document.getElementById('boot'));
  const q = (s) => /** @type {HTMLElement|null} */ (el?.querySelector(s) ?? null);
  const fill = q('.b-fill');
  const track = q('.b-track');
  const label = q('.b-label');
  const pct = q('.b-pct');
  const go = /** @type {HTMLButtonElement|null} */ (q('.b-go'));
  const detail = q('.b-detail');
  const covered = /** @type {HTMLElement[]} */ (['app', 'ui'].map((id) => document.getElementById(id)).filter(Boolean));

  const t0 = performance.now();
  /** Read-only state for tools: stage fractions, progress, timings (ms since start). */
  const info = {
    stage: STAGES[0].label,
    progress: 0,
    fractions: /** @type {Record<string, number>} */ ({}),
    times: /** @type {Record<string, number>} */ ({}),
    state: 'loading',
    failure: /** @type {string|null} */ (null),
  };
  /** @type {any} */ (window).__sandwakeLoad = info;

  let lastLabel = '';
  let lastPct = -1;
  let lastFill = -1;
  let finished = false;
  /** @type {any} */
  let ctx = null;
  let textures = /** @type {any} */ (null);
  let terrainAt = 0;
  let shaderAt = 0;
  let frameSeen = false;
  let loadT0 = t0;
  let confirmed = false;

  for (const n of covered) n.setAttribute('inert', '');

  /** A lost context, also while boot is still running (the canvas is created inside #app). */
  function onLost() {
    info.times.contextLost ??= Math.round(performance.now() - t0);
    fail('lost');
  }
  // webglcontextlost does not bubble, but a capture listener on an ancestor still sees it.
  document.getElementById('app')?.addEventListener('webglcontextlost', onLost, true);

  function render() {
    const p = info.progress;
    if (Math.abs(p - lastFill) > 1e-4) {
      lastFill = p;
      if (fill) fill.style.transform = `scaleX(${p.toFixed(4)})`;
    }
    const n = Math.round(p * 100);
    if (n !== lastPct) {
      lastPct = n;
      if (pct) pct.textContent = `${n}%`;
      track?.setAttribute('aria-valuenow', String(n));
    }
    if (info.stage !== lastLabel) {
      lastLabel = info.stage;
      if (label) label.textContent = info.stage;
    }
  }

  /** @param {string} stage @param {number} fraction */
  function set(stage, fraction) {
    const prev = info.fractions[stage] ?? 0;
    const f = Math.min(1, Math.max(prev, fraction)); // never moves backwards
    info.fractions[stage] = f;
    if (f >= 1 && prev < 1) info.times[stage] = Math.round(performance.now() - t0);
    info.progress = Math.max(info.progress, overallProgress(info.fractions));
    if (!finished) info.stage = currentLabel(info.fractions);
  }

  function failed() {
    return !!root.getAttribute('data-boot');
  }

  /** @param {FailKind} kind @param {unknown} [err] */
  function fail(kind, err) {
    if (root.getAttribute('data-boot') && kind !== 'lost') return; // keep the first message
    info.state = 'failed';
    info.failure = kind;
    root.setAttribute('data-boot', kind);
    if (detail && err) {
      const e = /** @type {any} */ (err);
      const text = String(e?.stack || e?.message || err);
      detail.textContent = text.split('\n').slice(0, 12).join('\n') + `\n\n${navigator.userAgent}`;
    }
    if (el) {
      el.hidden = false;
      el.removeAttribute('data-state');
    }
    for (const n of covered) n.setAttribute('inert', '');
    try {
      document.exitPointerLock?.();
    } catch {
      /* not locked */
    }
    requestAnimationFrame(() => /** @type {HTMLElement|null} */ (el?.querySelector(`[data-err="${kind}"] button`))?.focus({ preventScroll: true }));
  }

  /** Hand over to the title screen. */
  function reveal() {
    if (!el || failed()) return;
    info.state = 'done';
    info.times.done = Math.round(performance.now() - t0);
    for (const n of covered) n.removeAttribute('inert');
    el.setAttribute('data-state', 'done');
    // Only the cover's own opacity fade ends it (the bar's transform transition bubbles here).
    const hide = (/** @type {TransitionEvent|undefined} */ e) => {
      if (e && (e.target !== el || e.propertyName !== 'opacity')) return;
      el.removeEventListener('transitionend', hide);
      if (info.state === 'done' && !failed()) el.hidden = true;
    };
    el.addEventListener('transitionend', hide);
    setTimeout(() => hide(), 1400);
    window.removeEventListener('error', onError);
    // menus.js focuses the first title button when it becomes ready, but the title was inert
    // then: give it focus now unless something else has it.
    if (!document.activeElement || document.activeElement === document.body || el.contains(document.activeElement)) {
      /** @type {HTMLElement|null} */ (document.querySelector('#title nav button:not([hidden]):not([disabled])'))?.focus({ preventScroll: true });
    }
  }

  /** Everything is ready: reveal, or on a touch-only device offer "Continue anyway". */
  function complete() {
    if (finished) return;
    finished = true;
    for (const s of STAGES) set(s.id, 1);
    info.stage = 'Ready';
    if (touchOnly() && go && el && !confirmed) {
      el.setAttribute('data-state', 'ready');
      go.hidden = false;
      go.addEventListener('click', reveal, { once: true });
      go.focus({ preventScroll: true });
      info.state = 'waiting';
      return;
    }
    setTimeout(reveal, 450); // let the bar reach the end first
  }

  /** Errors thrown while loading are fatal (the frame loop would throw every frame). */
  function onError(/** @type {ErrorEvent} */ e) {
    if (finished || !(e instanceof ErrorEvent) || !e.error) return;
    fail('error', e.error);
  }
  window.addEventListener('error', onError);

  /** Follow the stages that run after boot, once per frame. */
  function poll() {
    const now = performance.now();
    if (shaderAt && !info.fractions.terrain) {
      // compileAsync gives no per-program progress: ease towards 90% while it runs.
      set('shaders', 0.9 * (1 - Math.exp(-(now - shaderAt) / 4000)));
    }
    if (!ctx || (info.fractions.shaders ?? 0) < 1) return;
    // The animation loop draws its first frame (compiling the remaining programs) after boot
    // returns; a poll in a later animation frame means that frame is done.
    if (!frameSeen) frameSeen = true;
    else set('frame', 1);
    if ((info.fractions.frame ?? 0) < 1) return;
    const stats = ctx.systems?.world?.terrain?.stats;
    let tf = 1;
    if (stats && stats.tiles > 0) tf = stats.ready ? 1 : (stats.tiles - stats.pending) / stats.tiles;
    else if (stats) tf = 0;
    if (textures && textures.ready === false) tf = Math.min(tf, 0.95);
    set('terrain', tf);
    if (tf >= 1 && !terrainAt) terrainAt = now;

    const fs = ctx.systems?.world?.terrain?.farShadow?.state;
    if (!fs) set('shadow', 1);
    else {
      set('shadow', (fs.near?.valid ? 0.5 : 0) + (fs.far?.valid ? 0.5 : 0));
      if (terrainAt && (now - terrainAt) / 1000 > SHADOW_CAP) set('shadow', 1);
    }

    const playing = ctx.state && ctx.state.mode !== 'title'; // a tool or a click started play
    if (document.getElementById('title')?.classList.contains('ready') || playing) set('title', 1);
    if (STAGES.every((s) => (info.fractions[s.id] ?? 0) >= 1) || playing) complete();
  }

  function tick() {
    if (failed()) return;
    if (!finished) {
      poll();
      if ((performance.now() - loadT0) / 1000 > GIVE_UP && ctx) complete();
    }
    render();
    if (info.state === 'loading' || info.state === 'waiting') requestAnimationFrame(tick);
  }

  /** @type {any} */
  let stash;
  /**
   * Called by boot between its stages: mark the stage, paint, and for 'shaders' compile the
   * scene before the first frame.
   * @param {string} stage
   * @param {any} [bootCtx]
   */
  async function step(stage, bootCtx) {
    const w = /** @type {any} */ (window);
    if (stage === 'world' && w.__sandwake) {
      stash = w.__sandwake; // withheld until every system exists (see module doc)
      delete w.__sandwake;
    }
    for (const s of STAGES) {
      if (s.id === stage) break;
      set(s.id, 1);
    }
    info.stage = currentLabel(info.fractions);
    render();
    await afterPaint();
    if (stage === 'shaders') {
      const c = bootCtx ?? null;
      const r = c?.renderer;
      if (r && typeof r.compileAsync === 'function') {
        shaderAt = performance.now();
        let timer = 0;
        await Promise.race([
          r.compileAsync(c.scene, c.camera).catch(() => {}),
          new Promise((res) => (timer = setTimeout(res, SHADER_CAP * 1000))),
        ]);
        clearTimeout(timer);
      }
      if (stash) w.__sandwake = stash;
      set('shaders', 1);
      render();
      await afterPaint(); // "Drawing the first frame" shows before that frame holds the page
    }
  }

  /** Start following the booted context. @param {any} c */
  function watch(c) {
    ctx = c;
    const canvas = c?.renderer?.domElement;
    // A canvas outside #app (not the case today) needs its own listener.
    if (canvas && !document.getElementById('app')?.contains(canvas)) canvas.addEventListener('webglcontextlost', onLost);
    try {
      if (c?.renderer?.getContext?.()?.isContextLost?.()) onLost(); // lost before anyone listened
    } catch {
      /* no context to ask */
    }
    try {
      textures = getTerrainTextures(c.renderer); // the shared instance the terrain made
    } catch {
      textures = null;
    }
  }

  /** A failure the head script flagged before this module ran: report it and focus Reload. */
  function adoptEarlyFailure() {
    const kind = root.getAttribute('data-boot');
    if (!kind) return;
    info.state = 'failed';
    info.failure = kind;
    for (const n of covered) n.setAttribute('inert', '');
    requestAnimationFrame(() => /** @type {HTMLElement|null} */ (el?.querySelector(`[data-err="${kind}"] button`))?.focus({ preventScroll: true }));
  }

  /**
   * On a touch-only device show the keyboard-and-mouse note with "Continue anyway" before
   * anything is built; resolves on the tap (at once elsewhere).
   * @returns {Promise<void>}
   */
  function confirmTouch() {
    if (!touchOnly() || !go || !el) return Promise.resolve();
    el.setAttribute('data-state', 'ready');
    go.hidden = false;
    info.state = 'waiting';
    requestAnimationFrame(() => go.focus({ preventScroll: true }));
    return new Promise((resolve) => {
      go.addEventListener(
        'click',
        () => {
          confirmed = true;
          go.hidden = true;
          el.setAttribute('data-state', 'loading');
          info.state = 'loading'; // tick keeps running while waiting
          loadT0 = performance.now(); // the give-up clock starts with the build
          resolve();
        },
        { once: true }
      );
    });
  }

  set('start', 1);
  render();
  requestAnimationFrame(tick);
  return { failed, fail, set, step, watch, info, adoptEarlyFailure, confirmTouch };
}

/**
 * Show the loading screen, boot the game and follow start-up to the title screen.
 * @template T
 * @param {(step: (stage: string, ctx?: any) => Promise<void>) => Promise<T>} boot
 * @returns {Promise<T|null>}
 */
export async function startWithLoader(boot) {
  const loader = createLoader();
  if (loader.failed()) {
    loader.adoptEarlyFailure(); // no WebGL2, or a file failed: the page already says so
    return null;
  }
  await loader.confirmTouch(); // phones: the note and "Continue anyway" before the build
  if (loader.failed()) return null;
  await afterPaint(); // the loading screen paints before the first long stage
  /** @type {any} */
  let ctx = null;
  try {
    ctx = await boot(loader.step);
  } catch (err) {
    console.error('[sandwake] start-up failed', err);
    loader.fail('error', err);
    return null;
  }
  loader.watch(ctx);
  return ctx;
}
