/**
 * Development-only Waker poses for screenshot captures. Builds a believable spine over the
 * real terrain (straight cruise half-buried, S-curve, rearing with the head about REAR_H up,
 * breaching with the front 150 m airborne and the head about BREACH_H up),
 * mounts the Waker mesh and effects into the scene, and can pin the camera to a fixed eye
 * and target. Driven from `tools/views/worm-visual.json` through `ctx` in the page.
 *
 * Not imported by the game; the views load it with a dynamic import.
 * @module worm/devPose
 */
import * as THREE from 'three';
import { SPINE_NODES, SPINE_DS, createWormMaterial } from './wormMaterial.js';
import { createWormMesh, restRadius } from './wormMesh.js';
import { createWormFx } from './wormFx.js';
import { WORM, SCALE, REAR_H, BREACH_H, speed01 } from './wormSim.js';

const LK = SCALE.LEN_K;
/** Rear pose arc scale (the sim's: REAR_H over the old ~49 m rear). */
const RK = REAR_H / 49;

const ROW = SPINE_NODES * 4;

/**
 * @typedef {Object} PoseOptions
 * @property {'cruise'|'scurve'|'rear'|'breach'} [pose]
 * @property {number} hx  head x (for 'rear': x of the point where the body leaves the sand)
 * @property {number} hz  head z (likewise)
 * @property {number} heading  radians, forward = (sin h, 0, cos h)
 * @property {number} [emergence]  0..1 fraction of the body height above the sand
 * @property {number} [rearHeight] metres the head rises above the sand ('rear', 'breach')
 * @property {number} [amp]  S-curve half amplitude, radians of heading swing
 * @property {number} [curl] 'rear': degrees the head bows forward at the top (default 50; the
 *   simulation's rear curls the head down over the Caller, about 110)
 */

/**
 * Build a world-space spine (WP1 2.1 layout: 3 rows of WORM.NODE RGBA) for a dev pose.
 * Pure apart from `heightAt`.
 * @param {(x: number, z: number) => number} heightAt
 * @param {PoseOptions} o
 * @param {Float32Array} [out]
 * @returns {{ spine: Float32Array, head: THREE.Vector3 }}
 */
export function buildPoseSpine(heightAt, o, out = new Float32Array(ROW * 3)) {
  const pose = o.pose || 'cruise';
  const e = o.emergence ?? 0.5;
  const px = new Float64Array(SPINE_NODES);
  const py = new Float64Array(SPINE_NODES);
  const pz = new Float64Array(SPINE_NODES);
  const hd = new Float64Array(SPINE_NODES);
  const sand = new Float64Array(SPINE_NODES);
  const lift = new Float64Array(SPINE_NODES);
  const lifted = pose === 'rear' || pose === 'breach';
  // Arc length from the head back to where the body leaves the sand.
  const rearBase = pose === 'breach' ? 170 : 62 * RK;

  // Horizontal path, laid from the head (or the rear base) backwards.
  const headingAt = (s) => {
    if (pose === 'scurve') return o.heading + (o.amp ?? 0.55) * Math.sin((2 * Math.PI * s) / (120 * LK));
    return o.heading + (lifted ? 0.08 * Math.sin(s / (30 * LK)) : 0);
  };
  let x = o.hx;
  let z = o.hz;
  const startNode = lifted ? Math.round(rearBase / SPINE_DS) : 0;
  for (let i = startNode; i < SPINE_NODES; i++) {
    const s = i * SPINE_DS;
    if (i > startNode) {
      const h = headingAt(s - SPINE_DS * 0.5);
      x -= Math.sin(h) * SPINE_DS;
      z -= Math.cos(h) * SPINE_DS;
    }
    px[i] = x;
    pz[i] = z;
    hd[i] = headingAt(s);
  }
  if (lifted) {
    // Pitch profile from the base to the snout. Rear: rises to near vertical, the head bows
    // forward. Breach: a leaping arch that climbs out of the sand and levels at the head.
    const H = o.rearHeight ?? (pose === 'breach' ? BREACH_H : REAR_H);
    const pitchAt = (w) =>
      (pose === 'breach' ? 62 * Math.pow(1 - w, 0.9) - 14 * smoothstep(0.8, 1.0, w) : 84 * smoothstep(0, 0.4, w) - (o.curl ?? 50) * smoothstep(0.78, 1.0, w)) * (Math.PI / 180);
    let rise = 0;
    for (let i = startNode - 1; i >= 0; i--) rise += Math.sin(pitchAt((rearBase - i * SPINE_DS) / rearBase)) * SPINE_DS;
    const k = H / Math.max(1, rise);
    let fx = o.hx;
    let fz = o.hz;
    let up = 0;
    for (let i = startNode - 1; i >= 0; i--) {
      const s = i * SPINE_DS;
      const pitch = pitchAt((rearBase - s) / rearBase);
      const h = headingAt(s);
      const horiz = Math.cos(pitch) * SPINE_DS;
      fx += Math.sin(h) * horiz;
      fz += Math.cos(h) * horiz;
      up += Math.sin(pitch) * SPINE_DS * k;
      px[i] = fx;
      pz[i] = fz;
      hd[i] = h;
      lift[i] = up;
    }
  }
  for (let i = 0; i < SPINE_NODES; i++) sand[i] = heightAt(px[i], pz[i]);
  // Base height for rearing nodes: the sand at the base, not under each node.
  if (lifted) for (let i = 0; i < startNode; i++) sand[i] = sand[startNode];

  for (let i = 0; i < SPINE_NODES; i++) {
    let sum = 0;
    let n = 0;
    for (let j = Math.max(0, i - 5); j <= Math.min(SPINE_NODES - 1, i + 5); j++) {
      sum += sand[j];
      n++;
    }
    const ySm = sum / n;
    const s = i * SPINE_DS;
    const R = restRadius(s) * (1 + 0.025 * Math.sin(2 * Math.PI * (s / (WORM.LENGTH / 4))));
    const lat = 0.9 * SCALE.RAD_K * smoothstep(8 * SCALE.HEAD_K, 40 * LK, s) * Math.sin((2 * Math.PI * s) / (70 * LK));
    const ei = lifted && i < startNode ? 0.5 : e - 0.25 * smoothstep(110 * LK, WORM.LENGTH, s) * (pose === 'cruise' ? 1 : 0.6);
    py[i] = ySm + 0.94 * R * (2 * ei - 1) + lift[i];
    px[i] += Math.cos(hd[i]) * lat;
    pz[i] -= Math.sin(hd[i]) * lat;
    out[i * 4] = px[i];
    out[i * 4 + 1] = py[i];
    out[i * 4 + 2] = pz[i];
    out[i * 4 + 3] = R;
    out[ROW + i * 4 + 3] = sand[i];
    out[2 * ROW + i * 4 + 3] = ei;
  }
  // Forward (toward the snout) and a stable up perpendicular to it.
  const f = new THREE.Vector3();
  const r = new THREE.Vector3();
  const u = new THREE.Vector3();
  const Y = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < SPINE_NODES; i++) {
    const a = Math.max(0, i - 1);
    const b = Math.min(SPINE_NODES - 1, i + 1);
    f.set(px[a] - px[b], py[a] - py[b], pz[a] - pz[b]).normalize();
    r.set(Math.sin(hd[i]), 0, Math.cos(hd[i])).cross(Y).normalize();
    u.crossVectors(r, f).normalize();
    out[ROW + i * 4] = f.x;
    out[ROW + i * 4 + 1] = f.y;
    out[ROW + i * 4 + 2] = f.z;
    out[2 * ROW + i * 4] = u.x;
    out[2 * ROW + i * 4 + 1] = u.y;
    out[2 * ROW + i * 4 + 2] = u.z;
  }
  return { spine: out, head: new THREE.Vector3(px[0], py[0], pz[0]) };
}

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/**
 * Mount (or re-pose) a dev Waker. The mesh, materials and effects are created once per page
 * and kept on `ctx.debug.devWaker`.
 * @param {import('../main.js').Ctx} ctx
 * @param {PoseOptions & {
 *   jaw?: number, shut?: number|number[], speed?: number, glow?: number, surge?: number, dust?: number, wet?: number,
 *   fx?: 'none'|'cruise'|'rear'|'breach'|'approach', prewarm?: number, lipSand?: number, jawRate?: number,
 *   eye?: number[], look?: number[], fov?: number, relEye?: number[], relLook?: number[], hidePlayer?: boolean,
 *   quality?: 'low'|'medium'|'high'|'ultra',
 *   relScale?: number, relPlayer?: boolean, silhouette?: boolean, stats?: string, travel?: number,
 * }} o  `relEye`/`relLook` are [s, lateral, up, forward] offsets in the frame of spine node at
 *   arc s, all multiplied by `relScale` (default 1). With `relPlayer`, hx/hz and the x/z of
 *   eye/look are offsets from the Caller, and their y is the height above the sand there.
 *   `travel` moves the pose that many metres along its heading over the prewarm (lays the
 *   furrow). `glow` pins the groove glow; `silhouette` renders the creature black; `stats` logs
 *   the creature's measured triangles and draw calls under that label.
 */
export function mountDevWaker(ctx, o) {
  const dbg = /** @type {any} */ (ctx.debug);
  // Captures pin the preset: the shots harness URL flag is not read by the game, and Auto
  // would otherwise pick whatever the machine measures.
  if (o.quality && ctx.settings && ctx.settings.get('quality') !== o.quality) ctx.settings.set('quality', o.quality);
  let w = dbg.devWaker;
  if (!w) {
    const mats = createWormMaterial(ctx);
    const mesh = createWormMesh(ctx, mats);
    const fx = createWormFx(ctx, { uniforms: mats.uniforms });
    w = { mats, mesh, fx, spine: new Float32Array(ROW * 3), cam: null, src: null };
    dbg.devWaker = w;
    // Keep the uniforms and effects ticking with the game loop, after the worm system.
    const sys = ctx.systems.worm;
    const orig = sys.update.bind(sys);
    sys.update = (dt, t) => {
      orig(dt, t);
      w.t = t;
      w.mesh.update(dt, t);
      w.fx.update(dt, t, w.src);
    };
    // Pin the camera after the camera system has run.
    const cam = ctx.systems.camera;
    const camOrig = cam.update.bind(cam);
    cam.update = (dt, t) => {
      camOrig(dt, t);
      if (!w.cam) return;
      ctx.camera.position.fromArray(w.cam.eye);
      ctx.camera.lookAt(w.cam.look[0], w.cam.look[1], w.cam.look[2]);
      if (ctx.camera.fov !== w.cam.fov) {
        ctx.camera.fov = w.cam.fov;
        ctx.camera.updateProjectionMatrix();
      }
    };
  }
  if (o.relPlayer) {
    const pp = ctx.state.player.position;
    const abs = (v) => (v ? [pp.x + v[0], ctx.world.heightAt(pp.x + v[0], pp.z + v[2]) + v[1], pp.z + v[2]] : v);
    o = { ...o, hx: pp.x + o.hx, hz: pp.z + o.hz, eye: abs(o.eye), look: abs(o.look), relPlayer: false };
  }
  const { spine, head } = buildPoseSpine(ctx.world.heightAt, o, w.spine);
  w.fx.reset();
  w.mesh.writeSpine(spine, head.x, head.y, head.z);
  w.mesh.setVisible(true);
  const U = w.mesh.uniforms;
  const speed = o.speed ?? 0;
  const s01 = speed01(speed);
  U.uJaw.value = o.jaw ?? 0.15;
  U.uJawLow.value = o.jaw ?? 0.15;
  // How far the jaws are shut: one number, or one per jaw (top, right, bottom, left).
  U.uShut.value.fromArray(Array.isArray(o.shut) ? o.shut : [0, 1, 2, 3].map(() => o.shut ?? 0));
  U.uSpeed01.value = s01;
  U.uGlow.value = 0.35 + 0.45 * smoothstep(WORM.V_MIN, WORM.V_CRUISE, speed) + 1.4 * smoothstep(WORM.V_CRUISE, WORM.V_SURGE, speed);
  U.uSurge.value = o.surge ?? 0;
  U.uSilhouette.value = o.silhouette ? 1 : 0;
  w.mesh.glowOverride = o.glow ?? null;
  U.uDust.value = o.dust ?? 0.55;
  U.uWet.value = o.wet ?? 0.4 + 0.6 * s01;
  // Lip sand: a fresh coat on resting jaws, poured off an open one unless pinned.
  U.uLipSand.value = o.lipSand ?? ((o.jaw ?? 0.15) > 0.22 ? 0 : 1);
  // One zero-time mesh tick so the lip rim points match the pose before the effects run.
  w.mesh.update(0, w.t ?? 0);

  // Effects source: the same data the worm system will hand over each frame.
  const vel = new THREE.Vector3(Math.sin(o.heading) * speed, 0, Math.cos(o.heading) * speed);
  w.src = o.fx === 'none' ? null : {
    spine,
    speed,
    emergence: o.emergence ?? 0.5,
    velocity: vel,
    phase: o.fx === 'breach' ? 'breach' : o.fx === 'approach' ? 'approach' : 'ridden',
    surging: (o.surge ?? 0) > 0.5,
    rearing: o.fx === 'rear' || o.fx === 'breach' ? 1 : 0,
    jaw: o.jaw ?? 0.15,
    jawRate: o.jawRate ?? 0,
    lipSand: U.uLipSand.value,
    lipRim: w.mesh.lipRim,
  };
  if (w.src && o.prewarm) {
    const steps = Math.round(o.prewarm * 30);
    // On the game clock, so the trail laid here is fresh when the live loop takes over.
    const t0 = (w.t ?? 0) - o.prewarm;
    for (let i = 0; i < steps; i++) {
      if (o.travel) {
        // Arrive at the pose along its heading, so the furrow and the dust lie behind it.
        const back = o.travel * (1 - (i + 1) / steps);
        buildPoseSpine(ctx.world.heightAt, { ...o, hx: o.hx - Math.sin(o.heading) * back, hz: o.hz - Math.cos(o.heading) * back }, w.spine);
      }
      w.fx.update(1 / 30, t0 + i / 30, w.src);
    }
    // A bent pose slid along its heading has not followed its own path: lay the furrow afresh.
    if (o.travel && o.pose !== 'cruise') {
      w.fx.furrow.reset();
      for (let i = 0; i < 60; i++) w.fx.update(i < 45 ? 1 / 30 : 0, 0, w.src);
    }
    // Re-upload so the hide's sand line includes the wake lift the effects just wrote.
    w.mesh.writeSpine(spine, head.x, head.y, head.z);
  }

  // Camera: absolute eye/look, or relative to a spine node frame.
  const rs = o.relScale ?? 1;
  const nodeFrame = (rel0) => {
    const rel = rel0.map((v) => v * rs);
    const i = Math.min(SPINE_NODES - 1, Math.max(0, Math.round(rel[0] / SPINE_DS)));
    const p = new THREE.Vector3(spine[i * 4], spine[i * 4 + 1], spine[i * 4 + 2]);
    const f = new THREE.Vector3(spine[ROW + i * 4], spine[ROW + i * 4 + 1], spine[ROW + i * 4 + 2]);
    const up = new THREE.Vector3(spine[2 * ROW + i * 4], spine[2 * ROW + i * 4 + 1], spine[2 * ROW + i * 4 + 2]);
    const r = new THREE.Vector3().crossVectors(f, up).normalize();
    return p.addScaledVector(r, rel[1]).addScaledVector(up, rel[2]).addScaledVector(f, rel[3] ?? 0).toArray();
  };
  const eye = o.relEye ? nodeFrame(o.relEye) : o.eye;
  // A relative eye keeps above the dunes (views written on older terrain ended up under it).
  if (o.relEye && eye) eye[1] = Math.max(eye[1], ctx.world.heightAt(eye[0], eye[2]) + 2.5);
  const look = o.relLook ? nodeFrame(o.relLook) : o.look;
  w.cam = eye && look ? { eye, look, fov: o.fov ?? 60 } : null;
  // Captures: keep the region title card the teleport brings up off the frame.
  let clears = 0;
  const clr = setInterval(() => {
    /** @type {any} */ (ctx.debug).ui?.clear?.();
    if (++clears > 24) clearInterval(clr);
  }, 400);
  if (o.hidePlayer) {
    const fig = ctx.scene.getObjectByName('caller');
    if (fig) fig.visible = false;
  }
  if (o.stats) {
    setTimeout(() => {
      const cas = ctx.systems?.world?.sky?.cascades?.sizes?.length ?? 1;
      const st = w.mesh.drawStats(cas);
      console.warn(`[stats] ${o.stats} main tris=${st.tris} calls=${st.calls} shadow tris=${st.shadowTris} calls=${st.shadowCalls} cascades=${cas} tiers=${st.tiers.join(',')}`);
    }, 2500);
  }
  return w;
}
