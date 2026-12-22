/**
 * v2-play part 3, review: the knee at the push-off of a jog and a run, on the drawn skeleton,
 * and running down a dune.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { createPlayerRig } from './helpers/playerRig.js';

let rig;
beforeAll(async () => {
  rig = await createPlayerRig();
}, 60000);

const JOG = () => ['KeyW'];
const RUN = () => ['KeyW', 'ShiftLeft'];
const CURVE = (t) => ['KeyW', 'ShiftLeft', ...(t < 2 ? [] : t < 3 ? ['KeyD'] : t < 4 ? ['KeyA'] : t < 5 ? ['KeyD'] : [])];

/** Toe-offs after 1.5 s: the lowest knee within two frames of each, and the deepest one-frame dip anywhere. */
function knees(rec) {
  let offs = 0;
  let low = 180;
  let dip = 0;
  for (const s of [-1, 1]) {
    const k = rec.map((r) => r.knee[s]);
    for (let i = 3; i < rec.length - 3; i++) {
      if (rec[i].t < 1.5) continue;
      dip = Math.max(dip, Math.min(k[i - 1], k[i + 1]) - k[i]);
      if (!rec[i - 1].planted[s] || rec[i].planted[s]) continue;
      offs++;
      for (let j = i - 2; j <= i + 2; j++) low = Math.min(low, k[j]);
    }
  }
  return { offs, low, dip };
}

describe('v2-play motion: the knee at toe-off', () => {
  for (const surface of ['sand', 'rock']) {
    for (const hz of [60, 30]) {
      for (const [name, keys, end] of [['jog', JOG, 6], ['run', RUN, 6], ['S-curve', CURVE, 6]]) {
        it(`${name} on ${surface} at ${hz} Hz: at least 15 degrees, and no one-frame dip over 10`, () => {
          const m = knees(rig.run({ hz, surface, end, keys }));
          expect(m.offs).toBeGreaterThan(9);
          expect(m.low).toBeGreaterThan(15);
          expect(m.dip).toBeLessThan(10);
        });
      }
    }
  }
});

describe('v2-play motion: run numbers on the drawn skeleton', () => {
  const steady = (rec, t0) => {
    const R = rec.filter((r) => r.t >= t0);
    let n = 0;
    let first = NaN;
    let last = NaN;
    let down = 0;
    for (let i = 1; i < R.length; i++) {
      for (const s of [-1, 1]) {
        if (R[i].planted[s]) down += 0.5 / (R.length - 1);
        if (!R[i].planted[s] || R[i - 1].planted[s]) continue;
        n++;
        if (Number.isNaN(first)) first = R[i].t;
        last = R[i].t;
      }
    }
    return { cadence: (60 * (n - 1)) / (last - first), duty: down };
  };

  it('on sand: 205 steps a minute within 4 percent, a foot down 0.22 to 0.25 of its cycle', () => {
    const m = steady(rig.run({ end: 7, keys: RUN }), 2.5);
    expect(Math.abs(m.cadence / 205 - 1)).toBeLessThan(0.04);
    expect(m.duty).toBeGreaterThan(0.215);
    expect(m.duty).toBeLessThan(0.25);
  });

  it('down a 0.5 grade: at most 235 steps a minute', () => {
    const m = steady(rig.run({ end: 4, keys: RUN, down: { x: -1400, z: -1300 } }), 1.5);
    expect(m.cadence).toBeGreaterThan(200);
    expect(m.cadence).toBeLessThan(235);
  });

  it('setting off down a 0.5 grade the hips go down over 8 frames or more, never 2 cm in one', () => {
    const rec = rig.run({ end: 0.6, keys: JOG, down: { x: -1400, z: -1300 } });
    const top = Math.max(...rec.map((r) => r.pelvis));
    const iTop = rec.findIndex((r) => r.pelvis === top);
    let iLow = iTop;
    while (iLow + 1 < rec.length && rec[iLow + 1].pelvis <= rec[iLow].pelvis) iLow++;
    expect(iLow - iTop).toBeGreaterThanOrEqual(8);
    for (let i = 1; i < rec.length; i++) expect(rec[i - 1].pelvis - rec[i].pelvis).toBeLessThan(0.02);
  });
});
