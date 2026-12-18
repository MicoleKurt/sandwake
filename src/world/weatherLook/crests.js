/**
 * Brink finding for crest plumes (spec item 6, pure): a point is a brink when the ground 5 m
 * downwind is at least 1.2 m lower and the ground 5 m upwind is no more than 0.3 m higher: a lip
 * with a drop in its lee, across the wind only. A ridge running along the wind and a broad round
 * swell both fail.
 * @module world/weatherLook/crests
 */

/**
 * @param {(x: number, z: number) => number} heightFn NaN where unknown
 * @param {number} x
 * @param {number} z
 * @param {{x: number, z: number}} W unit downwind
 * @returns {number} drop in the lee (m) if a brink, else 0
 */
export function brinkDrop(heightFn, x, z, W) {
  const h0 = heightFn(x, z);
  if (!Number.isFinite(h0)) return 0;
  const hd = heightFn(x + W.x * 5, z + W.z * 5);
  if (!Number.isFinite(hd) || h0 - hd < 1.2) return 0;
  const hu = heightFn(x - W.x * 5, z - W.z * 5);
  if (!Number.isFinite(hu) || hu - h0 > 0.3) return 0;
  // A lip, not a slope: the ground just downwind of the point already falls away.
  const hn = heightFn(x + W.x * 1.5, z + W.z * 1.5);
  if (!Number.isFinite(hn) || h0 - hn < 0.15) return 0;
  // Across the wind only: a ridge running along (or obliquely to) the wind falls away to its
  // sides as much as downwind, and nothing peels off it.
  const hl = heightFn(x - W.z * 5, z + W.x * 5);
  const hr = heightFn(x + W.z * 5, z - W.x * 5);
  if (!Number.isFinite(hl) || !Number.isFinite(hr)) return 0;
  const side = h0 - Math.min(hl, hr);
  if (side > 0.5 * (h0 - hd)) return 0;
  return h0 - hd;
}

/**
 * Unit tangent of the crest line at a brink (xz), pointing to the left of the wind: the slip
 * face below the lip falls straight away from the crest, so the crest runs across its slope.
 * @param {(x: number, z: number) => number} heightFn NaN where unknown
 * @param {number} x
 * @param {number} z
 * @param {{x: number, z: number}} W unit downwind
 * @returns {{x: number, z: number}}
 */
export function brinkTangent(heightFn, x, z, W) {
  const px = x + W.x * 2.5;
  const pz = z + W.z * 2.5;
  const gx = heightFn(px + 2, pz) - heightFn(px - 2, pz);
  const gz = heightFn(px, pz + 2) - heightFn(px, pz - 2);
  let tx = -gz;
  let tz = gx;
  const len = Math.hypot(tx, tz);
  // Left of the wind is (-W.z, W.x).
  if (!(len > 1e-4)) return { x: -W.z, z: W.x };
  tx /= len;
  tz /= len;
  if (tx * -W.z + tz * W.x < 0) {
    tx = -tx;
    tz = -tz;
  }
  // A crest more than 60 degrees off the crosswind line is not one the wind peels (the brink
  // test rejects those); keep the tangent within that, so a noisy slope cannot turn a plume.
  const c = tx * -W.z + tz * W.x;
  if (c < 0.5) return { x: -W.z, z: W.x };
  return { x: tx, z: tz };
}

/**
 * Incremental brink scanner over a set of candidate points (the far ground-window texels).
 * Each `step` tests up to `budget` candidates; when a pass completes, `brinks` is replaced by
 * the best `max` found, nearest first, each with its crest tangent; `version` counts passes.
 * @param {number} max
 */
export function createBrinkScanner(max) {
  /** @type {{x: number, y: number, z: number, tx: number, tz: number, drop: number, d2: number, key: number}[]} */
  let found = [];
  const sc = {
    /** @type {{x: number, y: number, z: number, tx: number, tz: number, drop: number, d2: number, key: number}[]} */
    brinks: [],
    cursor: 0,
    max,
    /** Completed passes (the list only changes when this does). */
    version: 0,
    /**
     * @param {number} count number of candidates in a pass
     * @param {(i: number) => {x: number, z: number, key: number} | null} candidate
     * @param {(x: number, z: number) => number} heightFn
     * @param {{x: number, z: number}} W
     * @param {{x: number, z: number}} cam
     * @param {number} budget
     * @param {number} range m
     */
    step(count, candidate, heightFn, W, cam, budget, range) {
      const r2 = range * range;
      for (let n = 0; n < budget; n++) {
        if (sc.cursor >= count) {
          found.sort((a, b) => a.d2 - b.d2);
          sc.brinks = found.slice(0, sc.max);
          for (const b of sc.brinks) {
            const t = brinkTangent(heightFn, b.x, b.z, W);
            b.tx = t.x;
            b.tz = t.z;
          }
          found = [];
          sc.cursor = 0;
          sc.version++;
          return true;
        }
        const c = candidate(sc.cursor++);
        if (!c) continue;
        const d2 = (c.x - cam.x) ** 2 + (c.z - cam.z) ** 2;
        if (d2 > r2) continue;
        const drop = brinkDrop(heightFn, c.x, c.z, W);
        if (drop > 0) found.push({ x: c.x, y: heightFn(c.x, c.z), z: c.z, tx: -W.z, tz: W.x, drop, d2, key: c.key });
      }
      return false;
    },
  };
  return sc;
}
