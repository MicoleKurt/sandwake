/**
 * Device profile (docs/specs/mobile.md sections 1, 6 and 7): what kind of machine this is
 * (phone, tablet, desktop; touch or not), the mobile quality numbers and pixel budget, the
 * renderer capability probe and the forced-fallback flags.
 *
 * Pure functions plus one singleton, `device`, built once at import. Imports cleanly in Node
 * (every browser global is guarded), so the pure parts are unit tested without a DOM.
 * On a PC with no touch screen nothing here changes the game: `device.mobile` is false,
 * `tuneForDevice` returns at once and the engine keeps its own pixel-ratio formula.
 * @module core/device
 */

/**
 * @typedef {'low'|'mid'|'high'} Tier
 * @typedef {'phone'|'tablet'|'desktop'} ScreenClass
 * @typedef {{ touch: boolean|null, device: string|null, safe: [number, number, number, number]|null,
 *   caps: Set<string>, debug: boolean }} Flags
 * @typedef {{ ua?: string, platform?: string, maxTouchPoints?: number, coarse?: boolean, hoverNone?: boolean,
 *   anyFine?: boolean, dpr?: number, screenW?: number, screenH?: number, innerW?: number, innerH?: number,
 *   cores?: number, memoryGB?: number|null, standalone?: boolean, flags?: Partial<Flags>, gpuName?: string }} Env
 * @typedef {{ touch: boolean, touchFirst: boolean, mobile: boolean, os: string, browser: string,
 *   screen: ScreenClass, tier: Tier, standalone: boolean, dpr: number, cores: number, memoryGB: number|null }} Profile
 */

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Rendered-pixel budgets in megapixels (spec 6.2). */
export const PIXEL_BUDGET = Object.freeze({
  phone: Object.freeze({ low: 0.6, mid: 0.9, high: 1.5 }),
  tablet: Object.freeze({ low: 0.8, mid: 1.2, high: 2.0 }),
});

/**
 * Mobile values written over the desktop preset of the same name (spec 6.3). Fields that
 * are not listed keep the desktop value.
 */
export const MOBILE_QUALITY = Object.freeze({
  low: Object.freeze({
    shadowMapSize: 1024, shadowCascades: Object.freeze([70]), shadowRange: 70, viewDistance: 3000, lodSplit: 1.3,
    particleBudget: 400, bloom: false, fxaa: true, msaa: 0, grain: true, heatShimmer: false,
    sunShafts: false, shaftSamples: 0, aoSamples: 0, textureSize: 512,
  }),
  medium: Object.freeze({
    shadowMapSize: 1024, shadowCascades: Object.freeze([36, 150]), shadowRange: 150, viewDistance: 4400, lodSplit: 1.5,
    particleBudget: 1200, bloom: true, fxaa: true, msaa: 0, grain: true, heatShimmer: false,
    sunShafts: false, shaftSamples: 0, aoSamples: 0, textureSize: 1024,
  }),
  high: Object.freeze({
    shadowMapSize: 1536, shadowCascades: Object.freeze([24, 110]), shadowRange: 110, viewDistance: 6500, lodSplit: 1.75,
    particleBudget: 2500, bloom: true, fxaa: true, msaa: 0, grain: true, heatShimmer: true,
    sunShafts: false, shaftSamples: 0, aoSamples: 8, textureSize: 1024,
  }),
  ultra: Object.freeze({
    shadowMapSize: 2048, shadowCascades: Object.freeze([22, 100, 320]), shadowRange: 320, viewDistance: 8000, lodSplit: 1.9,
    particleBudget: 4000, bloom: true, fxaa: true, msaa: 0, grain: true, heatShimmer: true,
    sunShafts: true, shaftSamples: 24, aoSamples: 12, textureSize: 1024,
  }),
});

/** Names accepted by `?caps=` (spec 7.3). */
export const CAP_FLAGS = Object.freeze([
  'nohdr', 'nomsaa', 'noreversez', 'nofloatlinear', 'mediump', 'tex4096', 'tex2048',
  'units16', 'uniforms224', 'workers1', 'workers2', 'lowmem',
]);

const DEVICE_CLASSES = Object.freeze({
  'phone-low': { screen: 'phone', tier: 'low', mobile: true },
  'phone-mid': { screen: 'phone', tier: 'mid', mobile: true },
  'phone-high': { screen: 'phone', tier: 'high', mobile: true },
  'tablet-mid': { screen: 'tablet', tier: 'mid', mobile: true },
  'tablet-high': { screen: 'tablet', tier: 'high', mobile: true },
  desktop: { screen: 'desktop', tier: 'mid', mobile: false },
});

/**
 * Read the URL flags (spec 1.5). Pure.
 * @param {string} search `location.search`
 * @returns {Flags}
 */
export function parseFlags(search) {
  /** @type {Flags} */
  const flags = { touch: null, device: null, safe: null, caps: new Set(), debug: false };
  let params;
  try {
    params = new URLSearchParams(search || '');
  } catch {
    return flags;
  }
  const t = params.get('touch');
  if (t === '1') flags.touch = true;
  else if (t === '0') flags.touch = false;
  const d = params.get('device');
  if (d && Object.prototype.hasOwnProperty.call(DEVICE_CLASSES, d)) flags.device = d;
  const s = params.get('safe');
  if (s) {
    const n = s.split(',').map((v) => Number(v));
    if (n.length === 4 && n.every((v) => Number.isFinite(v) && v >= 0 && v <= 400)) flags.safe = /** @type {any} */ (n);
  }
  const c = params.get('caps');
  if (c) for (const name of c.split(',')) if (CAP_FLAGS.includes(name.trim())) flags.caps.add(name.trim());
  flags.debug = params.get('debug') === '1';
  return flags;
}

/**
 * GPU family and model number from a renderer string.
 * @param {string} name
 * @returns {{ name: string, family: string, model: number, series: string }}
 */
export function parseGpu(name) {
  const raw = String(name || '');
  const g = raw.toLowerCase();
  let family = 'other';
  let model = 0;
  let series = '';
  if (/swiftshader|llvmpipe|software|basic render/.test(g)) family = 'software';
  else if (/adreno/.test(g)) {
    family = 'adreno';
    model = Number(/adreno[^0-9]*(\d{3,4})/.exec(g)?.[1] ?? 0);
  } else if (/mali|immortalis/.test(g)) {
    family = 'mali';
    const m = /(immortalis)|mali-?\s*([gt])(\d{2,3})/.exec(g);
    if (m?.[1]) series = 'immortalis';
    else if (m) {
      series = `${m[2]}${m[3]}`;
      model = Number(m[3]);
    }
  } else if (/powervr/.test(g)) family = 'powervr';
  else if (/apple/.test(g)) family = 'apple';
  else if (/intel/.test(g)) family = 'intel';
  else if (/nvidia|geforce|rtx|gtx/.test(g)) family = 'nvidia';
  else if (/amd|radeon/.test(g)) family = 'amd';
  return { name: raw, family, model, series };
}

const MALI_LOW = new Set(['g31', 'g51', 'g52', 'g57', 'g71', 'g72']);
const MALI_HIGH = new Set(['g710', 'g715', 'g720', 'g615']);

/**
 * Performance tier (spec 1.4): a starting guess only; Auto corrects it by measurement.
 * @param {{ os: string, cores: number, memoryGB: number|null }} p
 * @param {string} [gpuName]
 * @returns {Tier}
 */
export function tierFor(p, gpuName = '') {
  const gpu = parseGpu(gpuName);
  if (gpu.family === 'software') return 'low';
  if (p.memoryGB !== null && p.memoryGB !== undefined && p.memoryGB <= 2) return 'low';
  if (p.os === 'android' && p.cores <= 4) return 'low';
  if (gpu.family === 'powervr') return 'low';
  if (gpu.family === 'adreno' && gpu.model > 0 && gpu.model < 610) return 'low';
  if (gpu.family === 'mali' && (gpu.series.startsWith('t') || MALI_LOW.has(gpu.series))) return 'low';
  if (gpu.family === 'adreno' && gpu.model >= 730) return 'high';
  if (gpu.family === 'mali' && (gpu.series === 'immortalis' || MALI_HIGH.has(gpu.series))) return 'high';
  if (p.os === 'ipados' && p.cores >= 8) return 'high';
  return 'mid';
}

/**
 * Classify a device from plain data (spec 1.2). Pure.
 * @param {Env} env
 * @returns {Profile}
 */
export function classifyDevice(env) {
  const ua = String(env.ua || '');
  const maxTouchPoints = env.maxTouchPoints || 0;
  const touch = maxTouchPoints > 0;
  const touchFirst = touch && !!env.coarse;
  let os = 'other';
  if (/iPhone|iPod/.test(ua)) os = 'ios';
  else if (/iPad/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1)) os = 'ipados';
  else if (/Android/.test(ua)) os = 'android';
  else if (/Windows/.test(ua)) os = 'windows';
  else if (/Macintosh|Mac OS X/.test(ua)) os = 'mac';
  else if (/Linux|X11|CrOS/.test(ua)) os = 'linux';
  // "Desktop site" on Android (the default on many tablets) hides the word Android; a Linux
  // browser whose first pointer is a finger, and that is not a Chromebook, is one of those.
  if (os === 'linux' && touchFirst && maxTouchPoints > 1 && !/CrOS/.test(ua)) os = 'android';
  let browser = 'other';
  if (/SamsungBrowser/.test(ua)) browser = 'samsung';
  else if (/Firefox|FxiOS/.test(ua)) browser = 'firefox';
  else if (/Chrome|CriOS|Chromium/.test(ua)) browser = 'chrome';
  else if (/Safari/.test(ua)) browser = 'safari';
  let mobile = touchFirst && (os === 'ios' || os === 'ipados' || os === 'android');
  const short = Math.min(env.screenW || env.innerW || 0, env.screenH || env.innerH || 0);
  /** @type {ScreenClass} */
  let screen = mobile ? (short < 600 ? 'phone' : 'tablet') : 'desktop';
  const cores = env.cores || 4;
  const memoryGB = env.memoryGB ?? null;
  let tier = tierFor({ os, cores, memoryGB }, env.gpuName || '');
  const forced = env.flags?.device ? DEVICE_CLASSES[env.flags.device] : null;
  if (forced) {
    screen = /** @type {ScreenClass} */ (forced.screen);
    tier = /** @type {Tier} */ (forced.tier);
    mobile = forced.mobile;
  }
  if (env.flags?.caps?.has?.('lowmem')) tier = 'low';
  return { touch, touchFirst, mobile, os, browser, screen, tier, standalone: !!env.standalone, dpr: env.dpr || 1, cores, memoryGB };
}

/**
 * Where Auto starts on a phone or tablet, as an index of `AUTO_LADDER` (core/quality.js):
 * weak devices on Low at 0.6, most on Low at 0.75, strong ones on Medium at 0.85.
 * @param {string} tier
 */
export function startRungFor(tier) {
  return tier === 'low' ? 0 : tier === 'high' ? 4 : 2;
}

/**
 * The highest preset Auto may choose by itself on a phone or tablet. Each preset up costs
 * memory (High bakes the Waker's hide at four times the size), and a phone that runs out loses
 * the page, not some frames. A player can still pick a higher preset in the settings.
 * @param {{ tier: string, screen: string }} profile @returns {'low'|'medium'|'high'}
 */
export function autoCeilingFor({ tier, screen }) {
  if (tier === 'low') return 'low';
  return tier === 'high' && screen === 'tablet' ? 'high' : 'medium';
}

/**
 * Worker budget (spec 7.2 row 12). A desktop has no limit of its own (Infinity).
 * @param {{ mobile: boolean, tier: string, screen: string, force?: Set<string> }} profile
 * @param {'terrain'|'map'} kind
 */
export function workersFor(profile, kind) {
  if (profile.force?.has('workers1')) return 1;
  if (profile.force?.has('workers2')) return 2;
  if (!profile.mobile) return Infinity;
  if (profile.tier === 'low') return 1;
  if (profile.screen === 'tablet') return 2;
  return kind === 'terrain' ? 2 : 1;
}

/**
 * Internal pixel ratio for a mobile profile (spec 6.2): a budget of rendered pixels, with the
 * render scale multiplying AFTER the cap, so every Auto rung renders a different picture on
 * a high-density screen.
 * @param {number} w viewport width, CSS px @param {number} h viewport height, CSS px
 * @param {number} scale `quality.renderScale * settings.renderScale`
 * @param {{ screen: string, tier: string, dpr: number }} profile
 * @returns {number}
 */
export function pixelRatioFor(w, h, scale, profile) {
  const dpr = Math.max(0.5, profile.dpr || 1);
  const table = PIXEL_BUDGET[profile.screen === 'tablet' ? 'tablet' : 'phone'];
  const budget = (table[profile.tier] ?? table.mid) * 1e6;
  const cap = clamp(Math.sqrt(budget / Math.max(1, w * h)), 1, Math.max(1, Math.min(dpr, 2)));
  return clamp(cap * (Number.isFinite(scale) && scale > 0 ? scale : 1), 0.5, dpr);
}

/**
 * Write the mobile values over a freshly applied preset (spec 6.3). Does nothing on a
 * desktop profile unless a test flag asks (`nomsaa`, `lowmem`).
 * @template {Record<string, any>} T
 * @param {T} values `ctx.quality`, mutated in place
 * @param {{ mobile: boolean, tier: string, screen?: string, dpr?: number, force?: Set<string>,
 *   viewport?: { w: number, h: number }, caps?: { maxTextureSize?: number } }} [profile]
 * @returns {T}
 */
export function tuneForDevice(values, profile = device) {
  const force = profile.force;
  if (profile.mobile) {
    const m = MOBILE_QUALITY[values.preset] ?? MOBILE_QUALITY[values.name];
    if (m) {
      Object.assign(values, m, { shadowCascades: [...m.shadowCascades] });
      const vp = profile.viewport;
      if (vp && vp.w > 0 && vp.h > 0) values.maxPixelRatio = pixelRatioFor(vp.w, vp.h, 1, /** @type {any} */ (profile));
    }
  }
  if (force?.has('nomsaa') && values.msaa) {
    values.msaa = 0;
    values.fxaa = true;
  }
  const lowTier = (profile.mobile && profile.tier === 'low') || !!force?.has('lowmem');
  if (lowTier) {
    values.shadowMapSize = Math.min(values.shadowMapSize, 1024);
    if (Array.isArray(values.shadowCascades) && values.shadowCascades.length > 2) {
      // Keep the finest and the widest box, so the reach stays what the preset asked for.
      values.shadowCascades = [values.shadowCascades[0], values.shadowCascades[values.shadowCascades.length - 1]];
    }
    if (values.msaa) {
      values.msaa = 0;
      values.fxaa = true;
    }
  }
  const maxTex = profile.caps?.maxTextureSize;
  if (maxTex && (profile.mobile || force?.has('tex4096') || force?.has('tex2048'))) {
    values.shadowMapSize = Math.min(values.shadowMapSize, maxTex);
    values.textureSize = Math.min(values.textureSize, maxTex);
  }
  return values;
}

// ---------------------------------------------------------------------------------------
// The singleton
// ---------------------------------------------------------------------------------------

const hasWindow = typeof window !== 'undefined' && typeof document !== 'undefined';

function media(q) {
  try {
    return hasWindow && typeof window.matchMedia === 'function' ? window.matchMedia(q).matches : false;
  } catch {
    return false;
  }
}

/** Gather the environment once (spec 1.2). @returns {Env} */
function gatherEnv() {
  if (!hasWindow) return { flags: parseFlags('') };
  const nav = /** @type {any} */ (window.navigator ?? {});
  return {
    ua: nav.userAgent || '',
    platform: nav.platform || '',
    maxTouchPoints: nav.maxTouchPoints || 0,
    coarse: media('(pointer: coarse)'),
    hoverNone: media('(hover: none)'),
    anyFine: media('(any-pointer: fine)'),
    dpr: window.devicePixelRatio || 1,
    screenW: window.screen?.width || window.innerWidth || 0,
    screenH: window.screen?.height || window.innerHeight || 0,
    innerW: window.innerWidth || 0,
    innerH: window.innerHeight || 0,
    cores: nav.hardwareConcurrency || 4,
    memoryGB: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : null,
    standalone: media('(display-mode: standalone), (display-mode: fullscreen)') || nav.standalone === true,
    flags: parseFlags(window.location?.search || ''),
  };
}

// three.js texture constants, by value, so this module needs no import (r187).
const NEAREST = 1003;
const FLOAT = 1015;
const HALF_FLOAT = 1016;

function createDevice() {
  const env = gatherEnv();
  const flags = /** @type {Flags} */ (env.flags);
  const profile = classifyDevice(env);
  /** @type {Set<() => void>} */
  const listeners = new Set();
  let probed = false;
  /** @type {HTMLElement|null} */
  let safeProbe = null;

  const dev = {
    ...profile,
    flags,
    gpu: { name: '', family: 'other', model: 0 },
    /** @type {Record<string, any>} */
    caps: { memoryClass: profile.tier },
    force: flags.caps,
    viewport: { w: env.innerW || 0, h: env.innerH || 0, orient: (env.innerW || 0) >= (env.innerH || 0) ? 'landscape' : 'portrait' },
    safe: { top: 0, right: 0, bottom: 0, left: 0 },
    autoStartRung: startRungFor(profile.tier),
    autoCeiling: autoCeilingFor(profile),
    /** @param {number} w @param {number} h @param {number} scale */
    pixelRatioFor(w, h, scale) {
      return pixelRatioFor(w, h, scale, dev);
    },
    /** @param {'terrain'|'map'} kind */
    workers(kind) {
      return workersFor(dev, kind);
    },
    /**
     * Read the GL context once: GPU name, capabilities, tier. Idempotent.
     * @param {any} renderer a THREE.WebGLRenderer
     */
    probe(renderer) {
      if (probed || !renderer) return dev;
      const gl = renderer.getContext?.();
      if (!gl) return dev;
      probed = true;
      const ext = (n) => {
        try {
          return gl.getExtension(n);
        } catch {
          return null;
        }
      };
      let name = '';
      try {
        const dbg = ext('WEBGL_debug_renderer_info');
        name = String((dbg && gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) || gl.getParameter(gl.RENDERER) || '');
      } catch {
        name = '';
      }
      const gpu = parseGpu(name);
      dev.gpu = { name: gpu.name, family: gpu.family, model: gpu.model };
      const num = (p) => {
        try {
          return Number(gl.getParameter(p)) || 0;
        } catch {
          return 0;
        }
      };
      const halfExt = !!(ext('EXT_color_buffer_half_float') || ext('EXT_color_buffer_float'));
      let halfOk = halfExt;
      if (halfExt) {
        // Confirm with a small RGBA16F framebuffer (some drivers list the extension and fail).
        try {
          const tex = gl.createTexture();
          const fb = gl.createFramebuffer();
          const prevTex = gl.getParameter(gl.TEXTURE_BINDING_2D);
          const prevFb = gl.getParameter(gl.FRAMEBUFFER_BINDING);
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 4, 4, 0, gl.RGBA, gl.HALF_FLOAT, null);
          gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
          halfOk = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
          gl.bindFramebuffer(gl.FRAMEBUFFER, prevFb);
          gl.bindTexture(gl.TEXTURE_2D, prevTex);
          gl.deleteFramebuffer(fb);
          gl.deleteTexture(tex);
          // Both bindings are back as three.js left them. Never renderer.resetState() here: it
          // also switches reversed depth off, for good.
        } catch {
          halfOk = false;
        }
      }
      let highp = true;
      try {
        highp = (gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT)?.precision ?? 0) >= 23;
      } catch {
        highp = true;
      }
      const aniso = ext('EXT_texture_filter_anisotropic');
      const caps = {
        halfFloatColor: halfOk,
        floatColor: !!ext('EXT_color_buffer_float'),
        floatLinear: !!ext('OES_texture_float_linear'),
        reverseZ: !!ext('EXT_clip_control'),
        fragmentHighp: highp,
        maxTextureSize: num(gl.MAX_TEXTURE_SIZE),
        max3DTextureSize: num(gl.MAX_3D_TEXTURE_SIZE),
        maxRenderbufferSize: num(gl.MAX_RENDERBUFFER_SIZE),
        maxSamples: num(gl.MAX_SAMPLES),
        maxFragmentTextures: num(gl.MAX_TEXTURE_IMAGE_UNITS),
        maxVertexTextures: num(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS),
        maxCombinedTextures: num(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS),
        maxFragmentUniformVectors: num(gl.MAX_FRAGMENT_UNIFORM_VECTORS),
        maxVertexUniformVectors: num(gl.MAX_VERTEX_UNIFORM_VECTORS),
        anisotropy: aniso ? num(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1 : 1,
        timerQuery: !!ext('EXT_disjoint_timer_query_webgl2'),
        parallelCompile: !!ext('KHR_parallel_shader_compile'),
        memoryClass: 'mid',
      };
      // Tier, now that the GPU is known (a ?device= class or `lowmem` keeps its own).
      if (!flags.device) dev.tier = tierFor(dev, name);
      // Forced fallbacks (spec 7.3): every reader then sees the forced value.
      const f = dev.force;
      if (f.has('lowmem')) dev.tier = 'low';
      if (f.has('nohdr')) caps.halfFloatColor = false;
      if (f.has('noreversez')) caps.reverseZ = false;
      if (f.has('nofloatlinear')) caps.floatLinear = false;
      if (f.has('mediump')) caps.fragmentHighp = false;
      if (f.has('tex4096')) caps.maxTextureSize = Math.min(caps.maxTextureSize, 4096);
      if (f.has('tex2048')) caps.maxTextureSize = Math.min(caps.maxTextureSize, 2048);
      if (f.has('units16')) caps.maxFragmentTextures = Math.min(caps.maxFragmentTextures, 16);
      if (f.has('uniforms224')) caps.maxFragmentUniformVectors = Math.min(caps.maxFragmentUniformVectors, 224);
      if (f.has('nomsaa')) caps.maxSamples = 0;
      caps.memoryClass = dev.tier === 'low' || (dev.memoryGB !== null && dev.memoryGB <= 3) ? 'low' : dev.tier === 'high' && (dev.memoryGB === null || dev.memoryGB >= 6) ? 'high' : 'mid';
      dev.caps = caps;
      dev.autoStartRung = startRungFor(dev.tier);
      dev.autoCeiling = autoCeilingFor(dev);
      return dev;
    },
    /**
     * Capability report (spec 7.1, 8.4): caps, GPU, forced flags, and per linked program its
     * sampler count and an estimate of its fragment uniform vectors; float textures that are
     * linearly filtered; a GPU memory estimate.
     * @param {any} renderer @param {any} [scene]
     */
    report(renderer, scene) {
      const out = {
        gpu: { ...dev.gpu },
        tier: dev.tier,
        screen: dev.screen,
        mobile: dev.mobile,
        forced: [...dev.force],
        caps: { ...dev.caps },
        programs: /** @type {Array<{name: string, samplers: number, fragmentUniformVectors: number}>} */ ([]),
        maxSamplers: 0,
        maxFragmentUniformVectors: 0,
        floatLinearTextures: /** @type {string[]} */ ([]),
        memoryMB: { textures: 0, targets: 0, geometry: 0, total: 0 },
        problems: /** @type {string[]} */ ([]),
      };
      const gl = renderer?.getContext?.();
      if (!gl) return out;
      try {
        for (const p of renderer.info?.programs ?? []) {
          const prog = p?.program;
          if (!prog) continue;
          const r = programStats(gl, prog);
          out.programs.push({ name: String(p.name || p.type || 'program'), ...r });
          out.maxSamplers = Math.max(out.maxSamplers, r.samplers);
          out.maxFragmentUniformVectors = Math.max(out.maxFragmentUniformVectors, r.fragmentUniformVectors);
        }
      } catch {
        /* a lost context: report what there is */
      }
      if (scene) {
        const st = sceneStats(scene, renderer);
        out.floatLinearTextures = st.floatLinear;
        out.memoryMB = st.memoryMB;
      }
      const unitLimit = Math.min(16, dev.caps.maxFragmentTextures || 16);
      const uniLimit = Math.min(224, dev.caps.maxFragmentUniformVectors || 224);
      for (const p of out.programs) {
        if (p.samplers > unitLimit) out.problems.push(`${p.name}: ${p.samplers} samplers (limit ${unitLimit})`);
        if (p.fragmentUniformVectors > uniLimit) out.problems.push(`${p.name}: about ${p.fragmentUniformVectors} fragment uniform vectors (limit ${uniLimit})`);
      }
      for (const t of out.floatLinearTextures) out.problems.push(`float texture filtered linearly: ${t}`);
      if (out.memoryMB.total > 350) out.problems.push(`GPU memory estimate ${out.memoryMB.total} MB (budget 350 MB)`);
      return out;
    },
    /** @param {() => void} fn called after viewport, orientation or safe insets changed @returns {() => void} */
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** Re-read viewport and safe insets now (also runs on resize and orientationchange). */
    refresh() {
      if (!hasWindow) return;
      const w = window.innerWidth || 0;
      const h = window.innerHeight || 0;
      const orient = w >= h ? 'landscape' : 'portrait';
      const safe = readSafe();
      const v = dev.viewport;
      const s = dev.safe;
      const same = v.w === w && v.h === h && v.orient === orient && s.top === safe.top && s.right === safe.right && s.bottom === safe.bottom && s.left === safe.left;
      if (v.orient !== orient) document.documentElement.setAttribute('data-orient', orient);
      v.w = w;
      v.h = h;
      v.orient = orient;
      Object.assign(s, safe);
      if (!same) for (const fn of [...listeners]) fn();
    },
  };

  /** Live safe-area insets in px through one hidden probe element (spec 1.6). */
  function readSafe() {
    if (flags.safe) return { top: flags.safe[0], right: flags.safe[1], bottom: flags.safe[2], left: flags.safe[3] };
    if (!hasWindow || !document.body) return { top: 0, right: 0, bottom: 0, left: 0 };
    if (!safeProbe) {
      safeProbe = document.createElement('div');
      safeProbe.setAttribute('aria-hidden', 'true');
      safeProbe.style.cssText =
        'position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;' +
        'padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)';
      document.body.appendChild(safeProbe);
    }
    const cs = getComputedStyle(safeProbe);
    const px = (v) => Math.round(parseFloat(v) || 0);
    return { top: px(cs.paddingTop), right: px(cs.paddingRight), bottom: px(cs.paddingBottom), left: px(cs.paddingLeft) };
  }

  if (hasWindow) {
    const root = document.documentElement;
    root.setAttribute('data-device', dev.screen);
    if (dev.mobile) root.setAttribute('data-mobile', '1');
    root.setAttribute('data-orient', dev.viewport.orient);
    if (flags.safe) {
      // Pretend insets (desktop Chrome has none): inline styles outrank the stylesheet.
      const [t, r, b, l] = flags.safe;
      root.style.setProperty('--sa-t', `${t}px`);
      root.style.setProperty('--sa-r', `${r}px`);
      root.style.setProperty('--sa-b', `${b}px`);
      root.style.setProperty('--sa-l', `${l}px`);
    }
    Object.assign(dev.safe, readSafe());
    const onResize = () => dev.refresh();
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', () => {
      onResize();
      // iPhones report the new size only once the turn has been animated.
      if (dev.mobile) for (const ms of [120, 350, 800]) setTimeout(onResize, ms);
    });
    if (!document.body) document.addEventListener('DOMContentLoaded', onResize, { once: true });
  }
  return dev;
}

/** GL types that are samplers (WebGL2). */
const SAMPLER_TYPES = new Set([0x8b5e, 0x8b5f, 0x8b60, 0x8b62, 0x8dc1, 0x8dc4, 0x8dc5, 0x8dca, 0x8dcb, 0x8dcc, 0x8dcf, 0x8dd2, 0x8dd3, 0x8dd4, 0x8dd7]);
/** Uniform vectors used by a GL type (std rules: a mat4 takes four, anything else in a vec4 one). */
const VECTORS = { 0x8b5a: 2, 0x8b5b: 3, 0x8b5c: 4, 0x8b65: 2, 0x8b66: 3, 0x8b67: 3, 0x8b68: 4, 0x8b69: 2, 0x8b6a: 4 };

/**
 * Samplers and estimated fragment uniform vectors of one linked program.
 * @param {WebGL2RenderingContext} gl @param {WebGLProgram} prog
 */
function programStats(gl, prog) {
  let fragSrc = '';
  try {
    for (const sh of gl.getAttachedShaders(prog) ?? []) {
      if (gl.getShaderParameter(sh, gl.SHADER_TYPE) === gl.FRAGMENT_SHADER) fragSrc = gl.getShaderSource(sh) || '';
    }
  } catch {
    fragSrc = '';
  }
  const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS) || 0;
  let samplers = 0;
  let vectors = 0;
  for (let i = 0; i < n; i++) {
    const u = gl.getActiveUniform(prog, i);
    if (!u) continue;
    const base = u.name.replace(/\[.*$/, '').replace(/\..*$/, '');
    // Without the source every uniform counts (an over-estimate, never an under-estimate).
    const inFragment = !fragSrc || new RegExp(`\\b${base.replace(/[^\w]/g, '')}\\b`).test(fragSrc);
    if (SAMPLER_TYPES.has(u.type)) {
      if (inFragment) samplers += u.size;
      continue;
    }
    if (inFragment) vectors += (VECTORS[u.type] ?? 1) * u.size;
  }
  return { samplers, fragmentUniformVectors: vectors };
}

/**
 * Walk a scene: float textures with a linear filter, and a rough GPU memory estimate
 * (textures on materials and uniforms, the drawing-size targets, geometry buffers).
 * @param {any} scene @param {any} renderer
 */
function sceneStats(scene, renderer) {
  /** @type {Map<string, any>} */
  const textures = new Map();
  /** @type {Set<any>} */
  const geos = new Set();
  const addTex = (t) => {
    if (t && t.isTexture && !textures.has(t.uuid)) textures.set(t.uuid, t);
  };
  const scan = (m) => {
    if (!m) return;
    for (const k in m) addTex(m[k]);
    const u = m.uniforms || m.userData?.shader?.uniforms;
    if (u) {
      for (const k in u) {
        const v = u[k]?.value;
        if (Array.isArray(v)) v.forEach(addTex);
        else addTex(v);
      }
    }
  };
  scene.traverse?.((o) => {
    if (o.geometry) geos.add(o.geometry);
    if (Array.isArray(o.material)) o.material.forEach(scan);
    else scan(o.material);
    if (o.shadow?.map?.texture) addTex(o.shadow.map.texture);
    if (o.shadow?.map?.depthTexture) addTex(o.shadow.map.depthTexture);
  });
  addTex(scene.background);
  addTex(scene.environment);
  /** @type {string[]} */
  const floatLinear = [];
  let texBytes = 0;
  for (const t of textures.values()) {
    const img = t.image || {};
    const w = img.width || img.videoWidth || 0;
    const h = img.height || img.videoHeight || 0;
    const d = img.depth || 1;
    const per = t.type === FLOAT ? 16 : t.type === HALF_FLOAT ? 8 : 4;
    const channels = t.isDepthTexture ? 0.25 : 1;
    texBytes += w * h * d * per * channels * (t.generateMipmaps || (t.mipmaps && t.mipmaps.length > 1) ? 4 / 3 : 1);
    if (t.type === FLOAT && !t.isDepthTexture && (t.magFilter !== NEAREST || t.minFilter !== NEAREST)) floatLinear.push(`${t.name || 'texture'} ${w}x${h}`);
  }
  let geoBytes = 0;
  for (const g of geos) {
    for (const k in g.attributes ?? {}) geoBytes += g.attributes[k]?.array?.byteLength ?? 0;
    geoBytes += g.index?.array?.byteLength ?? 0;
  }
  // Scene targets: two half-float colour targets with a float depth each, the bloom chain
  // (about a third of one more), and the canvas itself.
  let targetBytes = 0;
  try {
    const gl = renderer.getContext();
    const px = gl.drawingBufferWidth * gl.drawingBufferHeight;
    targetBytes = px * (2 * (8 + 4) + 8 / 3 + 4);
  } catch {
    targetBytes = 0;
  }
  const mb = (b) => Math.round(b / 1048576);
  return { floatLinear, memoryMB: { textures: mb(texBytes), targets: mb(targetBytes), geometry: mb(geoBytes), total: mb(texBytes + targetBytes + geoBytes) } };
}

/** The device profile singleton (also `ctx.device`). */
export const device = createDevice();
