/**
 * Loading screen and start-up failure handling: the first thing a player sees
 * (docs/specs/loading.md PART 1).
 *
 * The markup and critical style live inline in index.html (`#boot`), so the first paint is
 * already this screen; an inline head script flags a missing WebGL2 (`<html data-boot="nogl">`)
 * or a game file that failed to download (`data-boot="fetch"`) before this module runs.
 *
 * `startWithLoader(boot)` runs `boot(report)`. The percentage is real: `report` is the
 * weighted stage table (loading/stages.js) fed by the work itself, through calls wrapped in
 * `main.js` (`report.sync`) and the preloader's polling (core/preload.js, `report.async`).
 * It never goes down and reaches 100 only when `report.complete()` is called, after every
 * stage, the shader compile and the warm frames are done. `#app` and `#ui` stay `inert` under
 * the opaque cover until then, so the title and Begin cannot be reached early.
 *
 * Never stuck: a stage with no progress for its timeout shows "Still working on ..." with
 * Retry (reload) and Keep waiting. A lost WebGL context, an exception while starting, or a
 * missing WebGL2 replace the screen with a message and next steps.
 *
 * `window.__sandwake` (debug builds) is withheld until the hand-over, so tools that wait for
 * it (tools/playtest.mjs, tools/shots.mjs) start on the live title. With `?debug=1` it is
 * given back a little earlier, when only the last quiet frames are left (the preloader calls
 * `report.nearTitle()` once the rock bakes are drawn and the HUD rehearsed; the title follows
 * within seconds, inside the 30 s tools/playtest.mjs allows for `#title.ready`), so the 120 s
 * tools wait for it covers less of a cold load; the cover still blocks input until hand-over.
 *
 * Debug flags: `?loadhold=N`, `?loadstep=id`, `?loadfail=nogl|fetch|lost|error|timeout`
 * (loading/flags.js). Read-only state for tools and tests: `window.__sandwakeLoad`.
 * @module ui/loading
 */
import './loading.css';
import { STAGES, stageById, hintFor } from './loading/stages.js';
import { createProgress } from './loading/progress.js';
import { parseFlags, heldView } from './loading/flags.js';
import { createView } from './loading/view.js';

export { STAGES };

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Set after the first finished load in this browser (the shader cache is warm after it). */
const VISITED_KEY = 'sandwake.loader.visited';
function readVisited() {
  try {
    return localStorage.getItem(VISITED_KEY) === '1';
  } catch {
    return false;
  }
}
function storeVisited() {
  try {
    localStorage.setItem(VISITED_KEY, '1');
  } catch {
    /* private mode */
  }
}

/**
 * @typedef {Object} LoadReport  what `boot()` and the preloader report through
 * @property {(id: string) => void} enter
 * @property {(id: string, done: number, total: number) => void} sync
 * @property {(id: string, key: string, done: number, total: number) => void} async
 * @property {(id: string, soft?: boolean, why?: string) => void} finish
 * @property {(id: string) => boolean} isDone
 * @property {() => void} complete
 * @property {() => Promise<void>} tick  yield to the browser (paints at most every 100 ms)
 * @property {(ctx: any) => void} engine  the context exists (renderer made)
 * @property {(fn: () => void) => void} onReveal  run when the title is handed over
 * @property {(key: string, value: any) => void} [note]  extra read-only facts for tools
 * @property {(kind: string, why?: string) => void} [fail]  end the load with a failure panel
 * @property {() => boolean} [failed]  a failure panel is showing
 * @property {() => void} [nearTitle]  only the last quiet frames are left (tools, `?debug=1`)
 * @property {(label: string|null) => void} [say]  a more specific step line while a long
 *   indivisible job runs (the first-visit hint shows with it); null goes back to the stage's
 */

/**
 * Show the loading screen, boot the game and follow start-up to the title screen.
 * @template T
 * @param {(report: LoadReport) => Promise<T>} boot
 * @returns {Promise<T|null>}
 */
export async function startWithLoader(boot) {
  const root = document.documentElement;
  const view = createView();
  const flags = parseFlags(location.search);
  const covered = /** @type {HTMLElement[]} */ (['app', 'ui'].map((id) => document.getElementById(id)).filter(Boolean));
  for (const n of covered) n.setAttribute('inert', '');

  const t0 = performance.now();
  const progress = createProgress(STAGES);
  /** Read-only state for tools: progress, stage, timings (ms since start). */
  const info = {
    state: 'loading',
    stage: STAGES[0].label,
    stageId: /** @type {string|null} */ (STAGES[0].id),
    progress: 0,
    percent: 0,
    fractions: /** @type {Record<string, number>} */ ({}),
    times: /** @type {Record<string, number>} */ ({}),
    soft: /** @type {Record<string, string>} */ ({}),
    timeouts: /** @type {string[]} */ ([]),
    failure: /** @type {string|null} */ (null),
    /** The secondary line under the step name ('' when hidden). */
    hint: '',
    /** No finished load stored in this browser before this one. */
    firstVisit: !readVisited(),
    /** ms since start at which each whole percent was first shown (holds: --measure). */
    percentAt: /** @type {Record<number, number>} */ ({}),
    /** ms since start at which each boot unit finished (`stage:n`), for the stage weights. */
    units: /** @type {Record<string, number>} */ ({}),
  };
  /** @type {any} */ (window).__sandwakeLoad = info;

  const failed = () => !!root.getAttribute('data-boot');

  /** @param {string} kind @param {unknown} [err] */
  function fail(kind, err) {
    if (failed() && kind !== 'lost') return; // keep the first message
    info.state = 'failed';
    info.failure = kind;
    view.fail(kind, err, progress.stageId() ?? undefined);
    for (const n of covered) n.setAttribute('inert', '');
    try {
      document.exitPointerLock?.();
    } catch {
      /* not locked */
    }
  }

  // ---- Debug flags: a held screen or a failure panel, no game ---------------------------------
  if (flags.fail && flags.fail !== 'timeout') {
    fail(flags.fail, flags.fail === 'error' ? new Error('Simulated start-up failure (?loadfail=error)') : undefined);
    return null;
  }
  if (flags.hold !== null || flags.fail === 'timeout') {
    const held = heldView({ hold: flags.hold ?? 61, step: flags.step, wait: flags.wait });
    info.state = 'held';
    info.percent = held.percent;
    info.progress = held.percent / 100;
    info.stage = held.label;
    info.stageId = held.stageId;
    view.render(held.percent / 100, held.percent, held.label, 0);
    view.hint(held.hint);
    info.hint = held.hint;
    if (flags.fail === 'timeout') {
      info.state = 'slow';
      info.timeouts.push(held.stageId ?? 'frames');
      view.showSlow(held.label);
    }
    return null;
  }

  // ---- Early failures (head script) -----------------------------------------------------------
  if (failed()) {
    info.state = 'failed';
    info.failure = root.getAttribute('data-boot');
    view.fail(/** @type {string} */ (info.failure));
    return null;
  }

  // ---- Progress, stall clock, render loop -----------------------------------------------------
  /** @type {(() => void)[]} */
  const revealFns = [];
  let completed = false;
  /** @type {any} */
  let stash = null;
  /** A more specific step line (`report.say`), shown while its stage is unfinished. */
  /** @type {{ label: string, stage: string|null }|null} */
  let say = null;

  function sync() {
    info.progress = progress.value();
    info.percent = progress.percent();
    if (info.percentAt[info.percent] === undefined) info.percentAt[info.percent] = Math.round(performance.now() - t0);
    info.stageId = progress.stageId();
    if (say && (completed || (say.stage && progress.isDone(say.stage)))) say = null;
    info.stage = say ? say.label : progress.label();
    for (const s of STAGES) info.fractions[s.id] = progress.fraction(s.id);
  }

  let lastFrame = performance.now();
  let slowShown = false;
  function frame() {
    if (failed() || info.state === 'done') return;
    const now = performance.now();
    const dt = Math.min(0.25, (now - lastFrame) / 1000);
    lastFrame = now;
    progress.clock(now, document.hidden);
    sync();
    view.render(info.progress, info.percent, info.stage, dt);
    info.hint = completed ? '' : hintFor({ firstVisit: info.firstVisit, waiting: !!say, stalledS: progress.stalledFor(now) / 1000, elapsedS: (now - t0) / 1000 });
    view.hint(info.hint);
    // Stall: no progress for the current stage's timeout (hidden-tab time not counted).
    const st = info.stageId ? stageById(info.stageId) : null;
    if (!completed && st && progress.stalledFor(now) > st.timeout * 1000) {
      if (!slowShown) {
        slowShown = true;
        info.state = 'slow';
        if (!info.timeouts.includes(st.id)) info.timeouts.push(st.id);
        view.showSlow(st.label);
      }
    } else if (slowShown) {
      slowShown = false;
      if (info.state === 'slow') info.state = 'loading';
      view.hideSlow();
    }
    requestAnimationFrame(frame);
  }
  view.onKeepWaiting(() => {
    progress.restartClock();
    slowShown = false;
    if (info.state === 'slow') info.state = 'loading';
    view.hideSlow();
  });

  /** @param {string} id */
  const mark = (id) => {
    if (progress.isDone(id) && info.times[id] === undefined) info.times[id] = Math.round(performance.now() - t0);
  };

  let lastPaint = 0;
  /** A new stage label: the next tick paints it even inside the 100 ms throttle. */
  let labelDirty = false;
  const debugFlag = /[?&]debug=1\b/.test(location.search);
  /** @type {LoadReport} */
  const report = {
    enter(id) {
      progress.enter(id);
      say = null;
      sync();
      // The label changes now (DOM), and `tick()` paints it before the next blocking call.
      view.render(info.progress, info.percent, info.stage, 0);
      labelDirty = true;
    },
    say(label) {
      say = label ? { label, stage: progress.stageId() } : null;
      sync();
      view.render(info.progress, info.percent, info.stage, 0);
    },
    nearTitle() {
      if (debugFlag && stash && !/** @type {any} */ (window).__sandwake) {
        /** @type {any} */ (window).__sandwake = stash; // tools: see the module doc
      }
    },
    sync(id, done, total) {
      progress.sync(id, done, total);
      info.units[`${id}:${done}`] ??= Math.round(performance.now() - t0);
      mark(id);
    },
    async(id, key, done, total) {
      progress.async(id, key, done, total);
      mark(id);
    },
    finish(id, soft = false, why = '') {
      const was = progress.isDone(id);
      progress.finish(id, soft);
      if (!was && soft) info.soft[id] = why || 'capped';
      mark(id);
    },
    isDone: (id) => progress.isDone(id),
    complete() {
      if (completed || failed()) return;
      completed = true;
      for (const s of STAGES) mark(s.id);
      progress.complete();
      info.times.complete = Math.round(performance.now() - t0);
      handOver();
    },
    async tick() {
      const now = performance.now();
      if (labelDirty || now - lastPaint > 100) {
        labelDirty = false;
        sync();
        view.render(info.progress, info.percent, info.stage, 0);
        await afterPaint();
        lastPaint = performance.now();
      } else await sleep(0);
    },
    engine(ctx) {
      const w = /** @type {any} */ (window);
      if (w.__sandwake) {
        stash = w.__sandwake; // withheld until the hand-over (see module doc)
        delete w.__sandwake;
      }
      const canvas = ctx?.renderer?.domElement;
      if (canvas && !document.getElementById('app')?.contains(canvas)) canvas.addEventListener('webglcontextlost', onLost);
    },
    onReveal(fn) {
      revealFns.push(fn);
    },
    note(key, value) {
      /** @type {any} */ (info)[key] = value;
    },
    fail(kind, why = '') {
      if (why) info.soft.failure = why;
      fail(kind);
    },
    failed: () => failed(),
  };

  /** A lost context, also while boot is still running (the canvas is created inside #app). */
  function onLost(/** @type {any} */ e) {
    if (e?.sandwakeWait) return; // a phone waits for its picture first (touch/platform.js)
    info.times.contextLost ??= Math.round(performance.now() - t0);
    fail('lost');
  }
  // webglcontextlost does not bubble, but a capture listener on an ancestor still sees it.
  document.getElementById('app')?.addEventListener('webglcontextlost', onLost, true);

  /** Errors thrown while loading are fatal (the frame loop would throw every frame). */
  function onError(/** @type {ErrorEvent} */ e) {
    if (info.state === 'done' || !(e instanceof ErrorEvent) || !e.error) return;
    fail('error', e.error);
  }
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
  function onRejection(/** @type {PromiseRejectionEvent} */ e) {
    if (info.state === 'done') return;
    console.warn('[sandwake] unhandled rejection while loading', e.reason);
  }

  /** 100: let the line reach the end, "Ready", then fade onto the title. */
  async function handOver() {
    const until = performance.now() + 1500;
    while (view.shown < 1 && performance.now() < until && !failed()) await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    sync();
    view.render(1, 100, 'Ready', 0);
    if (failed()) return;
    await sleep(400);
    if (failed()) return;
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
    for (const n of covered) n.removeAttribute('inert');
    info.state = 'done';
    info.times.done = Math.round(performance.now() - t0);
    storeVisited();
    view.hint('');
    if (stash) /** @type {any} */ (window).__sandwake = stash;
    const fade = view.fadeOut();
    // menus.js focuses the first title button when it becomes ready, but the title was inert
    // then: give it focus now unless something else has it.
    if (!document.activeElement || document.activeElement === document.body || view.el?.contains(document.activeElement)) {
      /** @type {HTMLElement|null} */ (document.querySelector('#title nav button:not([hidden]):not([disabled])'))?.focus({ preventScroll: true });
    }
    for (const fn of revealFns) {
      try {
        fn();
      } catch (e) {
        console.warn('[sandwake] reveal', e);
      }
    }
    await fade;
    info.times.hidden = Math.round(performance.now() - t0);
  }

  // ---- Boot -------------------------------------------------------------------------------------
  progress.finish('module');
  mark('module');
  sync();
  view.render(info.progress, info.percent, info.stage, 0);
  requestAnimationFrame(frame);
  await afterPaint(); // the loading screen paints before the first long stage
  /** @type {any} */
  let ctx = null;
  try {
    ctx = await boot(report);
  } catch (err) {
    console.error('[sandwake] start-up failed', err);
    fail('error', err);
    return null;
  }
  try {
    if (ctx?.renderer?.getContext?.()?.isContextLost?.()) onLost(); // lost before anyone listened
  } catch {
    /* no context to ask */
  }
  return ctx;
}
