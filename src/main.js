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
import { getRockResources } from './world/rockMaterial.js';
import { createBeaconSystem } from './world/beacons.js';
import { createGlassbloomSystem, bloomFieldsFor } from './world/glassbloom.js';
import { createDressingSystem, computeDressingLayout, landmarksOf } from './world/dressing.js';
import { createAmbientSystem } from './fx/ambient.js';

import { createWormSystem } from './worm/wormSystem.js';
import { createRideSystem } from './game/ride.js';
import { createCallSystem } from './call/callSystem.js';
import { createRideRigSystem } from './rideRig/rideRigSystem.js';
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
import { createPreloader } from './core/preload.js';
import { tapWorkers } from './core/preload-workers.js';
import { recordBakes } from './core/preload-bakes.js';
import { createFrameProbe } from './core/preload-probe.js';
import { FROZEN } from './core/arrival.js';
import './ui/mobile.css'; // device: keep this the last stylesheet import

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
  'call',
  'player',
  'rideRig',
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

/** Boot with no loading screen (tests, tools): every report call is a no-op. */
const NO_REPORT = {
  enter() {},
  sync() {},
  async() {},
  finish() {},
  isDone: () => true,
  complete() {},
  tick: async () => {},
  engine() {},
  onReveal() {},
};

/**
 * Boot the game into `container`.
 * @param {HTMLElement} container
 * Every system is created in the fixed order (PLAN 6.1), one task each: after each call the
 * loading screen is told (`report.sync`) and the browser gets a turn (`report.tick`). The
 * frame loop then starts with the preloader in charge (core/preload.js): nothing is drawn
 * until the world is built, the shaders are compiled and the warm frames are done.
 * @param {import('./ui/loading.js').LoadReport} [report] loading screen (docs/specs/loading.md)
 * @returns {Promise<Ctx>}
 */
export async function boot(container, report = NO_REPORT) {
  report.enter('engine');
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
  report.engine(ctx);
  report.sync('engine', 1, 1);
  await report.tick();

  // Count worker messages (the Caller's head bake) without touching the systems that start them.
  const tap = tapWorkers();
  const S = ctx.systems;
  /** One unit of a boot stage done: tell the loading screen and give the browser a turn. */
  const unit = async (/** @type {string} */ id, /** @type {number} */ n, /** @type {number} */ of) => {
    report.sync(id, n, of);
    await report.tick();
  };
  report.enter('terrain');
  S.input = createInputSystem(ctx);
  ctx.input = S.input;
  S.settings = settings;
  await unit('terrain', 1, 6);
  const terrain = createTerrainSystem(ctx);
  // Integration (wp/sand): the baked far terrain shadow, for materials and particles beyond
  // the sun's shadow cascades. `ctx.world.farShadow.install(material)` patches a built-in lit
  // material; `sampleAt(x, y, z)` is the CPU lookup (1 lit .. 0 in a dune's shadow).
  /** @type {any} */ (ctx.world).farShadow = terrain.farShadow;
  await unit('terrain', 2, 6);
  const sky = createSkySystem(ctx);
  await unit('terrain', 3, 6);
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
  await unit('terrain', 4, 6);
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
  await unit('terrain', 5, 6);
  const dressingLandmarks = landmarksOf(ctx.world.dressingLayout);
  // Glassbloom fields keep clear of the dressing landmarks (no field inside a Ribs nave).
  /** @type {any} */ (ctx.world).bloomFields = bloomFieldsFor(ctx.world, WORLD_SEED, dressingLandmarks);
  setLandmarkExclusions([...dressingLandmarks, .../** @type {any} */ (ctx.world).bloomFields]);
  await unit('terrain', 6, 6);

  // Rock textures (five GPU bakes, cached per renderer). Their programs took ~40 s to compile
  // on a cold start, all inside the first draw: the draws are recorded instead of run, their
  // programs compile in parallel while the rest of boot goes on, and the preloader replays the
  // draws one per frame before anything samples the textures (core/preload-bakes.js).
  report.enter('textures');
  await report.tick();
  const rockBakes = recordBakes(ctx.renderer, () => getRockResources(ctx.renderer, ctx.quality));
  rockBakes.start();
  await unit('textures', 1, 1);

  report.enter('scenery');
  S.scatter = createScatterSystem(ctx);
  await unit('scenery', 1, 5);
  S.beacons = createBeaconSystem(ctx);
  await unit('scenery', 2, 5);
  S.glassbloom = createGlassbloomSystem(ctx);
  await unit('scenery', 3, 5);
  S.dressing = createDressingSystem(ctx);
  await unit('scenery', 4, 5);
  S.ambient = createAmbientSystem(ctx);
  await unit('scenery', 5, 5);

  report.enter('waker');
  S.worm = createWormSystem(ctx);
  await unit('waker', 1, 3);
  S.ride = createRideSystem(ctx);
  await unit('waker', 2, 3);
  S.call = createCallSystem(ctx);
  await unit('waker', 3, 3);

  report.enter('caller');
  S.player = createPlayerSystem(ctx);
  await unit('caller', 1, 5);
  S.rideRig = createRideRigSystem(ctx);
  await unit('caller', 2, 5);
  S.camera = createCameraSystem(ctx);
  await unit('caller', 3, 5);
  S.footprints = createFootprintSystem(ctx);
  await unit('caller', 4, 5);
  S.particles = createParticleSystem(ctx);
  await unit('caller', 5, 5);

  report.enter('interface');
  S.objectives = createObjectiveSystem(ctx);
  await unit('interface', 1, 8);
  S.tutorial = createTutorialSystem(ctx);
  await unit('interface', 2, 8);
  S.save = createSaveSystem(ctx);
  await unit('interface', 3, 8);
  S.audio = createAudioSystem(ctx);
  await unit('interface', 4, 8);
  S.hud = createHudSystem(ctx);
  await unit('interface', 5, 8);
  S.menus = createMenuSystem(ctx);
  await unit('interface', 6, 8);
  S.map = createMapSystem(ctx);
  await unit('interface', 7, 8);
  S.post = createPostSystem(ctx);
  await unit('interface', 8, 8);

  // Build, compile and warm under the loading screen; the title shows only at 100.
  const preload = createPreloader(ctx, report, { tap, bakes: [rockBakes] });
  // Frame timings per system after Begin (`?loadprobe`, read by shoot-loading --measure).
  const probe = createFrameProbe(ctx);
  report.onReveal(() => {
    preload.dispose();
    qualityCtl.tuner?.disturb?.(); // the hand-over frames are not the GPU's cost
  });
  const systems = SYSTEM_ORDER.map((name) => S[name]);
  const post = S.post;
  const menus = S.menus;
  let last = performance.now() / 1000;
  let elapsed = 0;
  let heldFor = 0;

  engine.renderer.setAnimationLoop((/** @type {number} */ time) => {
    // The time of the picture this frame is for, not the moment its code happens to start: that
    // wanders by milliseconds from frame to frame, and everything that moves shook by as much.
    const now = (time > 0 ? time : performance.now()) / 1000;
    const rawDt = Math.max(0, now - last);
    last = now;
    const dt = Math.min(rawDt, MAX_DT);
    // Begin and Continue keep the screen black until the ground at the arrival spot is drawn
    // (core/arrival.js): the player's systems stand still until then, and so does their clock.
    const held = menus.arrival.holding;
    elapsed += dt;
    if (held) heldFor += dt;
    const loading = preload.active;
    // Auto quality judges real frames only, not the build frames under the loading screen.
    if (!loading && !held) qualityCtl.update(rawDt);
    const timed = probe.begin(now, rawDt);
    for (let i = 0; i < systems.length; i++) {
      const s = systems[i];
      const frozen = FROZEN.has(SYSTEM_ORDER[i]);
      if (held && frozen) continue;
      const t = frozen ? elapsed - heldFor : elapsed;
      if (loading && s === post) continue; // the preloader decides what is drawn
      // The title waits for the warm frames: menus marks it ready (`#title.ready`, which
      // tools wait for) only once everything is compiled and drawn once. Measured: letting
      // menus run earlier moves the camera to the title vista during the warm frames, and the
      // ground around First Camp is then first drawn after Begin (six frames over 100 ms).
      if (loading && s === menus && !preload.state.warmed) continue;
      if (timed) probe.run(SYSTEM_ORDER[i], s, dt, t);
      else s.update(dt, t);
      if (held && s === S.input) S.input.look.dx = S.input.look.dy = 0; // arrive facing as saved
    }
    if (timed) probe.end();
    if (loading) preload.frame(dt, elapsed);
    if (menus.arrival.active) menus.arrival.frame(rawDt);
    if (ctx.debug) ctx.debug.update(rawDt);
  });

  return ctx;
}

const container = document.getElementById('app');
// Release: the loading screen follows start-up and reports failures (src/ui/loading.js).
if (container) startWithLoader((report) => boot(container, report));
