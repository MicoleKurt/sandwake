/**
 * Time-of-day light, sky and fog table (realism bible section 1, Tables 1A and 1B).
 *
 * Pure module (no three.js): the sky system evaluates it every frame and the tests check it.
 * All colours are linear RGB (hex values in the table are sRGB-encoded and linearised here).
 * Light levels are physical irradiance E (three.js r155+ units): diffuse radiance is
 * `albedo * E / PI`, so a material needs no fudge factor to land on the display targets.
 *
 * Rows are keyed by sun elevation (degrees), so morning and evening share the same light at
 * the same sun height; the afternoon gets its warmer key and dustier air through `pm`.
 * @module world/lightTable
 */

/** Convert one sRGB-encoded channel (0..1) to linear. */
export function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** Linear RGB triple from a 0xRRGGBB sRGB hex. */
export function hexToLinear(hex) {
  return [srgbToLinear(((hex >> 16) & 255) / 255), srgbToLinear(((hex >> 8) & 255) / 255), srgbToLinear((hex & 255) / 255)];
}

const SIN_TILT = 0.927; // max elevation asin(0.927) = 68 deg at noon
const COS_TILT = 0.375;

/**
 * Sun direction for day fraction t (0.25 sunrise, 0.5 noon). East = +x, south = +z, up = +y.
 * @param {number} t
 * @param {{x:number,y:number,z:number}} out
 */
export function sunDirection(t, out) {
  const a = 2 * Math.PI * (t - 0.25);
  const c = Math.cos(a);
  const s = Math.sin(a);
  const x = c;
  const y = s * SIN_TILT;
  const z = s * COS_TILT;
  const l = Math.hypot(x, y, z) || 1;
  out.x = x / l;
  out.y = y / l;
  out.z = z / l;
  return out;
}

/**
 * Light stops sorted by sun elevation (degrees). `key`/`keyE` are the sun's hue and
 * irradiance at normal incidence; the night row's key is the planet's ring-light.
 */
export const STOPS = [
  { name: 'night', elev: -12, key: 0xa9c0ff, keyE: 0.3, sky: 0x8fa8f0, skyE: 0.3, exposure: 3.6, zenith: 0x101c3a, horizon: 0x25355c, horizonSun: 0x2e416c, radMul: 0.38, betaDust: 1.0e-4, hDust: 250, belt: 0 },
  { name: 'dusk', elev: -5, key: 0xff7a45, keyE: 0.2, sky: 0x98a2ea, skyE: 0.36, exposure: 3.2, zenith: 0x232e5c, horizon: 0x4f5279, horizonSun: 0xd9683f, radMul: 0.24, betaDust: 2.0e-4, hDust: 180, belt: 1 },
  { name: 'dawn', elev: 2, key: 0xff9a5c, keyE: 0.9, sky: 0xb4b2f0, skyE: 0.36, exposure: 2.8, zenith: 0x36528c, horizon: 0x8d8aa6, horizonSun: 0xf0936a, radMul: 0.31, betaDust: 1.6e-4, hDust: 120, belt: 1 },
  { name: 'golden', elev: 8, key: 0xffb974, keyE: 1.7, sky: 0xb9c4f2, skyE: 0.45, exposure: 2.2, zenith: 0x3c67a8, horizon: 0xa79a98, horizonSun: 0xf2b36b, radMul: 0.41, betaDust: 1.7e-4, hDust: 220, belt: 0.3 },
  { name: 'morning', elev: 27, key: 0xffe3c2, keyE: 2.9, sky: 0xafcbff, skyE: 0.72, exposure: 1.68, zenith: 0x2f63a8, horizon: 0xaeaca6, horizonSun: 0xd9c7a6, radMul: 0.62, betaDust: 0.85e-4, hDust: 200, belt: 0 },
  { name: 'noon', elev: 68, key: 0xfff0dc, keyE: 3.5, sky: 0xb4d0ff, skyE: 0.86, exposure: 1.44, zenith: 0x3a6cb0, horizon: 0xb0aa9e, horizonSun: 0xc0b8a6, radMul: 0.84, betaDust: 1.0e-4, hDust: 300, belt: 0 },
];

const COLOR_KEYS = ['key', 'sky', 'zenith', 'horizon', 'horizonSun'];
const LIN = STOPS.map((s) => {
  const o = {};
  for (const k of COLOR_KEYS) o[k] = hexToLinear(s[k]);
  return o;
});
const AFTERNOON_KEY = hexToLinear(0xffddb4);
const BELT_COLOR = hexToLinear(0xc49aa0);
const STORM_SKY = hexToLinear(0xb88a58);
const STORM_AMB = hexToLinear(0xe0b88a);
/** Default (Vael Erg) sand albedo, tone A, used for the ground bounce. */
export const SAND_ALBEDO = hexToLinear(0xc2a075);

/**
 * Camera exposure trim on top of Table 1A (bible: tune within +-20%). 1.0: the exposure stops
 * are the bible's exactly. The terrain package (wp/sand) uses the bible sand albedo
 * (#C2A075 / #B08456), and rock, Caller and Waker materials are authored to the same table, so
 * no global trim is needed. Never trim to hide one over-bright material: fix its albedo.
 */
export const EXPOSURE_TRIM = 1.0;

/** Elevation (deg) where the key light passes through zero and swaps sun <-> ring-light. */
export const KEY_SWAP_ELEV = -9;

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function lerp3(out, a, b, f) {
  out[0] = a[0] + (b[0] - a[0]) * f;
  out[1] = a[1] + (b[1] - a[1]) * f;
  out[2] = a[2] + (b[2] - a[2]) * f;
  return out;
}

/**
 * @typedef {Object} LightState
 * @property {number[]} keyCol      linear hue of the key light (max channel ~ 1)
 * @property {number} keyE          key irradiance
 * @property {boolean} keyIsSun     false at night (ring-light from the planet)
 * @property {number} keyElevClamp  minimum elevation (deg) for the key direction when it is the sun
 * @property {number} shadowStrength 0..1
 * @property {number[]} skyCol      linear hue of the sky (hemisphere up)
 * @property {number} skyE
 * @property {number[]} bounce      ground bounce irradiance (hemisphere down), linear RGB
 * @property {number} exposure
 * @property {number[]} zenith      sky radiance at the zenith
 * @property {number[]} horizon     horizon radiance away from the sun (= fog in-scatter)
 * @property {number[]} horizonSun  horizon radiance on the sun side
 * @property {number[]} beltCol     antisolar pink belt radiance
 * @property {number} belt          0..1
 * @property {number} betaDust      dust extinction 1/m at the fog base
 * @property {number} hDust         dust scale height, m
 * @property {number} night         0..1 (stars, planet glow)
 */

/** @returns {LightState} */
export function createLightState() {
  return {
    keyCol: [1, 1, 1],
    keyE: 0,
    keyIsSun: true,
    keyElevClamp: 3,
    shadowStrength: 1,
    skyCol: [1, 1, 1],
    skyE: 0,
    bounce: [0, 0, 0],
    exposure: 1,
    zenith: [0, 0, 0],
    horizon: [0, 0, 0],
    horizonSun: [0, 0, 0],
    beltCol: [0, 0, 0],
    belt: 0,
    betaDust: 1e-4,
    hDust: 200,
    night: 0,
  };
}

const ta = [0, 0, 0];
const tb = [0, 0, 0];

/**
 * Evaluate the table.
 * @param {number} elevDeg  sun elevation in degrees
 * @param {number} pm       0 morning .. 1 afternoon (warmer key, dust x1.3 below 35 deg)
 * @param {number} storm    0..1
 * @param {LightState} out
 * @returns {LightState}
 */
export function evaluateLight(elevDeg, pm, storm, out) {
  // Bracketing stops, smoothstep between them.
  let i = 0;
  while (i < STOPS.length - 2 && elevDeg > STOPS[i + 1].elev) i++;
  const A = STOPS[i];
  const B = STOPS[i + 1];
  const f = smoothstep(A.elev, B.elev, elevDeg);
  const la = LIN[i];
  const lb = LIN[i + 1];
  const num = (k) => A[k] + (B[k] - A[k]) * f;

  lerp3(out.skyCol, la.sky, lb.sky, f);
  out.skyE = num('skyE');
  out.exposure = num('exposure') * EXPOSURE_TRIM;
  const rad = num('radMul');
  lerp3(out.zenith, la.zenith, lb.zenith, f);
  lerp3(out.horizon, la.horizon, lb.horizon, f);
  lerp3(out.horizonSun, la.horizonSun, lb.horizonSun, f);
  for (let c = 0; c < 3; c++) {
    out.zenith[c] *= rad;
    out.horizon[c] *= rad;
    out.horizonSun[c] *= rad;
    out.beltCol[c] = BELT_COLOR[c] * rad;
  }
  out.belt = num('belt');
  out.betaDust = num('betaDust');
  out.hDust = num('hDust');

  // Key light: the sun down to -9 deg (through zero there), then the ring-light.
  if (elevDeg >= KEY_SWAP_ELEV) {
    out.keyIsSun = true;
    // Sun rows only (the night row is the ring-light).
    let j = 1;
    while (j < STOPS.length - 2 && elevDeg > STOPS[j + 1].elev) j++;
    const fs = smoothstep(STOPS[j].elev, STOPS[j + 1].elev, elevDeg);
    lerp3(out.keyCol, LIN[j].key, LIN[j + 1].key, fs);
    out.keyE = STOPS[j].keyE + (STOPS[j + 1].keyE - STOPS[j].keyE) * fs;
    if (elevDeg < STOPS[1].elev) {
      out.keyE = STOPS[1].keyE * smoothstep(KEY_SWAP_ELEV, STOPS[1].elev, elevDeg);
    }
    // Afternoon: the morning row with a warmer key (dust is handled below).
    const pmW = pm * smoothstep(8, 27, elevDeg) * (1 - smoothstep(35, 60, elevDeg));
    if (pmW > 0) lerp3(out.keyCol, out.keyCol, AFTERNOON_KEY, pmW);
    out.shadowStrength = smoothstep(-2, 1, elevDeg);
  } else {
    out.keyIsSun = false;
    out.keyCol[0] = LIN[0].key[0];
    out.keyCol[1] = LIN[0].key[1];
    out.keyCol[2] = LIN[0].key[2];
    out.keyE = STOPS[0].keyE * smoothstep(KEY_SWAP_ELEV, STOPS[0].elev, elevDeg);
    out.shadowStrength = 0.6;
  }
  out.keyElevClamp = 3;
  out.betaDust *= 1 + 0.15 * pm * (1 - smoothstep(20, 40, elevDeg));
  out.night = 1 - smoothstep(-10, -3, elevDeg);

  // Storm (weather.js drives world.storm).
  if (storm > 0) {
    const s = storm;
    out.betaDust += (2.5e-2 - out.betaDust) * s * s;
    out.hDust += (2000 - out.hDust) * s;
    const m = rad * 0.8;
    for (let c = 0; c < 3; c++) {
      const st = STORM_SKY[c] * m;
      out.zenith[c] += (st - out.zenith[c]) * s;
      out.horizon[c] += (st - out.horizon[c]) * s;
      out.horizonSun[c] += (st * 1.15 - out.horizonSun[c]) * s;
      out.skyCol[c] += (STORM_AMB[c] - out.skyCol[c]) * s;
    }
    out.keyE *= 1 - 0.75 * s;
    out.skyE *= 1 + 0.6 * s;
    out.exposure *= 1 - 0.15 * s;
    out.shadowStrength *= 1 - 0.85 * s;
  }

  // Ground bounce: sand albedo times what lands on the sand (sun on flat ground + sky).
  const sunY = Math.sin((Math.max(elevDeg, out.keyIsSun ? out.keyElevClamp : 24) * Math.PI) / 180);
  for (let c = 0; c < 3; c++) {
    ta[c] = out.keyCol[c] * out.keyE * sunY;
    tb[c] = out.skyCol[c] * out.skyE;
    out.bounce[c] = SAND_ALBEDO[c] * (ta[c] + tb[c]);
  }
  return out;
}

/** Linear luminance of an RGB triple. */
export function luminance(c) {
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
