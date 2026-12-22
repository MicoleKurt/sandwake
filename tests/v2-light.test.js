// docs/notes/v2-light.md steps 1-4: tone curve, light targets, sky gradient, haze, ambient patch.
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { film, film1, FILM, FILM_GLSL } from '../src/fx/film.js';
import { gradeFor } from '../src/fx/grade.js';
import { STOPS, SAND_ALBEDO, evaluateLight, createLightState, luminance } from '../src/world/lightTable.js';
import { airColor, hazeBeta, HAZE_H } from '../src/world/sky/atmoLayers.js';
import { installCascadeChunks, cascadeUniforms, ambientInfo } from '../src/world/shadows.js';

const ss = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const enc = (v) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
const hue = ([r, g, b]) => {
  const mx = Math.max(r, g, b);
  const d = mx - Math.min(r, g, b);
  if (d < 1e-9) return 0;
  const h = mx === r ? (g - b) / d : mx === g ? 2 + (b - r) / d : 4 + (r - g) / d;
  return (h * 60 + 360) % 360;
};
const sat = (c) => 1 - Math.min(...c) / Math.max(...c);

/** Scene radiance to sRGB 0..255, the tone pass of fx/post.js. */
function display(rad, L, elev) {
  const g = gradeFor(elev, L.night, 0, { sat: 1, shadowTint: [1, 1, 1], highTint: [1, 1, 1], bloom: 0 });
  let c = film(rad.map((v) => v * L.exposure)).map((v) => v * 0.996 + 0.004);
  c = c.map((v) => v + (v * v * (3 - 2 * v) - v) * g.contrast);
  const l = luminance(c);
  const sh = 1 - ss(0, 0.25, l);
  const hi = ss(0.3, 0.9, l);
  return c.map((v, i) => enc(Math.min(1, (l + (v - l) * g.sat) * (1 + (g.shadowTint[i] - 1) * sh) * (1 + (g.highTint[i] - 1) * hi))));
}
const lightAt = (name) => {
  const s = STOPS.find((r) => r.name === name);
  return { elev: s.elev, L: evaluateLight(s.elev, 0, 0, createLightState()) };
};
/** Sand under the key at cosine k. */
const sand = ({ elev, L }, k) => display(SAND_ALBEDO.map((a, c) => (a * (L.keyCol[c] * L.keyE * k + L.skyCol[c] * L.skyE)) / Math.PI), L, elev);

describe('film curve', () => {
  it('rises without a step, and grey stays grey', () => {
    let prev = film1(0);
    for (let x = 0.001; x < 8; x += 0.001) {
      const y = film1(x);
      expect(y).toBeGreaterThan(prev);
      expect(y - prev).toBeLessThan(1.3e-3);
      prev = y;
    }
    for (const j of [FILM.M, FILM.M + FILM.L0]) expect(Math.abs(film1(j + 1e-7) - film1(j - 1e-7))).toBeLessThan(1e-3);
    const o = film([0.3, 0.3, 0.3]);
    expect(Math.max(...o) - Math.min(...o)).toBeLessThan(1e-6);
  });
  it('opens the shade and rolls off the brights', () => {
    expect(enc(film1(0.02))).toBeGreaterThan(32); // ACES gave 27; the black lift adds 4 more
    expect(enc(film1(1))).toBeLessThan(240);
    expect(Math.min(...film([12, 9, 5]))).toBeGreaterThan(0.9); // a very bright light burns to white
  });
  it('keeps the hue of sand from shade to full sun', () => {
    const h = [0.05, 0.1, 0.25, 0.5, 1].map((e) => hue(film(SAND_ALBEDO.map((a) => (a * e) / SAND_ALBEDO[0]))));
    expect(Math.max(...h) - Math.min(...h)).toBeLessThan(5);
  });
  it('the shader carries the same constants', () => {
    for (const k of ['A', 'M', 'C', 'S0', 'K']) expect(FILM_GLSL).toContain(FILM[k].toFixed(6));
  });
});

describe('light targets', () => {
  const FLAT = { noon: [220, 184, 139], morning: [180, 142, 109], golden: [119, 90, 82], dawn: [77, 65, 71], night: [66, 65, 70] }; // v2-light section 9
  it('open sand lands on the target at each hour', () => {
    for (const [n, want] of Object.entries(FLAT)) {
      const s = lightAt(n);
      const el = s.L.keyIsSun ? Math.max(3, s.elev) : 24;
      sand(s, Math.sin((el * Math.PI) / 180)).forEach((v, c) => expect(Math.abs(v - want[c]), `${n} ${c}`).toBeLessThan(12));
    }
  });
  it('shadows under open sky are neutral to blue at every hour', () => {
    for (const s of STOPS) {
      const l = lightAt(s.name);
      const p = sand(l, 1 - l.L.shadowStrength > 0.5 ? 0 : (1 - l.L.shadowStrength) * 0.4);
      expect(p[2], s.name).toBeGreaterThanOrEqual(p[0] - 4);
    }
  });
  it('noon has form: a slope to the sun and one away differ by 25 levels or more', () => {
    const l = lightAt('noon');
    const a = sand(l, Math.sin((75 * Math.PI) / 180));
    const b = sand(l, Math.sin((35 * Math.PI) / 180));
    expect(a[1] - b[1]).toBeGreaterThan(25);
  });
});

describe('sky and haze', () => {
  it('the day sky stays blue between zenith and horizon', () => {
    for (const n of ['noon', 'morning', 'golden']) {
      const { L, elev } = lightAt(n);
      expect(sat(display(L.mid, L, elev)), n).toBeGreaterThan(0.25);
      const h = hue(L.mid);
      expect(h > 200 && h < 240, `${n} hue ${h}`).toBe(true);
    }
  });
  it('far land at noon loses contrast slowly and turns blue', () => {
    const { L, elev } = lightAt('noon');
    const Ta = (m, k) => Math.exp(-L.betaAir * m * k);
    const T = (m) => Math.exp(-L.betaDust * m) * Ta(m, 1);
    expect(T(1000)).toBeCloseTo(0.9, 1);
    expect(T(3000)).toBeCloseTo(0.73, 1);
    expect(T(8000)).toBeCloseTo(0.43, 1);
    const air = airColor(L.zenith, L.mid, L.horizon, {});
    expect(air.z).toBeGreaterThan(air.x * 1.8);
    expect(air.z * (1 - Ta(3000, 2.2))).toBeGreaterThan(air.z * (1 - Ta(1000, 2.2)) * 2);
    expect(hazeBeta(elev, 0) * HAZE_H).toBeLessThan(0.02);
  });
});

describe('directional ambient patch', () => {
  it('finds the hemisphere block of this three.js and shares its inputs by reference', () => {
    installCascadeChunks();
    const lfb = THREE.ShaderChunk.lights_fragment_begin;
    expect(lfb.match(/swHorSun/g).length).toBe(1);
    expect(lfb.indexOf('swHorSun')).toBeGreaterThan(lfb.indexOf('getHemisphereLightIrradiance'));
    expect(THREE.ShaderChunk.shadowmap_pars_fragment).toContain('uniform vec4 swHorSun;');
    expect(THREE.ShaderLib.standard.uniforms.swHorSun.value).toBe(ambientInfo.horSun);
    expect(cascadeUniforms().swKeyH.value).toBe(ambientInfo.keyH);
  });
});
