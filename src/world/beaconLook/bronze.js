/**
 * Bronze for the beacons (spec beacon-realism B6): the sounding hoop as nine cast I-section
 * segments with flanged, riveted joints, two collars with cast arms and stay rods, optional
 * hanging tubes, and the bronze material whose patina follows the shape (verdigris in
 * recesses and under flanges, oxide brown on faces, bare metal on rubbed edges and rivet heads,
 * sand on the up-facing flanges) with a cheap sky / horizon / ground reflection in place of
 * an environment map, and the seam under-light on faces turned toward the shaft.
 *
 * Bronze vertex attributes reuse the stone layout (emit.js): aExtra.y is the exposure of the
 * surface (1 = proud, rubbed edge; 0 = deep recess), aFace.z the rub wear.
 * @module world/beaconLook/bronze
 */
import * as THREE from 'three';
import { mulberry32 } from '../../core/rng.js';
import { Emitter, V, chamferBox } from './emit.js';
import { NOISE_GLSL, VERT_PARS, VERT_MAIN, getBeaconNoise } from './stoneMaterial.js';

/** Collar offsets from the hoop centre (m): arms rise from the lower, stays hang from the upper. */
export const HOOP_COLLAR_LOW = -3.5;
export const HOOP_COLLAR_HIGH = 5;

/**
 * The hoop assembly. Origin at the lower collar on the shaft axis (the tilt pivots there), so
 * the hoop centre is at y = -HOOP_COLLAR_LOW.
 * @param {{ R: number, band: number, collarR: [number, number], tubes?: number, flare?: number, seed?: number, lod?: 'near'|'mid' }} p
 *   collarR: radius of the lower and upper collars (shaft corner radius at those heights + clearance)
 * @returns {{ geometry: THREE.BufferGeometry, triangles: number }}
 */
export function buildHoopGeometry(p) {
  const near = (p.lod ?? 'near') === 'near';
  const rnd = mulberry32(((p.seed ?? 7) ^ 0x40b) >>> 0);
  const em = new Emitter();
  const yc = -HOOP_COLLAR_LOW;
  const R = p.R;
  const hb = p.band / 2;
  const tw = 0.11;
  const fw = 0.45;
  const tf = 0.17;
  // I-section profile (r offset, y offset, exposure, wear), closed loop.
  // Salt Bell: the outer lower flange flares out and down into a bell lip.
  const F = p.flare ?? 0;
  const prof = [
    [fw, hb, 0.6, 0.3], [fw, hb - tf, 0.3, 0], [tw, hb - tf, 0.12, 0], [tw, -hb + tf, 0.5, 0],
    [fw + F * 0.75, -hb + tf - F * 0.35, 0.62, 0.2], [fw + F, -hb - F * 0.45, 0.75, 0.6], [-fw, -hb, 0.75, 0.4], [-fw, -hb + tf, 0.62, 0.2],
    [-tw, -hb + tf, 0.5, 0], [-tw, hb - tf, 0.12, 0], [-fw, hb - tf, 0.3, 0], [-fw, hb, 0.6, 0.3],
  ];
  const NSEG = 9;
  const gap = 0.04 / R;
  const steps = near ? 7 : 3;
  const a0 = rnd() * Math.PI * 2;
  const P = (a, r, y, ex, wear) => V(Math.cos(a) * r, y, Math.sin(a) * r, 0, y, wear, 0.5, ex);
  for (let s = 0; s < NSEG; s++) {
    const sa = a0 + (s / NSEG) * Math.PI * 2 + gap / 2;
    const sb = a0 + ((s + 1) / NSEG) * Math.PI * 2 - gap / 2;
    for (let i = 0; i < steps; i++) {
      const aa = sa + ((sb - sa) * i) / steps;
      const ab = sa + ((sb - sa) * (i + 1)) / steps;
      const am = (aa + ab) / 2;
      for (let q = 0; q < prof.length; q++) {
        const [r0, y0, e0, w0] = prof[q];
        const [r1, y1, e1, w1] = prof[(q + 1) % prof.length];
        // Profile outward normal: the loop runs clockwise in (r, y).
        const nr = -(y1 - y0);
        const ny = r1 - r0;
        em.quad(P(aa, R + r0, yc + y0, e0, w0), P(ab, R + r0, yc + y0, e0, w0), P(ab, R + r1, yc + y1, e1, w1), P(aa, R + r1, yc + y1, e1, w1), Math.cos(am) * nr, ny, Math.sin(am) * nr);
      }
    }
    // End caps: the I as three rectangles.
    for (const [a, dir] of [[sa, -1], [sb, 1]]) {
      const tx = -Math.sin(a) * dir;
      const tz = Math.cos(a) * dir;
      const rect = (ra, rb, ya, yb) =>
        em.quad(P(a, R + ra, yc + ya, 0.6, 0.5), P(a, R + rb, yc + ya, 0.6, 0.5), P(a, R + rb, yc + yb, 0.6, 0.5), P(a, R + ra, yc + yb, 0.6, 0.5), tx, 0, tz);
      rect(-fw, fw, hb - tf, hb);
      rect(-tw, tw, -hb + tf, hb - tf);
      rect(-fw, fw, -hb, -hb + tf);
    }
    // Joint: doubled flange plates on both sides of the web, with rivet heads.
    if (near) {
      const aj = sb + gap / 2;
      for (const side of [-1, 1]) {
        const rr = R + side * (tw + 0.025);
        const plate = V(0, 0, 0, 0, yc, 0.5, 0.5, 0.75);
        chamferBox(em, (v) => {
          const x = v[0], y = v[1], z = v[2];
          // x tangential, z radial
          v[0] = Math.cos(aj) * (rr + z) - Math.sin(aj) * x;
          v[2] = Math.sin(aj) * (rr + z) + Math.cos(aj) * x;
          v[1] = yc + y;
        }, 0.5, 2 * (hb - tf) - 0.06, 0.07, 0.014, plate);
        for (let k = 0; k < 6; k++) {
          const x = (k % 2 === 0 ? -1 : 1) * 0.15;
          const y = (Math.floor(k / 2) - 1) * (hb - tf - 0.2);
          const r = rr + side * 0.035;
          stud(em, aj, r, yc + y, x, side);
        }
      }
    }
  }
  // Collars: polygon rings of box section around the shaft.
  const collar = (y, r, h, t) => {
    const n = near ? 18 : 9;
    for (let i = 0; i < n; i++) {
      const aa = (i / n) * Math.PI * 2;
      const ab = ((i + 1) / n) * Math.PI * 2;
      const am = (aa + ab) / 2;
      const ring = [[r, y - h / 2, 0.45], [r + t, y - h / 2, 0.6], [r + t, y + h / 2, 0.8], [r, y + h / 2, 0.45]];
      for (let q = 0; q < 4; q++) {
        const [r0, y0, e0] = ring[q];
        const [r1, y1, e1] = ring[(q + 1) % 4];
        const nr = y1 - y0;
        const ny = -(r1 - r0);
        em.quad(P(aa, r0, y0, e0, 0.1), P(ab, r0, y0, e0, 0.1), P(ab, r1, y1, e1, 0.1), P(aa, r1, y1, e1, 0.1), Math.cos(am) * nr, ny, Math.sin(am) * nr);
      }
    }
  };
  const [rL, rH] = p.collarR;
  collar(0, rL, 0.7, 0.32);
  collar(yc + HOOP_COLLAR_HIGH, rH, 0.55, 0.26);
  // Arms (cast box beams) and stay rods, offset from the segment joints.
  for (let k = 0; k < 3; k++) {
    const a = a0 + Math.PI / NSEG + (k * 2 * Math.PI) / 3;
    beam(em, a, rL + 0.3, 0.1, R - fw * 0.6, yc - hb, 0.34, 0.46, 0.5);
    beam(em, a + 0.35, rH + 0.24, yc + HOOP_COLLAR_HIGH, R - fw * 0.6, yc + hb, 0.13, 0.13, 0.65);
  }
  // Hanging tubes (Ash Choir).
  const nT = p.tubes ?? 0;
  for (let i = 0; i < nT; i++) {
    const a = a0 + (i / nT) * Math.PI * 2 + (rnd() - 0.5) * 0.25;
    const len = 2 + rnd() * 3;
    const rt = 0.11 + rnd() * 0.05;
    const r = R + (rnd() - 0.5) * 0.4;
    const cx = Math.cos(a) * r;
    const cz = Math.sin(a) * r;
    const y1 = yc - hb - 0.05;
    const y0 = y1 - len;
    const n = near ? 8 : 4;
    for (let j = 0; j < n; j++) {
      const b0 = (j / n) * Math.PI * 2;
      const b1 = ((j + 1) / n) * Math.PI * 2;
      const bm = (b0 + b1) / 2;
      const Q = (b, y, ex) => V(cx + Math.cos(b) * rt, y, cz + Math.sin(b) * rt, 0, y, 0.2, 0.5, ex);
      em.quad(Q(b0, y0, 0.75), Q(b1, y0, 0.75), Q(b1, y1, 0.5), Q(b0, y1, 0.5), Math.cos(bm), 0, Math.sin(bm));
    }
  }
  const geometry = em.build();
  // aBlk.w = 1 marks the hoop assembly (the seam under-light only reaches its inner face).
  const blk = geometry.getAttribute('aBlk');
  for (let i = 0; i < blk.count; i++) blk.setW(i, 1);
  return { geometry, triangles: em.triangles };
}

/** A square rivet head (pyramid) on a surface facing `side` radially. */
function stud(em, a, r, y, x, side) {
  const c = Math.cos(a), s = Math.sin(a);
  const W = (dx, dy, dz) => {
    const rr = r + dz * side;
    return V(c * rr - s * (x + dx), y + dy, s * rr + c * (x + dx), 0, y + dy, 1, 0.5, 1);
  };
  const h = 0.065, b = 0.055;
  const tip = W(0, 0, h);
  const pts = [W(-b, -b, 0), W(b, -b, 0), W(b, b, 0), W(-b, b, 0)];
  for (let i = 0; i < 4; i++) {
    const p0 = pts[i], p1 = pts[(i + 1) % 4];
    em.tri(p0, p1, tip, c * side, (p0[1] + p1[1]) / 2 - y, s * side);
  }
}

/** A box beam in the radial plane at angle `a` from (r0, y0) to (r1, y1). */
function beam(em, a, r0, y0, r1, y1, w, d, ex) {
  const c = Math.cos(a), s = Math.sin(a);
  const L = Math.hypot(r1 - r0, y1 - y0);
  const ur = (r1 - r0) / L, uy = (y1 - y0) / L;
  const rm = (r0 + r1) / 2, ym = (y0 + y1) / 2;
  const attr = V(0, 0, 0, 0, ym, 0.25, 0.5, ex);
  chamferBox(em, (v) => {
    // x along the beam, y across in the radial plane, z tangential
    const x = v[0], y = v[1], z = v[2];
    const rr = rm + ur * x - uy * y;
    const yy = ym + uy * x + ur * y;
    v[0] = c * rr - s * z;
    v[2] = s * rr + c * z;
    v[1] = yy;
    v[4] = yy;
  }, L, d, w, Math.min(w, d) * 0.18, attr);
}

/**
 * The fixed bronze race let into the stone under the lower collar: a triangular band that
 * follows the shaft faces (shaft-local frame, untwisted; the caller twists it).
 * @param {(y: number) => number} apothemAt
 * @param {number} y
 * @param {Emitter} em
 */
export function emitRace(apothemAt, y, em) {
  const SQ3 = Math.sqrt(3);
  const h = 0.32;
  const pj = 0.07;
  for (let k = 0; k < 3; k++) {
    const fa = (5 * Math.PI) / 6 + (k * 2 * Math.PI) / 3;
    const n = [Math.cos(fa), Math.sin(fa)];
    const t = [-Math.sin(fa), Math.cos(fa)];
    const pt = (yy, d, f, ex) => {
      const a = apothemAt(yy) + d;
      const u = f * a * SQ3;
      return V(n[0] * a + t[0] * u, yy, n[1] * a + t[1] * u, 0, yy, 0.3, 0.5, ex);
    };
    em.quad(pt(y - h, pj, -1, 0.6), pt(y - h, pj, 1, 0.6), pt(y, pj, 1, 0.75), pt(y, pj, -1, 0.75), n[0], 0, n[1]);
    em.quad(pt(y, 0, -1, 0.5), pt(y, 0, 1, 0.5), pt(y, pj, 1, 0.75), pt(y, pj, -1, 0.75), 0, 1, 0);
    em.quad(pt(y - h, 0, -1, 0.2), pt(y - h, 0, 1, 0.2), pt(y - h, pj, 1, 0.3), pt(y - h, pj, -1, 0.3), 0, -1, 0);
  }
}

/**
 * Bronze material.
 * @param {{ atmo: any, sand: THREE.Color, tier: () => number }} o
 */
export function createBronzeMaterial(o) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55, metalness: 0.7 });
  const uniforms = {
    uNoise3: { value: getBeaconNoise() },
    uExposure: o.atmo.uExposure,
    uSkyCol: o.atmo.uSkyCol,
    uSkyE: o.atmo.uSkyE,
    uBounceCol: o.atmo.uBounceCol,
    uFogHorizon: o.atmo.uFogHorizon,
    uOxide: { value: new THREE.Color('#5A4630') },
    uBare: { value: new THREE.Color('#8E7A45') },
    uVerd: { value: new THREE.Color('#5F8F7C') },
    uSand: { value: o.sand },
    uLitCol: { value: new THREE.Color('#9CFFE6') },
    uUnder: { value: 0 },
  };
  m.userData.uniforms = uniforms;
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERT_PARS}`)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\n${VERT_MAIN}`);
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vFace;
varying vec4 vExtra;
varying vec4 vBlk;
varying vec3 vObj;
varying vec3 vObjN;
varying vec3 vWN;
varying vec3 vWPos;
${NOISE_GLSL}
uniform float uExposure;
uniform vec3 uSkyCol;
uniform float uSkyE;
uniform vec3 uBounceCol;
uniform vec3 uFogHorizon;
uniform vec3 uOxide;
uniform vec3 uBare;
uniform vec3 uVerd;
uniform vec3 uSand;
uniform vec3 uLitCol;
uniform float uUnder;
float swVerd;
float swBareM;
float swDustB;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
	vec4 nb = swTex( vObj * vec3( 3.0, 1.2, 3.0 ) );
	float cav = 1.0 - vExtra.y;
	// Patina follows the shape: verdigris only in recesses and on faces turned down and away
	// from the weather (the noise only frays its borders), oxide brown on open faces, bare
	// metal on rubbed edges and rivet heads.
	float shelter = cav + 0.25 * ( 1.0 - smoothstep( -0.6, 0.1, vWN.y ) );
	swVerd = smoothstep( 0.5, 0.68, shelter + ( nb.r - 0.5 ) * 0.1 ) * ( 1.0 - smoothstep( 0.2, 0.6, vWN.y ) );
	// Fine run-off streaks below fixings (short, vertical).
	float streak = smoothstep( 0.7, 0.9, swTex( vec3( vObj.x * 6.0 + vObj.z * 6.0, vObj.y * 0.6, 1.5 ) ).g ) * ( 1.0 - smoothstep( 0.0, 0.5, vWN.y ) ) * smoothstep( 0.3, 0.5, cav );
	swVerd = max( swVerd, streak * 0.35 );
	// Far away the green recesses blend into the brown (no camouflage blotches at 30 m+).
	float far = smoothstep( 0.02, 0.12, fwidth( vObj.y ) );
	swVerd *= 1.0 - 0.7 * far;
	swBareM = smoothstep( 0.74, 0.92, vExtra.y + vFace.z * 0.35 + ( nb.g - 0.5 ) * 0.06 ) * ( 1.0 - swVerd );
	swDustB = smoothstep( 0.6, 0.9, vWN.y + ( nb.b - 0.5 ) * 0.4 );
	vec3 c = mix( uOxide * ( 0.9 + 0.2 * nb.a ), uBare, swBareM );
	vec3 verd = mix( uVerd, vec3( dot( uVerd, vec3( 0.3, 0.55, 0.15 ) ) ), 0.35 );
	c = mix( c, verd * ( 0.9 + 0.2 * nb.b ), swVerd );
	c = mix( c, uSand * 0.9, swDustB * 0.9 );
	diffuseColor.rgb = c;`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
	roughnessFactor = mix( mix( 0.55, 0.3, swBareM ), 0.85, max( swVerd, swDustB ) );`,
      )
      .replace(
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>
	metalnessFactor = mix( mix( 0.7, 0.95, swBareM ), 0.05, max( swVerd, swDustB ) );`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
	normal = swBump( - vViewPosition, normal, 0.004 * nb.r * ( 1.0 - swBareM ) + 0.003 * swVerd );`,
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
	{
		// Cheap environment: ground bounce below the horizon, the horizon haze at it, the sky
		// above, the blend widening with roughness, times Fresnel.
		vec3 Vw = normalize( cameraPosition - vWPos );
		vec3 Rw = reflect( -Vw, normalize( vWN ) );
		float w = 0.08 + 0.5 * material.roughness;
		vec3 sky = uSkyCol * uSkyE * 0.32;
		vec3 env = Rw.y < 0.0 ? mix( uFogHorizon * 0.6, uBounceCol * 0.18, smoothstep( 0.0, w, -Rw.y ) ) : mix( uFogHorizon, sky, smoothstep( 0.0, w + 0.2, Rw.y ) );
		float nv = clamp( dot( normalize( vWN ), Vw ), 0.0, 1.0 );
		vec3 F = material.specularColorBlended + ( 1.0 - material.specularColorBlended ) * pow( 1.0 - nv, 5.0 ) * ( 1.0 - material.roughness );
		reflectedLight.indirectSpecular += env * F * ( 1.0 - 0.6 * material.roughness ) * vExtra.y;
	}`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
	{
		// Seam under-light on faces turned toward the shaft and down.
		vec2 toAxis = -normalize( vObj.xz + vec2( 1e-4 ) );
		float inward = clamp( dot( normalize( vObjN.xz + vec2( 1e-4 ) ), toAxis ), 0.0, 1.0 ) * ( 1.0 - abs( vObjN.y ) );
		// Only the hoop's inner face takes it (a third of the old level); grille bars and the
		// lantern stay dark against the lit glass behind them.
		totalEmissiveRadiance += diffuseColor.rgb * uLitCol * uUnder * 0.033 * inward * step( 0.5, vBlk.w ) / max( uExposure, 0.05 );
	}`,
      );
  };
  m.customProgramCacheKey = () => 'sandwake-beacon-bronze-4';
  return /** @type {THREE.MeshStandardMaterial & { userData: { uniforms: any } }} */ (m);
}
