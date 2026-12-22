/**
 * The camera's tone curve (docs/notes/v2-light.md, step 1): a soft toe, a straight middle and a
 * long shoulder, mixed 55 / 45 between per-channel and hue-keeping so sand stays sand-coloured and
 * shade stays open. Very bright light still burns to white. Pure module: post.js builds its shader
 * from `FILM_GLSL`, the tests run `film()`; both read the same constants.
 * @module fx/film
 */

/** A slope, M toe length, C toe power, L0 straight length, S0 / S1 shoulder start, K shoulder rate. */
export const FILM = { A: 1.05, M: 0.2, C: 1.1, L0: 0.24381, S0: 0.44381, S1: 0.456, K: 1.930147 };
/** Share of the hue-keeping curve. */
export const FILM_KEEP = 0.45;

const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** One channel. @param {number} x exposed linear value */
export function film1(x) {
  const { A, M, C, L0, S0, S1, K } = FILM;
  const w0 = 1 - smoothstep(0, M, x);
  const w2 = x >= M + L0 ? 1 : 0;
  const T = M * Math.pow(Math.max(x, 0) / M, C);
  const S = 1 - (1 - S1) * Math.exp(-K * (x - S0));
  return T * w0 + (M + A * (x - M)) * (1 - w0 - w2) + S * w2;
}

/**
 * Exposed linear colour to display-linear 0..1.
 * @param {number[]} c linear rgb times exposure
 * @returns {number[]}
 */
export function film(c) {
  const l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const fl = film1(l);
  const hot = 0.6 * smoothstep(1.2, 6, l);
  return c.map((v) => {
    const o = film1(v) * (1 - FILM_KEEP) + v * (fl / Math.max(l, 1e-5)) * FILM_KEEP;
    return Math.min(1, Math.max(0, o + (fl - o) * hot));
  });
}

const g = (v) => v.toFixed(6);

/** `vec3 swFilm( vec3 exposed )` */
export const FILM_GLSL = /* glsl */ `
vec3 swFilm3( vec3 x ) {
	vec3 w0 = 1.0 - smoothstep( 0.0, ${g(FILM.M)}, x );
	vec3 w2 = step( ${g(FILM.M + FILM.L0)}, x );
	vec3 T = ${g(FILM.M)} * pow( max( x, 0.0 ) / ${g(FILM.M)}, vec3( ${g(FILM.C)} ) );
	vec3 S = 1.0 - ${g(1 - FILM.S1)} * exp( ${g(-FILM.K)} * ( x - ${g(FILM.S0)} ) );
	return T * w0 + ( ${g(FILM.M)} + ${g(FILM.A)} * ( x - ${g(FILM.M)} ) ) * ( 1.0 - w0 - w2 ) + S * w2;
}
vec3 swFilm( vec3 c ) {
	float l = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
	float fl = swFilm3( vec3( l ) ).x;
	vec3 o = mix( swFilm3( c ), c * ( fl / max( l, 1e-5 ) ), ${g(FILM_KEEP)} );
	return clamp( mix( o, vec3( fl ), 0.6 * smoothstep( 1.2, 6.0, l ) ), 0.0, 1.0 );
}
`;
