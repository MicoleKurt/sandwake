/**
 * Bake worker for the Caller's head: meshes, groom and skin maps, off the main thread, in the
 * order that gives the largest visible gain first (spec 3.3): the game-camera level and small
 * maps, then the close-up level, then the full-size maps for the tier.
 */
import { runBake } from './headBake.js';

self.onmessage = (ev) => {
  const t0 = performance.now();
  runBake(ev.data, (msg, transfer) => {
    msg.ms = Math.round(performance.now() - t0);
    /** @type {any} */ (self).postMessage(msg, transfer);
  });
};
