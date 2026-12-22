/** On a stopped clock (a held film frame, a stall) the Caller stands exactly as he was. */
import { expect, it } from 'vitest';
import { createPlayerRig } from './helpers/playerRig.js';

it('frames without time do not move the hips (they went on down at their last speed, 14 cm)', async () => {
  const rig = await createPlayerRig();
  for (const o of [{ walk: true }, { down: { x: -1410, z: -1300 } }]) {
    const rec = rig.run({ end: 3, hz: 60, hold: 20, keys: (t) => (t < 2 ? ['KeyW'] : []), ...o });
    expect(Math.max(...rec.map((r) => Math.abs(r.held)))).toBeLessThan(0.002);
  }
}, 60000);
