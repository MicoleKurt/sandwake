/**
 * SANDWAKE entry point: boot, build `ctx` (PLAN 6.2), create systems in the fixed order
 * (PLAN 6.1) and run the main loop with a clamped dt.
 * @module main
 */
import './ui/styles.css';
import * as THREE from 'three';

import { createEvents } from './core/events.js';
import { createSettingsSystem } from './core/settings.js';
import { createQuality } from './core/quality.js';
import { createEngine } from './core/engine.js';
import { createInputSystem } from './core/input.js';
import { createDebug } from './core/debug.js';
import { createSaveSystem } from './core/save.js';

import {
  WORLD_SEED,
  CHART_HALF,
  PREVAILING_WIND,
  BEACON_SITES,
  FIRST_CAMP,
  heightAt,
  normalAt,
  surfaceAt,
  rockDistance,
  regionAt,
  WATER_LEVEL,
} from './world/heightfield.js';
import { createTerrainSystem } from './world/terrain.js';
import { createSkySystem, installAtmosphere, START_TIME } from './world/sky.js';
import { createWeatherSystem } from './world/weather.js';
import { createScatterSystem, setLandmarkExclusions } from './world/scatter.js';
import { createBeaconSystem } from './world/beacons.js';
import { createGlassbloomSystem, bloomFieldsFor } from './world/glassbloom.js';
import { createDressingSystem, computeDressingLayout, landmarksOf } from './world/dressing.js';
import { createAmbientSystem } from './fx/ambient.js';

import { createWormSystem } from './worm/wormSystem.js';
import { createRideSystem } from './game/ride.js';
import { createPlayerSystem } from './player/player.js';
import { createCameraSystem } from './player/camera.js';
import { createFootprintSystem } from './player/footprints.js';
import { createParticleSystem } from './fx/particles.js';
import { createObjectiveSystem } from './game/objectives.js';
import { createTutorialSystem } from './game/tutorial.js';
import { createAudioSystem } from './audio/audio.js';
import { createHudSystem } from './ui/hud.js';
import { createMenuSystem } from './ui/menus.js';
import { createMapSystem } from './ui/map.js';
import { createPostSystem } from './fx/post.js';
import { startWithLoader } from './ui/loading.js';

/**
 * @typedef {Object} System
 * @property {(dt: number, t: number) => void} update
 * @property {() => void} dispose
 */

/**
 * @typedef {Object} Ctx  The shared game context (PLAN 6.2).
 * @property {THREE.WebGLRenderer} renderer
 * @property {THREE.Scene} scene
 * @property {THREE.PerspectiveCamera} camera
 * @property {import('./core/events.js').EventBus} events
 * @property {import('./core/input.js').Input} input
 * @property {import('./core/settings.js').Settings} settings
 * @property {import('./core/quality.js').QualityValues} quality
 * @property {{
 *   seed: number,
 *   heightAt: (x: number, z: number) => number,
 *   normalAt: (x: number, z: number, out: THREE.Vector3) => THREE.Vector3,
 *   surfaceAt: (x: number, z: number) => 'sand'|'rock'|'salt'|'water',
 *   rockDistance: (x: number, z: number) => number,
 *   regionAt: (x: number, z: number) => {id: string, name: string, index: number, weights: Float64Array},
 *   wind: { dir: THREE.Vector2, strength: number },
 *   time: { t: number, paused?: boolean },
 *   sunDir: THREE.Vector3, sunColor: THREE.Color, fogColor: THREE.Color, storm: number,
 *   CHART_HALF: number,
 * }} world
 * @property {{
 *   mode: 'title'|'foot'|'mounting'|'riding'|'paused'|'map',
 *   player: { position: THREE.Vector3, velocity: THREE.Vector3, yaw: number, onGround: boolean, stamina: number, surface: string },
 *   worm: { present: boolean, position: THREE.Vector3, heading: number, speed: number, vigor: number, phase: string,
 *           saddle: THREE.Vector3, saddleUp: THREE.Vector3, emergence: number },
 *   objectives: { beacons: Array<{id: string, name: string, x: number, z: number, known: boolean, lit: boolean}>, litCount: number },
 * }} state
 * @property {Record<string, any>} systems
 * @property {ReturnType<typeof createDebug>} debug
 */

/** Fixed system order (PLAN 6.1): creation order and per-frame update order. */
export const SYSTEM_ORDER = [
  'input',
  'settings',
  'world',
  'scatter',
  'beacons',
  'glassbloom',
  'dressing',
  'ambient',
  'worm',
  'ride',
  'player',
  'camera',
  'footprints',
  'particles',
  'objectives',
  'tutorial',
  'save',
  'audio',
  'hud',
  'menus',
  'map',
  'post',
];

const MAX_DT = 0.05;

/**
 * Boot the game into `container`.
 * @param {HTMLElement} container
 * @param {(stage: string, ctx?: Ctx) => Promise<void>} [step] awaited between boot stages (loading screen)
 * @returns {Promise<Ctx>}
 */
export async function boot(container, step = async () => {}) {
  installAtmosphere();

  const events = createEvents();
  const settings = createSettingsSystem(null);
  const qualityCtl = createQuality({ settings, events });
  const quality = qualityCtl.values;
  const engine = createEngine(container, { events, quality, settings });

  /** @type {Ctx} */
  const ctx = {
    renderer: engine.renderer,
    scene: engine.scene,
    camera: engine.camera,
    events,
    input: /** @type {any} */ (null),
    settings,
    quality,
    world: {
      seed: WORLD_SEED,
      heightAt,
      normalAt,
      surfaceAt,
      rockDistance,
      regionAt,
      wind: { dir: new THREE.Vector2(PREVAILING_WIND.x, PREVAILING_WIND.z), strength: 0.4 },
      time: { t: START_TIME, paused: true }, // the clock starts with the game (flow.js)
      sunDir: new THREE.Vector3(1, 0.1, 0),
      sunColor: new THREE.Color(1, 0.8, 0.6),
      fogColor: new THREE.Color(0.8, 0.7, 0.6),
      storm: 0,
      CHART_HALF,
    },
    state: {
      mode: 'title',
      player: {
        position: new THREE.Vector3(FIRST_CAMP.x, FIRST_CAMP.y, FIRST_CAMP.z),
        velocity: new THREE.Vector3(),
        yaw: FIRST_CAMP.yaw,
        onGround: true,
        stamina: 100,
        surface: 'rock',
      },
      worm: {
        present: false,
        position: new THREE.Vector3(),
        heading: 0,
        speed: 0,
        vigor: 100,
        phase: 'none',
        saddle: new THREE.Vector3(),
        saddleUp: new THREE.Vector3(0, 1, 0),
        emergence: 0,
      },
      objectives: {
        beacons: BEACON_SITES.map((b) => ({ id: b.id, name: b.name, x: b.x, z: b.z, known: false, lit: false })),
        litCount: 0,
      },
    },
    systems: {},
    debug: null,
  };

  // Debug first so systems can replace its placeholders (summon, mount, lightAll).
  ctx.debug = createDebug(ctx);
  engine.resize();
  await step('world');

  const S = ctx.systems;
  S.input = createInputSystem(ctx);
  ctx.input = S.input;
  S.settings = settings;
  const terrain = createTerrainSystem(ctx);
  // Integration (wp/sand): the baked far terrain shadow, for materials and particles beyond
  // the sun's shadow cascades. `ctx.world.farShadow.install(material)` patches a built-in lit
  // material; `sampleAt(x, y, z)` is the CPU lookup (1 lit .. 0 in a dune's shadow).
  /** @type {any} */ (ctx.world).farShadow = terrain.farShadow;
  const sky = createSkySystem(ctx);
  const weather = createWeatherSystem(ctx);
  S.world = {
    terrain,
    sky,
    weather,
    update(dt, t) {
      weather.update(dt, t);
      sky.update(dt, t);
      weather.afterSky?.();
      terrain.update(dt, t);
    },
    dispose() {
      terrain.dispose();
      sky.dispose();
      weather.dispose();
    },
  };
  // Integration: rock formations keep clear of the sites other packages reserve (dressing
  // landmarks: Ribs naves, ruins, wrecks, cairns, the oasis; glassbloom fields). The dressing
  // layout is pure and deterministic (~60 ms); it is computed once here and handed to the
  // dressing system through `ctx.world.dressingLayout` so it is not computed twice.
  ctx.world.dressingLayout = computeDressingLayout(ctx.world, {
    seed: WORLD_SEED,
    beacons: BEACON_SITES,
    camp: { x: FIRST_CAMP.x, z: FIRST_CAMP.z },
    waterLevel: WATER_LEVEL,
  });
  const dressingLandmarks = landmarksOf(ctx.world.dressingLayout);
  // Glassbloom fields keep clear of the dressing landmarks (no field inside a Ribs nave).
  /** @type {any} */ (ctx.world).bloomFields = bloomFieldsFor(ctx.world, WORLD_SEED, dressingLandmarks);
  setLandmarkExclusions([...dressingLandmarks, .../** @type {any} */ (ctx.world).bloomFields]);
  await step('scatter');
  S.scatter = createScatterSystem(ctx);
  await step('beacons');
  S.beacons = createBeaconSystem(ctx);
  await step('glassbloom');
  S.glassbloom = createGlassbloomSystem(ctx);
  await step('dressing');
  S.dressing = createDressingSystem(ctx);
  await step('ambient');
  S.ambient = createAmbientSystem(ctx);
  await step('creatures');
  S.worm = createWormSystem(ctx);
  S.ride = createRideSystem(ctx);
  S.player = createPlayerSystem(ctx);
  S.camera = createCameraSystem(ctx);
  S.footprints = createFootprintSystem(ctx);
  S.particles = createParticleSystem(ctx);
  S.objectives = createObjectiveSystem(ctx);
  S.tutorial = createTutorialSystem(ctx);
  S.save = createSaveSystem(ctx);
  S.audio = createAudioSystem(ctx);
  S.hud = createHudSystem(ctx);
  S.menus = createMenuSystem(ctx);
  S.map = createMapSystem(ctx);
  S.post = createPostSystem(ctx);

  await step('shaders', ctx);
  const systems = SYSTEM_ORDER.map((name) => S[name]);
  let last = performance.now() / 1000;
  let elapsed = 0;

  engine.renderer.setAnimationLoop(() => {
    const now = performance.now() / 1000;
    const rawDt = Math.max(0, now - last);
    last = now;
    const dt = Math.min(rawDt, MAX_DT);
    elapsed += dt;
    qualityCtl.update(rawDt);
    for (let i = 0; i < systems.length; i++) systems[i].update(dt, elapsed);
    if (ctx.debug) ctx.debug.update(rawDt);
  });

  return ctx;
}

const container = document.getElementById('app');
// Release: the loading screen follows start-up and reports failures (src/ui/loading.js).
if (container) startWithLoader((step) => boot(container, step));
