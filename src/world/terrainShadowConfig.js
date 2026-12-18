/**
 * Sizes of the far terrain self-shadow maps (shared by terrainShadow.js and its worker).
 * @module world/terrainShadowConfig
 */
import { CHART_HALF } from './heightfield.js';

/** Half extent of the far map, metres: the charted region plus a margin of occluders. */
export const FAR_HALF = CHART_HALF + 1200;
/** Far map texels per side (18.75 m texels; the shader filters it with a B-spline). */
export const FAR_N = 768;
/** Near map texels per side. */
export const NEAR_N = 512;
/** Near map texel size, metres (1024 m square around the camera). */
export const NEAR_STEP = 2;
/** Longest shadow searched, metres (a 150 m butte at 1.4 degrees). */
export const MAX_DIST = 6000;
