/**
 * WebGL2 renderer, scene and camera setup with resize and render-scale handling.
 * @module core/engine
 */
import * as THREE from 'three';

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
    reversedDepthBuffer: true,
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

  let width = 1;
  let height = 1;
  let pixelRatio = 1;

  function resize() {
    width = Math.max(1, container.clientWidth || window.innerWidth);
    height = Math.max(1, container.clientHeight || window.innerHeight);
    const scale = quality.renderScale * (settings.get('renderScale') || 1);
    pixelRatio = Math.min((window.devicePixelRatio || 1) * scale, quality.maxPixelRatio * Math.max(1, scale));
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.far = quality.viewDistance * 1.15;
    camera.updateProjectionMatrix();
    events.emit('render:resize', { width, height, pixelRatio });
  }

  const onWindowResize = () => resize();
  window.addEventListener('resize', onWindowResize);
  const offQuality = events.on('quality:change', resize);
  const offScale = settings.on('renderScale', resize);

  return {
    renderer,
    scene,
    camera,
    resize,
    size: () => ({ width, height, pixelRatio }),
    dispose() {
      window.removeEventListener('resize', onWindowResize);
      offQuality();
      offScale();
      renderer.dispose();
    },
  };
}
