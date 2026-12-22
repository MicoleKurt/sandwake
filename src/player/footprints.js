/**
 * Footprints on sand (PLAN 3.3, WP2 spec 2.2): system `footprints`.
 *
 * Each print is one instanced quad laid on the ground and tilted to the terrain normal.
 * Its fragment reads a baked sole mask (a depression with a raised rim, as a normal map
 * plus depth) and outputs a *multiplier* on the already lit and fogged sand: the rim wall
 * facing the sun gets brighter, the far wall and the floor darker. Blending is
 * `dst * src`, so prints need no lighting or fog code of their own and work on any
 * terrain shader. Prints fade between 40 and 60 s; wind and storms fill them faster.
 *
 * Print positions come from the Caller's real foot plants (`ctx.systems.player.rider.plants`)
 * so prints sit exactly under the boots; without that, `player:step` places alternating
 * prints beside the player.
 * @module player/footprints
 */
import * as THREE from 'three';

const CONV = {
  /** Quad size, metres (across x along): the print and its rim fade out well inside it. */
  width: 0.3,
  length: 0.5,
  /** Height above the analytic ground, metres; polygon offset does the rest. */
  lift: 0.035,
  /** Lateral offset of the fallback prints from the player's path, metres. */
  sideOffset: 0.1,
  /** Distance fade, metres. */
  fadeNear: 60,
  fadeFar: 90,
};

/** Seconds of (wind-adjusted) age at which prints start and finish fading. */
export const PRINT_FADE_START = 40;
export const PRINT_FADE_END = 60;

/** Pool size per quality preset (WP2 spec 12). */
export const FOOTPRINT_POOL = { low: 120, medium: 256, high: 256, ultra: 320 };
const MAX_POOL = 320;

/**
 * Print visibility for an age in seconds: 1 until 40 s, 0 from 60 s, smooth between.
 * @param {number} age
 */
export function printFade(age) {
  const t = Math.min(1, Math.max(0, (age - PRINT_FADE_START) / (PRINT_FADE_END - PRINT_FADE_START)));
  return 1 - t * t * (3 - 2 * t);
}

/**
 * Print depth for a ground surface: full on sand, faint on salt, none on rock or water.
 * @param {string} surface
 */
export function printStrength(surface) {
  if (surface === 'sand') return 1;
  if (surface === 'salt') return 0.3;
  return 0;
}

/**
 * How fast prints age relative to real time: wind and storms fill them in.
 * @param {number} storm 0..1
 * @param {number} windStrength 0..1
 */
export function printAgeRate(storm, windStrength) {
  return 1 + 5 * storm + (windStrength > 0.7 ? 1 : 0);
}

/**
 * Fixed-size ring of print slots. `push()` returns the slot to write; when full it
 * overwrites the oldest. Pure.
 * @param {number} capacity
 */
export function createPrintRing(capacity) {
  return {
    capacity,
    /** Next slot to write. */
    head: 0,
    /** Live prints (<= capacity). */
    count: 0,
    /** @returns {number} slot index */
    push() {
      const slot = this.head;
      this.head = (this.head + 1) % this.capacity;
      this.count = Math.min(this.capacity, this.count + 1);
      return slot;
    },
    /** Slots of the live prints, oldest first. */
    slots() {
      const out = [];
      for (let i = this.count; i > 0; i--) out.push((((this.head - i) % this.capacity) + this.capacity) % this.capacity);
      return out;
    },
    /**
     * Change the capacity (quality switch). Keeps the newest prints that still fit, moved to
     * slots 0..k-1 oldest first; returns the moves as [from, to] pairs (oldest first) so the
     * caller can move its instance data the same way.
     * @returns {Array<[number, number]>}
     */
    resize(capacity) {
      if (capacity === this.capacity) return [];
      const live = this.slots();
      const keep = live.slice(Math.max(0, live.length - capacity));
      const moves = keep.map((from, to) => [from, to]);
      this.capacity = capacity;
      this.count = keep.length;
      this.head = keep.length % capacity;
      return moves;
    },
  };
}

/**
 * Bake the sole mask: RG = tangent-space normal (x right, y toward heel), B = how far inside
 * the sole (0..1), A = height, encoded (h + 0.03) / 0.045. Canvas row 0 is the toe.
 */
function bakeMask() {
  // Two variants side by side (jog, sprint), each WV texels across the quad's width.
  const WV = 64;
  const W = WV * 2;
  const H = 128;
  const mw = CONV.width / WV;
  const mh = CONV.length / H;
  const height = new Float32Array(W * H);
  const inside = new Float32Array(W * H);
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const x = ((i % WV) + 0.5) * mw - CONV.width / 2;
      const y = (j + 0.5) * mh;
      const p = printHeight(x, y, i >= WV);
      height[j * W + i] = p.h;
      inside[j * W + i] = p.inside;
    }
  }
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d');
  const img = g.createImageData(W, H);
  const at = (i, j) => height[Math.min(H - 1, Math.max(0, j)) * W + Math.min(W - 1, Math.max(0, i))];
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const dx = (at(i + 1, j) - at(i - 1, j)) / (2 * mw);
      const dy = (at(i, j + 1) - at(i, j - 1)) / (2 * mh);
      let nx = -dx;
      let ny = -dy;
      let nz = 1;
      const l = Math.hypot(nx, ny, nz);
      nx /= l;
      ny /= l;
      nz /= l;
      const o = (j * W + i) * 4;
      img.data[o] = Math.round((nx * 0.5 + 0.5) * 255);
      img.data[o + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      img.data[o + 2] = Math.round(inside[j * W + i] * 255);
      img.data[o + 3] = Math.round(Math.min(1, Math.max(0, (height[j * W + i] + 0.03) / 0.045)) * 255);
    }
  }
  // Canvas alpha would be premultiplied on upload: write the pixels as raw data instead.
  const tex = new THREE.DataTexture(new Uint8Array(img.data.buffer.slice(0)), W, H);
  tex.flipY = false;
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Height of the sand (metres) in a print at (x across, y from the toe end of the quad): one
 * boot-shaped bowl about 30 by 11.5 cm with a slight waist, walls slumped over 3 to 4 cm, a
 * rim about 5 mm high (higher at the sides), a spill ridge beyond the toe, no tread. A jog
 * print has the deeper bowl at the heel; a sprint print a deeper toe pit and a higher ridge.
 * Flat (0) toward the quad's border. Pure.
 * @param {number} x @param {number} y @param {boolean} sprint
 * @returns {{ h: number, inside: number }}
 */
export function printHeight(x, y, sprint) {
  const yc = 0.24;
  const ry = 0.15;
  const waist = 1 - 0.1 * Math.exp(-(((y - yc - 0.02) / 0.045) ** 2));
  const rx = 0.0575 * waist * (1 - 0.12 * smooth(yc, yc + ry, y));
  const rho = Math.hypot(x / rx, (y - yc) / ry);
  const d = (rho - 1) * rx;
  const inside = smooth(0.006, -0.03, d);
  const depth = sprint ? 0.013 + 0.022 * smooth(yc + 0.02, yc - 0.12, y) : 0.017 + 0.008 * smooth(yc - 0.02, yc + 0.12, y);
  const side = Math.min(1, Math.abs(x) / rx);
  const rim = (0.6 + 0.4 * side) * Math.exp(-(((d - 0.02) / 0.018) ** 2)) * smooth(-0.004, 0.008, d);
  const ridgeY = yc - ry - 0.025;
  const ridge = Math.exp(-(((y - ridgeY) / 0.018) ** 2)) * Math.exp(-((x / 0.05) ** 2));
  const h = -depth * inside + 0.005 * rim + (sprint ? 0.01 : 0.007) * ridge;
  return { h, inside };
}

function smooth(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

const VERT = /* glsl */ `
attribute vec4 iA;   // x, y, z, yaw
attribute vec4 iB;   // birth clock, side (+1 right, -1 left), strength, length scale
attribute vec3 iN;   // ground normal x, z; sprint 1, plain 0, or minus the drag of a brushed step
uniform float uClock;
uniform vec2 uSize;
uniform vec2 uDistFade;
varying vec2 vUv;
varying vec2 vLocal;
varying vec3 vN;
varying vec3 vT;
varying vec3 vF;
varying float vAmount;
varying float vSide;
varying float vSprint;
varying vec3 vWorld;
varying float vAge;
void main() {
	vec3 n = vec3( iN.x, sqrt( max( 0.0, 1.0 - iN.x * iN.x - iN.y * iN.y ) ), iN.y );
	vec3 fw = vec3( -sin( iA.w ), 0.0, -cos( iA.w ) );
	vec3 t = normalize( cross( fw, n ) );
	fw = cross( n, t );
	float age = uClock - iB.x;
	float fade = 1.0 - smoothstep( ${PRINT_FADE_START.toFixed(1)}, ${PRINT_FADE_END.toFixed(1)}, age );
	fade *= 1.0 - smoothstep( uDistFade.x, uDistFade.y, distance( cameraPosition, iA.xyz ) );
	vAmount = fade * iB.z;
	// The quad reaches back past the heel (slope slip, sprint scuff); the mask keeps its size.
	// (A brushed step's quad is longer: the drag mark runs on behind the print.)
	float back = ( 0.5 - position.z ) * iB.w;
	vec3 p = iA.xyz + t * ( position.x * uSize.x ) + fw * ( uSize.y * ( 0.5 - back ) ) + n * ${CONV.lift.toFixed(3)};
	vWorld = p;
	vAge = age;
	// Born when the boot has left (stamp time plus the stance), faded in over 0.08 s.
	vAmount *= smoothstep( 0.0, 0.08, age );
	vUv = vec2( iB.y > 0.0 ? uv.x : 1.0 - uv.x, back );
	vLocal = vec2( position.x * uSize.x * iB.y, back * uSize.y );
	vN = n;
	vT = t;
	vF = fw;
	vSide = iB.y;
	vSprint = iN.z;
	gl_Position = vAmount > 0.002 ? projectionMatrix * viewMatrix * vec4( p, 1.0 ) : vec4( 2.0, 2.0, 2.0, 1.0 );
}
`;

const FRAG = /* glsl */ `
uniform sampler2D uMask;
uniform vec3 uSunDir;
uniform float uSunK;
uniform float uAmb;
uniform vec2 uSize;
varying vec2 vUv;
varying vec2 vLocal;
varying vec3 vN;
varying vec3 vT;
varying vec3 vF;
varying float vAmount;
varying float vSide;
varying float vSprint;
varying vec3 vWorld;
varying float vAge;
// The mask atlas holds the jog print in its left half and the sprint print in its right.
vec2 cAtlas( vec2 uv ) { return vec2( clamp( uv.x, 0.0, 1.0 ) * 0.5 + 0.5 * step( 0.5, vSprint ), clamp( uv.y, 0.0, 1.0 ) ); }
float hAt( vec2 uv ) { return texture2D( uMask, cAtlas( uv ) ).a * 0.045 - 0.03; }
float fHash( vec2 p ) { p = fract( p * vec2( 123.34, 456.21 ) ); p += dot( p, p + 45.32 ); return fract( p.x * p.y ); }
float fNoise( vec2 p ) {
	vec2 i = floor( p ); vec2 f = fract( p ); vec2 u = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( fHash( i ), fHash( i + vec2( 1.0, 0.0 ) ), u.x ), mix( fHash( i + vec2( 0.0, 1.0 ) ), fHash( i + vec2( 1.0, 1.0 ) ), u.x ), u.y );
}
// Sand kicked out behind the heel on a sprint push-off: a ragged low mound, metres.
float scuff( vec2 q ) {
	float e = smoothstep( 0.24, 0.3, q.y ) * ( 1.0 - smoothstep( 0.36, 0.46, q.y ) ) * ( 1.0 - smoothstep( 0.03, 0.08, abs( q.x ) ) );
	return e * ( 0.004 + 0.006 * fNoise( q * vec2( 90.0, 60.0 ) ) );
}
void main() {
	// The quad floats ${CONV.lift.toFixed(3)} m above the ground: read the print where the
	// view ray meets the ground, so it lies in the sand from every camera height.
	vec3 V = normalize( cameraPosition - vWorld );
	vec3 dG = - V * ( ${CONV.lift.toFixed(3)} / max( dot( V, vN ), 0.08 ) );
	vec2 uv = vUv + vec2( dot( dG, vT ) / uSize.x * vSide, - dot( dG, vF ) / uSize.y );
	// No edge, ever: everything fades to nothing well inside the quad.
	vec2 e = min( uv, 1.0 - uv );
	float win = smoothstep( 0.0, 0.12, e.x ) * smoothstep( 0.0, 0.12, e.y );
	// Drag mark of a brushed step: a shallow, wandering groove from the heel back.
	float drag = clamp( - vSprint, 0.0, 1.0 );
	float groove = 1.0;
	if ( drag > 0.0 ) {
		float along = smoothstep( 0.7, 0.9, uv.y ) * ( 1.0 - smoothstep( 1.25, 1.85, uv.y ) );
		float gx = ( vLocal.x + 0.012 * ( fNoise( vec2( uv.y * 5.0, vWorld.x ) ) - 0.5 ) ) / 0.028;
		float dip = exp( - gx * gx );
		float tilt = gx * dip * dot( uSunDir, vT ) * vSide;
		groove = 1.0 - drag * along * uSunK * ( 0.14 * dip + 0.5 * tilt ) * ( 0.7 + 0.6 * fNoise( vWorld.xz * 60.0 ) );
	}
	if ( win <= 0.0 && drag <= 0.0 ) discard;
	vec4 m = texture2D( uMask, cAtlas( uv ) );
	// Prints slump as they age.
	float shallow = clamp( 1.0 - vAge / 60.0, 0.0, 1.0 );
	vec3 tn = vec3( ( m.r * 2.0 - 1.0 ) * shallow, ( m.g * 2.0 - 1.0 ) * shallow, 0.0 );
	tn.x *= vSide;
	float h0 = m.a * 0.045 - 0.03;
	tn.z = sqrt( max( 0.05, 1.0 - dot( tn.xy, tn.xy ) ) );
	tn = normalize( tn );
	vec3 nW = normalize( vT * tn.x - vF * tn.y + vN * tn.z );
	float ndl = max( dot( nW, uSunDir ), 0.0 );
	float ndlFlat = max( dot( vN, uSunDir ), 0.02 );
	// Self-shadow: march toward the sun through the height field (low sun only).
	vec3 ls = vec3( dot( uSunDir, vT ) * vSide, - dot( uSunDir, vF ), dot( uSunDir, vN ) );
	float lxy = max( length( ls.xy ), 1e-3 );
	vec2 dir = ls.xy / lxy;
	float tanE = ls.z / lxy;
	float lit = 1.0;
	for ( int k = 1; k <= 4; k ++ ) {
		float d = 0.007 * float( k ) * float( k ) * 0.6 + 0.004;
		vec2 o = vec2( dir.x / uSize.x, dir.y / uSize.y ) * d;
		float rise = hAt( uv + o ) - h0;
		lit = min( lit, 1.0 - smoothstep( 0.0, 0.004, rise - tanE * d ) );
	}
	// Multiplier on the lit sand: sky light stays, sunlight follows the slope and the shadow.
	float direct = ndl * lit / ndlFlat;
	float k = mix( 1.0, uAmb + ( 1.0 - uAmb ) * direct, uSunK );
	// Compacted, slightly damp floor reads darker; the rim's fresh grains a touch brighter.
	k *= 1.0 - 0.3 * m.b;
	k = mix( 1.0, clamp( k, 0.3, 1.7 ), vAmount * win ) * mix( 1.0, clamp( groove, 0.6, 1.3 ), vAmount );
	gl_FragColor = vec4( vec3( k ), 1.0 );
}
`;

/**
 * @param {import('../main.js').Ctx} ctx
 */
export function createFootprintSystem(ctx) {
  const { scene, world, events } = ctx;
  const quality = () => ctx.quality?.preset ?? ctx.quality?.level ?? 'medium';
  const ring = createPrintRing(FOOTPRINT_POOL[quality()] ?? FOOTPRINT_POOL.medium);

  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-0.5, 0, 0.5, 0.5, 0, 0.5, 0.5, 0, -0.5, -0.5, 0, -0.5]), 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const iA = new THREE.InstancedBufferAttribute(new Float32Array(MAX_POOL * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const iB = new THREE.InstancedBufferAttribute(new Float32Array(MAX_POOL * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const iN = new THREE.InstancedBufferAttribute(new Float32Array(MAX_POOL * 3), 3).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('iA', iA);
  geometry.setAttribute('iB', iB);
  geometry.setAttribute('iN', iN);
  geometry.instanceCount = 0;

  const mask = bakeMask();
  const material = new THREE.ShaderMaterial({
    name: 'sandwake-footprints',
    uniforms: {
      uMask: { value: mask },
      uClock: { value: 0 },
      uSize: { value: new THREE.Vector2(CONV.width, CONV.length) },
      uDistFade: { value: new THREE.Vector2(CONV.fadeNear, CONV.fadeFar) },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uSunK: { value: 1 },
      uAmb: { value: 0.4 },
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
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  mesh.name = 'footprints';
  scene.add(mesh);

  const n = new THREE.Vector3();
  let clock = 0;
  /** Real seconds, the last plant time and the age rate (for the print's birth delay). */
  let realT = 0;
  let lastPlantT = -1;
  let ageRate = 1;
  let lastPlant = -1;
  let fallbackSide = 1;

  /**
   * Stamp one print.
   * @param {number} x @param {number} z @param {number} yaw facing (0 = -z)
   * @param {number} side +1 right foot, -1 left foot
   * @param {boolean} sprint
   * @param {number} [weight] how hard the foot came down, 0..1
   * @param {number} [drag] a brushed step's drag mark behind the print, 0..1
   */
  function stamp(x, z, yaw, side, sprint, weight = 1, drag = 0) {
    // The court of a tower is rock with blown sand on it: where the sand lies it takes a print.
    const strength = printStrength(ctx.systems?.beacons?.sandCovers?.(x, z) ? 'sand' : world.surfaceAt(x, z));
    if (strength <= 0) return false;
    world.normalAt(x, z, n);
    const slope = Math.min(1, Math.sqrt(Math.max(0, 1 - n.y * n.y)) / Math.max(0.2, n.y));
    const s = ring.push();
    iA.array[s * 4] = x;
    iA.array[s * 4 + 1] = Math.max(world.heightAt(x, z), ctx.systems?.scatter?.groundAt?.(x, z) ?? -Infinity);
    iA.array[s * 4 + 2] = z;
    iA.array[s * 4 + 3] = yaw;
    // Born after the boot leaves: 0.72 of the interval between plants, 0.1 to 0.5 s.
    const stanceT = lastPlantT < 0 ? 0.25 : Math.min(0.5, Math.max(0.1, 0.72 * (realT - lastPlantT)));
    lastPlantT = realT;
    iB.array[s * 4] = clock + stanceT * ageRate;
    iB.array[s * 4 + 1] = side;
    iB.array[s * 4 + 2] = strength * (sprint ? 1.3 : 0.7 + 0.3 * weight);
    // The quad keeps its size (no stretching over a clamped row) but for a drag mark on fairly level sand.
    const mark = !sprint && drag > 0.3 && slope < 0.35 ? drag : 0;
    iB.array[s * 4 + 3] = mark > 0 ? 1.9 : 1;
    iN.array[s * 3] = n.x;
    iN.array[s * 3 + 1] = n.z;
    iN.array[s * 3 + 2] = sprint ? 1 : -mark;
    iA.needsUpdate = true;
    iB.needsUpdate = true;
    iN.needsUpdate = true;
    geometry.instanceCount = ring.count;
    return true;
  }

  /** The Caller's own plant log, when the rider provides it. */
  const plantsOf = () => ctx.systems.player?.rider?.plants ?? null;

  const offStep = events.on('player:step', (e) => {
    if (plantsOf() || ctx.state.mode !== 'foot') return;
    const p = ctx.state.player;
    const yaw = p.yaw;
    fallbackSide = -fallbackSide;
    const rx = Math.cos(yaw) * CONV.sideOffset * fallbackSide;
    const rz = -Math.sin(yaw) * CONV.sideOffset * fallbackSide;
    stamp(p.position.x + rx, p.position.z + rz, yaw, fallbackSide, !!e?.sprint);
  });

  const offQuality = events.on('quality:change', () => {
    const moves = ring.resize(FOOTPRINT_POOL[quality()] ?? FOOTPRINT_POOL.medium);
    // Moves go oldest first to lower slots; copy through a snapshot so none is overwritten.
    if (moves.length) {
      const a = iA.array.slice();
      const b = iB.array.slice();
      const c = iN.array.slice();
      for (const [from, to] of moves) {
        iA.array.set(a.subarray(from * 4, from * 4 + 4), to * 4);
        iB.array.set(b.subarray(from * 4, from * 4 + 4), to * 4);
        iN.array.set(c.subarray(from * 3, from * 3 + 3), to * 3);
      }
      iA.needsUpdate = true;
      iB.needsUpdate = true;
      iN.needsUpdate = true;
    }
    geometry.instanceCount = ring.count;
  });

  return {
    stamp,
    /** Live print count. */
    get count() {
      return ring.count;
    },
    /** @param {number} dt */
    update(dt) {
      if (ctx.state.mode !== 'paused' && ctx.state.mode !== 'map') {
        ageRate = printAgeRate(world.storm ?? 0, world.wind?.strength ?? 0);
        clock += dt * ageRate;
        realT += dt;
      }
      const plants = plantsOf();
      if (plants && plants.count !== lastPlant) {
        // Every plant since the last update (a frame hitch can bring more than one).
        if (lastPlant >= 0 && ctx.state.mode === 'foot') {
          const log = plants.log;
          const first = log ? Math.max(lastPlant + 1, plants.count - log.length + 1) : plants.count;
          for (let c = first; c <= plants.count; c++) {
            const e = log ? log[c % log.length] : plants;
            stamp(e.x, e.z, e.yaw, e.side, e.sprint, e.weight, e.drag);
          }
        }
        lastPlant = plants.count;
      }
      material.uniforms.uClock.value = clock;
      material.uniforms.uSunDir.value.copy(world.sunDir);
      material.uniforms.uSunK.value = Math.min(1, Math.max(0, (world.sunDir.y + 0.02) / 0.12));
      // Share of the sand's light that is sky light (stays in the print's shadowed parts).
      const hemi = ctx.systems?.world?.sky?.hemi;
      if (hemi) {
        const amb = hemi.intensity * (0.6 * hemi.color.g + 0.4 * hemi.groundColor.g);
        const sun = world.sunColor.g * Math.max(0.02, world.sunDir.y);
        material.uniforms.uAmb.value = Math.min(0.9, Math.max(0.15, amb / (amb + sun)));
      }
      mesh.visible = ring.count > 0;
    },
    dispose() {
      offStep();
      offQuality();
      scene.remove(mesh);
      geometry.dispose();
      material.dispose();
      mask.dispose();
    },
  };
}
