# Rocks and props realism pass (track look-props)

Work order: `docs/specs/scenery-realism.md`, section C2. Branch `look/props`.
Views: `tools/views/look-props.json` (every view starts a small build pump, see "Captures").

## What was built

### P1a / P1b Formations: sound meshes, real silhouette (done, with limits)

New `src/world/rockLook/formationShape.js`.

- Hardness for geometry is box-filtered to the mesh cell (`hardnessLod`, prefix sums over the
  mirrored section, O(1)). Unit recess uses the filtered macro hardness; single-bed recess
  (0.6 m) only when the cell is 1 m or finer. Fine relief and fluting fade with the cell size.
- Stepped profile on buttes and towers: the two or three thickest slope-forming units between
  the talus top and the cap lie back (about 37 degrees, inset budget 0.3 x radius, at most
  38 m); cliff units lean in slightly. Measured in the strata section, so steps follow the
  colour bands.
- Caprock: top 6-14 m forced hard (no recess), an undercut of 1.5-3.5 m below its lip and
  bays 2-5 m deep cut into the lip by noise.
- Buttresses and recesses every 25-35 m (spires 18 m) in cliff units, 3-7 m deep.
- Alcoves: 2-6 per butte/tower in the soft unit under a hard one, flat floor, arched roof,
  3-8 m deep; on wraps only where the wall stands clear of the enclosure.
- Top line: 1-3 raised remnant blocks (superellipse, ragged edge, 5-12 m) per butte/tower.
- Every feature is carved inward from today's envelope and nothing changes below the talus
  top + 3 m, so colliders (`wallRadius`, `block`), the apron and keep-outs are unchanged.
- Wraps also cover the terrain surface of their heightfield butte above its foot (field max
  with terrain height + 1.5..4 m, dipping under the ground toward the footprint edge). The
  "sheets" and black holes of `rocks-butte-talus` were the terrain's own butte terraces
  poking through the wrap; the before pose was also inside the stretched butte (see Captures).
- After meshing: quads whose winding disagrees with the field normals are flipped; connected
  pieces under 40 triangles are dropped.
- Budgets per tier (quads at LOD 0 / min cell / LOD factors): Low 10000 / 1.3 / 1,2,4 (as
  before), Medium 11000 / 1.25 / 1,2.1,4.2, High 13000 / 1.2 / 1,2.3,4.6, Ultra 16000 / 1.1 /
  1,2.5,5. The spec's 16k / 28k / 40k cost 2.5 s of build per formation and 80-145 k
  triangles each at LOD 0 (measured in Node on 8 formations); not acceptable on Intel UHD.
  Coarse LODs keep Low's cell size.
- Test `tests/look-props-formations.test.js` (6 formations, LOD 0-2): no open edges above
  the talus, surface-nets saddle edges (closed, 4 triangles on one edge) under 1.5%, no piece
  under 40 triangles, normals outward. Exactly-two-per-edge is not met: surface nets makes
  pinched saddles at about 0.5-1% of edges (the old field had the same rate); they render
  closed.

### P1c Bands that are not ruled (done in part)

- `strataY()` and `rkStrataY` gain the same x/z-only warp (three sine terms, about +-1.2 m;
  sines instead of value noise so JS and GLSL agree exactly). `tests/rocks-strata.test.js`
  still passes. Note: `ROCK_GLSL` is also readable by the terrain shader; if it uses
  `rkStrataY`, its rock bands move with the formations' (intended).
- Colour along a bed varies by 0.88-1.12 from two broad noises (no new fetch).
- Not done: cross-bedding, extra varnish under the caprock lip, bleach under overhangs.

### P2 Rock ground (done, parallax not done)

New `src/world/rockLook/pavementLook.js`, `src/world/rockLook/microBake.js`.

- Edges: a cell is emitted when any corner has `rock - sandTop > -0.3`; the surface already
  tucks under the sand there, with 1-5 cm of extra ragged tuck, so the edge is the line where
  it meets the ground.
- Distance: the pavement sinks 0.8 m between 120 and 180 m (vertex shader, pavement define).
  `paveFar` is 1 on every tier (was 1/2/3/4): one ring of 96 m tiles bridges the near ring to
  180 m; with 0 the near ring ended in a straight cut at 48-100 m.
- Joints: shoulder occlusion band removed. Cracks 1.5-6 cm (by openness, wider on master
  joints), dark inside; the half whose wall faces the camera is tilted toward the wall normal
  (so the sun lights one wall and not the other), the floor shows only when looking down into
  the crack (width / (depth x tan view angle), depth 8-25 cm); a chipped lip 3-5 cm with a
  bevel normal; sand in pockets 0.3-1.5 m long in part of the open joints. All ALU: one
  `rkJointG` evaluation (joint distance plus gradient) replaces `rkJoint`.
- Risers: steep faces x0.6, and the 30-degree ramps of plate steps x0.82.
- Micro bake: 1024 x 1024, 2.6 m tile, 4 cm relief, 2-4 mm grain, irregular pits (random
  aspect, orientation, depth; a third in rows along the bedding), spall scars, sparse broken
  hairline cracks; sine-free hash (the first version showed stripes). Slope encoded / 3.
  Used for the top projection of pavement only (replaces the shared detail fetch there, no
  new fetch). Large relief on pavement 0.3 (was 0.15; 0.5 made dark blotches). Roughness
  0.78-0.95 from the cavity channel.
- Fixed the GLSL warning `use of potentially uninitialized variable (f_rockH)` in the shared
  bake.
- Not done: 4-step parallax on High+.

### P3 Talus, contact (done in part)

New `src/world/rockLook/talus.js`, `src/world/props/contactShadows.js`.

- Second, collider-free block set per formation (120-560 blocks, 0.3-1.15 m, denser toward
  the toe, 8% run out up to 25 m past the apron onto the ground, sunk 30-50%). Priority >= 0.36,
  so Low (density 0.35) never draws them; Medium draws about 40%, High 80%, Ultra all. Every
  block is under 1.2 m, so the collider pass ignores them. Stored as `f.extra`, never in
  `shape.talusRecs` (the "no floating blocks" test is unchanged).
- Instance caps raised (`CAPACITY` 2000/800/2500/3000/600 -> 3000/800/3500/4500/600).
- Contact: one merged ring strip per formation along the apron toe (8 m wide, darkening 0.2,
  multiply blend, faded out by 250 m), one draw call for all formations, Medium+. Contact blobs
  under rocks from 0.6 m (was 1 m); on Low only within 40 m.
- Not done: apron relief (Worley hollows, 20 rows), banked sand mesh (needs I2), contact under
  palm trunks / rib feet / ruin blocks (dressing.js), a dedicated test for the extra set.

### P4 Small-scale ground life (done, simplified)

New `src/world/props/groundCover.js`, created and updated from `createAmbientSystem()`.

- 64 m cells, deterministic hash, built within a 2 ms slice per frame, instanced (4 draw
  calls), scaled to zero over the last 15% of range, no colliders, Low none.
- Lag stones (welded 20-tri pebbles, 15% varnished) on floors and in gravel regions (region
  weights from the spec) in wind-stretched sheets; dry tufts (7 bent blades, sway) on floors
  in groups; scrub bushes (branching twigs, grey-green clumps) with a sand tail on the lee side
  of the prevailing wind; dead wood now and then.
- Floors are read from `TERRAIN_SAMPLE.dune` (dune height above the floor); interface I1 was
  not available.
- Keep-outs: First Camp 30 m, beacons 22 m, dressing landmarks (r), glass-bloom fields if the
  system exposes `fields`, the oasis water, scatter obstacles within 2 m (tufts and bushes).
- Not done: bone fragments in the Ribs; sand tails use a fixed sand tone until I2.

### P5 First Camp props (done)

New `src/world/props/camp.js`; scatter.js calls `buildCampLook()` instead of
`buildCampDressing()` (which stays in place). Same positions and return shape.

- Cloth 48 x 36 (Low 22 x 16): tension folds (5-7 per tie point, 5-9 cm), belly folds, rolled
  2 cm hem tube, two panels with a stitched seam, a patch with stitched border, dirt and sun
  fade toward the hem and along folds, two small tears near one corner; weave, back-light
  glow and sway kept.
- 12 mm twisted ropes with knots, a toggle at each pole top, bark-strip poles with worn tops,
  stakes at about 60 degrees with split heads.
- Fire: 12 stones of three shapes and mixed sizes in a soot-tinted rock material, three charred
  logs plus coals with cracked-charcoal embers that breathe at night (0.3 Hz), a 1.9 m ash bed
  with pale centre and sooty ring, a 5 m point light on High and Ultra at night only.
- Three different jars (cloth lid and cord on one, one cracked and tipped over), a water skin
  hung on a pole, two sacks with gathered tied necks, a woven mat under the cloth, a bedroll, a
  staff, a rope coil, a cairn of flat stones, 18 (Low) / 36 lag stones.
- Not done: footprint decals.

### P6 Oasis water (done in part)

New `src/world/props/oasisLook.js` (GLSL helpers).

- Wind-patch mask switching between smooth and ruffled water (ripple x0.3..x1.9), shallow
  tint from the sand bed (`exp(-depth * (1.9, 0.9, 0.6))`) to green to dark, softer shore
  alpha (`smoothstep(0, 0.035, depth)`), a pale broken scum line. ALU only, all tiers.
- Not done: palm variety (height/lean/dead fronds), detached frond shadows (B11), shore
  plants, glitter path tuned to the ruffled patches.

### P7 Brine pools (done)

New `src/world/props/brinePool.js`; scatter.js's `buildBrinePools()` call delegates to
`buildBrinePoolsLook()`. Irregular outline (+-25%), stepped salt-crust rim (3-7 cm), milky
turquoise-grey water pale over the shelf and deeper in the middle, Fresnel sky reflection, sun
glint, pale salt line, salt rafts. Under 2 k triangles for eight pools.

### P8 Wind made visible (done)

`fx/ambient.js`: streamers only on big crests (`bigCrest`: `TERRAIN_SAMPLE.form >= 6` when
the terrain reports it, else a 4 m drop within 12 m downwind); visible from wind 0.3, full
from 0.6 (was 0.7); `MAX_STREAMERS` 56 -> 80, High 42 -> 64, Ultra 56 -> 80. Low and Medium
counts unchanged.

## Files touched

New: `src/world/rockLook/formationShape.js`, `microBake.js`, `pavementLook.js`, `talus.js`;
`src/world/props/camp.js`, `contactShadows.js`, `brinePool.js`, `oasisLook.js`,
`groundCover.js`; `tests/look-props-formations.test.js`; `tools/views/look-props.json`;
this file.

Own files edited: `src/world/rockMaterial.js` (micro texture uniform, pavement crack GLSL,
sink, strata warp, bed colour, bake warning fix, program cache key `sandwake-rock-3`),
`src/fx/ambient.js`.

### Edits in files other tracks also touch (for the merge)

`src/world/scatter.js` (all one-line, nothing moved or renamed):

1. Imports: `formationShape.js`, `pavementLook.js`, `props/camp.js`,
   `props/contactShadows.js`, `rockLook/talus.js`, `props/brinePool.js` (6 lines after the
   rockMaterial import).
2. `BUDGET`: `paveFar` 1 on every tier (was 1/2/3/4).
3. `buildPavementTile`: the `yy[o] = ...` line adds `paveTuckNoise(x, z)` to the tuck; the
   `exposed` predicate is `> -0.3` (was `> 0.05`); the emit test is `< 1` (was `< 2`).
4. `FIELD_LOD = FORM_LOD` (per tier).
5. `formationField()`: first line returns `formationFieldLook(...)`; the old body stays.
6. `buildFormationGeometry()`: `pinMax` includes `formationTopExtra(...)`; the formation's
   `surfaceNets` result goes through `cleanFormationNet(...)`.
7. `CAPACITY` raised.
8. `createScatterSystem`: `setFormationTier(presetName())` after `let B`; camp builder call
   (`buildCampLook(...)`); brine pools call (`buildBrinePoolsLook(...)`); `formContact`
   created after `blobGeo`; in the shape-done callback after `formShapes.push(shape)` one line
   adds the contact strip and `f.extra`; `refillInstances` pushes `f.extra`; contact blob
   threshold 0.6 m (40 m range on Low); `update` calls `formContact.update()` and
   `pools?.update?.(t)`; quality change calls `setFormationTier` and `formContact.refresh()`;
   dispose calls `formContact.dispose()`.

`src/world/dressing.js` (WATER_FRAG only): one import (`OASIS_WATER_PARS`), the include after
`#include <fog_pars_fragment>`, `slope *= owRuffle(...)` after the slope line, the `body`
line uses `owBody(...)`, and `owScum(...)` plus the alpha `0.035` before `gl_FragColor`.

`src/fx/ambient.js` (also read by the storm code): `makeDustMaterial`, `refreshDustLighting`,
`advanceDustFlow`, `qualityName` unchanged. Added `bigCrest` export, two imports, the
ground-cover create / update / dispose lines, streamer counts and the wind ramp.

## Quality gating and cost (estimates for Intel UHD, Medium 1600 x 900)

| Item | Low | Medium | High / Ultra |
|---|---|---|---|
| Formations | same budget as before; field build about 40% slower (Node: 1.1 s vs 0.8 s per formation at LOD 0) | +10% quads | +30% / +60% quads |
| Pavement cracks, micro, sink | ALU swap (shoulder band removed), same fetch count; fewer far tiles | same | same |
| Talus extra set | none (priority) | about 40% of the set | 80% / all |
| Contact strip | none; blobs only within 40 m | 1 draw, about +0.05-0.1 ms | same |
| Ground cover | none | 4 draws, about +20-40 k tris, +0.2-0.3 ms | about 2x |
| Camp | 22 x 16 cloth, no light | full | + point light at night |
| Water, brine | ALU only | same | same |
| Streamers | unchanged | unchanged | up to 64 / 80 |

Not measured on the target machine (no perf tools were run, per the brief); per-frame cost on
Medium is estimated at +0.4-0.6 ms, within the 0.8 ms budget. Bakes: the micro detail bake is
one more 1024 GPU bake at load, drawn in four scissored strips. Ground-cover cells are built
in 2 ms slices; formation look data is computed inside the existing sliced jobs.

## Captures

Before captures: `integration/shots/`. The views run a small build pump
(`ctx.__lpPump`, 12 extra scatter updates every 50 ms) because under the shared GPU the
headless page ran at a few frames per second and only 4 of 55 formations had built after
25 s; without it the captures showed bare terrain buttes.

Poses changed from the spec: `lookp-butte-face` and `lookp-talus` take the formation radius
toward the camera from `obstaclesNear` (the spec's `a.r + 90` and the before pose put the
camera inside the stretched butte, which is what produced the "sheets"); `lookp-floor-life`
moved to x -1020, z -1480 (the given pose is on a dune slope); `lookp-brine` waits for the
pools to exist.

Best captures of the result: `lookp-camp-close`, `lookp-camp-night`, `lookp-rock-close`,
`lookp-brine`, `lookp-buttes-golden`, `lookp-floor-life`.

## Not finished, plainly

- P1: exactly-two-triangles-per-edge (saddles remain at about 1%); the heightfield butte's
  own lower tier still shows as a box-shaped block in `lookp-talus` (now in rock material,
  formerly terrain); LOD caprock check between LOD 0 and 1 was not captured.
- P1c cross-bedding and lip varnish; P2 parallax; P3 apron relief and banked sand (waits for
  I2); P4 bone fragments; P6 palms, frond shadows, shore plants; P5 footprint decals.
- The sand-filled master joint at the camp still reads as a pale continuous seam in places
  (it is a step riser lit by the sun, not the fill).
- `lookp-cliff-under` still fails: from that spot (x 1215, z -4062) the camera sits under a
  talus apron and sees its underside and the blocks on it as floating flaps, even with the eye
  on `scatter.groundAt`; not investigated further. `lookp-arch` passes. `lookp-lod-a/b` were
  not captured.
- `npm test`: all tests pass when run alone; under the shared-machine load three existing
  tests (`dressing-review` nave clearance, `worm-visual-fx` landing burst, `rocks-landmarks`
  three LODs) hit vitest's 5 s timeout in the full parallel run. They pass in 1.5-2.5 s alone
  and are timing, not logic.
- Leave to integration: remove `ctx.__lpPump` from the views if the capture harness gets a
  build wait of its own.
