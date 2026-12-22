/**
 * The Caller's head: assembly, levels of detail, the bake worker and the debug API
 * (docs/specs/face-realism.md; built for the look/face track, notes in docs/notes/look-face.md).
 *
 * Plugs into riderMesh.js with a handful of one-line hooks:
 *   const head = createCallerHead(ctx, { parts, occluderParts, skeleton, bones, riderShader, shared, env, farShadow });
 *   head?.attach(rig);     after the skinned meshes are built
 *   head?.update(dt);      every frame
 *   head?.dispose();
 * The eyeballs go into the rider's `eye` part and the groom replaces the `hair` part's geometry
 * when the bake finishes, so visibility, shadows and depth materials stay the rider's own.
 * The skin is its own skinned mesh per level of detail with baked maps and the skin shader.
 */
import * as THREE from 'three';
import { HC, EYE } from './headSdf.js';
import { buildHead } from './headMesh.js';
import { runBake } from './headBake.js';
import { patchSkin } from './headSkin.js';
import { createFaceAnim } from './headAnim.js';
import { patchHairMaterial, patchHairDepth, redrawHairAlpha, makeHairGeometry, createHairMotion } from './headHairShade.js';
import { buildEyeGeometry, createEyeMaterial, buildLashGeometry, buildBrowGeometry, createLashMaterial, eyeCentreRig, marginPolys, patchLidVertex, patchLidSkin } from './headEye.js';

/** Level-of-detail distances (head to camera, metres) by tier: [level 0 below, level 1 below]. */
const LOD_DIST = { low: [0, 10], medium: [1.5, 12], high: [2.2, 12], ultra: [2.6, 14] };

/** Levels to try when the wanted one has not arrived yet, nearest first (by wanted level). */
const LOD_ORDER = [[0, 1, 2, 3], [1, 2, 0, 3], [2, 1, 3, 0], [3, 2, 1, 0]];
const HAIR_ORDER = [[0, 1, 2], [1, 0, 2], [2, 1, 0], [2, 1, 0]];
const HOOD_LEVEL = 9;
/** What the bake must cover per tier: a higher rank needs the close-up level or larger maps. */
const BAKE_RANK = { low: 0, medium: 1, high: 1, ultra: 2 };

/**
 * What a quality tier turns on in the head's shaders (round 8: read at every compile, and part of
 * every program key, so a change of preset rebuilds them).
 * Medium keeps one specular lobe; only High and Ultra draw pores, sky fuzz and thin-part glow; the
 * far level (over 12 m) is plain whatever the tier.
 */
export function faceTier(tier) {
  const high = tier === 'high' || tier === 'ultra';
  return { key: high ? 'hi' : tier === 'low' ? 'low' : 'med', high, low: tier === 'low', fuzz: high, lobes: high, thin: high, refract: tier !== 'low' };
}

/** H (mm) to rig (m), in place on a Float32Array of xyz triples. */
function toRig(src, dst = new Float32Array(src.length)) {
  for (let i = 0; i < src.length; i += 3) {
    dst[i] = HC.x + src[i] / 1000;
    dst[i + 1] = HC.y + src[i + 1] / 1000;
    dst[i + 2] = HC.z - src[i + 2] / 1000;
  }
  return dst;
}
function normalsToRig(src) {
  const dst = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    dst[i] = src[i];
    dst[i + 1] = src[i + 1];
    dst[i + 2] = -src[i + 2];
  }
  return dst;
}
/** The H frame is mirrored against the rig (f = -z): every triangle's winding flips. */
function flipIndex(src) {
  const dst = new Uint32Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    dst[i] = src[i];
    dst[i + 1] = src[i + 2];
    dst[i + 2] = src[i + 1];
  }
  return dst;
}

export function createCallerHead(ctx, d) {
  try {
    if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('face') === 'legacy') return null;
    return create(ctx, d);
  } catch (e) {
    console.warn('[caller head] falling back to the legacy head:', e);
    return null;
  }
}

function create(ctx, d) {
  const { parts, occluderParts, skeleton, bones, riderShader, shared, env, farShadow } = d;
  const tierOf = () => ctx.quality?.preset ?? 'medium';
  let tier = tierOf();
  let F = faceTier(tier);

  // --- Skinning: chest to neck over 1.44..1.50, neck to head over 1.50..1.56 (rig y). ---------
  const weights = (pos) => {
    const n = pos.length / 3;
    const si = new Uint16Array(n * 4);
    const sw = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const y = pos[i * 3 + 1];
      let a = bones.head;
      let b = bones.head;
      let t = 0;
      if (y < 1.44) a = b = bones.chest;
      else if (y < 1.5) {
        a = bones.chest;
        b = bones.neck;
        t = (y - 1.44) / 0.06;
      } else if (y < 1.56) {
        a = bones.neck;
        b = bones.head;
        t = (y - 1.5) / 0.06;
      }
      t = t * t * (3 - 2 * t);
      si[i * 4] = a;
      si[i * 4 + 1] = b;
      sw[i * 4] = 1 - t;
      sw[i * 4 + 1] = t;
    }
    return [si, sw];
  };

  const skinGeometry = (m) => {
    const g = new THREE.BufferGeometry();
    const pos = toRig(m.position);
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(normalsToRig(m.normal), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(m.uv, 2));
    g.setAttribute('aAO', new THREE.BufferAttribute(m.ao, 1));
    g.setAttribute('aCurv', new THREE.BufferAttribute(m.curv, 1));
    g.setAttribute('aLid', new THREE.BufferAttribute(m.lid ?? new Float32Array((pos.length / 3) * 2), 2));
    g.setAttribute('aThin', new THREE.BufferAttribute(m.thin ?? new Float32Array(pos.length / 3), 1));
    const [si, sw] = weights(pos);
    g.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
    g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
    g.setIndex(new THREE.BufferAttribute(flipIndex(m.index), 1));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, HC.y - 0.02, HC.z), 0.2);
    return g;
  };

  // --- Materials -----------------------------------------------------------------------------
  const dataTex = (rgba, size, srgb) => {
    const t = new THREE.DataTexture(rgba, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = 4;
    t.flipY = false;
    t.needsUpdate = true;
    return t;
  };
  const fill4 = (r, g, b) => {
    const a = new Uint8Array(16 * 4);
    for (let i = 0; i < 16; i++) a.set([r, g, b, 255], i * 4);
    return a;
  };
  let albedo = dataTex(fill4(141, 106, 84), 4, true);
  let normalT = dataTex(fill4(128, 128, 255), 4, false);
  let roughT = dataTex(fill4(0, 143, 0), 4, false);
  const skinMat = new THREE.MeshPhysicalMaterial({
    name: 'caller-face',
    color: 0xffffff,
    map: albedo,
    normalMap: normalT,
    normalScale: new THREE.Vector2(1, 1),
    roughnessMap: roughT,
    roughness: 1,
    metalness: 0,
    ior: 1.4,
    envMap: env,
    envMapIntensity: 0.28,
  });
  riderShader(skinMat, shared, { key: 'face' });
  let farPass = false; // compiling the far level's program
  patchSkin(skinMat, {
    get fuzz() {
      return F.fuzz && !farPass;
    },
    get lobes() {
      return F.lobes && !farPass;
    },
    get thin() {
      return F.thin && !farPass;
    },
  });
  // The lids move in the skin's vertex shader (blink, squint, upper lid following the gaze).
  const lidU = { uLidA: { value: new THREE.Vector4(0, 0, 0, 0) }, uFaceIdle: { value: new THREE.Vector2(0, 0) } };
  {
    const prev = skinMat.onBeforeCompile;
    skinMat.onBeforeCompile = (sh, r) => {
      prev.call(skinMat, sh, r);
      patchLidVertex(sh, lidU);
      patchLidSkin(sh);
    };
  }
  skinMat.customProgramCacheKey = () => `caller-face-${F.key}`;
  if (farShadow) farShadow.install(skinMat, { lift: 'origin' });
  // Round 6 (face): level 2 draws with its own small map, painted from its own coarse surface.
  const farMat = skinMat.clone();
  farMat.onBeforeCompile = (sh, r) => {
    farPass = true;
    try {
      skinMat.onBeforeCompile(sh, r);
    } finally {
      farPass = false;
    }
  };
  farMat.customProgramCacheKey = () => `${skinMat.customProgramCacheKey()}-far`;

  // --- Level 3 placeholder, built now (and the AO occluder for the collar and cowl). ------------
  const l3 = buildHead(3, { cheap: true });
  const meshes = [];
  const levelMesh = (geo, name) => {
    const m = new THREE.SkinnedMesh(geo, skinMat);
    m.name = name;
    m.castShadow = false;
    m.receiveShadow = true;
    m.frustumCulled = false;
    m.bind(skeleton, new THREE.Matrix4());
    meshes.push(m);
    return m;
  };
  // Stable meshes from the start (the rider collects its shadow meshes once); later only their
  // geometry changes.
  const lod = [0, 1, 2, 3].map((l) => levelMesh(skinGeometry(l3), `caller-face-l${l}`));
  lod[2].material = farMat;
  const ready = [false, false, false, true];
  if (occluderParts) {
    const occ = new THREE.BufferGeometry();
    occ.setAttribute('position', new THREE.BufferAttribute(toRig(l3.position), 3));
    occ.setAttribute('normal', new THREE.BufferAttribute(normalsToRig(l3.normal), 3));
    occ.setIndex(new THREE.BufferAttribute(flipIndex(l3.index), 1));
    occluderParts.add(occ, { color: new THREE.Color(0x8d6a54), skin: bones.head });
  }

  // --- Eyes and lashes (spec v2 3, 4): head-owned meshes; the rider's eye part keeps a
  // placeholder so its own rules have something to hold. -----------------------------------
  {
    const g = new THREE.BufferGeometry();
    const p = [0, HC.y, HC.z, 0.0001, HC.y, HC.z, 0, HC.y + 0.0001, HC.z];
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, -1, 0, 0, -1, 0, 0, -1], 3));
    parts.eye.add(g, { color: new THREE.Color(0x2c221c), skin: bones.head });
  }
  const anim = createFaceAnim(11);
  const eyeU = {
    uGazeQ: { value: [new THREE.Vector4(0, 0, 0, 1), new THREE.Vector4(0, 0, 0, 1)] },
    uEyeC: { value: [eyeCentreRig(1), eyeCentreRig(-1)] },
    uCamRig: { value: new THREE.Vector3(0, HC.y, HC.z - 1) },
    uPupil: { value: 1.8 },
    uMP: { value: marginPolys() },
  };
  const eyeMat = createEyeMaterial({ env, riderShader, shared, lidU, eyeU, tier: () => F });
  const lashMat = createLashMaterial({ riderShader, shared, lidU });
  const browMat = createLashMaterial({ riderShader, shared, lidU, brow: true });
  const headOnly = (g) => {
    const n = g.attributes.position.count;
    const si = new Uint16Array(n * 4);
    const sw = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      si[i * 4] = bones.head;
      sw[i * 4] = 1;
    }
    g.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
    g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
    return g;
  };
  const eyeGeo = [headOnly(buildEyeGeometry(0)), headOnly(buildEyeGeometry(1))];
  const lashGeo = [headOnly(buildLashGeometry(0)), headOnly(buildLashGeometry(1))];
  const browGeo = [headOnly(buildBrowGeometry(0)), headOnly(buildBrowGeometry(1))];
  const auxMesh = (geo, mat, name) => {
    const m = new THREE.SkinnedMesh(geo, mat);
    m.name = name;
    m.castShadow = false;
    m.receiveShadow = true;
    m.frustumCulled = false;
    m.bind(skeleton, new THREE.Matrix4());
    meshes.push(m);
    return m;
  };
  // Named like the rider's eye part, which its own shadow pass leaves out: cards and eyeballs
  // must not cast solid shadows onto the face there.
  const eyeMesh = auxMesh(eyeGeo[1], eyeMat, 'caller-eye');
  const lashMesh = auxMesh(lashGeo[1], lashMat, 'caller-eye');
  lashMesh.renderOrder = 1;
  const browMesh = auxMesh(browGeo[1], browMat, 'caller-eye');
  browMesh.renderOrder = 1;

  // --- Hair placeholder: replaced by the groom when the bake has it. ---------------------------
  {
    const g = new THREE.BufferGeometry();
    const p = [0, HC.y + 0.05, HC.z, 0.0001, HC.y + 0.05, HC.z, 0, HC.y + 0.0501, HC.z];
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1], 2));
    parts.hair.add(g, { color: new THREE.Color(0x2c221c), skin: bones.head });
  }
  let hairMesh = null;
  let hairSheen = 0;
  const hairGeo = [null, null, null];
  let hairMotion = null;
  let gogBone = null;
  let gogW = 0;
  let hairLevel = -1;

  // --- Bake (worker, else main thread in slices) -----------------------------------------------
  const pending = [];
  const stages = {};
  let worker = null;
  let disposed = false;
  let baked = BAKE_RANK[tier] ?? 1; // the rank the bake was last asked for
  let asks = 1; // bakes asked for, and final maps received
  let finals = 0;
  const onMsg = (m) => {
    if (disposed) return;
    stages[`${m.type}${m.level ?? ''}${m.final ? '-final' : ''}`] = m.ms;
    pending.push(m);
  };
  const startBake = () => {
    try {
      if (typeof Worker === 'undefined') throw new Error('no Worker');
      worker = new Worker(new URL('./headBake.worker.js', import.meta.url), { type: 'module' });
      worker.onmessage = (ev) => onMsg(ev.data);
      worker.onerror = (e) => {
        // (An upgrade that was waiting in the worker is lost with it: the full bake covers it.)
        baked = BAKE_RANK[tier] ?? 1;
        asks = finals + 1;
        console.warn('[caller head] bake worker failed, baking on the main thread', e.message);
        worker?.terminate();
        worker = null;
        setTimeout(() => runBake({ tier }, (m) => onMsg(m)), 0);
      };
      worker.postMessage({ tier });
    } catch {
      setTimeout(() => runBake({ tier }, (m) => onMsg(m)), 0);
    }
  };
  startBake();
  /** The tier went up past what was baked: ask for the close-up level, or for larger maps. */
  const upgradeBake = () => {
    const want = BAKE_RANK[tier] ?? 1;
    if (want <= baked) return;
    baked = want;
    asks++;
    api.ready = false;
    const req = { tier, upgrade: true };
    if (worker) worker.postMessage(req);
    else setTimeout(() => runBake(req, (m) => onMsg(m)), 0);
  };

  // Textures are immutable once uploaded (texStorage): a new size is a new texture object on the
  // same material slot (the program does not change).
  const applyTex = (t, final) => {
    const old = [albedo, normalT, roughT];
    albedo = dataTex(t.albedo, t.size, true);
    normalT = dataTex(t.normal, t.size, false);
    roughT = dataTex(t.rough, t.size, false);
    skinMat.map = albedo;
    skinMat.normalMap = normalT;
    skinMat.roughnessMap = roughT;
    for (const o of old) o.dispose();
    if (final) api.ready = ++finals >= asks;
    firstTex = true;
  };
  let firstTex = false;
  const applyOne = (m) => {
    stale = true;
    if (m.type === 'mesh') {
      const geo = skinGeometry(m.mesh);
      lod[m.level].geometry.dispose();
      lod[m.level].geometry = geo;
      ready[m.level] = true;
    } else if (m.type === 'hair') {
      const k = { toRig, normalsToRig, flipIndex, headBone: bones.head };
      hairGeo[m.level] = makeHairGeometry(m.hair, k);
      if (m.hair.far) hairGeo[2] = makeHairGeometry(m.hair.far, k);
      if (m.hair.hood) {
        hoodGeo = makeHairGeometry(m.hair.hood, k);
        if (hairMesh) hairMesh.userData.hoodReady = true;
      }
    } else if (m.type === 'tex' && m.far) {
      farMat.map = dataTex(m.tex.albedo, m.tex.size, true);
      farMat.normalMap = dataTex(m.tex.normal, m.tex.size, false);
      farMat.roughnessMap = dataTex(m.tex.rough, m.tex.size, false);
    } else if (m.type === 'tex') applyTex(m.tex, m.final);
  };

  // --- Level of detail -----------------------------------------------------------------------
  let rigRef = null;
  let headBone = null;
  let current = 3;
  let forced = null;
  const camPos = new THREE.Vector3();
  const headPos = new THREE.Vector3();
  // (Round 8: this runs every frame. It allocates nothing, and does nothing while the wanted level,
  // what has arrived and the tier are as they were.)
  let shown = -1;
  let stale = true;
  /** The hair under the raised hood (riderMesh.js sets hairMesh.userData.hood while it is up). */
  let hoodGeo = null;
  let hooded = false;
  const pick = (dist) => {
    if (forced !== null) return forced;
    const e = LOD_DIST[tier] ?? LOD_DIST.medium;
    if (dist < (current <= 0 ? e[0] * 1.15 : e[0])) return 0;
    if (dist < (current <= 1 ? e[1] * 1.15 : e[1])) return 1;
    return 2;
  };
  const show = (want) => {
    const hood = hoodGeo !== null && hairMesh?.userData.hood === true;
    if (want === shown && hood === hooded && !stale) return;
    hooded = hood;
    shown = want;
    stale = false;
    // Fall back to the nearest level that is ready.
    let lvl = 3;
    const order = LOD_ORDER[want] ?? LOD_ORDER[3];
    for (let i = 0; i < order.length; i++) {
      if (ready[order[i]]) {
        lvl = order[i];
        break;
      }
    }
    for (let i = 0; i < 4; i++) if (lod[i]) lod[i].visible = i === lvl;
    current = lvl;
    // Eyes and lashes live with the levels that have eye openings.
    eyeMesh.visible = lvl <= 1;
    lashMesh.visible = lvl <= 1;
    const el = lvl === 0 && tier !== 'low' ? 0 : 1;
    if (eyeMesh.geometry !== eyeGeo[el]) eyeMesh.geometry = eyeGeo[el];
    if (lashMesh.geometry !== lashGeo[el]) lashMesh.geometry = lashGeo[el];
    browMesh.visible = lvl <= 1;
    if (browMesh.geometry !== browGeo[el]) browMesh.geometry = browGeo[el];
    // Groom: level 0 close on High and Ultra, level 1 otherwise (round 8: the close groom was two
    // thirds of the head's cost on Medium, on the integrated graphics that preset is for).
    const hOrder = HAIR_ORDER[lvl === 0 && !F.high ? 1 : lvl];
    let hl = -1;
    for (let i = 0; i < hOrder.length && hl < 0; i++) if (hairGeo[hOrder[i]]) hl = hOrder[i];
    if (hood) {
      if (hairLevel !== HOOD_LEVEL) hairMesh.geometry = hoodGeo;
      hairLevel = HOOD_LEVEL;
    } else if (hairMesh && hl >= 0 && hl !== hairLevel) {
      hairMesh.geometry = hairGeo[hl];
      hairLevel = hl;
    }
  };

  // --- Life: blink, gaze, squint, pupils (spec v2 3) -----------------------------------------
  const M = new THREE.Matrix4();
  const Mi = new THREE.Matrix4();
  const camRig = eyeU.uCamRig.value;
  const camW = new THREE.Vector3();
  const fwdW = new THREE.Vector3();
  const tgt = new THREE.Vector3();
  const dirV = new THREE.Vector3();
  const FWD = new THREE.Vector3(0, 0, -1);
  const qTmp = new THREE.Quaternion();
  const inp = { camFront: false, camYaw: 0, camPitch: 0, lead: 0, sunFacing: 0, day: 1, storm: 0, windIn: 0, low: false };
  const EYE_MID_F = EYE.cf;
  function life(dt, cam) {
    // Rig rest space -> world for the head (skinning: bone world x bone inverse).
    M.multiplyMatrices(headBone.matrixWorld, skeleton.boneInverses[bones.head]);
    Mi.copy(M).invert();
    if (cam) camW.setFromMatrixPosition(cam.matrixWorld);
    camRig.copy(camW).applyMatrix4(Mi);
    // Camera in the head frame H (mm).
    const cx = (camRig.x - HC.x) * 1000;
    const cy = (camRig.y - HC.y) * 1000;
    const cf = (HC.z - camRig.z) * 1000;
    const dist = Math.hypot(cx, cy, cf - EYE_MID_F);
    inp.camYaw = Math.atan2(cx, cf - EYE_MID_F);
    inp.camPitch = Math.atan2(cy, Math.hypot(cx, cf - EYE_MID_F));
    inp.camFront = dist < 3000 && cf > 200 && Math.abs(inp.camYaw) < 0.75 && Math.abs(inp.camPitch) < 0.6;
    inp.lead = 0;
    // Light: the sun in his face, daylight, storm, wind.
    fwdW.set(0, 0, -1).transformDirection(M);
    const sun = ctx.world?.sunDir;
    inp.day = sun ? Math.min(1, Math.max(0, (sun.y + 0.05) / 0.25)) : 1;
    inp.sunFacing = sun ? Math.max(0, fwdW.dot(sun)) : 0;
    inp.storm = ctx.world?.storm ?? 0;
    const w = ctx.world?.wind;
    inp.windIn = w ? (w.strength ?? 0) * 20 * Math.max(0, -(fwdW.x * (w.dir?.x ?? 0) + fwdW.z * (w.dir?.y ?? 0))) : 0;
    inp.low = tier === 'low';
    const o = anim.step(dt, inp);
    lidU.uLidA.value.set(o.upper, o.lower, o.upperRad, o.squint * (1 - o.blink));
    lidU.uFaceIdle.value.set(o.brow, o.mouth);
    eyeU.uPupil.value = o.pupil;
    // Gaze: both eyes on one point (true vergence): the camera, or 6 m ahead and 60 mm low.
    if (o.lookCam) {
      // Toward the camera, but focused at least 1.6 m away: true vergence on a close lens reads as
      // cross-eyed.
      const k = Math.max(1, 1600 / Math.max(dist, 1));
      const D = Math.max(dist, 1) * k;
      tgt.set(cx * k + o.fixYaw * D, cy * k + o.fixPitch * D, EYE_MID_F + (cf - EYE_MID_F) * k);
    } else {
      const cp = Math.cos(o.gazePitch);
      tgt.set(6000 * Math.sin(o.gazeYaw) * cp, -60 + 6000 * Math.sin(o.gazePitch), EYE_MID_F + 6000 * Math.cos(o.gazeYaw) * cp);
    }
    for (let i = 0; i < 2; i++) {
      const s = i === 0 ? 1 : -1;
      dirV.set(tgt.x - s * EYE.cx, tgt.y - EYE.cy, tgt.z - EYE.cf).normalize();
      // Limits: 23 degrees either way (past that a man turns his head; the eye would show a plain
      // white wedge), 20 up, 25 down.
      let yaw = Math.atan2(dirV.x, dirV.z);
      let pitch = Math.asin(Math.max(-1, Math.min(1, dirV.y)));
      yaw = Math.max(-0.4, Math.min(0.4, yaw));
      pitch = Math.max(-0.44, Math.min(0.35, pitch));
      dirV.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
      qTmp.setFromUnitVectors(FWD, dirV);
      eyeU.uGazeQ.value[i].set(qTmp.x, qTmp.y, qTmp.z, qTmp.w);
    }
  }

  const api = {
    ready: false,
    stages,
    /** The game camera has what it needs: the level 1 mesh, its first map and its groom. */
    get gameReady() {
      return ready[1] && firstTex && !!hairGeo[1];
    },
    attach(rig) {
      rigRef = rig;
      for (const m of lod) if (m) rig.add(m);
      rig.add(eyeMesh);
      rig.add(lashMesh);
      rig.add(browMesh);
      hairMesh = rig.children.find((o) => o.name === 'caller-hair') ?? null;
      stale = true;
      if (hairMesh) {
        hairMesh.userData.hoodReady = hoodGeo !== null;
        const hu = patchHairMaterial(hairMesh.material, {
          get high() {
            return F.high;
          },
          get low() {
            return F.low;
          },
        });
        // (Round 9: the sheen lobe was over a third of the hair's cost up close on the integrated graphics:
        // High and Ultra only.)
        hairSheen = hairMesh.material.sheen;
        hairMesh.material.sheen = F.high ? hairSheen : 0;
        redrawHairAlpha(hairMesh.material.alphaMap);
        hairMotion = createHairMotion(hu, skeleton.bones[bones.head], skeleton.boneInverses[bones.head]);
        gogBone = skeleton.bones.find((b) => b.name === 'gogEyes') ?? null;
      }
      headBone = skeleton.bones[bones.head];
    },
    update(dt = 1 / 60) {
      if (pending.length) applyOne(pending.shift());
      const t = tierOf();
      if (t !== tier) {
        tier = t;
        F = faceTier(t);
        stale = true;
        skinMat.needsUpdate = true;
        farMat.needsUpdate = true;
        eyeMat.needsUpdate = true;
        if (hairMesh) {
          hairMesh.material.sheen = F.high ? hairSheen : 0;
          hairMesh.material.needsUpdate = true;
        }
        upgradeBake();
      }
      if (!headBone) return;
      const cam = ctx.camera;
      let dist = 5;
      if (cam) {
        headBone.getWorldPosition(headPos);
        cam.getWorldPosition(camPos);
        dist = camPos.distanceTo(headPos);
      }
      show(pick(dist));
      if (current <= 1) life(dt, cam);
      if (hairMotion && hairMesh?.visible) {
        gogW += ((gogBone && gogBone.scale.x > 0.5 ? 1 : 0) - gogW) * Math.min(1, dt * 6);
        hairMotion.update(dt, ctx, gogW);
        if (hairMesh.userData.depthMat) patchHairDepth(hairMesh.userData.depthMat, hairMesh.material.userData.v2hair);
      }
    },
    forceLod(n) {
      forced = n;
    },
    get level() {
      return current;
    },
    dispose() {
      disposed = true;
      worker?.terminate();
      for (const m of meshes) {
        m.geometry.dispose();
        m.parent?.remove(m);
      }
      for (const g of hairGeo) g?.dispose();
      hoodGeo?.dispose();
      skinMat.dispose();
      farMat.dispose();
      eyeMat.dispose();
      lashMat.dispose();
      browMat.dispose();
      for (const g of [...eyeGeo, ...lashGeo, ...browGeo]) g.dispose();
      albedo.dispose();
      normalT.dispose();
      roughT.dispose();
    },
  };
  ctx.callerReady = () => api.gameReady; // the loading screen waits for it (core/preload.js)
  if (ctx.debug) {
    ctx.debug.face = {
      set(o = {}) {
        if ('lod' in o) forced = o.lod;
        if ('hair' in o && hairMesh) {
          hairMesh.material.visible = o.hair !== false;
          // Hidden hair casts no self-shadow either (the rider's own pass swaps in the depth material).
          if (hairMesh.userData.depthMat) hairMesh.userData.depthMat.visible = o.hair !== false;
        }
        if ('hairDebug' in o && hairMotion) hairMotion.debug = o.hairDebug;
        anim.set(o);
      },
      state: () => ({ level: current, hairLevel, ready: api.ready && !pending.length, stages, tier, keys: [skinMat, farMat, eyeMat, hairMesh?.material].map((m) => m?.customProgramCacheKey()), life: { ...anim.out } }),
      get ready() {
        return api.ready;
      },
    };
  }
  return api;
}
