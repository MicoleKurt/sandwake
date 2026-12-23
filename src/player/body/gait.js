/**
 * The Caller's gait (docs/specs/v2-motion.md): one model, continuous in speed from a stand
 * to a sprint. Tables over gait speed, the foot roll, the swing path, the pelvis curve, the
 * arm swing, the ground-speed tracker and the foot state machine that locks a planted foot
 * in the world so it cannot slide.
 *
 * Pure: no three.js, no ctx, no allocation per call (functions fill `out` arguments, state
 * objects are created once). Distances in the tables are rig units (the rig is scaled by
 * `S` to the world); world positions are world metres.
 *
 * Conventions: forward distances are positive ahead of the hip joint; heights are above the
 * ground; sides -1 left, +1 right; a world yaw `y` faces (-sin y, -cos y).
 * @module player/body/gait
 */

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const frac = (x) => x - Math.floor(x);
const angDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
/** Both sides, left then right (a module constant: the per-frame loops allocate nothing). */
const SIDES2 = Object.freeze([-1, 1]);
/** Shortest clock swing, seconds (a sprint's swing is about 0.3 s). */
const SWING_MIN = 0.15;
/** Swing progress at which Low samples the ground under a swing foot (one height each). */
const LOW_GROUND_W = Object.freeze([0.1, 0.25, 0.4, 0.55, 0.7, 0.85]);

/** Rig facts (section 3). */
export const LEG = {
  thigh: 0.43,
  shin: 0.42,
  /** Longest hip-to-ankle distance ever requested (0.997 of the leg: 9 degrees of knee). */
  max: 0.8475,
  ankleH: 0.08,
  /** Standing hip joint height (pelvis 0.95, hip 0.03 below it). */
  hipY: 0.92,
  hipX: 0.095,
  /** Foot: heel behind the ankle, ball ahead of it, toe tip ahead of it. */
  heel: 0.075,
  ball: 0.14,
  toe: 0.21,
};

/** Hip-to-ankle length at a knee flexion, rig units. */
const legAt = (deg) => Math.sqrt(LEG.thigh ** 2 + LEG.shin ** 2 + 2 * LEG.thigh * LEG.shin * Math.cos((deg * Math.PI) / 180));

/**
 * Toe-off at a run: the leg drives out long behind him but the knee never locks. From
 * `soft` (34 degrees of knee) the leg lengthens less and less toward `hard` (21 degrees): the
 * heel comes up over the ball instead, up to `pitch`; past that the foot leaves the ground.
 * Near straight a centimetre of reach is ten degrees of knee, so the leg may not run into its
 * end: it did, and the knee snapped straight and folded again within two frames.
 */
export const TOE_OFF = { soft: legAt(34), hard: legAt(21), pitch: -1.35 };
/**
 * The same for a walk: the leg he stands on stays long (18 to 9 degrees of knee) until the other
 * foot is down, and the heel comes up only as fast as the leg asks for it. A heel lifted by the
 * clock folded the knee with the thigh still upright under him, which was the shuffle. With the
 * weight off it the knee gives (`pre`, 42 to 28 degrees) and he pushes off over the toes.
 */
const WALK_OFF = { soft: legAt(18), hard: legAt(9.5), preSoft: legAt(42), preHard: legAt(28) };
/** Reaching for the ground at a run the knee keeps 17 degrees too (15 to 20 at the strike). */
const REACH = { soft: legAt(27), hard: legAt(17) };
/** A walk's leg swings through to nearly straight and lands on the heel. */
const WALK_REACH = { soft: legAt(22), hard: legAt(10) };

/** Leg length `L` eased toward `hard` from `soft` on. */
export function softLeg(L, soft = TOE_OFF.soft, hard = TOE_OFF.hard) {
  return L <= soft ? L : soft + (hard - soft) * (1 - Math.exp(-(L - soft) / (hard - soft)));
}

/** Heel sink of a planted foot in soft sand, metres (player.js and riderMesh.js read it here). */
export const SAND_SINK = 0.04;
/** The ball sinks this much further as the weight rolls onto it, metres. */
const SAND_TOE = 0.012;

const row = (a) => new Float32Array(a);

/**
 * Gait tables, piecewise linear in gait speed (v2-play 3.2, movement reference section 1).
 * A walk and a run are two different gaits, each with its own columns: at 2.0 m/s both exist
 * and the latch (`stepLatch`) picks one. One table through both held a flat hybrid from 1.9
 * to 2.6 m/s (no bob, duty factor 0.47), which was the pace he climbed dunes at.
 */
export const WALK_GAIT = {
  v: row([0, 0.7, 1.4, 1.9, 2.3]),
  step: row([0.3, 0.53, 0.77, 0.89, 0.95]),
  Lf: row([0.12, 0.23, 0.345, 0.375, 0.375]),
  Lb: row([0.16, 0.32, 0.405, 0.42, 0.44]),
  adv: row([0.145, 0.145, 0.145, 0.145, 0.145]),
  strikePitch: row([0.2, 0.26, 0.3, 0.3, 0.3]),
  offPitch: row([-0.6, -0.8, -0.9, -0.9, -0.9]),
  K1: row([0.05, 0.07, 0.105, 0.12, 0.125]),
  K2: row([0.03, 0.035, 0.045, 0.05, 0.05]),
  K3: row([0.02, 0.025, 0.036, 0.04, 0.04]),
  paw: row([0.0, 0.01, 0.02, 0.03, 0.03]),
  width: row([0.075, 0.068, 0.062, 0.06, 0.06]),
  Ar: row([0, 0, 0, 0, 0]),
  lean: row([0.0, 0.02, 0.035, 0.05, 0.055]),
};
export const RUN_GAIT = {
  v: row([1.8, 2.6, 3.2, 4.25, 5.0, 6.5, 7.65, 9.0]),
  step: row([0.68, 0.95, 1.13, 1.44, 1.63, 1.95, 2.09, 2.15]),
  Lf: row([0.13, 0.165, 0.185, 0.205, 0.225, 0.25, 0.25, 0.25]),
  Lb: row([0.27, 0.395, 0.418, 0.433, 0.46, 0.5, 0.5, 0.5]),
  adv: row([0.145, 0.145, 0.145, 0.145, 0.145, 0.14, 0.135, 0.135]),
  strikePitch: row([0.2, 0.2, 0.18, 0.1, 0.06, 0.0, -0.05, -0.08]),
  offPitch: row([-0.9, -0.9, -0.92, -0.95, -1.0, -1.08, -1.1, -1.1]),
  K1: row([0.18, 0.19, 0.23, 0.28, 0.31, 0.38, 0.49, 0.53]),
  // K2 (ankle passing under the hip) well under the heel kick K1, K3 and the reach-past
  // low; with the ankle still 0.30 up under the hip the thigh rose to 85 degrees at a jog.
  K2: row([0.09, 0.09, 0.1, 0.11, 0.13, 0.17, 0.2, 0.22]),
  K3: row([0.05, 0.05, 0.05, 0.06, 0.06, 0.07, 0.08, 0.08]),
  paw: row([0.03, 0.04, 0.05, 0.06, 0.07, 0.09, 0.1, 0.11]),
  width: row([0.065, 0.065, 0.062, 0.058, 0.055, 0.05, 0.045, 0.045]),
  Ar: row([0.036, 0.035, 0.033, 0.029, 0.026, 0.023, 0.022, 0.021]),
  lean: row([0.1, 0.15, 0.18, 0.2, 0.23, 0.3, 0.33, 0.35]),
};
const KEYS = ['step', 'Lf', 'Lb', 'adv', 'strikePitch', 'offPitch', 'K1', 'K2', 'K3', 'paw', 'width', 'Ar', 'lean'];

/** The walk-run latch: on above `up`, off below `down` (m/s), mixed in at `rate` 1/s (about 0.25 s). */
export const LATCH = { up: 2.2, down: 1.9, mid: 2.05, rate: 10 };

/**
 * Walk or run, latched (Froude 0.5 is 2.16 m/s for his leg): state `{ on, w }`, `w` the run
 * weight for `gaitParams`.
 * @param {{ on: boolean, w: number }} st @param {number} vg gait speed, m/s @param {number} dt
 */
export function stepLatch(st, vg, dt) {
  if (vg > LATCH.up) st.on = true;
  else if (vg < LATCH.down) st.on = false;
  const to = st.on ? 1 : 0;
  st.w += (to - st.w) * (1 - Math.exp(-LATCH.rate * Math.max(0, dt)));
  if (Math.abs(to - st.w) < 0.004) st.w = to;
  return st.w;
}

/**
 * Arm table: speeds and values, radians on the trunk. The walk reads up to 1.9 m/s, the run from
 * 2.6. F and B are how far the upper arm goes ahead of and behind the trunk: always further back
 * than forward, the elbow driven past the ribs (with F over B the bent forearms stood out level in
 * front and never left it). E is the elbow's middle bend, `open` how far it opens and closes
 * about that: the forearm falls as the arm goes back and folds as it comes through.
 */
const AV = row([1.4, 1.9, 2.6, 4.25, 7.65, 9.0]);
const ARM = {
  F: row([0.2, 0.28, 0.24, 0.32, 0.56, 0.6]),
  B: row([0.33, 0.5, 0.56, 0.74, 0.83, 0.89]),
  E: row([0.29, 0.36, 1.42, 1.52, 1.54, 1.54]),
  open: row([0.18, 0.27, 0.34, 0.42, 0.46, 0.46]),
};

/** Index and weight of `x` in the sorted column array `xs`. */
function locate(xs, x, out) {
  const n = xs.length;
  if (x <= xs[0]) {
    out.i = 0;
    out.t = 0;
    return out;
  }
  if (x >= xs[n - 1]) {
    out.i = n - 2;
    out.t = 1;
    return out;
  }
  let i = 0;
  while (x > xs[i + 1]) i++;
  out.i = i;
  out.t = (x - xs[i]) / (xs[i + 1] - xs[i]);
  return out;
}
const loc = { i: 0, t: 0 };
const locR = { i: 0, t: 0 };
const at = (tab, l) => tab[l.i] + (tab[l.i + 1] - tab[l.i]) * l.t;

/** Quickest run cadence down a slope, rig steps a second (230 a minute at the rig's scale of 1.015). */
const RUN_CADENCE = (230 / 60) * 1.015;

/** Create a gait parameter object (filled by `gaitParams`). */
export function createParams() {
  return {
    vg: 0,
    step: 0, Lf: 0, Lb: 0, adv: 0, strikePitch: 0, offPitch: 0, K1: 0, K2: 0, K3: 0, paw: 0, width: 0, Ar: 0, lean: 0,
    /** Contact length (ground covered while one foot is planted), duty factor, run and sprint weights. */
    Lc: 0, beta: 0, r: 0, s: 0,
    /** Steps per second. */
    cadence: 0,
    /** Shift of the heel rise through the stance (terrain: climbing rises onto the ball early). */
    hRise: 0,
    /**
     * This step's own ways (sandPattern.js; nothing without it): landing further ahead, how
     * carefully he goes, the hips behind the clock and lower (rig units), how hard the foot
     * comes down and whether it brushed the sand.
     */
    reach: 0, hush: 0, lag: 0, drop: 0, weight: 1, drag: 0,
    /** The walk's own push-off, 0..1: the leg stays long, the heel follows it up. */
    push: 0,
  };
}

/**
 * Fill the gait parameters for a gait speed: the walk and the run tables mixed by the run
 * weight.
 * @param {number} vg m/s
 * @param {ReturnType<typeof createParams>} out
 * @param {number} [rW] run weight 0..1 (`stepLatch`); without it a run from 2.05 m/s
 */
export function gaitParams(vg, out, rW) {
  const v = Number.isFinite(vg) ? Math.max(0, vg) : 0;
  const r = rW === undefined ? (v >= LATCH.mid ? 1 : 0) : clamp(rW, 0, 1);
  locate(WALK_GAIT.v, v, loc);
  locate(RUN_GAIT.v, v, locR);
  for (let k = 0; k < KEYS.length; k++) {
    const key = KEYS[k];
    out[key] = r <= 0 ? at(WALK_GAIT[key], loc) : r >= 1 ? at(RUN_GAIT[key], locR) : lerp(at(WALK_GAIT[key], loc), at(RUN_GAIT[key], locR), r);
  }
  out.vg = v;
  out.r = r;
  out.hRise = 0;
  out.reach = 0;
  out.hush = 0;
  out.lag = 0;
  out.drop = 0;
  out.weight = 1;
  out.drag = 0;
  out.push = 1 - r;
  derive(out);
  return out;
}

/** Derived values from the stored ones. */
function derive(P) {
  P.Lc = P.Lf + P.Lb + P.adv;
  P.beta = clamp(P.Lc / (2 * P.step), 0.05, 0.95);
  P.s = smooth(5.0, 7.65, P.vg) * P.r;
  P.cadence = P.vg / P.step;
}

/**
 * Terrain factors (section 10) applied to filled parameters: slope along travel `rise`
 * (rise per metre, + uphill), soft sand, water. Returns the step factor `kStep` and
 * the extra lean and pelvis base offsets in `out`.
 * @param {ReturnType<typeof createParams>} P
 * @param {number} rise @param {boolean} sand @param {boolean} water
 * @param {{ kStep: number, slopeLean: number, base: number, arms: number, armsOut: number }} out
 */
export function terrainParams(P, rise, sand, water, out) {
  const rs = clamp(Number.isFinite(rise) ? rise : 0, -0.8, 0.8);
  let kStep = 1;
  out.slopeLean = 0;
  out.base = 0;
  out.arms = 1;
  out.armsOut = 0;
  if (rs > 0) {
    // Shorter steps uphill, but not a scurry: the player is already slowed by 1/(1 + 1.4
    // rise), which shortens the step through the table (a floor of 0.6 gave 4.7 steps a
    // second at 2.4 m/s on a 0.53 grade, quicker than a sprint).
    // Round 2: a floor of 0.85 left 0.77 m steps at 2.4 m/s up a 0.53 grade with flight
    // between them (a bound); 0.7 gives about 0.62 m on sand, 3.9 steps a second.
    // v2-play 3.6: on a gentle rise people keep their step (cadence at most 4 percent up at a
    // run, none at a walk); the short steps come in from a 0.25 grade to the steep face.
    kStep = lerp(clamp(1 - 0.25 * rs * P.r, 0.94, 1), clamp(1 - 0.9 * rs, lerp(0.64, 0.7, P.r), 1), smooth(0.25, 0.5, rs));
    P.Ar *= kStep;
    // 0.3 degrees of lean a degree of slope (twice that read as leaning into a wall).
    out.slopeLean = Math.min(0.14, 0.3 * Math.atan(rs));
    const k = 1 + 0.6 * rs;
    // The heel kick comes down with the rise (the rear shin kicked up along the slope); the
    // forward swing clears the rising ground (the floor in updateFeet keeps the sole clear).
    P.K1 *= Math.max(0.45, 1 - rs);
    P.K2 *= k;
    P.K3 *= k;
    P.strikePitch -= 0.4 * rs;
    P.Lf *= 1 - 0.3 * rs;
    // A steep climb: knees kept bent (the hip a little lower, so the rear foot stays in reach
    // instead of leaving early and leaving him in the air) and up onto the ball early.
    const st = smooth(0.1, 0.5, rs);
    out.base = -0.035 * st;
    P.hRise = -0.25 * st;
  } else if (rs < 0) {
    // Downhill: low swings (the ground behind is higher, so the heel kick read from behind
    // as a boot at the shoulder blades), a shorter push behind, shorter steps with more
    // stance and less flight, the trunk back.
    const a = -rs;
    kStep = clamp(1 - 0.4 * a, 0.8, 1);
    // Lower still with the run weight: at a sprint the table's heel kick is 0.52 m.
    const k = Math.max(0.35, 1 - (0.8 + 0.3 * P.r) * a);
    P.K1 *= k;
    P.K2 *= k;
    P.K3 *= k;
    // Steep (from a 0.1 grade, fully at 0.25): the heel kick at most 0.23 m (0.145 at a full sprint) under a
    // run's swing so the folded knee stays near 120 degrees (the boot showed at hip height beside
    // the cloak from behind).
    P.K1 = Math.min(P.K1, lerp(P.K1, lerp(0.23, 0.145, P.s), smooth(0.1, 0.25, a)));
    P.Lb *= Math.max(0.5, 1 - lerp(0.5, 0.75, P.r) * a);
    out.slopeLean = Math.max(-0.14, -0.3 * Math.atan(a));
    P.strikePitch = Math.min(0.4, P.strikePitch + 0.15 * a);
    // Roll further over the planted foot: more stance, less flight. A walk also reaches ahead to
    // brake; a run does not (the ground ahead is out of the leg's reach without a squat).
    P.Lf *= 1 + lerp(0.1, -0.1, P.r) * a;
    P.adv *= 1 + 0.8 * a;
    // (The hips hardly lower: the leg behind stands on higher ground and is bent enough by that.)
    out.base = -0.015 * a;
  }
  if (sand) {
    // The feet sink by their own rule and the pelvis stands on the lowest planted foot. Both
    // keep their step on sand (the slower pace has shortened it already: 6 percent more off the
    // run made 221 steps a minute of 205); the knee lifts more and the foot reaches a little.
    P.K1 *= 1.15;
    P.K2 *= 1.15;
    P.Lf *= 1.05;
    P.width *= 1.1;
  }
  if (water) {
    if (P.vg < 2) {
      P.K1 *= 1.6;
      P.K2 *= 1.6;
      P.K3 *= 1.6;
    }
    kStep *= 0.85;
    out.armsOut = 0.15;
  }
  out.kStep = kStep;
  // The step itself scales with kStep, and the stance with it (contact length, duty factor).
  const step0 = P.step;
  P.step *= kStep;
  // Down a slope at a run: longer strides rather than more than 230 steps a minute (275 down a
  // 0.53 grade read as a scurry).
  if (rs < 0 && P.r > 0) P.step = Math.max(P.step, P.r * Math.min(step0, P.vg / RUN_CADENCE));
  let lc = P.Lf + P.Lb + P.adv;
  // Climbing a steep face under 3.5 m/s: a foot always down (duty factor 0.55, no flight).
  const climb = smooth(0.15, 0.3, rs) * (1 - smooth(3.0, 3.6, P.vg));
  if (climb > 0) {
    const t = lerp(lc, Math.max(lc, 1.1 * P.step), climb);
    const k = (t - P.adv) / Math.max(1e-4, P.Lf + P.Lb);
    P.Lf *= k;
    P.Lb *= k;
    lc = t;
  }
  // Climbing, the stance sits forward: ahead the ground rises toward the hip, behind it falls
  // away (a foot 0.3 m behind on a 0.5 grade is out of reach; it left the ground early while
  // the other was still up, a hop at every step).
  const fwd = smooth(0.1, 0.4, rs);
  if (fwd > 0) {
    const lb = lerp(P.Lb, Math.min(P.Lb, 0.25), fwd);
    P.Lf += P.Lb - lb;
    P.Lb = lb;
  }
  const want = Math.min(lc, P.step * 2 * 0.95);
  if (want < lc) {
    const k = (want - P.adv) / Math.max(1e-4, P.Lf + P.Lb);
    P.Lf *= k;
    P.Lb *= k;
  }
  derive(P);
  return out;
}

// ---------------------------------------------------------------------------------------
// Foot roll and the closed form.

/**
 * Ankle position from the heel contact point for a foot pitch (section 6.1): toes up pivots
 * on the heel, heel up on the ball. Flat gives (0.075, 0.08).
 * @param {number} pitch toes up +, heel up -
 * @param {{ x: number, y: number }} out x forward from the heel, y up from the ground
 */
export function rollAnkle(pitch, out) {
  const a = Math.abs(pitch);
  const c = Math.cos(a);
  const s = Math.sin(a);
  if (pitch >= 0) {
    out.x = LEG.heel * c - LEG.ankleH * s;
    out.y = LEG.ankleH * c + LEG.heel * s;
  } else {
    out.x = LEG.heel + LEG.ball - LEG.ball * c + LEG.ankleH * s;
    out.y = LEG.ball * s + LEG.ankleH * c;
  }
  return out;
}

/** The walk's own heel rise starts here in the stance (before it only as the leg asks for it). */
const WALK_HEEL = 0.66;

/**
 * Foot pitch through the stance (heel rocker, flat, heel rise).
 * @param {number} sp stance progress 0..1
 * @param {ReturnType<typeof createParams>} P
 */
export function stancePitch(sp, P) {
  // The walk's heel leaves the ground at a third of the cycle: later, the hip dipped 2 cm as
  // the leg ran out of reach over a flat foot and rose again with the heel.
  const h0 = WALK_HEEL + (P.hRise || 0);
  return P.strikePitch * (1 - smooth(0, 0.14, sp)) + P.offPitch * smooth(h0, 1, sp);
}

/** Uniform Catmull-Rom through five keys at 0, .25, .5, .75, 1. */
function catmull5(k0, k1, k2, k3, k4, w) {
  const x = clamp(w, 0, 1) * 4;
  const i = Math.min(3, Math.floor(x));
  const t = x - i;
  const p1 = i === 0 ? k0 : i === 1 ? k1 : i === 2 ? k2 : k3;
  const p2 = i === 0 ? k1 : i === 1 ? k2 : i === 2 ? k3 : k4;
  const p0 = i === 0 ? 2 * k0 - k1 : i === 1 ? k0 : i === 2 ? k1 : k2;
  const p3 = i === 3 ? 2 * k4 - k3 : i === 2 ? k4 : i === 1 ? k3 : k2;
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

/** Smoothstep between pitch keys of the swing. */
function swingPitchKeys(w, th0, P) {
  const k1 = -lerp(0.9, 1.3, P.s);
  if (w < 0.25) return lerp(th0, k1, smooth(0, 0.25, w));
  if (w < 0.6) return lerp(k1, -0.3, smooth(0.25, 0.6, w));
  if (w < 0.9) return lerp(-0.3, P.strikePitch, smooth(0.6, 0.9, w));
  return P.strikePitch;
}

/** How much later than a walk's a run's heel kick comes. */
const RUN_FOLD = 0.18;
/** Swing progress over which the speed the foot left the ground with dies out. */
const CARRY = 0.3;

/**
 * Forward swing path (section 6.2). `df` is the foot's speed over the hip as it leaves the
 * ground (per unit of w): it goes on moving back for a moment instead of stopping dead.
 */
function swingForward(w, f0, fEnd, paw, df = 0) {
  const wp = 0.82;
  const peak = fEnd + paw;
  if (w < wp) {
    const e = Math.pow(clamp(w / wp, 0, 1), 1.25);
    const c = w < CARRY ? df * w * (1 - w / CARRY) ** 2 : 0;
    return f0 + (peak - f0) * e * e * (3 - 2 * e) + c;
  }
  const q = (w - wp) / (1 - wp);
  return peak - paw * q * q;
}

const rollTmp = { x: 0, y: 0 };

/**
 * Swing pose at progress w, rig units: forward of the hip, ankle height above the ground,
 * sideways from the midline, pitch.
 * @param {number} w 0..1
 * @param {{ f0: number, y0: number, x0: number, th0: number, fEnd: number, xEnd: number, paw: number, side: number }} S
 * @param {ReturnType<typeof createParams>} P
 * @param {{ f: number, y: number, x: number, pitch: number }} out
 */
export function swingPose(w, S, P, out) {
  out.f = swingForward(w, S.f0, S.fEnd, S.paw, S.df || 0);
  const yS = rollAnkle(P.strikePitch, rollTmp).y;
  const h = LEG.ankleH;
  // A run folds the leg over the first third of the swing (highest heel at w 0.34, not 0.25).
  const wk = w - RUN_FOLD * P.r * Math.sin(Math.PI * w) * (1 - w);
  out.y = h + catmull5(S.y0 - h, P.K1, P.K2, P.K3, yS - h, wk);
  // A run's foot starts to rise at the speed the heel was rising with (the spline alone left at
  // full speed: 10 cm in the first frame).
  if (P.r > 0 && wk < 0.25) {
    const t = wk * 4;
    const a = S.y0 - h;
    const m0 = (0.25 * (S.dy || 0)) / (1 - RUN_FOLD * P.r * Math.PI);
    const m1 = 0.5 * (P.K2 - a);
    const t2 = t * t;
    const t3 = t2 * t;
    out.y = lerp(out.y, h + (2 * t3 - 3 * t2 + 1) * a + (t3 - 2 * t2 + t) * m0 + (3 * t2 - 2 * t3) * P.K1 + (t3 - t2) * m1, P.r);
  }
  // A walk's swing never rises above the higher of its lift and K1 (no spline overshoot).
  if (P.r < 0.5) out.y = Math.min(out.y, h + Math.max(S.y0 - h, P.K1));
  // Never under a standing ankle (a foot lifting out of sand starts lower, at its sink).
  const yMin = Math.min(LEG.ankleH, S.y0);
  if (out.y < yMin) out.y = yMin;
  out.x = S.x0 + (S.xEnd - S.x0) * smooth(0, 1, w) + S.side * 0.015 * Math.sin(Math.PI * w);
  out.pitch = swingPitchKeys(w, S.th0, P);
  return out;
}

const cfSwing = { f0: 0, y0: 0, x0: 0, th0: 0, fEnd: 0, xEnd: 0, paw: 0, side: 1, df: 0, dy: 0 };
const cfTmp = { f: 0, y: 0, x: 0, pitch: 0 };

/**
 * The gait as a pure function of the foot's own cycle position (section 6.4), rig units.
 * @param {number} u 0..1, 0 at strike
 * @param {ReturnType<typeof createParams>} P
 * @param {number} side
 * @param {{ f: number, y: number, x: number, pitch: number, planted: boolean, sp: number, w: number, heel: number }} out
 */
export function footPose(u, P, side, out) {
  const uu = frac(u);
  out.x = side * P.width;
  if (uu < P.beta) {
    const sp = uu / P.beta;
    const pitch = stancePitch(sp, P);
    rollAnkle(pitch, rollTmp);
    const heel = P.Lf - LEG.heel - sp * P.Lc;
    out.heel = heel;
    out.f = heel + rollTmp.x;
    out.y = rollTmp.y;
    out.pitch = pitch;
    out.planted = true;
    out.sp = sp;
    out.w = 0;
    return out;
  }
  const w = (uu - P.beta) / (1 - P.beta);
  const p0 = P.offPitch;
  rollAnkle(p0, rollTmp);
  cfSwing.f0 = P.Lf - LEG.heel - P.Lc + rollTmp.x;
  cfSwing.y0 = rollTmp.y;
  cfSwing.x0 = side * P.width;
  cfSwing.th0 = p0;
  cfSwing.fEnd = P.Lf;
  cfSwing.xEnd = side * P.width;
  cfSwing.paw = P.paw;
  cfSwing.side = side;
  swingPose(w, cfSwing, P, cfTmp);
  out.f = cfTmp.f;
  out.y = cfTmp.y;
  out.x = cfTmp.x;
  out.pitch = cfTmp.pitch;
  out.planted = false;
  out.sp = 1;
  out.w = w;
  out.heel = 0;
  return out;
}

/**
 * Pelvis height offset from the standing pelvis (section 7, before the clamp).
 * @param {number} Phi cycle 0..1 (left strike at 0)
 * @param {ReturnType<typeof createParams>} P
 * @param {number} [base] extra base offset (slopes, sand)
 */
export function pelvisCurve(Phi, P, base = 0) {
  const th = 4 * Math.PI * (Phi - P.beta / 2);
  // The walk's vault asks the stance leg for its full reach at mid-stance (the clamp holds it
  // at LEG.max, about 12 degrees of knee: a straight leg under the hip).
  const b = pelvisBase(P) + base;
  const amp = (1 - P.r) * walkAmp(P) - P.r * P.Ar;
  return b + amp * Math.cos(th);
}

/** Half the walk's rise and fall (4.4 cm in all at 1.4 m/s), and its top at mid-stance. */
const walkAmp = (P) => 0.022 * clamp(P.step / 0.74, 0.5, 1.25);
const WALK_TOP = 0.007;

/** Mean of the pelvis curve on the level (the bob is the curve less this and the slope's base). */
export function pelvisBase(P) {
  // A run stays low over the ground: only from there does the rear leg reach out long behind.
  return lerp(WALK_TOP - walkAmp(P), lerp(-0.02, -0.036, smooth(2.6, 6.5, P.vg)), P.r);
}

/**
 * Side sway of the pelvis over the cycle, -1 (over the left foot) to +1 (right): one sine a
 * stride, furthest over the stance foot at its mid-stance.
 * @param {number} Phi cycle, left strike at 0 @param {number} beta duty factor
 */
export function swayCurve(Phi, beta) {
  return Math.sin(2 * Math.PI * (Phi - 0.5 * clamp(beta, 0.1, 0.7) - 0.25));
}

/** Pelvic list over the cycle: -1 the right (swing) hip down in left stance, peak at Phi 0.18. */
export function listCurve(Phi) {
  return -Math.sin(2 * Math.PI * (Phi + 0.07));
}

/**
 * Highest pelvis offset (from the standing pelvis) at which a hip reaches an ankle at
 * horizontal distance `dh` and height `ay` above the hip's ground.
 */
export function pelvisLimit(dh, ay) {
  if (dh >= LEG.max) return -Infinity;
  return ay + Math.sqrt(LEG.max * LEG.max - dh * dh) - LEG.hipY;
}

/**
 * Pelvis yaw amplitude, radians: 4 degrees at a 1.4 m/s walk (it grows with the step), 5 to 8
 * running.
 * @param {number} vg m/s @param {number} [r] run weight
 */
export function pelYawAmp(vg, r = vg >= LATCH.mid ? 1 : 0) {
  const walk = vg <= 1.4 ? 0.07 * clamp(vg / 1.4, 0, 1) : lerp(0.07, 0.08, clamp((vg - 1.4) / 0.5, 0, 1));
  const run = lerp(0.09, 0.14, clamp((vg - 2.6) / 4, 0, 1));
  return lerp(walk, run, r);
}

/**
 * Lag of the shoulder line behind the pelvis, cycles: nearly together at a stroll, 110 degrees
 * at a 1.5 m/s walk, fully opposed at a run (never a rigid 180 at a walk).
 */
export function chestLag(vg, r) {
  return lerp(lerp(0.07, 0.31, clamp((vg - 0.4) / 1.1, 0, 1)), 0.5, r);
}

/**
 * Phase advance of the arms and shoulders (cycles). Walk: the forward extreme just after the
 * opposite heel strike (0). Run: with the opposite thigh's forward peak, about a third of a
 * cycle earlier (read at a walk's timing the arms ran a quarter to a third of a cycle late
 * at a jog and a sprint).
 * @param {number} r run weight @param {number} beta duty factor
 */
export function armShift(r, beta) {
  return r * (0.61 - clamp(beta, 0, 0.6));
}

/**
 * Arm swing (section 8) for one side, all of it from the cycle, so it fits any step length. The
 * forearm follows the upper arm an eighth of a cycle later at a walk and a twelfth at a run, the
 * hand trails the forearm, and the right arm swings a little wider than the left (nobody is a
 * mirror image).
 * @param {number} Phi cycle 0..1
 * @param {number} vg m/s
 * @param {number} side -1 left, +1 right
 * @param {number} r run weight
 * @param {{ sh: number, el: number, out: number, twist: number, wr: number, q: number }} out
 *   upper arm forward, elbow bend, arm out from the side, arm turned inward, wrist, and the swing
 *   itself -1 (back) .. 1 (forward), which also carries the shoulder blade (riderMesh.js)
 * @param {number} [beta] duty factor
 * @param {number} [rE] run weight for the elbow (it opens later than the swing dies away)
 */
export function armPose(Phi, vg, side, r, out, beta = 0.6, rE = r) {
  const ph = 2 * Math.PI * (Phi - 0.04 + armShift(r, beta));
  // At a run the arm is driven: quick through the middle, held a moment at both ends.
  const q = side * Math.cos(ph - 0.13 * r * Math.sin(2 * ph));
  const qe = side * Math.cos(ph - 2 * Math.PI * lerp(0.12, 0.085, r));
  // The column by the gait, not by the speed: straight arms swinging at a walk, bent at a run.
  locate(AV, Math.min(vg, 1.9), loc);
  locate(AV, Math.max(vg, 2.6), locR);
  const F = lerp(at(ARM.F, loc), at(ARM.F, locR), r);
  const B = lerp(at(ARM.B, loc), at(ARM.B, locR), r);
  const E = lerp(at(ARM.E, loc), at(ARM.E, locR), rE);
  const open = lerp(at(ARM.open, loc), at(ARM.open, locR), rE);
  // Slower than a stroll the swing dies away.
  const k = lerp(0.35, 1, clamp((vg - 0.5) / 0.4, 0, 1)) * clamp(vg / 0.3, 0, 1) * (side > 0 ? 1.06 : 0.94);
  out.q = q;
  // One smooth sweep about a middle behind the trunk (two half swings met with a kink).
  out.sh = 0.5 * k * (F - B + (F + B) * q);
  out.el = E + open * qe;
  // Wide enough that the hand clears the hip, the pouches and the coiled line. At a run the
  // elbow goes out as it goes back and the forearm turns in as it comes, never across the middle.
  out.out = lerp(0.17, 0.2, r) - 0.08 * r * q;
  out.twist = lerp(0.18, 0.12, r) + lerp(-0.1, 0.14, r) * q;
  // The hand hangs behind the way the arm goes (loose at a walk, firm at a run).
  out.wr = lerp(0.04, 0.02, r) + lerp(0.17, 0.07, r) * side * Math.sin(ph - 2 * Math.PI * 0.16);
  return out;
}

// ---------------------------------------------------------------------------------------
// Ground speed (borrowed from save/look/body and checked by test).

/** Ground-speed tracker constants. */
export const GROUND = { teleport: 20, rate: 10 };

/** Create the tracker. */
export function createGroundSpeed() {
  return { x: 0, z: 0, set: false, speed: 0, along: 0, side: 0, ds: 0, dirX: 0, dirZ: -1, teleported: false };
}

/**
 * Update from the root position this frame: `ds` metres travelled this frame, smoothed
 * speed, the travel direction (unit, world) and the components along and across the facing.
 * Displacements faster than 20 m/s are teleports and ignored.
 * @param {ReturnType<typeof createGroundSpeed>} G
 * @param {number} x @param {number} z @param {number} yaw @param {number} dt
 */
export function updateGroundSpeed(G, x, z, yaw, dt) {
  G.ds = 0;
  G.teleported = false;
  if (!G.set || !(dt > 0)) {
    if (!G.set) {
      G.dirX = -Math.sin(yaw);
      G.dirZ = -Math.cos(yaw);
    }
    G.x = x;
    G.z = z;
    G.set = true;
    return G;
  }
  const dx = x - G.x;
  const dz = z - G.z;
  G.x = x;
  G.z = z;
  const d = Math.hypot(dx, dz);
  if (d / dt > GROUND.teleport) {
    G.speed = 0;
    G.along = 0;
    G.side = 0;
    G.teleported = true;
    return G;
  }
  G.ds = d;
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  const along = (dx * fx + dz * fz) / dt;
  const side = (dx * -fz + dz * fx) / dt;
  const k = 1 - Math.exp(-GROUND.rate * dt);
  G.along += (along - G.along) * k;
  G.side += (side - G.side) * k;
  G.speed = Math.hypot(G.along, G.side);
  if (d > 1e-5) {
    // Travel direction, rotated toward this frame's travel so a jittery frame does not swing
    // it. Never lerped through zero: a lerp toward the opposite direction stays on the old
    // side and normalising restores it (a reversal trailed for seconds). A reversal is a new
    // travel line and snaps.
    const nx = dx / d;
    const nz = dz / d;
    const c = G.dirX * nx + G.dirZ * nz;
    if (c < 0) {
      G.dirX = nx;
      G.dirZ = nz;
    } else {
      const a = Math.atan2(G.dirX * nz - G.dirZ * nx, c) * (1 - Math.exp(-14 * dt));
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const x0 = G.dirX;
      G.dirX = x0 * ca - G.dirZ * sa;
      G.dirZ = x0 * sa + G.dirZ * ca;
      const l = Math.hypot(G.dirX, G.dirZ) || 1;
      G.dirX /= l;
      G.dirZ /= l;
    }
  }
  return G;
}

// ---------------------------------------------------------------------------------------
// The foot state machine (sections 6, 9.2, 13).

export const STANCE = 0;
export const SWING = 1;
export const FREE = 2;

function createFoot(side) {
  return {
    side,
    mode: STANCE,
    /** Lock: heel contact point (world), its ground height and normal, foot yaw (world). */
    lx: 0, lz: 0, ly: 0, nx: 0, ny: 1, nz: 0, yaw: 0,
    tStance: 1,
    phiStrike: 0,
    sp: 0.5,
    slip: 0,
    // Swing state.
    timed: false,
    w: 0,
    dur: 0.32,
    lift: 0.045,
    phiLift: 0,
    phiLand: 1,
    /** Timed swing ends heel first (a braking step) at this pitch. */
    endPitch: 0,
    /** A restart step (out of a reversal) lands this far ahead of the idle place (m); -1 none. */
    ahead: -1,
    /** How much further ahead than usual it was put down (rig units, `P.reach` at the strike). */
    reach: 0,
    sw: { f0: 0, y0: 0.08, x0: 0, th0: 0, fEnd: 0, xEnd: 0, paw: 0, side, df: 0, dy: 0 },
    /** Leg length as the foot left the ground (the swing starts from it). */
    len0: 0,
    yaw0: 0,
    gy0: 0,
    gy1: 0,
    /** Take-off and landing points (world xz) of the swing, for the ground under the foot. */
    gx0: 0, gz0: 0, gx1: 0, gz1: 0,
    /** The landing guess before the refinement at w 0.6 (blended out over w 0.6 to 0.85). */
    pgx1: 0, pgz1: 0, pgy1: 0,
    /** Ground normals at take-off and landing (the swing foot turns from one to the other). */
    n0x: 0, n0y: 1, n0z: 0, n1x: 0, n1y: 1, n1z: 0,
    /** Low quality: offset of the real ground from the planned one, sampled at w 0.3 and 0.6. */
    gOff: 0, gOffT: 0, gSamp: 0,
    predicted: false,
    // Outputs (world): ankle, pitch, yaw, planted.
    ax: 0, ay: 0, az: 0, pitch: 0, fyaw: 0, planted: true,
    /** Last print (world) for the no-rosette rule. */
    px: NaN, pz: NaN,
    stomp: false,
    /** Steps taken (seeds the small stride variation on sand) and this swing's variation. */
    n: 0, varF: 1, varX: 0,
    /** Toes-first landing out of the air: extra pitch, eased flat over LAND.flat seconds. */
    landP: 0,
  };
}

/** Create the two feet and the shared clock. */
export function createFeet() {
  return {
    /** Unwrapped gait cycle (left strike at integers, right at halves). */
    Phi: 0,
    active: false,
    air: false,
    /** Just down from the air: the next start goes on running (`startPhase`). */
    landed: false,
    init: false,
    feet: { [-1]: createFoot(-1), [1]: createFoot(1) },
    /** Strike reports: `count` increments per reported strike; the latest in `last`. */
    count: 0,
    strikes: 0,
    last: { x: 0, z: 0, yaw: 0, side: 1, sprint: false, stomp: false, weight: 1, drag: 0 },
    clampFrames: 0,
    /** Seconds since the feet were last placed by `resetFeet` (a teleport lands without prints). */
    sinceReset: 0,
    /** Seconds since a reversal restarted the clock (the restart keeps a foot down). */
    sinceRestart: 9,
    /** Gait initiation: seconds and metres since the wish to go from a stand; the foot kept planted. */
    tGo: 0, dGo: 0, standSide: 1,
    /** Braking to a stand with timed steps (below BRAKE.step m/s). */
    braking: false,
    /** Pelvis curve change over this frame's clock advance (rig units). */
    pelD: 0,
    /** Travel frame of this frame (forward, right) and whether it jumped. */
    _fx: NaN, _fz: NaN, _rx: 0, _rz: 0, _jump: false,
  };
}

/**
 * Per-frame input for `updateFeet` (created once by the caller and filled every frame).
 */
export function createFeetInput() {
  return {
    dt: 0,
    /** Root (world): position, facing yaw, travel direction (unit). */
    x: 0, y: 0, z: 0, yaw: 0, tx: 0, tz: -1,
    /** Metres travelled this frame (world), speed, gait speed, acceleration along travel, yaw rate. */
    ds: 0, v: 0, vg: 0, aLong: 0, yawRate: 0,
    /**
     * Stopping: the player's wish along the travel is about nothing (keys released or
     * reversed), and the body's own speed to brake from (m/s, the velocity, not the lagging
     * measured speed). Braking steps are timed and land ahead toward the stop point.
     */
    stop: false, vStop: NaN,
    /** Deceleration of the stop, m/s^2 (harder while he plants himself for a call). */
    decel: BRAKE.decel,
    /** The player wants to move (from a stand: the weight shifts before the first foot lifts). */
    go: false,
    /** Side carrying the weight at rest (-1, +1; 0 unknown): the other foot steps off first. */
    loadSide: 0,
    onGround: true,
    sand: false,
    rise: 0,
    /** Rig scale to the world. */
    S: 1,
    /** Hip forward offset (rig units, + ahead of the root), pelvis curve offset. */
    pelFwd: 0,
    pelY: 0,
    kStep: 1,
    /** Moving weight 0..1 (rolls the feet). */
    m: 1,
    /** Idle places, rig units from the root in the facing frame: x out from the midline (+ right), f forward. */
    idle: { [-1]: { x: -0.105, f: -0.02 }, [1]: { x: 0.105, f: -0.02 } },
    /** Side the posture stepper asks to step now (0 none). */
    idleStep: 0,
    /** Quality: sample the landing at w 0.6; slip on sand. */
    predict: true,
    slip: true,
    /** Ground height (world) at x, z. */
    ground: (x, z) => 0,
    /** Optional: fill foot.nx/ny/nz with the ground normal at x, z. */
    normal: null,
    /**
     * Live hip joints, world offsets from the root as they will be drawn this frame (before the
     * clock's advance of the pelvis curve, of which they take the share `hipK`). `hipOn` false:
     * the hips are taken from `pelFwd`, `pelY` and the standing rig.
     */
    hipOn: false, hipK: 1,
    hip: { [-1]: { x: 0, y: 0, z: 0 }, [1]: { x: 0, y: 0, z: 0 } },
    /** External free feet (rig offsets from the root, facing frame) or null. */
    free: { side: 0, x: 0, y: 0, f: 0, pitch: 0 },
  };
}

const roll = { x: 0, y: 0 };
const swOut = { f: 0, y: 0, x: 0, pitch: 0 };

/** Rewrite a swing path from the travel frame of `F` into the frame (fx, fz). */
function turnPath(sw, F, fx, fz, pelFwd) {
  const c = F._fx * fx + F._fz * fz;
  const k = F._rx * fx + F._rz * fz;
  const f0 = sw.f0 + pelFwd;
  const f1 = sw.fEnd + pelFwd;
  sw.f0 = c * f0 + k * sw.x0 - pelFwd;
  sw.x0 = c * sw.x0 - k * f0;
  sw.fEnd = c * f1 + k * sw.xEnd - pelFwd;
  sw.xEnd = c * sw.xEnd - k * f1;
}

/** Travel frame helpers (world). */
function frameOf(I, F) {
  // Forward along travel while moving, else the facing.
  const fx = I.tx;
  const fz = I.tz;
  // A travel frame that turns more than 0.3 rad in a frame (a reversal snaps it) re-bases
  // the swings, whose paths are written in it.
  F._jump = Number.isFinite(F._fx) && F._fx * fx + F._fz * fz < 0.955;
  // A foot in the air keeps its path in the world when the frame snaps round (setting off
  // backwards mirrored a stepping foot through the body for a frame, 46 cm).
  if (F._jump) for (const s of SIDES2) if (F.feet[s].mode === SWING) turnPath(F.feet[s].sw, F, fx, fz, I.pelFwd || 0);
  F._fx = fx;
  F._fz = fz;
  F._rx = -fz;
  F._rz = fx;
}

/** Forward along a ground plane (normal n) for a foot yaw, into `tv`. */
const tv = { x: 0, y: 0, z: -1 };
function planeT(nx, ny, nz, yaw) {
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  const d = fx * nx + fz * nz;
  const tx = fx - nx * d;
  const ty = -ny * d;
  const tz = fz - nz * d;
  const l = Math.hypot(tx, ty, tz) || 1;
  tv.x = tx / l;
  tv.y = ty / l;
  tv.z = tz / l;
  return tv;
}

/**
 * Height of the ankle above the ground straight under it (rig units) for a foot resting at
 * `pitch` on a plane with normal n (flat: the roll's own height).
 */
export function restGap(pitch, nx, ny, nz, yaw) {
  rollAnkle(pitch, roll);
  const t = planeT(nx, ny, nz, yaw);
  const ox = t.x * roll.x + nx * roll.y;
  const oy = t.y * roll.x + ny * roll.y;
  const oz = t.z * roll.x + nz * roll.y;
  return oy + (nx * ox + nz * oz) / Math.max(0.2, ny);
}

/** Ankle (world) of a stance foot from its lock and pitch, on its stored ground. */
function stanceAnkle(foot, pitch, S, sink) {
  rollAnkle(pitch, roll);
  const t = planeT(foot.nx, foot.ny, foot.nz, foot.yaw);
  foot.ax = foot.lx + (t.x * roll.x + foot.nx * roll.y) * S;
  foot.ay = foot.ly - sink + (t.y * roll.x + foot.ny * roll.y) * S;
  foot.az = foot.lz + (t.z * roll.x + foot.nz * roll.y) * S;
}

/** Lock a foot where its ankle is now (pitch given), sampling the ground under the heel. */
function lockAt(foot, I, pitch, yaw) {
  rollAnkle(pitch, roll);
  // Heel from the ankle on the foot's current ground plane (a swing foot carries the landing
  // normal), so the stance ankle re-derived on the lock is where the swing left it.
  const t = planeT(foot.nx, foot.ny, foot.nz, yaw);
  foot.yaw = yaw;
  foot.lx = foot.ax - (t.x * roll.x + foot.nx * roll.y) * I.S;
  foot.lz = foot.az - (t.z * roll.x + foot.nz * roll.y) * I.S;
  foot.ly = I.ground(foot.lx, foot.lz);
  foot.nx = 0;
  foot.ny = 1;
  foot.nz = 0;
  if (I.normal) I.normal(foot, foot.lx, foot.lz);
  foot.mode = STANCE;
  foot.tStance = 0;
  foot.slip = 0;
  foot.reach = 0;
  foot.planted = true;
}

/** Place both feet at their idle places, locked (teleport, start, return from riding). */
export function resetFeet(F, I) {
  for (const side of SIDES2) {
    const foot = F.feet[side];
    const p = I.idle[side];
    const cy = Math.cos(I.yaw);
    const sy = Math.sin(I.yaw);
    // Rig facing frame: forward (-sin, -cos), right (cos, -sin).
    const wx = I.x + (-sy * p.f + cy * p.x) * I.S;
    const wz = I.z + (-cy * p.f - sy * p.x) * I.S;
    const yaw = I.yaw - side * 0.1;
    foot.yaw = yaw;
    foot.ax = wx;
    foot.az = wz;
    lockAt(foot, I, 0, yaw);
    stanceAnkle(foot, 0, I.S, I.sand ? SAND_SINK : 0);
    foot.landP = 0;
    foot.tStance = 1;
    foot.sp = 0.5;
    foot.pitch = 0;
    foot.fyaw = yaw;
    foot.phiStrike = F.Phi - (side > 0 ? 0.5 : 0);
  }
  F.active = false;
  F.air = false;
  F.braking = false;
  F.tGo = 0;
  F.dGo = 0;
  F.init = true;
  F.sinceReset = 0;
}

/** Heel forward distance (rig units, + ahead of the hip) and sideways offset of a lock. */
function lockRel(foot, I, F, out) {
  const dx = (foot.lx - I.x) / I.S;
  const dz = (foot.lz - I.z) / I.S;
  out.f = dx * F._fx + dz * F._fz - I.pelFwd;
  out.x = dx * F._rx + dz * F._rz;
  return out;
}
const rel = { f: 0, x: 0 };

/**
 * Ground for a foot at horizontal distance `d` (m) from the root: a height more than 0.45 m
 * from the root's is a ledge (or the bed under water) and is clamped, but a slope is not: the
 * band widens by 0.8 m per metre out (a landing guess 1.2 m up a 0.53 grade was clamped
 * 0.2 m into the sand, then jumped out of it when the guess was refined).
 * @param {number} h ground height (world) @param {number} y root height @param {number} d
 */
export function footGroundClamp(h, y, d) {
  const tol = 0.45 + Math.min(1.2, 0.8 * Math.max(0, d));
  return clamp(h, y - tol, y + tol);
}

/**
 * Braking: deceleration of the stop (m/s^2, player.js brakes at the same number), the furthest
 * a braking step lands ahead of the hip (m), how far the knees give (rig units), and the speed (m/s) under which the stop is made
 * with timed steps. Above it he is still running: shorter strides that strike further ahead
 * (`brakeParams`), on the clock.
 */
export const BRAKE = { decel: 8, call: 14, reach: 0.24, sink: 0.035, step: 2.8, hold: 0.26, late: 0.18 };

/** Gait initiation: the feet stay down this long (s) or until the body has moved this far (m). */
export const INITIATE = { hold: 0.15, dist: 0.1, lean: 0.25 };

/** Landing from the air: toes first at this pitch, flat after `flat` seconds. */
export const LAND = { pitch: -0.25, flat: 0.1 };

/** Metres to the stop point at the braking deceleration (capped). */
function stopDist(I) {
  const v = Number.isFinite(I.vStop) && I.vStop > 0 ? I.vStop : Math.max(0, I.v);
  return Math.min(4, (v * v) / (2 * Math.max(1, I.decel || BRAKE.decel)));
}

/**
 * Running down to a stop (before the timed steps): the feet strike further ahead and heel
 * first, push less behind, and the stride shortens, so there is more contact to brake with.
 * @param {ReturnType<typeof createParams>} P filled and terrain-adjusted @param {number} k 0..1
 */
export function brakeParams(P, k) {
  if (k <= 0) return P;
  P.Lf += 0.04 * k * P.r;
  P.paw *= 1 - 0.7 * k;
  P.Lb -= 0.05 * k * P.r;
  P.step *= 1 - 0.12 * k * P.r;
  P.strikePitch = Math.min(0.3, P.strikePitch + 0.2 * k * P.r);
  P.K1 *= 1 - 0.25 * k * P.r;
  derive(P);
  return P;
}

/** A braking step: a short timed swing landing heel first toward the stop point. */
function beginBrake(F, foot, I, P, dur) {
  beginSwing(F, foot, I, P, true);
  foot.dur = dur;
  foot.lift = 0.035;
  foot.endPitch = 0.18;
}

/** The foot that leaves the ground first out of a stand: the unloaded one, else the rear one. */
function pickRear(L, R, I, F) {
  lockRel(L, I, F, rel);
  const fl = rel.f;
  lockRel(R, I, F, rel);
  const fr = rel.f;
  if (I.loadSide && Math.abs(fl - fr) < 0.16) return I.loadSide > 0 ? L : R;
  return fl <= fr ? L : R;
}

/**
 * Lift a planted foot now (the pelvis clamp asks it: late in the stance a foot that would
 * need the pelvis dropped leaves the ground instead). Returns whether it lifted.
 * @param {ReturnType<typeof createFeet>} F @param {ReturnType<typeof createFeetInput>} I
 * @param {ReturnType<typeof createParams>} P @param {number} side
 */
export function liftFoot(F, I, P, side) {
  const foot = F.feet[side];
  if (!F.active || foot.mode !== STANCE || !I.onGround) return false;
  if (F.braking) beginBrake(F, foot, I, P, 0.2);
  else if (easeOf(I, P) > 0.5) liftRun(F, foot, I, P, 0);
  else beginSwing(F, foot, I, P, false);
  return true;
}

/** Start a swing. */
function beginSwing(F, foot, I, P, timed, aheadM = -1, sh = 0) {
  const side = foot.side;
  // `sh`: the body was that far (rig units) short of here when the foot left the ground.
  const phi = F.Phi - sh / (2 * Math.max(0.2, P.step));
  const u = frac(phi + (side > 0 ? 0.5 : 0));
  // Current ankle relative to the travel frame.
  const dx = (foot.ax - I.x) / I.S;
  const dz = (foot.az - I.z) / I.S;
  foot.sw.f0 = dx * F._fx + dz * F._fz - I.pelFwd + sh;
  foot.sw.df = 0;
  foot.sw.dy = 0;
  foot.len0 = 0;
  foot.sw.x0 = dx * F._rx + dz * F._rz;
  // Where the ankle is now above the lock's ground (in sand, below its rolled height by the
  // sink): the swing starts there. Adding the sink back popped the foot up 6 cm at every
  // toe-off on sand.
  foot.sw.y0 = (foot.ay - foot.ly) / I.S;
  foot.sw.th0 = foot.pitch;
  foot.yaw0 = foot.fyaw;
  foot.gy0 = foot.ly;
  foot.gy1 = foot.ly;
  foot.predicted = false;
  foot.timed = timed;
  foot.ahead = aheadM;
  foot.endPitch = 0;
  foot.w = 0;
  foot.landP = 0;
  foot.n++;
  // Loose sand never gives two equal steps: 4 percent in reach, a centimetre sideways.
  foot.varF = I.sand ? 1 + 0.08 * (hash(foot.n * 2 + (side > 0 ? 1 : 0)) - 0.5) : 1;
  foot.varX = I.sand ? 0.02 * (hash(foot.n * 2 + (side > 0 ? 1 : 0) + 0.37) - 0.5) : 0;
  foot.mode = SWING;
  foot.planted = false;
  foot.phiLift = phi;
  foot.phiLand = phi + clamp(1 - u, 0.6 * (1 - P.beta), 1 - P.beta + 0.3);
  setSwingTarget(foot, I, P, F, true);
  // First guess of the landing ground, refined at w 0.6: down a 0.5 grade the body drops
  // 0.7 m in a jog's swing, and a path held on the take-off ground until w 0.6 swung the boot
  // up to the shoulder blades. Ahead by the swing's travel (the clock) or, timed, by v * dur.
  const ahead = timed ? I.v * foot.dur : (foot.phiLand - foot.phiLift) * 2 * P.step * I.S;
  const fl = I.pelFwd + foot.sw.fEnd;
  foot.gx1 = I.x + (F._fx * fl + F._rx * foot.sw.xEnd) * I.S + F._fx * ahead;
  foot.gz1 = I.z + (F._fz * fl + F._rz * foot.sw.xEnd) * I.S + F._fz * ahead;
  foot.gy1 = I.ground(foot.gx1, foot.gz1);
  foot.pgx1 = foot.gx1;
  foot.pgz1 = foot.gz1;
  foot.pgy1 = foot.gy1;
  foot.gx0 = foot.ax;
  foot.gz0 = foot.az;
  foot.n0x = foot.nx;
  foot.n0y = foot.ny;
  foot.n0z = foot.nz;
  landingNormal(foot, I);
  foot.gOff = 0;
  foot.gOffT = 0;
  foot.gSamp = 0;
}

const nTmp = { nx: 0, ny: 1, nz: 0 };
/** Ground normal at the landing guess (up without a normal source). */
function landingNormal(foot, I) {
  nTmp.nx = 0;
  nTmp.ny = 1;
  nTmp.nz = 0;
  if (I.normal) I.normal(nTmp, foot.gx1, foot.gz1);
  foot.n1x = nTmp.nx;
  foot.n1y = nTmp.ny;
  foot.n1z = nTmp.nz;
}

/** Ground under a swing foot planned between take-off and a landing point, by progress. */
function plannedGround(foot, gx1, gz1, gy1) {
  const tot = Math.hypot(gx1 - foot.gx0, gz1 - foot.gz0);
  const prog = tot > 0.05 ? clamp(Math.hypot(foot.ax - foot.gx0, foot.az - foot.gz0) / tot, 0, 1) : foot.w;
  const gw = Math.max(prog, foot.w * foot.w);
  return foot.gy0 + (gy1 - foot.gy0) * gw;
}

/** Share of the sink the heel has already cut into the sand at the strike. */
const SINK_IN = 0.5;

/**
 * Sand sink of a planted foot (world metres) at stance progress `sp`: the heel cuts in as it
 * lands and settles as the weight comes on.
 */
export function sandSink(sp, moving) {
  return SAND_SINK * (moving ? lerp(SINK_IN, 1, smooth(0, 0.2, sp)) : 1);
}

/** Sand sink of a planted foot now (world metres). */
function sinkOf(foot, I) {
  if (!I.sand) return 0;
  return sandSink(foot.sp, I.m > 0.5 && foot.mode === STANCE);
}

/** Deterministic 0..1 from a number. */
function hash(n) {
  const h = Math.sin(n * 91.7 + 17.3) * 43758.5453;
  return h - Math.floor(h);
}

/** Where the swing goes: the gait landing, or the idle place when stopping or stepping. */
function setSwingTarget(foot, I, P, F, snap) {
  const side = foot.side;
  const stopping = foot.timed || !F.active || F.braking;
  let fEnd;
  let xEnd;
  let paw;
  if (stopping) {
    const p = I.idle[side];
    // Idle place in the travel frame (the facing and the travel agree when slow).
    const cy = Math.cos(I.yaw);
    const sy = Math.sin(I.yaw);
    const ix = -sy * p.f + cy * p.x;
    const iz = -cy * p.f - sy * p.x;
    const ahead = foot.ahead >= 0 ? foot.ahead / I.S : F.active || !foot.timed ? Math.min(BRAKE.reach, stopDist(I)) / I.S : 0;
    fEnd = ix * F._fx + iz * F._fz - I.pelFwd + ahead;
    xEnd = ix * F._rx + iz * F._rz;
    paw = 0;
  } else {
    fEnd = P.Lf * foot.varF + P.reach;
    xEnd = side * P.width + foot.varX - clamp(0.02 * I.yawRate, -0.04, 0.04);
    paw = P.paw;
  }
  if (snap) {
    foot.sw.fEnd = fEnd;
    foot.sw.xEnd = xEnd;
    foot.sw.paw = paw;
  } else {
    const k = 1 - Math.exp(-10 * I.dt);
    foot.sw.fEnd += (fEnd - foot.sw.fEnd) * k;
    foot.sw.xEnd += (xEnd - foot.sw.xEnd) * k;
    foot.sw.paw += (paw - foot.sw.paw) * k;
  }
  return stopping;
}

/** Hip joint (world) of a side with the body `sh` rig units further back along the travel. */
const hipW = { x: 0, y: 0, z: 0 };
function hipAt(F, I, P, side, sh) {
  const S = I.S;
  if (I.hipOn) {
    const h = I.hip[side];
    hipW.x = I.x + h.x;
    hipW.y = I.y + h.y + F.pelD * I.hipK * S;
    hipW.z = I.z + h.z;
  } else {
    hipW.x = I.x + (F._fx * I.pelFwd + F._rx * side * LEG.hipX) * S;
    hipW.y = I.y + (LEG.hipY + I.pelY + F.pelD) * S;
    hipW.z = I.z + (F._fz * I.pelFwd + F._rz * side * LEG.hipX) * S;
  }
  if (sh > 0) {
    hipW.x -= F._fx * sh * S;
    hipW.z -= F._fz * sh * S;
    const ph = frac(F.Phi);
    hipW.y -= (pelvisCurve(ph, P) - pelvisCurve(ph - sh / (2 * Math.max(0.2, P.step)), P)) * clamp(I.m, 0, 1) * S;
  }
  return hipW;
}

/** How far a leg eases into its length at the push-off: a run, climbing at any pace, and the uneven walk on sand. */
const easeHard = (I, P) => Math.max(clamp(2 * P.r - 1, 0, 1), smooth(0.15, 0.3, I.rise));
const easeOf = (I, P) => Math.max(easeHard(I, P), P.push);

/** Leg lengths of the push-off, from a walk's (`w` 0) to a run's or a climb's (1). */
const offSoft = (w) => lerp(WALK_OFF.soft, TOE_OFF.soft, w);
const offHard = (w) => lerp(WALK_OFF.hard, TOE_OFF.hard, w);

/** Heel rise of a run's stance before the leg asks for more: from this progress, this share. */
const RUN_HEEL = { from: 0.5, k: 0.7 };

/** The ankle seen from the ball: how far, and at what angle with the foot flat. */
const BALL_R = Math.hypot(LEG.ball, LEG.ankleH);
const BALL_A = Math.atan2(LEG.ankleH, -LEG.ball);

/**
 * A planted foot late in a run's stance, with the body `sh` rig units further back: sets its
 * pitch and ankle so that the leg eases into its length (TOE_OFF), and returns whether it is
 * out of reach there (the foot has to leave the ground).
 */
function runStance(F, foot, I, P, sh) {
  const S = I.S;
  lockRel(foot, I, F, rel);
  foot.sp = clamp((P.Lf + foot.reach - LEG.heel - rel.f - sh) / Math.max(0.05, P.Lc), 0, 1.2);
  // The heel follows the leg up: the table's own rise comes later and lower than in the closed
  // form (it lifted the heel early, folded the knee at two thirds of the stance and left the
  // whole extension to the last two frames).
  const q = clamp(foot.sp, 0, 1);
  let pitch = (P.strikePitch * (1 - smooth(0, 0.14, q)) + P.offPitch * lerp(1, RUN_HEEL.k, P.r) * smooth(lerp(WALK_HEEL, RUN_HEEL.from, P.r) + P.hRise, 1, q)) * I.m;
  if (foot.landP < 0) pitch = Math.min(pitch, foot.landP);
  let sink = sinkOf(foot, I);
  if (I.sand && pitch < 0) sink += SAND_TOE * smooth(0.7, 1, foot.sp) * I.m;
  stanceAnkle(foot, pitch, S, sink);
  let out = false;
  // (A walker's leg is straight under him at mid-stance and gives only as the heel comes up.)
  const hard = easeHard(I, P);
  const k = Math.max(smooth(0.4, 0.6, foot.sp) * hard, smooth(0.45, 0.6, foot.sp) * P.push);
  if (k > 0) {
    hipAt(F, I, P, foot.side, sh);
    const L = Math.hypot(foot.ax - hipW.x, foot.ay - hipW.y, foot.az - hipW.z) / S;
    const pre = smooth(0.78, 1, foot.sp) * (1 - hard);
    const s0 = lerp(offSoft(hard), WALK_OFF.preSoft, pre);
    const h0 = lerp(offHard(hard), WALK_OFF.preHard, pre);
    if (L > s0) {
      const want = lerp(L, softLeg(L, s0, h0), k);
      // The hip from the ball, along the foot, up from its plane, and across.
      const t = planeT(foot.nx, foot.ny, foot.nz, foot.yaw);
      const bx = LEG.heel + LEG.ball;
      const dx = (hipW.x - foot.lx) / S;
      const dy = (hipW.y - foot.ly + sink) / S;
      const dz = (hipW.z - foot.lz) / S;
      const du = dx * t.x + dy * t.y + dz * t.z - bx;
      const dv = dx * foot.nx + dy * foot.ny + dz * foot.nz;
      const d2 = du * du + dv * dv;
      const across = Math.max(0, dx * dx + dy * dy + dz * dz - (du + bx) * (du + bx) - dv * dv);
      const c = (d2 + BALL_R * BALL_R + across - want * want) / (2 * BALL_R * Math.sqrt(d2));
      const need = c >= 1 ? -9 : Math.atan2(dv, du) + Math.acos(Math.max(-1, c)) - BALL_A;
      if (need < pitch) {
        pitch = Math.max(need, Math.min(pitch, TOE_OFF.pitch));
        stanceAnkle(foot, pitch, S, sink);
      }
      if (need < TOE_OFF.pitch) out = Math.hypot(foot.ax - hipW.x, foot.ay - hipW.y, foot.az - hipW.z) / S > h0;
    }
  }
  foot.pitch = pitch;
  return out;
}

/**
 * Lift a run's foot with the body `sh` rig units back (the moment inside this frame at which
 * it leaves the ground): the swing starts there, at the speed the ankle had.
 */
function liftRun(F, foot, I, P, sh) {
  const e = 0.02;
  runStance(F, foot, I, P, sh + e);
  const x = foot.ax;
  const y = foot.ay;
  const z = foot.az;
  runStance(F, foot, I, P, sh);
  const df = ((foot.ax - x) * F._fx + (foot.az - z) * F._fz) / I.S / e - 1;
  const dy = (foot.ay - y) / I.S / e;
  hipAt(F, I, P, foot.side, sh);
  const len = Math.hypot(foot.ax - hipW.x, foot.ay - hipW.y, foot.az - hipW.z) / I.S;
  beginSwing(F, foot, I, P, false, -1, sh);
  foot.len0 = len;
  const D = (foot.phiLand - foot.phiLift) * 2 * P.step;
  // (A walker's foot is picked up, not flung: carried back it straightened the knee again.)
  foot.sw.df = clamp(df, -1, 0) * D * lerp(0.35, 1, easeHard(I, P));
  foot.sw.dy = clamp(dy, -0.5, 0.5) * D;
}

/** Set the clock so the rear foot (along travel) lifts now and the other stays planted. */
function startPhase(F, I, P, restart = false) {
  const L = F.feet[-1];
  const R = F.feet[1];
  let rear;
  if (L.mode === STANCE && R.mode === STANCE) rear = pickRear(L, R, I, F);
  else if (L.mode === STANCE && R.mode === SWING) rear = R;
  else if (R.mode === STANCE && L.mode === SWING) rear = L;
  else return;
  // A foot already stepping (an idle step, a pivot in a reversal) becomes the first gait
  // swing from where it is; otherwise the rear foot lifts.
  const off = rear.side > 0 ? 0.5 : 0;
  const other = rear === L ? R : L;
  // Out of the air at a run: the leading foot has just struck and takes the weight, the other
  // comes through half a cycle after it (started as from a stand, both feet were up again for a
  // quarter of a second while the hips sank into the landing).
  const landed = F.landed && P.beta < 0.5;
  F.landed = false;
  // Else the rear foot at toe-off: u = beta.
  F.Phi = Math.floor(F.Phi) + 1 + (landed ? 0.5 : P.beta) - off;
  // The planted foot keeps its stance (it would lift at once if the clock put it past its
  // toe-off: both feet up from a near stand after a reversal).
  let uo = frac(F.Phi + (other.side > 0 ? 0.5 : 0));
  if (uo >= P.beta) uo = 0.5 * P.beta;
  other.phiStrike = F.Phi - uo;
  if (restart && I.v < 3) {
    // After a reversal (the travel frame jumped while he still moves): the first step is a
    // short timed step under the hip, so it lands before the planted foot leaves (a clock
    // swing left both feet up for 0.13 s while he sped up out of the turn).
    // (The travel can snap round over several frames: a step already under way goes on in the
    // new frame for the time it had left instead of starting again.)
    const left = rear.mode === SWING && rear.timed && F.sinceRestart < 0.3 ? Math.max(0.08, (1 - rear.w) * rear.dur) : 0.2;
    F.sinceRestart = 0;
    // Ahead of the hip by what it covers in the step, so the strike is in front of him.
    beginSwing(F, rear, I, P, true, clamp(0.12 + 0.2 * I.v, 0.12, 0.35));
    rear.dur = left;
    rear.lift = 0.05;
    return;
  }
  beginSwing(F, rear, I, P, false);
}

/**
 * Advance the feet one frame. Writes each foot's ankle (world), pitch, yaw and `planted`,
 * and reports strikes through `onStrike(foot, report)` where `report` is false for a foot
 * landing within 0.28 m of its own last print.
 * @param {ReturnType<typeof createFeet>} F
 * @param {ReturnType<typeof createFeetInput>} I
 * @param {ReturnType<typeof createParams>} P terrain-adjusted parameters
 * @param {null | ((foot: object, report: boolean) => void)} onStrike
 */
export function updateFeet(F, I, P, onStrike) {
  const dt = Number.isFinite(I.dt) ? Math.max(0, Math.min(I.dt, 0.1)) : 0;
  frameOf(I, F);
  if (!F.init) resetFeet(F, I);
  F.sinceReset += dt;
  // Clock: distance travelled over two steps.
  const phi0 = F.Phi;
  if (I.onGround && I.ds > 0 && Number.isFinite(I.ds)) F.Phi += I.ds / I.S / (2 * Math.max(0.2, P.step));
  // The pelvis offset given was read on the clock before this advance: move it on with the
  // curve (at 20 to 30 fps a frame is 5 to 8 percent of the cycle, and a strike met a
  // pelvis still at its flight height). `pelD` is the correction riderMesh adds too.
  F.pelD = (pelvisCurve(frac(F.Phi), P) - pelvisCurve(frac(phi0), P)) * clamp(I.m, 0, 1);
  const pelY = I.pelY + F.pelD;
  if (F.Phi > 4096) {
    F.Phi -= 4096;
    for (const s of SIDES2) {
      const f = F.feet[s];
      f.phiStrike -= 4096;
      f.phiLift -= 4096;
      f.phiLand -= 4096;
    }
  }

  // Air: feet free; they lock where they land.
  if (!I.onGround) {
    F.air = true;
    for (const s of SIDES2) {
      const foot = F.feet[s];
      foot.mode = FREE;
      foot.planted = false;
    }
    return F;
  }
  if (F.air) {
    F.air = false;
    F.landed = true;
    // The feet come down with the body: a little ahead of it, the left foot leading (the air
    // pose), further ahead and apart the faster he travels. (They used to lock where they had
    // left the ground, up to two metres behind a running jump.)
    const reach = 0.05 * Math.min(I.v, 6);
    for (const s of SIDES2) {
      const foot = F.feet[s];
      const fw = (s < 0 ? 0.08 + reach : -0.06 + 0.4 * reach);
      const ox = s * 0.11;
      foot.ax = I.x + (F._fx * fw + F._rx * ox) * I.S;
      foot.az = I.z + (F._fz * fw + F._rz * ox) * I.S;
      foot.nx = 0;
      foot.ny = 1;
      foot.nz = 0;
      lockAt(foot, I, LAND.pitch, I.yaw - s * 0.1);
      foot.landP = LAND.pitch;
      foot.pitch = LAND.pitch;
      foot.fyaw = foot.yaw;
      foot.tStance = 0.2;
      foot.sp = 0.5;
      foot.phiStrike = F.Phi - frac(F.Phi + (s > 0 ? 0.5 : 0));
      // Both feet land; a drop just after a teleport (the spawn settling) leaves no prints.
      if (F.sinceReset > 0.6) report(F, foot, I, onStrike, false);
    }
    F.active = false;
  }

  // Start: the rear foot swings first.
  const wasActive = F.active;
  const L0 = F.feet[-1];
  const R0 = F.feet[1];
  // On the body's own speed when given: the measured speed lags 0.1 s, and a gait still
  // "active" after he had stopped lifted feet into swings whose clock no longer ran.
  const va = Number.isFinite(I.vStop) ? Math.min(I.v, I.vStop + 0.15) : I.v;
  let act = va > (wasActive ? 0.2 : 0.3);
  // Gait initiation (v2-play 3.4): from a stand the weight goes over the standing foot and
  // the body starts to fall forward before a foot lifts.
  if (!I.go) {
    F.tGo = wasActive ? 9 : 0;
    F.dGo = 0;
  } else {
    if (!wasActive && L0.mode === STANCE && R0.mode === STANCE) F.standSide = -pickRear(L0, R0, I, F).side;
    F.tGo += dt;
    F.dGo += I.ds;
    if (!wasActive && F.tGo < INITIATE.hold && F.dGo < INITIATE.dist) act = false;
  }
  F.active = act;
  const vs = Number.isFinite(I.vStop) ? I.vStop : I.v;
  F.braking = !!I.stop && vs < BRAKE.step;
  if (F.active && !wasActive) startPhase(F, I, P, F._jump);
  // A reversal snaps the travel frame without the measured speed ever reaching a stand:
  // restart the clock in the new frame as from a stand.
  else if (F.active && F._jump) startPhase(F, I, P, true);
  F.landed = false;
  F.sinceRestart += dt;

  const toeOut = lerp(0.12, 0.07, P.r);
  const ease0 = easeOf(I, P);
  // External free foot (stomp and other overlays).
  for (const s of SIDES2) {
    const foot = F.feet[s];
    if (I.free.side === s) {
      if (foot.mode !== FREE) {
        foot.mode = FREE;
        foot.planted = false;
      }
      const cy = Math.cos(I.yaw);
      const sy = Math.sin(I.yaw);
      foot.ax = I.x + (-sy * I.free.f + cy * I.free.x) * I.S;
      foot.az = I.z + (-cy * I.free.f - sy * I.free.x) * I.S;
      foot.ay = I.y + I.free.y * I.S;
      foot.pitch = I.free.pitch;
      foot.fyaw = I.yaw - s * toeOut;
      foot.stomp = true;
      continue;
    }
    if (foot.mode === FREE) {
      // Released: lock where it comes down (a stomp), or where it is after the air.
      lockAt(foot, I, 0, foot.fyaw);
      foot.pitch = 0;
      foot.sp = 0.5;
      foot.phiStrike = F.Phi - frac(F.Phi + (s > 0 ? 0.5 : 0));
      report(F, foot, I, onStrike, foot.stomp);
      foot.stomp = false;
    }
  }

  // Idle stepping (no gait): one foot at a time, to its idle place.
  const L = F.feet[-1];
  const R = F.feet[1];
  const holding = I.go && !F.active && F.tGo < INITIATE.hold;
  if (!F.active && !holding && L.mode === STANCE && R.mode === STANCE && L.tStance > 0.12 && R.tStance > 0.12) {
    let best = null;
    let bestE = 0;
    for (const s of SIDES2) {
      const foot = F.feet[s];
      const p = I.idle[s];
      const cy = Math.cos(I.yaw);
      const sy = Math.sin(I.yaw);
      const wx = I.x + (-sy * p.f + cy * p.x) * I.S;
      const wz = I.z + (-cy * p.f - sy * p.x) * I.S;
      rollAnkle(0, roll);
      const hx = foot.lx + -Math.sin(foot.yaw) * roll.x * I.S;
      const hz = foot.lz + -Math.cos(foot.yaw) * roll.x * I.S;
      const e = Math.hypot(hx - wx, hz - wz);
      const yawE = Math.abs(angDiff(foot.yaw, I.yaw - s * 0.1));
      const want = e > 0.09 || yawE > 0.6 || (I.idleStep === s && e > 0.03);
      const score = e + yawE * 0.2;
      if (want && score > bestE) {
        bestE = score;
        best = foot;
      }
    }
    if (best) {
      beginSwing(F, best, I, P, true);
      // Setting off he steps round quickly; at rest he shifts his feet at leisure.
      best.dur = I.go ? 0.2 : 0.32;
      best.lift = 0.045;
    }
  }

  for (const s of SIDES2) {
    const foot = F.feet[s];
    if (foot.mode === FREE) continue;
    if (foot.mode === STANCE) {
      foot.tStance += dt;
      lockRel(foot, I, F, rel);
      const sp = (P.Lf + foot.reach - LEG.heel - rel.f) / Math.max(0.05, P.Lc);
      foot.sp = clamp(sp, 0, 1.2);
      const m = I.m;
      // Push-off slip in soft sand (the only horizontal motion of a planted foot).
      if (I.sand && I.slip && F.active && foot.sp > 0.7) {
        const total = 0.015 * (1 + 2 * Math.max(I.rise, 0));
        const want = total * smooth(0.7, 1, foot.sp);
        const d = want - foot.slip;
        if (d > 0) {
          foot.lx -= F._fx * d;
          foot.lz -= F._fz * d;
          foot.slip = want;
        }
      }
      if (foot.landP < 0) foot.landP = Math.min(0, foot.landP - (LAND.pitch / LAND.flat) * dt);
      const run = ease0 > 0.5 && F.active && !F.braking;
      let out = false;
      if (ease0 > 0) {
        out = runStance(F, foot, I, P, 0);
        // The uneven walk keeps a foot down: the rear one waits for the other to land.
        if (out && P.push > easeHard(I, P) && F.feet[-s].mode !== STANCE) out = false;
      }
      else {
        let pitch = stancePitch(clamp(foot.sp, 0, 1), P) * m;
        if (foot.landP < 0) pitch = Math.min(pitch, foot.landP);
        foot.pitch = pitch;
        let sink = sinkOf(foot, I);
        if (I.sand && pitch < 0) sink += SAND_TOE * smooth(0.7, 1, foot.sp) * m;
        stanceAnkle(foot, pitch, I.S, sink);
      }
      const pitch = foot.pitch;
      foot.fyaw = foot.yaw;
      foot.planted = true;
      if (F.active && foot.tStance >= 0.08) {
        // Predictive (section 6.3): the test is made for the hip half a frame on (the clock)
        // and a frame on (the reach), so at a coarse frame the foot leaves before it is out
        // of reach instead of a frame after (30 fps dropped the pelvis 8 cm for a frame).
        const dPhi = I.ds / I.S / (2 * Math.max(0.2, P.step));
        const byPhase = F.Phi + 0.5 * dPhi - foot.phiStrike >= P.beta;
        // At a run part of a frame on: the leg is at full stretch only at the push-off, and a
        // whole frame (12 cm at 7 m/s) cost a fifth of the contact.
        const relF = rel.f - (I.v * dt * lerp(1, 0.7, P.r)) / I.S;
        // Reach: hip to ankle with the hip as low as the pelvis may go.
        const ax = relF + rollAnkleX(pitch);
        const dh = Math.hypot(ax, rel.x - s * LEG.hipX);
        const ay = (foot.ay - I.y) / I.S;
        const lim = pelvisLimit(dh, ay);
        // Out of reach (more than 3 cm of drop asked; 5 cm while the other foot is up, when
        // lifting would leave him in the air).
        const tooFar = lim < pelY - (F.feet[-s].mode === STANCE ? 0.03 : 0.05);
        const behind = relF < -(P.Lb + 0.2 + LEG.heel + 0.1);
        const aside = Math.abs(rel.x - s * P.width) > 0.25;
        const twisted = Math.abs(angDiff(foot.yaw, I.yaw - s * toeOut)) > 0.9;
        if (F.braking) {
          // Braking (section 9.2): step only while the other foot holds the ground, and only
          // a foot that would end behind the hip's stop point (or out of reach).
          const o = F.feet[-s];
          const hold = o.mode === STANCE && o.tStance >= 0.05;
          const fin = ax - stopDist(I) / I.S;
          if ((hold && (fin < -0.2 || aside || twisted)) || lim < pelY - 0.12) beginBrake(F, foot, I, P, hold ? BRAKE.hold : BRAKE.late);
        } else {
          // Placement steps (behind, aside, twisted as the facing swings round) wait for the
          // other foot to be down: both up at walking pace reads as a hop.
          const hold = F.feet[-s].mode === STANCE;
          // Out of a reversal, under 3 m/s: the planted foot waits for the other to land
          // (unless it is well out of reach); and while a braking step is still in the air when
          // the player sets off again.
          const wait = !hold && (F.sinceRestart < 0.6 || F.feet[-s].timed) && I.v < 3 && lim > pelY - 0.1;
          if (run) {
            // A run's foot leaves at its moment inside the frame, by the clock or out of reach.
            const over = (F.Phi - foot.phiStrike - P.beta) * 2 * P.step;
            if (!wait && (over > 0 || out || ((behind || aside || twisted) && hold))) {
              const ds = I.ds / I.S;
              let sh = clamp(over, 0, ds);
              if (out) {
                let a = sh;
                let b = ds;
                for (let k = 0; k < 5; k++) {
                  const c = 0.5 * (a + b);
                  if (runStance(F, foot, I, P, c)) a = c;
                  else b = c;
                }
                sh = a;
              }
              liftRun(F, foot, I, P, sh);
            }
          } else if (!wait && (byPhase || tooFar || ((behind || aside || twisted) && hold))) beginSwing(F, foot, I, P, false);
        }
      }
    }
    if (foot.mode === SWING && F._jump && !foot.timed) beginSwing(F, foot, I, P, false);
    if (foot.mode === SWING && F.braking && F.active && !foot.timed) {
      // Keys released mid-stride: the swing becomes a braking step that lands within 0.16 to
      // 0.26 s (the distance clock stalls as he slows; the leg hung with the knee up).
      // Both feet up (a run's flight): the foot further on lands first and quickly (braking
      // needs a foot on the ground), the other follows it.
      const o = F.feet[-s];
      let dur = lerp(BRAKE.hold, 0.16, foot.w);
      if (o.mode === STANCE) {
        // Land before the stance foot runs out of reach behind.
        const rem = (Math.max(0, 1.15 - o.sp) * P.Lc * I.S) / Math.max(0.5, I.v);
        dur = clamp(Math.min(dur, rem), 0.06, BRAKE.hold);
      } else if (o.mode === SWING && o.timed) dur = (1 - o.w) * o.dur + 0.14;
      else if (o.mode === SWING) {
        // Both converted together: the foot further on first.
        const lead = o.w > foot.w ? o : foot;
        const d1 = clamp((1 - lead.w) * 0.3, 0.05, 0.1);
        const back = lead === o ? foot : o;
        beginBrake(F, lead, I, P, d1);
        beginBrake(F, back, I, P, d1 + 0.14);
        dur = -1;
      }
      if (dur > 0) beginBrake(F, foot, I, P, dur);
    }
    if (foot.mode === SWING) {
      const stopping = setSwingTarget(foot, I, P, F, false);
      let w;
      if (foot.timed) w = foot.w + dt / foot.dur;
      else {
        const wp = (F.Phi - foot.phiLift) / Math.max(1e-4, foot.phiLand - foot.phiLift);
        w = stopping ? Math.max(wp, foot.w + dt / 0.28) : Math.max(wp, foot.w);
        // v2-join: a clock swing lasts at least SWING_MIN. Starting from a stand the steps are
        // short and the duty factor near 1, so the clock ran a swing in 2 to 4 frames: up a
        // slope the ankle rose 20 to 30 cm in one frame (probe j-up-sprint, T 0.2 to 0.5 s).
        w = Math.min(w, foot.w + dt / SWING_MIN);
      }
      foot.w = clamp(w, 0, 1);
      if (foot.timed) {
        const ww = foot.w;
        swOut.f = foot.sw.f0 + (foot.sw.fEnd - foot.sw.f0) * smooth(0, 1, ww);
        swOut.x = foot.sw.x0 + (foot.sw.xEnd - foot.sw.x0) * smooth(0, 1, ww);
        swOut.y = lerp(foot.sw.y0, LEG.ankleH, smooth(0, 0.6, ww)) + foot.lift * Math.sin(Math.PI * ww);
        swOut.pitch = foot.sw.th0 * (1 - smooth(0, 0.5, ww)) - 0.25 * Math.sin(Math.PI * ww) * 0.5 + foot.endPitch * smooth(0.5, 1, ww);
      } else {
        swingPose(foot.w, foot.sw, P, swOut);
        if (stopping) swOut.pitch *= 1 - smooth(0.6, 1, foot.w) * 0.6;
      }
      // Landing ground: predicted at w 0.6 (where the path will land), measured at the strike.
      const fwd = I.pelFwd + swOut.f;
      foot.ax = I.x + (F._fx * fwd + F._rx * swOut.x) * I.S;
      foot.az = I.z + (F._fz * fwd + F._rz * swOut.x) * I.S;
      if (!foot.predicted && foot.w >= 0.6) {
        foot.predicted = true;
        // v2-join: on every tier (one height and one normal a swing). Low skipped it, and with
        // swings of SWING_MIN or longer its landing guess from the lift sat behind and below
        // the real landing: the foot went up to 8 cm under a rise late in the swing.
        {
          // Where the path lands: the hip moves on for the rest of the swing (the clock's
          // distance, or v times the time left); without it the guess sat behind the landing
          // and down a slope the foot hovered 0.3 m up until it dropped at the strike.
          // The first guess is kept and blended out over w 0.6 to 0.85 (swapped in one frame
          // the foot jumped 20 to 30 cm up a rise).
          foot.pgx1 = foot.gx1;
          foot.pgz1 = foot.gz1;
          foot.pgy1 = foot.gy1;
          const fl = I.pelFwd + foot.sw.fEnd;
          const rem = foot.timed ? I.v * (1 - foot.w) * foot.dur : (1 - foot.w) * (foot.phiLand - foot.phiLift) * 2 * P.step * I.S;
          foot.gx1 = I.x + (F._fx * fl + F._rx * foot.sw.xEnd) * I.S + F._fx * rem;
          foot.gz1 = I.z + (F._fz * fl + F._rz * foot.sw.xEnd) * I.S + F._fz * rem;
          foot.gy1 = I.ground(foot.gx1, foot.gz1);
          landingNormal(foot, I);
        }
      }
      const yawT = I.yaw - s * toeOut;
      foot.fyaw = foot.yaw0 + angDiff(yawT, foot.yaw0) * smooth(0, 0.6, foot.w);
      // The foot turns from the take-off ground's tilt to the landing's (on a plane: the
      // plane's), so it lands flat on a slope instead of toe-first into it.
      {
        const k = smooth(0.3, 0.9, foot.w);
        const nx = lerp(foot.n0x, foot.n1x, k);
        const ny = lerp(foot.n0y, foot.n1y, k);
        const nz = lerp(foot.n0z, foot.n1z, k);
        const l = Math.hypot(nx, ny, nz) || 1;
        foot.nx = nx / l;
        foot.ny = ny / l;
        foot.nz = nz / l;
      }
      // The ground under the foot: from the take-off ground to the landing ground by how far
      // the foot has gone between the two (by w, it lagged: down a slope the heel kick rode on
      // the take-off ground well behind and rose to the shoulder blades from behind).
      let g = plannedGround(foot, foot.gx1, foot.gz1, foot.gy1);
      const kb = smooth(0.6, 0.85, foot.w);
      if (kb < 1 && (foot.pgx1 !== foot.gx1 || foot.pgz1 !== foot.gz1)) g = lerp(plannedGround(foot, foot.pgx1, foot.pgz1, foot.pgy1), g, kb);
      // The path ends with the ankle at its resting height over the landing plane (a flat foot
      // on a 0.5 grade sits 2 to 5 cm higher than on the level).
      const yRest = rollAnkle(swOut.pitch, roll).y;
      const gap = restGap(swOut.pitch, foot.nx, foot.ny, foot.nz, foot.fyaw);
      // Into the sand: the heel cuts in over the last of the swing (half the sink, as the
      // stance starts), instead of stopping on the surface with the knee still folded.
      const dig = I.sand ? sandSink(0, I.m > 0.5) * smooth(0.8, 1, foot.w) : 0;
      let ay = g + (swOut.y + (gap - yRest) * smooth(0.5, 1, foot.w)) * I.S - dig;
      // Clear of the real ground under it: sampled every frame on High and Medium; on Low at
      // the progress points of LOW_GROUND_W as an offset from the planned ground, eased in
      // (v2-join: two samples, at w 0.3 and 0.6, left the swing foot up to 14 cm under a rise
      // for 4 to 10 frames once a swing lasts SWING_MIN or longer).
      let gr;
      if (I.predict) gr = I.ground(foot.ax, foot.az);
      else {
        if (foot.gSamp < LOW_GROUND_W.length && foot.w >= LOW_GROUND_W[foot.gSamp]) {
          foot.gSamp++;
          foot.gOffT = I.ground(foot.ax, foot.az) - g;
        }
        foot.gOff += (foot.gOffT - foot.gOff) * (1 - Math.exp(-(foot.gOffT > foot.gOff ? 40 : 20) * dt));
        gr = g + foot.gOff;
      }
      // Lowest of heel and ball (the toes bend) over the plane through the real ground.
      const p = swOut.pitch;
      const cp = Math.cos(p);
      const sp = Math.sin(p);
      const lowUp = Math.min(-LEG.heel * sp - LEG.ankleH * cp, LEG.ball * sp - LEG.ankleH * cp);
      const floor = gr - dig + (-lowUp / Math.max(0.2, foot.ny) + 0.012 * (1 - smooth(0.85, 1, foot.w))) * I.S;
      // Eased in over the first part of the swing so a foot leaving sand does not jump.
      if (ay < floor) ay = lerp(ay, floor, smooth(0, 0.2, foot.w));
      foot.ay = ay;
      // Leaving the ground at a run the leg hardly lengthens past what it had: it folds from
      // there (the ankle is drawn toward the hip). Nor does it lock as it reaches ahead.
      if (!foot.timed && ease0 > 0 && (foot.w < 0.45 ? foot.len0 > 0 : foot.w > lerp(0.45, 0.6, P.r))) {
        const up = foot.w < 0.45;
        hipAt(F, I, P, s, 0);
        const dx = foot.ax - hipW.x;
        const dy = foot.ay - hipW.y;
        const dz = foot.az - hipW.z;
        const len = Math.hypot(dx, dy, dz) / I.S;
        const hw = easeHard(I, P);
        const h0 = offHard(hw);
        const a = up ? Math.max(offSoft(hw), Math.min(foot.len0, h0)) : lerp(WALK_REACH.soft, REACH.soft, hw);
        if (len > a) {
          const k = lerp(1, softLeg(len, a, up ? lerp(a, h0, 0.35) + 0.002 : lerp(WALK_REACH.hard, REACH.hard, hw)) / len, ease0 * (up ? 1 - smooth(0.3, 0.45, foot.w) : smooth(lerp(0.45, 0.6, P.r), lerp(0.6, 0.7, P.r), foot.w)));
          // Folding, toward the hip; reaching, nearer to him at the height it has (pulled up
          // toward the hip it came down the last 2 cm in one frame at the strike).
          const dh2 = dx * dx + dz * dz;
          const to = len * k * I.S;
          const kh = up ? k : Math.sqrt(Math.max(0.25 * dh2, to * to - dy * dy) / Math.max(1e-6, dh2));
          foot.ax = hipW.x + dx * kh;
          if (up) foot.ay = hipW.y + dy * k;
          foot.az = hipW.z + dz * kh;
        }
      }
      foot.pitch = swOut.pitch;
      foot.planted = false;
      if (foot.w >= 1) {
        lockAt(foot, I, foot.pitch, foot.fyaw);
        // Keep the ankle continuous: re-derive it on the measured ground.
        foot.sp = 0;
        if (!stopping) foot.reach = P.reach;
        const n = F.Phi - (s > 0 ? 0.5 : 0);
        foot.phiStrike = Math.round(n) + (s > 0 ? 0.5 : 0);
        if (F.Phi - foot.phiStrike < -0.25) foot.phiStrike -= 1;
        stanceAnkle(foot, foot.pitch, I.S, sinkOf(foot, I));
        report(F, foot, I, onStrike, false, stopping ? null : P);
      }
    }
  }
  return F;
}

function rollAnkleX(pitch) {
  return rollAnkle(pitch, roll).x;
}

/** Count a strike and report it (unless it lands on its own last print). */
function report(F, foot, I, onStrike, stomp, P = null) {
  F.strikes++;
  const fx = -Math.sin(foot.yaw);
  const fz = -Math.cos(foot.yaw);
  // Print centre: 0.14 ahead of the heel along the foot.
  const x = foot.lx + fx * 0.14 * I.S;
  const z = foot.lz + fz * 0.14 * I.S;
  const near = Number.isFinite(foot.px) && Math.hypot(x - foot.px, z - foot.pz) < 0.28;
  if (near && !stomp) {
    if (onStrike) onStrike(foot, false);
    return;
  }
  foot.px = x;
  foot.pz = z;
  F.count++;
  const L = F.last;
  L.x = x;
  L.z = z;
  L.yaw = foot.yaw;
  L.side = foot.side;
  L.sprint = I.vg > 6.5;
  L.stomp = !!stomp;
  L.weight = P ? P.weight : 1;
  L.drag = P ? P.drag : 0;
  if (onStrike) onStrike(foot, true);
}

/**
 * Lean spring (section 8): natural frequency 9 rad/s, damping 0.6. State `{ x, v }`.
 * @param {{ x: number, v: number }} st @param {number} target @param {number} dt
 */
export function stepLean(st, target, dt) {
  return stepSpring(st, target, dt, 9, 0.6);
}

/**
 * Critically damped spring, exact for any frame length (landing compression, jump crouch).
 * @param {{ x: number, v: number }} st @param {number} target @param {number} dt @param {number} w rad/s
 */
export function stepCritical(st, target, dt, w) {
  const h = Math.max(0, dt);
  const j0 = st.x - target;
  const j1 = st.v + j0 * w;
  const e = Math.exp(-w * h);
  st.x = target + e * (j0 + j1 * h);
  st.v = e * (st.v - j1 * w * h);
  return st.x;
}

/** Damped spring at `w` rad/s, damping ratio `z` (the arms hang like one: about 1 Hz). */
export function stepSpring(st, target, dt, w, z) {
  let t = Math.max(0, Math.min(dt, 0.1));
  while (t > 1e-6) {
    const h = Math.min(t, 1 / 60);
    st.v += (w * w * (target - st.x) - 2 * z * w * st.v) * h;
    st.x += st.v * h;
    t -= h;
  }
  return st.x;
}
