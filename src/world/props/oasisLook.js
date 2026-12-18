/**
 * Oasis water look (docs/specs/scenery-realism.md P6), GLSL helpers included by
 * dressing.js's WATER_FRAG with small edits there:
 *  - `owRuffle`: a wind-patch mask (low-frequency noise drifting with the wind) that
 *    switches the ripple slope between smooth, mirror-like areas and ruffled ones
 *    (x0.3 .. x1.9, so about 0.09 at the default wind near the camera);
 *  - `owBody`: shallow tint, the bed's sand colour absorbed as exp(-depth * (1.9, 0.9, 0.6)),
 *    so the edge is warm, then green, then dark;
 *  - `owScum`: a thin pale line of scum along the shore, broken by noise.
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
vec3 owBody( float depth, vec3 land ) {
	vec3 shallow = land * exp( -depth * vec3( 1.9, 0.9, 0.6 ) );
	vec3 deep = mix( vec3( 0.231, 0.290, 0.227 ), vec3( 0.055, 0.102, 0.094 ), 1.0 - exp( -depth * 1.2 ) );
	return mix( shallow, deep, smoothstep( 0.15, 1.6, depth ) );
}
vec3 owScum( vec3 col, float depth, vec2 p, vec3 sunColor, vec3 sunDir, vec3 ambient ) {
	float band = smoothstep( 0.004, 0.012, depth ) * ( 1.0 - smoothstep( 0.02, 0.04, depth ) );
	float broken = smoothstep( 0.35, 0.65, owN( p * 2.3 ) * 0.7 + owN( p * 9.0 ) * 0.3 );
	vec3 pale = vec3( 0.82, 0.8, 0.72 ) * ( sunColor * max( sunDir.y, 0.05 ) * 0.5 + ambient * 0.45 );
	return mix( col, pale, band * broken * 0.75 );
}
`;
