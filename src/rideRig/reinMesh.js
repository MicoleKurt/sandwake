/**
 * The two reins as one dynamic tube geometry (spec v2-call-and-ride B.3, look). Built on the
 * CPU each frame from the rope particles (or the thrown-line curve), in the saddle frame: the
 * mesh sits on the saddle with the frame's orientation, so the vertices are small local
 * numbers. 44 mm braided fibre with a three-strand lay drawn in the fragment shader, crimson
 * whippings near each end and at the middle, and a screen floor on the radius (never thinner
 * than about 2.8 px). Low draws a three-sided tube. One draw call for both.
 * @module rideRig/reinMesh
 */
import * as THREE from 'three';

export const REIN_RADIUS = 0.022;
/** Tube sides and rings per rein, by tier. */
export const REIN_TUBE = Object.freeze({ low: [3, 10], medium: [5, 14], high: [6, 20], ultra: [8, 28] });
const FIBRE = new THREE.Color('#b8a67c');
const LAY = new THREE.Color('#6f5d40');
const WHIP = new THREE.Color('#8e1b1f');

/**
 * Catmull-Rom point on a polyline at parameter u (0..1), into out.
 * @param {Float32Array} X @param {Float32Array} Y @param {Float32Array} Z @param {number} n
 * @param {number} u @param {THREE.Vector3} out
 */
function crAt(X, Y, Z, n, u, out) {
  const f = Math.min(n - 1.0001, Math.max(0, u * (n - 1)));
  const i = Math.floor(f);
  const t = f - i;
  const i0 = Math.max(0, i - 1);
  const i2 = Math.min(n - 1, i + 1);
  const i3 = Math.min(n - 1, i + 2);
  const t2 = t * t;
  const t3 = t2 * t;
  const a = -0.5 * t3 + t2 - 0.5 * t;
  const b = 1.5 * t3 - 2.5 * t2 + 1;
  const c = -1.5 * t3 + 2 * t2 + 0.5 * t;
  const d = 0.5 * t3 - 0.5 * t2;
  out.set(a * X[i0] + b * X[i] + c * X[i2] + d * X[i3], a * Y[i0] + b * Y[i] + c * Y[i2] + d * Y[i3], a * Z[i0] + b * Z[i] + c * Z[i2] + d * Z[i3]);
  return out;
}

/**
 * @param {import('../main.js').Ctx} ctx
 */
export function createReinMesh(ctx) {
  const tierOf = () => ctx.quality?.preset ?? 'medium';
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0, name: 'rein' });
  material.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec2 aLay;\nvarying vec2 vLay;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvLay = aLay;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vLay;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
	// Three-strand lay: helical grooves round the rope (around 0..1, along metres).
	float lay = fract( vLay.x * 3.0 + vLay.y / 0.055 );
	float groove = smoothstep( 0.0, 0.18, lay ) * smoothstep( 1.0, 0.72, lay );
	diffuseColor.rgb *= 0.78 + 0.22 * groove;`,
      )
      // A little of the fibre's own colour in shade (review round 2: at slow speed the rein lay
      // dark along the harness ropes and could not be followed from fist to hook).
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance += diffuseColor.rgb * 0.06;');
  };
  material.customProgramCacheKey = () => 'sandwake-rein';

  let geometry = new THREE.BufferGeometry();
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'reins';
  mesh.frustumCulled = false;
  mesh.visible = false;
  ctx.scene.add(mesh);

  let sides = 0;
  let rings = 0;
  /** @type {Float32Array} */ let pos;
  /** @type {Float32Array} */ let nrm;
  /** @type {Float32Array} */ let col;
  /** @type {Float32Array} */ let lay;

  function build() {
    const [S, N] = REIN_TUBE[tierOf()] || REIN_TUBE.medium;
    sides = S;
    rings = N;
    const verts = 2 * N * S;
    pos = new Float32Array(verts * 3);
    nrm = new Float32Array(verts * 3);
    col = new Float32Array(verts * 3);
    lay = new Float32Array(verts * 2);
    const idx = [];
    for (let r = 0; r < 2; r++) {
      const base = r * N * S;
      for (let i = 0; i < N - 1; i++) {
        for (let j = 0; j < S; j++) {
          const a = base + i * S + j;
          const b = base + i * S + ((j + 1) % S);
          idx.push(a, b, a + S, b, b + S, a + S);
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aLay', new THREE.BufferAttribute(lay, 2).setUsage(THREE.DynamicDrawUsage));
    g.setIndex(idx);
    geometry.dispose();
    geometry = g;
    mesh.geometry = g;
    mesh.castShadow = tierOf() === 'ultra';
  }
  build();

  const P = new THREE.Vector3();
  const Pn = new THREE.Vector3();
  const T = new THREE.Vector3();
  const Nv = new THREE.Vector3();
  const Bv = new THREE.Vector3();
  const camL = new THREE.Vector3();
  const ref = new THREE.Vector3();

  /**
   * Write rein `r` (0 right, 1 left) from a polyline in the mesh's local frame.
   * @param {number} r @param {Float32Array} X @param {Float32Array} Y @param {Float32Array} Z
   * @param {number} n points @param {number} length rein length (for the lay and whippings)
   */
  function setRein(r, X, Y, Z, n, length) {
    const N = rings;
    const S = sides;
    const cam = ctx.camera;
    camL.copy(cam.position);
    mesh.worldToLocal(camL);
    const hPx = ctx.renderer?.domElement?.height || 900;
    const pxPerM = (2 * Math.tan(((cam.fov || 60) * Math.PI) / 360)) / hPx;
    Nv.set(0, 1, 0);
    for (let i = 0; i < N; i++) {
      const u = i / (N - 1);
      crAt(X, Y, Z, n, u, P);
      crAt(X, Y, Z, n, Math.min(1, u + 0.5 / (N - 1)), Pn);
      crAt(X, Y, Z, n, Math.max(0, u - 0.5 / (N - 1)), T);
      T.subVectors(Pn, T);
      if (T.lengthSq() < 1e-10) T.set(0, 0, -1);
      T.normalize();
      // Parallel transport of the normal along the rein.
      ref.copy(Nv).addScaledVector(T, -Nv.dot(T));
      if (ref.lengthSq() < 1e-6) ref.set(1, 0, 0).addScaledVector(T, -T.x);
      Nv.copy(ref).normalize();
      Bv.crossVectors(T, Nv);
      const rad = Math.max(REIN_RADIUS, 1.4 * pxPerM * camL.distanceTo(P));
      const along = u * length;
      const fromEnd = Math.min(along, length - along);
      const whip = (fromEnd > 0.15 && fromEnd < 0.27) || Math.abs(along - length / 2) < 0.06;
      for (let j = 0; j < S; j++) {
        const a = (j / S) * Math.PI * 2;
        const c = Math.cos(a);
        const s = Math.sin(a);
        const v = (r * N + i) * S + j;
        const nx = Nv.x * c + Bv.x * s;
        const ny = Nv.y * c + Bv.y * s;
        const nz = Nv.z * c + Bv.z * s;
        pos[v * 3] = P.x + nx * rad;
        pos[v * 3 + 1] = P.y + ny * rad;
        pos[v * 3 + 2] = P.z + nz * rad;
        nrm[v * 3] = nx;
        nrm[v * 3 + 1] = ny;
        nrm[v * 3 + 2] = nz;
        const k = 0.5 + 0.5 * Math.sin(a * 3 + along / 0.055 * Math.PI * 2);
        const cc = whip ? WHIP : FIBRE;
        col[v * 3] = whip ? cc.r : cc.r + (LAY.r - cc.r) * 0.25 * k;
        col[v * 3 + 1] = whip ? cc.g : cc.g + (LAY.g - cc.g) * 0.25 * k;
        col[v * 3 + 2] = whip ? cc.b : cc.b + (LAY.b - cc.b) * 0.25 * k;
        lay[v * 2] = j / S;
        lay[v * 2 + 1] = along;
      }
    }
  }

  function commit() {
    const g = geometry;
    g.attributes.position.needsUpdate = true;
    g.attributes.normal.needsUpdate = true;
    g.attributes.color.needsUpdate = true;
    g.attributes.aLay.needsUpdate = true;
  }

  const offQ = ctx.events?.on?.('quality:change', build);

  return {
    mesh,
    setRein,
    commit,
    dispose() {
      offQ?.();
      ctx.scene.remove(mesh);
      geometry.dispose();
      material.dispose();
    },
  };
}
