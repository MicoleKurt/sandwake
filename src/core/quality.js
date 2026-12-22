/**
 * Quality presets and the Auto preset. `ctx.quality` is a single plain object that is
 * mutated in place when the preset changes; `quality:change` is emitted afterwards.
 * @module core/quality
 */
import { device, tuneForDevice } from './device.js'; // device: mobile quality profile

/**
 * @typedef {Object} QualityValues
 * @property {string} preset          resolved preset name ('low'|'medium'|'high'|'ultra')
 * @property {string} name            alias of `preset` (the key the work-package specs read)
 * @property {boolean} auto           true while the Auto preset owns the choice
 * @property {number} renderScale     fraction of device pixels rendered
 * @property {number} maxPixelRatio   cap on devicePixelRatio * renderScale
 * @property {number} shadowMapSize   sun shadow map resolution (per cascade)
 * @property {number} shadowRange     half size of the area covered by sun shadow maps (outermost cascade), metres
 * @property {number[]} shadowCascades half sizes of the cascaded shadow boxes, finest first (world/shadows.js)
 * @property {number} aoSamples       screen-space AO samples per pixel (0 = off)
 * @property {number} shaftSamples    sun shaft march samples (used when sunShafts)
 * @property {number} viewDistance    terrain streaming radius and camera far plane, metres
 * @property {number} lodSplit        terrain quadtree split factor (higher = denser)
 * @property {number} particleBudget  max live particles
 * @property {boolean} bloom
 * @property {boolean} fxaa
 * @property {number} msaa            samples for the HDR scene target (0 = off)
 * @property {boolean} grain          film grain and vignette pass
 * @property {boolean} heatShimmer    midday horizon shimmer (storm/post coders)
 * @property {boolean} sunShafts
 * @property {number} textureSize     procedural ripple texture size
 */

/** @type {Record<string, Omit<QualityValues, 'preset'|'name'|'auto'>>} */
export const QUALITY_PRESETS = {
  low: {
    renderScale: 0.75,
    maxPixelRatio: 1,
    shadowMapSize: 1024,
    shadowRange: 90,
    viewDistance: 3200,
    lodSplit: 1.35,
    particleBudget: 600,
    bloom: false,
    fxaa: true,
    msaa: 0,
    grain: true,
    heatShimmer: false,
    sunShafts: false,
    shadowCascades: [90],
    aoSamples: 0,
    shaftSamples: 0,
    textureSize: 512,
  },
  medium: {
    renderScale: 1,
    maxPixelRatio: 1,
    shadowMapSize: 2048,
    shadowRange: 160,
    viewDistance: 5200,
    lodSplit: 1.6,
    particleBudget: 2000,
    bloom: true,
    fxaa: true,
    msaa: 0,
    grain: true,
    heatShimmer: false,
    sunShafts: false,
    shadowCascades: [40, 160],
    aoSamples: 0,
    shaftSamples: 0,
    textureSize: 1024,
  },
  high: {
    renderScale: 1,
    maxPixelRatio: 1.5,
    shadowMapSize: 2048,
    shadowRange: 320,
    viewDistance: 8000,
    lodSplit: 1.9,
    particleBudget: 4000,
    bloom: true,
    fxaa: false,
    msaa: 4,
    grain: true,
    heatShimmer: true,
    sunShafts: true,
    shadowCascades: [22, 100, 320],
    aoSamples: 12,
    shaftSamples: 24,
    textureSize: 1024,
  },
  ultra: {
    renderScale: 1,
    maxPixelRatio: 2,
    shadowMapSize: 2048,
    shadowRange: 400,
    viewDistance: 12000,
    lodSplit: 2.3,
    particleBudget: 8000,
    bloom: true,
    fxaa: false,
    msaa: 4,
    grain: true,
    heatShimmer: true,
    sunShafts: true,
    shadowCascades: [18, 80, 400],
    aoSamples: 16,
    shaftSamples: 48,
    textureSize: 1024,
  },
};

export const QUALITY_NAMES = ['low', 'medium', 'high', 'ultra', 'auto'];

/**
 * Live frame timing, written by core/engine.js around the animation loop and read by Auto
 * and tools/perf.mjs. Plain data so tests and tools can import it without a renderer.
 */
export const frameTiming = {
  /** Wall time between the starts of the last two frames, ms. */
  intervalMs: 0,
  /** CPU time of the last loop body (all systems, draw-call submission), ms. */
  cpuMs: 0,
  /** GPU time of the most recent frame whose timer query has resolved, ms. */
  gpuMs: 0,
  /** Count of GPU results so far (a consumer can tell a new sample from an old one). */
  gpuSeq: 0,
  /** True when EXT_disjoint_timer_query_webgl2 is available. */
  gpuTimer: false,
  /** Set false to stop issuing timer queries. */
  measureGpu: true,
  /** Frames drawn so far. */
  frame: 0,
  /** Unmasked renderer string when available ('' otherwise). */
  gpuName: '',
  /**
   * Recorder for tools/perf.mjs: while set, the engine appends every frame's interval and CPU
   * time and every GPU result. (Polling from a second rAF loop starves the browser task that
   * delivers timer-query results, so the tool records here and waits on a plain timer.)
   * @type {null | { iv: number[], cpu: number[], gpu: number[] }}
   */
  rec: null,
};


// ---------------------------------------------------------------------------------------
// Auto (scale/perf)

/**
 * The rungs Auto climbs, slowest machine first: a preset and the render scale it runs at.
 * Render-scale rungs are cheap to switch (a resize); preset rungs rebuild materials, so Auto
 * crosses them rarely. `cost` is the expected frame cost relative to the rung below (used to
 * predict headroom before stepping up; measured with tools/perf.mjs, docs/notes/scale-perf.md).
 * Once the game is loaded Auto only moves between the scales of the preset it loaded with
 * (`sessionLadder`): a preset change recompiles 40 to 60 programs in one frame, which froze the
 * game for up to 30 s. The preset it would rather have is remembered for the next load.
 */
export const AUTO_LADDER = [
  { preset: 'low', scale: 0.6, cost: 1 },
  { preset: 'low', scale: 0.67, cost: 1.2 },
  { preset: 'low', scale: 0.75, cost: 1.2 },
  { preset: 'low', scale: 0.85, cost: 1.25 },
  { preset: 'medium', scale: 0.85, cost: 1.45 },
  { preset: 'medium', scale: 1, cost: 1.3 },
  { preset: 'high', scale: 1, cost: 1.8 },
  { preset: 'ultra', scale: 1, cost: 1.3 },
];

/** Render scales Auto may use inside each preset while the game runs, softest first. */
export const SESSION_SCALES = {
  low: [0.6, 0.67, 0.75, 0.85],
  medium: [0.6, 0.7, 0.85, 1],
  high: [0.6, 0.7, 0.85, 1],
  ultra: [0.6, 0.7, 0.85, 1],
};

/**
 * The rungs of one play session: the loaded preset's scales with, at either end, the nearest
 * rung of the neighbouring preset. Reaching an end rung is a wish for the next load, never a
 * switch now (createQuality).
 * @param {string} preset
 * @param {{ below?: boolean, above?: boolean }} [ends] leave an end out once its wish is stored
 */
export function sessionLadder(preset, { below = true, above = true } = {}) {
  const scales = SESSION_SCALES[preset];
  const own = scales.map((scale, i) => ({ preset, scale, cost: i ? (scale / scales[i - 1]) ** 1.6 : 1 }));
  const first = AUTO_LADDER.findIndex((r) => r.preset === preset);
  const last = AUTO_LADDER.findLastIndex((r) => r.preset === preset);
  const out = [...own];
  if (below && first > 0) {
    out[0] = { ...out[0], cost: AUTO_LADDER[first].cost };
    out.unshift(AUTO_LADDER[first - 1]);
  }
  if (above && last < AUTO_LADDER.length - 1) out.push(AUTO_LADDER[last + 1]);
  return out;
}

/** Index in AUTO_LADDER of the rung of the same preset nearest in scale (what is remembered). */
const memoryRung = (r) => {
  let best = 0;
  let d = Infinity;
  AUTO_LADDER.forEach((q, i) => {
    const e = q.preset === r.preset ? Math.abs(q.scale - r.scale) : Infinity;
    if (e < d) {
      d = e;
      best = i;
    }
  });
  return best;
};

/** Auto tuning constants (seconds and milliseconds). */
export const AUTO = {
  /** Frame time Auto aims for on Low rungs (40 fps) and on Medium and above (55 fps). */
  targetLowMs: 25,
  targetMs: 1000 / 55,
  /** Step down when the rolling median is this much over the rung's target. */
  downBand: 1.15,
  /** Step up only when the predicted cost one rung up is under this share of its target. */
  upBand: 0.85,
  /** Rolling window for the median, seconds. */
  window: 3,
  /** Minimum samples in the window before any decision. */
  minSamples: 24,
  /** Wait after a scale change / a preset change / a disturbance before measuring again. */
  holdScale: 1.5,
  holdPreset: 4,
  holdDisturb: 1.5,
  /** First decision after this many seconds of clean samples (the "first seconds of play"). */
  firstLook: 2,
  /**
   * The GPU is not what is slow when its own time is under this share of the target: fewer pixels
   * would blur the picture and win nothing. After `cpuHold` seconds of it the lower preset is
   * wished for (which has less to do), if there is one.
   */
  gpuIdle: 0.6,
  cpuHold: 9,
  /** Seconds of steady headroom needed before stepping up. */
  upHold: 6,
  /** A rung Auto had to leave is not retried for this long (doubles each time, capped). */
  backoff: 45,
  backoffMax: 600,
  /** A frame interval above this (tab switch, load hitch, breakpoint) is a disturbance. */
  hitchMs: 250,
  /** Intervals within this factor of the display's own refresh are "pinned at vsync". */
  vsyncSlack: 1.1,
  /** Pinned with no timer, probe a rung up only when the refresh is at least this quick, ms. */
  probeMs: Infinity,
};

/**
 * What differs on a phone or tablet (docs/specs/mobile.md 6.4): 30 frames a second is a good
 * steady pace there, up-steps are slower because the GPU timer is usually missing, and a phone
 * held at 30 by its battery saver is not a sign of headroom.
 */
export const AUTO_MOBILE = Object.freeze({ targetLowMs: 33.4, targetMs: 33.4, upHold: 10, probeMs: 20 });

/**
 * Guess the starting rung from the GPU name: integrated and software GPUs start on Low.
 * @param {string} gpuName
 */
export function autoStartRung(gpuName) {
  const g = String(gpuName || '').toLowerCase();
  if (/swiftshader|llvmpipe|software|basic render/.test(g)) return 0;
  if (/intel|uhd|iris|mali|adreno|powervr|apple gpu|vega \d+ graphics|radeon\(tm\) graphics/.test(g)) return 2;
  return 5;
}

const median = (a) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[s.length >> 1];
};

/**
 * Pure Auto controller: feed it every frame, it answers with the rung to run.
 * Down-steps are quick (one window over target); up-steps need sustained headroom, a
 * predicted cost under the next rung's target and no recent failure there (hysteresis).
 * @param {{ start?: number, ladder?: typeof AUTO_LADDER, cfg?: Partial<typeof AUTO> }} [opts]
 */
export function createAutoTuner(opts = {}) {
  const ladder = opts.ladder ?? AUTO_LADDER;
  const cfg = { ...AUTO, ...(opts.cfg || {}) };
  let rung = Math.max(0, Math.min(ladder.length - 1, opts.start ?? autoStartRung('')));
  let clock = 0;
  let hold = cfg.holdPreset;
  let measuredFor = 0;
  let headroomFor = 0;
  let looked = false;
  /** Seconds slow with the GPU idle. */
  let cpuBound = 0;
  /** @type {{t: number, iv: number, cost: number, gpu: number}[]} */
  const samples = [];
  /** Earliest time each rung may be tried again, and its current backoff. */
  const blockedUntil = new Array(ladder.length).fill(0);
  const backoff = new Array(ladder.length).fill(cfg.backoff);
  let vsyncMs = Infinity;
  const target = (i) => (ladder[i].preset === 'low' ? cfg.targetLowMs : cfg.targetMs);
  const info = { state: 'warmup', rung, medMs: 0, costMs: 0, vsyncMs: 0 };

  function move(next, why) {
    const prev = rung;
    rung = next;
    hold = ladder[next].preset !== ladder[prev].preset ? cfg.holdPreset : cfg.holdScale;
    samples.length = 0;
    measuredFor = 0;
    headroomFor = 0;
    cpuBound = 0;
    info.rung = rung;
    info.state = why;
    return { rung, prev, why };
  }

  return {
    info,
    get rung() {
      return rung;
    },
    /** Something other than the GPU disturbed timing (pause, map, teleport, load): wait. */
    disturb(seconds = cfg.holdDisturb) {
      hold = Math.max(hold, seconds);
      samples.length = 0;
      measuredFor = 0;
      headroomFor = 0;
    },
    /**
     * @param {number} intervalMs wall time since the previous frame
     * @param {number|null} [costMs] GPU/CPU cost of the frame when known (timer query)
     * @param {number|null} [gpuMs] the GPU's part of it
     * @returns {null | { rung: number, prev: number, why: string }}
     */
    sample(intervalMs, costMs = null, gpuMs = null) {
      const dt = Math.min(intervalMs, cfg.hitchMs) / 1000;
      clock += dt;
      if (!(intervalMs > 0)) return null;
      if (intervalMs > cfg.hitchMs) {
        this.disturb();
        info.state = 'disturbed';
        return null;
      }
      if (intervalMs > 4) vsyncMs = Math.min(vsyncMs, intervalMs);
      if (hold > 0) {
        hold -= dt;
        info.state = 'hold';
        return null;
      }
      samples.push({ t: clock, iv: intervalMs, cost: costMs ?? -1, gpu: gpuMs ?? -1 });
      while (samples.length && samples[0].t < clock - cfg.window) samples.shift();
      measuredFor += dt;
      if (samples.length < cfg.minSamples || measuredFor < (looked ? 1 : cfg.firstLook)) {
        info.state = 'measuring';
        return null;
      }
      looked = true;
      const med = median(samples.map((s) => s.iv));
      const costs = samples.filter((s) => s.cost >= 0).map((s) => s.cost);
      // Cost: what the frame really takes. With a timer it is the GPU/CPU time (it can read
      // 6 ms while vsync holds the interval at 16.7); without one, the interval itself.
      const cost = costs.length >= samples.length * 0.5 ? Math.max(median(costs), 0) : med;
      const pinned = med <= vsyncMs * cfg.vsyncSlack;
      info.medMs = med;
      info.costMs = cost;
      info.vsyncMs = Number.isFinite(vsyncMs) ? vsyncMs : 0;
      info.state = 'steady';
      // Too slow: the player sees the interval, so that decides (a missed vsync counts), as
      // long as the measured cost agrees (an interval stretched by something else is not a
      // reason to lower the picture).
      const over = target(rung) * cfg.downBand;
      const slow = med > over && (!costs.length || cost > over * 0.8);
      const gpus = slow ? samples.filter((s) => s.gpu >= 0).map((s) => s.gpu) : [];
      const pixels = gpus.length < samples.length * 0.5 || median(gpus) > target(rung) * cfg.gpuIdle;
      if (slow && !pixels) {
        info.state = 'cpu';
        headroomFor = 0;
        cpuBound += dt;
        if (cpuBound < cfg.cpuHold || rung === 0 || ladder[0].preset === ladder[rung].preset) return null;
        return move(0, 'down');
      }
      cpuBound = 0;
      if (rung > 0 && slow) {
        const failed = rung;
        backoff[failed] = Math.min(cfg.backoffMax, blockedUntil[failed] > 0 ? backoff[failed] * 2 : cfg.backoff);
        blockedUntil[failed] = clock + backoff[failed];
        return move(rung - 1, 'down');
      }
      if (rung >= ladder.length - 1 || clock < blockedUntil[rung + 1]) {
        headroomFor = 0;
        return null;
      }
      // Headroom: predicted cost one rung up under its target. Pinned at vsync with no timer,
      // the true cost is unknown: probe (the backoff above stops a failed probe repeating).
      const known = costs.length || !pinned;
      const predicted = cost * ladder[rung + 1].cost;
      const room = known ? predicted < target(rung + 1) * cfg.upBand : vsyncMs <= cfg.probeMs;
      headroomFor = room ? headroomFor + dt : 0;
      if (headroomFor >= cfg.upHold) return move(rung + 1, 'up');
      return null;
    },
  };
}

const AUTO_STORE = 'sandwake.auto.v1';

function loadAutoMemory() {
  try {
    const raw = globalThis.localStorage?.getItem(AUTO_STORE);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveAutoMemory(rung, gpu) {
  try {
    globalThis.localStorage?.setItem(AUTO_STORE, JSON.stringify({ rung, gpu }));
  } catch {
    // Private mode: Auto starts from its guess next time.
  }
}

/** Short player-facing name of a rung, for the toast and the settings readout. */
export function rungLabel(r) {
  const name = r.preset[0].toUpperCase() + r.preset.slice(1);
  return r.scale < 1 ? `${name}, ${Math.round(r.scale * 100)}% resolution` : name;
}

/**
 * Create `ctx.quality` and its controller. Call `update(dt)` every frame with the raw
 * (unclamped) frame time. On Auto the controller measures from the first seconds of play
 * and keeps a rolling median afterwards, moving one render scale at a time inside the preset it
 * loaded with; a preset it would rather have is kept for the next load. See `sessionLadder`.
 * Events: `quality:change` (preset rebuilt), `quality:scale` (render scale only), and a
 * `ui:toast` when Auto changes something during play.
 * On a phone or tablet the start comes from the device tier, the targets from `AUTO_MOBILE`, and
 * Auto never wishes for a preset above `profile.autoCeiling`.
 * @param {{ settings: import('./settings.js').Settings, events: import('./events.js').EventBus,
 *   profile?: typeof device }} deps `profile` is replaced in tests only
 */
export function createQuality({ settings, events, profile = device }) {
  /** @type {QualityValues & { autoInfo?: any }} */
  const values = /** @type {any} */ ({ preset: 'medium', name: 'medium', auto: false });
  /** @type {ReturnType<typeof createAutoTuner> | null} */
  let tuner = null;
  let playing = false;
  let paused = false;
  let mapOpen = false;

  function apply(name, auto, scale) {
    Object.assign(values, QUALITY_PRESETS[name], { preset: name, name, auto });
    if (scale !== undefined) values.renderScale = scale;
    tuneForDevice(values, profile); // device: phone and tablet values (docs/specs/mobile.md 6.3)
    events.emit('quality:change', values);
  }

  function applyRung(rung, announce) {
    if (rung.preset !== values.preset || !values.auto) apply(rung.preset, true, rung.scale);
    else if (rung.scale !== values.renderScale) {
      values.renderScale = rung.scale;
      events.emit('quality:scale', values);
    }
    if (announce && playing) events.emit('ui:toast', { text: `Graphics adjusted: ${rungLabel(rung)}` });
    if (typeof console !== 'undefined' && globalThis.location?.search?.includes('debug=1')) console.log(`[quality] auto: ${rungLabel(rung)}`);
  }

  /** True while Auto's start rung is a guess made before the GPU was known. */
  let guessPending = false;
  let ladder = AUTO_LADDER;
  let ends = { below: true, above: true };
  /** A wish for another preset is stored for the next load. */
  let wished = false;
  /** Put the tuner on the session ladder of `rung`'s preset, at its scale. */
  function tuneAt(rung) {
    if (profile.mobile && rung.preset === profile.autoCeiling) ends = { ...ends, above: false };
    ladder = sessionLadder(rung.preset, ends);
    let start = 0;
    ladder.forEach((r, i) => {
      if (r.preset === rung.preset && (ladder[start].preset !== rung.preset || Math.abs(r.scale - rung.scale) < Math.abs(ladder[start].scale - rung.scale))) start = i;
    });
    tuner = createAutoTuner({ start, ladder, cfg: profile.mobile ? AUTO_MOBILE : undefined });
    values.autoInfo = tuner.info;
  }
  /** Load-time choice: the only place Auto may pick a preset. */
  function startAt(r) {
    ends = { below: true, above: true };
    wished = false;
    tuneAt(AUTO_LADDER[r]);
    applyRung(AUTO_LADDER[r], false);
  }
  /** One decision of the tuner. */
  function decide(d) {
    const rung = ladder[d.rung];
    if (rung.preset === values.preset) {
      applyRung(rung, true);
      // A wish for another preset outlives the scale steps that follow it.
      if (!wished) saveAutoMemory(memoryRung(rung), frameTiming.gpuName);
      return;
    }
    const down = d.why === 'down';
    saveAutoMemory(memoryRung(rung), frameTiming.gpuName);
    wished = true;
    ends = down ? { below: false, above: false } : { ...ends, above: false };
    if (down && playing) events.emit('ui:toast', { text: `${rungLabel({ preset: rung.preset, scale: 1 })} graphics from the next start` });
    tuneAt({ preset: values.preset, scale: values.renderScale });
  }
  function startAuto() {
    const mem = loadAutoMemory();
    const gpu = frameTiming.gpuName;
    const known = mem && Number.isInteger(mem.rung) && mem.rung >= 0 && mem.rung < AUTO_LADDER.length && (!gpu || mem.gpu === gpu);
    guessPending = !known && !gpu;
    if (profile.mobile) {
      const top = AUTO_LADDER.findLastIndex((r) => r.preset === profile.autoCeiling);
      return startAt(Math.min(known ? mem.rung : profile.autoStartRung, top));
    }
    const start = known ? mem.rung : autoStartRung(gpu);
    startAt(start);
  }

  function fromSetting(name) {
    if (name === 'auto' || !QUALITY_PRESETS[name]) startAuto();
    else {
      tuner = null;
      delete values.autoInfo;
      apply(name, false);
    }
  }

  // `?quality=low|medium|high|ultra` pins a preset for this page load (screenshot harness,
  // reviewers); it does not change the saved setting.
  const urlPreset = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('quality') : null;
  if (urlPreset && QUALITY_PRESETS[urlPreset]) {
    apply(urlPreset, false);
  } else {
    fromSetting(settings.get('quality'));
  }
  const offs = [
    settings.on('quality', (v) => fromSetting(v)),
    events.on('game:start', () => {
      playing = true;
      tuner?.disturb(3);
    }),
    events.on('game:pause', () => (paused = true)),
    events.on('game:resume', () => {
      paused = false;
      tuner?.disturb(1.5);
    }),
    events.on('map:open', () => (mapOpen = true)),
    events.on('map:close', () => {
      mapOpen = false;
      tuner?.disturb(1.5);
    }),
    events.on('player:teleport', () => tuner?.disturb(3)),
    // core/engine.js names the GPU right after this controller is created and before any
    // system is built: a first guess made without it is replaced at no rebuild cost.
    events.on('render:gpu', (name) => {
      if (profile.mobile) {
        // The engine has probed the device by now: choose again with the real tier, whose
        // clamps also apply to a preset the player picked. Nothing is built yet.
        if (tuner) startAuto();
        else apply(values.preset, false);
        return;
      }
      if (!tuner || !guessPending) return;
      guessPending = false;
      const mem = loadAutoMemory();
      const start = mem && mem.gpu === name && Number.isInteger(mem.rung) && mem.rung >= 0 && mem.rung < AUTO_LADDER.length ? mem.rung : autoStartRung(name);
      startAt(start);
    }),
  ];
  const onVis = () => tuner?.disturb(2);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis);

  let gpuSeq = -1;
  return {
    values,
    /** The live Auto tuner (null on a manual preset). */
    get tuner() {
      return tuner;
    },
    /** @param {number} dt raw (unclamped) frame time, seconds */
    update(dt) {
      if (!tuner) return;
      if (paused || mapOpen || (typeof document !== 'undefined' && document.hidden)) {
        tuner.disturb(0.5);
        return;
      }
      // GPU cost when a fresh timer result exists; the CPU side of the loop bounds it below.
      let cost = null;
      let gpu = null;
      if (frameTiming.gpuTimer && frameTiming.gpuSeq !== gpuSeq) {
        gpuSeq = frameTiming.gpuSeq;
        gpu = frameTiming.gpuMs;
        cost = Math.max(gpu, frameTiming.cpuMs);
      }
      const d = tuner.sample(dt * 1000, cost, gpu);
      if (d) decide(d);
    },
    dispose() {
      for (const off of offs) off();
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis);
    },
  };
}
