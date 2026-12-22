/**
 * Face lab: the Caller's head alone, its real mesh, maps, skin, eye, lash, brow and (optional) hair
 * shaders under a plain sun and sky, for quick sculpt work (tools/face-lab.mjs drives it).
 * The rider's shader hook is replaced by a small stand-in with the same globals.
 */
import * as THREE from 'three';
import { HC, EYE } from '../../src/player/head/headSdf.js';
import { buildHead } from '../../src/player/head/headMesh.js';
import { bakeSkin } from '../../src/player/head/headTexture.js';
import { patchSkin } from '../../src/player/head/headSkin.js';
import { buildEyeGeometry, createEyeMaterial, buildLashGeometry, buildBrowGeometry, createLashMaterial, eyeCentreRig, marginPolys, patchLidVertex, patchLidSkin } from '../../src/player/head/headEye.js';

const q = new URLSearchParams(location.search);
const mode = q.get('mode') ?? 'full'; // full | clay
const level = Number(q.get('level') ?? 0);
const withHair = q.get('hair') === '1';
const tier = q.get('tier') ?? 'high'; // low | medium | high
const hairLevel = Number(q.get('hl') ?? level);
const W = Number(q.get('w') ?? 560);
const H = Number(q.get('h') ?? 640);

function stubRider(mat, shared) {
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, shared);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aAO;\nvarying float vAO;\nvarying vec3 vCWorld;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvAO = aAO;')
      .replace('#include <project_vertex>', '#include <project_vertex>\n\tvCWorld = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;');
    const lights = THREE.ShaderChunk.lights_fragment_begin
      .replace('getDirectionalLightInfo( directionalLight, directLight );', 'getDirectionalLightInfo( directionalLight, directLight );\n\t\tgCSun = directLight.color;')
      .replace(/directLight\.color \*= \( directLight\.visible && receiveShadow \) \? getShadow\( directionalShadowMap\[ i \]([^\n]*?) : 1\.0;/, 'gCMain = ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ]$1 : 1.0;\n\t\tdirectLight.color *= gCMain;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uCBounce;\nuniform vec3 uCSky;\nvarying vec3 vCWorld;\nvarying float vAO;\nfloat gCSelf = 1.0;\nfloat gCMain = 1.0;\nvec3 gCSun = vec3( 0.0 );')
      .replace('#include <lights_fragment_begin>', lights)
      .replace('#include <aomap_fragment>', '#include <aomap_fragment>\n\treflectedLight.indirectDiffuse *= vAO;\n\treflectedLight.indirectSpecular *= vAO * mix( 0.3, 1.0, gCSelf * gCMain );');
  };
  return mat;
}

const renderer = new THREE.WebGLRenderer({ antialias: q.get('aa') !== '0', preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = Number(q.get('exp') ?? 0.8);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;

const scene = new THREE.Scene();
scene.background = new THREE.Color(q.get('bg') ? `#${q.get('bg')}` : 0xa98455);
const shared = { uCBounce: { value: new THREE.Color(0.55, 0.38, 0.22) }, uCSky: { value: new THREE.Color(0.42, 0.52, 0.7) } };
scene.add(new THREE.HemisphereLight(new THREE.Color(0.55, 0.68, 0.95), new THREE.Color(0.75, 0.5, 0.28), 1.5));
const sun = new THREE.DirectionalLight(new THREE.Color(1, 0.9, 0.74), 3.6);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -0.2, right: 0.2, top: 0.25, bottom: -0.25, near: 0.1, far: 3 });
sun.shadow.bias = -0.0006;
sun.shadow.normalBias = 0.0012;
sun.shadow.radius = 3;
sun.target.position.set(0, HC.y, HC.z);
scene.add(sun, sun.target);
// Env: a simple sky / ground gradient.
const envScene = new THREE.Scene();
envScene.add(new THREE.Mesh(new THREE.SphereGeometry(5, 32, 16), new THREE.ShaderMaterial({ side: THREE.BackSide, vertexShader: 'varying vec3 p; void main(){ p = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }', fragmentShader: 'varying vec3 p; void main(){ float y = normalize(p).y; vec3 c = y > 0. ? mix(vec3(.75,.68,.55), vec3(.25,.42,.75), pow(y,.5)) : mix(vec3(.6,.45,.28), vec3(.35,.25,.15), pow(-y,.5)); gl_FragColor = vec4(c,1.); }' })));
const env = new THREE.PMREMGenerator(renderer).fromScene(envScene, 0.02).texture;

const toRig = (src) => {
  const d = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    d[i] = HC.x + src[i] / 1000;
    d[i + 1] = HC.y + src[i + 1] / 1000;
    d[i + 2] = HC.z - src[i + 2] / 1000;
  }
  return d;
};
const nRig = (src) => {
  const d = Float32Array.from(src);
  for (let i = 2; i < d.length; i += 3) d[i] = -d[i];
  return d;
};
const flip = (src) => {
  const d = new Uint32Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    d[i] = src[i];
    d[i + 1] = src[i + 2];
    d[i + 2] = src[i + 1];
  }
  return d;
};
const tex = (rgba, size, srgb) => {
  const t = new THREE.DataTexture(rgba, size, size);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
};

const t0 = performance.now();
const m = buildHead(level);
const g = new THREE.BufferGeometry();
g.setAttribute('position', new THREE.BufferAttribute(toRig(m.position), 3));
g.setAttribute('normal', new THREE.BufferAttribute(nRig(m.normal), 3));
g.setAttribute('uv', new THREE.BufferAttribute(m.uv, 2));
g.setAttribute('aAO', new THREE.BufferAttribute(m.ao, 1));
g.setAttribute('aCurv', new THREE.BufferAttribute(m.curv, 1));
g.setAttribute('aLid', new THREE.BufferAttribute(m.lid, 2));
g.setAttribute('aThin', new THREE.BufferAttribute(m.thin, 1));
g.setIndex(new THREE.BufferAttribute(flip(m.index), 1));
const t1 = performance.now();

const clay = new THREE.MeshStandardMaterial({ color: 0xb9a89c, roughness: 0.62 });
let skin = clay;
const lidU = { uLidA: { value: new THREE.Vector4(Number(q.get('up') ?? 0), Number(q.get('lo') ?? 0), 0, 0) }, uFaceIdle: { value: new THREE.Vector2(Number(q.get('brow') ?? 0), Number(q.get('mouth') ?? 0)) } };
if (mode === 'full') {
  const size = Number(q.get('tex') ?? 1024);
  const t = bakeSkin(m, level === 2 ? 512 : size, { far: level === 2 });
  skin = new THREE.MeshPhysicalMaterial({ map: tex(t.albedo, t.size, true), normalMap: tex(t.normal, t.size, false), roughnessMap: tex(t.rough, t.size, false), roughness: 1, metalness: 0, ior: 1.4, envMap: env, envMapIntensity: 0.28 });
  stubRider(skin, shared);
  patchSkin(skin, { fuzz: tier === 'high', lobes: tier === 'high', thin: tier === 'high' });
  const prev = skin.onBeforeCompile;
  skin.onBeforeCompile = (sh, r) => {
    prev(sh, r);
    patchLidVertex(sh, lidU);
    patchLidSkin(sh);
  };
}
const t2 = performance.now();
const head = new THREE.Mesh(g, skin);
head.castShadow = head.receiveShadow = q.get('sh') !== '0';
scene.add(head);
const eyeU = {
  uGazeQ: { value: [new THREE.Vector4(0, 0, 0, 1), new THREE.Vector4(0, 0, 0, 1)] },
  uEyeC: { value: [eyeCentreRig(1), eyeCentreRig(-1)] },
  uCamRig: { value: new THREE.Vector3(0, HC.y, HC.z - 1) },
  uPupil: { value: Number(q.get('pupil') ?? 1.75) },
  uMP: { value: marginPolys() },
};
if (level < 2) {
  const eye = new THREE.Mesh(buildEyeGeometry(level), createEyeMaterial({ env, riderShader: stubRider, shared, lidU, eyeU, tier: () => ({ refract: tier !== 'low' }) }));
  const lash = new THREE.Mesh(buildLashGeometry(level), createLashMaterial({ riderShader: stubRider, shared, lidU }));
  const brow = new THREE.Mesh(buildBrowGeometry(level), createLashMaterial({ riderShader: stubRider, shared, lidU, brow: true }));
  for (const o of [eye, lash, brow]) {
    o.receiveShadow = true;
    o.frustumCulled = false;
    scene.add(o);
  }
  lash.renderOrder = brow.renderOrder = 1;
}
if (withHair) {
  // A stand-in for the groom: its positions as a dark, matte mass (shape and framing only).
  const { buildHair } = await import('../../src/player/head/headHair.js');
  const { patchHairMaterial, makeHairGeometry } = await import('../../src/player/head/headHairShade.js');
  const h = buildHair(hairLevel);
  const hg = makeHairGeometry(h, { toRig: (a) => toRig(a), normalsToRig: nRig, flipIndex: flip, headBone: 0 });
  const hm = new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.72, side: THREE.DoubleSide, alphaTest: 0.38, alphaToCoverage: true, alphaMap: tex(new Uint8Array(64).fill(255), 4, false), envMap: env, envMapIntensity: 0.12 });
  stubRider(hm, shared);
  try {
    const U = patchHairMaterial(hm, { high: tier === 'high', low: tier === 'low' });
    if (q.get('wind')) {
      const [wx, wz, t] = q.get('wind').split('_').map(Number);
      U.uHairWind.value.set(wx, 0, wz);
      U.uHairT.value = t || 0;
    }
  } catch (e) {
    console.warn('hair patch', e.message);
  }
  const mesh = new THREE.Mesh(hg, hm);
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  scene.add(mesh);
}

const cam = new THREE.PerspectiveCamera(12, W / H, 0.05, 20);
const VIEWS = {
  front: { az: 0, el: 0, d: 1.6, fov: 11.6, y: 0.005 },
  r34: { az: 35, el: 2, d: 1.6, fov: 11.6, y: 0.005 },
  l34: { az: -35, el: 2, d: 1.6, fov: 11.6, y: 0.005 },
  prof: { az: 90, el: 0, d: 1.6, fov: 11.6, y: 0.005 },
  below: { az: 12, el: -28, d: 1.6, fov: 11.6, y: 0.0 },
  above: { az: 20, el: 30, d: 1.6, fov: 11.6, y: 0.0 },
  face: { az: 0, el: 0, d: 1.6, fov: 7.2, y: -0.022 },
  eyes: { az: 0, el: 0, d: 1.2, fov: 5.2, y: 0.002 },
  eye: { az: 0, el: 0, d: 1.2, fov: 2.4, y: 0.002, x: 0.031 },
  eye34: { az: 32, el: 2, d: 1.2, fov: 3.2, y: 0.002, x: 0.02 },
  mouth: { az: 0, el: 0, d: 1.2, fov: 4, y: -0.065 },
  mouth34: { az: 38, el: 0, d: 1.2, fov: 4.6, y: -0.06 },
  nose: { az: 20, el: -22, d: 1.2, fov: 3.6, y: -0.035 },
  corner: { az: 25, el: 0, d: 1.2, fov: 2.2, y: -0.063, x: 0.026 },
  wing: { az: 25, el: -5, d: 1.2, fov: 2.4, y: -0.036, x: 0.01 },
  ear: { az: 78, el: 0, d: 1.2, fov: 3.6, y: -0.012, x: 0.06, z: 0.04 },
  ear34: { az: 8, el: 0, d: 1.2, fov: 3.6, y: -0.012, x: 0.066, z: 0.04 },
  far: { az: 20, el: 6, d: 6, fov: 6, y: 0.0 },
};
const names = (q.get('views') ?? 'front,r34,prof').split(',');
const sunAz = Number(q.get('sunaz') ?? -35);
const sunEl = Number(q.get('sunel') ?? 42);
const cols = Math.min(names.length, Number(q.get('cols') ?? 3));
const rows = Math.ceil(names.length / cols);
const out = document.createElement('canvas');
out.width = cols * W;
out.height = rows * H;
document.body.append(out);
const c2 = out.getContext('2d');
renderer.setSize(W, H);
const rad = Math.PI / 180;
names.forEach((nm, i) => {
  const [base, sa] = nm.split('@');
  // A view name, or az_el_distance_fov_y (degrees, metres).
  const cu = base.split('_').map(Number);
  const v = VIEWS[base] ?? { az: cu[0], el: cu[1] || 0, d: cu[2] || 1.5, fov: cu[3] || 12.2, y: cu[4] || 0, free: true };
  const az = v.az * rad;
  const el = v.el * rad;
  // Rig: he faces -z; his right is +x.
  const c = new THREE.Vector3(HC.x + (v.x ?? 0), HC.y + v.y, HC.z - (v.free ? 0 : v.z !== undefined ? -v.z + 0.045 : base.length > 5 || v.fov < 6 ? 0.06 : 0.0));
  cam.position.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).multiplyScalar(v.d).add(c);
  cam.lookAt(c);
  cam.fov = v.fov;
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld();
  const s = (sa ? Number(sa) : sunAz) * rad;
  const e = sunEl * rad;
  sun.position.set(Math.sin(s) * Math.cos(e), Math.sin(e), -Math.cos(s) * Math.cos(e)).add(sun.target.position);
  eyeU.uCamRig.value.copy(cam.position);
  // Eyes on the camera at 1.5 m or more.
  const t = new THREE.Vector3(HC.x, HC.y, HC.z - EYE.cf / 1000);
  const dv = cam.position.clone().sub(t);
  if (Math.abs(v.az) < 40 && Math.abs(v.el) < 20) t.add(dv.setLength(Math.max(1.5, dv.length())));
  else t.set(HC.x, HC.y, HC.z - 5);
  for (let k = 0; k < 2; k++) {
    const d = t.clone().sub(eyeCentreRig(k === 0 ? 1 : -1)).normalize();
    const qq = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, -1), d);
    eyeU.uGazeQ.value[k].set(qq.x, qq.y, qq.z, qq.w);
  }
  renderer.render(scene, cam);
  // zoom: the middle of the frame, pixel for pixel, enlarged (far views as the player sees them).
  const zm = Number(q.get('zoom') ?? 1);
  c2.imageSmoothingEnabled = false;
  c2.fillRect((i % cols) * W, Math.floor(i / cols) * H, W, H); // (coverage alpha in the drawing buffer is not transparency)
  c2.drawImage(renderer.domElement, (W - W / zm) / 2, (H - H / zm) / 2, W / zm, H / zm, (i % cols) * W, Math.floor(i / cols) * H, W, H);
});
console.log(`mesh ${(t1 - t0) | 0} ms, maps ${(t2 - t1) | 0} ms`);
window.__done = true;
