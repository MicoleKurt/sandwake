/**
 * Generates the masonry layers off the main thread, one message a layer (see masonTex.js).
 * @module world/structures/mason.worker
 */
import { packLayer } from './masonGen.js';

self.onmessage = (ev) => {
  const { n, order } = ev.data;
  for (const layer of order) {
    const data = new Uint8Array(n * n * 4);
    const g = packLayer(layer, n, data);
    while (!g.next().done);
    self.postMessage({ layer, data }, [data.buffer]);
  }
};
