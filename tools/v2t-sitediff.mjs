// Diff the placed sites against the fixture (review 2 guard re-derivation helper).
import fs from 'node:fs';
import { recordSites } from './look-terrain-sites.mjs';
import * as HF from '../src/world/heightfield.js';
import { bloomFieldsFor } from '../src/world/glassbloom.js';
const fx = JSON.parse(fs.readFileSync('tests/fixtures/look-terrain-sites.json', 'utf8'));
const now = recordSites();
for (const k of Object.keys(fx)) {
  const a = JSON.stringify(fx[k]);
  const b = JSON.stringify(now[k]);
  if (a === b) continue;
  const A = new Set(fx[k].map((v) => JSON.stringify(v)));
  const B = new Set(now[k].map((v) => JSON.stringify(v)));
  console.log(k, 'gone:', [...A].filter((v) => !B.has(v)).join(' '), 'new:', [...B].filter((v) => !A.has(v)).join(' '));
}
import { computeBloomFields, FIELD_TABLE } from '../src/world/glassbloom.js';
import { computeDressingLayout, landmarksOf } from '../src/world/dressing.js';
const dressing = landmarksOf(computeDressingLayout(HF, { seed: HF.WORLD_SEED, beacons: HF.BEACON_SITES, camp: { x: 0, z: 0 }, waterLevel: HF.WATER_LEVEL }));
const f = computeBloomFields(HF, HF.WORLD_SEED, dressing);
const T = new Set(FIELD_TABLE.map((v) => JSON.stringify(v)));
const C = new Set(f.map((v) => JSON.stringify(v)));
const gone = [...T].filter((v) => !C.has(v));
const nw = [...C].filter((v) => !T.has(v));
if (gone.length || nw.length) console.log('blooms gone:', gone.join(' '), '\nblooms new:', nw.join(' '));
void bloomFieldsFor;
