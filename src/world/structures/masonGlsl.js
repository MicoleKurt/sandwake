/**
 * Shader helpers for the masonry texture array (masonTex.js), shared by the spire stone and
 * the buildings. All slopes are returned in the frame of the uv handed in, metres per metre.
 * @module world/structures/masonGlsl
 */
export const MASON_GLSL = /* glsl */ `
uniform highp sampler2DArray uMason;
// One read of a masonry layer: xy slope, z tone (0.5 neutral), w cavity (1 open).
vec4 swMason( vec2 uv, float layer, float invTile ) {
	vec4 m = texture( uMason, vec3( uv * invTile, layer ) );
	m.xy = ( m.xy - 0.50196 ) * 2.008;
	m.xy *= abs( m.xy ) * 2.0;
	return m;
}
// The same turned by an angle in the surface (tool marks run their own way on every stone).
vec4 swMasonTurned( vec2 uv, float layer, float invTile, float a ) {
	float c = cos( a ), s = sin( a );
	vec4 m = swMason( vec2( c * uv.x + s * uv.y, - s * uv.x + c * uv.y ), layer, invTile );
	m.xy = vec2( c * m.x - s * m.y, s * m.x + c * m.y );
	return m;
}
// Tangent-frame bump from a slope: st are the surface coordinates in metres.
vec3 swSlopeNormal( vec3 N0, vec3 viewPos, vec2 st, vec2 g ) {
	vec3 q0 = dFdx( viewPos );
	vec3 q1 = dFdy( viewPos );
	vec2 st0 = dFdx( st );
	vec2 st1 = dFdy( st );
	vec3 q1p = cross( q1, N0 );
	vec3 q0p = cross( N0, q0 );
	vec3 T = q1p * st0.x + q0p * st1.x;
	vec3 B = q1p * st0.y + q0p * st1.y;
	float det = max( dot( T, T ), dot( B, B ) );
	float sc = det == 0.0 ? 0.0 : inversesqrt( det );
	return normalize( N0 - ( T * g.x + B * g.y ) * sc );
}
`;
