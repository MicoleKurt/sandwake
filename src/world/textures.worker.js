/**
 * Bakes the procedural terrain textures off the main thread (see textures.js).
 * @module world/textures.worker
 */
import { bakeAll } from './textureBake.js';

self.onmessage = (ev) => {
  const baked = bakeAll(ev.data.rippleSize);
  const transfer = Object.values(baked).map((b) => b.data.buffer);
  self.postMessage(baked, transfer);
};
