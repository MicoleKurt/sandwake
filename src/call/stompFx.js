/**
 * What a stomp does at the foot (spec v2-call-and-ride A.5): a dust burst and ballistic grit,
 * the deepest print the print system has, a pressed bowl that deepens with each stomp and
 * ages out with the prints, and a small camera nudge. Also the ring's low dust skirt and the
 * grains that hop when the Waker answers.
 * @module call/stompFx
 */
import * as THREE from 'three';
import { printFade, printAgeRate, PRINT_FADE_END } from '../player/footprints.js';

/** Particle types this module registers (once, when the particle system exists). */
export const STOMP_PARTICLES = Object.freeze({
  stompDust: { count: 10, life: 1.1, size0: 0.22, size1: 1.0, speed: 1.6, up: 0.5, spread: 0.18, inherit: 0, drag: 2.4, gravity: -0.3, windFollow: 0.6, alpha: 0.32, color: [0.72, 0.52, 0.33] },
  stompGrit: { count: 8, life: 0.45, size0: 0.05, size1: 0.08, speed: 2.2, up: 1.4, spread: 0.12, inherit: 0, drag: 0.3, gravity: -9.8, windFollow: 0.05, alpha: 0.7, color: [0.62, 0.45, 0.29] },
  stompSkirt: { count: 1, life: 0.7, size0: 0.6, size1: 1.9, speed: 0.4, up: 0.3, spread: 0.4, inherit: 1, drag: 1.5, gravity: -0.2, windFollow: 0.5, alpha: 0.2, color: [0.64, 0.47, 0.31] },
});
/** Bowl depth after stomps 1, 2, 3 (0..1 of the full dish). */
export const BOWL_DEPTH = Object.freeze([0.5, 0.75, 1]);
/** Camera trauma per stomp: 1 and 2, then the call. */
export const STOMP_SHAKE = Object.freeze([0.14, 0.14, 0.24]);
const BOWL_POOL = 4;
const BOWL_SIZE = 0.7;
/** Skirt defaults and the one reused per-emit override (no allocation per puff). */
const SKIRT = STOMP_PARTICLES.stompSkirt;
const skirtOpts = { size0: SKIRT.size0, size1: SKIRT.size1, alpha: SKIRT.alpha };

const VERT = /* glsl */ `
attribute vec4 iA;  // x, y, z, birth clock
attribute vec4 iB;  // depth 0..1, normal x, normal z, unused
uniform float uClock;
uniform float uSize;
varying vec2 vQ;
varying float vDepth;
varying vec3 vT;
varying vec3 vF;
varying vec3 vN;
void main() {
	vec3 n = vec3( iB.y, sqrt( max( 0.0, 1.0 - iB.y * iB.y - iB.z * iB.z ) ), iB.z );
	vec3 t = normalize( cross( vec3( 0.0, 0.0, 1.0 ), n ) );
	vec3 f = cross( n, t );
	float age = uClock - iA.w;
	float fade = 1.0 - smoothstep( 40.0, ${PRINT_FADE_END.toFixed(1)}, age );
	vDepth = iB.x * fade;
	vQ = position.xz * 2.0;
	vT = t; vF = f; vN = n;
	vec3 p = iA.xyz + ( t * position.x + f * position.z ) * uSize + n * 0.04;
	gl_Position = vDepth > 0.002 ? projectionMatrix * viewMatrix * vec4( p, 1.0 ) : vec4( 2.0, 2.0, 2.0, 1.0 );
}
`;

const FRAG = /* glsl */ `
uniform vec3 uSunDir;
uniform float uSunK;
varying vec2 vQ;
varying float vDepth;
varying vec3 vT;
varying vec3 vF;
varying vec3 vN;
void main() {
	float r = length( vQ );
	if ( r >= 1.0 ) discard;
	// A shallow radial dish with a raised rim: slope dh/dr of the profile.
	float dish = - 4.0 * r * ( 1.0 - r * r ) * step( r, 0.82 );
	float rim = exp( - pow( ( r - 0.86 ) / 0.07, 2.0 ) );
	float slope = ( dish * 0.9 + ( 0.86 - r ) * rim * 18.0 * 0.12 ) * vDepth;
	vec2 dir = vQ / max( r, 1e-3 );
	vec3 sunL = vec3( dot( uSunDir, vT ), dot( uSunDir, vF ), dot( uSunDir, vN ) );
	float low = 1.0 - 0.7 * max( 0.0, sunL.z );
	// The wall facing the sun is lit, the far wall shaded; the floor is packed and darker.
	float k = 1.0 - 0.18 * slope * dot( dir, sunL.xy ) * low * uSunK;
	k *= 1.0 - 0.05 * vDepth * ( 1.0 - smoothstep( 0.0, 0.8, r ) );
	// Gentle and soft-edged (review round 1): at most 12 percent darker, 5 percent brighter.
	k = mix( 1.0, clamp( k, 0.88, 1.05 ), smoothstep( 1.0, 0.6, r ) );
	gl_FragColor = vec4( vec3( k ), 1.0 );
}
`;

/**
 * @param {import('../main.js').Ctx} ctx
 */
export function createStompFx(ctx) {
  const { scene, world } = ctx;
  let registered = false;
  function particles() {
    const P = ctx.systems.particles;
    if (P && !registered) {
      for (const [k, def] of Object.entries(STOMP_PARTICLES)) P.register(k, def);
      registered = true;
    }
    return P;
  }

  // Pressed bowls: one instanced multiply-blend quad pool.
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 0, 0.5, -0.5, 0, 0.5]), 3));
  geometry.setIndex([0, 2, 1, 0, 3, 2]);
  const iA = new THREE.InstancedBufferAttribute(new Float32Array(BOWL_POOL * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const iB = new THREE.InstancedBufferAttribute(new Float32Array(BOWL_POOL * 4), 4).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('iA', iA);
  geometry.setAttribute('iB', iB);
  geometry.instanceCount = 0;
  const material = new THREE.ShaderMaterial({
    name: 'sandwake-stomp-bowl',
    uniforms: {
      uClock: { value: 0 },
      uSize: { value: BOWL_SIZE },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uSunK: { value: 1 },
    },
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.DstColorFactor,
    blendDst: THREE.ZeroFactor,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  mesh.name = 'stomp-bowls';
  scene.add(mesh);

  let clock = 0;
  let next = 0;
  let used = 0;
  /** Slot of the current call's bowl (-1 until its first stomp). */
  let current = -1;
  /** The call's one print has been stamped (stomps 2 and 3, and a held view's re-fired dust,
   * land in the same place: stacked prints multiplied to black with a white rim). */
  let printed = false;
  const n3 = new THREE.Vector3();
  const at = { x: 0, y: 0, z: 0 };
  const vel = { x: 0, y: 0, z: 0 };
  const scaled = {};
  const scaledGrit = {};

  /** New call: the next stomp starts a new bowl. */
  function begin() {
    current = -1;
    printed = false;
  }

  /**
   * One stomp lands at (x, y, z).
   * @param {number} n 1..3
   * @param {{x: number, y: number, z: number, yaw: number, surface: string}} foot
   */
  function stomp(n, foot) {
    const k = Math.min(3, Math.max(1, n)) - 1;
    const soft = foot.surface === 'sand' || foot.surface === 'salt';
    const P = particles();
    at.x = foot.x;
    at.y = foot.y + 0.03;
    at.z = foot.z;
    if (P) {
      const big = k === 2;
      const d = STOMP_PARTICLES.stompDust;
      const g = STOMP_PARTICLES.stompGrit;
      Object.assign(scaled, d, { count: soft ? (big ? 18 : d.count) : 3, speed: d.speed * (big ? 1.3 : 1), size1: d.size1 * (big ? 1.25 : 1) });
      P.emit('stompDust', at, null, scaled);
      if (soft) {
        Object.assign(scaledGrit, g, { count: big ? 14 : g.count, speed: g.speed * (big ? 1.3 : 1) });
        P.emit('stompGrit', at, null, scaledGrit);
      }
    }
    if (soft) {
      // One ordinary right-boot print per call (not the sprint print: its deep toe pit and
      // ridge read as a black hole at the game camera); the bowl carries the depth.
      if (!printed) {
        printed = true;
        ctx.systems.footprints?.stamp?.(foot.x, foot.z, foot.yaw, 1, false);
      }
      if (current < 0) {
        current = next;
        next = (next + 1) % BOWL_POOL;
        used = Math.min(BOWL_POOL, used + 1);
        world.normalAt(foot.x, foot.z, n3);
        iA.array[current * 4] = foot.x;
        iA.array[current * 4 + 1] = world.heightAt(foot.x, foot.z);
        iA.array[current * 4 + 2] = foot.z;
        iA.array[current * 4 + 3] = clock;
        iB.array[current * 4 + 1] = n3.x;
        iB.array[current * 4 + 2] = n3.z;
      }
      iB.array[current * 4] = BOWL_DEPTH[k] * (foot.surface === 'salt' ? 0.5 : 1);
      iA.needsUpdate = true;
      iB.needsUpdate = true;
      geometry.instanceCount = used;
    }
    ctx.systems.camera?.shake?.(STOMP_SHAKE[k]);
  }

  /**
   * A low puff on a ring's front.
   * @param {number} x @param {number} y @param {number} z @param {number} dx @param {number} dz outward
   */
  function skirt(x, y, z, dx, dz) {
    const P = particles();
    if (!P) return;
    // A low curtain, not beads (review round 2): three puffs of mixed size (0.5x to 1.6x)
    // strung along the tangent, the radius jittered by up to 0.6 m, faint and short-lived, so
    // neighbouring puffs overlap into one band.
    const j = (Math.random() * 2 - 1) * 0.6;
    for (let i = -1; i <= 1; i++) {
      const s = 0.5 + 1.1 * Math.random();
      const along = i * (0.7 + 0.5 * Math.random()) * s;
      at.x = x + dx * j - dz * along;
      at.y = y + 0.05;
      at.z = z + dz * j + dx * along;
      vel.x = dx * 1.2;
      vel.y = 0.2;
      vel.z = dz * 1.2;
      skirtOpts.size0 = SKIRT.size0 * s;
      skirtOpts.size1 = SKIRT.size1 * s;
      skirtOpts.alpha = SKIRT.alpha * (i === 0 ? 1 : 0.7);
      P.emit('stompSkirt', at, vel, skirtOpts);
    }
  }

  /** Grains hopping within 2 m of the Caller when the Waker answers. */
  function tremor(x, z) {
    const P = particles();
    if (!P) return;
    for (let i = 0; i < 6; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * 2;
      at.x = x + Math.cos(a) * r;
      at.z = z + Math.sin(a) * r;
      at.y = world.heightAt(at.x, at.z) + 0.02;
      P.emit('stompGrit', at, null, { count: 1, speed: 0.4, up: 1.1 });
    }
  }

  return {
    begin,
    stomp,
    skirt,
    tremor,
    /** @param {number} dt */
    update(dt) {
      if (!used) return;
      clock += dt * printAgeRate(world.storm ?? 0, world.wind?.strength ?? 0);
      const u = material.uniforms;
      u.uClock.value = clock;
      u.uSunDir.value.copy(world.sunDir);
      u.uSunK.value = Math.min(1, Math.max(0, (world.sunDir.y + 0.02) / 0.12));
      // All bowls faded: stop drawing.
      let live = false;
      for (let i = 0; i < used; i++) if (printFade(clock - iA.array[i * 4 + 3]) > 0) live = true;
      mesh.visible = live;
    },
    dispose() {
      scene.remove(mesh);
      geometry.dispose();
      material.dispose();
    },
  };
}
