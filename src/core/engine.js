/**
 * WebGL2 renderer, scene and camera setup with resize and render-scale handling.
 *
 * Frame timing (scale/perf): the animation loop the game installs with
 * `renderer.setAnimationLoop` is wrapped so every frame records its interval, the CPU time of
 * the loop body and, where the browser exposes `EXT_disjoint_timer_query_webgl2`, the GPU
 * time of everything the frame drew. The numbers go to `frameTiming` (core/quality.js), which
 * the Auto quality controller and `tools/perf.mjs` read.
 * @module core/engine
 */
import * as THREE from 'three';
import { frameTiming } from './quality.js';
import { device } from './device.js'; // device: phone and tablet pixel budget

/**
 * @typedef {Object} Engine
 * @property {THREE.WebGLRenderer} renderer
 * @property {THREE.Scene} scene
 * @property {THREE.PerspectiveCamera} camera
 * @property {() => void} resize  re-apply size and pixel ratio (called on window resize)
 * @property {() => {width: number, height: number, pixelRatio: number}} size
 * @property {() => void} dispose
 */

/**
 * GPU frame timer over `EXT_disjoint_timer_query_webgl2` (null when the extension is missing).
 * One TIME_ELAPSED query brackets each frame; results are read a few frames later.
 * @param {WebGL2RenderingContext} gl
 */
export function createGpuTimer(gl) {
  const ext = gl && gl.getExtension ? gl.getExtension('EXT_disjoint_timer_query_webgl2') : null;
  if (!ext) return null;
  /** @type {WebGLQuery[]} */
  const free = [];
  /** @type {WebGLQuery[]} */
  const pending = [];
  /** @type {WebGLQuery|null} */
  let active = null;
  return {
    begin() {
      if (active) return;
      active = free.pop() || gl.createQuery();
      if (!active) return; // a lost context hands out no queries
      gl.beginQuery(ext.TIME_ELAPSED_EXT, active);
    },
    end() {
      if (!active) return;
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      pending.push(active);
      active = null;
    },
    /** @param {(ms: number) => void} onResult */
    poll(onResult) {
      const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT);
      while (pending.length) {
        const q = pending[0];
        if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
        pending.shift();
        const ns = gl.getQueryParameter(q, gl.QUERY_RESULT);
        free.push(q);
        if (!disjoint) onResult(ns / 1e6);
      }
      // Never let a lost context or a stalled driver grow the queue without bound.
      while (pending.length > 8) free.push(/** @type {WebGLQuery} */ (pending.shift()));
    },
    dispose() {
      for (const q of [...free, ...pending]) gl.deleteQuery(q);
      free.length = 0;
      pending.length = 0;
    },
  };
}

/**
 * Create the renderer, scene and main camera and attach the canvas to `container`.
 * Emits `render:resize {width, height, pixelRatio}` whenever the drawing size changes.
 * @param {HTMLElement} container
 * @param {{ events: import('./events.js').EventBus, quality: import('./quality.js').QualityValues,
 *           settings: import('./settings.js').Settings }} deps
 * @returns {Engine}
 */
export function createEngine(container, { events, quality, settings }) {
  const renderer = new THREE.WebGLRenderer({
    antialias: false,
    powerPreference: 'high-performance',
    stencil: false,
    reversedDepthBuffer: !device.force.has('noreversez'), // device: test the fallback
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap; // r187: PCFSoft was removed; PCF is a soft Vogel disc
  renderer.domElement.style.display = 'block';
  renderer.domElement.style.width = '100%';
  renderer.domElement.style.height = '100%';
  renderer.domElement.tabIndex = 0;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(62, 1, 0.25, quality.viewDistance * 1.15);
  camera.position.set(0, 60, 20);
  scene.add(camera);

  // GPU identity for Auto's starting guess (integrated GPUs start on Low).
  try {
    const gl = renderer.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    frameTiming.gpuName = String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) || '');
  } catch {
    frameTiming.gpuName = '';
  }
  if (device.mobile) device.probe(renderer); // device: the tier, before Auto picks its preset
  events.emit('render:gpu', frameTiming.gpuName);

  // --- Frame timing -------------------------------------------------------------------------
  const gpuTimer = createGpuTimer(/** @type {WebGL2RenderingContext} */ (renderer.getContext()));
  frameTiming.gpuTimer = !!gpuTimer;
  const onGpu = (ms) => {
    frameTiming.gpuMs = ms;
    frameTiming.gpuSeq++;
    frameTiming.rec?.gpu.push(ms);
  };
  let lastStart = 0;
  // renderer.info counts the whole frame (every pass and target), not just the last render.
  renderer.info.autoReset = false;
  const setLoop = renderer.setAnimationLoop.bind(renderer);
  /** @param {((time: number, frame?: any) => void) | null} cb */
  renderer.setAnimationLoop = (cb) => {
    if (!cb) return setLoop(null);
    return setLoop((time, frame) => {
      const t0 = performance.now();
      if (lastStart) frameTiming.intervalMs = t0 - lastStart;
      lastStart = t0;
      renderer.info.reset();
      if (gpuTimer && frameTiming.measureGpu) {
        gpuTimer.poll(onGpu);
        gpuTimer.begin();
      }
      try {
        cb(time, frame);
      } finally {
        if (gpuTimer) gpuTimer.end();
        frameTiming.cpuMs = performance.now() - t0;
        frameTiming.frame++;
        const rec = frameTiming.rec;
        if (rec && frameTiming.intervalMs > 0) {
          rec.iv.push(frameTiming.intervalMs);
          rec.cpu.push(frameTiming.cpuMs);
        }
      }
    });
  };

  let width = 1;
  let height = 1;
  let pixelRatio = 1;
  /** device: a first full resize has run (phones and tablets only). */
  let sized = false;

  function resize() {
    const last = { width, height, pixelRatio, far: camera.far };
    width = Math.max(1, container.clientWidth || window.innerWidth);
    height = Math.max(1, container.clientHeight || window.innerHeight);
    const scale = quality.renderScale * (settings.get('renderScale') || 1);
    pixelRatio = Math.min((window.devicePixelRatio || 1) * scale, quality.maxPixelRatio * Math.max(1, scale));
    if (device.mobile) {
      // device: a pixel budget for the size as it is now; the scale comes after the cap (mobile.md 6.2)
      pixelRatio = device.pixelRatioFor(width, height, scale);
      quality.maxPixelRatio = device.pixelRatioFor(width, height, 1);
      // A turn sends several resize events: rebuild the targets only for a real change.
      if (sized && width === last.width && height === last.height && pixelRatio === last.pixelRatio && last.far === quality.viewDistance * 1.15) return;
      sized = true;
    }
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.far = quality.viewDistance * 1.15;
    camera.updateProjectionMatrix();
    events.emit('render:resize', { width, height, pixelRatio });
  }

  const onWindowResize = () => resize();
  window.addEventListener('resize', onWindowResize);
  // device: the late sizes of a turned phone (core/device.js) arrive here, not as a resize event.
  const offTurn = device.mobile ? device.onChange(resize) : () => {};
  const offQuality = events.on('quality:change', resize);
  // Auto changes the render scale alone (no preset rebuild) through this event.
  const offQScale = events.on('quality:scale', resize);
  const offScale = settings.on('renderScale', resize);

  return {
    renderer,
    scene,
    camera,
    resize,
    size: () => ({ width, height, pixelRatio }),
    dispose() {
      window.removeEventListener('resize', onWindowResize);
      offTurn();
      offQuality();
      offQScale();
      offScale();
      gpuTimer?.dispose();
      renderer.dispose();
    },
  };
}
