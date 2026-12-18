/**
 * One gust field for everything the wind touches (spec item 0): a small tiling texture
 * sampled in wind-aligned coordinates and advected downwind by a CPU-integrated phase. The
 * CPU sampler reads the same bytes with the same bilinear maths as the GPU, so the cloak, the
 * light and the audio move with the band the player can see.
 *
 * Field axes are the prevailing wind (fixed), so the pattern never swings round the world
 * origin when the live wind wanders a few degrees; the advection runs along the same axis.
 * @module world/weatherLook/gustField
 */
import { PREVAILING_WIND } from '../heightfield.js';

/** Gust texture size and periods (m) along and across the wind. */
export const GUST_N = 64;
export const GUST_S = 768;
export const GUST_R = 1536;

const len = Math.hypot(PREVAILING_WIND.x, PREVAILING_WIND.z) || 1;
/** Unit field axis (downwind, xz) and its perpendicular. */
export const FIELD_W = Object.freeze({ x: PREVAILING_WIND.x / len, z: PREVAILING_WIND.z / len });
export const FIELD_P = Object.freeze({ x: -FIELD_W.z, z: FIELD_W.x });

/** Downwind and crosswind coordinates of a world point. */
export function fieldCoords(x, z) {
  return { s: x * FIELD_W.x + z * FIELD_W.z, r: x * FIELD_P.x + z * FIELD_P.z };
}

const sat = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const smoothstep = (a, b, x) => {
  const t = sat((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/**
 * Bilinear sample of an R8 tiling texture exactly as WebGL does with LinearFilter and
 * RepeatWrapping.
 * @param {Uint8Array} bytes
 * @param {number} n size
 * @param {number} u
 * @param {number} v
 * @returns {number} 0..1
 */
export function sampleR8(bytes, n, u, v) {
  const tx = u * n - 0.5;
  const ty = v * n - 0.5;
  const ix = Math.floor(tx);
  const iy = Math.floor(ty);
  const fx = tx - ix;
  const fy = ty - iy;
  const x0 = ((ix % n) + n) % n;
  const y0 = ((iy % n) + n) % n;
  const x1 = (x0 + 1) % n;
  const y1 = (y0 + 1) % n;
  const a = bytes[y0 * n + x0];
  const b = bytes[y0 * n + x1];
  const c = bytes[y1 * n + x0];
  const d = bytes[y1 * n + x1];
  return (a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy) / 255;
}

/**
 * Gust value 0..1 at a world point for the current phase (the GLSL `gustAt` twin).
 * @param {Uint8Array} bytes gust texture
 * @param {number} x
 * @param {number} z
 * @param {number} phase metres advected downwind (wrapped at GUST_S)
 */
export function gustAt(bytes, x, z, phase) {
  const { s, r } = fieldCoords(x, z);
  return smoothstep(0.3, 0.78, sampleR8(bytes, GUST_N, (s - phase) / GUST_S, r / GUST_R));
}

/** Gust band speed (m/s) for wind strength 0..1. */
export const gustSpeed = (w) => 10 + 12 * w;

/**
 * Advance a phase by `speed * dt` and wrap it at `period` (never `time * speed`).
 * @returns {number}
 */
export function advancePhase(phase, speed, dt, period) {
  const p = phase + speed * dt;
  return p - Math.floor(p / period) * period;
}

/** GLSL twin of `gustAt` (needs uGustTex, uFlowGust, uGustHold and `fieldSR`). */
export const GUST_GLSL = /* glsl */ `
float gustAt( vec2 xz ) {
	if ( uGustHold >= 0.0 ) return uGustHold;
	vec2 sr = fieldSR( xz );
	float g = texture( uGustTex, vec2( ( sr.x - uFlowGust ) / ${GUST_S.toFixed(1)}, sr.y / ${GUST_R.toFixed(1)} ) ).r;
	return smoothstep( 0.30, 0.78, g );
}
`;
