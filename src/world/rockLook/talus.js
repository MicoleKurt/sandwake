/**
 * Second, collider-free set of fallen blocks on a formation's talus (docs/specs/
 * scenery-realism.md P3). Today's blocks (scatter.js `placeTalus`, with colliders) stay as
 * they are; this set adds about twice as many smaller stones (0.3-1.15 m, power law,
 * denser toward the toe and under joints), and lets 5-10% of them run out up to 25 m past
 * the apron onto the ground, sunk 30-50%.
 *
 * Records use scatter.js's REC layout. Every block is under 1.2 m, so the collider pass
 * (which only takes blocks of 1.2 m and more) never sees them, and its priority is at least
 * 0.36, so the Low preset (density 0.35) never draws them.
 * @module world/rockLook/talus
 */
import { mulberry32 } from '../../core/rng.js';

const TAU = Math.PI * 2;

/**
 * @param {object} world             needs heightAt, normalAt
 * @param {any} shape                FormationShape
 * @param {object} dep
 * @param {(world: object, shape: any, phi: number, r: number) => number} dep.skirtSurfaceY
 * @param {(world: object, x: number, z: number) => number} dep.pavementTopAt
 * @param {(tab: Float32Array, phi: number) => number} dep.angLerp
 * @param {(type: number, variant: number) => number} dep.archetypeHeight
 * @param {{TYPE: number, STRIDE: number}} dep.REC
 * @param {number[]} dep.variants   variants per type
 * @param {(shape: any) => Float32Array} [dep.apronFans] debris fans ([phi, half width, height] each): most stones lie on them
 * @returns {Float32Array}
 */
export function placeTalusExtra(world, shape, dep) {
  const { spec } = shape;
  const rand = mulberry32((spec.seed ^ 0x7a1c55) >>> 0);
  let perim = 0;
  for (let k = 0; k < shape.rWall.length; k++) perim += shape.rWall[k] * (TAU / shape.rWall.length);
  const nb = Math.round(Math.min(560, Math.max(120, perim / 1.1)));
  const recs = [];
  const BOULDER = 0;
  const BLOCK = 3;
  const SCREE = 2;
  // v2-props M1 6.3: most stones lie on the debris fans.
  const fans = dep.apronFans ? dep.apronFans(shape) : null;
  for (let b = 0; b < nb; b++) {
    let ph = rand() * TAU;
    if (fans && rand() < 0.7) {
      const f = Math.floor(rand() * (fans.length / 3)) * 3;
      ph = fans[f] + (rand() + rand() - 1) * fans[f + 1];
    }
    const rw = dep.angLerp(shape.rWall, ph);
    const ro = dep.angLerp(shape.rOut, ph);
    // Denser toward the toe; more under the joint slots (the hash of the joint index).
    let t = Math.pow(rand(), 0.55);
    const runout = rand() < 0.08;
    const scale = Math.min(1.15, 0.3 + 0.85 * Math.pow(rand(), 2.6));
    const type = scale < 0.45 && rand() < 0.5 ? SCREE : rand() < 0.65 ? BLOCK : BOULDER;
    const variant = Math.floor(rand() * dep.variants[type]);
    let r;
    let y;
    const c = Math.cos(ph);
    const s = Math.sin(ph);
    const hgt = dep.archetypeHeight(type, variant) * scale;
    if (runout) {
      r = ro + 1 + 24 * Math.pow(rand(), 1.6);
      y = dep.pavementTopAt(world, spec.x + c * r, spec.z + s * r);
    } else {
      t = Math.min(0.97, t);
      r = rw + scale * 0.5 + (ro - rw - scale) * t;
      y = dep.skirtSurfaceY(world, shape, ph, r);
    }
    const sink = (runout ? 0.3 + 0.2 * rand() : 0.25 + 0.15 * rand()) * hgt;
    const y2 = runout ? y : dep.skirtSurfaceY(world, shape, ph, r + 1);
    const dr = runout ? 0 : y2 - y;
    const tx = Math.atan2(-dr * s, 1) + (rand() - 0.5) * 0.5;
    const tz = Math.atan2(dr * c, 1) + (rand() - 0.5) * 0.5;
    const priority = 0.36 + 0.64 * rand();
    recs.push(type, variant, spec.x + c * r, y - sink, spec.z + s * r, rand() * TAU, tx, tz, scale, priority, spec.palette, y);
  }
  return new Float32Array(recs);
}
