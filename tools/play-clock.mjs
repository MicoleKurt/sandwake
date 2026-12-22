/**
 * The play-test's clock, milliseconds. The game caps a frame at 0.05 s, so below 20 frames a
 * second its time runs slower than the wall clock; limits and holds in wall time then fail a
 * game that is only slow. This clock runs at the game's own rate while the game runs, and at
 * the wall rate while it stands on purpose (title, pause, chart, cover, reload), never faster
 * than the wall.
 *
 * A freeze is not game time. A page that stops answering, or whose game clock stands in play,
 * gives the Caller no step to take, so the clock crawls at MIN_RATE until a frame arrives. The
 * clock used to keep its last rate through a freeze: one of 20 s used up the 25 s allowed for a
 * walk of 22 m to a spire. After FREEZE_MAX the wall rate comes back, so a dead page times out.
 * @module tools/play-clock
 */

/** Slowest rate the clock follows. */
export const MIN_RATE = 0.05;
/** Seconds without an answer, or without game time in play, that make a freeze. */
export const QUIET = 1.5;
/** Seconds of a freeze after which the clock runs at the wall rate again. */
export const FREEZE_MAX = 60;

/**
 * @param {() => number} wall wall clock, milliseconds
 */
export function createPlayClock(wall) {
  let ms = 0;
  let rate = 1;
  let last = wall();
  /** Wall time of the last answer from the page. */
  let heard = last;
  /** The sample the next rate is measured from (g -1: none). */
  let g0 = -1;
  let w0 = 0;
  /** Rates seen, for the summary. */
  const rates = [];
  let longest = 0;

  /** The time now, milliseconds. */
  function read() {
    const now = wall();
    const a = heard + QUIET * 1000;
    const b = heard + FREEZE_MAX * 1000;
    const span = (from, to) => Math.max(0, Math.min(now, to) - Math.max(last, from));
    ms += span(-Infinity, a) * rate + span(a, b) * Math.min(rate, MIN_RATE) + span(b, Infinity);
    last = now;
    return ms;
  }

  /**
   * An answer from the page, or null when it gave none (navigating).
   * @param {null | { g: number, w: number, playing: boolean }} s game seconds (-1: no game yet),
   *   page seconds, and whether game time should be running
   */
  function sample(s) {
    read();
    heard = last;
    if (!s || s.g < 0 || s.g < g0 || g0 < 0 || s.w <= w0) {
      rate = 1;
    } else {
      const wide = s.w - w0;
      if (s.g === g0) {
        // No frame since. In play that is a freeze; elsewhere only 3 s of it is a pause.
        if (s.playing && wide >= QUIET) {
          rate = wide > FREEZE_MAX ? 1 : MIN_RATE;
          longest = Math.max(longest, wide);
          return;
        }
        if (wide < 3) return;
        rate = 1;
        rates.push(rate);
      } else {
        if (wide < 0.4) return; // too short a sample
        rate = Math.min(1, Math.max(MIN_RATE, (s.g - g0) / wide));
        rates.push(rate);
        if (s.playing && s.g - g0 < 0.1 * wide) longest = Math.max(longest, wide);
      }
    }
    g0 = s ? s.g : -1;
    w0 = s ? s.w : 0;
  }

  return {
    read,
    sample,
    rates,
    /** Longest stretch in play with next to no game time, seconds. */
    get longestFreeze() {
      return longest;
    },
  };
}
