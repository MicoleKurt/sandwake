/**
 * Everything warmed before the title shows (docs/specs/loading.md L3.3, L4).
 *
 * After `boot()` has created every system, the frame loop runs with the preloader in charge:
 *
 *   pump     every system updates each frame but nothing is drawn: terrain tiles stream,
 *            textures bake, the recorded rock bakes are replayed one draw per frame once their
 *            programs have compiled (core/preload-bakes.js), scatter and dressing build, the
 *            chart surveys, the Caller's head bake arrives, the audio graph is built (a
 *            synthetic gesture, suspended context; the player's own music track is wired on
 *            the first real gesture, so nothing is fetched or played before it)
 *   compile  every top-level child of the scene is compiled with `compileAsync` while a
 *            half-float target is bound (the program keys the post chain draws with), and
 *            every texture the materials use is uploaded (`initTexture`), a few per frame
 *   warm     one real frame through the post chain, then one frame per group of hidden
 *            objects (storm meshes, the Waker, tether, pools...) forced drawable, then
 *            quiet frames (no new program, texture or geometry); before each of these
 *            draws, what it would draw is compiled in parallel first (`compileFrame`), so
 *            programs only a real frame meets do not compile one by one inside the draw
 *   settle   `#title.ready`, terrain ready at the title view, then the play HUD rehearsed
 *            for a few frames (see `rehearseHud`), with a save the ground at the saved spot
 *            (built since the pump began; at most `SAVED_CAP` more seconds), three more quiet
 *            frames, shadow maps flagged for update, then 100
 *
 * Menus is held until the warm frames are done (main.js); `#title.ready` is also held back
 * until settle (`holdTitle`), so tools see it just before the hand-over.
 *
 * No other system's file is changed: progress comes from their public state (`terrain.stats`,
 * `getTerrainTextures().ready`, `farShadow.state`, `dressing.ready`, `map.progress`,
 * `audio.ready`, `renderer.info`) and from the worker tap (core/preload-workers.js).
 * @module core/preload
 */
import * as THREE from 'three';
import { getTerrainTextures } from '../world/textures.js';
import { hiddenGroups, drawWith, createQuiet, compileFrame } from './preload-warm.js';
import { BAKE_WAIT_LABEL } from '../ui/loading/stages.js';
import { arrivalEye } from './arrival.js';

/** Seconds after the pump starts before an async part is finished by its cap. */
const CAP = { terrain: 90, textures: 60, scenery: 90, caller: 20, interface: 60, audio: 3 };
/**
 * Seconds after the pump starts after which a worker that was created but never sent a single
 * message (its script never loaded) ends the load with the "did not download" panel, instead
 * of a soft cap that would hand over a broken world.
 */
const SILENT_WORKER = { terrain: 90, caller: 60 };
/**
 * Seconds after the terrain is ready that the Caller's head may still take to get its game-camera
 * level (`ctx.callerReady`, player/head/head.js) before the cap above may open on the placeholder.
 */
const CALLER_CAP = 12;
/** Seconds after the terrain is ready that the far-shadow bakes may take (they can be off). */
const SHADOW_CAP = 8;
/** Pump passes with no new geometry before the scatter counts as settled. */
const SETTLE_PASSES = 45;
/** Seconds the quiet checks may take before they are capped. */
const QUIET_CAP = 12;
const TITLE_CAP = 30;
/**
 * The ground at a saved spot (`terrain.pin`): once everything else is ready, the longest the
 * loading screen waits for it, and the longest it waits without a new tile. What is missing
 * then goes on building behind the title, and Continue waits for the rest under its cover.
 */
export const SAVED_CAP = 20;
export const SAVED_STALL = 8;
/**
 * Seconds the settle phase waits for the recorded rock bakes to compile before it draws them
 * anyway (blocking until the driver is done; the stall panel covers the wait).
 */
const BAKE_CAP = 240;
/** Seconds between the frames drawn while waiting for the rock bakes. */
const WAIT_DRAW_S = 0.5;
const UPLOADS_PER_FRAME = 6;
/**
 * Frames the play HUD is shown under the cover before the hand-over. Measured: the first
 * paint of the HUD after Begin made the browser compile about 15 new raster shader programs
 * (GrShaderCache::store in a Chrome trace), 150 and 285 ms of GPU-process work, so two frames
 * over 100 ms about one second after Begin. Painting it here moves that cost under the cover.
 */
const REHEARSE_FRAMES = 12;
/** Rehearsal style: every HUD element painted (also the ones shown later, prompts, gauges). */
const REHEARSE_CSS = '#ui[data-mode] #hud>*{display:block!important;visibility:visible!important;opacity:1!important;transition:none!important;animation-play-state:paused!important}';

/**
 * @typedef {Object} Report  (src/ui/loading.js)
 * @property {(id: string, done: number, total: number) => void} sync
 * @property {(id: string, key: string, done: number, total: number) => void} async
 * @property {(id: string, soft?: boolean, why?: string) => void} finish
 * @property {(id: string) => boolean} isDone
 * @property {(id: string) => void} enter
 * @property {() => void} complete
 */

/**
 * @param {any} ctx the game context
 * @param {Report} report
 * @param {{ tap: import('./preload-workers.js').WorkerTap, bakes?: ReturnType<typeof import('./preload-bakes.js').createBakeQueue>[] }} deps
 */
export function createPreloader(ctx, report, { tap, bakes = [] }) {
  const { renderer, scene, camera } = ctx;
  const S = ctx.systems;
  const state = { phase: 'pump', warmed: false, groups: 0, programs: 0, uploads: 0, frames: 0 };
  /** Program counts at each step (`__sandwakeLoad.programs`): what the compile reached. */
  const progs = { compiled: 0, firstFrame: 0, groups: 0, title: 0 };
  const nProgs = () => (renderer.info.programs || []).length;

  // menus.js compiles the scene once more (with no target bound) before it marks the title
  // ready; while the preloader lives that call resolves at once (the real compile is ours).
  const compileAsync = renderer.compileAsync;
  renderer.compileAsync = () => Promise.resolve();

  let t0 = 0;
  let passes = 0;
  let geoLast = -1;
  let geoSame = 0;
  let terrainAt = 0;
  /** Every tile of the present view is in (the terrain stage also holds the saved spot's). */
  let tilesIn = false;
  /** The saved spot: null not asked yet, false nothing to build, else what is known about it. */
  /** @type {null|false|{ done: number, total: number, movedAt: number, in: boolean }} */
  let saved = null;
  /** Seconds at which only the saved spot's ground was left to wait for, -1 before. */
  let savedFrom = -1;
  let savedWait = 0;
  let headFinalAt = -1;
  let audioAsked = false;
  /** @type {THREE.WebGLRenderTarget|null} */
  let rt = null;
  let compileDone = false;
  /** @type {any[]} */
  let uploads = [];
  let uploadTotal = 0;
  /** @type {{ top: any, objects: any[] }[]} */
  let groups = [];
  let groupIndex = -1;
  const quiet = createQuiet();
  let phaseAt = 0;
  let disposed = false;
  /** Sand, near and far shadow parts of the textures stage are in (the rock bakes may not be). */
  let texPartsReady = false;
  let waitingBakes = false;
  let nearTitleSent = false;
  /** Menus has marked the title ready (the class is held back until settle allows it). */
  let menusReady = false;
  let titleAllowed = false;
  /**
   * `#title.ready` is what tools wait for and what menus sets once the terrain at its vista
   * is in. Menus runs from the start, so it may set it early: the class is taken off again in
   * the same frame (before any paint or tool sees it) and put back when settle allows it.
   */
  function holdTitle() {
    if (titleAllowed || typeof document === 'undefined') return;
    const el = document.getElementById('title');
    if (el?.classList.contains('ready')) {
      menusReady = true;
      el.classList.remove('ready');
    }
  }
  function allowTitle() {
    if (titleAllowed) return;
    titleAllowed = true;
    if (menusReady && typeof document !== 'undefined') document.getElementById('title')?.classList.add('ready');
  }
  let lastWaitDraw = 0;
  /** Quiet frames at the end of the warm phase (diagnostics, `__sandwakeLoad.warmQuiet`). */
  const warmQuiet = { frames: 0, ms: 0, at: /** @type {number[][]} */ ([]), breaks: { programs: 0, geometries: 0, textures: 0 } };
  /** @type {any} */
  let warmLast = null;
  /** @type {ReturnType<typeof compileFrame>|null} */
  let pre = null;
  /** New programs each pre-compile created (diagnostics, `__sandwakeLoad.warmCompile`). */
  const warmCompile = /** @type {number[]} */ ([]);
  /**
   * True when `drawFn` may draw now. The first call compiles what it would draw (in
   * parallel, nothing drawn); when that created no new program the draw follows in the same
   * frame, otherwise once every compile job has finished.
   * @param {() => void} drawFn
   */
  function compiledFor(drawFn) {
    if (!pre) {
      const c = compileFrame(renderer, compileAsync, drawFn);
      if (c.fresh === 0) return true;
      warmCompile.push(c.fresh);
      pre = c;
      return false;
    }
    if (!pre.ready) return false;
    pre = null;
    return true;
  }
  /** Finished share of the pending pre-compile, 0..1. */
  const preShare = () => (pre ? pre.done / Math.max(1, pre.total) : 0);

  const sec = () => (performance.now() - t0) / 1000;
  const cap = (id, limit, why) => {
    if (!report.isDone(id) && sec() > limit) report.finish(id, true, why);
  };
  /** A worker script that never answered: fail with the download panel (Reload). */
  const silent = (id, match, limit) => {
    if (report.isDone(id) || sec() <= limit) return false;
    const w = tap.stats(match);
    if (!(w.failed > 0 || (w.created > 0 && w.messages === 0))) return false;
    report.fail?.('fetch', `${match} worker never answered`);
    return true;
  };
  /** A worker script that failed to load (an error event that is not a script error). */
  const loadFailed = () => ['terrain.worker', 'headBake'].find((m) => tap.stats(m).failed > 0);

  /** Replay one recorded bake draw (once its programs are compiled) and report the rock part. */
  function stepBakes() {
    let done = 0;
    let total = 0;
    for (const b of bakes) {
      b.step();
      const pr = b.progress();
      done += pr.done;
      total += pr.total;
    }
    if (bakes.length) report.async('textures', 'rock', done, total);
  }
  const bakesDone = () => bakes.every((b) => b.done);
  /** Finish every bake now (blocking if a program is still compiling): before any real draw. */
  function flushBakes() {
    for (const b of bakes) {
      try {
        if (!b.done) b.flush();
      } catch (e) {
        console.warn('[sandwake] bake', e);
      }
    }
  }

  // ---- the ground at a saved spot --------------------------------------------------------------

  /**
   * With a valid save, name the place Continue goes to; the terrain workers build the ground
   * there whenever the present view needs nothing, beside every later phase of the load. Without
   * one nothing is built and its part of the bar follows the present view's tiles.
   * @param {any} terrain
   */
  function pollSaved(terrain) {
    const stats = terrain?.stats;
    if (!stats) return;
    if (saved === null) {
      const spot = typeof terrain.pin === 'function' ? S.save?.spot?.() : null;
      saved = spot && terrain.pin(arrivalEye(spot)) ? { done: 0, total: 0, movedAt: sec(), in: false } : false;
      return; // counted from the next frame, when the terrain has picked the tiles
    }
    if (saved === false) {
      if (tilesIn) report.async('terrain', 'saved', 1, 1);
      else if (stats.tiles > 0) report.async('terrain', 'saved', stats.tiles - stats.pending, stats.tiles);
      return;
    }
    if (!stats.pinned) return;
    if (stats.pinnedReady !== saved.done) saved.movedAt = sec();
    saved.done = stats.pinnedReady;
    saved.total = stats.pinned;
    saved.in = saved.done >= saved.total;
    report.async('terrain', 'saved', saved.done, saved.total);
  }

  /** Whether the hand-over may go on: the saved ground is in, or has had its time. */
  function savedDone() {
    if (!saved || saved.in) return true;
    if (savedFrom < 0) {
      savedFrom = sec();
      report.enter('terrain'); // the step line says what is being waited for
    }
    savedWait = sec() - savedFrom;
    if (savedWait <= SAVED_CAP && sec() - Math.max(saved.movedAt, savedFrom) <= SAVED_STALL) return false;
    report.finish('terrain', true, 'ground at the saved spot still building');
    return true;
  }

  // ---- pump ---------------------------------------------------------------------------------

  function pollPump() {
    const terrain = S.world?.terrain;
    const stats = terrain?.stats;
    if (stats && stats.tiles > 0) report.async('terrain', 'tiles', stats.tiles - stats.pending, stats.tiles);
    if (stats?.ready && stats.tiles > 0) {
      tilesIn = true;
      report.async('terrain', 'tiles', 1, 1);
    }
    pollSaved(terrain);
    if ((tilesIn || report.isDone('terrain')) && !terrainAt) terrainAt = performance.now();
    const broken = loadFailed();
    if (broken) {
      report.fail?.('fetch', `${broken} worker did not load`);
      return;
    }
    if (silent('terrain', 'terrain.worker', SILENT_WORKER.terrain)) return;
    if (!tilesIn) cap('terrain', CAP.terrain, 'tiles still streaming');

    let tex = null;
    try {
      tex = getTerrainTextures(renderer);
    } catch {
      tex = null;
    }
    const sandDone = !tex || tex.ready;
    report.async('textures', 'sand', sandDone ? 1 : 0, 1);
    const fs = terrain?.farShadow?.state;
    // The Low preset bakes only the far map: near counts once far is in and near never started.
    const nearDone = !fs || fs.near?.valid || (fs.far?.valid && !fs.near?.busy && !fs.near?.bakes);
    const shadowCapped = terrainAt && (performance.now() - terrainAt) / 1000 > SHADOW_CAP;
    report.async('textures', 'near', nearDone || shadowCapped ? 1 : 0, 1);
    report.async('textures', 'far', !fs || fs.far?.valid || shadowCapped ? 1 : 0, 1);
    if (shadowCapped && !(nearDone && (!fs || fs.far?.valid))) report.note?.('shadowCapped', 'far shadow bake not seen');
    texPartsReady = report.isDone('textures') || (sandDone && (shadowCapped || (nearDone && (!fs || fs.far?.valid)))) || sec() > CAP.textures;
    stepBakes();
    // The rock bakes are not capped here: their draws always run (settle waits for them).
    if (bakesDone()) cap('textures', CAP.textures, 'bakes not seen');

    report.async('scenery', 'dressing', S.dressing?.ready === false ? 0 : 1, 1);
    const geos = renderer.info.memory.geometries;
    if (geos === geoLast) geoSame++;
    else geoSame = 0;
    geoLast = geos;
    report.async('scenery', 'scatter', Math.min(geoSame, SETTLE_PASSES), SETTLE_PASSES);
    cap('scenery', CAP.scenery, 'scatter still building');

    // The Caller's head: one bake message is applied per frame after it arrives.
    const head = tap.stats('headBake');
    if (head.created === 0) {
      if (sec() > 3) report.finish('caller', true, 'head bake worker not seen');
    } else if (head.messages === 0) {
      if (silent('caller', 'headBake', SILENT_WORKER.caller)) return;
    } else if (head.final) {
      if (headFinalAt < 0) headFinalAt = state.frames;
      const need = head.messages + 2;
      report.async('caller', 'head', Math.min(need, state.frames - headFinalAt), need);
    } else report.async('caller', 'head', head.messages, head.messages + 4);
    const callerIn = !ctx.callerReady || ctx.callerReady() || (terrainAt && (performance.now() - terrainAt) / 1000 > CALLER_CAP);
    if (callerIn && (head.created === 0 || head.messages > 0)) cap('caller', CAP.caller, 'head bake not finished');

    const chart = S.map?.progress;
    report.async('interface', 'chart', typeof chart === 'number' ? chart : 1, 1);
    cap('interface', CAP.interface, 'chart survey not finished');

    // Audio: `unlock()` builds the whole graph on the first gesture; a synthetic one builds it
    // now on a suspended context, so the Begin click only resumes it. Only the audio system
    // listens for pointerdown on window at this point; the player's own music track is left
    // out (its `onUnlock` is held and called on the first real gesture), so no music file is
    // requested and its gesture retry is not used up under the cover.
    if (!audioAsked) {
      audioAsked = true;
      try {
        if (S.audio && !S.audio.ready) {
          const restore = holdUserTrack(S.audio);
          window.dispatchEvent(new Event('pointerdown'));
          restore();
        }
      } catch {
        /* no audio */
      }
    }
    if (!S.audio || S.audio.ready) report.finish('audio');
    cap('audio', CAP.audio, 'audio graph not built');
  }

  // The rock bakes are not waited for here: their programs compile in parallel with the scene
  // compile and the warm frames (the textures they fill are only needed for the hand-over).
  // Nor is the ground at a saved spot: its tiles build beside the later phases (`savedDone`).
  const pumpDone = () => texPartsReady && (tilesIn || report.isDone('terrain')) && report.isDone('scenery');

  /**
   * Hold `audio.userTrack.onUnlock` while the synthetic gesture builds the graph; the held
   * call runs on the first trusted pointerdown or keydown (the Begin click), inside the gesture.
   * Returns the function that ends the hold window (later unlock calls go straight through).
   * @param {any} audio
   */
  function holdUserTrack(audio) {
    const ut = audio?.userTrack;
    if (!ut || typeof ut.onUnlock !== 'function') return () => {};
    const original = ut.onUnlock;
    /** @type {any[]|null} */
    let held = null;
    ut.onUnlock = (...args) => {
      held = args;
    };
    return () => {
      ut.onUnlock = original;
      if (!held) return;
      const args = held;
      const go = (/** @type {Event} */ e) => {
        if (!e.isTrusted) return;
        window.removeEventListener('pointerdown', go, true);
        window.removeEventListener('keydown', go, true);
        try {
          original.apply(ut, args);
        } catch (err) {
          console.warn('[sandwake] user track', err);
        }
      };
      window.addEventListener('pointerdown', go, true);
      window.addEventListener('keydown', go, true);
    };
  }

  // ---- compile ------------------------------------------------------------------------------

  /** Textures every material in the scene uses (uniforms and standard map slots). */
  function collectTextures() {
    const set = new Set();
    const add = (v) => {
      if (v && v.isTexture && !v.isRenderTargetTexture && (v.image || v.isDataTexture || v.isDataArrayTexture || v.isData3DTexture)) set.add(v);
    };
    scene.traverse((o) => {
      if (o.userData?.ahead) return; // the saved spot's tiles upload when Continue shows them
      const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
      for (const m of mats) {
        for (const k in m) {
          const v = m[k];
          if (v && v.isTexture) add(v);
        }
        if (m.uniforms) for (const k in m.uniforms) add(m.uniforms[k]?.value);
      }
    });
    return [...set];
  }

  function startCompile() {
    rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType });
    const jobs = [];
    const prev = renderer.getRenderTarget();
    for (const child of [...scene.children]) {
      renderer.setRenderTarget(rt);
      try {
        jobs.push(compileAsync.call(renderer, child, camera, scene).catch(() => {}));
      } catch (e) {
        console.warn('[sandwake] compile', child.name || child.type, e);
      } finally {
        renderer.setRenderTarget(prev);
      }
    }
    Promise.all(jobs).then(() => (compileDone = true));
    uploads = collectTextures();
    uploadTotal = uploads.length;
  }

  function pollCompile() {
    const list = renderer.info.programs || [];
    let ready = 0;
    for (const p of list) {
      try {
        if (!p.isReady || p.isReady()) ready++;
      } catch {
        ready++;
      }
    }
    state.programs = list.length;
    // Until compileAsync has resolved the programs part stays below 1 (the ready count can reach
    // the list length before every program of the scene has even been created).
    report.async('shaders', 'programs', compileDone ? 1 : Math.min(ready, list.length - 1), compileDone ? 1 : Math.max(1, list.length));
    for (let i = 0; i < UPLOADS_PER_FRAME && uploads.length; i++) {
      const tex = uploads.shift();
      try {
        renderer.initTexture(tex);
      } catch {
        /* a texture that cannot upload yet is uploaded on its first draw */
      }
    }
    state.uploads = uploadTotal - uploads.length;
    report.async('shaders', 'uploads', Math.min(state.uploads, uploadTotal - (compileDone ? 0 : 1)), Math.max(1, uploadTotal));
    if (compileDone && !uploads.length) report.finish('shaders');
    if (sec() - phaseAt > 120 && !report.isDone('shaders')) report.finish('shaders', true, 'compile not confirmed');
  }

  // ---- warm and settle ----------------------------------------------------------------------

  /** @param {number} dt @param {number} t */
  function draw(dt, t) {
    S.post?.update(dt, t);
  }

  const playing = () => ctx.state.mode !== 'title';

  function lightsNeedShadows() {
    scene.traverse((o) => {
      if (o.isLight && o.castShadow && o.shadow) o.shadow.needsUpdate = true;
    });
  }

  /** @param {number} dt @param {number} t */
  function warmFrame(dt, t) {
    if (groupIndex < 0) {
      const first = () => draw(dt, t); // the post chain, shadow maps and targets are created here
      let go = true;
      try {
        go = compiledFor(first);
      } catch (e) {
        console.warn('[sandwake] warm compile', e);
        pre = null;
      }
      if (!go) {
        report.async('frames', 'first', preShare() * 0.9, 1);
        return;
      }
      first();
      report.async('frames', 'first', 1, 1);
      progs.firstFrame = nProgs();
      groups = hiddenGroups(scene, (o) => o.userData?.ahead === true);
      state.groups = groups.length;
      groupIndex = 0;
      report.async('frames', 'groups', 0, Math.max(1, groups.length));
      return;
    }
    if (groupIndex < groups.length) {
      const g = groups[groupIndex];
      const fn = () => drawWith(scene, g.objects, () => draw(dt, t));
      try {
        if (!compiledFor(fn)) {
          report.async('frames', 'groups', groupIndex + 0.5 * preShare(), groups.length);
          return;
        }
      } catch (e) {
        console.warn('[sandwake] warm compile', g.top?.name || g.top?.type, e);
        pre = null;
      }
      groupIndex++;
      try {
        fn();
      } catch (e) {
        console.warn('[sandwake] warm frame', g.top?.name || g.top?.type, e);
      }
      report.async('frames', 'groups', groupIndex, groups.length);
      return;
    }
    // The play HUD, painted under the cover (DOM and 2D canvases only, no WebGL draw), also
    // while the rock bakes still compile; before menus marks the title ready, so no tool that
    // waits for `#title.ready` sees it.
    if (rehearseLeft !== 0) {
      if (rehearseLeft < 0) {
        rehearseLeft = REHEARSE_FRAMES;
        endRehearsal = rehearseHud();
      }
      report.async('frames', 'quiet', (REHEARSE_FRAMES - rehearseLeft) / (REHEARSE_FRAMES + 3), 1);
      if (--rehearseLeft === 0) {
        endRehearsal?.();
        endRehearsal = null;
        quiet.reset();
      }
      return;
    }
    // The recorded rock bakes: wait, drawing only every WAIT_DRAW_S (so the GPU process stays
    // mostly free for the compile, while what streamed in meanwhile is still uploaded and the
    // quiet frames after the wait come quickly), then go on with the textures filled. This
    // stays before the title is marked ready, so `#title.ready` still appears just before the
    // hand-over.
    if (!bakesDone()) {
      if (!waitingBakes) {
        waitingBakes = true;
        report.enter('textures');
        report.say?.(BAKE_WAIT_LABEL);
      }
      if (sec() - lastWaitDraw > WAIT_DRAW_S) {
        lastWaitDraw = sec();
        draw(dt, t);
      }
      if (sec() - phaseAt > BAKE_CAP) flushBakes();
      return;
    }
    if (waitingBakes) {
      waitingBakes = false;
      report.enter('frames');
      setPhase('warm'); // the quiet cap counts from here
    }
    if (!nearTitleSent) {
      nearTitleSent = true;
      report.nearTitle?.();
    }
    const d0 = performance.now();
    draw(dt, t);
    if (warmQuiet.at.length < 12) warmQuiet.at.push([Math.round((sec() - phaseAt) * 1000), Math.round(performance.now() - d0)]);
    if (!progs.groups) progs.groups = nProgs();
    warmQuiet.frames++;
    const wi = { p: (renderer.info.programs || []).length, g: renderer.info.memory.geometries, x: renderer.info.memory.textures };
    if (warmLast) {
      if (wi.p !== warmLast.p) warmQuiet.breaks.programs++;
      if (wi.g !== warmLast.g) warmQuiet.breaks.geometries++;
      if (wi.x !== warmLast.x) warmQuiet.breaks.textures++;
    }
    warmLast = wi;
    const run = quiet.push(renderer.info);
    if (run >= 3 || sec() - phaseAt > QUIET_CAP) {
      if (run < 3) report.finish('frames', true, 'frames not quiet');
      warmQuiet.ms = Math.round((sec() - phaseAt) * 1000);
      report.note?.('warmQuiet', warmQuiet);
      report.async('frames', 'quiet', 1, 1);
      state.warmed = true;
      setPhase('settle');
    } else report.async('frames', 'quiet', REHEARSE_FRAMES + run, REHEARSE_FRAMES + 3);
  }

  /**
   * Show the play HUD under the cover: the HUD and chart systems' updates see the play mode
   * (only inside their own calls; the game stays on the title), so `#ui[data-mode=foot]` is
   * set, the compass and the minimap canvases draw (their 2D canvas programs compile here, not
   * after Begin); a temporary style shows every HUD element; the cover is made 0.5 %
   * see-through so the browser does not skip painting what lies under it. Returns the undo;
   * after it the HUD's next update puts `data-mode` back to the title. (The chart's update
   * also reveals the fog around First Camp, as the first play frame does at the same spot.)
   */
  function rehearseHud() {
    if (typeof document === 'undefined') return () => {};
    /** @type {Array<[any, Function]>} */
    const wrapped = [];
    for (const sys of [S.hud, S.map]) {
      if (!sys || typeof sys.update !== 'function') continue;
      const update = sys.update;
      wrapped.push([sys, update]);
      sys.update = function rehearse(dt, t) {
        const mode = ctx.state.mode;
        ctx.state.mode = 'foot';
        try {
          return update.call(this, dt, t);
        } finally {
          ctx.state.mode = mode;
        }
      };
    }
    if (!wrapped.length) return () => {};
    const style = document.createElement('style');
    style.textContent = REHEARSE_CSS;
    document.head.appendChild(style);
    const cover = document.getElementById('boot');
    if (cover) {
      cover.style.transition = 'none';
      cover.style.opacity = '0.995';
    }
    return () => {
      for (const [sys, update] of wrapped) sys.update = update;
      style.remove();
      if (cover) {
        cover.style.opacity = '';
        cover.style.transition = '';
      }
    };
  }
  let rehearseLeft = -1;
  /** @type {(() => void)|null} */
  let endRehearsal = null;

  let settleQuiet = false;
  /** @param {number} dt @param {number} t */
  /** Settle diagnostics for tools (`__sandwakeLoad.settle`): frames and what broke the quiet run. */
  const settle = { frames: 0, quietAt: -1, titleAt: -1, terrainAt: -1, breaks: { programs: 0, geometries: 0, textures: 0 } };
  let lastInfo = null;
  function settleFrame(dt, t) {
    // While only the saved spot's tiles are left, draw rarely: the workers get the machine.
    if (savedFrom < 0 || settleQuiet || sec() - lastWaitDraw > WAIT_DRAW_S) {
      lastWaitDraw = sec();
      draw(dt, t);
    }
    settle.frames++;
    const inf = { p: (renderer.info.programs || []).length, g: renderer.info.memory.geometries, x: renderer.info.memory.textures };
    if (lastInfo) {
      if (inf.p !== lastInfo.p) settle.breaks.programs++;
      if (inf.g !== lastInfo.g) settle.breaks.geometries++;
      if (inf.x !== lastInfo.x) settle.breaks.textures++;
    }
    lastInfo = inf;
    const titleReady = menusReady || !!document.getElementById('title')?.classList.contains('ready');
    const terrainReady = S.world?.terrain?.stats?.ready !== false;
    const late = savedFrom < 0 && sec() - phaseAt > TITLE_CAP;
    if (titleReady && settle.titleAt < 0) settle.titleAt = Math.round((sec() - phaseAt) * 1000);
    if (terrainReady && settle.terrainAt < 0) settle.terrainAt = Math.round((sec() - phaseAt) * 1000);
    const rest = ['caller', 'interface', 'audio'].every((id) => report.isDone(id));
    if (!settleQuiet && (savedFrom >= 0 || (titleReady && terrainReady && rest) || late) && savedDone()) {
      if (savedFrom >= 0) report.enter('frames');
      settleQuiet = true;
      allowTitle();
      settle.quietAt = Math.round((sec() - phaseAt) * 1000);
      quiet.reset();
      if (!(titleReady && terrainReady && rest) && sec() - savedWait - phaseAt > TITLE_CAP) report.finish('frames', true, 'title not ready');
    }
    if (settleQuiet) {
      const run = quiet.push(renderer.info);
      if (run >= 3 || sec() - savedWait - phaseAt > TITLE_CAP + QUIET_CAP) {
        lightsNeedShadows();
        progs.title = nProgs();
        report.note?.('programs', { ...progs, warmGroups: state.groups, textures: uploadTotal });
        report.note?.('warmCompile', warmCompile);
        report.note?.('settle', { ...settle, ms: Math.round((sec() - phaseAt) * 1000), terrainReady: S.world?.terrain?.stats?.ready ?? null });
        // Read-only live count, so tools can see whether play still compiles anything.
        report.note?.('programCount', () => (renderer.info.programs || []).length);
        if (saved) report.note?.('saved', { ready: saved.done, tiles: saved.total, waitedMs: Math.round(savedWait * 1000) });
        if (bakes.length) report.note?.('bakes', bakes.map((b) => b.timings()));
        report.async('frames', 'title', 1, 1);
        setPhase('done');
        report.complete();
      }
    }
  }

  /** @param {string} p */
  function setPhase(p) {
    state.phase = p;
    phaseAt = sec();
  }

  return {
    state,
    /** True while the preloader decides what is drawn. */
    get active() {
      return !disposed && state.phase !== 'done';
    },
    /**
     * Called once per frame by the loop after every system but `post` has updated.
     * @param {number} dt @param {number} t
     */
    frame(dt, t) {
      if (disposed || state.phase === 'done') return;
      holdTitle();
      if (!t0) t0 = performance.now();
      state.frames++;
      if (playing()) {
        // A tool (debug) or a click started play under the cover: hand over at once.
        allowTitle();
        endRehearsal?.();
        endRehearsal = null;
        flushBakes();
        report.complete();
        setPhase('done');
        return;
      }
      pollPump();
      if (report.failed?.()) return;
      if (state.phase === 'pump') {
        passes++;
        if (pumpDone()) {
          setPhase('compile');
          report.enter('shaders');
          startCompile();
        }
        return;
      }
      if (state.phase === 'compile') {
        pollCompile();
        if (report.isDone('shaders')) {
          progs.compiled = nProgs(); // programs when the compile phase ends (diagnostic)
          setPhase('warm');
          report.enter('frames');
        }
        return;
      }
      if (state.phase === 'warm') return warmFrame(dt, t);
      if (state.phase === 'settle') return settleFrame(dt, t);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      allowTitle();
      endRehearsal?.();
      endRehearsal = null;
      flushBakes();
      if (renderer.compileAsync !== compileAsync) renderer.compileAsync = compileAsync;
      tap.restore();
      rt?.dispose();
      rt = null;
    },
  };
}
