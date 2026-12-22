# v2-structures: plan for the spires, ruins and buildings

Track v2/structures, base 890a4c1. This is the art director's plan; no source was changed.
Owned: `src/world/beacons.js`, `src/world/beaconLook/*`, the ruins code in `src/world/dressing.js`,
new `src/world/structures/*`, their tests, `tools/views/v2-structures.json`, this file.

Evidence: six captures of the base on High (`lb-foot-raking`, `lb-foot-noon`, `lb-macro-stone`,
`spire-gamecam-golden`, `ruin-dawn`, `ruin-wide`), the play-test frame `16-wake-beacon`, the code,
and two node probes of the heightfield (placement, section 4.1).

## 1. The verdict

- **Far (300 m to 1 km): good.** The spire's outline, hoop and lantern are ours and read well. Keep them.
- **Gameplay camera (10 to 90 m): fails.** Big smooth boxes with even dark gaps, on a mound split
  down the middle into two different materials, with flat plates the colour of the sand round it.
- **Close (1 to 3 m): fails.** The stone reads as stitched leather: one orange-peel grain on every
  block, one dashed line round every block, no scale between 2 cm and 3 m.
- **Ruins: toy pieces.** Identical fluted drums, one arch, brick steps, each on its own small cone of
  sand, white cones on tan sand at `ruin-wide`. Nobody could have lived there.
- **No buildings**, so nothing between camp and spire says that people live or lived here.

## 2. What breaks realism, ranked

| # | What you see | Cause in code | Fix |
|---|---|---|---|
| 1 | The world is empty of people | Only `planRuins` (5 sites, 3.3 to 4.9 km from camp, placed by region border and not by route) | Section 4 |
| 2 | Blocks look like giant smooth boxes | `shaft.js`: a block face is one quad (`nuBase = 1`, `nv = 1`), all faces coplanar, course heights vary by 8% (`(rnd() - 0.5) * 0.16`), joints by 4%. Course 0 is one 2.1 m course (`heights.push(NICHE.h)`), so the stones beside the player are taller than he is. `court.js buildStepsGeometry`: same, one quad a block | 3.1 |
| 3 | Even, clean, black joints | V-joint 2 to 5.5 cm deep and the same everywhere (`chamfOf`); its floor has AO 0.22 and the bevel is multiplied by 0.42 again (`J`, `dk`), so about 0.09, on a line 4 to 11 cm wide | 3.1 |
| 4 | Stone reads as stitched leather | `stoneTex.js`: one tile of round pits, 1 to 2 cm, over the whole face (`swSlope * 0.85`). `stoneMaterial.js`: every block has the same 6 cm margin and a 2.5 mm tooled line (`line`, `swLine`), under a pixel wide beyond about 2 m, so it breaks into dashes | 3.2 |
| 5 | Nothing between 2 cm and 3 m | The only other variation is `swTex(vWPos * (0.32, 0.11, 0.32))` (about 3 m) and a flat tone per block | 3.2 |
| 6 | Paving looks pasted on | Slabs are flat polygons on 7 cm of lift with 3.5 cm gaps. Their tops are mixed 25 to 75% to the sand colour (`swDust` in the site branch) and `siteStone` has the sand's hue, so only outlines show. The sand bed cuts them along mesh intersections, with no thin sand on the slab | 3.3 |
| 7 | The mound is split vertically into red dome and brown strata | `spire-gamecam-golden`: the edge stands at the spire's x = -2880 = 60 x 48 m, a `PAVE_TILE` boundary in `scatter.js`. Probably one pavement tile drawn and its neighbour not (or at another LOD); that capture's terrain or shadow bake was still not ready after 90 s on the busy GPU, so re-capture before blaming it. The bare plinth is the heightfield's cone with 0.5 m terraces | 3.4 |
| 8 | Pedestal tops are blank | The treads are three triangles a tier (`buildStepsGeometry`, "Tread"), no slabs, no wear | 3.3 |
| 9 | Sand looks modelled and lies on one side only | `driftHeight`: one smooth lee heap. No windward bank, no horns, no scour at the corners | 3.4 |
| 10 | Sand on props has the wrong colour | `mats.mound` in `dressing.js` with its own table `SAND_LIN`, and the sand branch of `stoneMaterial.js`. The matching material exists and **nothing uses it**: `ctx.systems.world.terrain.look.createSandPropMaterial({ x, z })` | 3.4, 4.6 |
| 11 | Weathering has no cause | Streaks do start under ledges (`vBlk.w`), but there is no run under the niche sill, plate or cramps, no patches, no broken arrises | 3.5 |
| 12 | Wake plate reads as a loudspeaker | `createGlassMaterial` kind 2: a dark square with `cos(r * 40)` rings | 3.5 |
| 13 | Ruin pieces repeat | 2 drum, 1 capital, 3 block and 2 voussoir shapes at scale 1; columns lean 2 degrees at most, too little to see; `addMound` gives each piece the same cone | 4.6 |
| 14 | The Waker passes through ruins | `obstaclesNear(..., PROP_MIN_HEIGHT = 10)` skips anything under 10 m, and `world.rockDistance` knows no dressing | 4.7 |

## 3. Spires

Frozen, as before: ids, wake rules, events, the pedestal plan (it is the collider), hoop, lantern,
beam, far LOD, the seven identities. Read positions from `world.beaconSites` / `ctx.state`, never literals.

### 3.1 Masonry (`beaconLook/shaft.js`, `court.js`, new `beaconLook/block.js`)

One shared block builder for shaft stages, pedestal and fallen blocks.

- **Courses.** Draw heights from a mix: 60% at 0.55 to 0.80 m, 25% at 0.80 to 1.00 m, 15% thin bonding
  courses at 0.28 to 0.38 m, never two thin ones together. Scale to fit each stage. The 2.1 m niche zone
  becomes three courses; two upright jamb stones per niche stay full height. This needs the niche
  separated from `plan.courses[0]`: add `plan.niche = { h, w, d }`, and give every course whose top is at
  or under `niche.h` the niche's `inner`. Update `foot = ci === 0`, `chamfOf(ci)` and `c0.y1` to use height.
- **Block lengths** 0.7 to 1.9 m, joints jittered by 12%, one course step ("jog") per face and stage. Keep the
  tested rule: no joint within 0.25 m of one below.
- **Face.** 5 x 4 quads on stage 1 and the pedestal, 2 x 2 on stage 2, one quad above. Plane offset
  +-12 mm, tilt +-0.6 degrees, belly up to 10 mm, all from the block hash. The offset alone gives each block its own light.
- **Arris.** Radius 8 to 15 mm on lee faces, 25 to 60 mm on windward ones, with smooth normals and noise along the edge.
  Chips: 22% of blocks lose a corner scallop of 5 to 14 cm, 8% lose a 20 to 40 cm edge flake, more on stage 1 and at the arrises of the plan.
- **Joints.** 6 to 14 mm wide, open to 25 mm at worn corners. Floor AO 0.45, not 0.09; delete the second
  darkening (`dk`). Two thirds of the bed joints on the lowest 3 m are packed with sand (sand colour, 5 mm back).
- **Undercut.** Raise `erosion` from 6.5 cm to 9 to 16 cm, centred 0.35 to 0.8 m above the local sand line, on the
  three lowest courses of windward faces, and let single hard courses stand proud by 2 to 4 cm. Continuous round the arris, as now.
- Triangles: near stone at most 26k per spire (now about 12k), mid unchanged (about 2k). Only one spire is near
  at a time. All tiers get this geometry: it is the cheap part, and Low needs it most.
  The merged-monolith test limit of 20k and the near limit of 16k must be raised on purpose, with this reason in the test.

### 3.2 Stone surface (`stoneTex.js`, `stoneMaterial.js`)

- Replace the tile with a 4-layer texture array, 512 x 512 RGBA8 (slope x, slope y, height, cavity), 1.0 m
  a tile (2 mm a texel, about 1.6 px at 1 m): **a** broad-chisel furrows, 2 to 3.5 cm pitch, uneven depth; **b** claw
  marks in short bands; **c** rubbed and almost smooth, with fine grain; **d** wind-eaten: shallow connected hollows of 3 to 12 cm.
  Low and Medium use 256 x 256. Memory 5.6 MB, or 1.4 MB.
- A block takes a, b or c by hash (35 / 25 / 40%) with its own direction; layer d replaces it by a wear mask (windward,
  foot, arris, 0.6 m noise). Slope strength 0.35, not 0.85: tool marks should show in raking light only.
- Delete the tooled line. Keep the drafted margin on one block in three, 3 to 5 cm wide, broken by the wear mask,
  gone where a pixel is wider than 6 mm.
- **Middle scales** (the main gap): bedding laminae 2 to 9 cm thick across each block, tilted up to 6 degrees by hash,
  +-7% value and +-3 mm of slope; blotches at 0.25 and 0.7 m, +-10% value, +-0.08 roughness. One extra 3D noise read. Low gets the
  blotches from a baked vertex tone.
- Values: sunlit stone at noon Y 95 to 130 beside sand at 160 to 195; shaded Y 50 to 85. Site stone: 35% less saturated than
  the local sand and 25 to 35% darker, computed from `sandColorAt` at the site, so no site can match its own sand again.
- Fetches per stone pixel: Low 2 (as now), Medium 3 (as now), High 5 (now 3).

### 3.3 Court, steps and threshold (`court.js`)

- **One sand level.** Build a single field `sandY(x, z)` for the court (section 3.4). Every slab vertex stores its height above it.
  The shader covers the slab where `height + noise * 0.03 < 0`, with a 4 cm thin band of grains at 60 to 100%. The slab then
  disappears under sand along a ragged line that follows its own relief. This fixes "pasted on" more than any texture.
- **Slabs.** Replace the eight-point ring sectors by straight-cut stones in broken rings: 1.0 to 2.2 m, split by one or two
  cuts, 15% cracked through with the halves 1 to 3 cm apart in height. Tops are a 3 x 3 grid with a 2 to 3 cm worn edge and a dished middle.
  Joints 1 to 5 cm. Outer half: 25% missing, tilt up to 3 degrees (5 on pieces under 1 m, to stay within 7 cm of the ground), broken edges with 6 to 12 cm of thickness showing.
- Dust on tops at most 35% and only in hollows and joints. Slabs stay clearly darker than sand.
- **Treads** become slabs 0.6 to 1.1 m long. On the side facing the causeway a 1.9 m wide path is worn: treads dished by 3.5 cm,
  nosings rounded to 5 cm, a threshold stone 1.9 x 0.8 m flush with the paving, paler and smoother (roughness 0.55).
  All of it stays inside the pedestal's plan and heights, so the collider and `WAKE` do not change.
- Walking tolerance: slab tops within 7 cm of `groundAt`, as now.

### 3.4 Sand and the mound

- `sandY` = ground + the largest of: a **windward bank** (crest 0.7 to 1.1 m, 0.8 to 1.6 m out from the steps, with a scour moat between it and the stone, open down to the paving), **horns** wrapping both corners, a **lee tail** 6 to 9 m long and at most 0.45 m high, and fillets behind
  kerb and fallen blocks. Slopes at most 32 degrees. The bank must leave each wake plate reachable: keep it under 0.5 m within 1.2 m of a plate.
- Draw it with `createSandPropMaterial({ x, z })`, not the `aFace.z = -1` branch. Then delete that branch. The site draw splits in two: stone and sand (one more draw a spire).
- **Plinth.** Cover the bare cone with our own skin, 6 cm above `groundAt`, from the kerb to r = 34 m: a rubble revetment of 40 to 90 cm stones
  in rings, about 45% buried under sand lobes, with 60 to 90 loose instanced stones at the foot. Grid 96 x 20, about 3.8k triangles plus stones. This hides
  the seam and makes the mound something people built. If groundAt still steps there, ask the rocks track to leave pavement out within 45 m of a spire.

### 3.5 Life of the building

- **Runs:** from string courses (now), niche sills, cramps, collars and plate, 0.5 to 3.5 m long, 4 to 20 cm wide, with a distance-below-source
  attribute per vertex. Dark varnish under stone, green under bronze, pale salt under the lowest course. Bird lime on two or three ledges.
- **Repairs:** three to five per spire: a missing block filled with small coursed brick (reuse the brick layer of 4.3) in a different tone; a crack
  pinned by two bronze cramps; one replaced block, paler and sharper than its neighbours.
- **Bronze:** keep the hoop. Add a verdigris drip line under collars and rivets, bare metal only where hands or wind reach.
  Wake plate: cast plate with a raised rim and a shallow hand-sized hollow worn bright, the glass ring kept; drop the `cos` rings.

## 4. Buildings

### 4.1 Sites and placement (`structures/plan.js`, pure and seeded)

Sites follow the **routes** (camp to each beacon, from the data given), so they stay right when the beacons move.
Probe at today's positions: 460 town candidates pass (272 seen from 60% or more of their route), and 159 way-station candidates pass
(83 seen). So the search has room. Do not record these positions.

| Site | Count | Where | Size |
|---|---|---|---|
| Drowned town | 1 | 25 to 75% along a route, 230 to 380 m to the side; disc r 75 m on sand, relief 3 to 9 m | 34 to 40 buildings |
| Cliff settlement | 1 | On the sheltered side of the butte (a `wrap` formation) nearest any route, within 600 m of it; else at the foot of First Camp's shelf, at least 60 degrees from its ramp | 16 to 20 units, 3 terraces |
| Way-station | 1 | 35 to 80% along another route, 130 to 170 m to the side, relief under 3 m | 28 x 24 m |
| Lone works | 10 to 12 | 3 gate arches, 3 cisterns, 4 wind-break walls, 1 or 2 wind towers on rises | 4 to 45 m |
| Column ruins | 5 | As now (`planRuins` positions unchanged) | r 26 m |

Rules: at least 650 m from camp, 420 m from a beacon, 220 m (way-station and lone works: 120 m) from every route line, 60 m clear of all existing
landmarks and of `FIELD_TABLE` in `glassbloom.js` (that table is fixed, so a new site cannot push a field away), no salt, water or rock (settlement excepted).
The settlement keeps 140 m from route lines (today's nearest butte with room, r 116 m, has its centre 243 m from the Quiet Tooth route).
Score = share of 9 route points within 1.6 km with a clear line from the saddle (34 m up) to 8 m above the site, then relief. Take the town and way-station from different routes.
Candidates every 90 m, 13 height samples each with early exit, sight lines only for the best 40; yield between candidates.
The probe took 1.3 s unoptimised on a loaded machine. Target: under 250 ms idle, inside `layoutGenerator`.
Because `main.js` already passes `landmarksOf(layout)` to `setLandmarkExclusions`, rocks and ground cover keep clear with no edit there.

### 4.2 The culture's look (our own)

Everything echoes the three-sided spire. Battered mud walls on rubble footings; rounded wall shoulders with shallow buttress fins; doors with a
**three-stone corbelled head**; small high windows; roofs of timber, brush and mud with projecting beam ends and clay spouts.
**Wind towers are triangular in plan** (2.6 m sides, 11 to 16 m tall, tapering), one tall slotted face to the prevailing wind, three clay louvres, a
sloped cap, timber pegs up one edge. Awnings undyed or faded crimson. No domes in rows, no copied monuments, no symbols of any real or fictional people.

### 4.3 Kit (`structures/kit.js`, `material.js`, `tex.js`)

- **Walls are generated, not repeated.** Each run is a strip sampled every 0.3 m with its own top profile. Two shells (0.55 m mud, 0.65 m stone), 4% batter, rounded eroded top, 4 to 9 cm salt undercut 0.1 to 0.5 m
  above the sand, +-2 cm of relief, V-shaped breaches with fallen brick under them. Openings are real holes with jambs, threshold (worn 3 cm) and lintel. Ruin
  amount 0 to 1 lowers the top, removes the roof and opens breaches.
- **Modules on top:** roof (beams at 0.6 m, brush, mud, with holes), barrel vault, parapet and spout, outside stair (9 to 12 steps, dished), wind tower, awning and poles, well (stone ring, beam, rope, bucket), gate with a broken leaf, cistern (half-sunk vault with steps), buttress, rock-cut front.
- **House types:** single cell 4.5 x 6 m; L with yard; two-storey 5 x 5 x 6.2 m; vaulted store 3.2 x 7 m; courtyard 14 x 12 m. Doors 0.95 x 1.95 m, storey 2.9 m: the scale cue.
- **Vertex, 32 bytes:** position f32x3, normal i8x4, uv f32x2 (metres along, metres up), `aW` u8x4 (plaster left, height over sand, AO, layer), `aS` u8x4 (distance under ledge, hash, wind exposure, inside).
- **Textures:** one array of 6 layers, 512 x 512, two maps (slope + height + cavity; tone + roughness + masks): rubble (2.4 m tile), brick (1.6 m; bricks 40 x 10 cm with joints, each one different), plaster with straw and
  shrinkage cracks (1.6 m), timber (0.8 m), cloth (0.6 m), dressed stone (1.0 m). 16.8 MB on High and Ultra; 256 x 256 on Low and Medium, 4.2 MB. No repeats: each wall gets its own offset; High blends a second read at 0.37 scale.
  Generated in slices of at most 4 ms, or in the texture worker.
- **Plaster over brick** is the key effect:
  `keep = aW.x + 0.5 n(0.7 m) + 0.25 n(0.15 m) - wear(base, top, corner, wind)`; plaster where `keep > 0`, brick below. At the edge: 2.5 cm step in the normal from the slope of `keep`, dark line inside, pale broken rim, dust on the ledge.
- **Weathering by cause:** runs under spouts, sills and beam ends; splash and salt band in the lowest 0.5 m; windward faces lose plaster first; sand colour on up-faces; soot over hearth and lamp niches.
- **Interiors** are real rooms. Baked AO falls from 0.8 at the door to 0.12 at the back under a roof, 0.45 in roofless rooms; rock-cut rooms go 1.6 m deep to 0.04. AO also multiplies direct light by half, as in the beacon stone.
- **Fetches:** Low 2, Medium 4, High 6. One program for all stone, mud and timber, so a chunk is one draw.

### 4.4 The three places

- **Town.** Two lanes across the wind and one along it. Burial grows from 0.2 m at the lee edge to 3.4 m at the windward edge, where only parapets and beam ends show. 26 roofless houses, 8 with part of a roof, 3 two-storey stumps, 2 wind towers
  (one broken, 14 m), one hall with a 5 m corbelled arch as the landmark, 35% of the outer wall and a gate.
- **Cliff settlement (lived in).** Terraces 2.5 to 3.5 m apart with rubble retaining walls and stairs. The back row is set 3 to 4 m into the rock so no gap can show. Wall radius from `scatter.obstaclesNear`, ground from `scatter.groundAt`: use only these two, because the rocks track is changing the
  formation shapes. Whole plaster, awnings, jars, ladders, 2 wind towers. Four or five windows glow at night (emissive only, no lights; 0 by day).
- **Way-station.** Outer wall 2.4 m high with one collapsed side, a broken gate, well in the yard, a shade roof along one wall, trough, three rooms, a lamp niche, tie posts.

### 4.5 Sand in the town (`structures/drift.js`)

At build time rasterise walls into a 1 m grid (160 x 160 for the town), then: lee deposit up to 0.6 x wall height fading over 4 heights, windward bank 0.35 x height with a moat, filled inside corners, 8 relaxation passes to a 32 degree limit. The result is
(a) the skin mesh, drawn with `createSandPropMaterial({ x, z })`, rim sunk 8 cm under the terrain; (b) the height the player walks on; (c) the sand line for `aW.y`. One grid for all three, so nothing floats. 0.1 MB for the town.

### 4.6 Column ruins (`dressing.js`)

Keep positions and layout. Then: scale pieces 0.88 to 1.12, 5 drum and 3 capital shapes with whole sides broken off, visible lean (1 to 4 degrees), columns stepped off their base, walls two blocks thick with a rubble core, a paved floor under sand (section 3.3), the kit's stone layer, and the drift grid in place of `addMound` cones. Delete `SAND_LIN` for mounds.
`tests/dressing-layout` and `dressing-review` must still pass.

### 4.7 Physics, camera, map

- **Player:** oriented boxes for walls in the 32 m grid, pushed out like the circles (`pushPlayer`). Doors are at least 0.95 m clear.
- **Height:** wrap `ctx.world.heightAt` in the structures module, as `scatter.js` does: skin, floors, stairs, terraces, low roofs. A 128 m cell table answers "no structure here" in one lookup (the worm asks about 1,700 times a frame). `surfaceAt` returns `rock` on floors. Dispose in reverse order.
- **The Waker:** wrap `ctx.world.rockDistance` with the distance to each site's keep-out disc (town 105 m, settlement 90 m, way-station 40 m, ruins 34 m, lone works 18 m), before `dressing:ready` is emitted. The minimum of distances stays 1-Lipschitz, so the worm's cache is safe. Arrival line, avoidance, calling and the dismount side then all respect
  buildings without an edit to `src/worm` or `src/game`. A call inside the town gets the existing "too near rock" answer. No keep-out disc may touch a route line's 45 m corridor (test). Today's five ruins are 369 m or more from every route; if moved beacons bring a route onto one, drop that ruin's disc and it behaves as it does now.
- **`obstaclesNear`** also returns the walls (nearest point as a circle), for existing callers.
- **Hooks** (marked `// realism hook`): `src/player/camera.js` `armLength`, about 6 lines: also shorten the arm at the first wall hit, else the camera sits inside walls. `src/ui/map.js`, about 14 lines: pen marks for a dwelling group and a well; until then use symbol `ruin`. Lone walls and arches get no mark.

### 4.8 Drawing and LOD

Walls are unique, so they are merged into 25 m chunks per site: one draw each, with baked AO. Repeated parts are instanced across all sites: bricks and rubble (6 shapes, up to 1,400), beams (2, 500), jars (3, 60; reuse the camp's shapes), pegs and posts (1, 250), plinth stones (4, 600).

| LOD | Content | Low | Medium | High | Ultra |
|---|---|---|---|---|---|
| 0 | 0.3 m wall samples, full modules, about 90 tris a metre | to 28 m | to 40 m | to 60 m | to 90 m |
| 1 | 0.9 m samples, openings, roofs, about 18 tris a metre | to 160 m | to 220 m | to 320 m | to 450 m |
| 2 | One silhouette mesh a site, dark openings, towers (town at most 2.5k tris) | to 2.6 km | to 4 km | to 5 km | to 6 km |
| Loose parts | instanced | 60 m | 90 m | 150 m | 220 m |
| Sand skin | 1 m grid, 2 m beyond 80 m | 400 m | 500 m | 600 m | 800 m |

Swaps use the beacons' dither over 12 m. LOD 1 is the shadow caster for LOD 0 chunks, on `CASTER_LAYER` (`shadows.js`; all cascades see it). Install `farShadow` on every material (lift = height over sand).
Refresh lists only after 25 m of camera travel, as dressing does; no per-frame allocation.

## 5. Cost

The reference GPU is an Intel UHD. One short run here (camp, Low, five other browsers on the GPU): best second 17.9 ms, GPU 20.3 ms. High did not finish loading under that load. Earlier notes give roughly 26 to 47 ms on Medium and 75 to 80 ms on High (lit spire, night), also busy. So the first row is about what we may spend; the other rows are targets, not measurements:

| | Low +5% | Medium +5% | High +10% | Ultra |
|---|---|---|---|---|
| Frame time allowed | 0.8 ms | 1.5 ms | 7 ms | open, aim at 10% |
| Spire at the foot: triangles / draws added | +16k / +2 | +16k / +2 | +22k / +2 | +22k / +2 |
| Town in view at 60 m: triangles / draws | 35k / 14 | 50k / 18 | 90k / 24 | 130k / 28 |
| Town beyond LOD 1 | 2.5k / 2 | same | same | same |
| Fetches: spire stone / building | 2 / 2 | 3 / 4 | 5 / 6 | 5 / 6 |
| Textures added (spire + buildings) | 5.6 MB | 5.6 MB | 22.4 MB | 22.4 MB |
| Geometry added (all sites) | at most 12 MB | same | same | same |
| Awning motion, night windows | on | on | on | on |

If over: first cut High's second blend read, then LOD 0 distance, then loose parts. Never cut silhouettes or the sand line.
Build work stays in steps of at most 4 ms in play, nearest site first; total under 600 ms idle.
Measure with alternating base and branch runs on the same view, best of three, about a minute each: spire foot, town lane, town at 400 m, open dunes (must be unchanged).

## 6. Build order, by visible effect

1. **Sand line and court** (3.3, 3.4 with `createSandPropMaterial`). Removes the pasted plates and the wrong sand colour.
2. **Block builder and joints** (3.1), then **stone surface** (3.2). Removes the toy blocks and the leather.
3. **Planner, keep-out, colliders, height** (4.1, 4.7) with plain boxes, and tests. Settle positions early.
4. **Kit, material, drift grid, the town** (4.3 to 4.5) with LOD 0 to 2 at once; a town without far LOD cannot be judged.
5. **Way-station**, then **lone works** (cheap, and most often seen while riding).
6. **Cliff settlement**, after the rocks track's shapes are settled.
7. **Column ruins** (4.6), **plinth skin**, **runs, repairs, plate** (3.5).
8. Performance pass, night pass, all tests, build, release check.

Gate for each step: capture, open it, compare with the base frame, and write one honest line here. Commit after each step.

## 7. Views (`tools/views/v2-structures.json`)

Use a new `ctx.debug.structures.frame(kind, index, { dist, angle, pitch, eye })` and look beacons up by id, so views survive moved sites.
Pin `ctx.settings.set('quality', ...)` in each view.

| View | Distance | Time | Must show |
|---|---|---|---|
| `v2s-spire-touch` | 1.2 m | 0.33 | Laminae, tool marks on some blocks only, no dashes, no leather |
| `v2s-spire-foot-noon`, `-golden`, `-night` | 5 m, eye 1.6 | 0.5, 0.725, 0.0 (lit) | Uneven courses, soft joints, undercut, windward bank |
| `v2s-spire-steps` | 3 m | 0.4 | Worn treads and threshold, slabs sinking under a ragged sand line |
| `v2s-spire-wake` | play camera at the plate, Ember Reed | 0.6 | The user's bad frame, fixed |
| `v2s-spire-90` | 90 m | 0.72 | One mound, no seam |
| `v2s-town-lane-noon`, `-golden`, `-night` | in a lane | 0.5, 0.72, 0.95 | Plaster over brick, drifts with a cause, dark rooms |
| `v2s-town-door` | 2 m | 0.4 | Lintel, worn sill, depth inside |
| `v2s-town-ride` | 300 m, eye 34 m | 0.7 | Seen from the saddle, streets drowned |
| `v2s-town-far` | 1.5 km | 0.72 | Broken skyline, haze, no popping |
| `v2s-cliff-near`, `v2s-cliff-far`, `v2s-cliff-night` | 25 m, 500 m, 200 m | 0.35, 0.7, 0.0 | Terraces joined to rock, a few warm windows |
| `v2s-station-yard`, `v2s-station-far` | 8 m, 400 m | 0.68, 0.3 | Well, gate, scale |
| `v2s-ruin-dawn` | as `ruin-dawn` | 0.268 | No cones, varied drums |
| `v2s-low-foot`, `v2s-low-town` | 5 m, 40 m, Low | 0.5 | The same shapes and sand line on Low |

## 8. Tests

- `tests/v2-structures-plan.test.js`: same seed gives the same sites; every distance rule in 4.1; no keep-out disc touches a 45 m corridor of any route; at least 60% visibility for town and way-station;
  **run with beacon lists scaled to 0.5, 0.7 and 1.0 of today's distance**, since the sites are changing.
- `tests/v2-structures-kit.test.js`: finite positions, unit normals, winding agrees with normals, triangle limits per LOD, LOD 2 outline within 0.5 m of LOD 1, doors at least 0.95 x 1.9 m, wall feet at least 0.3 m below the sand grid.
- `tests/v2-structures-collide.test.js`: a walker cannot cross a wall at 9 m/s and 30 fps, can pass every door, never drops through a floor or stair; `heightAt` wrap returns the old value outside sites; `rockDistance` wrap is 1-Lipschitz on 2,000 random pairs.
- `tests/v2-structures-drift.test.js`: slopes at most 33 degrees, deposit lies in the lee, no NaN, rim under the terrain.
- `tests/v2-structures-spire.test.js`: course mix, no joint within 0.25 m, triangle limits, niche height and wake plate unchanged, slab tops within 7 cm of the ground, pedestal inside its plan.
- Must still pass: `beacons-*`, `look-beacons-*`, `dressing-*`, `look-terrain-heightfield`, `rocks-*`, `map-*`, `worm-sim-*`, `perf-lod`. Then `npm run build`, `npm run check-release`, and the play-test's ride, wake and dismount steps.

## 9. Not achievable here, and the best substitute

- **Film-grade stone** (scanned, millimetre displacement). Substitute: real geometry for anything over 1 cm, slope maps under that.
- **True light bouncing in rooms.** Substitute: baked AO per vertex, the existing sand bounce, a hand-set darkness inside.
- **High at 60 fps on the integrated GPU.** High is already far over budget there; Auto picks Low or Medium. So shape, sand line and colour must carry the picture on Low; High adds only finer surface.
- **A dense city or walking crowds.** Substitute: one good town, signs of use in the settlement (cloth, jars, lit windows).
- **Sand that fills streets over time.** Substitute: the drift grid, fixed at build.
- **Breaking buildings with the Waker.** Substitute: it steers round them.
- **Sun shadows of a whole town at 1 km.** Beyond the cascades only the baked terrain shadow exists. Substitute: baked AO in LOD 2 and darker lee faces.

## 10. Risks

- Beacon positions, rock formations and light are changing in other tracks. Read sites from data, use only the two scatter calls named in 4.4, and re-judge stone values after the light track lands.
- `scatter.js` exports `planLandmarks`; for the settlement call it before exclusions are set and use only `wrap` formations, which do not depend on them. `scatter.js` does not import `dressing.js`, so `structures/plan.js` may import it; keep it that way round.
- The wrapped `heightAt` is a hot path: profile it first if Low slows down in open dunes.
