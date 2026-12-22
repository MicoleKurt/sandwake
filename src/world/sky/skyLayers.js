/**
 * Sky layers for the dome (look-terrain T2): a horizon dust band (all tiers, ALU only) and
 * high cloud (Medium: one cirrus layer; High and Ultra: cirrus plus puffs and sun-side
 * lighting; Low: none, no texture fetch). sky.js includes `SKY_LAYERS_GLSL`, calls
 * `skyDustBand()` after the gradient and `skyClouds()` before the bodies, merges `uniforms`
 * and calls `update()` once per frame.
 *
 * The cloud tile (512 x 512 RGBA, cloudBake.js) is baked once in a worker. Two scales that
 * share no common factor (0.045 and 0.11, the second turned 0.5 rad) so the tile never shows
 * as a pattern; offsets drift along the wind; daily cover 0.26-0.40, eased.
 * @module world/sky/skyLayers
 */
import * as THREE from 'three';
import { bakeCloudRows, finishCloudTile } from './cloudBake.js';

const TILE = 512;
const SEED = 0x5c1d;

/** Quality name -> SKY_CLOUD define (0 none, 1 cirrus, 2 cirrus + puffs + lighting). */
export const CLOUD_TIER = { low: 0, medium: 1, high: 2, ultra: 2 };

export const SKY_LAYERS_GLSL = /* glsl */ `
uniform sampler2D uCloud;
uniform vec4 uCloudOff;
uniform float uCover;
uniform float uCloudOn;
uniform float uDust;
// Periodic 1D noise around the compass (no seam at +-pi).
float skyAzNoise( float az ) {
	return 0.5 * sin( 3.0 * az + 1.3 ) + 0.3 * sin( 7.0 * az + 4.1 ) + 0.2 * sin( 13.0 * az + 0.7 );
}
// Horizon dust band: a pale warm layer in the lowest ~2 degrees, thicker in some azimuths.
vec3 skyDustBand( vec3 sky, vec3 rd, vec3 hor ) {
	float y = rd.y;
	vec3 dustCol = hor * vec3( 1.10, 1.04, 0.94 ) * 1.08;
	float band = exp( - max( y, 0.0 ) / 0.012 ) * uDust;
	sky = mix( sky, dustCol, clamp( 0.35 * band * mix( 1.0, 0.6, smoothstep( 0.1, 0.4, uSunDir.y ) ), 0.0, 0.8 ) );
	float az = atan( rd.z, rd.x );
	float thin = smoothstep( 0.035, 0.02, y ) * 0.12 * ( 1.0 + 0.4 * skyAzNoise( az ) );
	return mix( sky, dustCol, thin );
}
vec2 sunXZc( vec3 s ) {
	return s.xz / max( length( s.xz ), 1e-3 );
}
// High cloud: returns rgb in .xyz and coverage (alpha, <= 0.75) in .w.
vec4 skyClouds( vec3 rd, vec3 hor, vec3 sunDir, vec3 sunRad, vec3 zenith, vec3 mid, float mup, float storm ) {
#if SKY_CLOUD > 0
	if ( uCloudOn < 0.5 || rd.y < 0.02 ) return vec4( 0.0 );
	vec2 p = rd.xz / ( rd.y + 0.10 );
	// Cirrus read in a frame turned 30 deg (prevailing wind) and stretched along it a further
	// 3.5:1 over the bake's own 6:1, so the shapes are long streaks, not lens blobs.
	vec2 pw = vec2( 0.866 * p.x + 0.5 * p.y, -0.5 * p.x + 0.866 * p.y );
	// Review 1: 0.03 (was 0.02): at 21:1 the streaks ran the whole sky as parallel arcs.
	vec2 uv1 = pw * vec2( 0.03, 0.07 ) + uCloudOff.xy;
	float c2 = cos( 0.5 ), s2 = sin( 0.5 );
	vec2 uv2 = vec2( c2 * p.x - s2 * p.y, s2 * p.x + c2 * p.y ) * 0.11 + uCloudOff.zw;
	vec4 t1 = texture2D( uCloud, uv1 );
	// Review 1: the second read is on Medium too: its coverage (A, unstretched, turned) breaks
	// the streaks into patches; the fine fbm (B) of the streak read gives them fibres along
	// their length; the threshold is narrower, so the patches have edges, not smears.
	vec4 t2 = texture2D( uCloud, uv2 );
	float d = t1.r * 0.78 + ( t1.b - 0.5 ) * 0.3;
	// Review 2: Medium mixes in the same puff / coverage read as High (only the fine erosion
	// below is High-only), so its streaks break into patches instead of one ruled band.
	d = d * 0.75 + t2.g * 0.25 + ( t2.b - 0.5 ) * 0.12;
	float cov = t2.a;
	d *= 0.45 + 0.95 * cov;
#if SKY_CLOUD > 1
	// High: edges eroded by a fine read (3.7x the puff scale), so a patch has a ragged rim and
	// wisps instead of a blurred outline.
	float er = texture2D( uCloud, uv2 * 3.7 + 0.21 ).b;
	d -= ( 1.0 - er ) * 0.16 * ( 1.0 - smoothstep( 0.55, 0.95, d ) );
#endif
	float cover = smoothstep( 1.0 - uCover - 0.3, 1.0 - uCover + 0.0, d ) * smoothstep( 0.03, 0.16, rd.y );
	// The glare right around a low sun burns through thin cloud (a few degrees: the shafts
	// march there and must not turn cloud edges into strokes on the sand).
	cover *= 1.0 - smoothstep( 0.95, 0.995, dot( rd, sunDir ) ) * ( 1.0 - smoothstep( 0.17, 0.42, sunDir.y ) );
	float lit = 0.75;
#if SKY_CLOUD > 1
	vec2 sunXZ = sunDir.xz / max( length( sunDir.xz ), 1e-3 );
	float dS = texture2D( uCloud, uv1 + sunXZ * 0.012 ).r;
	lit = clamp( 0.5 + ( d - dS ) * 2.0, 0.0, 1.0 );
#endif
	vec3 col = sunRad * 0.16 * mix( 0.6, 1.0, lit ) + mid * 0.45 + sunRad * 0.25 * pow( mup, 8.0 );
	// Forward scatter: thin cloud near the sun glows in the sun-side horizon colour, also just
	// after sunset (dark streaks against a bright glow would feed the sun shafts as strokes).
	// Low sun: the cloud base is lit from below in the key colour (amber, then pink); after
	// sunset the streaks fall darker than the ember sky behind them.
	float lowSun = ( 1.0 - smoothstep( 0.06, 0.38, sunDir.y ) ) * smoothstep( -0.10, -0.01, sunDir.y );
	float dusk = smoothstep( 0.02, -0.07, sunDir.y );
	col = mix( col, hor * 1.15, 0.85 * pow( mup, 5.0 ) * ( 1.0 - dusk ) );
	col += sunRad * 0.22 * lowSun * pow( 1.0 - rd.y, 3.0 ) * ( 0.6 + 0.4 * lit ) * ( 1.0 - dusk );
	col *= mix( 1.0, 0.55, dusk * ( 1.0 - uNight ) );
	// v2-terrain K5: at night thin cloud hides the stars and does not glow: darker than the
	// sky, lit only a little on the planet's side. Cover is thinner at night.
	float plS = pow( max( dot( rd, uPlanet ), 0.0 ), 4.0 );
	col = mix( col, zenith * 0.78 + vec3( 0.010, 0.012, 0.018 ) * plS * ( 0.6 + 0.4 * lit ), uNight );
	cover *= 1.0 - 0.5 * uNight;
	float aCi = cover * 0.75;

	// v2-terrain K3 (review 2): fair-weather cumulus below the cirrus: a lower layer (stronger
	// perspective), puffs from the Worley channel grouped by the coverage channel. Each cloud
	// has a flat base (density drops sharply on its horizon side, shaded blue-grey), a lit
	// side toward the sun and a shaded side away from it. Medium reads the same coverage as
	// High without the fine erosion.
	vec4 cu = vec4( 0.0 );
	if ( rd.y > 0.035 ) {
		vec2 pc = rd.xz / ( rd.y + 0.14 );
		// World-anchored (K4): the layer is a plane ~2 km up, so the cloud seen in a direction
		// is the one whose shadow the terrain shader draws (same formula in sandMaterial.js),
		// and clouds keep their place over the land as the Caller moves.
		vec2 uvc = pc * 0.16 + cameraPosition.xz * ( 0.16 / 2000.0 ) + uCloudOff.zw * 0.8 + vec2( 0.31, 0.47 );
		float cw = texture2D( uCloud, uvc ).g;
		float cc = texture2D( uCloud, uvc * 0.29 + vec2( 0.61, 0.13 ) ).a;
		// A flat base: the density one step lower in the sky (outward on the plane) cuts the
		// puff, so the cloud ends in a level line on its horizon side.
		vec2 outw = pc / max( length( pc ), 1e-3 );
		float cwB = texture2D( uCloud, uvc + outw * 0.035 ).g;
		float dc = cw * ( 0.35 + 0.9 * cc );
		float thr = 0.97 - 0.9 * uCover;
		// Billowed rims: a finer fbm read only near the edge band (cauliflower outline instead
		// of a smooth lens).
		// v2-join: the same read's small puffs (G) heap the outline and shade the body (lobe), so
		// a cloud is a pile of billows, not a smooth two-tone lens.
		float lobe = 0.0;
#if SKY_CLOUD > 1
		if ( dc > thr - 0.25 ) {
			vec4 cf = texture2D( uCloud, uvc * 3.3 + 0.17 );
			lobe = ( cf.g - 0.5 ) * 0.75 + ( cf.b - 0.5 ) * 0.9;
			dc += lobe * 0.34 * ( 1.0 - smoothstep( thr + 0.1, thr + 0.45, dc ) );
		}
#else
		// Medium: the billow from the cirrus read's fine fbm (no extra fetch).
		lobe = ( t1.b - 0.5 ) * 0.9;
		dc += lobe * 0.24;
#endif
		float aCu = smoothstep( thr, thr + 0.12, dc ) * smoothstep( thr - 0.05, thr + 0.1, cwB * ( 0.35 + 0.9 * cc ) + 0.04 );
		// Fair-weather cumulus are a daytime cloud: they thin out through dusk and are gone at
		// night (the dark night cirrus stays).
		aCu *= smoothstep( 0.035, 0.12, rd.y ) * ( 1.0 - 0.75 * dusk ) * ( 1.0 - uNight );
		if ( aCu > 0.002 ) {
			// Lit side: density toward the sun is lower than here -> facing the sun.
			float dSun = texture2D( uCloud, uvc + sunXZc( sunDir ) * 0.03 ).g;
			float side = clamp( 0.56 + ( cw - dSun ) * 2.2 + lobe * 1.25, 0.0, 1.0 );
			// Base: near the level bottom edge, shaded.
			float base = 1.0 - smoothstep( 0.0, 0.12, cwB - thr + 0.02 );
			// v2-join: water cloud in shade is a pale grey-violet, never bluer or darker than the
			// sky behind it (it was 0.95 of a mostly zenith blue: every cloud had a navy twin).
			// v2-light 8a: a white cloud in this sun is about 0.25 of the sun's irradiance (it was lit
			// four times too weakly and came out darker than the sky behind it).
			vec3 shade = mid * 0.75 + sunRad * 0.05;
			shade = mix( vec3( dot( shade, vec3( 0.2126, 0.7152, 0.0722 ) ) ), shade, 0.6 );
			vec3 litC = sunRad * 0.24 + mid * 0.25;
			litC = mix( litC, vec3( dot( litC, vec3( 0.2126, 0.7152, 0.0722 ) ) ), 0.35 );
			vec3 cuc = mix( shade, litC, side * ( 1.0 - 0.6 * base ) * smoothstep( -0.05, 0.12, sunDir.y ) );
			cuc = mix( cuc, shade * 0.9, 0.5 * base );
			// Low sun: warm lit sides; after sunset dark against the glow; at night dark.
			cuc += sunRad * 0.035 * ( 1.0 - smoothstep( 0.06, 0.38, sunDir.y ) ) * side;
			cuc += sunRad * 0.5 * pow( mup, 12.0 ) * ( 1.0 - smoothstep( thr, thr + 0.35, dc ) );
			cuc *= mix( 1.0, 0.5, dusk * ( 1.0 - uNight ) );
			cuc = mix( cuc, zenith * 0.7, uNight );
			cu = vec4( cuc, aCu * 0.92 );
		}
	}
	// Cumulus over cirrus.
	vec3 outC = mix( col * aCi, cu.rgb, cu.a );
	float outA = cu.a + aCi * ( 1.0 - cu.a );
	return vec4( outC / max( outA, 1e-4 ), outA * ( 1.0 - storm ) );
#else
	return vec4( 0.0 );
#endif
}
`;

function hash1(n) {
  let h = Math.imul(n | 0, 2654435761) ^ 0x5bd1e995;
  h = Math.imul(h ^ (h >>> 15), 2246822519);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

/** Daily cloud cover for day index `day`. */
export function coverForDay(day) {
  return 0.26 + 0.14 * hash1(day * 7919 + 13);
}

/**
 * @param {{ quality: { name: string } }} ctx
 */
export function createSkyLayers(ctx) {
  const tex = new THREE.DataTexture(new Uint8Array(4 * 4), 2, 2, THREE.RGBAFormat);
  tex.needsUpdate = true;
  const uniforms = {
    uCloud: { value: tex },
    uCloudOff: { value: new THREE.Vector4(0.13, 0.71, 0.37, 0.29) },
    uCover: { value: coverForDay(0) },
    uCloudOn: { value: 0 },
    uDust: { value: 1 },
  };
  let baking = false;
  let baked = false;
  let worker = null;
  let disposed = false;

  function upload(data) {
    if (disposed) return;
    const t = new THREE.DataTexture(data, TILE, TILE, THREE.RGBAFormat);
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.colorSpace = THREE.NoColorSpace;
    t.needsUpdate = true;
    uniforms.uCloud.value = t;
    tex.dispose();
    uniforms.uCloudOn.value = 1;
    baked = true;
  }

  /** Main-thread fallback: rows in slices of at most ~25 ms. */
  function bakeSliced() {
    const raw = new Float32Array(TILE * TILE * 4);
    let row = 0;
    const step = () => {
      if (disposed) return;
      const t0 = performance.now();
      while (row < TILE && performance.now() - t0 < 25) {
        bakeCloudRows(raw, TILE, SEED, row, Math.min(TILE, row + 8));
        row += 8;
      }
      if (row < TILE) setTimeout(step, 0);
      else upload(finishCloudTile(raw, TILE));
    };
    setTimeout(step, 0);
  }

  function startBake() {
    if (baking || baked) return;
    baking = true;
    try {
      worker = new Worker(new URL('./cloudBake.worker.js', import.meta.url), { type: 'module' });
      worker.onmessage = (ev) => {
        upload(ev.data.data);
        worker.terminate();
        worker = null;
      };
      worker.onerror = () => {
        worker?.terminate();
        worker = null;
        bakeSliced();
      };
      worker.postMessage({ size: TILE, seed: SEED });
    } catch {
      bakeSliced();
    }
  }

  let day = 0;
  let lastT = -1;
  let wind = 0;
  return {
    uniforms,
    /** SKY_CLOUD define for the current tier. */
    tier() {
      return CLOUD_TIER[ctx.quality.name] ?? 1;
    },
    /**
     * @param {number} dt
     * @param {number} t day fraction
     * @param {number} betaDust
     * @param {{x: number, y: number}} windDir unit xz
     * @param {number} windStrength 0..1
     */
    update(dt, t, betaDust, windDir, windStrength) {
      if (this.tier() > 0) startBake();
      if (lastT >= 0 && t < lastT - 0.5) day++;
      lastT = t;
      // New cover each day, eased over about a minute.
      const target = coverForDay(day);
      uniforms.uCover.value += (target - uniforms.uCover.value) * (1 - Math.exp(-dt / 20));
      // Drift along the wind at 2-5% of the tile per minute (both layers, different rates).
      wind += (dt / 60) * (0.02 + 0.03 * Math.min(1, Math.max(0, windStrength)));
      const o = uniforms.uCloudOff.value;
      o.set(0.13 - windDir.x * wind, 0.71 - windDir.y * wind, 0.37 - windDir.x * wind * 1.6, 0.29 - windDir.y * wind * 1.6);
      uniforms.uDust.value = Math.min(2.0, Math.max(0.6, betaDust / 1.2e-4));
    },
    dispose() {
      disposed = true;
      worker?.terminate();
      uniforms.uCloud.value.dispose();
    },
  };
}
