/**
 * Per-preset budgets for the storm and wind look (docs/specs/storm-realism.md section 5).
 * Pure. Every item has a zero setting; `ctx.debug.weatherLook(name, on)` toggles one at runtime.
 * @module world/weatherLook/tiers
 */

/**
 * @typedef {Object} WeatherTier
 * @property {boolean} groundNear     the 0.5 m ground-window level exists
 * @property {number}  groundCells    ground-window cells filled per frame (per level)
 * @property {number[]} wallBake      wall bake texture size [u, x]
 * @property {number}  wallSteps      march steps per bake texel
 * @property {number}  wallStrips     strips per full bake refresh
 * @property {number}  wallEvery      frames between strip refreshes (0 = bake once per storm)
 * @property {number[]} wallGrid      shell columns and rows
 * @property {number}  wallLightTaps  1 or 2 light taps per step
 * @property {number}  wallErosion    0..2 erosion taps in the wall shell
 * @property {number}  skyTaps        overhead streaming taps in the storm sky shell
 * @property {number[]} airSlices     storm air slice distances (m), nearest first
 * @property {number}  sheetShells    saltation shells (0 = off)
 * @property {number}  sheetRadius    saltation radius (m)
 * @property {boolean} sheetCalm      the sheet runs in a calm wind (not only in a storm)
 * @property {number}  specks         lens specks (sand grains within 6 m)
 * @property {number}  ribbons        streak ribbons within 40 m
 * @property {number}  grit           grit particles live cap
 * @property {number}  brinks         crest brinks kept
 * @property {number}  plumeSprites   plume ribbons per brink (0 = plumes off)
 * @property {boolean} particleSort   back-to-front particle sort
 */

/** @type {Record<'low'|'medium'|'high'|'ultra', WeatherTier>} */
export const WEATHER_TIERS = Object.freeze({
  low: Object.freeze({
    groundNear: false,
    groundCells: 128,
    wallBake: [256, 64],
    wallSteps: 10,
    wallStrips: 16,
    wallEvery: 0,
    wallGrid: [128, 24],
    wallLightTaps: 1,
    wallErosion: 0,
    skyTaps: 0,
    airSlices: [8, 24],
    sheetShells: 1,
    sheetRadius: 40,
    sheetCalm: false,
    specks: 300,
    ribbons: 150,
    grit: 60,
    brinks: 24,
    plumeSprites: 0,
    particleSort: false,
  }),
  medium: Object.freeze({
    groundNear: true,
    groundCells: 256,
    wallBake: [512, 128],
    wallSteps: 16,
    wallStrips: 8,
    wallEvery: 2,
    wallGrid: [192, 32],
    wallLightTaps: 1,
    wallErosion: 1,
    skyTaps: 1,
    airSlices: [3, 10, 24],
    sheetShells: 2,
    sheetRadius: 110,
    sheetCalm: true,
    specks: 800,
    ribbons: 400,
    grit: 150,
    brinks: 64,
    plumeSprites: 3,
    particleSort: true,
  }),
  high: Object.freeze({
    groundNear: true,
    groundCells: 512,
    wallBake: [768, 192],
    wallSteps: 24,
    wallStrips: 8,
    wallEvery: 1,
    wallGrid: [256, 48],
    wallLightTaps: 2,
    wallErosion: 2,
    skyTaps: 2,
    airSlices: [3, 8, 14, 24, 40],
    sheetShells: 3,
    sheetRadius: 160,
    sheetCalm: true,
    specks: 1500,
    ribbons: 900,
    grit: 300,
    brinks: 128,
    plumeSprites: 4,
    particleSort: true,
  }),
  ultra: Object.freeze({
    groundNear: true,
    groundCells: 512,
    wallBake: [1024, 256],
    wallSteps: 24,
    wallStrips: 8,
    wallEvery: 1,
    wallGrid: [256, 48],
    wallLightTaps: 2,
    wallErosion: 2,
    skyTaps: 2,
    airSlices: [3, 8, 14, 24, 40, 66],
    sheetShells: 3,
    sheetRadius: 160,
    sheetCalm: true,
    specks: 2500,
    ribbons: 1400,
    grit: 300,
    brinks: 192,
    plumeSprites: 5,
    particleSort: true,
  }),
});

/** Upper bounds used to size buffers once. */
export const TIER_MAX = Object.freeze({ specks: 2500, ribbons: 1400, brinks: 192, plumeSprites: 5, airSlices: 6, sheetShells: 3 });

/**
 * Tier for a quality preset; unknown presets fall back to medium.
 * @param {string|undefined} preset
 * @returns {WeatherTier}
 */
export function tierFor(preset) {
  return WEATHER_TIERS[/** @type {'low'} */ (preset)] || WEATHER_TIERS.medium;
}
