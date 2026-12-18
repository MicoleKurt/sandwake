/**
 * Contact darkening where formations meet the ground (docs/specs/scenery-realism.md P3):
 * a soft ring strip along each formation's apron toe, multiply-blended, lifted a few
 * centimetres over the apron or the ground, faded out by 250 m. All formations share one
 * merged mesh (one draw call), rebuilt when a formation is added. Medium and up.
 *
 * (Point contact under boulders and props stays scatter.js's instanced blob mesh; its size
 * threshold is lowered to 0.6 m there.)
 * @module world/props/contactShadows
 */
import * as THREE from 'three';

const TAU = Math.PI * 2;

const VERT = /* glsl */ `
attribute float aDark;
varying float vDark;
varying float vFade;
void main() {
	vec4 wp = modelMatrix * vec4( position, 1.0 );
	vDark = aDark;
	vFade = 1.0 - smoothstep( 180.0, 250.0, length( cameraPosition - wp.xyz ) );
	gl_Position = projectionMatrix * viewMatrix * wp;
}
`;
const FRAG = /* glsl */ `
varying float vDark;
varying float vFade;
void main() {
	gl_FragColor = vec4( vec3( 1.0 - vDark * vFade ), 1.0 );
}
`;

/**
 * @param {THREE.Object3D} parent
 * @param {object} world
 * @param {object} dep
 * @param {(world: object, shape: any, phi: number, r: number) => number} dep.skirtSurfaceY
 * @param {(tab: Float32Array, phi: number) => number} dep.angLerp
 * @param {() => string} dep.tier
 */
export function createFormationContact(parent, world, dep) {
  const shapes = [];
  const mat = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    blending: THREE.MultiplyBlending,
    premultipliedAlpha: true,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  let mesh = null;
  let dirty = false;
  const parts = new Map();

  /** Ring strip of one formation: 8 m wide across the apron toe, darkest just inside it. */
  function buildStrip(shape) {
    const { spec } = shape;
    const C = 160;
    const rows = [-6, -3.5, -1.5, 0, 2];
    const dark = [0, 0.14, 0.2, 0.14, 0];
    const pos = new Float32Array(C * rows.length * 3);
    const dk = new Float32Array(C * rows.length);
    for (let k = 0; k < C; k++) {
      const ph = (k / C) * TAU;
      const ro = dep.angLerp(shape.rOut, ph);
      const c = Math.cos(ph);
      const s = Math.sin(ph);
      for (let j = 0; j < rows.length; j++) {
        const r = ro + rows[j];
        const x = spec.x + c * r;
        const z = spec.z + s * r;
        const y = Math.max(world.heightAt(x, z), r < ro ? dep.skirtSurfaceY(world, shape, ph, r) : -1e9) + 0.05;
        const o = j * C + k;
        pos[o * 3] = x;
        pos[o * 3 + 1] = y;
        pos[o * 3 + 2] = z;
        dk[o] = dark[j];
      }
    }
    const idx = [];
    for (let j = 0; j < rows.length - 1; j++) {
      for (let k = 0; k < C; k++) {
        const a = j * C + k;
        const b = j * C + ((k + 1) % C);
        const d = (j + 1) * C + k;
        const e = (j + 1) * C + ((k + 1) % C);
        idx.push(a, b, d, b, e, d);
      }
    }
    return { pos, dk, idx };
  }

  function rebuild() {
    dirty = false;
    if (mesh) {
      parent.remove(mesh);
      mesh.geometry.dispose();
      mesh = null;
    }
    if (dep.tier() === 'low') return;
    let nv = 0;
    let ni = 0;
    for (const p of parts.values()) {
      nv += p.dk.length;
      ni += p.idx.length;
    }
    if (!nv) return;
    const pos = new Float32Array(nv * 3);
    const dk = new Float32Array(nv);
    const idx = new Uint32Array(ni);
    let ov = 0;
    let oi = 0;
    for (const p of parts.values()) {
      pos.set(p.pos, ov * 3);
      dk.set(p.dk, ov);
      for (let i = 0; i < p.idx.length; i++) idx[oi + i] = p.idx[i] + ov;
      ov += p.dk.length;
      oi += p.idx.length;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aDark', new THREE.BufferAttribute(dk, 1));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeBoundingSphere();
    mesh = new THREE.Mesh(g, mat);
    mesh.name = 'formation-contact';
    mesh.renderOrder = 1;
    mesh.frustumCulled = false;
    parent.add(mesh);
  }

  return {
    /** @param {any} shape */
    add(shape) {
      if (parts.has(shape)) return;
      shapes.push(shape);
      parts.set(shape, buildStrip(shape));
      dirty = true;
    },
    /** Rebuild at most once per call (call from the owner's update). */
    update() {
      if (dirty) rebuild();
    },
    refresh() {
      dirty = true;
    },
    dispose() {
      if (mesh) {
        parent.remove(mesh);
        mesh.geometry.dispose();
      }
      mat.dispose();
    },
  };
}
