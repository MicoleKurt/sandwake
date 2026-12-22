/**
 * Which terrain tiles a view wants, as pure functions (world/terrain.js streams and draws
 * them): the camera-centred quadtree, and the set built ahead for a saved spot while the
 * loading screen is up (`pinnedTiles`, docs/specs/loading.md L10, L11).
 * @module world/terrainTiles
 */

/** Smallest tile, metres. */
export const MIN_TILE = 48;
/** Root tile = 48 * 2^8 = 12288 m. */
export const MAX_LEVEL = 8;
const ROOT = MIN_TILE * 2 ** MAX_LEVEL;

/** The ground out to here around a saved spot is built ahead (the widest ring core/arrival.js looks at). */
export const PIN_RADIUS = 1500;
/**
 * Most tiles kept for a saved spot, nearest first. A tile is about 0.21 MB of arrays, so this is
 * 38, 46, 59 and 72 MB. It is always less than the full view at the new place, which Continue
 * builds beside the old one anyway: the peak of the tile pool does not rise.
 * @type {Record<string, number>}
 */
export const PIN_LIMIT = { low: 180, medium: 220, high: 280, ultra: 340 };

/** Numeric tile key: level, ix, iz packed into a safe integer. */
export function tileKey(level, ix, iz) {
  return level * 2 ** 42 + (ix + 2 ** 20) * 2 ** 21 + (iz + 2 ** 20);
}

/**
 * Walk the tiles a camera at (x, z) wants.
 * @param {{ x: number, z: number, lift?: number }} eye  lift: metres the camera is higher than 30 m above ground
 * @param {{ viewDistance: number, lodSplit: number }} quality
 * @param {(key: number, level: number, x0: number, z0: number, size: number, d: number) => void} add
 *   d: distance from the camera to the tile
 */
export function selectTiles({ x, z, lift = 0 }, quality, add) {
  const vd = quality.viewDistance;
  const visit = (level, ix, iz) => {
    const size = MIN_TILE * 2 ** level;
    const x0 = ix * size;
    const z0 = iz * size;
    const dx = Math.max(x0 - x, 0, x - (x0 + size));
    const dz = Math.max(z0 - z, 0, z - (z0 + size));
    const d = Math.sqrt(dx * dx + dz * dz + lift * lift);
    if (d > vd) return;
    if (level > 0 && d < quality.lodSplit * size) {
      visit(level - 1, ix * 2, iz * 2);
      visit(level - 1, ix * 2 + 1, iz * 2);
      visit(level - 1, ix * 2, iz * 2 + 1);
      visit(level - 1, ix * 2 + 1, iz * 2 + 1);
      return;
    }
    add(tileKey(level, ix, iz), level, x0, z0, size, d);
  };
  const r1 = Math.floor((x + vd) / ROOT);
  const c1 = Math.floor((z + vd) / ROOT);
  for (let iz = Math.floor((z - vd) / ROOT); iz <= c1; iz++) for (let ix = Math.floor((x - vd) / ROOT); ix <= r1; ix++) visit(MAX_LEVEL, ix, iz);
}

/** @param {{x0: number, z0: number, size: number}} a @param {{x0: number, z0: number, size: number}} b */
export function overlaps(a, b) {
  return a.x0 < b.x0 + b.size && b.x0 < a.x0 + a.size && a.z0 < b.z0 + b.size && b.z0 < a.z0 + a.size;
}

/**
 * The tiles to build ahead for a camera that will jump to `eye`: everything it wants within
 * `PIN_RADIUS`, and everything else that lies on a wide tile of the present view covering that
 * ground (the terrain keeps such a tile on screen, over the finished ones, until every
 * replacement on it is ready). Nearest first, at most `limit`.
 * @param {{ x: number, z: number }} eye
 * @param {Iterable<{ key: number, x0: number, z0: number, size: number }>} present tiles the present view wants
 * @param {{ viewDistance: number, lodSplit: number }} quality
 * @param {number} limit
 */
export function pinnedTiles(eye, present, quality, limit) {
  /** @type {{ key: number, level: number, x0: number, z0: number, size: number, d: number }[]} */
  const all = [];
  const keys = new Set();
  selectTiles(eye, quality, (key, level, x0, z0, size, d) => {
    keys.add(key);
    all.push({ key, level, x0, z0, size, d });
  });
  const covering = [];
  for (const t of present) {
    if (keys.has(t.key)) continue;
    const dx = Math.max(t.x0 - eye.x, 0, eye.x - (t.x0 + t.size));
    const dz = Math.max(t.z0 - eye.z, 0, eye.z - (t.z0 + t.size));
    if (Math.hypot(dx, dz) <= PIN_RADIUS) covering.push(t);
  }
  return all
    .filter((t) => t.d <= PIN_RADIUS || covering.some((c) => overlaps(c, t)))
    .sort((a, b) => a.d - b.d)
    .slice(0, limit);
}
