/**
 * The uneven walk over open sand: the Caller crosses it in short phrases of unequal steps (a
 * long one, a quick one after it, a foot brushed low over the sand, a moment of settling), so
 * his footfalls sound like the desert's own noises and not like a beat. Our own phrases.
 *
 * It works on the gait's parameters, one set of factors for each step: the length of the step
 * (at a steady pace also its time), the reach and the lift of the foot, how softly it comes
 * down, and how the hips wait over the standing leg. The body's speed is never touched, so
 * control and camera stay as they are; a planted foot stays locked (the brushed step is made
 * in the swing).
 *
 * Pure: no three.js, no allocation per call. The order of the phrases is shuffled by a fixed
 * sequence, so the same walk gives the same steps at any frame rate.
 * @module player/body/sandPattern
 */

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/**
 * The steps. `len`: share of the usual step; `reach`: the foot lands this much further ahead
 * (rig units); `lift`: share of the swing height; `out`: wider by (rig units); `flat`: share of
 * the heel-first tilt it lands without; `hush`: how carefully he goes (0..1: calmer arms, the
 * weight further over the standing leg); `lag`: the hips wait behind the clock (rig units);
 * `drop`: the hips lower (rig units); `weight`: how hard the foot comes down (0..1).
 */
export const STEPS = {
  long: { len: 1.09, reach: 0.045, lift: 1.05, out: 0, flat: 0, hush: 0, lag: -0.012, drop: 0.006, weight: 1, drag: 0 },
  plain: { len: 0.98, reach: 0, lift: 1, out: 0, flat: 0, hush: 0.1, lag: 0, drop: 0, weight: 0.85, drag: 0 },
  quick: { len: 0.62, reach: -0.035, lift: 0.85, out: 0.006, flat: 0.3, hush: 0, lag: -0.01, drop: 0, weight: 0.65, drag: 0 },
  brush: { len: 0.92, reach: -0.03, lift: 0.3, out: 0.02, flat: 0.75, hush: 0.7, lag: 0.015, drop: 0.012, weight: 0.4, drag: 1 },
  settle: { len: 1.08, reach: -0.05, lift: 1.15, out: 0.01, flat: 0.6, hush: 1, lag: 0.035, drop: 0.02, weight: 0.35, drag: 0 },
};
const FIELDS = ['len', 'reach', 'lift', 'out', 'flat', 'hush', 'lag', 'drop'];

/**
 * The phrases. After a settled or a brushed step (the foot stands closer) comes a quick or a
 * plain one: a long one would run the rear leg out of reach. Mostly odd counts, so the marked
 * steps change feet and he never looks lame on one side.
 */
export const PHRASES = [
  ['quick', 'plain', 'long', 'brush', 'quick', 'long', 'settle'],
  ['plain', 'plain', 'brush', 'plain', 'long', 'quick', 'quick', 'plain', 'settle'],
  ['quick', 'long', 'brush', 'quick', 'settle'],
  ['plain', 'long', 'quick', 'settle', 'quick', 'plain', 'brush'],
  ['plain', 'quick', 'long', 'plain', 'settle'],
];

/** An ordinary step. */
const NONE = { len: 1, reach: 0, lift: 1, out: 0, flat: 0, hush: 0, lag: 0, drop: 0 };

/** Share of a step over which its length and foot values come in (the double support). */
const EASE = 0.16;

/** 0..1 from an integer, the same everywhere. */
function pick(n) {
  let h = Math.imul(n ^ 0x5bd1e995, 0x9e3779b1);
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

/** State of the walk: where in which phrase, the last step's values, this one's, and the mix. */
export function createSandPattern() {
  const zero = () => ({ ...NONE });
  return {
    /** How much of the pattern shows, 0..1, and for how long he has walked steadily (s). */
    w: 0, steady: 0,
    /** Half-cycle of the clock last seen, steps taken, phrase and place in it. */
    n: NaN, count: 0, phrase: -1, at: 99, phrases: 0,
    step: STEPS.plain, last: zero(), cur: zero(), out: zero(),
  };
}

/** Start over with ordinary steps (a teleport, a new game). */
export function resetSandPattern(st) {
  st.w = 0;
  st.steady = 0;
  st.n = NaN;
  st.count = 0;
  st.phrase = -1;
  st.at = 99;
  st.phrases = 0;
}

function nextStep(st) {
  st.at++;
  if (st.phrase < 0 || st.at >= PHRASES[st.phrase].length) {
    // Any phrase but the one just walked.
    const k = Math.floor(pick(++st.phrases) * (PHRASES.length - 1));
    st.phrase = st.phrase < 0 ? k : (st.phrase + 1 + k) % PHRASES.length;
    st.at = 0;
  }
  st.count++;
  st.step = STEPS[PHRASES[st.phrase][st.at]];
  for (let i = 0; i < FIELDS.length; i++) {
    const f = FIELDS[i];
    st.last[f] = st.cur[f];
    st.cur[f] = st.step[f];
  }
  // No two alike: 3 percent either way.
  st.cur.len *= 1 + 0.06 * (pick(st.count + 7919) - 0.5);
}

/**
 * Fade the pattern in or out: in over a second once he has walked steadily for a moment, out
 * at once (a tenth of a second) when he stops, turns, hurries or leaves the sand.
 * @param {ReturnType<typeof createSandPattern>} st @param {number} want 0..1 @param {number} dt s
 */
export function fadeSandPattern(st, want, dt) {
  st.steady = want > 0.5 ? st.steady + dt : 0;
  const to = st.steady > 0.5 ? want : Math.min(st.w, want);
  const max = to > st.w ? dt / 0.9 : dt / 0.12;
  st.w += clamp(to - st.w, -max, max);
  return st.w;
}

/**
 * Apply the step under way to gait parameters already filled (tables, slope, sand). The duty
 * factor is kept: a longer step takes longer, with the same share of it on both feet.
 * @param {ReturnType<typeof createSandPattern>} st
 * @param {ReturnType<import('./gait.js').createParams>} P
 * @param {number} Phi the feet's clock in cycles (left strike at whole, right at half)
 */
export function applySandPattern(st, P, Phi) {
  const n = Math.floor(2 * Phi);
  if (st.w <= 0) {
    // Not showing: the next walk opens with a new phrase, on its first whole step.
    st.at = 99;
    st.step = STEPS.plain;
    for (let i = 0; i < FIELDS.length; i++) st.last[FIELDS[i]] = st.cur[FIELDS[i]] = NONE[FIELDS[i]];
    st.n = n;
  } else if (n !== st.n) {
    st.n = n;
    nextStep(st);
  }
  const u = 2 * Phi - n;
  const kFoot = smooth(0, EASE, u);
  const kBody = smooth(0, 1, u);
  const o = st.out;
  const w = st.w;
  for (let i = 0; i < FIELDS.length; i++) {
    const f = FIELDS[i];
    o[f] = st.last[f] + (st.cur[f] - st.last[f]) * (i < 5 ? kFoot : kBody);
  }
  // A jog keeps a trace of it (4 percent), a run none.
  const jog = 0.12 * P.r * smooth(2.2, 2.8, P.vg) * (1 - smooth(4.2, 5, P.vg));
  const walk = 1 - P.r;
  P.step *= 1 + (o.len - 1) * w * (walk + jog);
  P.cadence = P.vg / P.step;
  const k = w * walk;
  const lift = 1 + (o.lift - 1) * k;
  P.K1 *= lift;
  P.K2 *= lift;
  P.K3 *= lift;
  P.width += o.out * k;
  P.strikePitch *= 1 - o.flat * k;
  P.reach = o.reach * k;
  P.hush = o.hush * k;
  P.lag = o.lag * k;
  P.drop = o.drop * k;
  P.weight = 1 + (st.step.weight - 1) * k;
  P.drag = st.step.drag * k;
  P.push = k;
  return P;
}
