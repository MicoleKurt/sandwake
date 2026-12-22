/**
 * The riding camera's rider framing (spec v2-call-and-ride C): closer than the old chase so
 * the standing Caller, the two reins and the hooks read. Pure. The camera blends each of its
 * own values toward these by `out.w`, which is 1 at the default zoom (0) and 0 from zoom 0.5
 * (the old close chase) and in a breach (the long framing returns).
 * @module rideRig/rideFraming
 */

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** speed01 at cruise (32 m/s). */
const CRUISE01 = 0.42;

/**
 * How much closer the rider framing sits on a short touch screen: at the normal distance the
 * Caller is about 25 px tall on a phone. 1 from 660 CSS px up (tablets), 0.6 on phones.
 * @param {number} cssH view height, CSS px
 */
export function phoneCloser(cssH) {
  return Math.min(1, Math.max(0.6, 0.6 + (cssH - 460) / 500));
}

/**
 * @param {number} speed01 0 at 8 m/s .. 1 at 62 m/s
 * @param {number} zoom the wheel zoom 0..1
 * @param {number} breachK 0..1 how far into the breach framing the camera is
 * @param {{dist: number, el: number, lat: number, ahead: number, below: number, fov: number, w: number}} out
 * @param {number} [fwdY] the saddle's forward y (nose down lifts the camera)
 */
export function rideFraming(speed01, zoom, breachK, out, fwdY = 0) {
  const c = Math.min(1, speed01 / CRUISE01);
  const s = Math.max(0, (speed01 - CRUISE01) / (1 - CRUISE01));
  // Closer than the spec's 24 / 27.3 / 30 m: at those the standing Caller measured 40 to 43 px
  // in the captures (the spec computed 55); review round 1 still found 35 to 45 px at 19 / 21.5,
  // so 15.5 / 17.5 / 21 m (the Caller about 60 px at cruise on a 900 px tall view).
  out.dist = speed01 <= CRUISE01 ? 15.5 + 2 * c : 17.5 + 3.5 * s;
  out.el = 21 - 2 * Math.min(1, speed01);
  if (fwdY < -0.15) out.el += (Math.asin(Math.min(1, -fwdY)) * 180) / Math.PI;
  out.lat = 4.5;
  out.ahead = 40 + 10 * Math.min(1, speed01);
  // A lower look point lifts the Caller in frame, clear of the Vigor gauge (review round 1).
  out.below = -4.5;
  out.fov = speed01 <= CRUISE01 ? 58 + 2 * c : 60 + 10 * s;
  out.w = (1 - smoothstep(0, 0.5, zoom)) * (1 - Math.min(1, Math.max(0, breachK)));
  return out;
}
