# V2 rocks, plants, camp and water: work order for track v2/props

Branch `v2/props` (base 720669f). This is the specification; no game code was written with it.
It replaces nothing in `docs/specs/scenery-realism.md` (section C2 still describes P1 to P8);
it says what is still fake after that pass, in what order to fix it, and how to prove each fix.
Earlier notes: `docs/notes/look-props.md` (what P1 to P8 built and left open),
`docs/notes/dressing.md`. `docs/notes/rocks.md` does not exist in this tree.

Owned files: `src/world/rockMaterial.js`, `src/world/rockLook/*`, `src/world/scatter.js`,
`src/world/dressing.js`, `src/world/regions.js`, `src/world/glassbloom.js`, `src/fx/ambient.js`,
`tools/views/v2-props.json`, tests for these, this spec, `docs/notes/v2-props.md`.
`src/world/props/*` (camp.js, oasisLook.js, groundCover.js, brinePool.js, contactShadows.js) was
created by the look-props pass and is only reached from the owned files; this spec treats it as
owned. If the integrator disagrees, the camp, water and ground-cover items move into
`scatter.js`, `dressing.js` and `ambient.js` unchanged in content.

Originality: every shape below is our own. No names, props or designs from any film, book or
game; the banned words of the brief appear nowhere; no audio files.

## 0. Evidence

Captured on this branch at High, 1600 x 900, Intel UHD (files in `shots/`, git-ignored):
`lookp-pans-noon`, `lookp-buttes-golden`, `lookp-butte-face`, `lookp-talus`, `lookp-rock-close`,
`lookp-rock-noon`, `lookp-camp`, `lookp-camp-close`, `oasis-wide`, `water-close`, `shore-down`,
`palm-trunk`, `lookp-floor-life`, and the new `v2p-shelf-feet`, `v2p-shelf-play`,
`v2p-pave-edge`, `v2p-face-touch`. Captured but not opened in this step: `lookp-camp-medium`,
`ribs-bone-close`, `lookp-oasis`, `v2p-shelf-feet-noon`, `v2p-shelf-edge`, `v2p-pave-edge-low`.
Defined but not captured (the coder runs them as part of the before set): `v2p-mesa-near-low`,
`v2p-mesa-far-noon`, `v2p-oasis-low`, `v2p-shore-low`, `v2p-low-camp`.

### 0.1 What looks fake, by capture

| # | Fault | Seen in | Cause in code |
|---|---|---|---|
| F1 | The Caller stands shin-deep in the rock of the camp shelf; boots and cloak hem are cut off by the ground | `v2p-shelf-feet`, `v2p-shelf-play` | `ctx.world.heightAt` is the heightfield; the drawn pavement (`buildPavementTile`) stands `PAVE.LIFT + DOME + STEP` above it. Measured over 4000 points within 30 m of First Camp: drawn minus `heightAt` is 0.17 m (5th pct), 0.32 m (median), 0.49 m (95th), 0.55 m (max). `player.js` lifts the body with `scatter.groundAt`, but `riderMesh.js` `groundY()` plants the feet with `ctx.world.heightAt`, as do `footprints.js` and the ground shadow lattice. `pavementTopAt` is itself up to 0.25 m (95th pct 6.5 cm) off the drawn mesh because it evaluates `paveOffset` at the point while the mesh interpolates 0.6 m vertices |
| F2 | Joints are thin black lines of constant width in straight segments: polygon outlines drawn on a sheet | `lookp-rock-close`, `lookp-rock-noon`, `lookp-camp`, `v2p-shelf-play` | `PAVE_JOINT` in `rockLook/pavementLook.js`: width 1.5 to 6 cm with no variation along a joint, interior near black, no breaks; the joint net is two straight sets |
| F3 | Plate steps are zigzag ribbons with a flat tan filling | `lookp-rock-close`, `lookp-rock-noon`, `lookp-camp-close` | a 0.36 m step (`PAVE.STEP`) crosses the 0.6 m lattice at an angle: the riser is a staircase of 0.6 m ramps; the sand-fill colour is painted on the ramp |
| F4 | Curly hairline squiggles and stamped oval pits all over the rock; at noon the surface is smooth orange clay | `lookp-rock-noon`, `lookp-rock-close` | `rockLook/microBake.js`: the "sparse broken hairline cracks" wander like doodles, pits are isolated same-size ovals; albedo has no grain-scale variation; roughness 0.78 to 0.95 is uniform at the scale of the picture |
| F5 | Rock face from 6 m is blurred and smooth; bands are ruler lines | `v2p-face-touch` | formations use `tRkDetail` at a scale meant for 30 m and up; nothing finer than about 2 cm per texel on vertical faces; `rkStrataY` warp is three sines of 1.2 m |
| F6 | Mesas are boxes: flat tops, one vertical wall, same height, same pale skirt band | `lookp-pans-noon`, `v2p-pave-edge`, `lookp-buttes-golden` | `formationFieldLook` carves steps, bays and alcoves into a superellipse plan, but nothing follows fractures: no vertical joints, no detached slabs, no notched skyline at distance (features fade with cell size at LOD 1 and 2) |
| F7 | The near butte looks like melted wax: rounded bulges, no sharp vertical edges, a chamfered pale block | `lookp-butte-face`, `v2p-face-touch` | relief is smooth noise; surface nets round every corner at a 1.2 m cell |
| F8 | The talus apron is a smooth cone painted with the strata bands; almost no blocks at the foot | `lookp-butte-face` | apron vertices carry `aRock.w = -1` (rubble shading) but the picture still shows bands across the cone: verify the rubble branch in `FRAG_MAIN`; `apronBump` is one low-frequency term; `placeTalusExtra` blocks are under 1.2 m and thin at High |
| F9 | Straight extruded wall segments with ruled bands, a hard pale lip, one flat black shadow | `lookp-talus` | the heightfield butte's lower tier under the wrap, drawn in rock material (noted as open in look-props.md); no bounce or sky fill in the shadow side of the rock shader |
| F10 | A striped rectangular sheet lies draped over a low butte; red rectangles sit on the pans | `lookp-pans-noon`, `v2p-pave-edge` | pavement emitted wherever `rock - sandTop > -0.3`, coloured by `rkStrataY` on a smooth slope, so every bed is a ruled stripe; the edge is the mesh edge with a 1 to 5 cm tuck; pavement albedo (red) meets sand albedo (cream) with no dust between |
| F11 | Shelter is one flat rectangular sheet with a centred rectangular patch; clean, no sag; stakes driven into bare rock | `lookp-camp`, `lookp-camp-close`, `v2p-shelf-play` | `props/camp.js`: the fold terms are 5 to 9 cm on a planar sheet; the patch is an axis-aligned quad; anchors are stakes |
| F12 | Jars are plain orange lathe shapes; the bedroll is a white capsule; the fire is a small flat ring; nothing says someone lives here | `lookp-camp-close`, `lookp-camp` | one flat vertex colour per prop, no soot, no dust, no wear; no rugs, no tracks |
| F13 | Water is a pale lilac mirror from every angle, with no depth colour | `water-close`, `oasis-wide` | `WATER_FRAG`: Fresnel reaches 1 at grazing angles and `uRipple * fade` is too small to break it; `owBody` contributes only through `(1 - T)(1 - F)`, a few percent of the pixel at a 10 degree view angle |
| F14 | A half-metre white surf band on a still pond; the damp sand band ends in a hard line | `shore-down`, `oasis-wide` | `owScum` in `props/oasisLook.js` is too wide and too bright; the shore band mesh from `buildShore` has a constant outer edge |
| F15 | Palms in a clump are the same tree; fronds are flat fern cards | `oasis-wide`, `palm-trunk`, `water-close` | `palmGeometry(variant)`: 3 variants, same frond count and droop; per-palm `scale` 0.85 to 1.15 only; leaflets lie in one plane |
| F16 | Ground life is a few dark dots and thin tufts | `lookp-floor-life` | `props/groundCover.js` densities; stones are 20-triangle pebbles in one dark tone; nothing in the Ribs |

### 0.2 Baseline cost (measured, `npm run perf`, Intel UHD, 1920 x 1080, uncapped)

`npm run perf -- --presets low,medium,high --scenes camp,dunes --no-attrib --seconds 5 --warmup 4`

| preset | scene | median ms | best second ms | draw calls | triangles (k) |
|---|---|---|---|---|---|
| low | camp | 16.9 | 10.5 | 224 | 1076 |
| low | dunes | 14.9 | 14.5 | 139 | 679 |
| medium | camp | 39.5 | 38.5 | 256 | 1706 |
| medium | dunes | 32.7 | 30.2 | 187 | 1057 |
| high | camp | 77.5 | 30.3 | 338 | 3023 |
| high | dunes | 62.7 | 40.2 | 181 | 1179 |

The last two columns are read from the tool's table by position (confirm the headers when
re-running). The medium and high rows were taken while other tracks' headless browsers used
the GPU (the tool marks them); only "best second" is usable there and High is not
trustworthy at all. The coder re-measures all six rows alone on the machine
(`--wait-idle 10 --repeat 3`) before the first change and writes them into
`docs/notes/v2-props.md`. Camp on Medium is already near 38 ms: this track has no frame time
to spend there (see 12).

CPU, measured in Node on this machine: `heightAt` 1.9 us per call, `pavementTopAt` 2.9 us,
the exact drawn-surface height without a cache 40 us.

## 1. Rules for every item

1. Low never gets slower: any shader addition is behind a define that Low does not set; any new
   mesh is skipped on Low or replaces triangles one for one. Check with
   `npm run perf -- --presets low --scenes camp,dunes` before and after each item; a rise of
   the best-second figure above 0.3 ms is a fail.
2. No per-frame allocation. Build work goes through the existing sliced job queues
   (`addJob` in `createScatterSystem`, `runJobs` in `createDressingSystem`, the 2 ms slice of
   `createGroundCover`).
3. Texture fetches in the rock fragment today: about 16 (detail x3, macro x3, noise x2,
   block x3, noise, sand, clast, streak x2; count them exactly before starting). Ceilings
   after this pass: Low 10, Medium 14, High and Ultra 18. Record the counts in the notes.
4. Every item ends with: the listed captures opened and judged, `npm test`, `npm run build`,
   one commit.
5. "Cost ceiling" in the tables below is a limit to verify, not a result: nothing here is
   built yet, so only the baseline in 0.2 is measured. The coder replaces each ceiling with
   the measured figure in the notes.

## 2. Ranked work list

| Rank | Item | Why this rank |
|---|---|---|
| 1 | G0 Standing height equals the drawn rock | a visible bug in the first ten seconds of play |
| 2 | S1 Pavement: joints, risers, micro surface | the ground under the feet at the start, on screen all the time at camp |
| 3 | B1 Pavement into sand; no draped sheets | the hard red rectangles are visible from 2 km |
| 4 | M1 Formation form: fractures, ledges, skyline, talus fans | every horizon in three regions |
| 5 | S2 Formation surface: three scales, varnish, sand on ledges, contact | what M1 looks like inside 100 m |
| 6 | C1 Camp | the first place the owner looks at |
| 7 | W1 Oasis water and shore | one location, but the worst single picture |
| 8 | P1 Palms, reeds, ground plants, bones | |
| 9 | D1 Density and fading | makes the rest hold together in motion |

## 3. G0. Standing height equals the drawn rock (do first)

Requirement: wherever the player can stand, `ctx.world.heightAt(x, z)` is within 2 cm of the
surface that is drawn there. Places the player can stand: sand and terrain rock (already
exact, the terrain mesh is the heightfield), rock pavement, talus aprons outside the collider
outline. Formation walls and tops are blocked by colliders and are out of scope.

### 3.1 One function builds and answers

New module `src/world/rockLook/standHeight.js` (pure, no three.js):

- `paveVertex(ix, iz, out)`: the height, and the horizontal snap offset from 4.2, of the LOD 0
  pavement vertex at lattice point `(ix * 0.6, iz * 0.6)`. It is the body of the `yy[o] = ...`
  line of `buildPavementTile` for `cell = PAVE_CELL[0]`: `sampleTerrain`, slope from central
  differences of the heightfield at +-0.6 m (not `normalAt`), `paveOffset`, the tuck with
  `paveTuckNoise`, `nearExclusion`. The LOD 0 lattice is global (48 m tiles, 80 cells), so
  `ix = Math.round(x / 0.6)` addresses the same vertex in every tile.
- `buildPavementTile` calls `paveVertex` for LOD 0 instead of its own arithmetic. That is the
  whole guarantee: the mesh and the query cannot drift apart because they are the same code.
- `paveMeshY(x, z)`: finds the cell, applies the same "flatter diagonal" split and the same
  emit rule as the tile (a cell with no exposed corner returns `-Infinity`), and interpolates
  the triangle. With 4.2 snapping, the cell is found by testing the two triangles of the
  floor cell and of its eight neighbours in xz (offsets are under 0.3 m, quads stay convex).
- Cache: direct-mapped, 4096 entries, `Int32Array` keys and `Float32Array` values (y, dx, dz),
  module-level, no allocation. A walk touches 4 to 9 vertices per query; expected cost on rock
  about 3 us against 40 us uncached.
- `apronMeshY(shape, x, z)`: the same idea for talus aprons. The apron mesh samples
  `skirtSurfaceY` at polar rows and columns (`buildFormationGeometry`, "Talus apron: polar
  rows"); the query interpolates the same LOD 0 rows and columns the same way, not the
  analytic function at the point.
- `standAt(x, z) = max(terrain h, paveMeshY, apronMeshY of shapes in range)`. On sand it is
  one `sampleTerrain` and an early return when `rock - sandTop <= -0.3`. Formation shapes are
  looked up through a 256 m bucket grid filled when a shape finishes, not by looping all of
  them.

### 3.2 Installing it

In `createScatterSystem`, before anything else reads `world`:

```js
const terrainHeightAt = ctx.world.heightAt;                    // the heightfield
const world = { heightAt: terrainHeightAt, normalAt: ctx.world.normalAt,
  surfaceAt: ctx.world.surfaceAt, regionAt: ctx.world.regionAt, rockDistance: ctx.world.rockDistance };
ctx.world.terrainHeightAt = terrainHeightAt;                   // for anyone who wants the bare field
ctx.world.heightAt = standAt;                                  // what everything else now gets
```

Scatter's own generators keep the bare field through the local `world` (pavement, aprons and
chunks are defined relative to the heightfield; feeding them `standAt` would recurse). Check
every other use of `world.` in `createScatterSystem` (for example `world.farShadow`) and read
those from `ctx.world`. `pavementTopAt` and `walkableGroundAt` stay exported and return
`paveMeshY` / `standAt`, so `player.js`, `camera.js`, `debug.js` and `props/camp.js` keep
working unchanged and `scatter.groundAt` equals `ctx.world.heightAt`. No file of another
track is edited.

Effect on other systems (from reading the callers; confirm each by test): `riderMesh.js`
`groundY`, the ground shadow lattice, `footprints.js`, `ambient.js`, `dressing.js`,
`glassbloom.js` and `beacons.js` read `ctx.world.heightAt` at call time and now get the drawn
surface, which is what each of them wants. `terrain.js`, the terrain workers, `map-survey.js`
and `flow.js` import `heightfield.js` directly and are unaffected. `ui/map.js` copies
`ctx.world.heightAt` once at construction (line 670): harmless either way (at most 0.55 m).
`wormSim.js` and `wormFx.js` would see rock ground up to 0.55 m higher where they read
`ctx.world.heightAt`; run the `worm-sim` tests and a summon at the camp.

### 3.3 Walkable relief

Exact collision makes a 0.36 m plate step a 31 degree ramp over one cell. Set `PAVE.STEP` to
0.22, and inside 14 m of `FIRST_CAMP` scale it to 0.08 so the shelter stands on a floor (a
smoothstep from 14 to 22 m; props then stop floating or sinking on stepped plates).

### 3.4 Proof

- New `tests/v2-props-stand.test.js`: builds the LOD 0 tiles around First Camp and three other
  rock sites (a pan pavement edge near x 100, z -2700; a sloping terrace; a talus apron of the
  butte near x -1272, z -3830) with `buildPavementTile` / `buildFormationGeometry`, casts a
  vertical ray through the returned triangles at 5000 random points per site, and asserts
  `|standAt - hit| <= 0.02` at every point where a triangle is hit and the hit is above the
  terrain; where no triangle is hit, `standAt` equals the heightfield. Also: 200 000 calls on
  sand average under 2.4 us and on rock under 4.5 us (assert with a 3x margin for slow CI).
- `tests/rocks-*.test.js` and `tests/look-props-formations.test.js` still pass.
- Captures `v2p-shelf-feet`, `v2p-shelf-feet-noon`, `v2p-shelf-play`: pass when both boot
  soles are visible on the rock, the contact shadow touches them, and the cloak hem is clear
  of the ground; fail if any part of a boot is below the surface or a gap of more than 2 cm
  shows under a sole.
- Walk test with the debug API: step the player across the shelf in 0.1 m steps and log
  `player.position.y - standAt`; never negative, never above 0.03 while grounded.

Tier: all. Cost ceiling: +0.02 ms CPU per frame (about 40 queries on rock).

Traps: `normalAt` stays the terrain normal (feet tilt to the terrain, not to a plate step; do
not fix that here). Tiles at LOD 1 (1.5 m cells) begin 48 m from the camera: nobody stands
there, but the dismount point (`ride.js` line 492) may land there for a frame before LOD 0
arrives; `standAt` always answers from the LOD 0 lattice, which is the surface that will be
drawn when the camera gets there. The pavement sink of 0.8 m beyond 120 m is in the vertex
shader and never under the player. Clear the cache in tests (`beforeEach`).

## 4. S1. Pavement: joints, risers, micro surface

Files: `rockLook/pavementLook.js`, `rockLook/microBake.js`, `rockMaterial.js` (`RK_PAVE` branch),
`scatter.js` (`buildPavementTile`, `paveOffset`), `rockLook/standHeight.js`.

### 4.1 Joints that are cracks, not outlines (`PAVE_JOINT`, `rkJointG`)

- Width varies along the joint: `w = w0 * (0.15 + 0.85 * n(s))` with `n` a 0.4 to 1.5 m noise of
  the along-joint coordinate; `w0` 0.4 to 2.5 cm ordinary, 3 to 9 cm master. 35 to 50% of the
  length of ordinary joints is closed to a hairline under 3 mm that only shows as a faint
  normal crease.
- Path: add a 2 to 6 cm lateral wander at 0.1 to 0.4 m wavelength (rock breaks along grains),
  and en-echelon offsets: every 1.5 to 4 m the line steps sideways 3 to 10 cm.
- Interior: never black. Colour is the wall colour times an occlusion term
  `0.25 + 0.75 * saturate(w / (2 * depth * tanView))`; the lit wall takes direct sun, the other
  wall takes sky only. Depth 8 to 25 cm as today.
- Lip: chipped edge 1 to 4 cm, present on 60% of the length, pale (fresh break) where chipped,
  varnished where not.
- Fill: wind-blown sand lies in 60% of open joints 1 to 3 cm below the lip, colour from
  `tRkSand` (the terrain's own sand colour at that place), with a fan of sand spilling 5 to 30 cm
  onto the leeward plate (`PREVAILING_WIND`).
- Third set: short cross-fractures inside large plates (0.5 to 2 m long, ending at a joint in a
  T), 1 to 3 per plate, so plates are not all four-sided.

### 4.2 Risers that follow the joint (`buildPavementTile` LOD 0)

Vertices within 0.3 m of a stepped joint (plate heights differ by more than 4 cm) are moved in
xz onto the joint line: the vertex on the high plate to the lip, its neighbour on the low
plate to 5 cm beyond it, so the riser is one clean near-vertical strip along the true joint
instead of a staircase across the lattice. The riser gets its own normal (horizontal, facing
the low plate) and `aRockAO` occlusion 0.6 at its foot. The offsets come from
`paveVertex(ix, iz, out)` so `standAt` sees the same surface (3.1). Remove the painted tan
fill from ramps: sand at a riser foot is the 4.1 fill only.

Fallback if snapping cannot be made to pass 3.4 in a day: keep the lattice, set `PAVE.STEP`
to 0.10 and draw the step lip in the shader from `rkJointG` (a bevel normal and a 2 cm shadow
line on the low side). Record which was shipped.

### 4.3 Micro surface (`microBake.js`, 1024 px, tile 2.6 m; add a second use at 0.9 m)

- Remove the wandering hairlines. Fractures in the bake are straight segments 5 to 40 cm long in
  two directions +-15 degrees, with en-echelon steps and T-ends; none turns more than 40
  degrees over its length.
- Pits become tafoni: clusters of 5 to 30 hollows with a size distribution (0.5 to 6 cm, many
  small), soft rims, deeper on the lee side, sand-coloured floors in the big ones; 30% of the
  tile has none.
- Grain: per-texel albedo variation of +-8% value and +-3% hue at 2 to 5 mm (pale grains,
  dark flecks 1 in 40 texels), written to the bake's colour channel; lamination lines 2 to 8 mm
  thick along the bedding at +-6% value.
- Plate-top patina: varnish (darker by 25 to 40%, roughness 0.55 to 0.7, slightly purple-brown)
  on 40 to 70% of each plate, worn back to pale fresh rock on convex edges (`aRockAO.y`
  curvature) and along foot-traffic lines at the camp (a 1.2 m wide path between shelter,
  fire and the way off the shelf, from a camp mask uniform).
- Dust: sand colour at 15 to 35% in concavities and pits (`aRockAO.x`), so noon rock is not one
  orange.
- Sample the bake twice on the top projection: 2.6 m tile (existing) and 0.9 m tile rotated 35
  degrees, the fine one faded out by 10 m. Low keeps the single sample.

### 4.4 Depth

- High and Ultra: parallax occlusion on the top projection within 12 m, faded to none by
  18 m: 8 linear steps plus one secant refinement, height = micro bake height (4 cm range)
  minus the analytic joint profile (depth clamp 6 cm), with a two-tap self-shadow toward the
  sun. Gate with `#ifdef RK_POM`; the loop must use `textureGrad` with derivatives taken
  outside the loop (the D3D warning X3595 already in the shots log is this mistake elsewhere).
- Medium: one offset-limited parallax step (no loop).
- Low: none.

| Tier | Change | Cost ceiling |
|---|---|---|
| Low | 4.1 arithmetic swap, 4.3 bake content (free at run time), no second sample, no parallax | 0 ms, fetches unchanged |
| Medium | + fine micro sample, 1-step parallax | +0.15 ms at camp, +1 fetch |
| High, Ultra | + POM inside 12 m | +0.5 ms at camp looking down, 0 beyond 18 m, +9 fetches inside 12 m only |

Views: `lookp-rock-close`, `lookp-rock-noon` (pass: no line of constant width longer than 1 m;
no joint interior darker than 25% of the plate; no squiggle; a visible value range of at
least 1.6:1 across the frame at noon; the riser is one continuous edge with no sawtooth),
`v2p-shelf-play` (pass: from 6 m the floor reads as broken slabs with sand in the cracks, not
a drawing), `lookp-camp-medium` and `v2p-low-camp` (same reading without parallax).
Sequence for parallax: 5 frames of `lookp-rock-close` with the eye moved 0.2 m sideways each;
cracks must show parallax and must not swim or crawl at the fade distance.

Traps: POM on a top projection breaks at plate edges and on risers (fade it with `rkFlat`);
the micro bake is drawn in four scissored strips at load, keep it at one bake; changing the
joint function changes `jointAt` in JS (`rockMaterial.js`) and GLSL together, and the rocks
tests compare them; bump `customProgramCacheKey` (`sandwake-rock-5`).

## 5. B1. Pavement into sand; no draped sheets

Files: `scatter.js` (`buildPavementTile`, `tileHasRock`), `rockMaterial.js` (`RK_PAVE`),
`rockLook/pavementLook.js`.

1. Carry the signed exposure `e = rock - sandTop` to the shader (use `aRockAO.z`, now a constant
   10 on pavement, or a new float attribute). In the fragment, sand covers the rock where
   `e + 0.25 * n1 + 0.1 * n2 < 0.18`, with `n1` a 3 to 9 m noise stretched 3:1 along
   `PREVAILING_WIND` and `n2` a 0.3 m noise: the edge becomes drift tongues, pockets and
   outliers. Sand pixels take `tRkSand` colour, the smooth vertex normal and roughness 0.95,
   and a 3 to 8 cm darker rim where sand lies against rock. On Medium and up the sand part also
   takes the ripple normal that the terrain uses if the terrain track exposes it; otherwise a
   flat normal (do not invent a second ripple pattern).
2. Drifts: in the lee of every step riser and boulder a sand wedge 0.3 to 2 m long, from the
   same mask (riser direction dot wind).
3. Dust: pavement plate tops get 20 to 45% sand colour by concavity and by distance (full
   strength beyond 150 m) so that at noon the mean luminance of pavement is within 20% of the
   sand beside it. Red stays in risers, fresh chips and steep faces.
4. No ruled stripes on a sheet: on `RK_PAVE` fragments with `rkFlat > 0.5` the strata lookup
   uses the plate's own bed (the strata coordinate at the plate centre from the `rkJointG` id,
   plus +-0.3 bed of noise), so a sloping slab is one or two colours with soft patches; beds
   show as stripes only on risers and steep faces.
5. No draping over buttes: a cell is not emitted when the heightfield slope at its centre is
   above 0.7 or when it lies inside the footprint of a formation wrap (`underLandmark`
   already knows aprons; extend it to the wrap radius). On slopes of 0.3 to 0.7 the far LOD
   (4 m cells, `PAVE_CELL[2]`) keeps the bedding terraces as two or three broad benches
   instead of their mean.
6. Edge geometry: keep the tuck. Because of 1, the mesh edge is always under shader sand; add
   a test that no emitted LOD 0 border vertex has `e > 0`.

| Tier | Change | Cost ceiling |
|---|---|---|
| Low | 1 (an existing noise fetch reused), 3, 4, 5 | 0 ms, 0 fetches |
| Medium and up | + ripple normal on shader sand, + 2 | +0.05 ms |

Views: `lookp-pans-noon`, `v2p-pave-edge`, `v2p-pave-edge-low`, `lookp-low-pans` (pass: no
straight pavement boundary longer than 3 m anywhere in frame; no rectangle; the sheet at
right of `v2p-pave-edge` is gone or reads as stepped benches half buried in sand; red-to-cream
contrast at the boundary under 1.25:1 at noon), `v2p-shelf-edge` (the shelf rim at low sun:
rock runs under drift sand).

Traps: the terrain mesh under the pavement is still drawn; shader sand on the pavement must
match it in colour or the tongue edges show (use `tRkSand`, which mirrors `sandAlbedoAt`; if
v2-terrain changes the sand albedo, re-check after the merge). `tileHasRock` samples 9 x 9
points: a tile whose only rock is steeper than 0.7 must return false or it builds an empty
tile every time. G0's test must be re-run: rule 5 changes which cells exist.

## 6. M1. Formation form

Files: `rockLook/formationShape.js` (`formationLook`, `formationFieldLook`,
`formationVertexLook`, `cleanFormationNet`), `rockLook/talus.js`, `scatter.js` (`apronBump`,
`skirtSurfaceY`, `placeTalus`, `jointCarve`), `rockMaterial.js` (`strataY`, `rkStrataY`).
Everything stays carved inward from today's envelope above talus top + 3 m, so `wallRadius`,
colliders and keep-outs do not move.

### 6.1 Fracture-controlled walls (largest gain)

Each formation gets two vertical joint sets from its seed: direction `a` and `a + 80..100`
degrees, spacing 14 to 30 m (spires 6 to 12 m), each line jittered +-15% and offset per cliff
unit so joints do not run ruler-straight through the whole height. They define block columns.

- Block retreat: in each cliff unit every block column has its own inset of 0 to 6 m (hash of
  block id and unit), so the wall in plan is a stepped line of flat faces meeting at sharp
  vertical corners. This replaces the sinuous buttress noise in cliff units; slope-forming
  units keep the smooth lay-back.
- Open joints: 20 to 35% of joint lines are cut as slots 0.8 to 3 m wide, 4 to 14 m deep, from
  the cap down through one or two cliff units, wider at the top.
- Detached slabs and pillars: 1 to 4 per butte, 0 to 2 per tower: a block column at the wall
  separated by a slot on its inner side, its top 3 to 15 m below the rim.
- Corners stay sharp: the field for joint faces is a `max` of planes (no smooth union), and
  `formationVertexLook` splits normals across a joint face when the dihedral exceeds 50 degrees
  (duplicate the vertices along the crease). This is what removes the melted look.

### 6.2 Ledges, overhangs, cap, skyline

- At each hard-over-soft contact: a bench 1 to 4 m wide on the hard bed below and a 0.5 to
  2.5 m overhang of the hard bed above; lip position varies per block column. Rubble on
  benches comes from 7.3.
- Spall scars: 4 to 10 per butte: an ellipsoid bite 6 to 20 m wide, 8 to 25 m tall, 1 to 3 m
  deep in a cliff unit, flat-backed, with an "age" value in a vertex attribute (0 fresh, pale
  and unvarnished; 1 old). Each scar puts a fan in 6.3 directly below it.
- Top: the cap surface is not a plane. Height per block column +-0.5 to 2.5 m, a dip of 1 to 3
  degrees per formation, 1 to 3 remnant knobs (kept from P1), rim rounded by 0.5 m only.
- Height variety: formation heights in one field of view differ too little. Where the plan
  allows (no collider change), lower the cap of 30% of formations by removing the top one or
  two units (carving down is inward).
- Distance: the block-column offsets and slots must survive in LOD 1 and 2. Evaluate them
  against the LOD's cell (`hardnessLod`-style filtering): a slot narrower than 1.5 cells is
  widened to 1.5 cells and made shallower, not dropped, so the skyline keeps its notches at
  2 km.

### 6.3 Talus that is debris

- `apronBump` becomes fans and gullies: a cone under each scar, slot and alcove (apex at the
  wall, 20 to 35 degrees at the top easing to 8 at the toe, 15 to 60 m wide at the toe), gullies
  0.5 to 2 m deep between fans, a bench of sand at the toe. `skirtSurfaceY` stays the single
  source for mesh, blocks and `apronMeshY`.
- Blocks: `placeTalusExtra` adds a graded set per fan: a few of 2 to 6 m at and beyond the toe
  (these get colliders through the existing 1.2 m rule), many of 0.3 to 1.2 m, angular, with the
  colour of the unit they fell from (fresh faces on those under young scars).
- Apron material: no strata bands on the apron. Verify the `aRock.w = -1` branch in
  `FRAG_MAIN`; albedo = mix of the unit colours above (per-vertex, baked in
  `formationVertexLook`) with sand taking over from 40% of the apron height down to 100% at
  the toe, coarse clast texture near the top.
- The heightfield butte tier under the wrap (`lookp-talus`): cover it. Extend the apron's
  inner radius `rIn` under the wrap and raise `gBase` / `talus` so the fan climbs over the
  terrain tier; where the tier stands higher than the apron may go, the wrap field takes the
  maximum with it and applies 6.1 to it (it is already inside the wrap's volume).

### 6.4 Strata that bend and break (`strataY` in JS and `rkStrataY` in GLSL, kept identical)

- Regional dip of 1 to 3 degrees (direction per region from `regions.js`), folds of 180 to 400 m
  wavelength and 2 to 5 m amplitude, replacing most of the +-1.2 m sine warp.
- Faults: 0 to 2 per formation: a vertical plane through the formation with a throw of 1.5 to
  6 m; the offset is added per vertex (pack into `aRock.y`, which already carries a height
  reference, or a new float attribute) by `formationVertexLook`, with a 0.3 m gouge line of
  dark rubble along the plane.
- Bed thickness and contrast: thin beds (under 0.6 m) lose 50% contrast beyond 150 m and 80%
  beyond 600 m so distant walls show 4 to 6 broad units, not thirty ruler lines. Along a bed,
  colour and thickness vary (pinch-outs: a second LUT row blended by a 60 to 200 m noise).
- Cross-bedding in the massive cliff unit: sets 1 to 3 m thick of laminae inclined 15 to 25
  degrees, direction alternating per set; inside 60 m only; ALU, no fetch.
- Block columns shift colour by +-6% value so joints read even when unlit.

| Tier | LOD 0 quads (unchanged from look-props) | Change | Cost ceiling |
|---|---|---|---|
| Low | 10000 | 6.1 block retreat and slots at Low's cell, 6.2 cap and height, 6.3 fans without the graded block set, 6.4 except cross-bedding | 0 triangles added; build time per formation +25% (sliced) |
| Medium | 11000 | + crease normals, + 40% of blocks | +5% formation triangles from split creases |
| High / Ultra | 13000 / 16000 | + all blocks, cross-bedding | +8% |

Build time today: 1.1 s per formation at LOD 0 in Node (look-props.md). Ceiling 1.5 s; measure
with the existing formation test and report. The per-frame slice (`B.sliceMs`) does not change.

Views: `lookp-pans-noon`, `v2p-mesa-far-noon`, `lookp-buttes-golden`, `lookp-horizon-2km`
(pass: no formation's outline is a rectangle with rounded corners; at least half show a
notch, a detached pillar or a stepped rim against the sky; heights differ visibly; no ruler
bands at this distance), `lookp-butte-face`, `v2p-mesa-near-low` (pass: vertical joint faces
with sharp lit and shaded sides; at least one overhang shadow and one ledge with debris; the
apron shows separate fans with blocks, and no colour band crosses it), `lookp-talus` (pass:
no straight extruded wall segment longer than 20 m), `lookp-arch`, `lookp-lod-a` / `lookp-lod-b`
(the same butte at LOD 0 and LOD 1: same skyline notches). Low: `lookp-low-pans`.

Traps: surface nets pinches at about 1% of edges and rounds corners at one cell: sharp
corners come from crease normals and from aligning the sampling grid of a formation to its
joint direction `a`. Slots make thin walls: `cleanFormationNet` drops pieces under 40
triangles; a slab must be at least 3 cells thick. `tests/look-props-formations.test.js` (no
open edges, outward normals) must pass with slots. Changing `strataY` moves the terrain's
rock bands too if the terrain shader reads `ROCK_GLSL`: tell v2-terrain in the notes.
Colliders are the envelope: the player meets an invisible wall up to 14 m in front of an
open slot; acceptable, list it, do not add walkable slots this round (G0 would then apply
inside them). `lookp-cliff-under` still shows the apron underside (look-props.md): fix it
with 6.3 or drop the pose and say so.

## 7. S2. Formation and boulder surface

Files: `rockMaterial.js` (`FRAG_MAIN`, `FRAG_NORMAL`, bakes), `rockLook/microBake.js`.

### 7.1 Three scales, each with a job

| Scale | Tile | Carries | Visible |
|---|---|---|---|
| micro | 0.9 m (the pavement micro bake, shared) | grain, pits, hairline partings | under 12 m |
| meso | 7 m (`tRkDetail` re-baked) | bedding partings every 5 to 40 cm, spall flakes, blocky fracture facets, tafoni rows along soft beds | 5 to 120 m |
| macro | 60 m (`tRkMacro`) | colour patches, water-stain curtains, massive weathering relief | beyond 40 m |

Projection: Low picks the dominant axis per scale (1 fetch per scale); Medium biplanar (the
two largest weights); High and Ultra full triplanar for meso, biplanar for micro and macro.
The vertical projections keep the strata coordinate as their v axis so partings follow the
bent beds of 6.4. Each scale fades in and out over a factor of 2 in distance so nothing
switches. Normal strength: micro 0.6, meso 1.0, macro 0.5; roughness from the cavity channel
0.6 (varnish) to 0.97 (dusty, pitted).

### 7.2 Varnish and stains

- Varnish: dark brown-black, slightly glossy (roughness 0.5 to 0.65), on old cliff faces in
  vertical streaks starting under the cap lip and under every ledge (the existing `rkStreak`,
  driven by height below the nearest overhang, which 6.2 writes per vertex), widths 0.2 to
  3 m, lengths 3 to 40 m, strongest where water would run (concave plan corners). Absent on
  scars with age under 0.3 and on the lowest 2 m (sand-blasted, paler by 10 to 20%).
- Pale leach streaks below soft beds, and a bleached band under deep overhangs.

### 7.3 Sand caught on rock

- Shader: on formation and boulder fragments with world normal y above 0.78 (noise on the
  threshold), blend to `tRkSand` colour, smooth normal, roughness 0.95; add a spill skirt
  that follows the fall line 0.3 to 1.5 m below a sanded ledge. Strength rises with concavity
  (`aRockAO.x`) and on the lee side.
- Geometry (Medium and up): banked sand wedges at the wall foot and against boulders over
  1.5 m on the lee side: one merged mesh per formation built with the apron job (a wedge
  0.5 to 3 m high, 2 to 12 m long, concave against the rock), using the sand colour path of
  `sandAlbedoAt`. No collider. The player can walk onto them, so they are part of
  `apronMeshY` and covered by the test in 3.4.

### 7.4 Contact where rock meets sand

- On the rock: within 0.3 m above the ground line an occlusion band (x0.7) and above it, to
  0.8 m, a dust coat fading up. Ground height comes from `aRock.y` (base Y) for instances and
  from the vertex for formations.
- On the ground: keep the apron-toe strip of `props/contactShadows.js`; add blobs under every
  boulder from 0.4 m, sized to the footprint and stretched away from the sun by 20%; Low keeps
  its 40 m range.
- Shadow side fill: the unlit side of a formation gets sky ambient plus a warm bounce from
  the sunlit sand (ground colour x sun colour x 0.25 x saturate(-n.y * 0.5 + 0.5)), so cast
  shadows on rock are not one flat black (`lookp-talus`).

| Tier | Change | Cost ceiling |
|---|---|---|
| Low | dominant-axis projection (fewer fetches than today), 7.2, 7.3 shader, 7.4 band | 0 ms or faster; at most 10 fetches |
| Medium | biplanar, sand wedges, blobs | +0.2 ms, at most 14 fetches, +1 draw call, +15 k triangles |
| High / Ultra | triplanar meso | +0.4 ms, at most 18 fetches |

Views: `v2p-face-touch` (pass: sharp grain and partings at 6 m, no blur, bands broken by
partings and stains), `lookp-butte-face`, `v2p-mesa-near-low` (varnish streaks from the lip,
sand on ledges, a dark contact line with a dust band above), `lookp-talus` (shadow side shows
form), `lookp-arch`, `rocks-spire-base`, and one boulder close-up to add to
`tools/views/v2-props.json` (`v2p-boulder`: the nearest boulder over 1.5 m to x 100, z -2700
via `obstaclesNear`, eye 1.6 m at 4 m, time 0.3 and 0.5).

Traps: triplanar blending of normals needs the reoriented blend per axis, not an average, or
lighting flattens; Low's dominant-axis switch shows as a seam on rounded boulders: blend over
a narrow band of the weight (two fetches only inside the band) or keep boulders biplanar and
count the cost; `tRkSand` is a 2D map of the world (`SAND_MAP_HALF`), fine for ledges because
only colour is used; instanced rocks and formations use separate materials (`rockMaterial`,
`formMaterial`): set new defines on the right one and bump the program cache key.

## 8. C1. First Camp

Files: `props/camp.js` (`buildCampLook`), `scatter.js` (call site only), `fx/ambient.js` (smoke).
Positions of the fire, shelter and jars stay where they are (prompts and `nearExclusion` use
them). All dimensions are checked against the Caller (1.75 m).

1. Shelter. Replace the single sheet with a ridge shelter of our own design: two forked poles
   2.1 m tall and 3.4 m apart carry a ridge rope; one cloth 4.4 x 3.6 m hangs over it, the
   long side down to 0.5 m on the windward side and held out as an awning at 1.5 m on the lee
   side by two shorter poles. The cloth is relaxed at build time, not shaped by sine folds: a
   48 x 36 grid (Low 22 x 16) with pinned tie points, 30 iterations of distance-constraint
   relaxation under gravity and a steady wind push, deterministic seed. That gives the ridge
   sag (12 to 20 cm between poles), scallops between tie points along the hem, and tension
   folds radiating from every tie. Keep the existing weave, back-light and sway shader; sway
   amplitude scales with distance from the nearest tie (a per-vertex weight from the
   relaxation).
2. Fabric wear: 4 to 6 patches of different cloth, irregular four- and five-sided, placed at
   wear points (ridge, corners, one mid-panel), stitched with visible uneven stitches, each a
   different tone and weave direction; sun-bleach on the top third; a dirt and sand line 20
   to 40 cm up from the hem; water stains with dark rims; a frayed hem on one edge; two
   closed tears with whip stitching. The centred rectangle goes.
3. Ropes and anchors. The camp stands on bare rock: nothing can be staked. Each guy rope (12 mm
   twisted, sag of 2 to 4% of its length, a wooden toggle at the cloth) runs to an anchor
   cairn of 5 to 9 stones (20 to 40 cm) with the rope wound round the bottom stone, or is
   wedged with a stick into an open joint where `jointAt` puts one within 0.6 m. Six guy
   ropes; one hangs slack.
4. Poles: peeled wood with knots, a slight bow, a fork or lashing at the top, rubbed dark at
   hand height, the foot packed with three stones.
5. Pots. Five vessels of four shapes (water jar 0.65 m, two storage jars 0.45 m, a cooking pot
   0.3 m, a cup), each slightly off-axis (2 to 4% ovality, a lean of 1 to 3 degrees), with
   throwing ridges, a darker slip band, rim chips showing paler clay, soot up the lower half
   of the cooking pot, dust on shoulders and in the lee, a damp dark patch under the water
   jar, a cord net on one, a cloth lid tied on another, one broken with sherds beside it.
   Roughness 0.6 (slip) to 0.9 (bare clay). The white capsule becomes a rolled bedroll with a
   strap, a visible spiral end and a blanket fold.
6. Rugs: two flat-woven rugs (2.4 x 1.4 m under the awning, 1.6 x 0.9 m by the fire) that follow
   the rock relief from `paveMeshY` with 1 to 2 cm wrinkles, one corner folded over, a fringe
   of twisted warp ends, edges curled, sand drifted over the windward edge. Pattern: bands of
   plain weave in four dyes with a row of small stepped lozenges of our own drawing, faded and
   worn through to the warp along the centre. Generated in a 512 px canvas texture at build.
7. Fire ring: 9 to 14 stones of 18 to 35 cm in a 0.9 m ring, inner faces soot-black, two cracked
   by heat; an ash bed (white-grey centre, grey rim) with charcoal lumps and half-burnt stick
   ends; the cooking pot on three stones; a soot and ash stain on the rock for 1.6 m
   downwind; a stack of dead wood and dry scrub 2 m away. Night embers and the High point
   light stay. At dawn and dusk a thin smoke wisp (High and up: 12 particles from the
   existing dust material in `ambient.js`, bent by `ctx.world.wind`).
8. Tracks. Sand lies on the shelf only in joints and lee drifts, so tracks are shown where
   sand is: three drift patches (2 to 4 m, from the B1 mask with a camp boost) carrying
   footprints in walking lines between shelter, fire and the way off the shelf (20 to 40
   prints, a decal mesh with a normal map, depth 1 cm, edges softened by wind on the older
   ones), a drag mark from the wood stack, and a worn pale path on the rock itself (4.3
   patina mask). Match the print shape of `player/footprints.js` by reading its constants; do
   not edit that file.
9. Grounding: every prop gets a contact blob and a dust coat on its lower third; small wind
   drifts of sand on the lee side of jars, sacks and anchor cairns.

| Tier | Change | Cost ceiling (camp scene) |
|---|---|---|
| Low | cloth 22 x 16, 3 patches, 3 vessels, 1 rug, ring and ash, anchors, 10 prints; no smoke | triangles within +3 k of today; draw calls unchanged (merge by material) |
| Medium | full, no smoke | +12 k triangles, +2 draw calls, +0.1 ms |
| High / Ultra | + smoke, point light as today | +0.15 ms |

Build: the cloth relaxation is about 1700 vertices x 30 iterations, a few milliseconds once;
run it in the camp build job, not on a frame in play.

Views: `lookp-camp` (dawn), `lookp-camp-close` (time 0.4), `v2p-shelf-play` (game camera),
`lookp-camp-medium`, `v2p-low-camp`, `lookp-camp-night`. Pass: the cloth silhouette is curved
everywhere (no straight hem between ties, visible ridge sag); every rope ends at an anchor
that could hold it; no prop is one flat colour; soot, ash stain, rugs and prints are readable
from the game camera at 6 m; scale reads right beside the Caller. Fail: anything floating or
sunk more than 1 cm (props sit on `paveMeshY`), any stake in rock, any clean geometric patch.
Sequence: 6 frames of `lookp-camp` 0.5 s apart with `ctx.debug.wind(0.6)`: the awning moves
between ties and is still at the ties; ropes do not stretch.

Traps: 3.3 flattens the plates under the camp first, or rugs and jars straddle steps; the
cloth is double-sided with back-light, keep one draw call; shadows of thin ropes alias, so
ropes do not cast (the cloth, poles and cairns do); keep the rug pattern to plain bands and
simple stepped lozenges so it copies no real textile tradition's signature motifs; keep
`buildCampDressing` in `scatter.js` untouched as the fallback it is today.

## 9. W1. Oasis water and shore

Files: `dressing.js` (`WATER_FRAG`, `WATER_VERT`, `buildOasis`, `buildShore`, `updateWater`,
`planOasis`), `props/oasisLook.js`.

1. Not a mirror. Compute Fresnel with the rippled normal and cap it at 0.72; raise the
   minimum ripple slope at distance (`fade` floor 0.35 to 0.6); sample the reflection at 3
   heights along R (vertical streaks) instead of the 5-tap box. Reflections of palms break
   into horizontal segments in ruffled patches and stay clear in calm ones (`owRuffle`
   already gives the patches).
2. Depth colour that reaches the eye: compute the water body colour by view-path length
   `depth / max(NdotV, 0.15)` with absorption (0.45, 0.09, 0.06) per metre and a scatter colour
   of grey-green (0.10, 0.19, 0.16) x sun and sky: clear over pale sand to 0.25 m, warm
   green-gold to 0.8 m, teal to 2 m, dark blue-green beyond. Refract the bed: offset the
   depth lookup by `n.xz * depth * 0.12` so the bed wobbles. Draw bed sand ripples, a few dark
   stones and a silt patch into the bed colour within 1 m depth (analytic, from world xz).
3. Sky reflection: use `ctx.world.zenithColor` and the horizon colour as today, plus the sun
   glitter path limited to ruffled patches; in calm patches the sun reflects as a small
   disc. The far-shore band (`uLand`) gets a noise edge and the far palms' tint so the
   reflection of the basin wall is not a flat bar.
4. Soft shoreline: alpha by depth from 0 at -1 cm to full at 12 cm with a 0.4 m noise on the
   threshold; a meniscus line 1 to 2 cm wide, bright only toward the sun. Replace the surf
   band: `owScum` becomes a broken wrack line 3 to 8 cm wide on 30% of the shore length (bits
   of reed, pale flecks), at the high-water mark 5 to 15 cm above the edge, not on the water.
5. Wet sand (`buildShore`): three zones by height above the water from the baked depth grid:
   saturated (0 to 3 cm: dark x0.55, roughness 0.2, reflects sky by Fresnel), damp (3 to 12 cm:
   dark x0.72, roughness 0.5), drying (12 to 25 cm: patchy, salt-pale rim in places); the outer
   edge follows a 0.5 to 3 m noise so its width varies from 0.3 to 2.5 m with the beach slope.
   The band is a mesh over the terrain: give it polygon offset and fade its alpha to 0 at
   both edges; no hard line anywhere.
6. Life at the edge: reeds in clumps of mixed height (0.6 to 2.2 m) with bent and broken
   stalks, seed heads, dead brown ones (30%), swaying in the P1 wind; floating reed litter
   that drifts 2 to 5 cm/s with the wind; rings from the wader as today; on High and up, a
   rare expanding ring in calm patches (one every 3 to 8 s within 20 m of the camera,
   analytic).

| Tier | Change | Cost ceiling (at the oasis) |
|---|---|---|
| Low | 1 (3 reflection taps instead of 5), 2, 4, 5 with two zones | 0 ms or faster |
| Medium | + refraction offset, bed detail, litter | +0.1 ms |
| High / Ultra | + rings, three-zone shore with sky reflection | +0.15 ms |

Views: `water-close`, `oasis-wide`, `v2p-oasis-low` (low sun), `shore-down`, `v2p-shore-low`,
`lookp-oasis`, `sand-oasis-shore`. Pass: from the standing camera the water shows three
readable depth zones within 15 m of the shore and the bed through the first metre; the
palms' reflection is broken by ripples somewhere in frame; no white band wider than 10 cm;
the wet band's outer edge cannot be traced as a line; at low sun a glitter path runs toward
the sun. Sequence: 6 frames of `water-close` 0.4 s apart: ripples move with the wind,
reflections shimmer, nothing scrolls as a rigid texture.

Traps: the reversed depth buffer and no oblique clip plane (dressing.md): the reflection
pass draws only layer 1; anything added to reflections must be on layer 1 and above the
water. The depth grid is RGBA8 in 4 cm steps: the 0 to 12 cm alpha ramp needs the bilinear
filter and a half-texel-correct lookup or it bands; if it bands, bake depth to 16 bits (two
channels) in `planOasis`. The placeholder `oasis-water` mesh in `terrain.js` is hidden by
name; that file belongs to v2-terrain, leave it.

## 10. P1. Plants and bones

Files: `dressing.js` (`palmGeometry`, `palmLitter`, `reedCluster`, `planOasis`, `GLSL_SWAY`,
`buildOasis`), `props/groundCover.js`, `fx/ambient.js`.

### 10.1 Palms

- Six crown-and-trunk variants (three more LOD 0 geometries than today; LOD 1 keeps three):
  heights 4 to 13 m, trunk curve from a random walk of lean (not one bend formula), old
  leaf-base bosses on the upper third and a smooth ringed trunk below, a swollen foot with
  root mat.
- Per palm from `planOasis` (extend the palm record; keep `x, z, y, variant, scale, yaw,
  leanYaw, lean` for `collidersOf`): `age` 0 to 1 (young ones 2 to 4 m with fronds from near the
  ground; 10% of the grove), `dead` (two or three trunks with no crown or a brown collapsed
  one), `skirt` 0 to 8 dead fronds hanging against the trunk, `tint` (hue +-6%, value +-12%),
  `droop` 0.7 to 1.3, `gap` (a crown missing fronds on one side). `scale` range 0.7 to 1.25.
  Clumps get one tall, some middle and one or two young palms, leaning away from each other;
  one fallen trunk at the largest clump; offshoots at the feet of 30%.
- Fronds: 14 to 26 per crown in three ages (upright pale new ones in the centre, arched green,
  drooping yellow-brown outer ones). Each frond is a curved rachis with leaflets as two rows
  of narrow cards set in a V of 50 to 70 degrees to the rachis plane, twisting and drooping
  toward the tip; leaflet tips vary in length; 5% broken. `droop`, `tint` and `gap` are
  instance attributes read in the vertex shader (bend the frond about its base by
  `aSway.x^2 * droop`), so six geometries give a grove with no two crowns alike.
- Wind (`GLSL_SWAY` mode 1): three levels: trunk 0.15 to 0.25 Hz with 3 to 10 cm at the crown;
  frond 0.6 to 1.1 Hz with phase from instance and frond id; leaflet flutter 4 to 7 Hz growing
  with `ctx.world.wind.strength` above 0.4. A gust front travels through the grove: phase
  term `dot(worldPos.xz, windDir) / 9 m/s`, envelope 4 to 9 s. Frond shadows move with them
  (the depth material uses the same vertex code; verify `depthFrond`).
- Litter: fallen fronds, fibre mats and husks under every crown, denser under old palms.

### 10.2 Reeds and shore plants

Reeds as 9.6. Add two ground species within 30 m of the water: a low creeping mat (0.5 to
2 m patches, grey-green, on damp sand) and bunch grass on the drying zone.

### 10.3 Ground cover (`props/groundCover.js`)

- Stones: three shapes, sizes 2 to 25 cm by a power law, colour from the local rock palette
  (`paletteForRegion`) and sand dust, in lag sheets with clear edges; a third half buried.
- Plants: five kinds instead of two (bunch grass with seed stalks, a dead bleached shrub
  skeleton, a thorn cushion, a low succulent rosette on rock ground, dry stalks), each with 3
  shape variants and per-instance tint and height; placed in communities by floor type
  (`TERRAIN_SAMPLE.dune`, region weights), never evenly. Sand tails on the lee side.
- Bones in the Ribs region (open from P4): fragments 0.2 to 1.5 m (a vertebra disc, rib
  splinters, a wedge-shaped piece of our own shape), bleached, half buried, densest within
  300 m of a skeleton landmark (`ctx.systems.dressing.landmarks`), using the bone look of
  `genBone`; a few larger ones as scatter rocks with colliders through the existing path.
- Wind: grass and stalks bend with `ctx.world.wind` and the same gust front as the palms.

| Tier | Palms | Ground cover | Cost ceiling |
|---|---|---|---|
| Low | 3 geometries, instance attributes, 2-level wind | none, as today | 0 ms |
| Medium | 6 geometries, 3-level wind | 5 draw calls, at most 45 k triangles | +0.15 ms at the oasis, +0.1 ms on floors |
| High / Ultra | + litter, shore plants, frond shadows as today | up to 2x instances | +0.25 ms |

Views: `oasis-wide`, `palm-trunk`, `v2p-oasis-low`, `lookp-floor-life`, `ribs-bone-close`,
and a new `v2p-ribs-floor` (x -2780, z 3057, eye 1.6, yaw 2.89, time 0.7). Pass: in
`oasis-wide` no two of the five nearest palms share height, lean, crown outline and colour;
fronds read as folded leaflets with depth, not cards, from 5 m (`palm-trunk`); a dead frond
skirt and a young palm are in frame. `lookp-floor-life`: at least three plant kinds and a
stone sheet visible, in patches. Sequence: 8 frames of `oasis-wide` 0.3 s apart at wind 0.3
and at 0.8: fronds move out of phase, a gust can be followed across the grove, trunks barely
move, nothing stretches or detaches.

Traps: instance attributes need the depth material patched identically or shadows stand
still; every palm is drawn and collides on every preset (dressing budget rule): keep the
count; `collidersOf` gives each palm `r: 0.3, h: 9`: young palms keep `h` under 10 so the
Waker ignores them as today, a fallen trunk needs its own low collider; the reflection pass
draws palms a second time within `CULL.reflection` (900 m): keep LOD 0 crowns under 6 k
triangles.

## 11. D1. Density and fading without popping

Files: `props/groundCover.js`, `scatter.js` (`refillInstances`, `pushRecords`, `rockLod`,
`updateForms`, `requestLod`), `dressing.js` (`refreshVisibility`, `InstancePool`).

1. Thinning, not a ring: every instance has a stable hash `u` in 0..1. At distance `d` with
   range `R` let `k = 1 - smoothstep(0.45 R, R, d)`; the instance is drawn when `u < k`, at
   scale `smoothstep(0, 0.12, k - u)`. Count falls smoothly from 45% of range, each instance
   grows from nothing over a short distance of its own, and no circle is visible on the
   ground. Do this in the vertex shader from an instance attribute and a camera uniform (no
   CPU work per frame); ground cover's "scale to zero over the last 15%" goes.
2. Small things sink as they shrink (move down by 30% of height while scaling) so they do not
   hover.
3. Ranges by size on screen, not by kind: `R = size * c / tan(fov / 2)` with `c` per tier so an
   instance leaves at about 2 px (Low 4 px, Medium 3 px). Pebbles 40 to 60 m, tufts 80 to 120 m,
   bushes 250 to 400 m, boulders by `rockLod`.
4. Density by tier: Medium 60%, High 85%, Ultra 100% of instances by the same `u` (so raising
   quality adds instances and moves none).
5. Far colour: beyond its range, ground cover's contribution is a tint. Publish the mean
   albedo and coverage per kind as `ctx.systems.ambient.groundCoverTint(x, z)` for the terrain
   track to use if it wants; do not edit the sand material.
6. Formations: LOD changes only when the projected error of the next LOD is under 1.5 px
   (`cell * screenHeight / (2 d tan(fov / 2))`), with 15% hysteresis; 6.2's rule that notches
   survive in coarse LODs is what makes the swap hard to see. The talus extra set fades by
   rule 1.
7. Palms and ruin pieces: the near and far pools swap at `palmLod` / `ruinLod`; add a 12 m band
   in which both draw and the near one thins its leaflet cards by frond id (rule 1), so the
   swap is a thinning.
8. Streaming: instance buffers are refilled in `refillInstances`; cap uploads at one pool per
   frame.

| Tier | Change | Cost ceiling |
|---|---|---|
| Low | rules 1 to 3 for rocks (vertex ALU only); no ground cover | 0 ms |
| Medium and up | all | +0.05 ms; instance counts within today's `CAPACITY` and `CAP` |

Views: a sequence, not a still: `v2p-walk-seq` (to add): from x -1020, z -1480 move the camera
2 m per frame for 40 frames along yaw 2.6 at eye 1.6, capture every 5th. Pass: comparing
consecutive frames, no instance appears at more than 20% of its final size in one step, no
arc of appearing objects, no formation changes outline. Same on Medium. `lookp-lod-a` /
`lookp-lod-b` for formations.

Traps: vertex-shader thinning does not reduce vertex work, so keep the CPU cell range as
today and thin in the shader only inside it; shadow passes need the same thinning or shadows
of absent stones remain; `frustumCulled = false` on ground cover stays.

## 12. Tiers and cost in one table (ceilings to verify)

| Item | Low | Medium | High | Ultra |
|---|---|---|---|---|
| G0 | +0.02 ms CPU | same | same | same |
| S1 | 0 | +0.15 ms | +0.5 ms inside 12 m | same |
| B1 | 0 | +0.05 ms | same | same |
| M1 | 0 (build +25%) | +5% formation triangles | +8% | +8% |
| S2 | 0 or faster | +0.2 ms | +0.4 ms | +0.4 ms |
| C1 | 0 | +0.1 ms | +0.15 ms | +0.15 ms |
| W1 (oasis only) | 0 or faster | +0.1 ms | +0.15 ms | +0.15 ms |
| P1 | 0 | +0.25 ms | +0.25 ms | +0.25 ms |
| D1 | 0 | +0.05 ms | +0.05 ms | +0.05 ms |
| Sum at the camp | 0 | about +0.65 ms | about +1.3 ms | about +1.3 ms |

Medium at the camp is near 38 ms on this Intel UHD today, so the additions must be paid for
inside the track: beyond 60 m Medium uses Low's dominant-axis projection (S2), and pavement
beyond 60 m skips the block and clast fetches on every tier. Target: Medium camp no slower
than the re-measured baseline; High camp at most +1 ms. Report
`npm run perf -- --presets low,medium,high --scenes camp,dunes --repeat 3` before the first
item and after each of S1, S2, C1, P1.

## 13. Views

All in `tools/views/v2-props.json` unless the name starts otherwise; every rocks view starts
the build pump (`ctx.__lpPump`) as in look-props. Defined now: `v2p-shelf-feet`,
`v2p-shelf-feet-noon`, `v2p-shelf-play`, `v2p-shelf-edge`, `v2p-pave-edge`,
`v2p-pave-edge-low`, `v2p-mesa-near-low`, `v2p-mesa-far-noon`, `v2p-face-touch`,
`v2p-oasis-low`, `v2p-shore-low`, `v2p-low-camp`. To add with the item that needs them:
`v2p-boulder` (S2), `v2p-ribs-floor` (P1), `v2p-walk-seq` (D1).

Every subject is judged at noon and at low sun:

| Subject | Noon | Low sun | Lower tier |
|---|---|---|---|
| Mesas far | `lookp-pans-noon`, `v2p-mesa-far-noon` | `lookp-buttes-golden`, `lookp-horizon-2km` | `lookp-low-pans` |
| Mesa near, talus | `lookp-butte-face`, `lookp-talus` | `v2p-mesa-near-low` | |
| Rock at arm's length | `v2p-face-touch` | `rocks-spire-base` | |
| Rock under the feet | `lookp-rock-noon`, `v2p-shelf-feet-noon` | `lookp-rock-close`, `v2p-shelf-feet`, `v2p-shelf-edge` | `v2p-low-camp` |
| Pavement edge | `v2p-pave-edge` | `v2p-pave-edge-low` | `lookp-low-pans` |
| Camp | `lookp-camp-close` | `lookp-camp`, `v2p-shelf-play`, `lookp-camp-night` | `v2p-low-camp`, `lookp-camp-medium` |
| Water and shore | `water-close`, `shore-down` | `v2p-oasis-low`, `v2p-shore-low` | |
| Palms | `oasis-wide`, `palm-trunk` | `v2p-oasis-low` | |
| Ground plants, bones | `lookp-floor-life` | `v2p-ribs-floor`, `ribs-bone-close` | |

A capture passes only when opened and compared with its "before" at full size. Something
that exists in code but cannot be pointed at in the picture from the game camera is not
done. Keep before captures in a folder outside `shots/` (it is overwritten by name). The
scratch folder is shared by all four tracks: write tool logs inside this worktree.

## 14. Traps that cut across items

1. `ROCK_GLSL` and `strataY` are shared with the terrain shader and with JS tests: change both
   sides together, run `tests/rocks-strata.test.js`, and list the change for v2-terrain.
2. Program cache keys: every GLSL change in `rockMaterial.js` bumps
   `customProgramCacheKey`; pavement, hole and plain variants are separate programs.
3. Headless captures run at a few frames per second when other tracks render: without the
   build pump only a few formations exist after 25 s and the picture shows bare terrain
   buttes. Do not judge M1 from such a capture.
4. Three existing tests (`dressing-review`, `worm-visual-fx`, `rocks-landmarks`) time out at
   5 s under load and pass alone (look-props.md): run `npm test` when no browser is running.
5. `ctx.quality.preset` and `.name` both exist; `props/*` read `name`, `scatter.js` reads
   `preset`. On `quality:change` everything tier-dependent rebuilds: the camp (cloth
   resolution), ground cover caps, formation tier (`setFormationTier`), `formContact.refresh()`.
6. Far terrain shadow: ground-hugging materials are wrapped with `farShadow.install`; tall
   formations are not (a butte face would be shaded from its foot). Sand wedges, rugs and
   prints are ground-hugging; slabs and pillars are not.
7. The Waker passes `minHeight = 10` to `obstaclesNear`: nothing new under 10 m may block it,
   and nothing new over 10 m may appear in a nave or on the camp approach.
8. Glass-bloom fields (`glassbloom.js`) and beacons (22 m keep-out, not ours) stay clear of
   new scatter: reuse `keptOut` in ground cover and `nearExclusion` in scatter.
9. `regions.js` is owned but read by every track: add fields (dip direction, plant
   communities), never rename or reorder.
10. `tools/views/v2-props.json` views that override `cam.update` restore it in every other
    view's js (`if (cam.__o) cam.update = cam.__o`); keep that line when adding views.

## 15. Hooks in other tracks' files

None are required. G0 replaces `ctx.world.heightAt` from inside `createScatterSystem` and adds
`ctx.world.terrainHeightAt`; record both in `docs/notes/v2-props.md` for the integrator and
ask for a line in PLAN 6.4. If the integrator refuses the replacement, the fallback is one
line in `src/player/riderMesh.js` `groundY()` (`ctx.world.heightAt` becomes
`ctx.systems.scatter.groundAt`, marked `// v2-props: feet on the drawn rock`) and the same in
`src/player/footprints.js` line 391; both files belong to v2-motion, so this is the second
choice.

## 16. Order of work and commits

1. G0 (3): module, install, test, three captures. Commit.
2. S1 (4.1 and 4.3 first; 4.2 with G0's test extended; 4.4 last). Commit after each.
3. B1 (5). Commit.
4. M1 (6.1, 6.2, then 6.3, then 6.4). Commit after each; formation test after each.
5. S2 (7). Commit.
6. C1 (8). Commit.
7. W1 (9). Commit.
8. P1 (10), D1 (11). Commit after each.
9. `docs/notes/v2-props.md`: what was built, measured costs replacing every ceiling here,
   fetch counts per tier, what is not finished, exact lines of anything outside the owned
   files.

If time runs out, stop after a finished item, never inside one. Items 1 to 3 alone remove the
faults the owner meets in the first minute.
