# v2-props notes (track v2/props, base 720669f / 2d00523)

Spec: `docs/specs/v2-rocks-props.md`. The first round built G0, most of S1, part of B1, most of
W1 and part of C1. Review round 1 (next section) made G0 cheap, built the core of M1 and S2,
the C1 shelter, rugs and fire, B1.5 and W1.5. Review round 2 (next section) fixed the wall
foot, the apron, the noon camp rock and started P1. D1 is not started (see "Not done").

## Review round 2

### Formation foot and apron (review blocker)

- Cause (found with a node probe of the LOD 0 mesh along the camera line of `v2p-face-touch`,
  butte at (-1272, -3830), north side): the slope-forming pedestal (`profileScale`, up to
  1.4 x the plan at the foot) ran out over the talus apron with a gentler, convex slope. Its
  surface stood 2-8 m above the apron from the wall to past `rOut`, so the apron, its fans,
  gullies and the fallen blocks were buried inside rock (what showed was the pedestal,
  sanded by the up-facing-sand rule: the "bare cone"). Its toe ended 2-5 m above the ground
  at r 245-265, outside the 244 m collider: the face-touch camera stood inside the rock,
  looked through its back faces and saw the overhang as a floating slab with the
  heightfield's canyon wall beyond it.
- Fix (`formationShape.js` `apronCap`, `scatter.js` passes `apronY` = `skirtSurfaceY`):
  outside the wall foot (`rWall` at the angle, ramped over 2.5 m) the field is capped 0.7 m
  under the apron surface (per-column cache, slots `C_APR`, `C_RWALL`). The wall now meets
  the apron; the apron with its fans, gullies and blocks is what you see.
  Test `tests/v2-props-apron.test.js`: on a wrap and a free butte, under 1% of wall vertices
  beyond `rWall + 4` stand over 0.3 m above the apron (cells are 1.3-5.5 m).
- Crease normals (`splitCreases`, after `cleanFormationNet`): a triangle more than 35 degrees
  from a corner's normal gets its own copy of that corner (copies on one side of a fold are
  shared, area-weighted). Block edges and tier shoulders no longer round over a whole cell.
  Vertices +10-20% (butte wrap 27.0k -> 32.4k), triangles -1..-8% (the cap drops buried
  faces); LOD 0 build 640 -> 716 ms (wrap), 204-241 -> 221-280 ms (free), sliced.
  `tests/look-props-formations.test.js` welds by position before counting open edges.
- Apron shader (`rockMaterial.js`, key `sandwake-rock-7`): graded clasts: stones on 0.75 m
  cells (the noise's cellular channel at 6 m, domain-warped) with a 0.3 m dome relief from
  two more taps inside about 25 m, pebbles on 0.21 m cells faded before they alias, dark
  fines and occlusion in the gaps, sand only between the bigger stones in patches; the
  bank-sand rule does not apply to an apron (it lay within 2 m of the heightfield and was
  sand everywhere); rubble 30% more saturated and darker; apron sandiness 1.4 -> 0.85.
  The cell pattern's contrast falls to 30% with distance (it read as a printed mottle).
- Captures (all wait for LOD 0 now): `v2p-face-touch` (wall meets the apron, no see-through),
  `v2p-butte-face`, `v2p-mesa-near-low`, `v2p-talus` (new; `lookp-talus` threw when the
  formation was not planned yet), `v2p-mesa-far-noon`.
- Still: the pale lower tier keeps its rounded slab plan (block columns read on its face
  now, but its outline is the enclosure outline); far mesas keep a pale skirt band (it is
  the palette's pale unit); apron in full shadow is a cool grey (sky light only).

### Black triangles and floating slabs (review major): v2-terrain

- The round-1 "terrain-only" views were wrong: `updateForms` sets every landmark's
  `visible` each frame, so hiding by `visible` did nothing (the round-1 capture of
  `v2p-pave-edge-terrain` still had the landmarks). Both terrain views now hide `pavement-*`
  and `landmark-*` meshes by moving them to layer 31.
- `v2p-butte-face-terrain` (new, the `lookp-butte-face` pose with LOD 0 waited for, landmark
  and pavement hidden): the bare heightfield butte under the wrap carries the black jagged
  triangles on every hard bed. With the wrap shown they are inside it; they showed in
  `lookp-butte-face` only because that view posed before the formation existed (camera in
  the heightfield canyon) and in `v2p-face-touch` through the pedestal's back faces (fixed
  above). Owner: v2-terrain (terrain shader / heightfield cliffs), view `v2p-butte-face-terrain`.
- `lookp-butte-face` and `lookp-talus` (`tools/views/look-props.json`, an earlier track's
  views, not a v2 track's) now wait for the formation's LOD 0 like the v2p views.

### Striped slab and red pan patches (review major): v2-terrain, re-proved

- `v2p-pave-edge-terrain` re-captured with the layer hide (landmarks really gone from the
  horizon): the striped slab and the red patches stay. Owner v2-terrain. Integrator:
  re-capture `v2p-pave-edge` after v2/terrain is merged; if a straight boundary over 3 m
  remains, the cause is `scatter.js` `buildPavementTile` (LOD 1/2 on slopes) and it comes
  back here.

### Camp rock at noon (review major)

- Cause: the plate value (+-20%) and the varnish were applied before the dust coat
  (12-54% sand colour) and the far-pavement blend, which flattened them; the master joint's
  "tan ribbon" was the crack interior with the dust coat in it (0.12 base everywhere) lit
  at 0.57-0.87 when looking down into a 4.5 cm crack.
- Fix (`rockMaterial.js` RK_PAVE, `pavementLook.js`): plate value +-26%, a second varnish
  pass (x0.8) and stride-scale stains (+-17%) after the dust coat (faded at 60-150 m and on
  drift sand); dust base 0.12 -> 0.07 and none inside an open crack; master joint interiors
  40% darker; joint sand only in pockets (pocket floor 0.2 -> 0); pale chipped lips (x1.4)
  on about 60% of every crack in 0.6 m pieces.
- `lookp-rock-noon`, linear luminance of 40 px blocks, p95 / p5: floor region (x 300-1500,
  y 450-900) 1.58 before (with the old joint) -> 1.87; frame floor (y 300-900) 1.84 -> 2.26.
- Not built: parallax, the third joint set, a baked grain colour channel. `v2p-low-camp`: the
  plates and stains now give Low mid-scale contrast; the softness a few metres out is Low's
  render scale (no texture is skipped on Low), not fixed here.

### Perf, review round 2

`npm run perf -- --presets low --scenes camp,dunes --no-attrib --seconds 5 --warmup 4
--wait-idle 10 --repeat 3`, base = clean export of 720669f via `--root`, then the branch.
2-4 other headless browsers held the GPU through both runs (the 10 min wait timed out), so
every row is busy and only "best" is worth reading:

| preset | scene | base frame / best / cpu / gpu ms | branch frame / best / cpu / gpu ms |
|---|---|---|---|
| low | camp | 24.5 / 19.7 / 23.4 / 17.6 * | 28.3 / 18.1 / 27.6 / 17.4 * (4 others on the GPU) |
| low | dunes | 18.6 / 18.3 / 18.1 / - * | 20.9 / 18.3 / 20.3 / - * |

`--cpu` on Low camp, busy (medians): dressing 5.7 / 5.8, scatter 1.7 / 3.1, player 1.7 /
2.4 ms; but "post" (the frame's wait on the GPU) was 5.2 / 35.3 ms, so the branch run met
far more load. Calls 217 / 219, triangles 1,059k / 1,061k. Reading: GPU time is level;
the CPU numbers are not comparable on this machine today. What the branch adds on the CPU
is build work: scatter's update is a 1.5 ms job slice on Low plus the overshoot of the step
in progress, and this round made formation steps longer (apron cap per column, crease
split). Fixed in this round: the crease split is sliced (`splitCreasesSliced`) and the cap
skips the apron for columns buried under the terrain and reuses the column's terrain
sample. Node, LOD 0-2 of the butte wrap, interleaved with base on the same load: p90 step
0.87 / 1.02 ms, longest steps 29 / 25 ms (base has the same long unsliced steps:
`cleanFormationNet`, `fieldVertexAO`). `relaxShelterCloth` runs once in `buildCampLook`,
never per frame. Re-measure on an idle machine before release.

### Minors

- Jars (`props/camp.js`): slip band over a third of the height (0.42-0.76) at 82% with pale
  lines at both edges; the jar 2.5 m from the fire has a smoked base.
- P1 started (`dressing.js` oasis plan): clumps of 1-9 round a dominant palm (20% lone),
  a third of the rest young palms at half height leaning 6-20 degrees, each palm its own
  height-to-crown stretch (0.8-1.25, non-uniform instance scale). Palm count stays 40-70.
- Tests under load: `npx vitest run --maxWorkers=3` passes (58 files, 563 tests). The
  default run still times out at 5 s under load in other tracks' heavy tests (seen this round:
  `tests/worm-visual-fx.test.js` "landing burst", passes alone). For the integrator (shared
  `vite.config.js`, not edited here): `test.testTimeout: 30000`, `test.maxWorkers: 3`.

## Review round 1 (fixes on top of the first round)

### G0 cost (review major: heightAt 10-15 x dearer on rock)

- Cause: `walkableGroundAt` looped every formation shape (sqrt, atan2, angLerp each within
  1 km) on every call, a cold LOD 0 pavement vertex cost five terrain samples plus the
  landmark exclusion loop, and the 4,096-entry vertex cache thrashed under ~1,700 scattered
  calls a frame.
- Fix (`scatter.js`, `rockLook/standHeight.js`):
  - shapes on a 256 m bucket grid (`shapeGridAdd` / `shapesAt`, filled when a shape finishes),
    a squared reject against each shape's largest apron radius before any sqrt or atan2;
    `underLandmark` uses the same grid;
  - a vertex's slope neighbours are lattice points read from a cached lattice height
    (`latticeH`, 32,768 entries, f64: tile and query get the same value); vertex cache
    16,384 entries;
  - `ctx.world.heightAt` is exact (the LOD 0 mesh) within 40 m of the camera, where LOD 0 is
    drawn (player, camera, footprints, rider), and beyond it the one-sample mean surface
    the LOD 1 and 2 rings draw (`pavementMeanAt`, within 0.25 m of LOD 0, tested).
    `scatter.groundAt` stays exact everywhere (player, camera, debug, beacon court builds).
- Test `tests/v2-props-stand-cost.test.js`: 20,000 queries scattered over 300 m around a
  formation's apron (camera on the apron) average under 3 x the bare heightAt (measured 1.6 x:
  5.35 us against 3.38 us, busy machine); the far mean surface is within 0.25 m of LOD 0.

### M1 formation form (review blocker; was not started)

`rockLook/formationShape.js` `formationFieldLook`:
- Block columns between two crossing vertical joint sets: set 0 is the formation's first
  joint family, set 1 crosses it at 80-100 degrees. (The shape's own second family is
  within 30 degrees of the first, because its normal is built as `j1` while set 0's is
  `j0 + 90`: the two sets were nearly parallel, which is why buttes never showed blocks.)
- Each block column retreats 0.6 to 8 m (towers and buttes; spires 1.6, fins 2.2) per cliff
  unit (units numbered from the hardness filtered at 1.5 m, the same at every LOD), applied
  in cliff units fully and half in slope units; the sinuous buttresses and fluting give way
  to it. The step between blocks and between units is a ramp one cell wide: a jump in the
  field gave surface nets torn faces and black normals.
- Wrap tiers (the lower units of heightfield buttes): each block stands out by its own
  amount (0.8-3.5 m, always outward), shoulders 0.6-1.5 m (were 2.4-3.9 m: the wax look),
  and the first tier is battered too (it stood over its foot as a thin sheet).
- Each block column has its own top, 0.4 to 2.4 m down (a stepped, notched rim).
- Slots: about 35% of joint lines open (was 72%); a slot the mesh cannot hold is widened to
  1.5 cells and made shallower, not dropped (LOD 1 and 2 keep the notches).
- Not built: planar block faces (faces follow the plan curve; at 100+ m radius the sagitta of
  a 20 m block is under 0.5 m), crease-normal splitting, detached slabs and pillars, spall
  scars, regional dip, folds and faults (6.4), cap knobs beyond the existing remnants.

`scatter.js` aprons (6.3):
- `apronBump` is debris fans (5-30 per formation, apex at the wall, 15-60 m wide at the toe,
  2-6.5 m x min(1.5, H/150) high) with gullies (up to 1.8 m x the same) between them;
  `skirtSurfaceY` is still the single source for the mesh, blocks and walking.
- Three in four collider blocks (`placeTalus`) and seven in ten small stones
  (`placeTalusExtra`) lie on a fan.
- The wall's `keep` test allows for the deepest gully (a gully opened holes in the wall).

### S2 formation and boulder surface (review blocker; was not started)

`rockMaterial.js` (program key `sandwake-rock-6`):
- Apron: no per-bed tone, varnish or bleached rims (`rkHd` neutral when `aRock.w < 0`);
  sand lies in patches between clasts (rubble shows through).
- The 0.9 m micro tile on cliff, boulder and apron surfaces inside 12 m, dominant axis only
  (one fetch, branch skipped beyond 12 m, gradients taken outside the branch), v axis the
  bent beds: grain, pits and partings at touching distance.
- Beds wander +-0.4 m over 20-120 m (shader only; the geometry's ledges still follow
  `strataY`, so a colour band can sit up to 0.4 m off its ledge).
- Varnish darker and glossier (x0.3 brown-black, roughness 0.58); the lowest 2 m
  sand-blasted (paler, no varnish); sand on up-facing rock above about 40 degrees; a dust
  coat from the ground line to 0.8 m and a 0.3 m contact occlusion band.
- Not built: meso re-bake, biplanar/triplanar per tier, varnish driven by real ledges
  (needs 6.2 per-vertex overhang height), sand wedge geometry, boulder contact blobs,
  shadow-side bounce fill, `v2p-boulder` view.

### C1 First Camp (review major)

`props/camp.js`:
- Ridge shelter (`relaxShelterCloth`, pure, exported, tested): two forked poles carry a
  ridge rope; one cloth 4.1 x 3.6 m hangs over it to 0.5 m on the windward side and out as
  an awning on two 1.5 m poles on the lee side. Verlet relaxation at build (48 x 36,
  Low 22 x 16; 80 steps x 5 passes; ties pinned inside the rest size so the cloth hangs in
  scallops; the ridge rests on the sagging rope): ridge sag 0.1-0.3 m, hem scallops between
  ties, sway weight from the distance to the nearest tie, fold weight from compression.
  Six guy ropes to cairns with wooden toggles (the middle windward one hangs slack).
- Two flat-woven rugs (2.4 x 1.4 m under the awning, 1.6 x 0.9 m by the fire; Low has one):
  procedural texture of plain bands in four dyes and a row of small stepped lozenges,
  faded and worn to the warp down the middle; laid on the drawn rock with wrinkles, curled
  edges, one corner folded over, fringes of warp ends. Replaces the woven mat.
- Fire: ring stones sooted (tint #4c4038), a soot and ash stain 2.4 m downwind, a sooted
  cooking pot on three blackened stones, a pile of grey dead wood 2 m away.
- Jars: a dark red-brown slip band with a pale line above it (readable at 6 m).
- Not built: tracks (prints in drift patches), smoke wisp, fabric wear beyond the three
  patches (bleach, stains, frayed hem, whip-stitched tears), damp patch under the water jar,
  cord net, broken jar with sherds, rope sag per length, stick-in-joint anchors.

### S1 noon rock and master joints (review major)

- Plates differ by +-20% in value (was +-12%); plate varnish to x0.5; pale fresh breaks in
  patches; ALU grain colour (+-8% at 3.5 mm) and lamination lines along the beds, faded
  before they alias (no new fetch).
- F3 master joints: the shoulder of a joint narrows and widens along it (40-130%; JS
  `paveOffset`, so stand height and mesh change together, tests pass), and the dust in its
  hollow lies in 1.3 m pockets along it.
- Not built: parallax (4.4) on any tier, the third joint set, chipped lips on 60%, a baked
  grain colour channel (ALU hash instead), gating the 0.83 m second sample to Medium+.

### B1.5 (review major)

- A pavement cell is not emitted where the bare heightfield slope is over 0.7 (LOD 0 from
  the cached lattice heights, the same values `paveMeshY` reads; LOD 1/2 from their own
  vertices). The stand tests (2 cm match, border tuck) pass. Not built: the wrap-radius
  extension of `underLandmark` and the bench-keeping far LOD on 0.3-0.7 slopes.
- On a slope-cut border on bare rock the pavement ends with its skirt (no sand tuck); the
  player meets a step of about 0.1-0.3 m there, only on ground steeper than 35 degrees.
- Proof of owner: view `v2p-pave-edge-terrain` (in `tools/views/v2-props.json`) hides every
  `pavement-*` and `landmark-*` mesh; the striped sheet on the low butte at the right and
  the red patches on the pans stay, so the terrain draws them. For v2-terrain.

### W1.5 shore (review minor)

- `dressing.js` `buildShore`: the damp band is drawn in three zones (saturated and glossy at
  the water, damp, drying in mottled patches); the outer edge is broken by 0.25-3 m noise,
  every edge fades to 0, also at the waterline (`sandwake-shore-2`).
- `props/oasisLook.js` `owBed`: ripple direction and wavelength warped at low frequency and
  faded from 0.15 to 0.8 m depth (no woven grid with the surface ripples).
- Not built: far-shore noise edge, reeds and litter, P1 palms (`v2p-oasis-low` clumps).

### Views

- `v2p-mesa-near-low` and `v2p-face-touch` wait for the formation's collider before posing
  (posed from the 160 m fallback when the shape was late, which put the camera inside a
  canyon of the heightfield). `lookp-butte-face` (look-props, not mine) still poses early
  on a busy machine.
- New `v2p-pave-edge-terrain` (above).

### Perf, review round 1 (`--presets low,medium,high --scenes camp,dunes --no-attrib --seconds 5 --warmup 4 --wait-idle 10 --repeat 3`; base = clean export of 720669f via `--root`)

Another 3-5 headless browsers held the GPU through every run (the 10 min idle wait timed
out each time), so almost every row is busy (*). Only one row was clean: branch Low camp.

| preset | scene | base frame / best / cpu / gpu ms | branch frame / best / cpu / gpu ms |
|---|---|---|---|
| low | camp | 22.8 / 21.3 / 21.9 / 18.0 * | 17.3 / 10.7 / 16.7 / 17.1 (clean) |
| low | dunes | 28.0 / 26.5 / 27.3 / - * | 16.8 / 15.3 / 16.4 / - * |
| medium | camp | 58.1 / 41.1 / 54.0 / 48.3 * | 40.4 / 20.1 / 39.8 / 38.0 * |
| medium | dunes | 49.4 / 46.2 / 48.2 / - * | 37.2 / 33.3 / 36.0 / 34.3 * |
| high | camp | 89.9 / 58.1 / 87.7 / 111.7 * | 71.6 / 43.0 / 70.7 / 63.6 * |
| high | dunes | 149.8 / 42.4 / 150.6 / 134.4 * | 96.1 / 28.2 / 95.4 / 84.8 * |

Per-system CPU on Low (`--cpu`, medians, busy): camp scatter 1.8 (base) / 2.5 (branch) ms,
dressing 5.6 / 5.4, player 2.2 / 2.4; ride scatter 1.8 / 2.1, worm 5.7 / 5.9 (the review
measured the branch's worm-side heightAt at 1.6x base before the fix; now about equal).
Reading: no Low regression shows in frame time (the branch row is the only clean one and
is faster than the busy base row, which proves nothing either way); scatter's update on
Low camp reads up to 0.7 ms higher in one busy pair and must be re-measured on an idle
machine before release. Formation build (Node, LOD 0 incl. shape, 6 formations, noisy):
branch 0.8-1.1 s, base 0.6-0.9 s per formation; ceiling 1.5 s; sliced, no frame cost.

### For other tracks (this round)

- v2-callride: `wormSim.js` and `wormFx.js` should read `ctx.world.terrainHeightAt` (a 38 m
  worm does not need 2 cm rock accuracy). `ctx.world.heightAt` beyond 40 m of the camera is
  now already the one-sample mean, so the cost is close to the bare field either way.
- v2-terrain: (1) the striped sheet and red pan patches in `v2p-pave-edge` are the terrain's
  (`v2p-pave-edge-terrain`); (2) the heightfield canyon walls near (-1272, -3700) show black
  jagged triangles at every hard bed (capture `v2p-face-touch` when the pose is late, or any
  view of those walls; they stay with every landmark and pavement mesh hidden, and with
  this branch's rock shader reverted); (3) the wrap's lowest tier still overhangs the
  heightfield cliff at the butte (-1272, -3830): its foot (rel <= 0.2) is the bare level-1
  outline, so the terrain cliff shows under it.
- Owner of `tests/worm-visual-fx.test.js`: "gives a landing burst its full puff count with a
  busy steady pool" times out at 5 s whenever the suite runs beside other work (passes alone
  in under 5 s); a 30 s timeout on that test, as this branch did for its own heavy tests.
  `tests/heightfield.test.js` "has no true height steps" and the camera "stays outside the
  body" test timed out the same way once each here.

## What was built (first round)

### G0. Standing height equals the drawn rock (done)

- New `src/world/rockLook/standHeight.js` (pure): `paveMeshY(x, z)` interpolates the LOD 0
  pavement triangles (same "flatter diagonal" split, same any-corner-exposed emit rule), over a
  direct-mapped 4096-entry vertex cache (Int32 keys, Float64 values so a hit returns exactly
  what a miss returns: chunk generation stays order-independent).
- `scatter.js`: `paveVertex(ix, iz, exclude, out)` is the one LOD 0 vertex function;
  `buildPavementTile` uses it for every LOD 0 vertex (height and exposure), and standHeight
  registers it, so mesh and query cannot drift. `pavementTopAt` now returns
  `max(heightfield, paveMeshY)` (early out on sand deeper than 1 m of exposure).
- `createScatterSystem` keeps the bare heightfield on its own `world` (an `Object.create`
  of `ctx.world`, so wind, farShadow etc. stay live) and installs
  `ctx.world.heightAt = standAt` (pavement + talus aprons via `walkableGroundAt`), with
  `ctx.world.terrainHeightAt` the bare field. `scatter.groundAt === standAt`. Dispose restores.
  The landmark exclusion (`underLandmark`) is registered with `setStandExclude`; the cache is
  cleared when a formation shape finishes.
- 3.3: `PAVE.STEP` 0.36 -> 0.22; inside 14 m of First Camp 0.08 (smoothstep 14..22 m).
- The 4.2 riser snapping was not built; the fallback (smaller steps) is what ships.
- Talus aprons still answer from the analytic `skirtSurfaceY`, not from the apron mesh rows
  (`apronMeshY` not built). Not measured against the apron mesh.

Proof:
- `tests/v2-props-stand.test.js`: vertical rays through the built LOD 0 tile triangles at
  5000 random points per site (First Camp 4 tiles; pan pavement edge tiles (0,-67), (1,-67),
  (4,-67) near x 0..240, z -3216; Narrows terrace tile (11,78)): `|standAt - hit| <= 2 cm`
  wherever a triangle is hit above the terrain, `standAt == heightfield` where none is.
  Points within 1.2 mm of a cell edge are skipped (tile positions are float32). Speed: best of
  three, relative to `heightAt` in the same run (absolute times were meaningless while three
  other tracks ran browsers): sand under 1.4 x heightAt + 0.4 us, rock under 2.6 x + 0.8 us.
- Walk test (debug API, three lines across the shelf at z -5, 2, 6, x -12..12 in 0.1 m steps,
  3 player updates per step): 720 grounded samples, `player.y - ctx.world.heightAt` min 0.0000,
  max 0.0000.
- Captures `v2p-shelf-feet`, `v2p-shelf-feet-noon`, `v2p-shelf-play`: before, the Caller stood
  shin-deep in the shelf; after, both boots stand on the rock with the contact shadow at the
  soles and the cloak hem clear.

### S1. Pavement joints, micro surface (mostly done)

- `rockLook/pavementLook.js` `PAVE_JOINT` / `PAVE_POST`: the joint gets a side and an
  along-joint coordinate that agree on both walls (`rkJg` flips across the joint, so its sign
  against a fixed vector names the side). Width varies along the crack (15-100% over
  0.5-1.3 m); 35-45% of ordinary joints closed to a 1.2 mm hairline; piecewise-straight wander
  of +-2.2 cm with kinks every 0.23 m plus en-echelon steps of up to +-2.2 cm every 2.7 m;
  the crack interior is the wall colour x (0.27 + 0.3 floor visibility + 0.3 lit wall top)
  instead of 0.1 (never black); AO inside reduced (0.6 -> 0.3); sand in the joints keeps the
  sand colour (only a shade line at its edges). The sand-pocket segmentation uses the same
  consistent along coordinate (it used the plate id, different on the two walls).
- `rockLook/microBake.js`: the wandering Voronoi hairlines are replaced by straight fractures
  5-40 cm long in two sets (bedding direction +-15 degrees), with en-echelon partners, in
  patches; the exfoliation steps follow the bedding (integer slope, the tile still wraps)
  instead of the contours of the lumps (they drew curly doodles at low sun); tafoni pits are
  denser inside their cluster mask, with a cubic (many small, few large) size law.
- `rockMaterial.js` (`RK_PAVE`): plate-top varnish patina (25-40% darker, purple-brown,
  roughness to 0.62) over about half of each plate in patches, worn back on convex edges, and
  dust in concavities. ALU only. Program cache key `sandwake-rock-5`.
- Not built: the third (cross-fracture) joint set; chipped lips of 1-4 cm on 60% (the existing
  lip is kept); sand fans spilling onto the leeward plate; the colour channel of grain
  (the bake has no colour channel); the second 0.9 m micro sample is the existing 0.83 m one;
  parallax (4.4) on any tier; the camp foot-traffic path mask.

### B1. Pavement into sand (partly done)

- `aRockAO.z` on pavement now carries `10 + clamp(rock - sandTop, -1, 2)` (it was a constant
  10; the shader's `rkHAbove` still sees 9 or more, so nothing else changes). The fragment
  covers the rock with sand where `e + 0.5 n1 + 0.1 n2 < 0.12..0.2` (n1 from the existing
  3.7 m and 23 m noise fetches, n2 from the micro height), a darker rim where sand meets rock,
  no joints under the sand. No new fetch.
- Plate tops take 12-54% dust (concavity, and distance to 150 m).
- Flat-lying plates (`rkN0.y` 0.72..0.88) read the strata coordinate compressed 3x and
  wandered by a broad ALU noise: no ruled stripes on slabs; risers and steep faces keep bands.
- Finding: the striped sheet on the low butte at the right of `v2p-pave-edge`, and the red
  rectangles on the pans, are not pavement and not landmarks (captured with `pavement-*` and
  `landmark-*` hidden: unchanged). They are drawn by the terrain shader: v2-terrain's.
- B1.6: `tests/v2-props-stand.test.js` checks that every border vertex of the emitted LOD 0
  pavement on the pan tiles has exposure <= 0 (it is under the sand).
- Not built: B1.2 lee drifts, B1.5 slope/wrap emit rule.

### W1. Oasis water and shore (mostly done)

- `dressing.js` `WATER_FRAG`: Fresnel from the rippled normal capped at 0.72; ripple fade
  floor 0.35 -> 0.55; reflection 3 vertical taps (spread grows with slope) instead of 5 box
  taps; body colour by view-path length (`props/oasisLook.js` `owBody`/`owBed`): bed sand
  ripples, sparse stones, a silt patch, absorbed per channel (0.45, 0.09, 0.06)/m along the sun
  and view paths, grey-green in-scatter; refraction of the depth lookup by the ripple normal on
  Medium and up (`uHQ` uniform, updated on quality change; one extra fetch); alpha 0 at 1 cm to
  1 at 12 cm by depth with a 0.4 m noise; the white scum band is gone, replaced by a 1-2 cm
  meniscus bright only toward the sun; sun glitter weighted by the ruffle mask.
- Not built: W1.3 far-shore noise edge, W1.5 three-zone wet sand in `buildShore`, W1.6 reeds,
  litter and calm-patch rings. `owScum` was removed from `oasisLook.js` (nothing else used it).

### C1. First Camp (partly done)

- `props/camp.js`: stakes in bare rock replaced by anchor cairns (5-9 angular stones on a ring
  of base stones, rope wound twice round the foot; ropes now end at the cairn foot);
  the single centred rectangular patch replaced by three skewed, uneven patches at wear points
  in their own tones and weave direction with uneven stitches (cache key
  `sandwake-camp-cloth-look-2`); vessels get a slip band, throwing ridges, pale rim chips,
  shoulder dust and a 1-3 degree lean; the bedroll is a mid-brown used blanket with rolled
  layers as rings on its ends (it was a near-white capsule; note camp vertex colours are
  linear: 0.5 linear is a pale 0.73 sRGB).
- Not built: the relaxed ridge-shelter cloth (C1.1), rugs, tracks, smoke, fire ring rework,
  stick-in-joint anchors.

## Files touched

- `src/world/rockLook/standHeight.js` (new), `src/world/scatter.js`, `src/world/rockMaterial.js`,
  `src/world/rockLook/pavementLook.js`, `src/world/rockLook/microBake.js`,
  `src/world/dressing.js`, `src/world/props/oasisLook.js`, `src/world/props/camp.js`.
- Review round 1 adds: `src/world/rockLook/formationShape.js`, `src/world/rockLook/talus.js`,
  `tools/views/v2-props.json`; tests `tests/v2-props-stand-cost.test.js` and
  `tests/v2-props-camp.test.js` (new).
- Tests: `tests/v2-props-stand.test.js` (new); `tests/rocks-landmarks.test.js` and
  `tests/dressing-review.test.js` got a 30 s timeout on one heavy test each (they pass alone in
  3-9 s and timed out at the default 5 s while other tracks ran browsers).

## Hooks in other tracks' files

None in a v2 track's files. Outside the owned list (earlier tracks' files, no v2 owner):
`tools/views/look-props.json` (review 2: `lookp-butte-face` and `lookp-talus` wait for the
formation's LOD 0; two lines), `tests/look-props-formations.test.js` (review 2: welds
vertices by position before the closed-mesh counts; `weld` helper and two call sites),
and the round-1 timeout lines in `tests/rocks-landmarks.test.js`, `tests/dressing-review.test.js`.

## Effects on other tracks (read before merging)

- (Review round 1: beyond 40 m of the camera `ctx.world.heightAt` returns the one-sample mean
  pavement surface; `scatter.groundAt` is exact everywhere. See "Review round 1".)
- `ctx.world.heightAt` is now the drawn ground (pavement and talus aprons), installed by the
  scatter system at creation (it runs before beacons, dressing, ambient, worm, ride, player,
  camera, footprints, map). The bare heightfield is `ctx.world.terrainHeightAt`. Anything that
  wants the field itself (worker meshes, map survey, flow) imports `heightfield.js` directly
  and is unaffected. Over rock the value is up to about 0.4 m higher than before; on sand it
  is identical.
- v2-motion: `riderMesh.js` `groundY()` now plants the feet on the drawn rock with no change
  there. `player.js` `groundAt()` subtracts `SAND_SINK` when `surfaceAt` says sand; in the
  narrow band at a pavement edge where the pavement surface is above the field and
  `surfaceAt` already says sand, the feet now sink by `SAND_SINK` into the edge (before, the
  early `top > g + 0.05` return skipped the sink). The shader covers that band with drift sand.
  If v2-motion wants it exact: skip the sink when `ctx.world.terrainHeightAt(x, z) <
  ctx.world.heightAt(x, z) - 0.02`.
- v2-callride: `wormFx.js` `sandAt` and `devPose.js` read `ctx.world.heightAt`; over rock they
  now see the pavement top. worm-sim tests pass. A dismount onto rock lands on the drawn
  surface.
- v2-terrain: the striped sheet / red rectangles in `v2p-pave-edge` are terrain-shader rock.
  `strataY` and `jointAt` are unchanged (the joint changes are shader-only around `rkJointG`),
  so the terrain's rock bands do not move.

## Measurements

Texture fetches in the pavement fragment: unchanged by S1 and B1 (all ALU). Water: 5 -> 3
reflection taps on every tier, +1 depth fetch on Medium and up (net -2 on Low, -1 above).

Perf (`npm run perf -- --presets low,medium,high --scenes camp,dunes --no-attrib --seconds 5
--warmup 4 --wait-idle 10 --repeat 2`, Intel UHD, 1920 x 1080, uncapped). "Before" is a clean
export of 2d00523 measured with `--root`. Every row was marked *busy*: three other tracks
ran headless browsers and builds on the same GPU and CPU for the whole session, so only
"best second" is worth reading and even that is noisy.

| preset | scene | before best ms | after best ms | before GPU ms | after GPU ms | calls before/after | tris k before/after |
|---|---|---|---|---|---|---|---|
| low | camp | 18.8 | 20.8 | 16.0 | 18.9 | 209 / 204 | 1006 / 1002 |
| low | dunes | 18.9 | 26.2 | - | - | 126 / 135 | 612 / 668 |
| medium | camp | 34.4 | 149.1 | 47.3 | - | 352 / 345 | 2396 / 2329 |
| medium | dunes | 18.2 | 26.8 | 32.1 | 124.7 | 180 / 152 | 1016 / 866 |
| high | camp | 39.5 | 89.5 | 77.1 | 138.3 | 380 / 354 | 3187 / 2751 |
| high | dunes | 22.9 | 35.7 | 60.0 | 141.2 | 182 / 139 | 1178 / 969 |

The after run met four other headless browsers; dunes (where nothing of this round draws)
slowed as much as camp, so those rows measure the machine, not the change. A second Low pair
run back to back (before, then after, same load): camp best 24.7 -> 23.4 ms, GPU 17.2 ->
17.4 ms; dunes best 18.6 -> 28.9 ms (dunes has no pavement, water or camp: load). Reading:
no measurable Low cost; the shader changes on Low are ALU only and the water lost two
fetches. Re-measure on an idle machine before release (`--wait-idle 10 --repeat 3`).
Faint circular arcs on the shelf showed in two captures taken before the far terrain had
loaded and were gone on re-capture; watch for them in play.
CPU: standAt on rock is a cached interpolation; on sand one sampleTerrain (the same as the
old heightAt), so the per-frame cost is the ~40 rock queries the spec estimated.

## Not done (in rank order)

- The rest of M1 (planar faces, crease normals, detached slabs, spall scars, 6.4 dip, folds and
  faults) and S2 (meso re-bake, per-tier projection, ledge-driven varnish, sand wedges,
  boulder blobs, bounce fill), listed under "Review round 1".
- The wrap foot under the butte at (-1272, -3830): the lowest tier still overhangs the
  heightfield cliff (see "For other tracks").
- The rest of S1 (third joint set, lips, lee fans, parallax), B1 (lee drifts, wrap emit rule),
  W1 (far-shore edge, reeds and litter), C1 (tracks, smoke, fabric wear, damp patch, cord net,
  broken jar), all of P1 (palms, reeds, ground cover, bones) and D1 (thinning and fading).
- `apronMeshY` (G0 on talus aprons answers from the analytic skirt, not the apron mesh).
- The `oasis-wide` capture timed out at the screenshot step in this session for the base
  commit as well as for this branch (GPU contention); water was judged on `water-close`,
  `shore-down` and `v2p-oasis-low`.
- Low and Medium: `v2p-low-camp` checked after S1 (cracks read, no artefacts);
  `v2p-shelf-play` and `water-close` re-captured at Medium after W1 and C1 (same reading; the
  refraction path is on). The
  `X3595` gradient-in-loop warning it logs is from the base commit (same count there).
