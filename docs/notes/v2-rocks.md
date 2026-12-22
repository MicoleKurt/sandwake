# v2-rocks: art direction and build plan

Branch `v2/rocks`, base 890a4c1. Nothing here is built yet. The plan is written for the coder who
builds it and the reviewer who judges it. It follows `docs/specs/v2-rocks-props.md` and
`docs/notes/v2-props.md` (what the last pass built and left open); where they differ, this file wins.

**Bar.** A screenshot of rock, talus, boulders or plants holds up next to the best-looking 3D browser
games at 2 m, 20 m, 200 m and 2 km, at noon, in low sun and at night.

**Short version.** Rock is modelled at two scales only: about 4 m (the mesh) and about 2 cm (the
detail texture). Everything between, which is where sandstone looks like sandstone, is missing or
painted on. The plan fills that gap with one baked wall-relief tile used three ways (shading,
displacement near the camera, block tint), replaces the disc pattern on the talus, rebuilds
boulders as bevelled polyhedra, seats everything in real drift sand, and replaces the plants. The
rock shader is made cheaper first, and that pays for the rest.

## 1. Evidence

Marks used below: **[M]** measured or read directly from code or a capture on this branch;
**[E]** estimate or ceiling, to be measured by the coder.

New captures (High, 1600 x 900, git-ignored `shots/`): `v2r-boulder-2m`, `v2r-bush-4m`,
`v2r-wall-golden-30m`, `v2r-apron-feet-noon`, `v2r-butte-night`. Also read: the v2-props set
(`v2p-butte-face`, `v2p-mesa-far-noon`, `v2p-face-touch`, `v2p-talus`, `v2p-low-camp`,
`v2p-oasis-low`, `lookp-camp-close`, `lookp-buttes-golden`, `lookp-floor-life`).

### 1.1 Numbers

| What | Value |
|---|---|
| LOD 0 mesh cell, 156 m butte | 4.83 m on Low, 4.24 m on High; LOD 1 9.7 m, LOD 2 19.5 m [M] |
| Butte triangles, LOD 0 / 1 / 2 | Low 46.9k / 11.7k / 2.5k; High 58.3k / 10.8k / 2.4k [M] |
| LOD 0 build, one butte, main thread, sliced | 1.75 s Low, 2.06 s High (Node, busy machine) [M]. At the 2.5 ms slice that is about 800 frames before the detail appears |
| Formations | 55 landmarks: 44 buttes, 3 towers, 3 spires, 1 fin, 4 arches; heights 81 to 238 m, median about 158 m [M] |
| Talus apron | 53 m wide (median) in 12 rows, so one row every 4.4 m [M] |
| Rock fragment fetches | wall 19 inside 12 m, 18 beyond; apron up to 27. The same on every preset: the shader has no quality define [M, counted] |
| Ground-cover height error (8 m bilinear grid against the field) | over 5 cm in the air on 11 to 27% of points; 95th percentile 13 to 43 cm; worst 8.9 m beside a butte [M] |
| Rock pavement above the bare field at the camp | 0.14 / 0.23 / 0.35 m (5th / 50th / 95th percentile) [M] |
| Boulder and block triangles | boulder 1280 / 320 / 80, block 720 / 180 / 20, scree 80 / 20 [M] |
| A 1 m block | LOD 0 to 22 m, LOD 1 to 77 m, gone at 455 m [M] |

Frame probe, camera 30 m from the butte at (-1272, -3830), 1600 x 900, Intel UHD, other browsers
running (compare rows within a preset only) [M]:

| Preset | All | Without landmarks | Without boulders | Without ground cover |
|---|---|---|---|---|
| Low, GPU ms | 19.1 (first window 22.7) | 13.4 | no GPU result | 18.2 |
| Medium, frame ms | 48.5 to 51 | 39.3 | 48.6 | 48.4 |
| High, frame ms | 68 to 73 | 57.6 | 66.7 | 65.5 |

Formations cost about 6 ms on Low, 10 on Medium and 12 on High in this view, nearly all of it
fragment work. That is where the budget comes from. Medium and High returned no GPU timer results.

### 1.2 What breaks realism, ranked

| # | What you see | Cause in code |
|---|---|---|
| 1 | **Talus is covered in overlapping pale discs**, the size of plates, with no stones in it. It is the worst thing in any near-butte view (`v2r-apron-feet-noon`, `v2r-boulder-2m`, `v2p-face-touch`) | `rockMaterial.js` `rkTalus` branch: `rkClC` and `rkClast` read the noise texture's alpha, a cellular F1 distance. Thresholding F1 draws circles. The "dome" relief is a gradient of the same circles |
| 2 | **White discs under the bushes**, proud of the sand and casting a shadow | `props/groundCover.js` `bushGeo()`: the "sand tail" is a half ellipsoid 2.2 x 0.9 x 0.22 m in linear (0.74, 0.55, 0.36), sRGB (223, 196, 162). The ground there is linear (0.49, 0.30, 0.14), sRGB (186, 148, 105). It is a placeholder that was never replaced |
| 3 | **The "trees" are bushes with solid green gems** on straight sticks | same function: crowns are `IcosahedronGeometry(r, 0)`. No leaf, no alpha, no real branching |
| 4 | **Walls look like dough** from 2 to 60 m | mesh cell of 4.2 to 4.8 m; surface nets round every corner over one cell; block retreat and shoulders are ramped over `0.9 * cell + 0.3`, about 4 m. Nothing in the shader draws a block, a joint or a break |
| 5 | **Beds look painted on** | the hardness LUT changes colour, varnish and roughness but never the normal: no term in `rkG` comes from hardness. The vertex ledge offset (`uRkLedge`, 7 cm) needs `aRock.w > 0`, and formation walls carry 0 |
| 6 | **Popcorn stucco with a visible repeat** on sunlit walls (`v2r-wall-golden-30m`, red tier) | the "large relief" (`rkBX/BY/BZ`) is one round-lump texture on a 5.1 m tile at slope gain 8 x 3.4 = 27 |
| 7 | **Curls, "eyes" and wood knots** on pale walls (`v2r-wall-golden-30m` left of centre, `v2p-face-touch` top left) | varnish coordinate `rkHc = P.x * Tw.z + P.z * Tw.x + ...` blends world coordinates by the triplanar weights. Here x - z is about 2300 m, so a weight change of 0.01 moves the lookup 23 m: the streaks trace contours of the normal |
| 8 | **Boulders look like clay and vanish into the ground** | icosphere vertices pushed onto planes, then welded smooth normals: no edge is an edge. The dust coat runs to 0.8 m and the blast band to 2.4 m whatever the rock's size, so a block under a metre tall is 50% sand colour all over |
| 9 | **Rock is pasted on the sand**: a ruled line, a sawtooth of dark ticks, smears of another sand colour | the apron ends by plunging to `g - 1.2`, so its edge is a mesh intersection. Apron sand uses the 64 x 64 region colour map, not the terrain's sand look. No drift geometry exists |
| 10 | **Fans have hard flaps and hollow sides** (`v2r-butte-night`, right of centre) | fans joined by `max()` and sampled every 4.4 m |
| 11 | **Plants and stones float; their shadows lie apart from them** (`v2p-talus`, `lookp-floor-life`) | `buildCell` places from a bilinear 8 m grid (1.1) |
| 12 | **No gravel or pebbles on rock or talus** | ground cover uses the bare heightfield, so stones on pavement (0.23 m higher) and aprons (metres higher) are buried under the surface that is drawn |
| 13 | **Camp cairns are faceted** (`lookp-camp-close`) | `props/camp.js` `cairn()`: `IcosahedronGeometry(1, 1)` is not indexed, so `computeVertexNormals()` gives flat facets |
| 14 | **Far mesas are one family**: ruled lines edge to edge, flat tops, the same pale skirt | beds keep full contrast at every distance; one strata section for the whole world with only a few metres of warp; `profileScale` gives every butte the same pedestal |
| 15 | **LOD pops** | the geometry is swapped in one frame; at 650 m a 9.7 m LOD 1 cell means outline errors of about 7 px at 1080p [E] |

How sure: causes 1 to 6 and 8 to 13 are read directly from the code named. Cause 7 follows from the
arithmetic and fits the captures, but was not proved by switching the term off; do that first. Causes
14 and 15 are the most likely reading.

Good, and to be kept: strata palettes, skyline notches and slots, the overall mass of the buttes,
colliders, `skirtSurfaceY` as the single source for apron height, standing height equals drawn
rock, the pavement work.

## 2. Rules

1. **Pay first.** R1 lands before anything that adds cost, with the saving written down here.
2. Ceilings against the probe in 5.2: Low and Medium +5%, High +10%. Ultra follows High's features
   with larger radii.
3. No per-frame allocation. Preallocate buffers and use update ranges. Build work goes through
   `addJob` or the ground-cover slice.
4. One tier define, `RK_Q` (0 to 3), in `rockMaterial.js`; a new define `RK_FORM` for walls. Bump
   `customProgramCacheKey` with every GLSL change. On `quality:change`, update the define and set
   `needsUpdate`, as `sandMaterial.js` does.
5. Take texture gradients outside branches and use `textureGrad` inside them (D3D warning X3595).
6. Anything tall uses `formMaterial`, never `rockMaterial`: the latter has the far terrain shadow
   installed and would shade a wall from its foot.
7. Outward relief stays under 0.3 m below 2.2 m above the ground, so the collider outline holds.
8. Original shapes only. No downloaded assets.

## 3. Build plan, in order of visible impact

### R0. One-hour fixes (commit first)

- Delete the sand tail from `bushGeo()`. The discs are gone the same day; R6 brings a real mound.
- Place ground cover on the drawn ground: `ctx.systems.scatter.groundAt(x, z)` per record instead
  of the bilinear grid (keep the grid for class, slope and dune tests). Clear and refill a cell when
  a formation shape finishes inside it, or its stones stay under the new apron.
- Split the ring so this costs nothing: stones and tufts only in cells within 2 of the camera (25
  cells), bushes, trees and wood in the full ring (225 cells today build all four kinds).
- Varnish coordinate: use the dominant side axis, never a weighted sum of positions.
- Scale the dust coat, blast band and contact band by rock height `h = aRock.z`: dust to
  `min(0.8, 0.3 h)`, blast to `min(2.4, 0.4 h)`, contact occlusion to `min(1.6, 0.5 h)`.

Cost: none per frame; a little more build time per near cell.

### R1. Wall surface: a baked relief tile, real bed relief, fewer fetches

Files: new `rockLook/wallBake.js`, `rockMaterial.js`.

**The tile (`tRkWall`).** 25.6 x 12.8 m. 2048 x 1024 on High and Ultra (1.25 cm per texel, 10.7 MB
with mips), 1024 x 512 on Low and Medium (2.7 MB). GPU bake like `microBake.js`, in 8 strips, one
per job step. RG = slope (gain 4), B = height over 0.9 m, A = cavity.

- Courses 0.35 to 2.6 m thick (log-distributed) that thicken, thin and pinch out along their length.
- Vertical joints per course at 0.8 to 4.5 m, 60% continuing into the next course, leaning up to
  6 degrees. Blocks stand 0 to 0.45 m proud and each face tilts 0 to 7 degrees on its own.
  **Those tilted planes are what makes light break up into blocks.**
- Joint width 0.5 to 6 cm, varying along its length, 40% closed. Corners chipped on 1 in 5 blocks.
- Spalls: on 12% of blocks a shallow concave break 0.4 to 2 m across with one sharp arc.
- Honeycomb weathering in the softest courses only: hollows of 4 to 25 cm, crowded, elongated along
  the bed, thin walls between, covering at most 15% of the tile and none in hard courses.
- Crossbedding: in the thickest course, laminae at 15 to 25 degrees, truncated at its top.
- The bottom and top edges are a parting, so each 12.8 m row can be shifted and mirrored on its own.

**Use.** Horizontal axis = dominant side axis, vertical = `rkSy`. `row = floor(rkSy / 12.8)` shifts
u by `hash(row) * 25.6` m and mirrors half of the rows (flip the slope sign too). No repeat is then
visible vertically, and 25.6 m along a curved wall is hidden by R3 and the broad noise. Where the
two side weights are within 15%, sample both and keep the higher one (height blend, not a cross
fade, so blocks never ghost). This replaces `rkBX/BY/BZ` and `tRkMacro` at 17.3 m on side faces.

**Beds that stand out.** One more fetch of `tRkHard` 0.2 m up the section gives the hardness
gradient. Add `gain * dH/dy` to `rkG.y` (0.25 m of apparent relief, faded where a bed is under 3
px) and darken the 0.4 m under a hard-over-soft contact by up to 45%. Wall-tile amplitude follows
macro hardness: 1.0 in cliff units, 0.35 in soft units, where honeycomb and rounding take over.

**Colour.**
- Block tint from the tile's height plateau: +-9% value, +-3% hue.
- Fresh faces on spalls and on the R3 scars: 20% lighter, 15% more saturated, no varnish, roughness
  0.92.
- Varnish curtains start under ledges, not anywhere: `formationVertexLook` bakes the distance down
  from the nearest overhang (0 to 40 m) into `aRockAO.w` (constant 1 on walls today; under
  `RK_FORM` sandiness becomes a constant). Widths 0.2 to 3 m, 35 to 60% darker, roughness 0.55 to
  0.65, plus thin pale leach lines under soft beds.
- Shadow-side bounce: sand colour x sun colour x 0.2 x `saturate(0.5 - 0.5 * N.y)`, fading over
  60 m of height.
- Beyond 600 m, beds under 0.6 m lose 70% of their contrast.

**Projection and fetches [E]:**

| Tier | Projection | Wall fetches (now 19) | Apron fetches (now 27) |
|---|---|---|---|
| Low | dominant axis; no micro tile, no bed-gradient fetch | 10 | 8 |
| Medium | dominant axis, second axis in the blend band | 13 | 10 |
| High | biplanar, micro tile inside 14 m, one parallax step inside 40 m | 17 | 14 |
| Ultra | High, plus 6-step parallax inside 25 m | 17 to 24 | 14 to 20 |

Up-facing weight under 0.05 skips the top projection on every tier.
Expected saving in the wall view [E]: Low 1 to 2 ms, Medium 1.5 to 3 ms. **Measure it: if Low saves
under 0.5 ms, stop and cut fetches further before R2.**

Pass: `v2r-wall-6m`, `v2r-wall-30m`: separate blocks with lit and shaded sides, beds casting a
shade line, no curls, no visible repeat within 60 m of wall, no moire while the camera moves.

### R2. Talus that is broken rock

Files: new `rockLook/debrisBake.js`, `rockMaterial.js`, `scatter.js` (`apronBump`,
`buildFormationGeometry`), `rockLook/talus.js`, `props/groundCover.js`.

**Shader.** Delete the F1 discs. Bake `tRkDebris` (1024 x 1024, 512 on Low and Medium; 4.8 m tile):
packed **angular** clasts from a jittered power diagram, three size classes (25 to 60 cm, 8 to 20
cm, 2 to 6 cm) filling each other's gaps, each clast a tilted plane with one or two breaks, dark
gaps. RG slope, B height, A gap. Sample at two rotations (0 and 37 degrees, scale 1 and 0.61) and
height-blend by a 9 m noise; Low samples once.

**Grading** by position on the apron, `t` in 0 to 1, written to the unused `aRockAO.y` of apron
vertices: coarse blocky at the wall (0 to 0.3), cobbles and gravel (0.3 to 0.7), gravel sinking
into sand (0.7 to 1). Gullies hold finer, paler material; fan crests hold coarser. Colour: the mean
of the units above, each clast +-15%, one in eight fresh.

**Shape.** 26 rows on High and Ultra, 20 on Medium, 12 on Low, spaced closer at wall and toe. Join
fans with a smooth maximum (radius 1.2 m) and feather their sides over 4 m; no flap can remain.
Keep `skirtSurfaceY` as the only source. The rows also serve LOD 1 and 2 as subsets.

**Real stones.** Instances over the shader so silhouettes break up near the camera:

| | Low | Medium | High | Ultra |
|---|---|---|---|---|
| Collider blocks per formation (`placeTalus`) | as now, up to 340 | same | same | same |
| Extra blocks 0.3 to 1.15 m (`placeTalusExtra`) | 0 | up to 340 | up to 560 | up to 700 |
| Clasts 0.08 to 0.35 m on aprons, within 45 m | 0 | 700 | 1,800 | 2,600 |

Clasts lie in clusters below larger blocks and in gullies, never evenly spread. Sort by size down
the fan: large blocks run out furthest.

Pass: `v2r-apron-feet`: no circle anywhere; stones of at least four sizes; the eye can follow the
grading from wall to sand.

### R3. Real relief near the camera, and fractured form

**R3a. Near skin.** WebGL2 has no tessellation and a finer mesh everywhere is out of reach
(section 6). Instead a displaced shell covers only the wall next to the camera.

- New `rockLook/nearSkin.js`. Take the LOD 0 wall triangles within the radius below, split each
  into n x n, write them to one preallocated mesh, rebuilt as a sliced job when the camera has moved
  12 m. Double buffer: swap when the new one is complete.
- The vertex shader moves each vertex **outward only**, 0.04 to 0.9 m, by the R1 tile height
  (`textureLod` at the mip matching the edge length) x hardness, plus up to 0.5 m for hard beds. The
  base mesh stays behind it: no index surgery, no holes. Draw the skin first so early depth rejects
  the base.
- Displace along a normal averaged by position. Shading normals are split at creases, and moving
  along those would open cracks.
- The offset fades to 0.03 m over the outer 30% of the radius from a live camera uniform, so nothing
  pops, and the same tile shades both surfaces.
- Match the depth material on High and Ultra so blocks shade each other.

| | Low | Medium | High | Ultra |
|---|---|---|---|---|
| Radius | off | 35 m | 55 m | 70 m |
| Split n (edge length) | - | 5 (about 1.1 m) | 8 (0.7 m) | 9 (0.6 m) |
| Triangles, typical wall [E] | 0 | 6k | 34k | 70k |
| Triangle capacity | 0 | 12k | 48k | 96k |
| Casts shadows | - | no | yes | yes |

**R3b. Wall kit.** Instanced pieces give edges, overhangs and shadows the mesh cannot:
`rockLook/wallKit.js`, shapes from R4, `formMaterial`, one pool per shape. Built after LOD 0 from
area-weighted samples of its surface. Pieces: lintel slabs under hard-bed tops (3 to 8 m long, 0.5
to 1.2 m thick, 0.4 to 1.5 m proud), joint blocks (1 to 3.5 m) at block corners, chockstones in
slots, rubble on benches. Each keeps its palette and strata coordinate so beds run through it. At
least 55% of every piece is inside the wall; none may overhang without support.

| | Low | Medium | High | Ultra |
|---|---|---|---|---|
| Pieces per formation | 0 | 140 | 380 | 550 |
| Range | - | 200 m | 350 m | 500 m |

**R3c. Form** (`formationShape.js`; carve inward only, colliders stay):
- Scars: 4 to 10 per butte, flat-backed bites 6 to 20 m wide, 8 to 25 m high, 1 to 3 m deep in cliff
  units, each with a fan below. Freshness per vertex goes into `aRock.w` (walls carry 0, aprons keep
  -1; the ledge test in `rkWorld` must then check `RK_FORM`).
- Detached slabs: 1 to 3 per butte, cut off by a slot at least 3 cells wide.
- Skyline: drop the top one or two units on 30% of formations; tilt caps 1 to 3 degrees.
- Pedestals: vary `profileScale`'s flare 0.15 to 0.5 by seed, so the skirt differs per butte.
- Beds: 1 to 2 degrees of regional dip and folds of 180 to 400 m wavelength, 2 to 5 m high, in
  `strataY` and `rkStrataY` together. The terrain shader does not read these functions [M].

Pass: `v2r-wall-6m` shows parallax and overhang shadow when the camera steps 0.5 m sideways;
`v2r-mesa-200m` shows joint-bounded blocks and at least one pale scar with debris under it.

### R4. Boulders, blocks and pebbles

New `rockLook/stoneShape.js`, pure, returning arrays; `buildRockArchetype` calls it.

- Build a true convex polyhedron by clipping a box with 9 to 16 planes (blocks: three joint
  directions +-12 degrees, plus 3 to 5 breaks). Bevel each edge by clipping it with a chamfer plane
  1.5 to 6% of the size: wide on old weathered edges, almost none on fresh breaks.
- 40% of variants join two or three hulls into stepped, bedded or split rocks.
- Subdivide faces to 0.12 of the size, displace by ridged noise (1.5%), cut 2 to 4 partings along
  the bed on 60% of variants, then crease normals at 35 degrees (`splitCreases` exists).
- Variants: boulder 6, block 5, slab 4, scree 4, pebble 3. LODs share the planes: about 900 / 260 /
  60 / 20 triangles. One more LOD step than now for boulders.
- Beds tilt with the block: one varying carries `dot(localPos * scale, bedAxis) + hash * 128` as the
  strata coordinate. **A fallen block with beds at 40 degrees reads as fallen**; today every
  boulder takes the horizontal band of the height it lies at. Offset the detail lookup by the same
  hash so neighbours differ.
- One or two faces per block are fresh (paler, no varnish), stored as a negative `aRockAO.z`, which
  instanced rocks do not use.
- Varnish on the upper weathered side, sand only on faces within 25 degrees of level, a pale rind on
  worn edges, a damp-dark band of 5 cm at the ground line.
- Camp cairns: `cairn()` uses `stoneShape` instead of the flat icosahedron (`// realism hook`, under
  15 lines; `camp.js` is not in our file list).

Pass: `v2r-boulder-2m`: flat faces, readable broken edges with rounded corners, visible bedding, and
the rock separates from the ground in value by at least 1.3:1.

### R5. Rock sits in the sand

- **Drift wedges** (`rockLook/drifts.js`): one merged strip per formation along the apron toe and,
  where no apron covers it, the wall foot. 6 to 14 m wide, 0.2 to 2.5 m high, longer and higher on
  the lee side of `PREVAILING_WIND`, thin or missing on the windward side, where a scour hollow of
  0.1 to 0.4 m shows gravel. The upper edge dips under the rock along a two-octave noise (9 m and
  1.6 m): the boundary becomes tongues and pockets instead of a line.
- **Use the terrain's own sand:** `createSandPropMaterial` (`sandMaterial.js`) with `placeAt`. Colour,
  ripples and time of day then match by construction. Four pooled materials for the four nearest
  formations; drifts fade out by 500 m.
- **Boulders over 0.8 m:** a small wedge on the lee side, one shared shape, instanced, within 90 m.
  (The sand prop material already handles `USE_INSTANCING`.)
- The apron's own sand term then only fills gaps between clasts, tinted down 8% at its edge.
- Contact: keep `formation-contact` and the blobs; stretch blobs 20% away from the sun; blobs from
  0.4 m on Medium and up. Remove the dark ticks at the toe by fading clast relief to zero over the
  last 1.5 m of the apron.
- The standing height must include drifts: add them to `skirtSurfaceY`, so mesh, stones and feet
  agree. `walkableGroundAt` and `shapeGridAdd` stop at `rOut` today; extend both to the drift's
  outer edge.

| | Low | Medium | High | Ultra |
|---|---|---|---|---|
| Formation drifts, triangles each | 700 | 1.4k | 2.4k | 2.4k |
| Boulder wedges | 0 | 60 | 160 | 260 |

Pass: `v2r-base-contact`: no straight rock-to-sand boundary longer than 3 m, no gap, no dark ticks,
one sand colour.

### R6. Plants

New `props/plants/` (`atlas.js`, `thornTree.js`, `shrubs.js`, `plantMaterial.js`); ground cover keeps
the cells and instancing.

- **Atlas** drawn in code at load, 1024 x 1024 (512 on Low and Medium): four thorn sprays with 3 to 8
  mm leaflets, two dry sprays, two grass heads, bark. RGB bled past the edges; alpha rescaled per mip
  to keep coverage, or crowns thin out with distance.
- **Thorn tree**, 3 variants, 2.8 to 5.5 m: 1 to 3 leaning stems, 5 branching levels with a radius
  law (child = 0.72 x parent), a flattened broken crown, dead lower twigs, exposed root flare.
  A generic desert acacia habit, not a copy of any known tree.
- **Shrubs:** thorn cushion, grey saltbush, bleached dead skeleton; 2 variants each, 0.4 to 1.4 m.
- **Grass:** bunch grass with 30 to 45 curved three-segment blades and seed stalks; dry stalks.
- **Mound:** a low nebkha under one shrub in three, 0.10 to 0.25 m high, slopes under 20 degrees,
  tail downwind. Use the sand prop material, rim 3 cm below the ground. **No light-coloured
  primitive, ever.**

| Plant | LOD 0 | LOD 1 | LOD 2 | High: instances in range |
|---|---|---|---|---|
| Thorn tree | 2,400 tris to 45 m | 650 to 160 m | 90 (crossed crown cards) to 900 m | 60 |
| Shrubs | 520 to 25 m | 140 to 90 m | 24 to 350 m | 500 |
| Grass | 180 to 14 m | 48 to 45 m | 12 to 120 m | 2,200 |

Low: trees only, LOD 1 and 2, up to 40. Medium: 60% of High. Ultra: 140%.

- **Where:** communities, not an even spread. Trees at apron toes, in gullies and wash floors at 0.3
  to 1.5 per hectare in Kessamir and the Narrows, none on open dunes. Shrubs ring drainage; grass on
  the lee of dunes and stones. Zero in the salt pan. Trees get a 0.25 m collider and stay under
  10 m, so the Waker ignores them.
- **Material:** alpha test 0.5, alpha to coverage where MSAA is on (High, Ultra). Crown normals bent
  toward a sphere so the crown shades as one volume. Back light: sun colour x leaf colour x 0.35 when
  the sun is behind the leaf. Bark darker at the base with a dust skirt.
- **Wind:** three levels from `ctx.world.wind`: stem bend, branch sway with a phase per branch,
  leaflet flutter. The gust phase travels across the ground. The depth material uses the same code,
  or shadows stand still.
- Palms (`dressing.js`): only per-palm colour and droop variety, after all of the above.

Pass: `v2r-tree-6m`, `v2r-shrub-3m`: twigs and leaflets, sky holes in the crown, a dappled shadow
joined to the foot, no disc.

### R7. Ground at the player's feet

- Three pebble shapes (60 to 80 triangles inside 12 m, today's 20 beyond). Smooth, faceted and flat.
- Sizes 1.5 to 15 cm, power law, many small. A third half buried. Colour from
  `paletteForRegion`, dusted on top.
- Lag sheets with real edges: density from a two-octave mask, 0 outside, up to 25 per square metre
  in the core within 12 m.
- With R0 they lie on pavement and aprons too: grit in joints and below risers.

| | Low | Medium | High | Ultra |
|---|---|---|---|---|
| Pebbles near (within 12 m) | 0 | 500 | 1,400 | 2,200 |
| Stones to 60 m | 0 | 2,500 | 5,000 | 7,500 |

### R8. No pops

- **Formations:** cross-fade over 0.4 s with complementary interleaved-noise discard, on a material
  variant used only during the fade (discard costs early depth on Intel). Compile it at load. 15%
  hysteresis on the switch distance. Low swaps at once, with hysteresis.
- High and Ultra LOD 1 factor 2.3 and 2.5 -> 1.8 (cells 9.7 -> 7.6 m): about +7k triangles per
  formation at LOD 1.
- **Instances:** each has a stable hash u. Drawn while `u < k(d)`, shrinking and sinking over its own
  short band; k falls from 1 at 45% of the range to 0 at the end. In the vertex shader and the depth
  shader. Remove the scale-to-zero ring.
- **Build in a worker** (last, optional): formation meshing is pure apart from the `three` import in
  `rockMaterial.js`; move the strata LUT code to `rockLook/strataLut.js` and return arrays. The wait
  for LOD 0 would fall from about 14 s at 60 fps to 2 to 3 s [E], and the build would leave the frame. Terrain already
  has the pattern. Do it only when R1 to R7 are accepted.

## 4. Budget per preset

Ceilings [E] for the wall probe (Low 19.1 ms GPU, Medium about 49 ms, High about 70 ms, busy).
Re-measure the base on an
idle machine before starting. If it comes out lower, scale every ceiling and the allowance by the same
ratio: the percentages in section 2 are the rule, the milliseconds are not.

| Item | Low | Medium | High | Ultra |
|---|---|---|---|---|
| R1 shader | **-1.0** | **-1.5** | +0.5 | +2.5 |
| R2 debris and clasts | -0.3 | -0.1 | +0.8 | +1.2 |
| R3 skin and wall kit | 0 | +0.8 | +2.2 | +3.5 |
| R4 boulders | 0 | +0.2 | +0.4 | +0.6 |
| R5 drifts | +0.3 | +0.5 | +0.7 | +0.8 |
| R6 plants | +0.5 | +1.0 | +1.4 | +2.0 |
| R7, R8 | 0 | +0.3 | +0.6 | +0.8 |
| **Net, ms** | **-0.5** | **+1.2** | **+6.6** | **+11.4** |
| Allowed | +0.95 | +2.4 | +7.0 | none set |
| Added draw calls, all passes | 6 | 18 | 34 | 40 |
| Added triangles in view | 15k | 90k | 260k | 420k |
| Added texture memory | 5 MB | 5 MB | 22 MB | 22 MB |

If an item breaks its ceiling, cut in this order: wall-kit range, clast count, skin radius, shrub
range. Never cut R0, R1, R2's shader or R5: they carry most of the picture at the least cost.

## 5. Proof

### 5.1 Views to add in `tools/views/v2-rocks.json`

Copy the build pump and the `obstaclesNear` / `lod === 0` wait from `v2p-butte-face`; a capture taken
before LOD 0 is worthless. R below is the collider radius (246.6 m for this butte on its south side).
Call `ctx.debug.ui.clear()` before the shot: the region title covers the middle of the frame.

| View | Pose | Time | Judges |
|---|---|---|---|
| `v2r-wall-6m` | (-1272, -3830 + R + 6), eye 1.7, pitch 0.25 | 0.40 | R1, R3 near |
| `v2r-wall-30m`, `-golden` | (-1262, -3830 + R + 30), yaw 0.25, pitch 0.22 | 0.50, 0.70 | R1, R3 at gameplay camera |
| `v2r-mesa-200m` | (-1272, -3830 + R + 200), eye 2, pitch 0.12 | 0.36 | R3c, R2 |
| `v2r-mesa-2km`, `-golden` | (550, -2300), yaw 0.18, pitch 0.06, fov 55 | 0.50, 0.72 | skyline, bands, haze |
| `v2r-butte-night` | (-1272, -3830 + R + 60), eye 3, pitch 0.3 | 0.00 | night |
| `v2r-apron-feet` | (-1240, -3830 + R + 12), yaw 1.35, pitch -0.12 | 0.50 | R2, R5, R7 |
| `v2r-base-contact` | apron toe on the lee side, eye 1.7, along the toe | 0.42 | R5 |
| `v2r-boulder-2m` | nearest block of 1.8 to 3.2 m to (-1272, -3600), 2.2 m off its edge | 0.36 | R4 |
| `v2r-tree-6m`, `-low` | nearest thorn tree, 6 m, eye 1.6 | 0.42, 0.72 | R6 |
| `v2r-shrub-3m` | nearest shrub to (-1272, -3560), 3 m, eye 1.4 | 0.42 | R0, R6 |
| `v2r-feet-gravel` | Kessamir floor (-1020, -1480), eye 1.7, pitch -0.6 | 0.40 | R7 |
| `v2r-low-wall`, `v2r-medium-wall` | as `v2r-wall-30m`, preset forced | 0.50 | lower tiers |
| `v2r-walk` | 40 steps of 2 m from (-1272, -3830 + R + 150) toward the wall, every 5th saved | 0.40 | R8 |

Judge each at full size beside its "before". Something that exists in code but cannot be pointed at
in the picture is not done. Keep before captures outside `shots/`.

### 5.2 Frame time

Add `tools/v2r-probe.mjs`: the wall pose above, presets low, medium and high, a 9 s settle, 2.5 s
windows with everything, without `landmark-*`, `rock-*` and `ground-*`, then everything again (the
first and last windows must agree within 10%, or the run is void). About 90 s once LOD 0 is built.
Run base and branch back to back, three times, and keep the fastest. Then
`npm run perf -- --presets low,medium,high --scenes camp,dunes --no-attrib --repeat 3`.

### 5.3 Tests (`tests/v2-rocks-*.test.js`)

1. **Ground cover:** over 2,000 records at five sites, every base is within 3 cm of `groundAt`,
   including on pavement and aprons. No plant geometry has a vertex lighter than the local sand.
2. **Stone shapes:** closed, outward normals, convex parts, unit width, bounds within 4% across LODs,
   at least 6 distinct face directions, deterministic.
3. **Near skin:** never inside the base surface; offset at most 0.9 m, and at most 0.3 m below 2.2 m;
   vertices at one position move together (no cracks); capacity never exceeded; no allocation after
   the first build.
4. **Wall kit:** at least half of each piece inside the wall; none within the collider clearance
   below 2.2 m.
5. **Apron:** largest height step between neighbouring rows under 1.6 m; `skirtSurfaceY` within 5 cm
   of the drawn mesh; drifts included in the standing height.
6. **LUT mirror:** `strataY` and `rkStrataY` agree at 1,000 points after the dip and fold change
   (evaluate the GLSL expression in JS).
7. **Shader text:** fetch count per `RK_Q` within the R1 table; no `Tw`-weighted sum of world
   positions; no F1 threshold in the talus branch.
8. **Tiers:** Low builds no skin, wall kit, shrubs or pebbles; a quality change rebuilds everything
   that depends on the tier.
9. Existing `rocks-*`, `look-props-formations`, `v2-props-*` stay green. `rocks-scatter` expects LODs
   to share a silhouette: keep that true.

Then `npm run build`, `npm run check-release`, and one `npm run playtest`.

## 6. Not achievable on this hardware, and the best substitute

| Wanted | Why not | Substitute |
|---|---|---|
| Centimetre geometry on whole cliffs | the measured butte has over 100,000 m2 of wall; even 0.5 m cells come to about 900k triangles, and WebGL2 has no tessellation or mesh shaders | near skin (0.6 to 1.1 m) + wall kit for edges + baked relief for the rest. Block edges stay softer than a scan beyond about 60 m |
| Scanned-rock variety | no assets by rule, and it would mean downloads | hashed rows, per-block tint and tilt, scars. Someone looking for a repeat will find one eventually |
| Deep parallax everywhere | many fetches per pixel on integrated graphics | 6 steps on Ultra inside 25 m, one step on High, none below |
| Bounced light and soft sky shadowing on cliffs | no real-time GI in budget | baked vertex occlusion + a sand-coloured bounce term |
| Shadows from every pebble and leaf | shadow maps cover 22 m finely on High, one 90 m map on Low | contact blobs, cavity darkening, alpha-tested plant shadows in the near cascades only |
| Real leaves | millions of triangles | alpha cards with bent normals; at under 1 m they still read as cards |
| Thorn trees, gravel and skin on Low at High's quality | the +5% ceiling | Low gets the new shader, the new debris, better boulders, drifts and a few simple trees: the same picture, softer |
| Walking into slots and alcoves | colliders are outlines per angle | unchanged; noted for a later pass |

## 7. Order of commits

R0 -> R1 (record the saving) -> R2 -> R5 -> R3a -> R4 -> R6 -> R3b, R3c -> R7 -> R8. After each:
captures opened and judged, probe on the wall pose, own tests, one commit. **Stop and report if R1
saves nothing or R3a cracks after two attempts**; the fallback for R3a is a larger wall kit.

## 8. For other tracks

- **Camp owner:** `props/camp.js` `cairn()` hook (R4).
- **Terrain owner:** black triangles on the bare heightfield butte at the left of
  `v2r-apron-feet-noon` are the terrain mesh (already reported in `v2-props.md`). We
  use `createSandPropMaterial` (instanced and merged): please keep its interface.
- **Lighting owner:** R1 adds a bounce term on rock only. If a global ground bounce lands, remove ours.
- Hooks in files we do not own: none yet.

## 9. Built so far (branch v3/scene-rocks)

- **R0** in part: varnish on the dominant axis; dust, blast and contact bands scale with the rock.
- **R1**: `rockLook/wallBake.js`, sampled at 1 and 4.3 times its size on cliffs (`RK_FORM`), at 0.4 on
  loose rock. No parallax, no varnish curtains from overhangs, no sand-coloured bounce.
- **R2**: `rockLook/debrisBake.js` with a sand level that rises toward the toe; fans run out smoothly.
  Not built: more apron rows, small instanced clasts.
- **R4**: `rockLook/stoneShape.js`; loose rock has its own tilted beds. Cairns unchanged.
- **Not started**: R3 (near skin, wall kit, scars), R5 drift wedges, R6, R7, R8.

`tools/v2r-probe.mjs`, Low, Intel UHD, two interleaved pairs on a busy machine, median frame of each
2.5 s window: before 20.3 to 23.1 ms, after 16.2 to 20.7 ms. Medium, High and Ultra were not measured.

## 10. Canyon walls of the Narrows (branch v3/canyon)

These walls are the terrain mesh with `sandMaterial.js`, not `rockMaterial.js`. What was wrong:

| Seen | Cause | Now |
|---|---|---|
| Ruled stripes | `bakeStrata` gave each thin bed any palette colour at full contrast; no relief on terrain cliffs | units of 4 to 14 m, colours pulled together, graded contacts; the baked wall relief at 1 and 4.3 times its size |
| Moire | flutes and varnish used the per-pixel normal times world position; one noise read had no gradients, so no mips | dominant world axis, real gradients |
| Black specks | bed colour was read only below one slope limit and mixed by another, so it stayed black between them | both use the same limits |
| Pale bars past 100 m | coarse tile slopes alias the benches | the drawn triangle's normal is blended in on steep rock |
| Dimples in the sand | lag gravel: one round stone per 10 cm cell, lit as a hollow | two sizes of angular stones, clustered, most cells empty, domed outward |
| Teeth and a pink ribbon at the foot | pavement sheet laid up against the wall | no pavement within 4.2 m of a wall (`underCliff`), fallen blocks instead (`cliffFootRubble`) |
| Tall sand spikes against slot walls | a steep triangle from floor to wall lies half over deep-sand texels, so its lower half was painted sand | steep triangle with a corner on rock (`vSwSurf.x`) is rock (`swFace`), with the triangle's slope |
| Pixel speckle on close walls | not the shadow map (still there with it off): derivatives of a world position thousands of metres out are noisy, and so was the triangle normal | derivatives of the camera-relative position |
| Dark or comb-like lines on the bare floor | not the shadow map: joints of the rock floor texture; the parallax march stepped over them at a flat view | march fades out at a flat view, joints mostly sand-filled |

Terrain heights are unchanged. Where the pavement sheet was removed, the standing height is the ground
itself, 0.1 to 0.3 m lower. The terrain now uses all 16 texture units on High and Ultra: a new
sampler there must replace one. Views: `tools/views/v3-canyon.json`.

Low, integrated GPU, 30 m from the wall, two interleaved pairs, median frame: before 14.0 to 14.2 ms,
after 14.4 to 15.0 ms. Medium, High and Ultra were not measured.

Second round (spikes, speckle, floor lines), Low, integrated GPU, 30 m from the wall, two interleaved
pairs: before 14.2 to 15.1 ms, after 14.1 to 14.2 ms. Known and older: on Low at golden hour a few
narrow sunlit patches show on shaded walls.
