/**
 * Post-processing chain (realism bible section 7). The scene always renders into a
 * half-float HDR target; tone mapping and sRGB encoding happen exactly once, here:
 *
 *   RenderPass (HDR + depth, MSAA on High/Ultra)
 *   -> AO (High+: 12/16 samples; off below High)             texture only, no swap
 *   -> Sun shafts (High+, only with a low sun near the frame) texture only, no swap
 *   -> Bloom (Medium+, threshold on lum * exposure, sun and speculars only)
 *   -> Tone pass: heat shimmer (High+), AO, shafts, exposure, the film curve (fx/film.js),
 *      black-level lift, time-of-day grade, sRGB encode, and - when no FXAA
 *      follows - vignette, grain and dither
 *   -> [FXAA on encoded colour (Medium/Low)] -> [vignette, grain, dither]
 *
 * Materials never tone map themselves: while rendering into a render target three.js skips
 * `toneMapping` and the output colour-space conversion, so there is no double tone mapping or
 * double sRGB. Exposure comes from the sky's fixed table (`renderer.toneMappingExposure`).
 * The post system is last in the frame: its update() draws the frame.
 * @module fx/post
 */
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { FXAAShader } from 'three/addons/shaders/FXAAShader.js';
import { AOPass } from './ao.js';
import { ShaftsPass } from './shafts.js';
import { gradeFor } from './grade.js';
import { FILM_GLSL } from './film.js';
import { SAND_ALBEDO, luminance } from '../world/lightTable.js';

const SAND_LUM = luminance(SAND_ALBEDO);
/** @param {THREE.Color} c */
const lum = (c) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;

const VERT = /* glsl */ `
varying vec2 vUv;
void main() {
	vUv = uv;
	gl_Position = vec4( position.xy, 0.0, 1.0 );
}
`;

const FINISH_FN = /* glsl */ `
uniform vec2 uRes;
uniform float uTime;
uniform float uVignette;
uniform float uGrain;
float swHash12( vec2 p ) {
	vec3 p3 = fract( vec3( p.xyx ) * 0.1031 );
	p3 += dot( p3, p3.yzx + 33.33 );
	return fract( ( p3.x + p3.y ) * p3.z );
}
// Display-referred finishing: vignette (<= 18% at the corners), luminance grain that is
// stronger in the shadows, and a +-0.5/255 dither floor that kills sky banding.
vec3 swFinish( vec3 c, vec2 uv ) {
	float r = length( uv * 2.0 - 1.0 );
	c *= 1.0 - uVignette * smoothstep( 0.55, 1.25, r );
	float l = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
	vec2 gp = floor( uv * uRes ) + floor( uTime * 24.0 ) * vec2( 17.0, 59.0 );
	float n = swHash12( gp ) + swHash12( gp + 0.37 ) - 1.0; // triangular -1..1
	float amp = max( uGrain * mix( 1.6, 1.0, smoothstep( 0.05, 0.4, l ) ) * ( 1.0 - smoothstep( 0.7, 1.0, l ) ), 0.5 / 255.0 );
	return c + n * amp;
}
`;

const TONE_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tDiffuse;
uniform sampler2D tDepth;
uniform sampler2D tAO;
uniform sampler2D tShafts;
uniform mat4 uProjInv;
uniform float uExposure;
uniform float uAO;          // AO strength (0 = off)
uniform float uAmbFrac;     // sky's share of the light on sunlit flat ground
uniform float uShadeLum;    // exposed luminance of shaded sand
uniform float uShafts;      // shaft strength (0 = off)
uniform vec3 uShaftCol;
uniform float uShimmer;     // heat shimmer strength (0 = off)
uniform float uSat;
uniform float uContrast;    // look-terrain T9: noon S-curve amount
uniform vec3 uShadowTint;
uniform vec3 uHighTint;
uniform vec3 uStormTint;
uniform float uStorm;
uniform float uFinish;      // 1 = this pass also applies vignette + grain
varying vec2 vUv;
${FINISH_FN}

float swViewDist( vec2 uv ) {
	float d = texture2D( tDepth, uv ).r;
	#ifdef USE_REVERSED_DEPTH_BUFFER
		if ( d <= 0.0 ) return 1e6;
		vec4 c = vec4( uv * 2.0 - 1.0, d, 1.0 );
	#else
		if ( d >= 1.0 ) return 1e6;
		vec4 c = vec4( vec3( uv, d ) * 2.0 - 1.0, 1.0 );
	#endif
	vec4 v = uProjInv * c;
	return -v.z / v.w;
}

float swNoise( vec2 p ) {
	vec2 i = floor( p );
	vec2 f = fract( p );
	f = f * f * ( 3.0 - 2.0 * f );
	float a = swHash12( i );
	float b = swHash12( i + vec2( 1.0, 0.0 ) );
	float c = swHash12( i + vec2( 0.0, 1.0 ) );
	float d = swHash12( i + vec2( 1.0, 1.0 ) );
	return mix( mix( a, b, f.x ), mix( c, d, f.x ), f.y );
}

${FILM_GLSL}vec3 swLinearToSRGB( vec3 c ) {
	return mix( c * 12.92, 1.055 * pow( c, vec3( 1.0 / 2.4 ) ) - 0.055, step( vec3( 0.0031308 ), c ) );
}

void main() {
	vec2 uv = vUv;
	// Heat shimmer (high sun only): distort far, near-horizontal pixels by <= 2 px, mostly vertical.
	if ( uShimmer > 0.0 ) {
		float dist = swViewDist( uv );
		float mask = smoothstep( 150.0, 600.0, dist ) * ( dist < 1e5 ? 1.0 : 0.0 );
		if ( mask > 0.0 ) {
			vec2 o = ( vec2( swNoise( uv * vec2( 40.0, 120.0 ) + uTime * vec2( 0.3, 1.7 ) ), swNoise( uv * vec2( 40.0, 120.0 ) + 7.3 + uTime * vec2( 0.4, 1.9 ) ) ) - 0.5 );
			uv += o * vec2( 0.0004, 0.0018 ) * mask * uShimmer;
		}
	}
	vec3 hdr = texture2D( tDiffuse, uv ).rgb;
	float lumE = dot( hdr, vec3( 0.2126, 0.7152, 0.0722 ) ) * uExposure;
	if ( uAO > 0.0 ) {
		float ao = texture2D( tAO, vUv ).r;
		// v2-light step 5: occlusion of the sky's light. Full in shade (where contact was missing),
		// only the sky's share in the sun; light that does reach a crease has bounced off warm sand.
		float lit = smoothstep( 1.3, 2.4, lumE / max( uShadeLum, 1e-4 ) );
		float w = min( uAO, 1.0 ) * mix( 1.0, max( uAmbFrac, 0.35 ), lit ) * smoothstep( 0.004, 0.02, lumE );
		hdr *= mix( vec3( 1.0 ), pow( vec3( max( ao, 0.35 ) ), vec3( 0.88, 1.0, 1.12 ) ), w );
		if ( uAO > 1.5 ) { gl_FragColor = vec4( vec3( ao ), 1.0 ); return; } // debug view (post.debugAO): raw AO, 1 = open
	}
	// Shafts are light scattered by the air in front of a surface: full on the sky, growing
	// with distance on the ground (near sand under a low sun got a pale ruled wedge before).
	if ( uShafts > 0.0 ) hdr += texture2D( tShafts, vUv ).rgb * uShaftCol * uShafts * ( 1.0 - exp( - swViewDist( vUv ) / 500.0 ) );

	vec3 c = swFilm( hdr * uExposure );
	c = c * ( 1.0 - 0.004 ) + 0.004;                        // black-level lift (veiling glare)
	// Grade in display-linear: saturation, gentle split tone, storm wash.
	c = mix( c, c * c * ( 3.0 - 2.0 * c ), uContrast );
	float l = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
	c = max( mix( vec3( l ), c, uSat ), 0.0 );
	float sh = 1.0 - smoothstep( 0.0, 0.25, l );
	float hi = smoothstep( 0.3, 0.9, l );
	c *= mix( vec3( 1.0 ), uShadowTint, sh ) * mix( vec3( 1.0 ), uHighTint, hi );
	c = mix( c, vec3( l ) * uStormTint, uStorm );
	c = swLinearToSRGB( clamp( c, 0.0, 1.0 ) );
	if ( uFinish > 0.5 ) c = swFinish( c, vUv );
	gl_FragColor = vec4( c, 1.0 );
}
`;

const FINISH_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tDiffuse;
varying vec2 vUv;
${FINISH_FN}
void main() {
	gl_FragColor = vec4( swFinish( texture2D( tDiffuse, vUv ).rgb, vUv ), 1.0 );
}
`;

/** Exposure, AO and shafts compositing, film curve, grade and sRGB in one full-screen pass. */
class TonePass extends Pass {
  constructor() {
    super();
    this.material = new THREE.ShaderMaterial({
      name: 'sandwake-tone',
      uniforms: {
        tDiffuse: { value: null },
        tDepth: { value: null },
        tAO: { value: null },
        tShafts: { value: null },
        uProjInv: { value: new THREE.Matrix4() },
        uExposure: { value: 1 },
        uAO: { value: 0 },
        uAmbFrac: { value: 0.3 },
        uShadeLum: { value: 0.08 },
        uShafts: { value: 0 },
        uShaftCol: { value: new THREE.Vector3(1, 1, 1) },
        uShimmer: { value: 0 },
        uSat: { value: 1 },
        uContrast: { value: 0 },
        uShadowTint: { value: new THREE.Vector3(1, 1, 1) },
        uHighTint: { value: new THREE.Vector3(1, 1, 1) },
        uStormTint: { value: new THREE.Vector3(1, 1, 1) },
        uStorm: { value: 0 },
        uFinish: { value: 1 },
        uRes: { value: new THREE.Vector2(1, 1) },
        uTime: { value: 0 },
        uVignette: { value: 0.16 },
        uGrain: { value: 0.012 },
      },
      vertexShader: VERT,
      fragmentShader: TONE_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.material);
  }

  render(renderer, writeBuffer, readBuffer) {
    const u = this.material.uniforms;
    u.tDiffuse.value = readBuffer.texture;
    u.tDepth.value = readBuffer.depthTexture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }

  dispose() {
    this.material.dispose();
    this.quad.dispose();
  }
}

/**
 * @param {import('../main.js').Ctx} ctx
 */
export function createPostSystem(ctx) {
  const { renderer, scene, camera, quality, events, world } = ctx;
  /** @type {EffectComposer|null} */
  let composer = null;
  /** @type {TonePass|null} */
  let tonePass = null;
  /** @type {ShaderPass|null} */
  let finishPass = null;
  /** @type {ShaderPass|null} */
  let fxaaPass = null;
  /** @type {UnrealBloomPass|null} */
  let bloomPass = null;
  /** @type {AOPass|null} */
  let aoPass = null;
  /** @type {ShaftsPass|null} */
  let shaftsPass = null;
  const grade = gradeFor(0.5, 0, 0, { sat: 1, shadowTint: [1, 1, 1], highTint: [1, 1, 1], bloom: 0.06 });

  function disposeComposer() {
    if (!composer) return;
    composer.renderTarget1.depthTexture?.dispose();
    composer.renderTarget2.depthTexture?.dispose();
    composer.renderTarget1.dispose();
    composer.renderTarget2.dispose();
    for (const p of composer.passes) p.dispose?.();
    composer = null;
  }

  function build() {
    disposeComposer();
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    const target = new THREE.WebGLRenderTarget(size.x, size.y, {
      type: THREE.HalfFloatType,
      samples: quality.msaa,
      // Float depth so the reversed depth buffer (engine.js) really gains precision at range.
      depthTexture: new THREE.DepthTexture(size.x, size.y, THREE.FloatType),
    });
    composer = new EffectComposer(renderer, target);
    composer.addPass(new RenderPass(scene, camera));
    aoPass = null;
    const aoSamples = quality.aoSamples || 0;
    if (aoSamples > 0) {
      aoPass = new AOPass(camera, { samples: aoSamples, radius: 1.2, intensity: 1.6, fadeFar: 420 });
      composer.addPass(aoPass);
    }
    shaftsPass = null;
    if (quality.sunShafts) {
      shaftsPass = new ShaftsPass(camera, quality.shaftSamples || 24);
      composer.addPass(shaftsPass);
    }
    bloomPass = null;
    if (quality.bloom) {
      bloomPass = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0.06, 0.6, 1.2);
      composer.addPass(bloomPass);
    }
    tonePass = new TonePass();
    const tu = tonePass.material.uniforms;
    tu.tAO.value = aoPass ? aoPass.texture : null;
    tu.tShafts.value = shaftsPass ? shaftsPass.texture : null;
    composer.addPass(tonePass);
    fxaaPass = null;
    finishPass = null;
    if (quality.fxaa) {
      fxaaPass = new ShaderPass(FXAAShader);
      // The edge search samples in a loop: name the mip level (there is only one), so the compiler has
      // no gradient to take there (warning X3595 on Low and Medium).
      fxaaPass.material.fragmentShader = fxaaPass.material.fragmentShader.replace('return texture( tex2D, uv );', 'return textureLod( tex2D, uv, 0.0 );');
      composer.addPass(fxaaPass);
      // A ShaderMaterial (not a shader object) so the uniforms are shared, not cloned.
      finishPass = new ShaderPass(
        new THREE.ShaderMaterial({
          name: 'sandwake-finish',
          uniforms: {
            tDiffuse: { value: null },
            uRes: tu.uRes,
            uTime: tu.uTime,
            uVignette: tu.uVignette,
            uGrain: tu.uGrain,
          },
          vertexShader: VERT,
          fragmentShader: FINISH_FRAG,
          depthTest: false,
          depthWrite: false,
        }),
      );
      composer.addPass(finishPass);
    }
    tu.uFinish.value = fxaaPass ? 0 : 1;
    resize();
  }

  function resize() {
    if (!composer) return;
    const pr = renderer.getPixelRatio();
    const size = renderer.getSize(new THREE.Vector2());
    composer.setPixelRatio(pr);
    composer.setSize(size.x, size.y);
    const w = size.x * pr;
    const h = size.y * pr;
    if (fxaaPass) fxaaPass.material.uniforms.resolution.value.set(1 / w, 1 / h);
    if (tonePass) tonePass.material.uniforms.uRes.value.set(w, h);
  }

  build();
  const offResize = events.on('render:resize', resize);
  const offQuality = events.on('quality:change', build);

  return {
    /** Bloom pass (null when off), for tuning from debug tools. */
    get bloom() {
      return bloomPass;
    },
    /** Debug: show the AO buffer instead of the frame. */
    debugAO: false,
    /** Measurement: draw the scene straight to the canvas with no post chain (tools/perf.mjs). */
    bypass: false,
    /** @param {number} dt @param {number} t */
    update(dt, t) {
      if (!composer || !tonePass) return;
      const u = tonePass.material.uniforms;
      const exposure = renderer.toneMappingExposure;
      const e = world.sunDir.y;
      const elevDeg = (Math.asin(Math.max(-1, Math.min(1, e))) * 180) / Math.PI;
      const storm = world.storm;
      const night = world.atmo ? world.atmo.uniforms.uNight.value : Math.max(0, Math.min(1, (-e + 0.02) / 0.12));
      gradeFor(elevDeg, night, storm, grade, !world.time || world.time.t >= 0.5); // v2-terrain: dawn row on the morning side

      u.uExposure.value = exposure;
      u.uTime.value = t % 1000;
      u.uSat.value = grade.sat;
      u.uContrast.value = grade.contrast || 0;
      u.uShadowTint.value.fromArray(grade.shadowTint);
      u.uHighTint.value.fromArray(grade.highTint);
      u.uStormTint.value.set(0.77, 0.6, 0.4).multiplyScalar(1.25);
      u.uStorm.value = storm * 0.6;
      u.uVignette.value = quality.grain ? 0.08 + 0.04 * night : 0;
      u.uGrain.value = quality.grain ? 0.006 + 0.006 * night : 0;
      u.uProjInv.value.copy(camera.projectionMatrixInverse);
      u.uAO.value = aoPass ? (this.debugAO ? 2 : 1) : 0;
      if (aoPass && world.atmo) {
        const a = world.atmo.uniforms;
        const eSky = lum(a.uSkyCol.value) * a.uSkyE.value;
        const eKey = lum(a.uSunCol.value) * a.uSunE.value * Math.max(0, a.uKeyDir.value.y);
        u.uAmbFrac.value = eSky / Math.max(1e-4, eSky + eKey);
        u.uShadeLum.value = ((SAND_LUM * eSky) / Math.PI) * exposure;
      }
      // Heat shimmer: sun higher than 40 deg only.
      u.uShimmer.value = quality.heatShimmer ? Math.max(0, Math.min(1, (Math.sin((elevDeg * Math.PI) / 180) - 0.64) * 4)) * (1 - storm) : 0;

      if (shaftsPass) {
        const w = shaftsPass.aim(world.sunDir);
        const dust = world.atmo ? Math.min(1.6, world.atmo.uniforms.uBetaDust.value / 2.2e-4) : 1;
        shaftsPass.weight = w;
        u.uShafts.value = w * 0.35 * Math.max(0.5, dust);
        u.uShaftCol.value.set(1, 1, 1);
      } else u.uShafts.value = 0;

      if (bloomPass) {
        // Threshold on lum * exposure: only the sun, glints and emissives bloom.
        bloomPass.threshold = 1.5 / Math.max(0.1, exposure);
        bloomPass.strength = grade.bloom;
        bloomPass.radius = 0.6;
      }
      if (this.bypass) {
        // Measurement only (tools/perf.mjs): the bare scene straight to the canvas.
        renderer.setRenderTarget(null);
        renderer.render(scene, camera);
        return;
      }
      composer.render(dt);
    },
    dispose() {
      offResize();
      offQuality();
      disposeComposer();
    },
  };
}
