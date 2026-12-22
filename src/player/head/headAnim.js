/**
 * Life in the Caller's face (docs/specs/v2-face.md 3): blinks, small gaze shifts, a glance at a
 * camera in front of him, squint against the sun and storm, pupils that follow the light.
 *
 * A pure state machine: `step(dt, input)` updates the numbers in `out` in place and allocates
 * nothing. head.js turns them into uniforms. Randomness is a small seeded generator so captures
 * and tests are repeatable.
 */

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const sstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Blink timing (seconds): close, hold, open. */
export const BLINK = { close: 0.07, hold: 0.02, open: 0.11 };
/** Share of the closing travel done by each lid. */
export const LID_SHARE = { upper: 0.86, lower: 0.14 };
/** How far he narrows his eyes in plain daylight (0..1): relaxed, not a stare. */
export const REST_SQUINT = 0.5;
const D2R = Math.PI / 180;
/** Gaze limits (radians): yaw either way, up, down. */
export const GAZE_LIMIT = { yaw: 22 * D2R, up: 20 * D2R, down: 25 * D2R };

/** Blink closure (0 open .. 1 closed) at time t since the blink began. */
export function blinkCurve(t) {
  const { close, hold, open } = BLINK;
  if (t < 0) return 0;
  if (t < close) {
    const u = t / close;
    return u * u * (3 - 2 * u);
  }
  if (t < close + hold) return 1;
  const u = (t - close - hold) / open;
  if (u >= 1) return 0;
  // Ease out: quick at first, settling open.
  return (1 - u) * (1 - u);
}

export function createFaceAnim(seed = 7) {
  let s = seed >>> 0 || 1;
  const rnd = () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
  const st = {
    t: 0,
    blinkT: -1, // time into the current blink, -1 none
    nextBlink: 2 + 2 * rnd(),
    doubleBlink: false,
    gazeYaw: 0,
    gazePitch: 0,
    fromYaw: 0,
    fromPitch: 0,
    toYaw: 0,
    toPitch: 0,
    moveT: 1, // 0..1 through the current saccade
    nextShift: 1 + rnd() * 2,
    lookCam: false,
    fixT: 0, // seconds to the next small fixation shift
    fixYaw: 0,
    fixPitch: 0,
    camPhase: 0, // seconds left in the current look-at-camera or look-away phase
    squint: 0,
    pupil: 1.8,
    hippus: rnd() * 10,
  };
  const out = {
    blink: 0,
    upper: 0, // share of the fissure the upper lid has closed
    lower: 0,
    upperRad: 0, // extra upper lid travel from vertical gaze (radians)
    gazeYaw: 0,
    gazePitch: 0,
    lookCam: false,
    fixYaw: 0, // small fixation shifts while he looks at a camera (radians)
    fixPitch: 0,
    squint: 0,
    pupil: 1.8,
    brow: 0, // mm the brows stand above rest
    mouth: 0, // mm the mouth's corners are drawn up and out
  };
  const force = { freeze: false, blink: null, squint: null, gaze: null, pupil: null };

  /**
   * @param {number} dt seconds
   * @param {{ camFront?: boolean, camYaw?: number, camPitch?: number, lead?: number,
   *   sunFacing?: number, day?: number, storm?: number, windIn?: number, low?: boolean }} inp
   */
  function step(dt, inp) {
    dt = clamp(dt, 0, 0.1);
    st.t += dt;
    const low = !!inp.low;
    // Blinks: every 3 to 6 s, sometimes twice; a big gaze shift may start with one.
    if (st.blinkT >= 0) {
      st.blinkT += dt;
      if (st.blinkT > BLINK.close + BLINK.hold + BLINK.open) {
        st.blinkT = -1;
        if (st.doubleBlink) {
          st.doubleBlink = false;
          st.nextBlink = 0.18;
        } else st.nextBlink = 3 + 3 * rnd();
      }
    } else {
      st.nextBlink -= dt;
      if (st.nextBlink <= 0) {
        st.blinkT = 0;
        if (rnd() < 0.12) st.doubleBlink = true;
      }
    }
    let blink = st.blinkT >= 0 ? blinkCurve(st.blinkT) : 0;

    // Gaze: rest converges ahead; small shifts; a camera in front is noticed, then left.
    if (!low) {
      if (inp.camFront) {
        st.camPhase -= dt;
        if (st.camPhase <= 0) {
          st.lookCam = !st.lookCam;
          // Glances, not a stare: 1 to 2.5 s at the camera, 2.5 to 6 s elsewhere (from face B).
          st.camPhase = st.lookCam ? 1 + 1.5 * rnd() : 2.5 + 3.5 * rnd();
          if (!st.lookCam) {
            const a = (8 + 7 * rnd()) * D2R;
            const ang = rnd() * Math.PI * 2;
            startShift(clamp((inp.camYaw ?? 0) + Math.cos(ang) * a, -GAZE_LIMIT.yaw, GAZE_LIMIT.yaw), clamp((inp.camPitch ?? 0) + Math.sin(ang) * a * 0.5, -GAZE_LIMIT.down, GAZE_LIMIT.up));
            if (st.blinkT < 0 && rnd() < 0.5) st.blinkT = 0;
          }
        }
      } else {
        st.lookCam = false;
        st.camPhase = 0.6;
        st.nextShift -= dt;
        if (st.nextShift <= 0) {
          st.nextShift = 0.8 + 2.7 * rnd();
          const back = Math.abs(st.toYaw) + Math.abs(st.toPitch) > 3 * D2R;
          const a = (2 + 4 * rnd()) * D2R;
          const ang = (rnd() - 0.5) * 0.9 + (rnd() < 0.5 ? 0 : Math.PI);
          const lead = clamp(inp.lead ?? 0, -GAZE_LIMIT.yaw, GAZE_LIMIT.yaw);
          if (back) startShift(lead, 0);
          else startShift(lead + Math.cos(ang) * a, Math.sin(ang) * a * 0.4);
        }
      }
      // An eye never holds dead still, whatever it looks at.
      st.fixT -= dt;
      if (st.fixT <= 0) {
        st.fixT = 0.35 + 0.55 * rnd();
        st.fixYaw = (rnd() - 0.5) * 0.03;
        st.fixPitch = (rnd() - 0.55) * 0.025;
      }
      if (st.lookCam) {
        st.toYaw = clamp(inp.camYaw ?? 0, -GAZE_LIMIT.yaw, GAZE_LIMIT.yaw);
        st.toPitch = clamp(inp.camPitch ?? 0, -GAZE_LIMIT.down, GAZE_LIMIT.up);
        st.moveT = Math.max(st.moveT, 0.999);
      }
      // A saccade: 40 ms to cover the shift, then hold.
      if (st.moveT < 1) st.moveT = Math.min(1, st.moveT + dt / 0.04);
      const k = sstep(0, 1, st.moveT);
      st.gazeYaw = st.fromYaw + (st.toYaw - st.fromYaw) * k;
      st.gazePitch = st.fromPitch + (st.toPitch - st.fromPitch) * k;
      if (st.lookCam) {
        st.gazeYaw += (st.toYaw - st.gazeYaw) * Math.min(1, dt * 20);
        st.gazePitch += (st.toPitch - st.gazePitch) * Math.min(1, dt * 20);
      }
    } else {
      st.gazeYaw = 0;
      st.gazePitch = 0;
    }

    // Squint: the sun in his eyes, bright daylight, storm, wind in the face.
    const day = clamp(inp.day ?? 1, 0, 1);
    // (v3: bright sand is always a little too bright, and wind narrows the eyes by degrees, not at a step;
    // the lids are never held at one height.)
    const wind = sstep(5, 16, inp.windIn ?? 0);
    const want = clamp(Math.max(sstep(0.55, 0.92, inp.sunFacing ?? 0) * day, REST_SQUINT * day, 0.6 * (inp.storm ?? 0) * ((inp.storm ?? 0) > 0.3 ? 1 : 0), 0.65 * wind) + 0.07 * day * Math.sin(st.t * 0.83) * Math.sin(st.t * 0.29 + 0.6) + 0.08 * wind * Math.sin(st.t * 2.3), 0, 1);
    st.squint += clamp(want - st.squint, -1.5 * dt, 3 * dt);

    // Pupils: small facing the sun, larger in shade, wide at night; a slow hippus.
    if (!low) {
      const lit = day * (1 - 0.6 * clamp(inp.storm ?? 0, 0, 1));
      // Round 7: small in desert light (radius 1.85, 1.55 facing the sun), never a pinpoint.
      const target = 3.1 + (1.85 - 3.1) * sstep(0.02, 0.35, lit) + (1.55 - 1.85) * sstep(0.3, 0.9, (inp.sunFacing ?? 0) * lit);
      st.pupil += (target - st.pupil) * Math.min(1, dt / 0.4);
      st.hippus += dt;
    }

    // Forced values (debug and captures).
    if (force.freeze) {
      blink = 0;
      st.gazeYaw = 0;
      st.gazePitch = 0;
    }
    if (force.blink !== null) blink = force.blink;
    if (force.gaze) {
      st.gazeYaw = force.gaze[0];
      st.gazePitch = force.gaze[1];
    }
    let squint = force.squint !== null ? force.squint : force.freeze ? REST_SQUINT * day : st.squint;
    squint = clamp(squint, 0, 1);
    out.blink = blink;
    // Squint closes 14% of the opening from above and 18% from below; the blink the rest.
    const upS = 0.14 * squint;
    const loS = 0.18 * squint;
    out.upper = upS + (LID_SHARE.upper - upS) * blink;
    // (v3: the lower lid goes down with a look down, by about a third of what the upper one does.)
    out.lower = loS + (LID_SHARE.lower - loS) * blink + 0.28 * Math.min(0, st.gazePitch) * (1 - blink);
    // The upper lid follows vertical gaze (looking down lowers it).
    out.upperRad = -0.75 * st.gazePitch * (1 - blink);
    // (v3: the small fixation shifts ride on every look, not only on a look at the camera.)
    const fix = low || force.freeze || force.gaze || st.lookCam ? 0 : 0.8;
    out.gazeYaw = clamp(st.gazeYaw + fix * st.fixYaw, -GAZE_LIMIT.yaw, GAZE_LIMIT.yaw);
    out.gazePitch = clamp(st.gazePitch + fix * st.fixPitch, -GAZE_LIMIT.down, GAZE_LIMIT.up);
    // Round 4: frozen (captures), he looks into a camera in front of him (both eyes on it).
    out.lookCam = !force.gaze && (force.freeze ? !!inp.camFront : st.lookCam);
    out.fixYaw = force.freeze ? 0 : st.fixYaw;
    out.fixPitch = force.freeze ? 0 : st.fixPitch;
    out.squint = squint;
    // Never quite still: slow drifts of incommensurate periods (6 to 17 s), the brows follow a look
    // upward and come down with a squint.
    if (force.freeze) {
      out.brow = 0;
      out.mouth = 0;
    } else {
      out.brow = 0.3 * Math.sin(st.t * 0.61) * Math.sin(st.t * 0.37 + 1.1) + 2.2 * Math.max(0, st.gazePitch) - 0.6 * squint;
      out.mouth = 0.32 * Math.sin(st.t * 0.43 + 2) * Math.sin(st.t * 0.71) + 0.15 * squint;
    }
    const p = force.pupil !== null ? force.pupil : st.pupil * (1 + 0.03 * Math.sin(st.hippus * Math.PI));
    out.pupil = clamp(p, 1.35, 3.6);
    return out;
  }

  function startShift(yaw, pitch) {
    st.fromYaw = st.gazeYaw;
    st.fromPitch = st.gazePitch;
    st.toYaw = clamp(yaw, -GAZE_LIMIT.yaw, GAZE_LIMIT.yaw);
    st.toPitch = clamp(pitch, -GAZE_LIMIT.down, GAZE_LIMIT.up);
    st.moveT = 0;
  }

  /** Force values: { freeze, blink, squint, gaze: [yaw, pitch], pupil }; null releases one. */
  function set(o = {}) {
    for (const k of ['freeze', 'blink', 'squint', 'gaze', 'pupil']) if (k in o) force[k] = o[k] ?? (k === 'freeze' ? false : null);
  }

  return { step, set, out, state: st, force };
}
