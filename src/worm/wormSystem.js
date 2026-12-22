/**
 * The Waker system (spec wp1-waker section 5): input -> sim -> `ctx.state.worm` -> spine
 * texture, mesh rig and material uniforms -> effects -> events.
 *
 * Integration with the mesh, material and effects modules (wp/worm-visual,
 * docs/notes/worm-visual.md):
 * - `mats = createWormMaterial(ctx)`, `mesh = createWormMesh(ctx, mats, opts)`,
 *   `fx = createWormFx(ctx, opts)` (the extra `opts` are ignored by that package).
 * - Every frame: `mesh.writeSpine(sim.spine, hx, hy, hz)` (world-space spine; the mesh
 *   stores it relative to the head and moves its own group, which it adds to the scene),
 *   `mesh.setVisible(inFrustum)`, rig uniforms (`uJaw`, `uJawLow`, `uHeadYaw`, `uSail`,
 *   `uSpeed01`, `uGlow`, `uSurge`, `uDust`, `uWet`, `uSandColor` from the sand shader)
 *   written as `.value` into `mesh.uniforms`, then `mesh.update(dt, t)` and
 *   `fx.update(dt, t, { spine, speed, emergence, velocity, phase, surging, rearing })`, or
 *   `fx.update(dt, t, null)` while no Waker is present.
 * - Older mesh contract (no `writeSpine`, non-null `object3d`): the object is parented under
 *   a group at the head and our own head-relative `tSpine` is uploaded.
 * - Neither (the foundation stub): a temporary debug tube is drawn from the spine.
 * @module worm/wormSystem
 */
import * as THREE from 'three';
import { createWormSim, WORM, AI, speed01, smoothstep } from './wormSim.js';
import { createWormMaterial } from './wormMaterial.js';
import { createWormMesh } from './wormMesh.js';
import { createWormFx } from './wormFx.js';
import { mulberry32 } from '../core/rng.js';

const N = WORM.NODE;
const RIG_KEYS = ['uJaw', 'uJawLow', 'uHeadYaw', 'uSail', 'uGlow', 'uSurge', 'uDust', 'uWet', 'uSpeed', 'uSpeed01', 'uLipSand'];
/**
 * Sand on the jaws: pours off over LIP_SAND_OFF s once the mouth swings open, settles back over
 * LIP_SAND_ON s while they rest. Moving, they keep ploughing it up and it keeps running out
 * between the teeth (wormFx emitLipSpill).
 */
const LIP_SAND_OFF = 2.5;
const LIP_SAND_ON = 20;
/** Mouth-open amounts at or below this are the jaws at rest (mouthDriver CRUISE and its wobble). */
const JAW_REST = 0.2;
const SAND_COLOR = new THREE.Color('#c8a474');

/** Frame-rate independent smoothing factor for time constant tau. */
function lerpK(dt, tau) {
  return 1 - Math.exp(-dt / tau);
}

/**
 * Temporary debug body: an elliptical tube along the spine, rebuilt on the CPU each frame.
 * Used only while the real mesh module is a stub.
 */
function createDebugBody() {
  const RAD = 18;
  const geo = new THREE.BufferGeometry();
  // One extra vertex: the closed, pointed snout tip (no open circular end).
  const TIP = N * RAD;
  const pos = new Float32Array((N * RAD + 1) * 3);
  const nor = new Float32Array((N * RAD + 1) * 3);
  const col = new Float32Array((N * RAD + 1) * 3);
  /** Snout taper: the first nodes narrow toward the tip. */
  const taper = (i) => (i === 0 ? 0.5 : i === 1 ? 0.78 : i === 2 ? 0.93 : 1);
  const index = [];
  for (let i = 0; i < N - 1; i++) {
    for (let j = 0; j < RAD; j++) {
      const a = i * RAD + j;
      const b = i * RAD + ((j + 1) % RAD);
      const c = a + RAD;
      const d = b + RAD;
      index.push(a, b, c, b, d, c);
    }
  }
  // Snout: a cone from ring 0 to the tip.
  for (let j = 0; j < RAD; j++) index.push(TIP, (j + 1) % RAD, j);
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < RAD; j++) {
      const th = (j / RAD) * Math.PI * 2;
      const dorsal = Math.cos(th);
      // Darker belly, lighter back; banding every second node shows travel.
      const band = i % 2 === 0 ? 1 : 0.86;
      const k = (0.55 + 0.45 * Math.max(0, dorsal)) * band;
      const o = (i * RAD + j) * 3;
      col[o] = 0.3 * k;
      col[o + 1] = 0.24 * k;
      col[o + 2] = 0.2 * k;
    }
  }
  col[TIP * 3] = 0.22;
  col[TIP * 3 + 1] = 0.18;
  col[TIP * 3 + 2] = 0.15;
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setIndex(index);
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0 });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'waker-debug-body';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return {
    mesh,
    /**
     * @param {Float32Array} spine world-space spine (sim layout)
     * @param {THREE.Vector3} origin head position (group origin)
     */
    update(spine, origin) {
      for (let i = 0; i < N; i++) {
        const p = i * 4;
        const f = (N + i) * 4;
        const u = (2 * N + i) * 4;
        const fx = spine[f];
        const fy = spine[f + 1];
        const fz = spine[f + 2];
        const ux = spine[u];
        const uy = spine[u + 1];
        const uz = spine[u + 2];
        // r = up x f (shader convention).
        const rx = uy * fz - uz * fy;
        const ry = uz * fx - ux * fz;
        const rz = ux * fy - uy * fx;
        const R = spine[p + 3] * taper(i);
        const px = spine[p] - origin.x;
        const py = spine[p + 1] - origin.y;
        const pz = spine[p + 2] - origin.z;
        for (let j = 0; j < RAD; j++) {
          const th = (j / RAD) * Math.PI * 2;
          const s = Math.sin(th);
          const c = Math.cos(th);
          const o = (i * RAD + j) * 3;
          pos[o] = px + rx * s * R * 1.06 + ux * c * R * 0.94;
          pos[o + 1] = py + ry * s * R * 1.06 + uy * c * R * 0.94;
          pos[o + 2] = pz + rz * s * R * 1.06 + uz * c * R * 0.94;
          nor[o] = rx * s + ux * c;
          nor[o + 1] = ry * s + uy * c;
          nor[o + 2] = rz * s + uz * c;
        }
        if (i === 0) {
          // Tip 2.8 R ahead of the (tapered) head ring, a little low: a wedge, not a mouth.
          const t = TIP * 3;
          pos[t] = px + fx * R * 2.8 - ux * R * 0.25;
          pos[t + 1] = py + fy * R * 2.8 - uy * R * 0.25;
          pos[t + 2] = pz + fz * R * 2.8 - uz * R * 0.25;
          nor[t] = fx;
          nor[t + 1] = fy;
          nor[t + 2] = fz;
        }
      }
      geo.attributes.position.needsUpdate = true;
      geo.attributes.normal.needsUpdate = true;
    },
    dispose() {
      geo.dispose();
      mat.dispose();
    },
  };
}

/**
 * @param {import('../main.js').Ctx} ctx
 */
export function createWormSystem(ctx) {
  const { world, events, input, scene, camera } = ctx;
  // Integration: tall set dressing (rib feet of the Ribs, columns) blocks the Waker like rock
  // ground does. The sim's distance cache relies on a 1-Lipschitz lower bound, so prop
  // clearance is capped at PROP_SENSE (a constant is 1-Lipschitz) and min()'d with rock.
  const PROP_SENSE = 250;
  const PROP_MIN_HEIGHT = 10; // dressing: low pieces (vertebrae, walls, sledges) are ridden over
  const PROP_BODY = 1; // the sim keeps the flank off whatever this measures (AI.COLLIDE holds the radius)
  /** @type {number[]} */
  const propOut = [];
  /** @param {number} x @param {number} z */
  function blockedDistance(x, z) {
    const rock = world.rockDistance(x, z);
    const dressing = ctx.systems.dressing;
    if (!dressing?.obstaclesNear) return rock;
    let best = PROP_SENSE;
    const n = dressing.obstaclesNear(x, z, PROP_SENSE, propOut, PROP_MIN_HEIGHT);
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      const d = Math.hypot(propOut[o] - x, propOut[o + 1] - z) - propOut[o + 2] - PROP_BODY;
      if (d < best) best = d;
    }
    return Math.min(rock, Math.max(0, best));
  }
  // Past the charted square (plus 300 m) the Waker turns back in, as it does from rock.
  const edgeHalf = world.CHART_HALF ? world.CHART_HALF + 300 : Infinity;
  const sim = createWormSim({ heightAt: world.heightAt, rockDistance: blockedDistance, edgeHalf }, mulberry32((world.seed ^ 0x5eed) >>> 0));
  const rng = mulberry32((world.seed ^ 0xa11ce) >>> 0);

  const spineData = new Float32Array(N * 3 * 4);
  const ownSpine = new THREE.DataTexture(spineData, N, 3, THREE.RGBAFormat, THREE.FloatType);
  ownSpine.magFilter = THREE.NearestFilter;
  ownSpine.minFilter = THREE.NearestFilter;
  ownSpine.generateMipmaps = false;
  ownSpine.needsUpdate = true;

  /** Plain rig numbers, also mirrored into any uniforms the mesh or material exposes. */
  const rig = {
    uJaw: 0,
    uJawLow: 0,
    uHeadYaw: 0,
    uSail: 1,
    uGlow: 0.35,
    uSurge: 0,
    uDust: 0.85,
    uWet: 0.4,
    uTime: 0,
    uSpeed: 0,
    uSpeed01: 0,
    uLipSand: 1,
    uSandColor: SAND_COLOR.clone(),
  };

  const material = createWormMaterial(ctx);
  const mesh = createWormMesh(ctx, material, { tSpine: ownSpine, rig, sim });
  const tSpine = mesh && /** @type {any} */ (mesh).tSpine && /** @type {any} */ (mesh).tSpine.isDataTexture ? /** @type {any} */ (mesh).tSpine : ownSpine;
  const fx = createWormFx(ctx, { uniforms: /** @type {any} */ (material)?.uniforms ?? { tSpine: { value: tSpine } } });
  /** Mesh owns its spine texture and group placement (wp/worm-visual contract). */
  const meshWrites = !!(mesh && typeof (/** @type {any} */ (mesh).writeSpine) === 'function');
  const fxSrc = {
    spine: sim.spine,
    speed: 0,
    emergence: 0,
    velocity: { x: 0, y: 0, z: 0 },
    phase: 'none',
    surging: false,
    rearing: 0,
    /** Mouth: open amount, its rate (1/s), the lip sand coat and the lip rim points (spine space). */
    jaw: 0,
    jawRate: 0,
    lipSand: 1,
    lipRim: /** @type {Float32Array|null} */ (null),
  };
  let prevHX = 0;
  let prevJaw = 0;
  let prevShut = 0;
  let prevHZ = 0;

  /** @type {Array<Record<string, {value: any}>>} */
  const uniformSets = [];
  for (const u of [/** @type {any} */ (mesh)?.uniforms, /** @type {any} */ (material)?.uniforms, /** @type {any} */ (material)?.userData?.uniforms]) {
    if (u && typeof u === 'object' && !uniformSets.includes(u)) uniformSets.push(u);
  }
  for (const u of uniformSets) {
    if (u.tSpine && !u.tSpine.value) u.tSpine.value = tSpine;
    if (u.uDS) u.uDS.value = WORM.DS;
  }

  const group = new THREE.Group();
  group.name = 'waker';
  group.visible = false;
  scene.add(group);
  const realMesh = meshWrites || !!(mesh && mesh.object3d);
  /** @type {ReturnType<typeof createDebugBody> | null} */
  const debugBody = realMesh ? null : createDebugBody();
  if (debugBody) group.add(debugBody.mesh);
  else if (!meshWrites) group.add(/** @type {THREE.Object3D} */ (mesh.object3d));

  // Additive state fields (spec section 0).
  const ws = /** @type {any} */ (ctx.state.worm);
  ws.yawRate = 0;
  ws.surging = false;
  ws.saddleFwd = new THREE.Vector3(0, 0, 1);
  ws.jaw = 0;
  ws.sub = '';
  ws.rear = 0;

  const cmd = { steer: 0, throttle: 0, surge: false, breach: false, roar: false };
  const NO_CMD = { steer: 0, throttle: 0, surge: false, breach: false, roar: false };
  const frustum = new THREE.Frustum();
  const projView = new THREE.Matrix4();
  // Centred on the head: the whole body (and its tail effects) fits inside LENGTH + 30 m.
  const sphere = new THREE.Sphere(new THREE.Vector3(), WORM.LENGTH + 30);
  const head = new THREE.Vector3();

  let wasSurging = false;
  let wasPresent = false;
  let roarFlash = 0;
  let surgeU = 0;
  let sailU = 1;
  let dustHold = 0;
  let dustDrop = 0;
  let prevE = 0;

  function forward(type, payload) {
    if (type === 'worm:roar') roarFlash = 3;
    if (type === 'worm:breach:start') dustDrop = 3;
    events.emit(type, payload);
  }

  const offBloom = events.on('bloom:collect', (e) => sim.addVigor((e && e.amount) || 0));
  const offDressing = events.on('dressing:ready', () => sim.resetRockCache());

  function isSand(x, z) {
    const s = world.surfaceAt(x, z);
    return s === 'sand' || s === 'salt';
  }

  /**
   * Clearance of the approach line from (ax, az) (spawn) to (bx, bz) (the player).
   * The line must stay AI.SPAWN_ROCK from rock, except over the last NEAR_RUN m before the player, where
   * `nearNeed` applies (the horn is legal 40 m from rock). Returns the smallest margin
   * (distance minus requirement; negative = blocked, -Infinity = crosses rock).
   * rockDistance is a ring search: a sample d metres from rock vouches for the next
   * d - need metres, so open sand needs one or two queries.
   */
  /** The final run in to the Caller, where the horn's own rock rule applies instead. */
  const NEAR_RUN = AI.FAR_TO_PASS;
  function lineMargin(ax, az, bx, bz, nearNeed) {
    const len = Math.hypot(bx - ax, bz - az);
    const n = Math.max(1, Math.ceil(len / 40));
    for (let i = 0; i < n; i++) {
      const k = i / n;
      if (world.surfaceAt(ax + (bx - ax) * k, az + (bz - az) * k) === 'rock') return -Infinity;
    }
    let margin = Infinity;
    for (let along = 0; along <= len; ) {
      const k = along / Math.max(len, 1e-6);
      const need = along > len - NEAR_RUN ? nearNeed : AI.SPAWN_ROCK;
      const d = world.rockDistance(ax + (bx - ax) * k, az + (bz - az) * k);
      margin = Math.min(margin, d - need);
      along += Math.max(25, d - need);
    }
    return margin;
  }

  function cameraBearing() {
    camera.getWorldDirection(head);
    return Math.atan2(head.x, head.z);
  }

  /**
   * Spawn out of view and approach `target` (spec 5 spawn search). Emits worm:summoned.
   * @param {{x: number, z: number}} target
   * @param {{ distance?: number, sandOnly?: boolean }} [opts] debug: fixed distance, only
   *   require sand at the spawn point
   * @returns {boolean} false if no candidate was usable
   */
  function spawnApproach(target, opts = {}) {
    const back = cameraBearing() + Math.PI;
    const playerRock = opts.sandOnly ? 600 : world.rockDistance(target.x, target.z);
    const nearNeed = Math.max(0, Math.min(AI.SPAWN_ROCK, playerRock - 10));
    let bestX = 0;
    let bestZ = 0;
    let bestMargin = -Infinity;
    for (let k = 0; k < 24; k++) {
      // Candidates fan out from directly behind the camera over the full circle.
      const off = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * (Math.PI / 12);
      const ang = back + off + (rng() - 0.5) * 0.15;
      const dist = opts.distance ?? AI.SPAWN_MIN + rng() * (AI.SPAWN_MAX - AI.SPAWN_MIN);
      const x = target.x + Math.sin(ang) * dist;
      const z = target.z + Math.cos(ang) * dist;
      // Never spawn on rock or within SPAWN_ROCK of it (30 m for the short debug summon).
      if (!isSand(x, z)) continue;
      const here = world.rockDistance(x, z);
      if (here < (opts.sandOnly ? 30 : AI.SPAWN_ROCK)) continue;
      const margin = opts.sandOnly ? here : lineMargin(x, z, target.x, target.z, nearNeed);
      if (margin > bestMargin) {
        bestMargin = margin;
        bestX = x;
        bestZ = z;
      }
      if (margin >= 0) break;
    }
    // Fallback: the sand candidate with the most clearance; none on sand means failure, so
    // the horn reports it and can be tried again.
    if (bestMargin === -Infinity) return false;
    sim.setTarget(target.x, target.z);
    sim.spawn(bestX, bestZ, Math.atan2(target.x - bestX, target.z - bestZ), { phase: 'approach', emergence: 0.12, speed: AI.V_FAR });
    writeState();
    const eta = Math.hypot(target.x - bestX, target.z - bestZ) / AI.V_FAR;
    events.emit('worm:summoned', { eta });
    return true;
  }

  /**
   * Debug: place a Waker circling `center` at `dist` metres, half emerged.
   * @param {{x: number, z: number}} center
   * @param {number} dist
   */
  function spawnNear(center, dist) {
    let ang = cameraBearing() + 0.9;
    for (let k = 0; k < 16; k++) {
      const a = ang + k * 0.4;
      if (isSand(center.x + Math.sin(a) * dist, center.z + Math.cos(a) * dist)) {
        ang = a;
        break;
      }
    }
    const x = center.x + Math.sin(ang) * dist;
    const z = center.z + Math.cos(ang) * dist;
    sim.setTarget(center.x, center.z);
    // Tangent heading so the orbit starts smoothly.
    sim.spawn(x, z, ang + Math.PI / 2, { phase: 'circle', emergence: 0.5, speed: AI.V_CIRCLE, center });
    writeState();
  }

  function writeState() {
    const s = sim.state;
    ws.present = s.present;
    ws.position.set(s.x, s.y, s.z);
    ws.heading = s.heading;
    ws.speed = s.speed;
    ws.vigor = s.vigor;
    ws.phase = s.phase;
    ws.sub = s.sub;
    ws.saddle.set(s.saddle[0], s.saddle[1], s.saddle[2]);
    ws.saddleUp.set(s.saddleUp[0], s.saddleUp[1], s.saddleUp[2]);
    ws.saddleFwd.set(s.saddleFwd[0], s.saddleFwd[1], s.saddleFwd[2]);
    ws.emergence = s.emergence;
    ws.yawRate = s.yawRate;
    ws.surging = s.surging;
    ws.jaw = s.jaw;
    ws.rear = s.rear;
  }

  function updateRig(dt, t) {
    const s = sim.state;
    const v = s.speed;
    rig.uJaw = s.jaw;
    for (const u of uniformSets) if (u.uShut) u.uShut.value.fromArray(s.shut);
    rig.uJawLow += (s.jaw - rig.uJawLow) * lerpK(dt, 0.08);
    // Sand on the jaws pours off as they swing open and gathers back while they rest.
    if (s.jaw > JAW_REST + 0.02) rig.uLipSand = Math.max(0, rig.uLipSand - dt / LIP_SAND_OFF);
    else rig.uLipSand = Math.min(1, rig.uLipSand + dt / LIP_SAND_ON);
    const hy = Math.max(-0.22, Math.min(0.22, (s.yawRate / 0.38) * 0.22));
    rig.uHeadYaw += (hy - rig.uHeadYaw) * lerpK(dt, 0.3);
    sailU += ((s.surging ? 0.45 : 1) - sailU) * lerpK(dt, 0.4);
    rig.uSail = sailU;
    surgeU = s.surging ? Math.min(1, surgeU + dt / 0.3) : Math.max(0, surgeU - dt / 0.8);
    rig.uSurge = surgeU;
    roarFlash = Math.max(0, roarFlash - (3 / 0.8) * dt);
    let glow = 0.35 + 0.45 * smoothstep(WORM.V_MIN, WORM.V_CRUISE, v) + 1.4 * smoothstep(WORM.V_CRUISE, WORM.V_SURGE, v);
    if (v < 2) glow *= 1 + 0.25 * Math.sin(Math.PI * 2 * 0.25 * t);
    glow += roarFlash;
    if (s.phase === 'stunned') {
      const tick = Math.floor(t * 9);
      const h = Math.sin(tick * 12.9898) * 43758.5453;
      glow = h - Math.floor(h) > 0.7 ? 1 : 0.1;
    }
    rig.uGlow = glow;
    // Dust: settles while emerged, drops after sand pours off.
    if (prevE <= 0.3 && s.emergence > 0.3) dustDrop = 3;
    prevE = s.emergence;
    dustHold = s.emergence > 0.3 ? dustHold + dt : 0;
    if (dustDrop > 0) {
      dustDrop -= dt;
      rig.uDust = 0.25;
    } else {
      const want = dustHold > 8 ? 0.85 : rig.uDust;
      rig.uDust += (want - rig.uDust) * lerpK(dt, 6);
    }
    rig.uWet = 0.4 + 0.6 * speed01(v);
    rig.uTime = t;
    rig.uSpeed = speed01(v);
    rig.uSpeed01 = rig.uSpeed;
    const sandU = /** @type {any} */ (ctx.systems).world?.terrain?.material?.uniforms?.uSandColor;
    if (sandU && sandU.value && sandU.value.isColor) rig.uSandColor.copy(sandU.value);
    for (let i = 0; i < uniformSets.length; i++) {
      const u = uniformSets[i];
      for (let j = 0; j < RIG_KEYS.length; j++) {
        const key = RIG_KEYS[j];
        if (u[key] && typeof u[key].value === 'number') u[key].value = rig[key];
      }
      if (u.uSandColor && u.uSandColor.value && u.uSandColor.value.isColor) u.uSandColor.value.copy(rig.uSandColor);
    }
  }

  function writeSpine() {
    const sp = sim.spine;
    const ox = sp[0];
    const oy = sp[1];
    const oz = sp[2];
    const data = /** @type {Float32Array} */ (tSpine.image.data);
    for (let i = 0; i < N; i++) {
      const o = i * 4;
      data[o] = sp[o] - ox;
      data[o + 1] = sp[o + 1] - oy;
      data[o + 2] = sp[o + 2] - oz;
      data[o + 3] = sp[o + 3];
      const o1 = (N + i) * 4;
      data[o1] = sp[o1];
      data[o1 + 1] = sp[o1 + 1];
      data[o1 + 2] = sp[o1 + 2];
      data[o1 + 3] = sp[o1 + 3] - oy;
    }
    data.set(sp.subarray(2 * N * 4, 3 * N * 4), 2 * N * 4);
    tSpine.needsUpdate = true;
  }

  const system = {
    sim,
    rig,
    tSpine,
    /** World-space spine (sim layout, see wormSim). */
    get spine() {
      return sim.spine;
    },
    /** True when the real mesh module is present (no debug body). */
    realMesh,
    spawnApproach,
    spawnNear,
    /** @param {string} phase @param {Record<string, any>} [params] */
    setPhase(phase, params) {
      if (!sim.state.present) return;
      sim.setTarget(ctx.state.player.position.x, ctx.state.player.position.z);
      sim.setPhase(phase, params);
    },
    /** @param {boolean} r */
    setRidden(r) {
      sim.setRidden(r);
    },
    /** @param {number} n */
    addVigor(n) {
      sim.addVigor(n);
    },
    remove() {
      sim.remove();
      writeState();
      group.visible = false;
      // No trail crumbs survive a removal (the next Waker would bridge to them).
      fx.reset();
      wasPresent = false;
    },
    /** @param {number} dt @param {number} t */
    update(dt, t) {
      const mode = ctx.state.mode;
      const live = mode !== 'paused' && mode !== 'map' && mode !== 'title';
      if (live && sim.state.present) {
        let c = NO_CMD;
        // While he gets off, A and D choose his side: they no longer steer.
        if (mode === 'riding' && /** @type {any} */ (ctx.state).ride?.phase !== 'dismounting') {
          cmd.steer = -input.move.x;
          cmd.throttle = input.move.y;
          cmd.surge = input.down('ShiftLeft') || input.down('ShiftRight');
          cmd.breach = input.pressed('Space');
          cmd.roar = input.pressed('KeyF');
          c = cmd;
        }
        const p = ctx.state.player.position;
        sim.setTarget(p.x, p.z);
        sim.step(dt, c);
        sim.drainEvents(forward);
      }
      writeState();
      if (sim.state.surging !== wasSurging) {
        wasSurging = sim.state.surging;
        events.emit(wasSurging ? 'worm:surge:start' : 'worm:surge:end');
      }
      // A new Waker (summon, respawn): its trail starts fresh, never joined to the old one.
      if (sim.state.present && !wasPresent) {
        fx.reset();
        // Nor do its jaws throw sand for the way the old one's stood.
        const s = sim.state;
        prevJaw = s.jaw;
        prevShut = (s.shut[0] + s.shut[1] + s.shut[2] + s.shut[3]) / 4;
      }
      wasPresent = sim.state.present;
      if (!sim.state.present) {
        group.visible = false;
        if (meshWrites) /** @type {any} */ (mesh).setVisible?.(false);
        fx.update(dt, t, null);
        return;
      }
      head.set(sim.spine[0], sim.spine[1], sim.spine[2]);
      projView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(projView);
      sphere.center.copy(head);
      const inView = frustum.intersectsSphere(sphere);
      if (meshWrites) {
        /** @type {any} */ (mesh).writeSpine(sim.spine, head.x, head.y, head.z);
        /** @type {any} */ (mesh).setVisible?.(inView);
      } else {
        writeSpine();
        group.position.copy(head);
        group.visible = inView;
      }
      updateRig(dt, t);
      if (debugBody && inView) debugBody.update(sim.spine, head);
      mesh.update(dt, t, rig);
      const s = sim.state;
      const inv = dt > 0 ? 1 / dt : 0;
      fxSrc.speed = s.speed;
      fxSrc.emergence = s.emergence;
      fxSrc.velocity.x = (s.x - prevHX) * inv;
      fxSrc.velocity.z = (s.z - prevHZ) * inv;
      if (!(Math.abs(fxSrc.velocity.x) < 200 && Math.abs(fxSrc.velocity.z) < 200)) {
        fxSrc.velocity.x = Math.sin(s.heading) * s.speed;
        fxSrc.velocity.z = Math.cos(s.heading) * s.speed;
      }
      prevHX = s.x;
      prevHZ = s.z;
      fxSrc.phase = s.phase;
      fxSrc.surging = s.surging;
      fxSrc.rearing = s.rear;
      fxSrc.jawRate = dt > 0 ? (s.jaw - prevJaw) / dt : 0;
      prevJaw = s.jaw;
      // Sand and dust fall from the lobes as they slam together, and a little as they part.
      const shut = (s.shut[0] + s.shut[1] + s.shut[2] + s.shut[3]) / 4;
      if (dt > 0) fxSrc.jawRate = Math.max(fxSrc.jawRate, 0.6 * Math.abs(shut - prevShut) / dt);
      prevShut = shut;
      fxSrc.jaw = s.jaw;
      // At rest sand runs from between the teeth only as far as the head is ploughing.
      fxSrc.lipSand = rig.uLipSand * (s.jaw > JAW_REST + 0.02 ? 1 : 0.5 * Math.min(1, s.speed / WORM.V_CRUISE));
      fxSrc.lipRim = /** @type {any} */ (mesh).lipRim ?? null;
      fx.update(dt, t, fxSrc);
    },
    dispose() {
      offBloom();
      offDressing();
      scene.remove(group);
      mesh.dispose();
      fx.dispose();
      if (debugBody) debugBody.dispose();
      ownSpine.dispose();
      const m = /** @type {any} */ (material);
      if (m && typeof m.dispose === 'function') m.dispose();
    },
  };
  return system;
}
