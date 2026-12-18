/**
 * Pooled soft-particle system: camera-facing instanced quads simulated on the CPU, drawn
 * in one call. Sun-lit with a cheap volumetric shading term and forward scattering, fogged
 * by the shared atmosphere. Soft round sprites; no depth-buffer fade (no depth texture is
 * available in the forward pass), so emitters should keep big sprites off the ground.
 *
 * API: `ctx.systems.particles.emit(type, position, velocity, opts)` and
 * `register(type, def)` to add types. Built-in types: 'dust' (footstep and small puffs),
 * 'spray' (ballistic sand thrown off a moving body), 'plume' (large rising dust cloud).
 * Footstep puffs are emitted here on `player:step` over sand or salt.
 * @module fx/particles
 */
import * as THREE from 'three';
import { fogUniforms } from '../world/sky.js';

/**
 * @typedef {Object} ParticleType
 * @property {number} count      particles per emit
 * @property {number} life       seconds (randomised +-30%)
 * @property {number} size0      start size, metres
 * @property {number} size1      end size, metres
 * @property {number} speed      random velocity magnitude, m/s
 * @property {number} up         extra upward bias of the random velocity, m/s
 * @property {number} spread     spawn radius, metres
 * @property {number} inherit    fraction of the emit velocity kept
 * @property {number} drag       1/s
 * @property {number} gravity    m/s^2 (negative falls, positive rises)
 * @property {number} windFollow 0..1 how strongly the wind carries it
 * @property {number} alpha      peak opacity
 * @property {number[]} color    linear albedo [r, g, b]
 */

/** @type {Record<string, ParticleType>} */
const TYPES = {
  // Foot dust (integration, wp/caller review): low, thin and small enough that the Caller's
  // shins and boots stay visible through it (was size1 1.7 m, alpha 0.42, up 0.5).
  dust: { count: 6, life: 1.5, size0: 0.25, size1: 0.85, speed: 0.7, up: 0.18, spread: 0.3, inherit: 0.1, drag: 2.6, gravity: -0.3, windFollow: 0.6, alpha: 0.22, color: [0.72, 0.52, 0.33] },
  spray: { count: 20, life: 1.4, size0: 0.5, size1: 1.4, speed: 6, up: 4, spread: 1, inherit: 0.5, drag: 0.6, gravity: -9.8, windFollow: 0.2, alpha: 0.6, color: [0.7, 0.5, 0.31] },
  plume: { count: 8, life: 6, size0: 4, size1: 22, speed: 3, up: 2, spread: 3, inherit: 0.3, drag: 0.8, gravity: 0.4, windFollow: 0.8, alpha: 0.35, color: [0.74, 0.55, 0.36] },
};

const CAPACITY = 8000;

const VERT = /* glsl */ `
attribute vec4 iPos;
attribute vec4 iCol;
attribute vec2 iMisc;
varying vec2 vUv;
varying vec4 vCol;
varying float vLit;
#include <fog_pars_vertex>
void main() {
	vec4 mvPosition = modelViewMatrix * vec4( iPos.xyz, 1.0 );
	float c = cos( iMisc.x );
	float s = sin( iMisc.x );
	mvPosition.xy += mat2( c, s, -s, c ) * position.xy * iPos.w;
	gl_Position = projectionMatrix * mvPosition;
	vUv = position.xy + 0.5;
	vCol = iCol;
	vLit = iMisc.y;
	#include <fog_vertex>
}
`;

const FRAG = /* glsl */ `
uniform vec3 uSunColor;
uniform vec3 uAmbient;
uniform vec3 uSunDirView;
uniform vec3 uSunDirWorld;
varying vec2 vUv;
varying vec4 vCol;
varying float vLit; // far terrain shadow at the particle (1 lit .. 0 in a dune's shadow)
#include <fog_pars_fragment>
void main() {
	vec2 p = vUv * 2.0 - 1.0;
	float r2 = dot( p, p );
	if ( r2 > 1.0 ) discard;
	float a = 1.0 - r2;
	a *= a;
	vec3 n = vec3( p, sqrt( max( 0.0, 1.0 - r2 ) ) );
	float ndl = dot( n, uSunDirView ) * 0.5 + 0.5;
	vec3 col = vCol.rgb * ( uAmbient + uSunColor * vLit * ( 0.25 + 0.75 * ndl ) ) * 0.3183;
	#ifdef USE_FOG
		// Forward scattering: dust glows when backlit by the sun.
		float fwd = pow( max( dot( normalize( vSwFogRay ), uSunDirWorld ), 0.0 ), 6.0 );
		col += vCol.rgb * uSunColor * vLit * fwd * 0.2;
	#endif
	gl_FragColor = vec4( col, a * vCol.a );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
}
`;

/**
 * @param {import('../main.js').Ctx} ctx
 */
export function createParticleSystem(ctx) {
  const { scene, camera, world, quality, events } = ctx;

  // Struct-of-arrays pool; live particles are packed in [0, alive).
  const px = new Float32Array(CAPACITY);
  const py = new Float32Array(CAPACITY);
  const pz = new Float32Array(CAPACITY);
  const vx = new Float32Array(CAPACITY);
  const vy = new Float32Array(CAPACITY);
  const vz = new Float32Array(CAPACITY);
  const age = new Float32Array(CAPACITY);
  const life = new Float32Array(CAPACITY);
  const s0 = new Float32Array(CAPACITY);
  const s1 = new Float32Array(CAPACITY);
  const a0 = new Float32Array(CAPACITY);
  const cr = new Float32Array(CAPACITY);
  const cg = new Float32Array(CAPACITY);
  const cb = new Float32Array(CAPACITY);
  const rot = new Float32Array(CAPACITY);
  const spin = new Float32Array(CAPACITY);
  const drag = new Float32Array(CAPACITY);
  const grav = new Float32Array(CAPACITY);
  const windF = new Float32Array(CAPACITY);
  // Integration (wp/sand): sun visibility from the baked terrain shadow (CPU lookup), taken at
  // emission and refreshed for an eighth of the particles each frame.
  const lit = new Float32Array(CAPACITY);
  const farShadow = /** @type {any} */ (world).farShadow;
  const sunLit = (x, y, z) => (farShadow ? farShadow.sampleAt(x, y, z) : 1);
  let litFrame = 0;
  let alive = 0;

  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const iPos = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const iCol = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const iMisc = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY * 2), 2).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('iPos', iPos);
  geometry.setAttribute('iCol', iCol);
  geometry.setAttribute('iMisc', iMisc);
  geometry.instanceCount = 0;

  const material = new THREE.ShaderMaterial({
    name: 'sandwake-particles',
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        uSunColor: { value: new THREE.Color() },
        uAmbient: { value: new THREE.Color() },
        uSunDirView: { value: new THREE.Vector3(0, 1, 0) },
        uSunDirWorld: { value: new THREE.Vector3(0, 1, 0) },
      },
    ]),
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    fog: true,
  });
  Object.assign(material.uniforms, fogUniforms());

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 10;
  mesh.name = 'particles';
  scene.add(mesh);

  /**
   * Emit particles.
   * @param {string} type registered type name
   * @param {{x: number, y: number, z: number}} position
   * @param {{x: number, y: number, z: number}|null} [velocity]
   * @param {Partial<ParticleType>} [opts] per-emit overrides
   * @returns {number} particles actually emitted
   */
  function emit(type, position, velocity, opts) {
    const def = TYPES[type];
    if (!def) return 0;
    const o = opts || def;
    const count = o.count ?? def.count;
    const budget = Math.min(CAPACITY, quality.particleBudget);
    const spread = o.spread ?? def.spread;
    const speed = o.speed ?? def.speed;
    const up = o.up ?? def.up;
    const inherit = o.inherit ?? def.inherit;
    const color = o.color ?? def.color;
    let n = 0;
    for (let k = 0; k < count && alive < budget; k++, n++) {
      const i = alive++;
      const ang = Math.random() * Math.PI * 2;
      const rr = Math.sqrt(Math.random()) * spread;
      px[i] = position.x + Math.cos(ang) * rr;
      py[i] = position.y + Math.random() * spread * 0.3;
      pz[i] = position.z + Math.sin(ang) * rr;
      const va = Math.random() * Math.PI * 2;
      const vm = speed * (0.4 + 0.6 * Math.random());
      vx[i] = Math.cos(va) * vm + (velocity ? velocity.x * inherit : 0);
      vy[i] = up * (0.5 + 0.5 * Math.random()) + (velocity ? velocity.y * inherit : 0);
      vz[i] = Math.sin(va) * vm + (velocity ? velocity.z * inherit : 0);
      age[i] = 0;
      life[i] = (o.life ?? def.life) * (0.7 + 0.6 * Math.random());
      s0[i] = (o.size0 ?? def.size0) * (0.8 + 0.4 * Math.random());
      s1[i] = (o.size1 ?? def.size1) * (0.8 + 0.4 * Math.random());
      a0[i] = o.alpha ?? def.alpha;
      const tint = 0.9 + 0.2 * Math.random();
      cr[i] = color[0] * tint;
      cg[i] = color[1] * tint;
      cb[i] = color[2] * tint;
      rot[i] = Math.random() * Math.PI * 2;
      spin[i] = (Math.random() - 0.5) * 0.8;
      drag[i] = o.drag ?? def.drag;
      grav[i] = o.gravity ?? def.gravity;
      windF[i] = o.windFollow ?? def.windFollow;
      lit[i] = sunLit(px[i], py[i], pz[i]);
    }
    return n;
  }

  function kill(i) {
    const j = --alive;
    if (i === j) return;
    px[i] = px[j]; py[i] = py[j]; pz[i] = pz[j];
    vx[i] = vx[j]; vy[i] = vy[j]; vz[i] = vz[j];
    age[i] = age[j]; life[i] = life[j]; s0[i] = s0[j]; s1[i] = s1[j]; a0[i] = a0[j];
    cr[i] = cr[j]; cg[i] = cg[j]; cb[i] = cb[j]; rot[i] = rot[j]; spin[i] = spin[j];
    drag[i] = drag[j]; grav[i] = grav[j]; windF[i] = windF[j]; lit[i] = lit[j];
  }

  const stepPos = { x: 0, y: 0, z: 0 };
  const SPRINT_PUFF = { count: 9, size1: 1.2, alpha: 0.28 };
  const offStep = events.on('player:step', (e) => {
    if (!e || (e.surface !== 'sand' && e.surface !== 'salt')) return;
    const p = ctx.state.player;
    // Slightly behind the planted foot and at the sand, so the puff trails the boot.
    const sp = Math.hypot(p.velocity.x, p.velocity.z) || 1;
    stepPos.x = p.position.x - (p.velocity.x / sp) * 0.25;
    stepPos.y = p.position.y + 0.02;
    stepPos.z = p.position.z - (p.velocity.z / sp) * 0.25;
    emit('dust', stepPos, p.velocity, e.sprint ? SPRINT_PUFF : null);
  });

  const sunView = new THREE.Vector3();
  const lightWorld = new THREE.Vector3();
  const ambient = new THREE.Color();

  return {
    emit,
    /**
     * Register or replace a particle type.
     * @param {string} type
     * @param {ParticleType} def
     */
    register(type, def) {
      TYPES[type] = def;
    },
    /** Live particle count. */
    get count() {
      return alive;
    },
    /** @param {number} dt */
    update(dt) {
      // Frozen while paused or on the map.
      if (ctx.state.mode === 'paused' || ctx.state.mode === 'map') dt = 0;
      const wx = world.wind.dir.x * world.wind.strength * 9;
      const wz = world.wind.dir.y * world.wind.strength * 9;
      const pos = iPos.array;
      const col = iCol.array;
      const misc = iMisc.array;
      for (let i = 0; i < alive; i++) {
        age[i] += dt;
        if (age[i] >= life[i]) {
          kill(i);
          i--;
          continue;
        }
        const k = Math.exp(-drag[i] * dt);
        const wf = windF[i] * (1 - k);
        vx[i] = vx[i] * k + wx * wf;
        vz[i] = vz[i] * k + wz * wf;
        vy[i] = vy[i] * k + grav[i] * dt;
        px[i] += vx[i] * dt;
        py[i] += vy[i] * dt;
        pz[i] += vz[i] * dt;
        rot[i] += spin[i] * dt;
      }
      for (let i = 0; i < alive; i++) {
        const tt = age[i] / life[i];
        const fadeIn = Math.min(1, tt * 10);
        const fade = (1 - tt) * Math.sqrt(1 - tt);
        pos[i * 4] = px[i];
        pos[i * 4 + 1] = py[i];
        pos[i * 4 + 2] = pz[i];
        pos[i * 4 + 3] = s0[i] + (s1[i] - s0[i]) * Math.sqrt(tt);
        col[i * 4] = cr[i];
        col[i * 4 + 1] = cg[i];
        col[i * 4 + 2] = cb[i];
        col[i * 4 + 3] = a0[i] * fadeIn * fade;
        misc[i * 2] = rot[i];
        if (((i + litFrame) & 7) === 0) lit[i] = sunLit(px[i], py[i], pz[i]);
        misc[i * 2 + 1] = lit[i];
      }
      litFrame++;
      geometry.instanceCount = alive;
      if (alive > 0) {
        iPos.clearUpdateRanges();
        iPos.addUpdateRange(0, alive * 4);
        iPos.needsUpdate = true;
        iCol.clearUpdateRanges();
        iCol.addUpdateRange(0, alive * 4);
        iCol.needsUpdate = true;
        iMisc.clearUpdateRanges();
        iMisc.addUpdateRange(0, alive * 2);
        iMisc.needsUpdate = true;
      }
      mesh.visible = alive > 0;

      const u = material.uniforms;
      u.uSunColor.value.copy(world.sunColor);
      const hemi = ctx.systems.world?.sky?.hemi;
      if (hemi) ambient.copy(hemi.color).lerp(hemi.groundColor, 0.4).multiplyScalar(hemi.intensity);
      u.uAmbient.value.copy(ambient);
      // Direction of the light actually shining (the planet ring-light at night).
      const light = ctx.systems.world?.sky?.sun;
      if (light) lightWorld.copy(light.position).sub(light.target.position).normalize();
      else lightWorld.copy(world.sunDir);
      sunView.copy(lightWorld).transformDirection(camera.matrixWorldInverse);
      u.uSunDirView.value.copy(sunView);
      u.uSunDirWorld.value.copy(lightWorld);
    },
    dispose() {
      offStep();
      scene.remove(mesh);
      geometry.dispose();
      material.dispose();
    },
  };
}
