/**
 * Quality presets and the Auto preset. `ctx.quality` is a single plain object that is
 * mutated in place when the preset changes; `quality:change` is emitted afterwards.
 * @module core/quality
 */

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

const AUTO_START = 'medium';
const AUTO_WARMUP = 2;
const AUTO_WINDOW = 3;

/**
 * Create `ctx.quality` and its controller. Call `update(dt)` every frame (Auto measures
 * the average frame time in 3 s windows: steps up from Medium while holding 60 fps, steps
 * down when slow, then settles).
 * @param {{ settings: import('./settings.js').Settings, events: import('./events.js').EventBus }} deps
 */
export function createQuality({ settings, events }) {
  /** @type {QualityValues} */
  const values = /** @type {any} */ ({ preset: 'medium', name: 'medium', auto: false });
  let autoState = 'off'; // 'off' | 'measuring' | 'done'
  let timer = 0;
  let frames = 0;
  let total = 0;
  let triedUp = false;

  function apply(name, auto) {
    Object.assign(values, QUALITY_PRESETS[name], { preset: name, name, auto });
    events.emit('quality:change', values);
  }

  function fromSetting(name) {
    if (name === 'auto' || !QUALITY_PRESETS[name]) {
      autoState = 'measuring';
      timer = -AUTO_WARMUP;
      frames = 0;
      total = 0;
      triedUp = false;
      apply(AUTO_START, true);
    } else {
      autoState = 'off';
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
  const off = settings.on('quality', (v) => fromSetting(v));

  return {
    values,
    /** @param {number} dt raw (unclamped) frame time, seconds */
    update(dt) {
      if (autoState !== 'measuring') return;
      // A long frame (background tab, load hitch) is not a performance sample: restart
      // the window with a fresh warm-up instead of judging the GPU by it.
      if (dt > 0.1) {
        timer = -AUTO_WARMUP;
        frames = 0;
        total = 0;
        return;
      }
      timer += dt;
      if (timer < 0) return;
      frames++;
      total += dt;
      if (timer < AUTO_WINDOW) return;
      const avgMs = (total / Math.max(1, frames)) * 1000;
      timer = 0;
      frames = 0;
      total = 0;
      const cur = values.preset;
      if (cur === 'medium' && avgMs < 18 && !triedUp) {
        triedUp = true;
        apply('high', true);
        timer = -AUTO_WARMUP; // let the rebuild hitch from this change pass before measuring
      } else if (cur === 'high' && avgMs > 22) {
        apply('medium', true);
        autoState = 'done';
      } else if (cur === 'medium' && avgMs > 28) {
        apply('low', true);
        autoState = 'done';
      } else {
        autoState = 'done';
      }
    },
    dispose() {
      off();
    },
  };
}
