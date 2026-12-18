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
import { HC, EYE, lidAngles, marginBeta } from './headSdf.js';
import { buildHead } from './headMesh.js';
import { runBake } from './headBake.js';
import { patchSkin } from './headSkin.js';
import { PAL } from './headTexture.js';

/** Level-of-detail distances (head to camera, metres) by tier: [level 0 below, level 1 below]. */
const LOD_DIST = { low: [0, 10], medium: [1.5, 12], high: [2.2, 12], ultra: [2.6, 14] };

const sstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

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
    envMapIntensity: 0.22,
  });
  riderShader(skinMat, shared, { key: 'face' });
  patchSkin(skinMat, { fuzz: tier === 'high' || tier === 'ultra' });
  skinMat.customProgramCacheKey = () => `caller-face-${tier === 'high' || tier === 'ultra' ? 'hi' : 'lo'}`;
  if (farShadow) farShadow.install(skinMat, { lift: 'origin' });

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
  const ready = [false, false, false, true];
  if (occluderParts) {
    const occ = new THREE.BufferGeometry();
    occ.setAttribute('position', new THREE.BufferAttribute(toRig(l3.position), 3));
    occ.setAttribute('normal', new THREE.BufferAttribute(normalsToRig(l3.normal), 3));
    occ.setIndex(new THREE.BufferAttribute(flipIndex(l3.index), 1));
    occluderParts.add(occ, { color: new THREE.Color(0x8d6a54), skin: bones.head });
  }

  // --- Eyeballs (spec 2.5, 5): dense enough that the iris has fibres, lid shadow baked. --------
  for (const s of [1, -1]) parts.eye.add(eyeball(s), { color: eyeColor(s), noAO: true, ao: 0.9, skin: bones.head });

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
  const hairGeo = [null, null];
  let hairLevel = -1;

  // --- Bake (worker, else main thread in slices) -----------------------------------------------
  const pending = [];
  const stages = {};
  let worker = null;
  let disposed = false;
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
    if (final) api.ready = true;
  };
  const applyOne = (m) => {
    if (m.type === 'mesh') {
      const geo = skinGeometry(m.mesh);
      lod[m.level].geometry.dispose();
      lod[m.level].geometry = geo;
      ready[m.level] = true;
    } else if (m.type === 'hair') {
      const h = m.hair;
      const g = new THREE.BufferGeometry();
      const pos = toRig(h.position);
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(normalsToRig(h.normal), 3));
      g.setAttribute('uv', new THREE.BufferAttribute(h.uv, 2));
      g.setAttribute('color', new THREE.BufferAttribute(h.color, 3));
      g.setAttribute('aAO', new THREE.BufferAttribute(h.ao, 1));
      g.setAttribute('aDirt', new THREE.BufferAttribute(new Float32Array(pos.length / 3), 1));
      const n = pos.length / 3;
      const si = new Uint16Array(n * 4).fill(0);
      const sw = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) {
        si[i * 4] = bones.head;
        sw[i * 4] = 1;
      }
      g.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
      g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
      g.setIndex(new THREE.BufferAttribute(flipIndex(h.index), 1));
      g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, HC.y, HC.z), 0.25);
      hairGeo[m.level] = g;
    } else if (m.type === 'tex') applyTex(m.tex, m.final);
  };

  // --- Level of detail -----------------------------------------------------------------------
  let rigRef = null;
  let headBone = null;
  let current = 3;
  let forced = null;
  const camPos = new THREE.Vector3();
  const headPos = new THREE.Vector3();
  const pick = (dist) => {
    if (forced !== null) return forced;
    const [d0, d1] = LOD_DIST[tier] ?? LOD_DIST.medium;
    const hy = (lvl, edge) => (current <= lvl ? edge * 1.15 : edge);
    if (dist < hy(0, d0)) return 0;
    if (dist < hy(1, d1)) return 1;
    return 2;
  };
  const show = (want) => {
    // Fall back to the nearest level that is ready.
    let lvl = want;
    const order = [want, want + 1, want - 1, want + 2, want - 2, 3];
    for (const l of order) {
      if (l >= 0 && l <= 3 && ready[l] && lod[l]) {
        lvl = l;
        break;
      }
    }
    for (let i = 0; i < 4; i++) if (lod[i]) lod[i].visible = i === lvl;
    current = lvl;
    // Groom: level 0 close, level 1 otherwise.
    const hl = lvl === 0 && hairGeo[0] ? 0 : hairGeo[1] ? 1 : hairGeo[0] ? 0 : -1;
    if (hairMesh && hl >= 0 && hl !== hairLevel) {
      hairMesh.geometry = hairGeo[hl];
      hairLevel = hl;
    }
  };

  const api = {
    ready: false,
    stages,
    attach(rig) {
      rigRef = rig;
      for (const m of lod) if (m) rig.add(m);
      hairMesh = rig.children.find((o) => o.name === 'caller-hair') ?? null;
      headBone = skeleton.bones[bones.head];
    },
    update() {
      if (pending.length) applyOne(pending.shift());
      const t = tierOf();
      if (t !== tier) {
        tier = t;
        skinMat.needsUpdate = true;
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
      skinMat.dispose();
      albedo.dispose();
      normalT.dispose();
      roughT.dispose();
    },
  };
  if (ctx.debug) {
    ctx.debug.face = {
      set(o = {}) {
        if ('lod' in o) forced = o.lod;
      },
      state: () => ({ level: current, ready: api.ready, stages, tier }),
      get ready() {
        return api.ready;
      },
    };
  }
  return api;
}

// --- Eyeballs ---------------------------------------------------------------------------------------
const NR = 30;
const NS = 96;
const PSI_MAX = (56 * Math.PI) / 180;
const IRIS_PSI = Math.asin(EYE.irisR / EYE.r);

/** Rest gaze for eye s (H): at (0, -40, 1500), a little convergence and down. */
function gazeOf(s) {
  const g = [-s * EYE.cx, -40 - EYE.cy, 1500 - EYE.cf];
  const l = Math.hypot(g[0], g[1], g[2]);
  return [g[0] / l, g[1] / l, g[2] / l];
}
function basis(g) {
  // u: horizontal across the eye, v: up.
  let u = [g[2], 0, -g[0]];
  let l = Math.hypot(u[0], u[2]);
  u = [u[0] / l, 0, u[2] / l];
  const v = [g[1] * u[2] - g[2] * u[1], g[2] * u[0] - g[0] * u[2], g[0] * u[1] - g[1] * u[0]];
  l = Math.hypot(v[0], v[1], v[2]);
  return [u, [v[0] / l, v[1] / l, v[2] / l]];
}

function eyeball(s) {
  const g = gazeOf(s);
  const [u, v] = basis(g);
  const c = [s * EYE.cx, EYE.cy, EYE.cf];
  const pos = [];
  const uvs = [];
  const idx = [];
  for (let i = 0; i <= NR; i++) {
    // Denser rings inside the iris.
    const t = i / NR;
    const psi = t < 0.6 ? (t / 0.6) * IRIS_PSI * 1.08 : IRIS_PSI * 1.08 + ((t - 0.6) / 0.4) * (PSI_MAX - IRIS_PSI * 1.08);
    const rho = EYE.r * Math.sin(psi);
    const bulge = rho < 6.2 ? EYE.bulge * (1 - (rho / 6.2) ** 2) ** 2 : 0;
    const R = EYE.r + bulge;
    for (let k = 0; k < (i === 0 ? 1 : NS); k++) {
      const phi = (k / NS) * Math.PI * 2;
      const dx = g[0] * Math.cos(psi) + (u[0] * Math.cos(phi) + v[0] * Math.sin(phi)) * Math.sin(psi);
      const dy = g[1] * Math.cos(psi) + (u[1] * Math.cos(phi) + v[1] * Math.sin(phi)) * Math.sin(psi);
      const dz = g[2] * Math.cos(psi) + (u[2] * Math.cos(phi) + v[2] * Math.sin(phi)) * Math.sin(psi);
      pos.push(HC.x + (c[0] + dx * R) / 1000, HC.y + (c[1] + dy * R) / 1000, HC.z - (c[2] + dz * R) / 1000);
      uvs.push(psi, phi);
    }
  }
  const ringStart = (i) => (i === 0 ? 0 : 1 + (i - 1) * NS);
  for (let k = 0; k < NS; k++) idx.push(0, 1 + ((k + 1) % NS), 1 + k);
  for (let i = 1; i < NR; i++) {
    const a = ringStart(i);
    const b = ringStart(i + 1);
    for (let k = 0; k < NS; k++) {
      const k2 = (k + 1) % NS;
      idx.push(a + k, a + k2, b + k, a + k2, b + k2, b + k);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  // Winding: normals must point away from the eye centre.
  const n = geo.attributes.normal;
  const P = geo.attributes.position;
  const ci = 1 + 30 * NS;
  const cx = HC.x + c[0] / 1000;
  const cy = HC.y + c[1] / 1000;
  const cz = HC.z - c[2] / 1000;
  const out = (P.getX(ci) - cx) * n.getX(ci) + (P.getY(ci) - cy) * n.getY(ci) + (P.getZ(ci) - cz) * n.getZ(ci);
  if (out < 0) {
    const I = geo.index.array;
    for (let i = 0; i < I.length; i += 3) {
      const k = I[i + 1];
      I[i + 1] = I[i + 2];
      I[i + 2] = k;
    }
    geo.computeVertexNormals();
  }
  return geo;
}

function hash(a, b) {
  let h = Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function noise1(x, seed) {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return hash(i, seed) * (1 - u) + hash(i + 1, seed) * u;
}

/** Vertex colour for the eyeball (linear): iris fibres, collarette, limbus, sclera, veins, lid shadow. */
function eyeColor(s) {
  const c = [s * EYE.cx, EYE.cy, EYE.cf];
  const la = [0, 0, 0];
  const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  return (x, y, z, out, i) => {
    // Recover the polar coordinates from the vertex order.
    const ring = i === 0 ? 0 : Math.floor((i - 1) / NS) + 1;
    const k = i === 0 ? 0 : (i - 1) % NS;
    const t = ring / NR;
    const psi = t < 0.6 ? (t / 0.6) * IRIS_PSI * 1.08 : IRIS_PSI * 1.08 + ((t - 0.6) / 0.4) * (PSI_MAX - IRIS_PSI * 1.08);
    const phi = (k / NS) * Math.PI * 2;
    const r = psi / IRIS_PSI; // 1 at the limbus
    let col;
    if (r < 1.06) {
      const pupil = 0.27;
      // Fibres stretch with the pupil; 180 radial fibres with noise.
      const rr = (r - pupil) / (1 - pupil);
      const fib = noise1(phi * (180 / (Math.PI * 2)), 3 + s) * 0.6 + noise1(phi * (90 / (Math.PI * 2)) + rr * 3, 7 + s) * 0.4;
      col = mix(PAL.irisMid, PAL.irisOuter, sstep(0.45, 1, rr));
      col = mix(col, PAL.irisCollar, 0.55 * Math.exp(-(((rr - 0.3 - 0.05 * (noise1(phi * 12, 5) - 0.5)) / 0.08) ** 2)));
      // Crypts between 0.35 and 0.6 of the radius.
      const crypt = sstep(0.7, 0.9, noise1(phi * 22 + 1.3, 11 + s)) * sstep(0.32, 0.4, rr) * (1 - sstep(0.55, 0.65, rr));
      col = mix(col, PAL.irisOuter, 0.6 * crypt);
      const k2 = 0.72 + 0.5 * fib;
      col = [col[0] * k2, col[1] * k2, col[2] * k2];
      // Two darker flecks in the right iris only.
      if (s > 0) {
        const f1 = Math.exp(-(((phi - 2.1) / 0.12) ** 2) - ((rr - 0.65) / 0.07) ** 2);
        const f2 = Math.exp(-(((phi - 4.6) / 0.09) ** 2) - ((rr - 0.5) / 0.06) ** 2);
        col = mix(col, PAL.limbus, 0.6 * Math.max(f1, f2));
      }
      // Limbus: a darker ring just inside the edge, soft over 0.5 mm.
      col = mix(col, PAL.limbus, 0.6 * sstep(0.82, 0.98, r));
      if (r < pupil + 0.04) col = mix(col, PAL.pupil, 1 - sstep(pupil - 0.02, pupil + 0.03, r));
      if (r > 1.0) col = mix(col, PAL.sclera, sstep(1.0, 1.06, r));
    } else {
      // Sclera: warmer and darker toward the corners; thin veins from the corners.
      const side = Math.abs(Math.cos(phi));
      col = mix(PAL.sclera, PAL.scleraCorner, sstep(1.3, 1.85, r) * (0.4 + 0.6 * side));
      const vein = Math.exp(-(((noise1(phi * 9 + r * 2.5, 21 + s) - 0.5) / 0.035) ** 2)) * sstep(1.25, 1.75, r) * side;
      col = mix(col, [0.39, 0.12, 0.09], 0.16 * vein);
    }
    // Lid shadow: darker just under the upper margin and a weaker band above the lower margin.
    const hx = x * 1000 - HC.x * 1000;
    const hy = (y - HC.y) * 1000;
    const hf = (HC.z - z) * 1000;
    lidAngles(s, hx, hy, hf, la);
    const up = marginBeta(s, la[0], true);
    const lo = marginBeta(s, la[0], false);
    const du = up - la[1];
    const dl = la[1] - lo;
    let shade = 0.42 + 0.58 * sstep(0.0, 0.3, du);
    shade *= 0.8 + 0.2 * sstep(0.0, 0.12, dl);
    shade *= 0.85 + 0.15 * sstep(0.0, 0.35, Math.min(la[0] - EYE.alphaM, EYE.alphaL - la[0]));
    out.setRGB(col[0] * shade, col[1] * shade, col[2] * shade);
    void c;
  };
}
