/**
 * Oasis water look (docs/specs/scenery-realism.md P6), GLSL helpers included by
 * dressing.js's WATER_FRAG with small edits there:
 *  - `owRuffle`: a wind-patch mask (low-frequency noise drifting with the wind) that
 *    switches the ripple slope between smooth, mirror-like areas and ruffled ones
 *    (x0.3 .. x1.9, so about 0.09 at the default wind near the camera);
 *  - `owBody` (v2-props W1.2): the bed (`owBed`: ripples, stones, silt) absorbed along the
 *    sun and view paths per channel, plus a grey-green in-scatter;
 *  - the white scum band is gone (v2-props W1.4).
 * All ALU (no new fetch), on every tier.
 * @module world/props/oasisLook
 */
export const OASIS_WATER_PARS = /* glsl */ `
float owH( vec2 p ) { return fract( sin( dot( p, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 ); }
float owN( vec2 p ) {
	vec2 i = floor( p ), f = fract( p );
	vec2 u = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( owH( i ), owH( i + vec2( 1.0, 0.0 ) ), u.x ), mix( owH( i + vec2( 0.0, 1.0 ) ), owH( i + 1.0 ), u.x ), u.y );
}
float owRuffleMask( vec2 p, float t, vec2 wind ) {
	vec2 q = p - wind * t * 1.2;
	float n = owN( q / 23.0 ) * 0.65 + owN( q / 9.0 + 5.3 ) * 0.35;
	return smoothstep( 0.38, 0.62, n );
}
float owRuffle( vec2 p, float t, vec2 wind ) {
	return mix( 0.3, 1.9, owRuffleMask( p, t, wind ) );
}
// v2-props W1.2: the bed seen through the water. Sand ripples (analytic, 0.35-0.6 m), a few
// dark stones, a greenish silt patch; light absorbed per metre along the sun path down and
// the view path up (red first), plus a grey-green in-scatter growing with the view path.
vec3 owBed( vec2 p, float depth, vec3 land ) {
	// (v2-props W1: direction and wavelength warped at low frequency, faded with depth, so
	// the bed ripples do not beat with the surface ripples into a woven grid.)
	float ra = 0.35 * ( owN( p * 0.09 + 1.3 ) - 0.5 ) * 6.2832;
	vec2 rd = mat2( cos( ra ), -sin( ra ), sin( ra ), cos( ra ) ) * vec2( 11.3, 4.1 ) * ( 0.8 + 0.4 * owN( p * 0.13 + 5.1 ) );
	float rip = sin( dot( p, rd ) + 3.0 * owN( p * 0.7 ) ) * 0.5 + 0.5;
	vec3 c = land * ( 1.0 + ( 0.12 * rip - 0.06 ) * ( 1.0 - smoothstep( 0.15, 0.8, depth ) ) );
	float st = smoothstep( 0.84, 0.9, owN( p * 1.9 + 3.1 ) ) * smoothstep( 0.55, 0.65, owN( p * 0.31 ) );
	c = mix( c, land * vec3( 0.62, 0.58, 0.54 ), st * 0.7 );
	float silt = smoothstep( 0.45, 0.7, owN( p * 0.12 + 7.7 ) ) * smoothstep( 0.2, 0.7, depth );
	return mix( c, land * vec3( 0.55, 0.6, 0.45 ), silt * 0.6 );
}
vec3 owBody( float depth, float path, vec2 p, vec3 land, vec3 light ) {
	const vec3 absorb = vec3( 0.45, 0.09, 0.06 );
	vec3 bed = owBed( p, depth, land ) * light * exp( -absorb * ( depth + path ) * 2.2 );
	vec3 scat = vec3( 0.10, 0.19, 0.16 ) * light * ( 1.0 - exp( -0.3 * path ) ) * 0.42;
	return bed * exp( -0.18 * path ) + scat;
}
`;
