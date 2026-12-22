/**
 * The ring a stomp sends over the sand (spec v2-call-and-ride A.4). One polar disc mesh, one
 * draw call, drawn only while a ring is alive. Heights are sampled from the terrain once per
 * call, spread over a few frames from `horn:start`, so the disc lies on the dunes. The shader
 * multiplies the sand under it (like the footprints): a travelling ripple whose sun-facing
 * side brightens and far side darkens, up to three rings in one draw.
 * @module call/sandRings
 */
import * as THREE from 'three';

/** Per stomp (index 0..2): reach m, life s, strength, ripples. */
export const RING_REACH = Object.freeze([15, 18, 30]);
export const RING_LIFE = Object.freeze([1.1, 1.2, 1.8]);
export const RING_STRENGTH = Object.freeze([0.65, 0.8, 1]);
export const RING_RIPPLES = Object.freeze([1, 2, 3]);
/** Disc radius, metres. */
export const DISC_RADIUS = 32;
/** Disc grid per tier: spokes, circles. */
// Denser than the first build (48 x 25 on High): the chords between samples cut under convex
// dune crests and the depth test chopped the ring into lobes (review round 1).
export const DISC_GRID = Object.freeze({ low: [32, 17], medium: [56, 29], high: [72, 33], ultra: [96, 41] });
/** Height samples per frame while a call is being prepared. */
const SAMPLES_PER_FRAME = 100;
/** Surface factor of the ring per surface. */
const SURFACE_K = { sand: 1, salt: 0.4, rock: 0, water: 0 };

/**
 * Radius of a ring's front at `age` (0 at birth, `reach` at the end of its life).
 * @param {number} age seconds @param {number} reach m @param {number} life s
 */
export function ringRadius(age, reach, life) {
  const a = Math.min(1, Math.max(0, age / life));
  return reach * (1 - Math.pow(1 - a, 2.2));
}

/** Radius of circle `i` of `n` on the disc (denser near the centre). */
export function discCircle(i, n) {
  return DISC_RADIUS * Math.pow(i / (n - 1), 1.3);
}

const VERT = /* glsl */ `
attribute float aK;
uniform vec2 uFade;
varying vec2 vLocal;
varying float vK;
void main() {
	// The ring's radius comes from the ground-plane offset, exact across each triangle.
	vLocal = position.xz;
	vec4 wp = modelMatrix * vec4( position, 1.0 );
	float d = distance( cameraPosition, wp.xyz );
	vK = aK * ( 1.0 - smoothstep( uFade.x, uFade.y, d ) );
	// Lift toward the camera, not along the normal: moving a point along its view ray keeps
	// it on the same pixel, so the pattern does not slide on steep faces, and the lift covers
	// the chords that sag under a crest.
	wp.xyz += ( cameraPosition - wp.xyz ) / max( d, 1e-3 ) * min( 0.6, 0.15 + 0.015 * d );
	gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const FRAG = /* glsl */ `
uniform float uTime;
uniform vec4 uRing[ 3 ];   // birth, reach, strength, ripples
uniform float uLife[ 3 ];
uniform vec2 uSunXZ;
uniform float uLowSun;
varying vec2 vLocal;
varying float vK;
float prof( float r, float R, float wd ) { float x = ( r - R ) / wd; return x * exp( - x * x ); }
void main() {
	if ( vK <= 0.002 ) discard;
	float r = length( vLocal );
	vec2 d = vLocal / max( r, 1e-3 );
	float m = 0.0;
	for ( int k = 0; k < 3; k ++ ) {
		vec4 g = uRing[ k ];
		float T = uLife[ k ];
		float a = uTime - g.x;
		if ( g.z <= 0.0 || a < 0.0 || a > T ) continue;
		float R = g.y * ( 1.0 - pow( 1.0 - a / T, 2.2 ) );
		// Wider than the spec's 0.45 + 0.55 R / reach: a metre-wide band is a hairline at
		// 20 m from the game camera.
		float wd = 1.1 + 2.0 * R / g.y;
		float p = prof( r, R, wd );
		if ( g.w > 1.5 ) p += 0.5 * prof( r, R - 1.2, wd );
		if ( g.w > 2.5 ) p += 0.25 * prof( r, R - 2.4, wd );
		// Tuned up from the spec (0.30 / 0.05, exponent 0.8): at those numbers the ring was
		// a 5 percent change and could not be found in the captures.
		float A = g.z * pow( max( 0.0, 1.0 - R / g.y ), 0.5 ) * smoothstep( 0.0, 0.08, a );
		// Sun-side shading of the ripple, plus a darkening that does not need a low sun (at noon
		// the slope term alone vanished) and a thin bright crest of fresh grains.
		float crest = exp( - pow( ( r - R + 0.35 * wd ) / ( 0.3 * wd ), 2.0 ) );
		m += A * ( 1.2 * p * dot( d, uSunXZ ) * uLowSun - 0.85 * abs( p ) + 0.2 * crest );
	}
	float k = clamp( 1.0 + m * vK, 0.62, 1.4 );
	gl_FragColor = vec4( vec3( k ), 1.0 );
}
`;

/**
 * @param {import('../main.js').Ctx} ctx
 */
export function createSandRings(ctx) {
  const { world, scene } = ctx;
  const tierOf = () => ctx.quality?.preset ?? 'medium';

  const uniforms = {
    uTime: { value: 0 },
    uRing: { value: [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()] },
    uLife: { value: [1, 1, 1] },
    uSunXZ: { value: new THREE.Vector2(1, 0) },
    uLowSun: { value: 1 },
    uFade: { value: new THREE.Vector2(70, 90) },
  };
  const material = new THREE.ShaderMaterial({
    name: 'sandwake-sand-rings',
    uniforms,
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.DstColorFactor,
    blendDst: THREE.ZeroFactor,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  /** @type {THREE.BufferGeometry} */
  let geometry;
  /** @type {Float32Array} */
  let pos;
  /** @type {Float32Array} */
  let kAttr;
  let spokes = 0;
  let circles = 0;
  let count = 0;
  /** Ground height under each vertex (absolute), for the dust skirt. */
  /** @type {Float32Array} */
  let heights;

  function build() {
    const [S, C] = DISC_GRID[tierOf()] || DISC_GRID.medium;
    spokes = S;
    circles = C;
    count = S * C;
    pos = new Float32Array(count * 3);
    kAttr = new Float32Array(count);
    heights = new Float32Array(count);
    for (let i = 0; i < C; i++) {
      const r = discCircle(i, C);
      for (let j = 0; j < S; j++) {
        const a = (j / S) * Math.PI * 2;
        const o = (i * S + j) * 3;
        pos[o] = Math.cos(a) * r;
        pos[o + 2] = Math.sin(a) * r;
      }
    }
    const idx = [];
    for (let i = 0; i < C - 1; i++) {
      for (let j = 0; j < S; j++) {
        const a = i * S + j;
        const b = i * S + ((j + 1) % S);
        const c = (i + 1) * S + j;
        const d = (i + 1) * S + ((j + 1) % S);
        idx.push(a, c, b, b, c, d);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aK', new THREE.BufferAttribute(kAttr, 1).setUsage(THREE.DynamicDrawUsage));
    g.setIndex(idx);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), DISC_RADIUS + 20);
    if (geometry) geometry.dispose();
    geometry = g;
    if (mesh) mesh.geometry = g;
    sampled = count;
  }

  /** @type {THREE.Mesh} */
  let mesh = /** @type {any} */ (null);
  let sampled = 0;
  build();
  mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'stomp-rings';
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  mesh.visible = false;
  scene.add(mesh);

  const centre = new THREE.Vector3();
  let clock = 0;
  /** Ring slots: birth time (clock), stomp index, alive, frozen age (-1 = running). */
  const slots = [0, 1, 2].map(() => ({ birth: -99, n: -1, alive: false, frozen: -1 }));

  function sampleSome(limit) {
    const end = Math.min(count, sampled + limit);
    for (let v = sampled; v < end; v++) {
      const o = v * 3;
      const x = centre.x + pos[o];
      const z = centre.z + pos[o + 2];
      const h = world.heightAt(x, z);
      heights[v] = h;
      // On the sand: the vertex shader lifts toward the camera.
      pos[o + 1] = h - centre.y;
      kAttr[v] = SURFACE_K[world.surfaceAt(x, z)] ?? 0;
    }
    if (end > sampled) {
      geometry.attributes.position.needsUpdate = true;
      geometry.attributes.aK.needsUpdate = true;
    }
    sampled = end;
  }

  /**
   * Re-centre the disc for a new call and start sampling the ground under it.
   * @param {number} x @param {number} z
   */
  function begin(x, z) {
    centre.set(x, world.heightAt(x, z), z);
    mesh.position.copy(centre);
    sampled = 0;
    for (const s of slots) {
      s.alive = false;
      s.frozen = -1;
    }
  }

  /**
   * Start ring `n` (1..3) now.
   * @param {number} n
   * @param {number} [age] start this many seconds into its life
   */
  function trigger(n, age = 0) {
    if (sampled < count) sampleSome(count);
    const k = Math.min(3, Math.max(1, n)) - 1;
    const s = slots[k];
    s.n = k;
    s.birth = clock - age;
    s.alive = true;
    s.frozen = -1;
  }

  /**
   * Debug: hold ring `n` at `age` (null releases).
   * @param {number} n @param {number|null} age
   */
  function freeze(n, age) {
    const k = Math.min(3, Math.max(1, n)) - 1;
    if (age === null) {
      slots[k].frozen = -1;
      return;
    }
    if (!slots[k].alive) trigger(n, age);
    slots[k].frozen = age;
  }

  /** Front radius of the newest running ring and its index, for the dust skirt. */
  const front = { r: 0, k: -1, a: 0 };
  function newestFront() {
    front.k = -1;
    let best = -Infinity;
    for (let k = 0; k < 3; k++) {
      const s = slots[k];
      if (!s.alive) continue;
      const a = clock - s.birth;
      if (s.birth > best) {
        best = s.birth;
        front.k = k;
        front.a = a;
        front.r = ringRadius(a, RING_REACH[k], RING_LIFE[k]);
      }
    }
    return front;
  }

  /**
   * Ground height near a disc point (stored samples, no new terrain query).
   * @param {number} bearing radians @param {number} r metres
   */
  function heightNear(bearing, r) {
    let a = bearing / (Math.PI * 2);
    a -= Math.floor(a);
    const j = Math.round(a * spokes) % spokes;
    let i = 0;
    let best = Infinity;
    for (let c = 0; c < circles; c++) {
      const d = Math.abs(discCircle(c, circles) - r);
      if (d < best) {
        best = d;
        i = c;
      }
    }
    const v = i * spokes + j;
    return v < sampled ? heights[v] : centre.y;
  }

  /** Surface factor near a disc point. */
  function surfaceNear(bearing, r) {
    let a = bearing / (Math.PI * 2);
    a -= Math.floor(a);
    const j = Math.round(a * spokes) % spokes;
    const i = Math.min(circles - 1, Math.round(Math.pow(Math.min(1, r / DISC_RADIUS), 1 / 1.3) * (circles - 1)));
    const v = i * spokes + j;
    return v < sampled ? kAttr[v] : 0;
  }

  const offQuality = ctx.events?.on?.('quality:change', () => {
    const cx = centre.x;
    const cz = centre.z;
    build();
    begin(cx, cz);
  });

  return {
    begin,
    trigger,
    freeze,
    centre,
    newestFront,
    heightNear,
    surfaceNear,
    /** Any ring alive (the system stays awake while one is). */
    get alive() {
      return slots[0].alive || slots[1].alive || slots[2].alive;
    },
    /** True while the ground is still being sampled for this call. */
    get sampling() {
      return sampled < count;
    },
    /** @param {number} dt */
    update(dt) {
      clock += dt;
      if (sampled < count) sampleSome(SAMPLES_PER_FRAME);
      let any = false;
      for (let k = 0; k < 3; k++) {
        const s = slots[k];
        if (s.frozen >= 0) s.birth = clock - s.frozen;
        if (s.alive && clock - s.birth > RING_LIFE[s.n]) s.alive = false;
        const u = uniforms.uRing.value[k];
        if (s.alive) {
          any = true;
          u.set(s.birth, RING_REACH[s.n], RING_STRENGTH[s.n], tierOf() === 'low' ? 1 : RING_RIPPLES[s.n]);
          uniforms.uLife.value[k] = RING_LIFE[s.n];
        } else u.z = 0;
      }
      mesh.visible = any;
      if (!any) return;
      uniforms.uTime.value = clock;
      const sd = world.sunDir;
      const l = Math.hypot(sd.x, sd.z) || 1;
      uniforms.uSunXZ.value.set(sd.x / l, sd.z / l);
      uniforms.uLowSun.value = 1 - 0.7 * Math.max(0, sd.y);
    },
    dispose() {
      offQuality?.();
      scene.remove(mesh);
      geometry.dispose();
      material.dispose();
    },
  };
}
