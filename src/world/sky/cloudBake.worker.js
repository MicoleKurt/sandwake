/**
 * Worker entry for the high-cloud tile bake (see cloudBake.js).
 * @module world/sky/cloudBake.worker
 */
import { bakeCloudTile } from './cloudBake.js';

self.onmessage = (ev) => {
  const { size, seed } = ev.data;
  const data = bakeCloudTile(size, seed);
  self.postMessage({ data }, [data.buffer]);
};
