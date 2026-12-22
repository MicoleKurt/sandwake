/**
 * Air over the cape (docs/notes/v2-cape.md 5.2, M8): the weather's wind scaled by the same
 * gust field that drives the visible gust bands and the push on the player
 * (`ctx.world.wind.gust`, weather.js: `0.6 + 0.8 * gust`), low-passed at 6 Hz so a gust
 * front swells the cloth instead of snapping it. On foot the local squalls and wander of
 * body/wind.js ride on top. Pure and allocation-free.
 * @module player/cape/wind
 */

/** Gust low-pass cut-off, Hz. */
export const GUST_HZ = 6;

export function createCapeWind() {
  return { gust: 0.5, set: false, x: 0, y: 0, z: 0, speed: 0 };
}

/**
 * Gust factor for a gust field value (0..1), as weather.js applies it to the push.
 * @param {number} g
 */
export function gustFactor(g) {
  return 0.6 + 0.8 * g;
}

/**
 * Update the world-space air velocity at the Caller.
 * @param {ReturnType<typeof createCapeWind>} s
 * @param {number} dt
 * @param {{ wind?: { strength?: number, gust?: number, dir?: { x: number, y: number } }, storm?: number }} world
 * @param {boolean} onFoot
 * @param {{ x: number, y: number, z: number }} local body/wind.js local wind (on foot)
 */
export function updateCapeWind(s, dt, world, onFoot, local) {
  const g = Math.min(1, Math.max(0, world.wind?.gust ?? 0.5));
  if (!s.set) {
    s.gust = g;
    s.set = true;
  } else s.gust += (g - s.gust) * (1 - Math.exp(-dt * 2 * Math.PI * GUST_HZ));
  const k = gustFactor(s.gust);
  if (onFoot) {
    s.x = local.x * k;
    s.y = local.y * k;
    s.z = local.z * k;
  } else {
    const ws = world.wind?.strength ?? 0.3;
    const strength = 2 + 14 * ws + 12 * (world.storm ?? 0);
    const dx = world.wind?.dir?.x ?? 1;
    const dz = world.wind?.dir?.y ?? 0;
    s.x = dx * strength * k;
    s.y = 0;
    s.z = dz * strength * k;
  }
  s.speed = Math.hypot(s.x, s.y, s.z);
  return s;
}
