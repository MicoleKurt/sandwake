// The cape on the real Caller (riderMesh.js built in Node): the cloak's render mesh against the
// real body colliders and the real skinned body, in the poses the review found clipping in
// (the mount leap with the arms thrown forward), plus idle, walk, run, ride and the horn stomp.
import { describe, it, expect, beforeAll } from 'vitest';
import { buildCaller, pose, bodySurface, pokeThrough, colliderPenetration } from './cape-rig-helpers.js';
import { CAPSULE } from '../src/player/cloth.js';

/** The limbs: arms, forearms, thighs and shins. */
const LIMBS = ['armL', 'armR', 'foreL', 'foreR', 'thighL', 'thighR', 'thighFrontL', 'thighFrontR', 'shinL', 'shinR'].reduce((m, k) => m | (1 << CAPSULE[k]), 0);
/** The yoke lies on the yoke's own upper-arm capsules (cloth.js slots 12 and 13) instead. */
const YOKE_LIMBS = (LIMBS & ~((1 << CAPSULE.armL) | (1 << CAPSULE.armR))) | (1 << 12) | (1 << 13);

const POSES = [
  ['idle', { mode: 'foot', speed: 0 }],
  ['walk', { mode: 'foot', speed: 2.5 }],
  ['run', { mode: 'foot', speed: 7.6 }],
  ['stomp (horn)', { mode: 'foot', speed: 0, horn: true }],
  ['mount', { mode: 'mount', speed: 20, saddle: true }],
  ['ride, still (after the mount)', { mode: 'ride', speed: 0, saddle: true }],
  ['ride 62 m/s', { mode: 'ride', speed: 62, saddle: true }],
];
const PARTS = ['cloth', 'leather', 'skin'];

describe('cape on the real rider', () => {
  let c;
  const masks = {};
  beforeAll(async () => {
    c = await buildCaller('high');
    // Body under the cloak at rest (gear worn over it, the horn and its strap, is left out).
    for (const m of PARTS) masks[m] = pokeThrough(c.cape, bodySurface(c, [m]), { vMax: 0.75, reach: 0.08, inside: true }).flags;
  }, 60000);

  it('fits cover spheres to the body under the cloak, leaving no bulge over 4 mm at rest', () => {
    const fit = c.cape.bodyFit();
    expect(fit.length).toBeGreaterThan(4);
    expect(fit.length).toBeLessThanOrEqual(20);
    expect(fit.left).toBeLessThan(0.0045);
  });

  for (const [name, pv] of POSES) {
    it(`${name}: no render vertex inside the body colliders, no body through the back or shoulders`, () => {
      pose(c, pv, 90);
      let pen = 0;
      let penAt = null;
      let poke = 0;
      let pokeBack = 0;
      let pokeAt = null;
      for (let f = 0; f < 20; f++) {
        pose(c, pv, 2);
        // Every render vertex of both layers, away from the open front edges (where an arm thrown
        // forward or a kneeling shin comes out past the edge): below the yoke against every
        // collider; on the yoke (below the pinned neckline cell) against the limbs. The yoke is
        // checked against the body itself by the poke test below: the torso capsules' round
        // tops stand outside the flat upper back, where the yoke lies.
        const S = c.cape.pieces[0].mesh.S;
        const P = c.cape.pieces[0].pinRows;
        for (const q of [colliderPenetration(c.cape, P * S.sub, 0.08), colliderPenetration(c.cape, S.sub, 0.08, YOKE_LIMBS, P * S.sub - 1)]) {
          if (q.depth > pen) {
            pen = q.depth;
            penAt = q;
          }
        }
        for (const m of PARTS) {
          const body = bodySurface(c, [m]);
          poke = Math.max(poke, pokeThrough(c.cape, body, { vMax: 0.75, mask: masks[m], edge: 0.06 }).count);
          const pb = pokeThrough(c.cape, body, { vMax: 0.75, mask: masks[m], edge: 0.23, tol: 0.004 });
          if (pb.count > pokeBack) {
            pokeBack = pb.count;
            pokeAt = [m, ...pb.sample.map((v) => +v.toFixed(3)), +pb.worst.toFixed(4)];
          }
        }
      }
      // Within the chord sag of the render surface round the torso (cells 6 to 7 cm wide).
      expect(pen, JSON.stringify(penAt)).toBeLessThan(0.009);
      // Nothing of the body through the back, the shoulder blades or the tops of the shoulders
      // (u 0.23 to 0.77) by more than 4 mm (the outer face is 1.5 mm out, the cloth 3 mm thick).
      // The front panels at the arm openings may show a few vertices of a sleeve at the end of a
      // sprint arm swing (counted below); since review round 2 the yoke lies on slimmer arm
      // capsules, and at u 0.2 to 0.23 over the upper arm one sleeve vertex may show by 7 mm.
      expect(pokeBack, JSON.stringify(pokeAt)).toBe(0);
      // Elsewhere (the front panels by the arm openings, the neckline's front corners): at most a
      // few vertices of a sleeve at the end of a sprint arm swing, or of the jerkin collar.
      console.log(`${name}: ${poke} body vertices through the front panels`);
      expect(poke).toBeLessThanOrEqual(25);
    }, 60000);
  }
});
