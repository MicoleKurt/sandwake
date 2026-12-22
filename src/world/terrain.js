/**
 * Streaming terrain: a camera-centred quadtree of equal-resolution tiles (48 x 48 segments,
 * 48 m tiles = 1 m spacing near the player, doubling per LOD level out to the view
 * distance). Tile meshes are generated in Web Workers with transferable buffers, recycled
 * through a mesh pool and a buffer free list, applied a few per frame, and swapped without
 * holes (old tiles stay until every replacement covering them is ready). Skirts hide LOD
 * cracks. Also owns the shared sand material and the oasis water surface.
 *
 * Each pooled tile mesh carries its own index buffer (crest-following diagonals), its own
 * detail texture (true heightfield slopes at twice the vertex density, see
 * terrain.worker.js) and a material instance from sandMaterial.createTileMaterial(); all
 * instances share one program and the uniform objects of `material.uniforms`.
 *
 * Shadows: tiles up to 96 m cast into the sun shadow map, and larger tiles too when they
 * lie toward a low sun within the shadow box, so everything that receives the shadow map
 * (the Caller, rocks, props) falls into nearby dune shadow with no extra setup. The cast
 * depth is pushed away from the light (sandMaterial depthMaterial), so the terrain never
 * shadow-acnes itself at low sun. Dune-on-dune shadow beyond the shadow box comes from the
 * baked terrain shadow maps in terrainShadow.js (`terrain.farShadow`), which other
 * materials can adopt with `terrain.farShadow.install(material)`.
 * @module world/terrain
 */
import * as THREE from 'three';
import { heightAt } from './heightfield.js';
import { device } from '../core/device.js'; // device: fewer workers on phones
import { getTerrainTextures } from './textures.js';
import { sampleLook } from './terrainLook/propLook.js';
import { createSandMaterial } from './sandMaterial.js';
import { buildTileData, buildTileIndices, tileVertexCount, detailSize, tileTransfer } from './terrain.worker.js';
import { createTerrainShadow } from './terrainShadow.js';
import { tileKey, selectTiles, pinnedTiles, overlaps, PIN_LIMIT } from './terrainTiles.js';

const N = 48;
const APPLY_PER_FRAME = 6;
/** Apply budget for the first second after a teleport or game start, while the view refills. */
const APPLY_PER_FRAME_BOOST = 24;
const INFLIGHT_PER_WORKER = 2;
const REBUILD_INTERVAL = 0.2;
/** Tiles up to this size always cast into the sun shadow map. */
const CAST_ALWAYS = 96;
/** Larger tiles (up to this size) cast when they lie toward a low sun. */
const CAST_MAX = 384;

/**
 * @typedef {Object} Tile
 * @property {number} key
 * @property {number} level
 * @property {number} x0
 * @property {number} z0
 * @property {number} size
 * @property {'queued'|'building'|'ready'} state
 * @property {THREE.Mesh|null} mesh
 * @property {number} priority  distance to the camera when last wanted
 * @property {boolean} wanted
 * @property {boolean} pinned  kept for the saved spot (`pin`)
 * @property {boolean} [ahead] pinned and not wanted by the present view: built, but hidden (one that
 *   was on screen stays there until the tiles replacing it are ready)
 * @property {boolean} cancelled built result should be recycled on arrival
 */

/**
 * @param {import('../main.js').Ctx} ctx
 */
export function createTerrainSystem(ctx) {
  const { scene, camera, renderer, quality } = ctx;
  // Bible 9: a 2048 ripple map on High / Ultra (sharper 11 cm crests at arm's length).
  const rippleSize = quality.name === 'high' || quality.name === 'ultra' ? 2048 : quality.textureSize;
  const textures = getTerrainTextures(renderer, rippleSize);
  const farShadow = createTerrainShadow({ renderer, quality: quality.name });
  // Integration: the lighting package (bible Table 1A light levels) is merged, so the bible
  // albedos apply unchanged. The sky (and ctx.world.atmo) is created after the terrain, so
  // testing for it here always saw the foundation sky and brightened the sand by 18%.
  const sandComp = 0;
  const sand = createSandMaterial(textures, { quality: quality.name, shadowUniforms: farShadow.uniforms, sandComp });
  /** Anisotropic filtering per preset (8x taps at grazing view are a large share of the cost). */
  function applyAnisotropy() {
    const a = Math.min(quality.name === 'high' || quality.name === 'ultra' ? 8 : quality.name === 'medium' ? 4 : 2, renderer.capabilities.getMaxAnisotropy());
    for (const t of [textures.ripple, textures.grain, textures.macro, textures.rock, textures.rockJ, textures.salt]) {
      if (t.anisotropy === a) continue;
      t.anisotropy = a;
      t.needsUpdate = true;
    }
  }
  applyAnisotropy();
  const baseIndices = buildTileIndices(N);
  const vertexCount = tileVertexCount(N);
  const DM = detailSize(N);

  const group = new THREE.Group();
  group.name = 'terrain';
  scene.add(group);

  /** @type {Map<number, Tile>} */
  const tiles = new Map();
  /** @type {Set<number>} */
  const desired = new Set();
  /** @type {THREE.Mesh[]} */
  const meshPool = [];
  /** @type {import('./terrain.worker.js').TileBuffers[]} */
  const freeBuffers = [];
  /** @type {Array<{tile: Tile, buffers: any, minY: number, maxY: number}>} */
  const results = [];
  /** @type {Tile[]} */
  const queue = [];
  /** Tiles of the saved spot still to build: only when `queue` is empty. @type {Tile[]} */
  const pinQueue = [];
  let nextId = 1;
  let rebuildTimer = REBUILD_INTERVAL;
  let dirty = true;
  const lastCam = new THREE.Vector3(1e9, 0, 1e9);

  // Workers (fallback: build on the main thread, one tile per frame).
  /** @type {(Worker|null)[]} null = failed and retired */
  const workers = [];
  const workerLoad = [];
  /** When each worker last answered, or was given work while idle (ms). @type {number[]} */
  const workerSeen = [];
  let liveWorkers = 0;
  const workerCount = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 4) - 1, device.workers('terrain')));
  try {
    for (let i = 0; i < workerCount; i++) {
      const w = new Worker(new URL('./terrain.worker.js', import.meta.url), { type: 'module' });
      w.onmessage = (ev) => onBuilt(ev.data, i);
      w.onerror = (err) => onWorkerError(i, err);
      workers.push(w);
      workerLoad.push(0);
      workerSeen.push(0);
      liveWorkers++;
    }
  } catch (err) {
    console.warn('[terrain] workers unavailable, building on the main thread', err);
  }
  /** worker build id -> tile */
  const idToTile = new Map();
  /** worker build id -> worker index */
  const idToWorker = new Map();

  /** A worker failed to load or threw: retire it and requeue the tiles it was building. */
  function onWorkerError(workerIndex, err) {
    console.error('[terrain] worker error, retiring it', err);
    const w = workers[workerIndex];
    if (!w) return;
    w.terminate();
    workers[workerIndex] = null;
    workerLoad[workerIndex] = 0;
    liveWorkers--;
    for (const [id, wi] of idToWorker) {
      if (wi !== workerIndex) continue;
      const tile = idToTile.get(id);
      idToWorker.delete(id);
      idToTile.delete(id);
      if (!tile || tile.cancelled || !tiles.has(tile.key)) continue;
      tile.state = 'queued';
      (tile.wanted ? queue : pinQueue).push(tile);
    }
    if (liveWorkers === 0) console.warn('[terrain] no workers left, building on the main thread');
    dirty = true;
  }

  function onBuilt(msg, workerIndex) {
    if (!workers[workerIndex]) return;
    workerLoad[workerIndex]--;
    workerSeen[workerIndex] = performance.now();
    const tile = idToTile.get(msg.id);
    idToTile.delete(msg.id);
    idToWorker.delete(msg.id);
    if (!tile) return;
    if (tile.cancelled) {
      freeBuffers.push(msg.buffers);
      return;
    }
    results.push({ tile, buffers: msg.buffers, minY: msg.minY, maxY: msg.maxY });
  }

  function createMesh() {
    const g = new THREE.BufferGeometry();
    g.setIndex(new THREE.BufferAttribute(baseIndices.slice(), 1));
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(vertexCount * 3), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(vertexCount * 3), 3));
    g.setAttribute('aSurf', new THREE.BufferAttribute(new Uint8Array(vertexCount * 4), 4, true));
    g.setAttribute('aMisc', new THREE.BufferAttribute(new Uint8Array(vertexCount * 4), 4, true));
    g.setAttribute('aLook', new THREE.BufferAttribute(new Uint8Array(vertexCount * 4), 4, true));
    g.setAttribute('aLook2', new THREE.BufferAttribute(new Uint8Array(vertexCount * 4), 4, true));
    g.boundingSphere = new THREE.Sphere();
    g.boundingBox = new THREE.Box3();
    // Per-tile detail texture (true heightfield slopes at twice the vertex density) and a
    // material instance bound to it; every instance shares one program.
    const detail = new THREE.DataTexture(new Uint16Array(DM * DM * 4), DM, DM, THREE.RGBAFormat, THREE.HalfFloatType);
    detail.magFilter = THREE.LinearFilter;
    detail.minFilter = THREE.LinearFilter;
    detail.generateMipmaps = false;
    detail.colorSpace = THREE.NoColorSpace;
    const rect = new THREE.Vector4(0, 0.5 / DM, 0, 0);
    const m = new THREE.Mesh(g, sand.createTileMaterial(detail, rect));
    m.userData.detail = detail;
    m.userData.rect = rect;
    m.customDepthMaterial = sand.depthMaterial;
    m.matrixAutoUpdate = false;
    m.receiveShadow = true;
    m.visible = false;
    group.add(m);
    return m;
  }

  /** Put freshly built data into a pooled mesh. */
  function applyResult(r) {
    const { tile, buffers, minY, maxY } = r;
    const mesh = meshPool.pop() || createMesh();
    const g = mesh.geometry;
    const attrs = [
      ['position', buffers.pos],
      ['normal', buffers.nor],
      ['aSurf', buffers.surf],
      ['aMisc', buffers.misc],
      ['aLook', buffers.look],
      ['aLook2', buffers.look2],
    ];
    const old = { pos: null, nor: null, surf: null, misc: null, look: null, look2: null, detail: null, index: null };
    const oldKeys = ['pos', 'nor', 'surf', 'misc', 'look', 'look2'];
    for (let i = 0; i < 6; i++) {
      const a = g.getAttribute(attrs[i][0]);
      old[oldKeys[i]] = a.array;
      a.array = attrs[i][1];
      a.needsUpdate = true;
    }
    old.index = g.index.array;
    g.index.array = buffers.index;
    g.index.needsUpdate = true;
    const detail = mesh.userData.detail;
    old.detail = detail.image.data;
    detail.image.data = buffers.detail;
    detail.needsUpdate = true;
    // Recycle the arrays this pooled mesh held before, if they are still intact.
    if (old.pos && old.pos.length === vertexCount * 3 && old.detail.length === DM * DM * 4 && old.index.length === buffers.index.length) freeBuffers.push(old);
    const s = tile.size;
    mesh.userData.rect.x = (2 * N) / (s * DM);
    g.boundingBox.min.set(0, minY, 0);
    g.boundingBox.max.set(s, maxY, s);
    g.boundingSphere.center.set(s / 2, (minY + maxY) / 2, s / 2);
    g.boundingSphere.radius = Math.sqrt(s * s * 0.5 + ((maxY - minY) / 2) ** 2);
    mesh.position.set(tile.x0, 0, tile.z0);
    mesh.updateMatrix();
    mesh.castShadow = wantsCast(tile);
    mesh.userData.ahead = !!tile.ahead;
    tile.mesh = mesh;
    tile.state = 'ready';
    dirty = true;
  }

  function releaseTile(tile) {
    if (tile.mesh) {
      tile.mesh.visible = false;
      meshPool.push(tile.mesh);
      tile.mesh = null;
    }
    if (tile.state === 'building') tile.cancelled = true;
    tiles.delete(tile.key);
  }

  // --- Shadow casting -----------------------------------------------------------------
  const castFocus = new THREE.Vector3();
  let castAx = 0;
  let castAz = 0;
  let castTan = 10;
  /** Whether a tile should cast into the sun shadow map now. */
  function wantsCast(tile) {
    if (tile.size <= CAST_ALWAYS) return true;
    if (tile.size > CAST_MAX || castTan > 0.6) return false;
    // Toward a low sun, within the shadow box's width: the occluders of long shadows.
    const dx = tile.x0 + tile.size / 2 - castFocus.x;
    const dz = tile.z0 + tile.size / 2 - castFocus.z;
    const along = dx * castAx + dz * castAz;
    const lateral = Math.abs(dx * castAz - dz * castAx);
    // Shorter corridor below High (the far terrain shadow covers the rest on terrain;
    // objects beyond it need terrain.farShadow.install()).
    const hi = quality.name === 'high' || quality.name === 'ultra';
    const reach = Math.min(hi ? 600 : 280, 160 / Math.max(castTan, 0.08));
    return along > -tile.size * 0.71 && along < reach + tile.size * 0.71 && lateral < quality.shadowRange + tile.size * 0.71;
  }
  let castTimer = 0;
  let sunLight = null;
  function updateCasting(dt) {
    // Light direction for the depth push (the sun, or the ring light at night).
    if (!sunLight) sunLight = scene.getObjectByName('sun');
    if (sunLight && sunLight.target) sand.castDir.value.subVectors(sunLight.position, sunLight.target.position).normalize();
    castTimer -= dt;
    if (castTimer > 0) return;
    castTimer = 0.25;
    const sd = sand.castDir.value;
    const hl = Math.hypot(sd.x, sd.z);
    castAx = hl > 1e-4 ? sd.x / hl : 1;
    castAz = hl > 1e-4 ? sd.z / hl : 0;
    castTan = hl > 1e-4 ? sd.y / hl : 10;
    castFocus.copy(ctx.state && ctx.state.player && ctx.state.mode !== 'title' ? ctx.state.player.position : camera.position);
    for (const tile of tiles.values()) if (tile.mesh) tile.mesh.castShadow = wantsCast(tile);
  }

  // --- Draw order ---------------------------------------------------------------------
  // Every tile has its own material instance, and three sorts opaque draws by material id
  // before depth, which would draw the terrain in random order (heavy overdraw of a costly
  // shader). renderOrder restores front-to-back order (after other opaque objects, which
  // keep renderOrder 0 and so draw first and occlude terrain early).
  const orderList = [];
  let orderTimer = 0;
  function updateDrawOrder(dt) {
    orderTimer -= dt;
    if (orderTimer > 0) return;
    orderTimer = 0.1;
    orderList.length = 0;
    const cx = camera.position.x;
    const cz = camera.position.z;
    for (const tile of tiles.values()) {
      if (!tile.mesh || !tile.mesh.visible) continue;
      const dx = Math.max(tile.x0 - cx, 0, cx - (tile.x0 + tile.size));
      const dz = Math.max(tile.z0 - cz, 0, cz - (tile.z0 + tile.size));
      tile.sortD = dx * dx + dz * dz + tile.size * 1e-3;
      orderList.push(tile);
    }
    orderList.sort((a, b) => a.sortD - b.sortD);
    for (let i = 0; i < orderList.length; i++) orderList[i].mesh.renderOrder = 1 + i;
  }

  // --- Quadtree selection -------------------------------------------------------------
  let camX = 0;
  let camZ = 0;
  let camLift = 0;

  /** The present view wants this tile (selectTiles). */
  function want(key, level, x0, z0, size, d) {
    desired.add(key);
    let tile = tiles.get(key);
    if (!tile) {
      tile = newTile(key, level, x0, z0, size, d);
      queue.push(tile);
    }
    tile.priority = d + size * 0.05;
  }

  /** @returns {Tile} */
  function newTile(key, level, x0, z0, size, d) {
    /** @type {Tile} */
    const tile = { key, level, x0, z0, size, state: 'queued', mesh: null, priority: d, wanted: false, pinned: false, cancelled: false };
    tiles.set(key, tile);
    return tile;
  }

  // --- Tiles built ahead for a saved spot (`pin`) -----------------------------------------
  // Continue jumps the camera across the map. While the loading screen is up the preloader
  // names the spot, and the workers build its near ground whenever the present view needs
  // nothing: pinned tiles have their own queue, stay hidden, are never evicted by the present
  // view and never evict its tiles. The first view after the jump takes the ones it wants;
  // the rest are freed, not pooled.
  /** @type {{ x: number, z: number }|null} */
  let pinEye = null;
  /** A jump (game start, teleport) has happened: the pins go once the camera is there. */
  let pinSpent = false;
  /** Pins exist, or have just been let go and must be freed. */
  let pinning = false;

  function updatePins() {
    for (const tile of tiles.values()) tile.pinned = false;
    if (pinEye) {
      const present = [];
      for (const key of desired) present.push(tiles.get(key));
      for (const t of pinnedTiles(pinEye, present, quality, PIN_LIMIT[quality.name] ?? PIN_LIMIT.low)) {
        let tile = tiles.get(t.key);
        if (!tile) {
          tile = newTile(t.key, t.level, t.x0, t.z0, t.size, t.d);
          pinQueue.push(tile);
        }
        tile.pinned = true;
        if (!desired.has(t.key)) tile.priority = t.d;
      }
    }
    // Built or being built for a spot nobody goes to: free it. One still on screen is an
    // ordinary stale tile from now on (resolveVisibility).
    for (const tile of tiles.values()) {
      if (tile.ahead && !tile.pinned && !desired.has(tile.key) && tile.state !== 'queued' && !tile.mesh?.visible) freeTile(tile);
      tile.ahead = tile.pinned && !desired.has(tile.key);
      if (tile.mesh) tile.mesh.userData.ahead = tile.ahead;
    }
  }

  /** Release a tile that was never shown, with its mesh (the pool does not keep it). */
  function freeTile(tile) {
    const mesh = tile.mesh;
    tile.mesh = null;
    releaseTile(tile);
    if (!mesh) return;
    group.remove(mesh);
    mesh.geometry.dispose();
    mesh.userData.detail.dispose();
    sand.releaseTileMaterial(mesh.material);
  }

  /** Queued tiles go to the queue of the view that wants them; unwanted ones are dropped. */
  function sortQueues() {
    const queued = queue.concat(pinQueue);
    queue.length = pinQueue.length = 0;
    for (const t of queued) {
      if (t.wanted) queue.push(t);
      else if (t.pinned) pinQueue.push(t);
      else tiles.delete(t.key);
    }
    // nearest last (popped first)
    queue.sort((a, b) => b.priority - a.priority);
    pinQueue.sort((a, b) => b.priority - a.priority);
  }

  function rebuildDesired() {
    desired.clear();
    camX = camera.position.x;
    camZ = camera.position.z;
    camLift = Math.max(0, camera.position.y - heightAt(camX, camZ) - 30);
    selectTiles({ x: camX, z: camZ, lift: camLift }, quality, want);
    if (pinning) updatePins();
    if (!pinEye) pinning = false; // the pins are gone, nothing left to look after
    for (const tile of tiles.values()) tile.wanted = desired.has(tile.key);
    sortQueues();
    dirty = true;
  }

  /** Decide which ready tiles draw: keep stale tiles until their replacements are ready. */
  const kept = [];
  function resolveVisibility() {
    kept.length = 0;
    for (const tile of tiles.values()) {
      if (tile.wanted || tile.state !== 'ready') continue;
      // A tile of the saved spot counts only while it is on screen: the present view has just
      // stopped wanting it. One that was never shown stays hidden.
      if (tile.pinned && !tile.mesh.visible) continue;
      let needed = false;
      for (const key of desired) {
        const d = tiles.get(key);
        if (d && d.state !== 'ready' && overlaps(d, tile)) {
          needed = true;
          break;
        }
      }
      if (needed) kept.push(tile);
      else if (tile.pinned) tile.mesh.visible = false; // kept for the jump, hidden from here on
      else releaseTile(tile);
    }
    // Stale tiles that are not ready and not wanted are cancelled.
    for (const tile of tiles.values()) {
      if (!tile.wanted && !tile.pinned && tile.state === 'building') releaseTile(tile);
    }
    for (const tile of tiles.values()) {
      if (!tile.mesh) continue;
      if (tile.ahead) continue; // settled above: on screen only until its replacements are ready
      if (!tile.wanted) {
        tile.mesh.visible = true;
        continue;
      }
      let covered = false;
      for (let i = 0; i < kept.length; i++) {
        if (overlaps(kept[i], tile)) {
          covered = true;
          break;
        }
      }
      tile.mesh.visible = !covered;
    }
  }

  function dispatch() {
    if (liveWorkers === 0) {
      // Main-thread fallback: one tile per frame.
      const tile = queue.pop(); // never a pinned one: that would cost the title its frames
      if (!tile) return;
      const reuse = freeBuffers.pop() || null;
      const r = buildTileData(tile.x0, tile.z0, tile.size, N, reuse);
      results.push({ tile, buffers: r.buffers, minY: r.minY, maxY: r.maxY });
      return;
    }
    for (let w = 0; w < workers.length; w++) {
      if (!workers[w]) continue;
      while (workerLoad[w] < INFLIGHT_PER_WORKER) {
        const tile = queue.pop() ?? pinQueue.pop();
        if (!tile) break;
        if (workerLoad[w] === 0) workerSeen[w] = performance.now();
        tile.state = 'building';
        const id = nextId++;
        idToTile.set(id, tile);
        idToWorker.set(id, w);
        const reuse = freeBuffers.pop();
        const msg = { type: 'build', id, x0: tile.x0, z0: tile.z0, size: tile.size, n: N, reuse: reuse || null };
        workers[w].postMessage(msg, reuse ? tileTransfer(reuse) : []);
        workerLoad[w]++;
      }
    }
  }

  // --- Oasis water ----------------------------------------------------------------------
  // Integration: the oasis water surface is the dressing package's (world/dressing.js: planar
  // reflection of palms and reeds, depth transparency, wading rings, damp shore band). This
  // package keeps the shore's wet sand (aMisc.y) in the terrain shader.

  const offQuality = ctx.events.on('quality:change', () => {
    sand.setQuality(quality.name);
    farShadow.setQuality(quality.name);
    applyAnisotropy();
    dirty = true;
    rebuildTimer = REBUILD_INTERVAL;
  });

  // After a far move the whole view refills: rebuild at once and apply faster for a second.
  let boost = 0;
  const onJump = () => {
    boost = 1;
    pinSpent = true;
    dirty = true;
    rebuildTimer = REBUILD_INTERVAL;
  };
  const offTeleport = ctx.events.on('player:teleport', onJump);
  const offStart = ctx.events.on('game:start', onJump);

  /**
   * ready: every wanted tile is built and applied (wait on this before screenshots). The four
   * speak for the present view; pinned / pinnedReady count the tiles of the saved spot.
   */
  const stats = { tiles: 0, visible: 0, pending: 0, ready: false, pinned: 0, pinnedReady: 0 };

  return {
    /** Shared terrain material wrapper (uniforms: uWakePoints, uWind, textures). */
    material: sand,
    /** look-terrain interface I2: `look.createSandPropMaterial({ red, dark, salt, x, z })`, `look.sampleLook(x, z, out)`. */
    look: { createSandPropMaterial: (o) => sand.createSandPropMaterial(o), sampleLook },
    /** Far terrain self-shadow: { uniforms, glsl, state, install, sampleAt } (terrainShadow.js). */
    farShadow,
    textures,
    stats,
    /**
     * Build the near ground of a place the camera will jump to, behind everything the present
     * view needs, and keep it (hidden) until the jump. Null lets it go.
     * @param {{ x: number, z: number }|null} eye where the camera will be
     * @returns {boolean} false: not done (no worker; the main thread would pay for it)
     */
    pin(eye) {
      if (eye && liveWorkers === 0) return false;
      pinEye = eye ? { x: eye.x, z: eye.z } : null;
      pinSpent = false;
      pinning = true;
      dirty = true;
      rebuildTimer = REBUILD_INTERVAL;
      return !!eye;
    },
    /**
     * Retire every worker that has had work for `ms` without one answer (hung, or its answers
     * are lost): its tiles go to the other workers, or to the main thread when none is left.
     * @param {number} ms @returns {number} workers retired
     */
    retireSilent(ms) {
      let n = 0;
      for (let i = 0; i < workers.length; i++) {
        if (!workers[i] || workerLoad[i] === 0 || performance.now() - workerSeen[i] < ms) continue;
        onWorkerError(i, new Error(`no answer for ${Math.round(performance.now() - workerSeen[i])} ms`));
        n++;
      }
      return n;
    },
    /** @param {number} dt @param {number} t */
    update(dt, t) {
      rebuildTimer += dt;
      const moved = Math.abs(camera.position.x - lastCam.x) + Math.abs(camera.position.z - lastCam.z) > 8;
      if (rebuildTimer >= REBUILD_INTERVAL && (moved || dirty)) {
        rebuildTimer = 0;
        if (pinSpent && moved) pinEye = null; // the camera has jumped: this view takes what it wants
        if (moved || boost <= 0) pinSpent = false;
        lastCam.copy(camera.position);
        rebuildDesired();
      }
      dispatch();
      let applied = 0;
      if (boost > 0) boost -= dt;
      const budget = boost > 0 ? APPLY_PER_FRAME_BOOST : APPLY_PER_FRAME;
      while (results.length && applied < budget) {
        const r = results.shift();
        if (!tiles.has(r.tile.key) || r.tile.cancelled) {
          freeBuffers.push(r.buffers);
          continue;
        }
        applyResult(r);
        applied++;
      }
      if (dirty) {
        dirty = false;
        resolveVisibility();
        let vis = 0;
        let pending = 0;
        let ahead = 0;
        stats.pinned = stats.pinnedReady = 0;
        for (const tile of tiles.values()) {
          if (tile.ahead) ahead++;
          if (tile.pinned) {
            stats.pinned++;
            if (tile.state === 'ready') stats.pinnedReady++;
          }
          if (tile.mesh && tile.mesh.visible) vis++;
          if (tile.wanted && tile.state !== 'ready') pending++;
        }
        stats.tiles = tiles.size - ahead;
        stats.visible = vis;
        stats.pending = pending;
        stats.ready = pending === 0;
      }
      farShadow.update(camera.position, ctx.world.sunDir, dt);
      sand.update(ctx.world.wind, t, dt, ctx.world.sunDir);
      // v2-terrain S2 / S1: ground bounce from the sky's light state; dawn moisture by the
      // time of day (1 at 0.24-0.27, gone by 0.33).
      const atmo = ctx.world.atmo;
      if (atmo) {
        sand.uniforms.uBounceCol.value.copy(atmo.uniforms.uBounceCol.value).multiplyScalar(1 - atmo.uniforms.uStorm.value * 0.5);
        sand.uniforms.uSwExposure.value = atmo.uniforms.uExposure.value;
        // v2-terrain K4 (High+): cloud shadows follow the dome's cumulus (same tile, drift, cover); by
        // day only, none in storms.
        const cl = atmo.cloud;
        if (cl) {
          sand.uniforms.uSwCloud.value = cl.uCloud.value;
          sand.uniforms.uSwCloudOff.value.copy(cl.uCloudOff.value);
          const sy = ctx.world.sunDir ? ctx.world.sunDir.y : 1;
          const day = Math.min(1, Math.max(0, (sy - 0.02) / 0.13));
          sand.uniforms.uSwCloudK.value.set(cl.uCover.value, cl.uCloudOn.value * day * (1 - atmo.uniforms.uStorm.value));
        }
      }
      const tod = ctx.world.time ? ctx.world.time.t : 0.5;
      sand.uniforms.uDew.value = tod < 0.24 ? (tod > 0.2 ? (tod - 0.2) / 0.04 : 0) : tod <= 0.27 ? 1 : tod < 0.33 ? 1 - (tod - 0.27) / 0.06 : 0;
      updateCasting(dt);
      updateDrawOrder(dt);
    },
    dispose() {
      offQuality();
      offTeleport();
      offStart();
      for (const w of workers) if (w) w.terminate();
      for (const tile of [...tiles.values()]) releaseTile(tile);
      for (const m of meshPool) {
        m.geometry.dispose();
        m.userData.detail.dispose();
      }
      farShadow.dispose();
      scene.remove(group);
      sand.dispose();
    },
  };
}
