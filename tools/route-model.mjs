/**
 * How long a first run takes (docs/notes/v2-play.md 1.3): the tour a player rides, and a time
 * estimate from the game's own constants plus a few numbers about the player. Pure. Used by
 * tests/v2-play-route.test.js and by `npm run playtest -- --tour`, which measures the same phases.
 */
import { initialKnown, revealAfterLit } from '../src/game/objectives.js';
import { WORM } from '../src/worm/wormSim.js';
import { MOUNT_TIME, DISMOUNT_TIME, HORN_TIME } from '../src/game/ride.js';

/**
 * The order and length of a tour: always to the nearest beacon the chart shows, two more shown
 * after each one is woken.
 * @param {ReadonlyArray<{id: string, x: number, z: number}>} sites
 * @returns {{ order: string[], legs: number[], total: number }}
 */
export function tourOf(sites) {
  const b = sites.map((s) => ({ id: s.id, x: s.x, z: s.z, lit: false, known: false }));
  const first = initialKnown(b);
  if (first >= 0) b[first].known = true;
  const order = [];
  const legs = [];
  let x = 0;
  let z = 0;
  let total = 0;
  for (;;) {
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < b.length; i++) {
      const d = Math.hypot(b[i].x - x, b[i].z - z);
      if (b[i].known && !b[i].lit && d < bestD) {
        bestD = d;
        best = i;
      }
    }
    if (best < 0) return { order, legs, total };
    b[best].lit = true;
    x = b[best].x;
    z = b[best].z;
    order.push(b[best].id);
    legs.push(bestD);
    total += bestD;
    for (const i of revealAfterLit(b, best)) b[i].known = true;
  }
}

/**
 * The player's side of the estimate, seconds unless said otherwise.
 */
export const PLAYER = Object.freeze({
  /** From Begin to the first sand that carries a call, looking about. */
  start: 120,
  /** Reading and trying the lessons on the first ride. */
  lessons: 60,
  finale: 40,
  /** Ridden metres per metre of the tour (turning, going round rock). */
  wander: 1.12,
  /** Share of the ride spent in a surge. */
  surge: 0.28,
  /** From a woken spire back to sand that carries a call. */
  back: 11,
  chart: 10,
  /** Three stomps begun to hooks in range. */
  wait: 28,
  /** Share of the beacons he leaves by a call; at the others the Waker still waits near by. */
  called: 1,
  /** From a woken spire back to a waiting Waker, hooks in range (measured by the tour). */
  regain: 23,
  /** Lost getting up to speed and slowing down. */
  speedUp: 5.5,
  /** From where he gets off to the spire. */
  walkIn: 36,
  /** The hold and watching it light. */
  wake: 10,
  /** Everything takes a first player this much longer. */
  mistakes: 1.2,
});

/**
 * What `npm run playtest -- --tour` measured on 22 December 2026 (game clock, seven beacons, no
 * teleport, no pause to look or read, one call): seconds in all, and the means the model has a
 * number for.
 */
export const MEASURED = Object.freeze({
  seconds: 973, called: 1 / 7, wander: 1.09, surge: 0.31, back: 18.8, wait: 28.2, regain: 24.0, speedUp: 6, walkIn: 23.5, wake: 6.6,
});

/** The numbers before v2-play, for comparison. */
export const BEFORE = Object.freeze({
  ...PLAYER, surge: 0.2, back: 16, wait: 52, speedUp: 7, walkIn: 39, mount: 2.6, dismount: 1.4,
});

/**
 * @param {number} tour metres
 * @param {number} beacons
 * @param {Partial<typeof PLAYER> & { mount?: number, dismount?: number }} [o]
 * @returns {{ fixed: number, rides: number, clean: number, first: number }} seconds: one beacon's
 *   fixed block, all rides, a run without mistakes, a first run
 */
export function runSeconds(tour, beacons, o = {}) {
  const p = { ...PLAYER, mount: MOUNT_TIME, dismount: DISMOUNT_TIME, ...o };
  const v = p.surge * WORM.V_SURGE + (1 - p.surge) * WORM.V_CRUISE;
  const rides = (p.wander * tour) / v;
  const again = p.called * (p.back + HORN_TIME + p.wait) + (1 - p.called) * p.regain;
  const fixed = p.chart + again + p.mount + p.speedUp + p.dismount + p.walkIn + p.wake;
  const clean = p.start + p.lessons + p.finale + rides + beacons * fixed;
  return { fixed, rides, clean, first: p.mistakes * clean };
}
