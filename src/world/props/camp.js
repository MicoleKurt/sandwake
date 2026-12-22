/**
 * First Camp props, realism pass (docs/specs/scenery-realism.md P5). Same return shape and
 * the same positions as `buildCampDressing()` in scatter.js (which stays in place), so the
 * play track's keep-outs hold:
 *  - shade cloth: 48 x 36 grid (Low 22 x 16) with tension folds from each tie point, a
 *    sagging belly, a rolled hem, two sewn panels with a stitched seam, a patch of another
 *    tone, dirt and sun fade toward the hem and along the folds, a few small tears near one
 *    corner; back-lit glow and wind sway kept;
 *  - ropes 12 mm with a twist, knots at both ends, a wooden toggle at each pole top; poles
 *    with bark strips and a worn top; guy ropes wound round anchor cairns (v2-props C1.3);
 *  - fire: 12 stones of three shapes and mixed sizes, soot-darkened; three charred logs with
 *    cracked charcoal; a wide ash bed with a pale centre; embers that breathe at night (and on
 *    High and Ultra one small point light, 5 m, no shadow);
 *  - vessels and kit: three different jars (one with a cloth lid and cord, one cracked), a
 *    water skin hung on a pole, two sacks, a woven mat under the cloth, a bedroll, a staff, a
 *    coil of rope, a small cairn of flat stones, and lag stones on the trodden ground.
 * All shapes are original and built in code.
 * @module world/props/camp
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32 } from '../../core/rng.js';
import { FIRST_CAMP } from '../heightfield.js';
import { PALETTE, useRockShadows, createRockMaterial } from '../rockMaterial.js';

const TAU = Math.PI * 2;
const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (e0, e1, v) => {
  const t = clamp01((v - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

// ---------------------------------------------------------------------------------------
// Cloth shader (weave, seam, patch, dirt, tears, back-light glow, sway)

const CLOTH_VERT_PARS = /* glsl */ `
uniform float uClothTime;
uniform float uClothWind;
attribute float aFlap;
attribute float aFold;
varying vec2 vClothUv;
varying float vFold;
`;
const CLOTH_VERT = /* glsl */ `
float clWave = sin( uClothTime * 2.6 + position.x * 2.1 + position.z * 1.3 ) * 0.6 + sin( uClothTime * 4.3 + position.x * 3.7 ) * 0.4;
transformed.y += aFlap * clWave * ( 0.02 + 0.05 * uClothWind );
vClothUv = uv;
vFold = aFold;
`;
const CLOTH_FRAG_PARS = /* glsl */ `
uniform vec3 uClothSun;
uniform vec3 uClothSunColor;
uniform vec4 uClothSize;   // x width (m), y depth (m), z seam u (m)
varying vec2 vClothUv;
varying float vFold;
float clHash( vec2 p ) { return fract( sin( dot( p, vec2( 41.3, 289.1 ) ) ) * 15731.7 ); }
float clNoise( vec2 p ) {
	vec2 i = floor( p ), f = fract( p );
	vec2 u = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( clHash( i ), clHash( i + vec2( 1.0, 0.0 ) ), u.x ), mix( clHash( i + vec2( 0.0, 1.0 ) ), clHash( i + 1.0 ), u.x ), u.y );
}
`;
// uv is in metres over the cloth (x along the front edge, y from the back to the front).
const CLOTH_FRAG_MAP = /* glsl */ `
#include <map_fragment>
vec2 clUv = vClothUv;
// Small tears near the back right corner (slits and a frayed notch).
vec2 clT0 = clUv - vec2( uClothSize.x - 0.35, 0.28 );
float clTear = max( abs( clT0.x * 0.9 + clT0.y * 0.45 ) - 0.006, abs( clT0.y * 0.9 - clT0.x * 0.45 ) - 0.09 );
vec2 clT1 = clUv - vec2( uClothSize.x - 0.18, 0.55 );
clTear = min( clTear, max( abs( clT1.x * 0.3 - clT1.y ) - 0.004 - 0.004 * clNoise( clUv * 300.0 ), abs( clT1.x ) - 0.07 ) );
if ( clTear < 0.0 ) discard;
// Plain weave, ~4 mm threads, faded before it aliases.
vec2 clT = clUv * 240.0;
float clFw = clamp( 1.0 - max( fwidth( clT.x ), fwidth( clT.y ) ) * 0.7, 0.0, 1.0 );
float clWx = sin( clT.x * 6.2832 );
float clWy = sin( clT.y * 6.2832 );
float clCheck = step( 0.0, sin( floor( clT.x ) * 3.1416 + floor( clT.y ) * 3.1416 + 1.57 ) );
float clSlub = clHash( floor( vec2( clT.x * 0.08, clT.y ) ) ) * 0.5 + clHash( floor( vec2( clT.x, clT.y * 0.08 ) ) ) * 0.5;
diffuseColor.rgb *= 1.0 + clFw * ( 0.06 * ( clCheck - 0.5 ) + 0.1 * ( clSlub - 0.5 ) );
// Two panels of slightly different cloth, sewn along a seam.
float clPanel = step( uClothSize.z, clUv.x );
diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 0.95, 0.93, 0.9 ), clPanel );
float clSeamD = abs( clUv.x - uClothSize.z );
float clSeam = 1.0 - smoothstep( 0.002, 0.0045, clSeamD );
float clStitch = step( 0.5, fract( clUv.y / 0.009 ) ) * ( 1.0 - smoothstep( 0.006, 0.008, abs( clSeamD - 0.007 ) ) );
// v2-props C1.2: three patches of different cloth where cloth wears (a ridge end, a corner,
// mid-panel), turned and skewed, their sides uneven, each its own tone and weave
// direction, stitched with uneven stitches (was one centred rectangle).
float clPatchSt = 0.0;
for ( int k = 0; k < 3; k++ ) {
	float fk = float( k );
	vec2 cc = k == 0 ? vec2( 0.1, 0.86 ) : ( k == 1 ? vec2( 0.9, 0.16 ) : vec2( 0.62, 0.44 ) );
	vec2 hs = k == 0 ? vec2( 0.2, 0.15 ) : ( k == 1 ? vec2( 0.15, 0.23 ) : vec2( 0.27, 0.18 ) );
	float rot = k == 0 ? 0.22 : ( k == 1 ? -0.38 : 0.52 );
	vec2 q = clUv - cc * uClothSize.xy;
	q = mat2( cos( rot ), -sin( rot ), sin( rot ), cos( rot ) ) * q;
	q.x += ( k == 1 ? -0.3 : 0.22 ) * q.y;
	vec2 hv = hs * ( 1.0 + 0.16 * vec2( sin( q.y * 9.0 + fk ), sin( q.x * 7.0 - fk * 2.0 ) ) );
	vec2 pc = q / hv;
	float pd = max( abs( pc.x ), abs( pc.y ) ) + 0.03 * ( clNoise( clUv * 40.0 + fk * 7.0 ) - 0.5 );
	float inP = 1.0 - smoothstep( 0.98, 1.0, pd );
	vec3 tone = k == 0 ? vec3( 0.84, 0.78, 0.68 ) : ( k == 1 ? vec3( 0.74, 0.72, 0.68 ) : vec3( 0.96, 0.87, 0.7 ) );
	vec2 qw = q * 240.0;
	float wv = 1.0 + clFw * 0.08 * ( step( 0.0, sin( floor( qw.x ) * 3.1416 + floor( qw.y ) * 3.1416 + 1.57 ) ) - 0.5 );
	diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * tone * wv * ( 0.94 + 0.1 * clNoise( q.yx * 31.0 ) ), inP );
	float st = step( 0.5, fract( ( q.x + q.y ) / 0.011 + 0.35 * clNoise( q * 60.0 ) ) ) * ( 1.0 - smoothstep( 0.02, 0.035, abs( pd - 0.94 ) * 0.34 ) );
	clPatchSt = max( clPatchSt, st );
}
diffuseColor.rgb *= 1.0 - 0.25 * clStitch * clFw - 0.2 * clSeam - 0.3 * clPatchSt * clFw;
// Dust and sun fade toward the hem; grime collects along the folds.
float clEdge = min( min( clUv.x, clUv.y ), min( uClothSize.x - clUv.x, uClothSize.y - clUv.y ) );
float clDirtN = clNoise( clUv * 5.0 ) * 0.6 + clNoise( clUv * 17.0 ) * 0.4;
float clDirt = smoothstep( 0.45, 0.0, clEdge ) * ( 0.5 + 0.5 * clDirtN ) * 0.7 + 0.25 * smoothstep( 0.3, 0.9, vFold ) * clDirtN;
diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.78, 0.68, 0.55 ), clamp( clDirt, 0.0, 0.85 ) );
diffuseColor.rgb *= 0.94 + 0.08 * clNoise( clUv * 2.3 + 4.0 );
`;
const CLOTH_FRAG_NORMAL = /* glsl */ `
#include <normal_fragment_maps>
normal = normalize( normal + clFw * 0.12 * ( vec3( clWx, 0.0, 0.0 ) * ( 1.0 - clCheck ) + vec3( 0.0, clWy, 0.0 ) * clCheck ) );
`;
const CLOTH_FRAG_EMISSIVE = /* glsl */ `
#include <emissivemap_fragment>
vec3 clNw = normalize( ( vec4( normal, 0.0 ) * viewMatrix ).xyz );
float clBack = max( 0.0, -dot( clNw, uClothSun ) );
totalEmissiveRadiance += diffuseColor.rgb * uClothSunColor * clBack * 0.22;
`;

// ---------------------------------------------------------------------------------------
// Ember / charcoal shader (shares the cloth's time uniform; night factor per frame)

const EMBER_PARS = /* glsl */ `
uniform float uClothTime;
uniform float uEmberNight;
varying vec3 vEmP;
float emHash( vec3 p ) { return fract( sin( dot( p, vec3( 17.1, 113.7, 59.3 ) ) ) * 43758.5453 ); }
`;
const EMBER_EMISSIVE = /* glsl */ `
#include <emissivemap_fragment>
// Cracked charcoal: blocky cells with glowing seams; the glow breathes at 0.3 Hz.
vec3 emQ = vEmP * 38.0;
vec3 emF = fract( emQ );
float emSeam = 1.0 - smoothstep( 0.0, 0.12, min( min( min( emF.x, 1.0 - emF.x ), min( emF.y, 1.0 - emF.y ) ), min( emF.z, 1.0 - emF.z ) ) );
float emCell = emHash( floor( emQ ) );
float emBreath = 0.8 + 0.2 * sin( uClothTime * 1.885 + emCell * 6.0 );
float emHot = emSeam * smoothstep( 0.45, 0.8, emCell ) + 0.25 * smoothstep( 0.85, 0.97, emCell );
totalEmissiveRadiance += vec3( 1.0, 0.36, 0.08 ) * emHot * emBreath * uEmberNight * 2.4;
`;

// ---------------------------------------------------------------------------------------
// Geometry helpers

function colorize(g, fn) {
  const p = g.attributes.position;
  const col = new Float32Array(p.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    fn(p.getX(i), p.getY(i), p.getZ(i), c, i);
    col[i * 3] = c.r;
    col[i * 3 + 1] = c.g;
    col[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

/** Strip a geometry to position / normal / color, non-indexed (for merging). */
function plain(g) {
  const n = g.index ? g.toNonIndexed() : g;
  for (const k of Object.keys(n.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'color') n.deleteAttribute(k);
  if (!n.attributes.color) colorize(n, (x, y, z, c) => c.setRGB(1, 1, 1));
  return n;
}

/** Lathe vessel from a profile [[r, y], ...] (unit), clay colour with fire blush. */
function vessel(profile, h, r, seed, base, opts = {}) {
  const pts = profile.map(([a, b]) => new THREE.Vector2(a * r, b * h));
  const g = new THREE.LatheGeometry(pts, 30);
  const p = g.attributes.position;
  const rand = mulberry32(seed);
  const ph = rand() * TAU;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    const a = Math.atan2(z, x);
    const k = 1 + 0.03 * Math.sin(a * 3 + ph) + 0.012 * Math.sin(y * 45 + a * 2) + 0.01 * Math.sin(a * 11 + y * 9);
    p.setXYZ(i, x * k, y, z * k);
  }
  const baseC = new THREE.Color(base);
  colorize(g, (x, y, z, c) => {
    const a = Math.atan2(z, x);
    const hn = y / h;
    const n = 0.88 + 0.24 * (0.5 + 0.5 * Math.sin(a * 7 + y * 31 + ph) * Math.sin(a * 3 - y * 17));
    let dark = 1 - 0.35 * smoothstep(0.3, 0, hn) - 0.25 * smoothstep(0.88, 1, hn);
    // Fire blush on one side.
    dark *= 1 - 0.3 * smoothstep(0.4, 1, Math.cos(a - ph)) * smoothstep(0.7, 0.1, hn);
    // Dust in the lower third.
    c.copy(baseC).multiplyScalar(n * dark);
    c.lerp(new THREE.Color(0xb59a76), 0.25 * smoothstep(0.35, 0, hn));
    // v2-props C1.5: a darker slip band on the shoulder, throwing ridges, pale clay where
    // the rim is chipped, dust settled on the shoulder.
    // (strong enough to read from 6 m: a dark red-brown slip band with a pale line above)
    // (v2-props review 2: a third of the height, 0.42-0.76, and stronger, with pale lines at both
    // edges: the narrower band did not read at 6 m)
    const band = smoothstep(0.41, 0.44, hn) * smoothstep(0.77, 0.74, hn);
    c.lerp(new THREE.Color(0x3f1c12), 0.82 * band);
    if ((hn > 0.765 && hn < 0.805) || (hn > 0.385 && hn < 0.415)) c.lerp(new THREE.Color(0xd9bb94), 0.6);
    // v2-props review 2: the jar that stands nearest the fire is smoked dark round its base.
    if (opts.sootBase) c.lerp(new THREE.Color(0x1d1510), 0.75 * smoothstep(0.38, 0.05, hn) * (0.75 + 0.25 * Math.cos(a - ph)));
    if (opts.soot) c.lerp(new THREE.Color(0x0b0907), 0.9 * smoothstep(0.75, 0.15, hn) * (0.8 + 0.2 * Math.sin(a * 5 + y * 60)));
    c.multiplyScalar(0.96 + 0.06 * Math.sin(y * 140 + a * 0.5));
    const chip = Math.sin(a * 5 + ph * 3) * Math.sin(a * 2.3 - ph);
    if (hn > 0.93 && chip > 0.55) c.lerp(new THREE.Color(0xd8b48c), 0.65);
    c.lerp(new THREE.Color(0xb59a76), 0.3 * smoothstep(0.6, 0.75, hn) * smoothstep(0.92, 0.8, hn) * (0.5 + 0.5 * Math.cos(a - ph - 1.2)));
    if (opts.crack) {
      // A dark hairline crack running down one side.
      const ca = ph + 0.6 + 0.18 * Math.sin(hn * 14) + 0.06 * Math.sin(hn * 37);
      const d = Math.abs(((a - ca + Math.PI * 3) % TAU) - Math.PI);
      if (hn > 0.25 && d < 0.035) c.multiplyScalar(0.25);
    }
  });
  g.computeVertexNormals();
  // v2-props C1.5: thrown by hand, standing on rock: a lean of 1-3 degrees.
  g.rotateX((rand() - 0.5) * 0.07).rotateZ((rand() - 0.5) * 0.07);
  return g;
}

/** Twisted rope tube between two points (12 mm), sagging; uv.x runs along. */
function rope(a, b, sag, r = 0.006) {
  const pts = [];
  for (let i = 0; i <= 16; i++) {
    const t = i / 16;
    pts.push(new THREE.Vector3(lerp(a[0], b[0], t), lerp(a[1], b[1], t) - sag * 4 * t * (1 - t), lerp(a[2], b[2], t)));
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  const len = curve.getLength();
  const g = new THREE.TubeGeometry(curve, Math.max(12, Math.round(len * 18)), r, 6, false);
  // Twist: strands as a helical light/dark pattern in vertex colour along the tube.
  const uv = g.attributes.uv;
  colorize(g, (x, y, z, c, i) => {
    const s = uv.getX(i) * len / 0.011 + uv.getY(i) * 3;
    const k = 0.8 + 0.2 * Math.sin(s * TAU);
    c.setRGB(0.55 * k, 0.46 * k, 0.33 * k);
  });
  return g;
}

function knot(p, r = 0.016) {
  const g = new THREE.IcosahedronGeometry(r, 1);
  g.scale(1, 0.8, 1.2).translate(p[0], p[1], p[2]);
  return colorize(g, (x, y, z, c) => c.setRGB(0.5, 0.41, 0.29));
}

/** Pole with bark strips and a worn top, standing at w (world xyz of the foot). */
function pole(w, h, r0, r1, lean, seed) {
  const g = new THREE.CylinderGeometry(r1, r0, h, 9, 10);
  g.translate(0, h / 2 - 0.08, 0);
  const rand = mulberry32(seed);
  const ph = rand() * TAU;
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    const a = Math.atan2(z, x);
    const k = 1 + 0.06 * Math.sin(a * 4 + y * 3 + ph) + 0.04 * Math.sin(y * 9 + ph);
    p.setXYZ(i, x * k, y, z * k);
  }
  colorize(g, (x, y, z, c) => {
    const a = Math.atan2(z, x);
    // Bark in strips; bare grey wood where it has peeled and near the worn top.
    const strip = Math.sin(a * 5 + 1.3 * Math.sin(y * 2.1 + ph)) > 0.1;
    const top = smoothstep(h - 0.45, h - 0.1, y);
    const bare = !strip || top > 0.5;
    if (bare) c.setRGB(0.55, 0.49, 0.4).multiplyScalar(0.9 + 0.15 * Math.sin(y * 23 + a * 3));
    else c.setRGB(0.3, 0.22, 0.15).multiplyScalar(0.85 + 0.25 * Math.sin(y * 41 + a * 9));
    c.multiplyScalar(1 - 0.35 * smoothstep(0.25, -0.05, y));
  });
  g.rotateZ(lean);
  g.translate(w[0], w[1], w[2]);
  g.computeVertexNormals();
  return g;
}

/**
 * v2-props C1.3: anchor cairn for a guy rope on bare rock (nothing can be staked): 5-9
 * angular stones of 20-40 cm stacked on a ring of base stones, the rope wound twice round
 * the bottom of the pile. `w` world xyz of the centre on the ground. Returns the geometry
 * (vertex colour) and the height where the rope leaves the pile.
 * @param {number[]} w
 * @param {number} seed
 * @returns {{geometry: THREE.BufferGeometry, ropeY: number}}
 */
function cairn(w, seed) {
  const rand = mulberry32(seed);
  const parts = [];
  const n = 5 + Math.floor(rand() * 5);
  const nBase = Math.min(n - 1, 3 + Math.floor(rand() * 2));
  let top = 0;
  for (let i = 0; i < n; i++) {
    const base = i < nBase;
    const s = base ? 0.15 + 0.05 * rand() : 0.11 + 0.06 * rand();
    const g = new THREE.IcosahedronGeometry(1, 1);
    const p = g.attributes.position;
    // Angular: flatten, and push vertices onto a few random cutting planes.
    const planes = [];
    for (let k = 0; k < 5; k++) {
      const a = rand() * TAU;
      const b = (rand() - 0.5) * 1.6;
      planes.push([Math.cos(a) * Math.cos(b), Math.sin(b), Math.sin(a) * Math.cos(b), 0.6 + 0.3 * rand()]);
    }
    for (let k = 0; k < p.count; k++) {
      let x = p.getX(k);
      let y = p.getY(k) * 0.62;
      let z = p.getZ(k);
      for (const [nx, ny, nz, d] of planes) {
        const t = x * nx + y * ny + z * nz - d;
        if (t > 0) {
          x -= nx * t;
          y -= ny * t;
          z -= nz * t;
        }
      }
      p.setXYZ(k, x * s, y * s, z * s * (0.8 + 0.3 * rand()));
    }
    g.computeVertexNormals();
    const a = (i / Math.max(1, nBase)) * TAU + rand() * 0.5;
    const r = base ? 0.1 + 0.04 * rand() : 0.04 * rand();
    const y = base ? s * 0.45 : top + s * 0.45;
    if (!base) top += s * 0.75;
    else top = Math.max(top, s * 0.75);
    g.rotateY(rand() * TAU).rotateX((rand() - 0.5) * 0.4);
    g.translate(w[0] + Math.cos(a) * r, w[1] + y - 0.02, w[2] + Math.sin(a) * r);
    const tone = 0.75 + 0.35 * rand();
    const hue = rand();
    colorize(g, (x, yy, z, c) => {
      // Local red-brown sandstone, some paler; dust on the upward faces.
      // (linear values: about #6e4a35 in sRGB)
      c.setRGB(0.15 + 0.04 * hue, 0.065 + 0.02 * hue, 0.033 + 0.01 * hue).multiplyScalar(tone);
      if (yy - w[1] > y + s * 0.2) c.lerp(new THREE.Color(0.3, 0.2, 0.11), 0.3);
    });
    parts.push(plain(g));
  }
  // Two turns of rope round the bottom of the pile.
  for (let t = 0; t < 2; t++) {
    const ring = new THREE.TorusGeometry(0.2 + 0.012 * t, 0.007, 5, 40);
    ring.scale(1, 1, 0.85).rotateX(Math.PI / 2).rotateZ(0.06 * (t - 0.5)).translate(w[0], w[1] + 0.06 + 0.02 * t, w[2]);
    parts.push(plain(colorize(ring, (x, y, z, c) => c.setRGB(0.5, 0.42, 0.3))));
  }
  const geometry = mergeGeometries(parts);
  for (const q of parts) q.dispose();
  return { geometry, ropeY: 0.09 };
}

/** Upright sack: flat base, slumped body, gathered neck tied below a flared ruffle. */
function sack(r, h, seed, color) {
  const prof = [];
  const N = 14;
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    let rr;
    if (t < 0.06) rr = 0.85 + 2.5 * t;
    else if (t < 0.62) rr = 1.0 + 0.06 * Math.sin(t * 5);
    else if (t < 0.84) rr = lerp(1.0, 0.28, smoothstep(0.62, 0.84, t));
    else rr = lerp(0.28, 0.55, smoothstep(0.84, 1, t));
    prof.push(new THREE.Vector2(Math.max(0.02, rr) * r, t * h));
  }
  prof.unshift(new THREE.Vector2(0, 0));
  prof.push(new THREE.Vector2(0.3 * r, h * 0.98));
  const g = new THREE.LatheGeometry(prof, 26);
  const rand = mulberry32(seed);
  const ph = rand() * TAU;
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    const a = Math.atan2(z, x);
    const t = y / h;
    // Slump to one side, gathered wrinkles near the neck, lumps of content.
    const wr = 1 + (0.12 * Math.sin(a * 13 + ph) + 0.06 * Math.sin(a * 23)) * smoothstep(0.55, 0.85, t);
    const lump = 1 + 0.07 * Math.sin(a * 3 + ph + t * 4) * smoothstep(0.85, 0.3, t);
    const lean = 0.12 * r * smoothstep(0.1, 0.9, t);
    p.setXYZ(i, x * wr * lump + lean * Math.cos(ph), y * (1 - 0.04 * Math.cos(a - ph)), z * wr * lump + lean * Math.sin(ph));
  }
  const base = new THREE.Color(color);
  colorize(g, (x, y, z, c) => {
    const a = Math.atan2(z, x);
    c.copy(base).multiplyScalar(0.86 + 0.18 * Math.sin(a * 9 + y * 30) * Math.sin(y * 13 - a * 4));
    if (Math.abs(y / h - 0.82) < 0.025) c.setRGB(0.32, 0.24, 0.16);
    c.lerp(new THREE.Color(0xa58c6a), 0.35 * smoothstep(0.25 * h, 0, y));
  });
  g.computeVertexNormals();
  return g;
}

/** Deformed soft body (sack, water skin): sphere squashed, flat base, tied neck. */
function softBody(rx, ry, rz, seed, color, neck = 0.35) {
  const g = new THREE.SphereGeometry(1, 22, 16);
  const rand = mulberry32(seed);
  const ph = rand() * TAU;
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i);
    let y = p.getY(i);
    let z = p.getZ(i);
    const a = Math.atan2(z, x);
    // Pinched neck at the top, heavy bulge below, flat on the ground.
    const pinch = 1 - (1 - neck) * smoothstep(0.55, 0.95, y);
    const bulge = 1 + 0.12 * smoothstep(0.2, -0.6, y);
    const lump = 1 + 0.06 * Math.sin(a * 3 + ph + y * 2) + 0.04 * Math.sin(a * 7 - y * 5);
    x *= pinch * bulge * lump;
    z *= pinch * bulge * lump;
    if (y < -0.55) y = -0.55 - (y + 0.55) * 0.15;
    p.setXYZ(i, x * rx, y * ry, z * rz);
  }
  const base = new THREE.Color(color);
  colorize(g, (x, y, z, c) => {
    const a = Math.atan2(z, x);
    c.copy(base).multiplyScalar(0.85 + 0.2 * Math.sin(a * 9 + y * 30) * Math.sin(y * 13 - a * 4));
    c.lerp(new THREE.Color(0xa58c6a), 0.35 * smoothstep(-0.2 * ry, -0.55 * ry, y));
  });
  g.computeVertexNormals();
  return g;
}

/**
 * v2-props C1.6: flat-woven rug texture (our own simple pattern): plain bands in four dyes,
 * a row of small stepped lozenges, a weft texture, faded and worn through to the pale warp
 * along the middle, dirt toward the edges. u across the rug, v along it.
 * @param {number} seed
 */
function rugTexture(seed) {
  const n = 256;
  const data = new Uint8Array(n * n * 4);
  const rr = mulberry32(seed);
  const dyes = [
    [0.47, 0.17, 0.11],
    [0.2, 0.15, 0.12],
    [0.62, 0.45, 0.22],
    [0.26, 0.3, 0.33],
  ];
  const warp = [0.72, 0.64, 0.5];
  // Bands along v: [start, end, dye or -1 plain, lozenge row].
  const bands = [];
  let v = 0;
  while (v < n) {
    const w = 6 + Math.floor(rr() * 26);
    bands.push([v, v + w, Math.floor(rr() * 5) - 1, rr() < 0.25]);
    v += w;
  }
  const hash = (x, y) => {
    const s = Math.sin(x * 127.1 + y * 311.7 + seed) * 43758.5453;
    return s - Math.floor(s);
  };
  for (let j = 0; j < n; j++) {
    const b = bands.find((q) => j >= q[0] && j < q[1]);
    for (let i = 0; i < n; i++) {
      let col = b[2] < 0 ? [0.55, 0.42, 0.28] : dyes[b[2]];
      if (b[3]) {
        // Stepped lozenges, 16 px wide, centred in the band.
        const cy = (b[0] + b[1]) / 2;
        const hy = (b[1] - b[0]) / 2;
        const lx = Math.abs(((i % 16) - 7.5));
        const ly = Math.abs(j - cy);
        if (Math.floor(lx / 2) + Math.floor((ly / hy) * 4) <= 3) col = dyes[(b[2] + 2 + 4) % 4];
      }
      // Weft ridges and thread noise.
      const weft = 0.85 + 0.15 * Math.sin(j * Math.PI) * (i % 2 ? 1 : 0.6);
      const nz = 0.9 + 0.2 * hash(i >> 1, j);
      // Worn through to the warp along the middle; sun-faded overall.
      const mid = Math.abs(i / n - 0.5);
      const wear = smoothstep(0.22, 0.02, mid) * smoothstep(0.55, 0.75, hash(i >> 3, j >> 4) * 0.6 + hash(i >> 2, j >> 2) * 0.4);
      const o = (j * n + i) * 4;
      for (let c = 0; c < 3; c++) {
        let x = col[c] * weft * nz;
        x = lerp(x, warp[c], wear * 0.8);
        x = lerp(x, 0.55, 0.3);
        // Dirt toward the edges.
        x *= 1 - 0.25 * smoothstep(0.38, 0.5, mid);
        data[o + c] = Math.round(255 * Math.min(1, x));
      }
      data[o + 3] = 255;
    }
  }
  const t = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

/** v2-props C1.7: soot and ash stain blown downwind: dark at the fire end, thinning out. */
function stainTexture() {
  const n = 128;
  const data = new Uint8Array(n * n * 4);
  const h = (x, y) => {
    const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
    return s - Math.floor(s);
  };
  const vn = (x, y) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const fx = x - xi;
    const fy = y - yi;
    return lerp(lerp(h(xi, yi), h(xi + 1, yi), fx), lerp(h(xi, yi + 1), h(xi + 1, yi + 1), fx), fy);
  };
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const u = (i + 0.5) / n - 0.5;
      const v = 1 - (j + 0.5) / n;
      // v = 1 at the fire end (plane +z toward the fire after placement).
      const width = 0.18 + 0.26 * (1 - v);
      const along = smoothstep(0.0, 0.55, v) * (1 - smoothstep(0.93, 1.0, v));
      const nz = 0.6 * vn(u * 9 + 3, v * 7) + 0.4 * vn(u * 23, v * 19);
      const a = along * (1 - smoothstep(width * 0.4, width, Math.abs(u + 0.06 * Math.sin(v * 6)))) * (0.55 + 0.6 * nz);
      const o = (j * n + i) * 4;
      const c = 0.07 + 0.12 * nz + 0.1 * smoothstep(0.5, 0.0, v);
      data[o] = Math.round(255 * c);
      data[o + 1] = Math.round(255 * c * 0.95);
      data[o + 2] = Math.round(255 * c * 0.9);
      data[o + 3] = Math.round(255 * Math.min(0.85, a));
    }
  }
  const t = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.colorSpace = THREE.SRGBColorSpace;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}


/** Ash bed: wide, soft-edged, pale centre, charcoal specks, a sooty ring. */
function ashTexture() {
  const n = 256;
  const data = new Uint8Array(n * n * 4);
  const h = (x, y) => {
    const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const vn = (x, y) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const fx = x - xi;
    const fy = y - yi;
    const ux = fx * fx * (3 - 2 * fx);
    const uy = fy * fy * (3 - 2 * fy);
    return lerp(lerp(h(xi, yi), h(xi + 1, yi), ux), lerp(h(xi, yi + 1), h(xi + 1, yi + 1), ux), uy);
  };
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const u = (i + 0.5) / n - 0.5;
      const v = (j + 0.5) / n - 0.5;
      const a = Math.atan2(v, u);
      const d = Math.hypot(u, v) * 2;
      const edge = 0.78 + 0.1 * (vn(Math.cos(a) * 3 + 5, Math.sin(a) * 3) - 0.5) * 2 + 0.05 * (vn(u * 20, v * 20) - 0.5);
      const alpha = 1 - smoothstep(edge - 0.3, edge, d);
      const g = vn(u * 14 + 3, v * 14);
      const speck = vn(u * 70, v * 70) > 0.78 ? 0.3 : 1;
      // Pale ash in the middle, black soot in a ring, grey toward the rim.
      const pale = smoothstep(0.45, 0.05, d);
      const soot = smoothstep(0.2, 0.45, d) * smoothstep(0.75, 0.45, d);
      let c = (0.3 + 0.12 * g) * speck;
      c = lerp(c, 0.62 + 0.1 * g, pale * 0.85);
      c *= 1 - 0.55 * soot;
      const o = (j * n + i) * 4;
      data[o] = Math.round(255 * c);
      data[o + 1] = Math.round(255 * c * 0.96);
      data[o + 2] = Math.round(255 * c * 0.92);
      data[o + 3] = Math.round(255 * alpha);
    }
  }
  const t = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.colorSpace = THREE.SRGBColorSpace;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

// ---------------------------------------------------------------------------------------
// Builder

/**
 * Build the First Camp props.
 * @param {any} ctx
 * @param {object} world
 * @param {THREE.Material} rockMat shared small-rock material
 * @param {(type: number, variant: number, lod: number) => {geometry: THREE.BufferGeometry, height: number, halfWidth: number}} archOf
 * @param {{ pavementTopAt: (world: object, x: number, z: number) => number }} dep
 * @returns {{ group: THREE.Group, cloth: {uniforms: object}, blobs: THREE.Matrix4[], dispose: () => void }}
 */
export function buildCampLook(ctx, world, rockMat, archOf, dep) {
  const tier = ctx.quality?.name ?? ctx.quality?.preset ?? 'medium';
  const low = tier === 'low';
  const high = tier === 'high' || tier === 'ultra';
  const group = new THREE.Group();
  group.name = 'first-camp';
  const disposables = [];
  const mats = [];
  const ground = (x, z) => dep.pavementTopAt(world, FIRST_CAMP.x + x, FIRST_CAMP.z + z);
  const W = (x, y, z) => [FIRST_CAMP.x + x, y, FIRST_CAMP.z + z];
  const blobs = [];
  const blob = (x, z, r, rz = r, yaw = 0) => {
    blobs.push(new THREE.Matrix4().compose(new THREE.Vector3(FIRST_CAMP.x + x, ground(x, z) + 0.03, FIRST_CAMP.z + z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), new THREE.Vector3(2 * r, 1, 2 * rz)));
  };
  const addMesh = (geo, mat, cast = true) => {
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = cast;
    m.receiveShadow = true;
    group.add(m);
    disposables.push(geo);
    return m;
  };
  const rand = mulberry32(0xf12e);
  const propMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86 });
  const woodMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82 });
  const ropeMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 });
  mats.push(propMat, woodMat, ropeMat);
  const props = [];
  const woods = [];
  const ropes = [];

  // ---- Fire place
  const fx = -3.2;
  const fz = -5.4;
  const gF = ground(fx, fz);
  // v2-props C1.7: the ring stones are sooted (dark grey-brown, not camp-rock orange).
  const sootMat = createRockMaterial(ctx, { color: 0x4c4038 });
  mats.push(sootMat);
  const stoneTypes = [
    [0, 0],
    [0, 2],
    [3, 1],
  ];
  const perType = [[], [], []];
  const nStones = 12;
  for (let i = 0; i < nStones; i++) {
    const a = (i / nStones) * TAU + (rand() - 0.5) * 0.25;
    const rr = 0.6 + 0.08 * (rand() - 0.5);
    const s = 0.15 + 0.2 * Math.pow(rand(), 1.5);
    perType[Math.floor(rand() * 3)].push([fx + Math.cos(a) * rr, fz + Math.sin(a) * rr, s, rand() * TAU, a]);
  }
  for (let t = 0; t < 3; t++) {
    const list = perType[t];
    if (!list.length) continue;
    const arch = archOf(stoneTypes[t][0], stoneTypes[t][1], 1);
    const geo = arch.geometry.clone();
    const im = new THREE.InstancedMesh(geo, sootMat, list.length);
    disposables.push(geo);
    const rk = new Float32Array(list.length * 4);
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    list.forEach(([x, z, s, yaw], k) => {
      q.setFromEuler(e.set((rand() - 0.5) * 0.5, yaw, (rand() - 0.5) * 0.5));
      const g = ground(x, z);
      m4.compose(new THREE.Vector3(FIRST_CAMP.x + x, g - 0.05 * s, FIRST_CAMP.z + z), q, new THREE.Vector3(s, s * (0.7 + 0.4 * rand()), s));
      im.setMatrixAt(k, m4);
      rk.set([PALETTE.camp, g, s * arch.height, 0], k * 4);
    });
    geo.setAttribute('aRock', new THREE.InstancedBufferAttribute(rk, 4));
    im.castShadow = true;
    im.receiveShadow = true;
    useRockShadows(im, sootMat);
    group.add(im);
  }
  blob(fx, fz, 1.15);
  // v2-props C1.7: soot and ash blown 1.6 m downwind over the rock (away from the shelter),
  // a cooking pot on three stones at the ring's edge, and a stack of dead wood 2 m away.
  const dwx = -0.92;
  const dwz = 0.38;
  const stainTex = stainTexture();
  const stainMat = new THREE.MeshStandardMaterial({ map: stainTex, roughness: 1, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1.5, polygonOffsetUnits: -1.5 });
  mats.push(stainMat);
  {
    const g = new THREE.PlaneGeometry(1.5, 2.6, 12, 18).rotateX(-Math.PI / 2);
    const yaw = Math.atan2(dwx, dwz);
    const p = g.attributes.position;
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    for (let i = 0; i < p.count; i++) {
      const lx2 = p.getX(i);
      const lz2 = p.getZ(i) - 1.05;
      const x = fx + lx2 * cy - lz2 * sy;
      const z = fz - lx2 * sy - lz2 * cy;
      p.setXYZ(i, FIRST_CAMP.x + x, ground(x, z) + 0.014, FIRST_CAMP.z + z);
    }
    addMesh(g, stainMat, false);
  }
  {
    const px = fx + 0.32;
    const pz = fz + 0.12;
    const gy = ground(px, pz);
    for (let k = 0; k < 3; k++) {
      const a = (k / 3) * TAU + 0.3;
      const s = 0.07 + 0.02 * rand();
      const st = new THREE.IcosahedronGeometry(1, 0).scale(s, s * 0.8, s * 1.1).rotateY(rand() * TAU).translate(...W(px + Math.cos(a) * 0.12, gy + s * 0.5, pz + Math.sin(a) * 0.12));
      props.push(colorize(st, (x, y, z, c) => c.setRGB(0.05, 0.04, 0.035).multiplyScalar(0.8 + 0.5 * rand())));
    }
    const pot = vessel(
      [
        [0.0, 0],
        [0.6, 0.04],
        [0.95, 0.3],
        [1.0, 0.55],
        [0.86, 0.82],
        [0.78, 0.9],
        [0.84, 1.0],
        [0.78, 1.0],
      ],
      0.24,
      0.17,
      91,
      0x7a4a30,
      { soot: true },
    );
    pot.translate(...W(px, gy + 0.11, pz));
    props.push(pot);
  }
  {
    // Dead wood: grey, checked branches, crossed in a low pile, a few dry twigs.
    const wx = fx - 1.4;
    const wz = fz - 1.45;
    const gy = ground(wx, wz);
    for (let k = 0; k < (low ? 5 : 9); k++) {
      const L = 0.7 + 0.6 * rand();
      const r = 0.02 + 0.025 * rand();
      const a = (k % 2 ? 0.2 : 1.5) + (rand() - 0.5) * 0.5;
      const b = new THREE.CylinderGeometry(r * 0.7, r, L, 6, 4);
      const p = b.attributes.position;
      for (let i = 0; i < p.count; i++) p.setX(i, p.getX(i) + 0.03 * Math.sin(p.getY(i) * 5 + k));
      b.rotateZ(Math.PI / 2 + (rand() - 0.5) * 0.15).rotateY(a).translate(...W(wx + (rand() - 0.5) * 0.3, gy + r + 0.035 * Math.floor(k / 2), wz + (rand() - 0.5) * 0.3));
      // (linear: a weathered grey-brown, about #6a5e52 in sRGB)
      woods.push(colorize(b, (x, y, z, c) => c.setRGB(0.14, 0.11, 0.085).multiplyScalar(0.7 + 0.45 * Math.abs(Math.sin(x * 31 + z * 17 + k)))));
    }
    blob(wx, wz, 0.55, 0.4);
  }
  const ashTex = ashTexture();
  const ashMat = new THREE.MeshStandardMaterial({ map: ashTex, roughness: 1, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  mats.push(ashMat);
  addMesh(new THREE.PlaneGeometry(1.9, 1.9).rotateX(-Math.PI / 2).rotateY(0.7).translate(...W(fx, gF + 0.02, fz)), ashMat, false);
  // Charred logs pointing into the fire, cracked charcoal glowing at night.
  const emberU = { uClothTime: { value: 0 }, uEmberNight: { value: 0 } };
  const charMat = new THREE.MeshStandardMaterial({ color: 0x1b1714, roughness: 0.95 });
  charMat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, emberU);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${EMBER_PARS}`)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvEmP = position;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\n${EMBER_PARS}`).replace('#include <emissivemap_fragment>', EMBER_EMISSIVE);
  };
  charMat.customProgramCacheKey = () => 'sandwake-camp-ember-1';
  mats.push(charMat);
  const logs = [];
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * TAU + 0.4 + (rand() - 0.5) * 0.4;
    const L = 0.55 + 0.2 * rand();
    const r = 0.035 + 0.02 * rand();
    const g = new THREE.CylinderGeometry(r * 0.75, r, L, 8, 6);
    const p = g.attributes.position;
    for (let k = 0; k < p.count; k++) {
      const y = p.getY(k);
      // Burnt to a point at the inner end, checked and uneven.
      const burn = smoothstep(-L / 2, -L / 2 + 0.18, y) * 0.65 + 0.35;
      p.setXYZ(k, p.getX(k) * burn * (1 + 0.08 * Math.sin(y * 40 + k)), y, p.getZ(k) * burn);
    }
    g.computeVertexNormals();
    // Inner end toward the centre, resting on the ash, tilted up outward.
    g.rotateZ(Math.PI / 2 - 0.12).rotateY(-a);
    g.translate(...W(fx + Math.cos(a) * (L * 0.42), gF + 0.05 + r * 0.5, fz + Math.sin(a) * (L * 0.42)));
    logs.push(g);
  }
  // Coals in the middle.
  for (let i = 0; i < 9; i++) {
    const c = new THREE.IcosahedronGeometry(0.025 + 0.025 * rand(), 0);
    c.scale(1, 0.6, 1.3).rotateY(rand() * TAU).translate(...W(fx + (rand() - 0.5) * 0.3, gF + 0.03, fz + (rand() - 0.5) * 0.3));
    logs.push(c);
  }
  const logMesh = addMesh(mergeGeometries(logs.map((g) => {
    const n = g.index ? g.toNonIndexed() : g;
    for (const k of Object.keys(n.attributes)) if (k !== 'position' && k !== 'normal') n.deleteAttribute(k);
    return n;
  })), charMat);
  for (const g of logs) g.dispose();
  let fireLight = null;
  if (high) {
    fireLight = new THREE.PointLight(0xff8a3c, 0, 5, 2);
    fireLight.position.set(...W(fx, gF + 0.35, fz));
    fireLight.castShadow = false;
    group.add(fireLight);
  }
  logMesh.onBeforeRender = () => {
    const sy = ctx.world?.sunDir?.y ?? 1;
    const night = smoothstep(0.08, -0.12, sy);
    emberU.uEmberNight.value = night;
    if (fireLight) fireLight.intensity = night * 1.6 * (0.8 + 0.2 * Math.sin(emberU.uClothTime.value * 1.885));
  };

  // ---- v2-props C1.1: ridge shelter. Two forked poles carry a ridge rope; one cloth hangs
  // over it, down to 0.5 m on the windward side and held out as an awning at 1.5 m on the lee
  // side by two shorter poles. The cloth is relaxed at build (pinned ties, gravity, a steady
  // push from the wind), so the ridge sags and the hem scallops between ties.
  const p1 = [1.4, -8.6, 2.05];
  const p2 = [4.3, -7.2, 1.95];
  const lx = p2[0] - p1[0];
  const lz = p2[1] - p1[1];
  const ll = Math.hypot(lx, lz);
  const dirF = [lx / ll, lz / ll];
  // Windward (the low side) and lee directions, horizontal.
  const wv = [-lz / ll, lx / ll];
  const bx = wv[0] * 2.3;
  const bz = wv[1] * 2.3;
  const over = 0.45; // cloth past each pole along the ridge
  const cw = ll + 2 * over;
  const cd = 3.6;
  const vR = 2.15 / cd; // ridge line, from the windward hem
  const NU = low ? 22 : 48;
  const NV = low ? 16 : 36;
  const topA = [p1[0], ground(p1[0], p1[1]) + p1[2], p1[1]];
  const topB = [p2[0], ground(p2[0], p2[1]) + p2[2], p2[1]];
  const ridgeAt = (u) => {
    const s = u * cw - over;
    const t = s / ll;
    return [p1[0] + dirF[0] * s, lerp(topA[1], topB[1], t), p1[1] + dirF[1] * s];
  };
  // Rope sag (15 cm at mid span), only between the poles.
  const ropeSag = (u) => {
    const t = (u * cw - over) / ll;
    return t > 0 && t < 1 ? 0.6 * t * (1 - t) : 0;
  };
  const relax = relaxShelterCloth({ NU, NV, cw, cd, vR, over, ll, ridgeAt, ropeSag, wv, ground, seed: 0x5e17 });
  const { pos: clothPos, uv: clothUv, flap, fold: foldA, ties } = relax;
  // Lee awning poles and windward hem ties (world-local, from the relaxation's pins).
  const awnA = ties.lee[0];
  const awnB = ties.lee[1];
  for (const [x, z, h] of [p1, p2]) {
    woods.push(pole(W(x, ground(x, z), z), h + 0.16, 0.042, 0.032, 0.03, Math.round(x * 100)));
    blob(x, z, 0.2);
    // Fork at the pole top, the ridge rope lashed in it.
    const gy = ground(x, z) + h;
    for (const s of [-1, 1]) {
      const f = new THREE.CylinderGeometry(0.014, 0.02, 0.2, 6).translate(0, 0.1, 0).rotateZ(s * 0.45).rotateY(Math.atan2(dirF[0], dirF[1]));
      woods.push(colorize(f.translate(...W(x, gy - 0.02, z)), (a, b, c2, c) => c.setRGB(0.42, 0.33, 0.22)));
    }
    ropes.push(colorize(new THREE.TorusGeometry(0.045, 0.006, 5, 16).rotateX(Math.PI / 2).translate(...W(x, gy - 0.04, z)), (a, b, c2, c) => c.setRGB(0.5, 0.41, 0.29)));
  }
  for (const a of [awnA, awnB]) {
    woods.push(pole(W(a[0], ground(a[0], a[2]), a[2]), a[1] - ground(a[0], a[2]) + 0.1, 0.032, 0.026, -0.05, Math.round(a[0] * 77)));
    blob(a[0], a[2], 0.16);
  }
  // Ridge rope from cairn to pole top to pole top to cairn.
  ropes.push(rope(W(topA[0], topA[1] - 0.01, topA[2]), W(topB[0], topB[1] - 0.01, topB[2]), 0.15, 0.007));
  // Guy ropes (six): the two ridge ends, the two awning poles, two windward hem ties; the
  // middle windward tie only rests on a stone (its rope hangs slack).
  const anchors = [
    [p1[0] - dirF[0] * 1.1, p1[1] - dirF[1] * 1.1, topA, 0.03],
    [p2[0] + dirF[0] * 1.1, p2[1] + dirF[1] * 1.1, topB, 0.03],
    [awnA[0] - wv[0] * 1.0 - dirF[0] * 0.3, awnA[2] - wv[1] * 1.0 - dirF[1] * 0.3, awnA, 0.03],
    [awnB[0] - wv[0] * 1.0 + dirF[0] * 0.3, awnB[2] - wv[1] * 1.0 + dirF[1] * 0.3, awnB, 0.03],
    ...ties.wind.map((t, i) => [t[0] + wv[0] * 0.75, t[2] + wv[1] * 0.75, t, i === 1 ? 0.09 : 0.012]),
  ];
  let cairnSeed = 0x5a17;
  for (const [x, z, t, sag] of anchors) {
    const c = cairn(W(x, ground(x, z), z), cairnSeed++);
    props.push(c.geometry);
    blob(x, z, 0.42);
    const a = W(t[0], t[1], t[2]);
    const b = W(x, ground(x, z) + 0.09, z);
    ropes.push(rope(a, b, sag));
    ropes.push(knot(a), knot(b, 0.02));
    // Wooden toggle at the cloth end.
    const tg = new THREE.CylinderGeometry(0.011, 0.011, 0.11, 6).rotateX(Math.PI / 2).rotateY(rand() * TAU).translate(a[0], a[1] - 0.02, a[2]);
    woods.push(colorize(tg, (q1, q2, q3, c) => c.setRGB(0.5, 0.4, 0.28)));
  }
  const clothIdx = [];
  for (let j = 0; j < NV; j++) {
    for (let i = 0; i < NU; i++) {
      const a = j * (NU + 1) + i;
      clothIdx.push(a, a + 1, a + NU + 1, a + 1, a + NU + 2, a + NU + 1);
    }
  }
  const clothGeo = new THREE.BufferGeometry();
  clothGeo.setAttribute('position', new THREE.Float32BufferAttribute(clothPos, 3));
  clothGeo.setAttribute('uv', new THREE.Float32BufferAttribute(clothUv, 2));
  clothGeo.setAttribute('aFlap', new THREE.Float32BufferAttribute(flap, 1));
  clothGeo.setAttribute('aFold', new THREE.Float32BufferAttribute(foldA, 1));
  clothGeo.setIndex(clothIdx);
  clothGeo.computeVertexNormals();
  // Rolled hem: a 2 cm tube along the edge loop, swaying with the cloth.
  const edge = [];
  for (let i = 0; i <= NU; i++) edge.push(i);
  for (let j = 1; j <= NV; j++) edge.push(j * (NU + 1) + NU);
  for (let i = NU - 1; i >= 0; i--) edge.push(NV * (NU + 1) + i);
  for (let j = NV - 1; j >= 1; j--) edge.push(j * (NU + 1));
  const hemPts = edge.map((k) => new THREE.Vector3(clothPos[k * 3], clothPos[k * 3 + 1] - 0.008, clothPos[k * 3 + 2]));
  const hemCurve = new THREE.CatmullRomCurve3(hemPts, true, 'centripetal');
  const hemGeo = new THREE.TubeGeometry(hemCurve, edge.length, 0.01, 5, true);
  {
    const n = hemGeo.attributes.position.count;
    const hf = new Float32Array(n);
    const hfold = new Float32Array(n).fill(0.6);
    const huv = hemGeo.attributes.uv;
    const uvOut = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      const t = huv.getX(i);
      const k = edge[Math.min(edge.length - 1, Math.round(t * edge.length)) % edge.length];
      hf[i] = flap[k];
      // Keep the hem inside the cloth uv box (dirt toward the hem, no tear discards).
      uvOut[i * 2] = Math.min(cw - 0.5, Math.max(0.5, clothUv[k * 2]));
      uvOut[i * 2 + 1] = Math.min(cd - 0.02, Math.max(0.02, clothUv[k * 2 + 1]));
    }
    hemGeo.setAttribute('aFlap', new THREE.BufferAttribute(hf, 1));
    hemGeo.setAttribute('aFold', new THREE.BufferAttribute(hfold, 1));
    hemGeo.setAttribute('uv', new THREE.BufferAttribute(uvOut, 2));
  }
  const clothUniforms = {
    uClothTime: emberU.uClothTime,
    uClothWind: { value: 0.4 },
    uClothSun: { value: new THREE.Vector3(0, 1, 0) },
    uClothSunColor: { value: new THREE.Color(1, 0.9, 0.75) },
    uClothSize: { value: new THREE.Vector4(cw, cd, cw * 0.47, 0) },
  };
  const clothMat = new THREE.MeshStandardMaterial({ color: 0xcdbd9a, roughness: 0.93, side: THREE.DoubleSide });
  clothMat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, clothUniforms);
    shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>\n${CLOTH_VERT_PARS}`).replace('#include <begin_vertex>', `#include <begin_vertex>\n${CLOTH_VERT}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${CLOTH_FRAG_PARS}`)
      .replace('#include <map_fragment>', CLOTH_FRAG_MAP)
      .replace('#include <normal_fragment_maps>', CLOTH_FRAG_NORMAL)
      .replace('#include <emissivemap_fragment>', CLOTH_FRAG_EMISSIVE);
  };
  clothMat.customProgramCacheKey = () => 'sandwake-camp-cloth-look-2';
  mats.push(clothMat);
  addMesh(clothGeo, clothMat);
  addMesh(hemGeo, clothMat);
  blob((p1[0] + p2[0]) / 2 + wv[0] * 0.3, (p1[1] + p2[1]) / 2 + wv[1] * 0.3, 1.5, 1.9, Math.atan2(lx, lz));

  // ---- v2-props C1.6: two flat-woven rugs (2.4 x 1.4 m under the awning, 1.6 x 0.9 m by the
  // fire) lying on the drawn rock with small wrinkles, edges curled, one corner folded over,
  // a fringe of warp ends; plain bands in four dyes and a row of small stepped lozenges,
  // faded and worn to the warp along the middle.
  const mcx = (p1[0] + p2[0]) / 2 - wv[0] * 0.95;
  const mcz = (p1[1] + p2[1]) / 2 - wv[1] * 0.95;
  const matTex = rugTexture(0x2b);
  const matMat = new THREE.MeshStandardMaterial({ map: matTex, roughness: 0.94, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
  mats.push(matMat);
  const rugs = [];
  const rug = (cx, cz, w, h, yaw, seed, fold) => {
    const nx = Math.round(w * 14);
    const nz = Math.round(h * 14);
    const g = new THREE.PlaneGeometry(w, h, nx, nz).rotateX(-Math.PI / 2);
    const p = g.attributes.position;
    const uv = g.attributes.uv;
    const rr = mulberry32(seed);
    const ph = [rr() * TAU, rr() * TAU, rr() * TAU];
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const fl = Math.hypot(1 / w, 1 / h);
    const fa = [1 / w / fl, -1 / h / fl];
    for (let i = 0; i < p.count; i++) {
      let lx2 = p.getX(i);
      let lz2 = p.getZ(i);
      let up = 0;
      // One corner folded back over the rug: mirrored across a line `fold` m in from it.
      const fd = fold > 0 ? (lx2 - w / 2) * fa[0] + (lz2 + h / 2) * fa[1] + fold : 0;
      if (fd > 0) {
        lx2 -= 2 * fd * fa[0];
        lz2 -= 2 * fd * fa[1];
        up = 0.01 + 0.03 * Math.min(1, fd / 0.04) * (1 - 0.5 * Math.min(1, fd / fold));
      }
      const ex = Math.min(lx2 + w / 2, w / 2 - lx2);
      const ez = Math.min(lz2 + h / 2, h / 2 - lz2);
      // Curled edges and 1-2 cm wrinkles.
      up += 0.02 * smoothstep(0.12, 0, Math.min(ex, ez)) + 0.012 * Math.max(0, Math.sin(lx2 * 5.1 + ph[0]) * Math.sin(lz2 * 3.7 + ph[1])) + 0.006 * Math.sin(lx2 * 11 + lz2 * 7 + ph[2]);
      const x = cx + lx2 * cy + lz2 * sy;
      const z = cz - lx2 * sy + lz2 * cy;
      p.setXYZ(i, FIRST_CAMP.x + x, ground(x, z) + 0.008 + up, FIRST_CAMP.z + z);
      // u across the rug (wear down its middle), v along it (bands repeat every 1.2 m).
      const u0 = uv.getX(i);
      uv.setXY(i, uv.getY(i), (u0 * w) / 1.2);
    }
    g.computeVertexNormals();
    rugs.push(g);
    // Fringe: twisted warp ends along both short sides.
    for (const s of [-1, 1]) {
      for (let k = 0; k < Math.round(h / 0.035); k++) {
        const lz2 = -h / 2 + (k + 0.5) * 0.035;
        const lx2 = s * w / 2;
        const L = 0.05 + 0.03 * rr();
        const a = s * (0.15 * (rr() - 0.5));
        const x0 = cx + lx2 * cy + lz2 * sy;
        const z0 = cz - lx2 * sy + lz2 * cy;
        const x1 = x0 + s * L * (cy * Math.cos(a) + sy * Math.sin(a));
        const z1 = z0 - s * L * (sy * Math.cos(a) - cy * Math.sin(a));
        const f = new THREE.CylinderGeometry(0.0025, 0.0035, L, 3).translate(0, L / 2, 0).rotateZ(-Math.PI / 2).rotateY(Math.atan2(-(z1 - z0), x1 - x0));
        f.translate(FIRST_CAMP.x + x0, ground(x0, z0) + 0.011, FIRST_CAMP.z + z0);
        props.push(colorize(f, (q1, q2, q3, c) => c.setRGB(0.5, 0.42, 0.3)));
      }
    }
  };
  rug(mcx, mcz, 2.4, 1.4, -Math.atan2(lz, lx), 0x71, 0.16);
  if (!low) rug(fx + 1.35, fz + 0.75, 1.6, 0.9, 0.5, 0x72, 0);
  {
    const g = mergeGeometries(rugs);
    for (const q of rugs) q.dispose();
    const m = addMesh(g, matMat, false);
    m.receiveShadow = true;
  }

  // ---- Vessels: three different jars (same two spots as before plus one by the mat)
  const jarA = vessel(
    [
      [0.0, 0],
      [0.5, 0.02],
      [0.8, 0.14],
      [1.0, 0.4],
      [0.94, 0.66],
      [0.6, 0.84],
      [0.4, 0.92],
      [0.48, 1.0],
      [0.42, 1.0],
    ],
    0.56,
    0.2,
    11,
    0x9a5a3a,
    { sootBase: true }, // v2-props review 2: nearest the fire (2.5 m)
  );
  jarA.rotateY(0.6).translate(...W(-1.9, ground(-1.9, -7.6) - 0.02, -7.6));
  props.push(jarA);
  // Cloth lid over the tall jar, tied with a cord.
  {
    const lid = new THREE.CircleGeometry(0.15, 20, 0, TAU).rotateX(-Math.PI / 2);
    const p = lid.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i);
      const z = p.getZ(i);
      const r = Math.hypot(x, z);
      const a = Math.atan2(z, x);
      const drop = smoothstep(0.08, 0.15, r) * (0.05 + 0.02 * Math.sin(a * 6));
      p.setXYZ(i, x * (1 - 0.25 * smoothstep(0.08, 0.15, r)), 0.02 - drop + 0.01 * Math.cos(a * 3) * (r / 0.15), z * (1 - 0.25 * smoothstep(0.08, 0.15, r)));
    }
    lid.computeVertexNormals();
    colorize(lid, (x, y, z, c) => c.setRGB(0.62, 0.52, 0.38).multiplyScalar(0.9 + 0.15 * Math.sin(x * 90) * Math.sin(z * 70)));
    lid.translate(...W(-1.9, ground(-1.9, -7.6) + 0.54, -7.6));
    props.push(lid);
    const cord = new THREE.TorusGeometry(0.093, 0.0045, 5, 28).rotateX(Math.PI / 2).translate(...W(-1.9, ground(-1.9, -7.6) + 0.5, -7.6));
    props.push(colorize(cord, (x, y, z, c) => c.setRGB(0.35, 0.26, 0.17)));
  }
  // Squat, wide jar on its side (tipped over), cracked.
  const jarB = vessel(
    [
      [0.0, 0],
      [0.7, 0.03],
      [0.98, 0.25],
      [1.0, 0.5],
      [0.8, 0.8],
      [0.62, 0.9],
      [0.66, 1.0],
      [0.6, 1.0],
    ],
    0.34,
    0.19,
    23,
    0x8c5638,
    { crack: true },
  );
  jarB.rotateZ(Math.PI / 2 - 0.12).rotateY(1.1).translate(...W(-1.1, ground(-1.1, -8.3) + 0.19, -8.3));
  props.push(jarB);
  // Narrow-necked flask by the mat.
  const jarC = vessel(
    [
      [0.0, 0],
      [0.55, 0.02],
      [0.95, 0.2],
      [0.9, 0.45],
      [0.5, 0.62],
      [0.28, 0.72],
      [0.26, 0.93],
      [0.34, 1.0],
      [0.28, 1.0],
    ],
    0.42,
    0.13,
    37,
    0xa9795a,
  );
  const jcx = mcx + 0.9 * Math.cos(-0.8);
  const jcz = mcz + 0.9 * Math.sin(-0.8);
  jarC.translate(...W(jcx, ground(jcx, jcz) - 0.01, jcz));
  props.push(jarC);
  blob(-1.9, -7.6, 0.32);
  blob(-1.1, -8.3, 0.34, 0.24);
  blob(jcx, jcz, 0.2);

  // ---- Water skin hung from the second pole, two sacks, bedroll, staff, rope coil
  {
    const sk = softBody(0.13, 0.2, 0.1, 51, 0x5a3e2a, 0.25);
    const hx = p2[0] + 0.07;
    const hz = p2[1] + 0.05;
    const hy = ground(p2[0], p2[1]) + 1.15;
    sk.rotateZ(0.1).translate(...W(hx, hy, hz));
    props.push(sk);
    ropes.push(rope(W(hx, hy + 0.2, hz), W(p2[0] + 0.03, hy + 0.32, p2[1]), 0.0, 0.004));
  }
  const sackSpots = [
    [-0.4, -9.4, 0.26, 61],
    [0.05, -9.1, 0.21, 67],
  ];
  for (const [x, z, r, seed] of sackSpots) {
    const sk = sack(r, r * 2.4, seed, 0x9c8a66);
    sk.rotateY(seed).translate(...W(x, ground(x, z) - 0.01, z));
    props.push(sk);
    blob(x, z, r * 1.2);
  }
  {
    // Bedroll: rolled blanket with ties (original stripes).
    let g = new THREE.CylinderGeometry(0.16, 0.16, 0.95, 24, 8, true).rotateZ(Math.PI / 2);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i);
      const y = p.getY(i);
      const z = p.getZ(i);
      const k = 1 - 0.08 * smoothstep(0.1, 0.16, Math.abs(Math.abs(x) - 0.27) < 0.03 ? 0.16 : 0) + 0.02 * Math.sin(x * 20);
      p.setXYZ(i, x, y * k * (y < 0 ? 0.85 : 1), z * k);
    }
    g.computeVertexNormals();
    colorize(g, (x, y, z, c) => {
      const u = x / 0.95 + 0.5;
      const e = Math.min(u, 1 - u) * 0.95;
      // v2-props C1.5: a used wool blanket, not a white capsule: mid brown-grey with worn
      // bands, the rolled layers showing as rings on the ends, dust on the lower side.
      const rr = Math.hypot(y, z);
      // (linear values)
      if (Math.abs(Math.abs(x) - 0.27) < 0.015) c.setRGB(0.05, 0.035, 0.02);
      else if (Math.abs(x) > 0.47) c.setRGB(0.17, 0.12, 0.08).multiplyScalar(Math.sin(rr * 120) > 0.2 ? 1 : 0.55);
      else if (e < 0.06) c.setRGB(0.13, 0.05, 0.04);
      else if (Math.sin(u * 0.95 * 40) > 0.85) c.setRGB(0.12, 0.075, 0.045);
      else c.setRGB(0.2, 0.15, 0.1).multiplyScalar(0.9 + 0.1 * Math.sin(u * 63 + z * 20));
      if (y < -0.08) c.lerp(new THREE.Color(0.33, 0.22, 0.12), 0.35);
    });
    // Ends: the rolled layers as rings (a ring mesh with 10 radial steps per end).
    const ends = [-1, 1].map((s) => {
      const r = new THREE.RingGeometry(0.004, 0.155, 24, 12).rotateY((s * Math.PI) / 2).translate(s * 0.475, 0, 0);
      r.scale(1, 0.93, 1);
      return plain(colorize(r, (x, y, z, c) => {
        const rr = Math.hypot(y, z) + 0.004 * Math.atan2(z, y);
        c.setRGB(0.18, 0.13, 0.085).multiplyScalar(Math.sin(rr * 125) > 0.1 ? 1 : 0.5);
      }));
    });
    const side = plain(g);
    g = mergeGeometries([side, ...ends]);
    side.dispose();
    for (const q of ends) q.dispose();
    g.rotateY(0.5).translate(...W(-4.7, ground(-4.7, -3.4) + 0.14, -3.4));
    props.push(g);
    blob(-4.7, -3.4, 0.62, 0.3, 0.5);
  }
  {
    // Staff leaning on the first pole.
    const L = 1.75;
    const sx = p1[0] - 0.55;
    const sz = p1[1] + 0.25;
    const g = new THREE.CylinderGeometry(0.014, 0.018, L, 7).translate(0, L / 2, 0);
    const top = [p1[0] - 0.03, ground(p1[0], p1[1]) + L * 0.93, p1[1] + 0.02];
    const base = [sx, ground(sx, sz), sz];
    const d = new THREE.Vector3(top[0] - base[0], top[1] - base[1], top[2] - base[2]).normalize();
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d));
    g.translate(...W(base[0], base[1], base[2]));
    woods.push(colorize(g, (x, y, z, c) => c.setRGB(0.48, 0.37, 0.25).multiplyScalar(0.9 + 0.12 * Math.sin(y * 37))));
  }
  {
    // Coil of rope on the ground.
    const cx = 2.4;
    const cz = -6.3;
    const gy = ground(cx, cz);
    const pts = [];
    for (let i = 0; i <= 160; i++) {
      const t = i / 160;
      const a = t * TAU * 3.2;
      const r = 0.17 - 0.035 * t + 0.008 * Math.sin(a * 2.3);
      pts.push(new THREE.Vector3(FIRST_CAMP.x + cx + Math.cos(a) * r, gy + 0.008 + 0.011 * Math.floor(t * 3.2) * 0.6 + 0.004 * Math.sin(a), FIRST_CAMP.z + cz + Math.sin(a) * r));
    }
    const g = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 220, 0.0065, 6, false);
    const uv = g.attributes.uv;
    colorize(g, (x, y, z, c, i) => {
      const k = 0.8 + 0.2 * Math.sin((uv.getX(i) * 3.2 / 0.011 + uv.getY(i) * 3) * TAU);
      c.setRGB(0.55 * k, 0.46 * k, 0.33 * k);
    });
    ropes.push(g);
    blob(cx, cz, 0.25);
  }

  // ---- Small cairn of flat stones, and lag stones on the trodden ground
  const cairnArch = archOf(1, 0, 0);
  const lagArch = archOf(2, 1, 0);
  {
    const cx = 5.6;
    const cz = -4.2;
    const n = 6;
    const im = new THREE.InstancedMesh(cairnArch.geometry.clone(), rockMat, n);
    disposables.push(im.geometry);
    const rk = new Float32Array(n * 4);
    let y = ground(cx, cz);
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    for (let i = 0; i < n; i++) {
      const s = 0.42 - i * 0.055;
      const th = cairnArch.height * s * 0.55;
      q.setFromEuler(new THREE.Euler((rand() - 0.5) * 0.12, rand() * TAU, (rand() - 0.5) * 0.12));
      m4.compose(new THREE.Vector3(FIRST_CAMP.x + cx + (rand() - 0.5) * 0.05, y + th * 0.5 - 0.01, FIRST_CAMP.z + cz + (rand() - 0.5) * 0.05), q, new THREE.Vector3(s, s * 0.55, s));
      im.setMatrixAt(i, m4);
      rk.set([PALETTE.camp, ground(cx, cz), th, 0], i * 4);
      y += th * 0.82;
    }
    im.geometry.setAttribute('aRock', new THREE.InstancedBufferAttribute(rk, 4));
    im.castShadow = true;
    im.receiveShadow = true;
    useRockShadows(im, rockMat);
    group.add(im);
    blob(cx, cz, 0.5);
  }
  {
    const n = low ? 18 : 36;
    const im = new THREE.InstancedMesh(lagArch.geometry.clone(), rockMat, n);
    disposables.push(im.geometry);
    const rk = new Float32Array(n * 4);
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    let k = 0;
    for (let tries = 0; tries < 400 && k < n; tries++) {
      const a = rand() * TAU;
      const r = 1.2 + 7 * Math.pow(rand(), 0.8);
      const x = fx + Math.cos(a) * r;
      const z = fz + Math.sin(a) * r;
      // Clear of the props.
      if (Math.hypot(x - mcx, z - mcz) < 1.4 || Math.hypot(x - fx, z - fz) < 1.0) continue;
      const s = 0.04 + 0.12 * Math.pow(rand(), 2);
      const g = ground(x, z);
      q.setFromEuler(new THREE.Euler((rand() - 0.5) * 0.6, rand() * TAU, (rand() - 0.5) * 0.6));
      m4.compose(new THREE.Vector3(FIRST_CAMP.x + x, g - s * 0.25, FIRST_CAMP.z + z), q, new THREE.Vector3(s, s * 0.7, s));
      im.setMatrixAt(k, m4);
      rk.set([PALETTE.camp, g, s * lagArch.height, 0], k * 4);
      k++;
    }
    im.count = k;
    im.geometry.setAttribute('aRock', new THREE.InstancedBufferAttribute(rk, 4));
    im.castShadow = !low;
    im.receiveShadow = true;
    useRockShadows(im, rockMat);
    group.add(im);
  }

  addMesh(mergeGeometries(props.map(plain)), propMat);
  addMesh(mergeGeometries(woods.map(plain)), woodMat);
  addMesh(mergeGeometries(ropes.map(plain)), ropeMat, !low);
  for (const g of [...props, ...woods, ...ropes]) g.dispose();

  return {
    group,
    blobs,
    cloth: { uniforms: clothUniforms },
    dispose() {
      for (const g of disposables) g.dispose();
      ashTex.dispose();
      stainTex.dispose();
      matTex.dispose();
      for (const m of mats) m.dispose();
    },
  };
}

/**
 * v2-props C1.1: relax the shelter cloth over its ridge rope (pure, deterministic). The
 * cloth is a NU x NV grid, `cw` along the ridge and `cd` across it (windward hem at v = 0,
 * ridge at v = vR, lee awning edge at v = 1). Pins: the ridge at the two pole tops, three
 * windward hem ties 0.5 m above the rock and the two lee corners on 1.5 m awning poles, each
 * set a little inside the cloth's rest size so it hangs in scallops; the ridge rests on the
 * sagging rope between the poles. Verlet under gravity and a steady push from the windward
 * side, 80 steps of 5 distance-constraint passes.
 * @param {{NU: number, NV: number, cw: number, cd: number, vR: number, over: number, ll: number,
 *   ridgeAt: (u: number) => number[], ropeSag: (u: number) => number, wv: number[],
 *   ground: (x: number, z: number) => number}} o  local x, z (camp frame), world y
 * @returns {{pos: number[], uv: number[], flap: number[], fold: number[], ties: {wind: number[][], lee: number[][]}}}
 *   pos in world coordinates; ties in camp-local x, z with world y
 */
export function relaxShelterCloth(o) {
  const { NU, NV, cw, cd, vR, over, ll, ridgeAt, ropeSag, wv, ground } = o;
  const W1 = NU + 1;
  const n = W1 * (NV + 1);
  const P = new Float64Array(n * 3);
  const Q = new Float64Array(n * 3);
  const pinned = new Uint8Array(n);
  const jR = Math.round(vR * NV);
  const iA = Math.round((over / cw) * NU);
  const iB = Math.round(((over + ll) / cw) * NU);
  const iM = Math.round((iA + iB) / 2);
  const runW = jR * (cd / NV);
  const runL = (NV - jR) * (cd / NV);
  for (let j = 0; j <= NV; j++) {
    for (let i = 0; i <= NU; i++) {
      const r = ridgeAt(i / NU);
      const gR = ground(r[0], r[2]);
      const k = (j * W1 + i) * 3;
      let x;
      let y;
      let z;
      if (j <= jR) {
        const sin = Math.min(0.95, Math.max(0.2, (r[1] - gR - 0.5) / runW));
        const cos = Math.sqrt(1 - sin * sin);
        const s = (jR - j) * (cd / NV);
        x = r[0] + wv[0] * s * cos;
        z = r[2] + wv[1] * s * cos;
        y = r[1] - s * sin;
      } else {
        const sin = Math.min(0.9, Math.max(0.05, (r[1] - gR - 1.5) / runL));
        const cos = Math.sqrt(1 - sin * sin);
        const s = (j - jR) * (cd / NV);
        x = r[0] - wv[0] * s * cos;
        z = r[2] - wv[1] * s * cos;
        y = r[1] - s * sin;
      }
      P[k] = x;
      P[k + 1] = y;
      P[k + 2] = z;
    }
  }
  const ties = { wind: [], lee: [] };
  const pin = (i, j, x, y, z) => {
    const k = j * W1 + i;
    pinned[k] = 1;
    P[k * 3] = x;
    P[k * 3 + 1] = y;
    P[k * 3 + 2] = z;
  };
  // Ridge at the pole tops.
  for (const i of [iA, iB]) {
    const r = ridgeAt(i / NU);
    pin(i, jR, r[0], r[1], r[2]);
  }
  // Windward hem ties: 4% inside the rest size, 0.5 m above the rock.
  for (const i of [iA, iM, iB]) {
    const k = i * 3;
    const r = ridgeAt(i / NU);
    const x = lerp(r[0], P[k], 0.96);
    const z = lerp(r[2], P[k + 2], 0.96);
    const y = ground(x, z) + 0.5;
    pin(i, 0, x, y, z);
    ties.wind.push([x, y, z]);
  }
  // Lee corners on the awning poles at 1.5 m.
  for (const i of [iA, iB]) {
    const k = (NV * W1 + i) * 3;
    const r = ridgeAt(i / NU);
    const x = lerp(r[0], P[k], 0.95);
    const z = lerp(r[2], P[k + 2], 0.95);
    const y = ground(x, z) + 1.5;
    pin(i, NV, x, y, z);
    ties.lee.push([x, y, z]);
  }
  Q.set(P);
  // Constraints: structural and shear.
  const ru = cw / NU;
  const rv = cd / NV;
  const rd = Math.hypot(ru, rv);
  const ca = [];
  const cr = [];
  for (let j = 0; j <= NV; j++) {
    for (let i = 0; i <= NU; i++) {
      const k = j * W1 + i;
      if (i < NU) ca.push(k, k + 1), cr.push(ru);
      if (j < NV) ca.push(k, k + W1), cr.push(rv);
      if (i < NU && j < NV) ca.push(k, k + W1 + 1, k + 1, k + W1), cr.push(rd, rd);
    }
  }
  const A = Int32Array.from(ca);
  const R = Float64Array.from(cr);
  const g = -9.8 / 3600;
  const push = 0.9 / 3600;
  for (let step = 0; step < 80; step++) {
    const gust = 1 + 0.3 * Math.sin(step * 0.7);
    for (let k = 0; k < n; k++) {
      if (pinned[k]) continue;
      const o3 = k * 3;
      for (let c = 0; c < 3; c++) {
        const p = P[o3 + c];
        P[o3 + c] += (p - Q[o3 + c]) * 0.92;
        Q[o3 + c] = p;
      }
      P[o3 + 1] += g;
      P[o3] -= wv[0] * push * gust;
      P[o3 + 2] -= wv[1] * push * gust;
    }
    for (let pass = 0; pass < 5; pass++) {
      for (let c = 0; c < R.length; c++) {
        const a = A[c * 2];
        const b = A[c * 2 + 1];
        const pa = pinned[a];
        const pb = pinned[b];
        if (pa && pb) continue;
        const dx = P[b * 3] - P[a * 3];
        const dy = P[b * 3 + 1] - P[a * 3 + 1];
        const dz = P[b * 3 + 2] - P[a * 3 + 2];
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-9;
        const f = (d - R[c]) / d;
        const wa = pa ? 0 : pb ? 1 : 0.5;
        const wb = pb ? 0 : pa ? 1 : 0.5;
        P[a * 3] += dx * f * wa;
        P[a * 3 + 1] += dy * f * wa;
        P[a * 3 + 2] += dz * f * wa;
        P[b * 3] -= dx * f * wb;
        P[b * 3 + 1] -= dy * f * wb;
        P[b * 3 + 2] -= dz * f * wb;
      }
      // The ridge row rests on the rope between the poles.
      for (let i = iA + 1; i < iB; i++) {
        const k = (jR * W1 + i) * 3;
        const u = i / NU;
        const ry = ridgeAt(u)[1] - ropeSag(u);
        if (P[k + 1] < ry) P[k + 1] = ry;
      }
    }
  }
  // Clear of the rock.
  for (let k = 0; k < n; k++) {
    const gy = ground(P[k * 3], P[k * 3 + 2]) + 0.03;
    if (P[k * 3 + 1] < gy) P[k * 3 + 1] = gy;
  }
  // Fold weight (compression) and sway weight (distance to the nearest tie).
  const comp = new Float64Array(n);
  const cnt = new Float64Array(n);
  for (let c = 0; c < R.length; c++) {
    const a = A[c * 2];
    const b = A[c * 2 + 1];
    const d = Math.hypot(P[b * 3] - P[a * 3], P[b * 3 + 1] - P[a * 3 + 1], P[b * 3 + 2] - P[a * 3 + 2]);
    const s = (R[c] - d) / R[c];
    comp[a] += s;
    comp[b] += s;
    cnt[a]++;
    cnt[b]++;
  }
  const pins = [];
  for (let k = 0; k < n; k++) if (pinned[k]) pins.push([k % W1, Math.floor(k / W1)]);
  const pos = [];
  const uv = [];
  const flap = [];
  const fold = [];
  for (let j = 0; j <= NV; j++) {
    for (let i = 0; i <= NU; i++) {
      const k = j * W1 + i;
      pos.push(FIRST_CAMP.x + P[k * 3], P[k * 3 + 1], FIRST_CAMP.z + P[k * 3 + 2]);
      uv.push((i / NU) * cw, (j / NV) * cd);
      let dm = Infinity;
      for (const [pi, pj] of pins) dm = Math.min(dm, Math.hypot((i - pi) * ru, (j - pj) * rv));
      // The ridge is held all along by the rope.
      if (j === jR && i > iA && i < iB) dm = Math.min(dm, 0.15);
      flap.push(Math.min(1, dm / 1.4));
      fold.push(Math.min(1, Math.max(0, (comp[k] / Math.max(1, cnt[k])) * 12)));
    }
  }
  return { pos, uv, flap, fold, ties };
}
