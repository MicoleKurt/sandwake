// The groom's outline (round 8): from the angles where the crown used to break into square steps
// and slots, at every level, with the locks as the shader draws them (hair-outline.js).
import { describe, it, expect } from 'vitest';
import { buildHair } from '../src/player/head/headHair.js';
import { buildHead } from '../src/player/head/headMesh.js';
import { raster, crown, topmost, largestPatch, GRID } from './hair-outline.js';

describe('the crown against the sky', () => {
  const head = buildHead(2);
  for (const level of [0, 1, 2]) {
    it(`level ${level}: no notch over 6 mm, no sky through it, at -40, -90 and 140 degrees`, () => {
      const hair = buildHair(level);
      for (const az of [-40, -90, 140]) {
        const img = new Uint8Array(GRID.w * GRID.h);
        raster(hair, az, 0, img);
        raster(head, az, 0, img, false);
        const c = crown(img, 70);
        expect(c.notch, `notch at ${az} (x ${c.at})`).toBeLessThanOrEqual(6);
        // (A few square millimetres of light between the outermost strands, never a slot: under 1.5%
        // of the crown.)
        expect(c.holes, `holes at ${az}`).toBeLessThan(130);
      }
    }, 60000);
  }
  it('the outline swings with the waves at the game camera (level 1, the hanging sides)', () => {
    const hair = buildHair(1);
    const img = new Uint8Array(GRID.w * GRID.h);
    raster(hair, 180, 0, img);
    // Outermost column per row from the ear to the ends, against its running mean.
    const edge = [];
    for (let y = -70; y < 20; y++) {
      let x = GRID.w - 1;
      while (x > 0 && !img[(y - GRID.y0) * GRID.w + x]) x--;
      edge.push(x);
    }
    let turns = 0;
    let dir = 0;
    let ref = edge[0];
    let swing = 0;
    for (const x of edge) {
      if (Math.abs(x - ref) >= 3) {
        const d = Math.sign(x - ref);
        if (d !== dir) turns++;
        dir = d;
        swing = Math.max(swing, Math.abs(x - ref));
        ref = x;
      } else if (dir && Math.sign(x - ref) === dir) ref = x;
    }
    expect(turns).toBeGreaterThanOrEqual(2);
  }, 60000);
  it('level 1 covers the shell over the temples and the top as the close groom does (round 9)', () => {
    // (Kind 2 counts the painted roots along the hairline too: those are the 20 to 26 mm of both levels.)
    const [a, b] = [buildHair(0), buildHair(1)];
    for (const az of [-90, -45, 45, 90]) {
      const near = largestPatch(topmost(a, head, az, 20), [2], -45, 130).size;
      const far = largestPatch(topmost(b, head, az, 20), [2], -45, 130).size;
      expect(far - near, `az ${az}`).toBeLessThan(8);
    }
  }, 90000);
  for (const level of [0, 1, 2]) {
    // (Round 9: a patch of 60 by 90 mm behind the whorl had no locks; the outline cannot show that.)
    it(`level ${level}: no bare patch over 10 mm across the back of the head`, () => {
      const hair = buildHair(level);
      const bad = [];
      for (const az of [150, 165, 180, 195, 210]) {
        for (const el of [0, 20]) {
          const p = largestPatch(topmost(hair, head, az, el), [2, 3], -45, 130);
          if (p.size > 10) bad.push(`az ${az} el ${el}: ${p.size} mm at ${p.at}`);
        }
      }
      expect(bad).toEqual([]);
    }, 90000);
  }
});
