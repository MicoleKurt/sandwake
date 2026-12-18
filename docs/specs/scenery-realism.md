# Scenery realism — direction for the terrain-and-sky and rocks-and-props tracks

Owner's request: "make ... scenery [more realistic], act as the best game developer", after
"not 3d enough and realistic". This file is the work order for two coders working at the same
time. It adds to `realism-bible.md` and `target-look.md`; where it is more specific, it wins.

Standing rules (unchanged, repeated so nobody has to look them up):

- All art is generated in code at load time. No downloaded models, textures, photos, fonts or
  audio. Original work only: no names, creatures, costumes, props or designs from any existing
  film, book or game. Leave the Credits line as it is.
- `world.heightAt(x, z)` is a gameplay contract. Region layout, large terrain shape and every
  placed site (camp, beacons, landmarks, ruins, wrecks, cairns, oasis, brine pools, bloom fields)
  stay where they are.
- Do not edit `src/core/quality.js`, `src/world/weather.js`, `src/worm/*`, `src/game/*`,
  `src/ui/*`, `src/audio/*`, `src/player/*`. Neither track needs a line in `src/main.js`: hang new
  modules off a system you already own (see section C).
- Put new work in new files. In existing shared files: small local edits, no reformatting, no
  reordering, no renames. Read the tier from `ctx.quality.name` in your own module.
- Low must not get slower. Medium may cost about 10% more frame time in total: **terrain-and-sky
  may use 6% (about 1.2 ms of the 19-21 ms Medium frame measured on the owner's Intel UHD),
  rocks-and-props 4% (about 0.8 ms)**. High and Ultra carry the full look.
- Bakes run once at load, in a worker or in slices of at most 50 ms on the main thread. No
  per-frame allocations.

What was checked for this document: all 28 reference captures in `integration/shots`, the code
named in each diagnosis, and a numeric probe of `heightfield.js` (results quoted in B1). Items
marked *confirm by capture* are readings of a picture that the owner of the file must confirm
with a debug capture before fixing.

---

## A. Target look

Stated as things a reviewer can see in a capture.

### A1. By region

**Vael Erg (dune sea).** Large dunes with one sharp crest, a smooth windward slope and one slip
face. Between them, corridors that are not dead flat: low rounded swells, darker and coarser
sand on the floor, paler finer sand toward the crests. No line that is not a crest, a shadow
edge or a footprint. From any crest at least four dune ranks are told apart by haze: each rank
paler at its foot than at its top. The horizon is never a ruled line: a low dust band, far
ranges, and rock landmarks stand on it.

**Kessamir Reach (butte country).** Pans of dark lag gravel with pale sand streaks blown across
them along the wind, low sand swells without slip faces, and no drawn outlines. Rock ground
shows as irregular exposures with ragged, sand-lapped edges, never as rectangles. Buttes have a
stepped profile (cliff, slope, cliff), a caprock that overhangs, alcoves in shadow under it,
buttresses and recesses 15-40 m apart, a broken top line, a talus cone covered in blocks of
many sizes, and sand banked on the lee side of the base. Bands of colour vary along their
length and are not ruled with a straight edge.

**Saltglass Pan.** A crust of polygons 1.5-3 m across with raised, whiter ridges (not black
cracks), grey-brown silt stains, larger tone patches 20-60 m across, a faint sheen toward a low
sun. Brine pools have a crusted, stepped rim, shallow tinted edges and a sky reflection.

**Ashen Stair.** Dark basalt steps with crisp, unbroken edges (no saw-teeth, no white ticks),
rubble on the treads, grey sand in the corners of each step.

**Windcut Narrows.** Fluted slot walls, sand floors with ripples only where the wind reaches,
shade that is clearly bluer than the lit rim.

**Tharn Hollow (oasis).** Water with depth: pale sand visible through the shallows, darker
green toward the middle, patches ruffled by wind next to patches that mirror the sky, a damp
dark band and a thin bright edge at the shore, no ripples on the damp sand. Palms differ in
height, lean and age; dry fronds, tufts, reeds and litter stand around them.

**The Ribs.** Bone arcs with sand banked against each foot and a dark contact band on the
sand; scattered bone fragments half buried between the arcs.

**Emberfall Shelf.** Red sand that stays red-brown, never orange: the lit side reads
`#B8734A`-like, the shadow side a dull purple-brown.

**First Camp.** Rock underfoot with relief: stepped slabs, narrow deep cracks with chipped
lips and sand in them, grain and pitting that hold up at 0.5 m. A camp that looks used: a
cloth with folds, seams, patches and dirt, taut ropes of visible thickness, soot-blackened fire
stones, charred wood, varied vessels, a mat, sacks and a water skin, trodden ground.

### A2. By time of day

| Time | What the frame must show |
|---|---|
| Noon (0.5) | Sand is not one colour: floor / slope / crest differ by at least 12% in value and a little in hue. Slopes facing away from the sun are visibly darker. A pale dust band sits on the horizon under a deep blue sky with a few thin high cloud streaks. Sparkles are 1-2 px and few. |
| Morning (0.33) and afternoon (0.66) | Each dune rank is a step paler; far shadows are blue, far lit faces stay warm. Rock faces show their relief: alcoves dark, buttresses lit. |
| Golden (0.71-0.73) | Amber key, long blue-violet shadows, glowing dust low over the corridors toward the sun, cloud streaks lit from below in amber and pink, far ranges as soft silhouettes. Spindrift visible on big crests when backlit. |
| Dusk (0.765) | Sky gradient from ember to violet with dark cloud streaks, a dark land with a clear top line, no painted bright strokes on the sand. |
| Night (0.0) | Ring-lit sand in blue-grey with soft shadows, no white strokes or patches, stars dimmed behind thin cloud, far ranges darker than the sky at the horizon. |
| Dawn (0.255-0.27) | Cool land, warm low sun, haze lying in the lows, long shadows from every stone and tuft. |

---

## B. Diagnosis

Every fault from the reference captures, with its cause in code.

### B1. Winding ribbon lines on dune fields and pans (`dunes-noon`, `rocks-highland-noon`, `lt-noon-contrast`, `rocks-horizon-2km`, `rocks-buttes-golden`)

Root cause, in two parts that multiply each other:

1. **`heightfield.js`, `duneProfile()` as called by `transverseDunes()`**. A dune's footprint is
   tied to its amplitude (windward length `WIND_RATIO * A` = 5.2 A, lee length `LEE_RATIO * A`
   = 2.0 A, so 7.2 A in all) while the cell wavelength is fixed. For the small layers
   (`T3_AMP`, 55 m cells, A = 1-3.5 m; `T1_AMP`, 150 m cells, A = 2.2-4.5 m outside the erg)
   the dune is therefore a narrow kerb in an otherwise dead-flat cell, and it keeps the full
   slope break of a 90 m dune: a 15 degree ramp, a knife crest and a 30 degree slip face.
   Probe (Node, current code; slope along the wind over 0.5 m on a 3 m grid, 600 m squares
   centred on the Kessamir region centre (200, -4700) and on (-300, -700)):
   - Kessamir: ridges 1.2-1.6 m high, about 6 m of ramp and 3 m of slip face, then about 50 m
     flat. 81% of sand samples have slope under 0.02; 2.8% are slip faces.
   - Erg near camp: ridges 2.5-5.7 m high, 20 m ramp, 7 m slip face at slope 0.6-0.7, then
     15-45 m flat. 36% of samples flat.
   The crest line is warped by `0.3 * lambda * N2.simplex(...)`, which gives the winding course.
2. **`sandMaterial.js` + `terrain.worker.js` draw an outline on every such kerb**, whatever its
   size. The worker's convexity (`lap`, detail channel A) is a slope break, which is the same
   0.84 for a 1.2 m kerb and a 90 m dune. The shader then applies, at full strength:
   `swCrest` (tone +0.2, lit rim +12%), `swSlip` (tone +0.25, avalanche tongues at +-18%, fresh
   band +9%, ripples off) and `swConcave` at the toe (tone -0.45, value -8%). Result: bright
   line, hatched band, dark line. At noon the geometry of a kerb changes `N.L` by only 3-8%,
   so nearly all of what is seen is this painted outline.
3. Two things make it worse at middle distance. `lap` is divided by the sample spacing once,
   so on coarse tiles (4-16 m spacing) even gentle swells cross the 0.06 crest threshold; and
   crest snapping (`CREST_SNAP_SPACING`, tiles with spacing >= 2 m) lifts whole vertices to the
   kerb height, turning a 3 m wide kerb into a welt one vertex wide. Kerbs narrower than the
   sample spacing also alias in the detail slopes, which beads the lines.

Not the cause: the macro texture, the strata lines and the far shadow bake.

### B2. Noon sand is one flat cream to the horizon

- `sandMaterial.js` `FRAG_ALBEDO`: tone is `0.55 + noise` with value noises at 40 / 170 / 900 m
  (+-10%). There is no zoning by position on the dune. The only "interdune" signal is
  `swConcave`, a toe line (B1), not an area.
- No coarse lag, no gravel, no mineral streaks; the hashed pebble layer has density 0.012 on
  open sand, which is one pebble per 13 m2.
- Ambient: one `HemisphereLight`, so every face gets the same sky light; corridors between tall
  dunes are not darker than crests.
- Ripples: the same two layers, same direction and strength on every surface (`swRip` is 1
  except on slip faces), which reads as a printed pattern rather than sand (`sand-ripples-golden`,
  `oasis`).
- `sky.js` `FOG_FRAGMENT`: at noon in-scatter is the grey horizon colour, which has about the
  luminance of lit sand, so a kilometre of air removes contrast but adds no colour step. Both
  layers share one in-scatter colour, so distance does not turn blue.

### B3. Hard-edged rectangular red patches on the pans (`rocks-highland-noon`)

`scatter.js` `buildPavementTile()`: a grid cell is emitted when at least two corners have
`rock - sandTop > 0.05`. The patch outline is therefore a staircase of grid cells (1.5 m at
LOD 1, 4 m at LOD 2 on 96 m tiles), with a skirt only on tile borders. The plate surface stands
`PAVE.LIFT` + dome + step above the ground, in the red strata palette, with no blend into the
sand. `BUDGET.*.paveFar` draws these coarse tiles far out, where the edge is seen in plan.

### B4. Empty horizon and clean-gradient sky (every wide capture)

- `sky.js` `SKY_FRAG`: zenith-to-horizon gradient, sun, planet, stars, belt. No cloud of any
  kind, no dust band, no variation along the horizon.
- Terrain ends at `quality.viewDistance` (3.2 km on Low) and is fully hazed there
  (`swFogAir.z`); beyond it there is nothing. The bible's far ring (3.1) and haze sheets (3.2)
  were never built.

### B5. Oversized white sparkles at noon (`dunes-noon`, `lt-noon-contrast`, `sand-oasis-shore`)

`sandMaterial.js` `swGlitter()`: the sparkle size is in metres
(`1 - smoothstep(0.15, 0.45, length(...))` of a 6 mm or 30 mm cell). At 2 m from the camera a
30 mm cell sparkle covers 9 px. Gains of 5 and 3 on an HDR lobe saturate to white and feed the
bloom. The exponent is 600, the bible says 900; densities were raised to 0.35 / 0.5.

### B6. White strokes and patches on the sand, worst at night (`dunes-night`, `lt-noon-contrast`, `sand-oasis-shore`)

`sandMaterial.js`, streamers: `swSand = mix(swSand, swA * (1.35 + 0.5 * swBack), swStreak * 0.85)`.
This is albedo, so it shows under any light, at any wind, as paint. The bible (2.7) allows +8%.
The crest band it uses (`swBrink`) is the ungated crest mask of B1.

### B7. Boxy mesas, ruled strata, flying sheets and holes (`rocks-highland-noon`, `rocks-buttes-golden`, `rocks-horizon-2km`, `rocks-butte-talus`, `sand-cliff-golden`)

- `scatter.js` `profileScale()`: a butte is `(1 - 0.04 * hn)` times one smooth pedestal in
  the lowest third: a near-vertical extrusion of the plan polygon on a single flare. No
  benches, no cliff / slope / cliff steps.
- `formationField()` + `surfaceNets()`: the soft-bed recess is `erosion` (3.5-7.5 m for buttes)
  times `1 - ledgeHardness`, read from the strata LUT at 0.25 m. Beds are 0.3-4 m thick; the
  mesh cell is 1.3-5.5 m at LOD 0 (`FIELD_LOD.quads0 = 10000` for the whole formation), twice
  and four times that at LOD 1 and 2. A hard bed thinner than a cell that stands 3-7 m proud
  is sampled as a few isolated positive values. Surface nets then build paper-thin flanges,
  detached flakes and faces with flipped winding (seen as thin sheets crossing the view and as
  black holes in `rocks-butte-talus`; `sand-cliff-golden` shows the same from close by).
  At LOD 1 and 2 every ledge is below the cell size and vanishes: the far butte is a box.
- Fluting is 0.9-1.2 m deep (`fluteA`): below the cell size, invisible beyond 100 m. There are
  no buttresses at the 15-40 m scale, no alcoves, and the caprock is only a colour
  (`uRkCap`). The top is `topY + 1.5 m` noise with 0-3 pinnacles.
- `rockMaterial.js`: `rkStrataY()` bends beds only with long sines, so band edges are straight
  at any scale a player sees; a bed has one colour along its whole length.

### B8. Smooth talus skirt, no sand at the base, weak contact (`rocks-highland-noon`, `rocks-spire-base`)

- `buildFormationGeometry()`: the apron is a polar grid (12 rows) on `skirtSurfaceY()` with
  one low-frequency `apronBump`. `placeTalus()` puts 60-340 blocks on it, most under 1 m, and
  the instance caps and priorities drop many of them.
- Apron sand comes from `rockMaterial`'s `rkSandAmt` and the 64 px `tRkSand` colour map: a
  different shading model from the terrain (no ripples, no Oren-Nayar, no grazing fade), so the
  apron reads as a pale smooth cone that does not belong to the ground.
- Ground contact: rock-side base AO only. Contact blobs exist for the camp props and nowhere
  else. No sand tail on the lee side.

### B9. Rock up close is flat plastic; cracks are flat dark ribbons; pits are stamped dots (`rocks-closeup`, `rocks-camp-dawn`, `rocks-camp-medium`, `rocks-arch`)

- `rockMaterial.js` `BAKE_FRAG` `rockH()`: micro relief is 12 mm lumps, 3.5 mm cracks and 4 mm
  pits, stored as slope / 8: the detail normal is too weak to shade. Pavement turns the large
  relief down to 15% (`rkFB *= 0.15`). No parallax.
- Pits: `(1 - smoothstep(0.04, 0.2, vp.x)) * step(0.93, vp.z)`: identical round dots at Voronoi
  cell centres, repeating every 2.6 m.
- Joints: the mesh (0.6 m vertices) cannot hold a crack, so the joint is a shallow trough one
  or two vertices wide. On top of it `rkShoulder` darkens a band 0.3-0.6 m wide through the
  occlusion term (up to 38%) and the per-vertex `aRockAO` smears more dark across it. That band is the flat ribbon. The real crack
  line (`rkCrack`, 1-3 cm) is lost inside it.

### B10. Toy-like camp (`rocks-closeup`, `rocks-camp-dawn`)

`scatter.js` `buildCampDressing()`: the cloth is a 22 x 16 grid with a smooth sag and a weave
that fades at 2 m, so from any normal distance it is one flat-shaded sheet. Ropes are 5 mm
tubes (under a pixel). Jars are a lathe profile with vertex colour. The fire ring is nine
stones of one archetype, five grey cylinders and a 128 px ash decal. There are six props on a
76 m wide shelf.

### B11. Water is a flat mirror with a hard shoreline; palms are uniform (`oasis`, `oasis-wide`, `sand-oasis-shore`)

- `dressing.js` `WATER_FRAG`: ripple slope `uRipple = 0.05`, scaled down to 35% by 500 m, so
  the surface is a mirror of a two-colour sky; the body colour is nearly black-green and only
  shows within a metre of the shore; the shore is `smoothstep(0.0, 0.015, depth)` on a depth
  texture, a hard line. No ruffled patches, no shore foam or scum line, no shallow tint.
- Palms: a few variants at one scale; no dead fronds, no undergrowth. Palm frond shadows on
  the ground appear as short detached dark bars (*confirm by capture*: frond shadow LOD or
  cascade bias in `dressing.js`).
- Terrain side: ripples run right up to the water (`swRip` only fades inside the wet band).

### B12. Salt pan (`salt-pan`, `rocks-salt-pan`)

- `sandMaterial.js` salt branch + `textureBake.js` `bakeSalt()`: cracks are drawn dark
  (`vec3(0.16, 0.13, 0.10)`) and read as stitched black thread; ridges have slope gain 2.4 but
  no height, so the crust is flat. No tone patches larger than a polygon.
- `scatter.js` `buildBrinePools()`: a `CircleGeometry` with one flat colour and roughness 0.04,
  and a plain rim ring: a green disc.
- Beacon plinth base on salt shows fan-shaped facets (*confirm by capture*; heightfield
  `plinthRock()` terraces at 0.5 m meeting the salt branch; terrain track).

### B13. Terrain cliffs show saw-teeth and ticks (`rocks-camp-top`, `rocks-mesa-steps`)

The camp shelf, the Ashen steps and the Tharn terraces are heightfield risers drawn by the
terrain grid. A riser that falls between two grid lines is a row of stretched triangles: the
edge is a saw. The white ticks on the Ashen risers are *confirm by capture* (terrain `swAccum`
sand on riser texels, or pavement skirts from `scatter.js`): hide `ctx.systems.scatter`'s
pavement group for one capture to tell which.

### B14. No small-scale life on the ground

Nothing is placed below boulder size except the shader pebbles (B2). `fx/ambient.js` has drift
wisps, crest streamers, dust devils, birds and motes, but streamers pick crests with
`isCrest()` (any 1 m rise, so kerbs qualify) and show little at the default wind of 0.4.

---

## C. Work lists

File ownership is strict. Read anything; edit only your own list.

**TERRAIN-AND-SKY** owns `src/world/sandMaterial.js`, `terrain.js`, `terrain.worker.js`,
`heightfield.js` (within the limits in T1b), `sky.js`, `lightTable.js`, `src/fx/post.js`,
`grade.js`, `shafts.js`, `ao.js`, the sand, salt and macro functions in `textureBake.js`
(`makeRippleHeight`, `bakeRipple`, `bakeGrain`, `bakeMacro`, `bakeSalt`), new files under
`src/world/sky/` and `src/world/terrainLook/`, `tools/views/look-terrain.json`,
`docs/notes/look-terrain.md`, tests named `tests/look-terrain-*.test.js`.

**ROCKS-AND-PROPS** owns `src/world/rockMaterial.js`, `scatter.js`, `dressing.js`,
`glassbloom.js`, `textures.js`, the rock functions in `textureBake.js` (`makeRockHeight`,
`bakeRock`, `bakeStrata`, `worley`, `jitterGrid`), `src/fx/ambient.js`, new files under
`src/world/props/` and `src/world/rockLook/`, `tools/views/look-props.json`,
`docs/notes/look-props.md`, tests named `tests/look-props-*.test.js`.

Shared-file rules:

- `textureBake.js`: add functions only; do not change the channel layout or the constants of an
  existing texture (the other track's shader reads `rock`, `rockJ`, `strata`, `macro`). Prefer a
  new file and your own worker. `bakeAll()` and `textures.worker.js` stay as they are.
- `scatter.js` and `dressing.js` are being edited by the play track (keep-outs, colliders).
  Rocks-and-props changes there must be one-line delegations to new files.
- `fx/ambient.js` exports `makeDustMaterial`, `refreshDustLighting`, `advanceDustFlow`,
  `qualityName` to the storm code: do not change what they do.

**Interfaces between the tracks** (each is built by exactly one track):

| Interface | Built by | Used by | Shape |
|---|---|---|---|
| I1 dune form data | terrain (T1a) | props (P3, P4, P8) | `sampleTerrain()` also writes three fields. `TERRAIN_SAMPLE.form` (metres): amplitude of the dune whose crest or slip face is at this point, 0 everywhere else. `TERRAIN_SAMPLE.relief` (metres): dune height above the sand sheet. `TERRAIN_SAMPLE.pot` (metres): how tall the dunes of this area are, whatever the position on them. Pure, allocation-free, importable in workers and tests. |
| I2 sand look on a prop mesh | terrain (T0) | props (P3) | `ctx.systems.world.terrain.look.createSandPropMaterial({ red, dark, salt })` returns a `MeshStandardMaterial` with the terrain's sand shading, driven by the mesh's own normals. Geometry needs `position` and `normal` only. One shared program (`SW_PROP` define). |
| I3 fog uniforms | terrain (T4) | everyone | `fogUniforms()` returns one more uniform (`swFogAirCol`). Code that merges the returned object needs no change. |
| I4 pavement fade | props (P2) | terrain | none needed: beyond 180 m the pavement mesh sinks under the ground and the terrain shader's own rock path shows. Props tunes its far colour toward the terrain's pavement palette (`#9A5E40` .. `#C9A983`, varnish `#573A2E`). |

If an interface is late, the track that uses it falls back as stated in the item and says so in
its notes.

### C1. TRACK TERRAIN-AND-SKY (ranked by visible gain)

Medium budget for the whole list: +1.2 ms. Per item costs below are estimates for the owner's
Intel UHD at 1600 x 900; they add up to about +0.85 ms on Medium and 0 on Low.

#### T0. Sand look for prop meshes (interface I2) — do first, small

- Build: `SW_PROP` variant of the terrain material. With the define: `swDet = vec4( -vN.x / vN.y,
  -vN.z / vN.y, 0.0, 0.0 )` from the world vertex normal instead of the tile detail fetch;
  `vSwSurf` from a per-material uniform `uPropSurf` (rock 0, salt, red, dark); `vSwMisc =
  vec4(0, 0, 0.5, 0.5)`; `vSwLook = vec4(0, 0, 0.5, 0)`; far terrain shadow as on tiles.
  No wake displacement. Expose on `terrain.look`.
- Tiers: all (it replaces a rock-shader sand path of similar cost). Budget: none of its own.
- Done when: a test mesh placed on a dune cannot be told from the ground around it at noon and
  at golden hour, ripples included.

#### T1. Remove the ribbon lines

**T1a. Masks follow dune size (shader + worker; no height changes; required).**

- `heightfield.js`: have `duneProfile()` leave two more module variables beside
  `profileMask`: the amplitude `A` it was called with, and whether `u` lies in the crest and
  slip zone `[xc - 0.15 * ww, xc + 1.1 * wl]`. In `sampleTerrain()` write:
  - `S.form` = the largest `A` among the layers whose crest and slip zone contains the point
    (times the nesting masks above that layer and `duneAttenuation`); for a star dune, its
    peak height inside its radius; 0 on windward slopes and flats. A small ridge riding on the
    windward slope of a big dune therefore reports its own small amplitude, not the big one.
  - `S.relief = dune - sh`.
  - `S.pot = max(0.8 * lin, t4, t2, t1, star amplitude of the cell) * duneAttenuation` (the
    amplitude inputs of the area, before any profile).
  No height is touched.
- `terrain.worker.js`: keep `form`, `relief` and `pot` in scratch grids next to `H` and `R`
  (no extra heightfield samples). New per-vertex attribute `aLook` (Uint8 x 4, normalised):
  - `x` form gate = `smoothstep(2.0, 6.0, max of form over the 3 x 3 half-spacing samples)`
  - `y` floor = `1 - smoothstep(0.4, 4.0, relief)`, times `1 - rock`
  - `z` height on the dune = `mix(0.5, clamp(relief / max(0.6 * pot, 2), 0, 1), smoothstep(4,
    12, pot))`: 0 at the foot and 1 at the crest among tall dunes, a neutral 0.5 on pans
  - `w` lag gravel amount (T3)
  Crest snapping only where the gate is above 0.5 (no welts from small forms; the existing
  crest-snap test sits among tall dunes and still passes). On tiles with detail spacing
  >= 2 m, take the detail slopes from heights smoothed with a [1 2 1] / 4 kernel in each axis
  (positions unchanged; the existing slope test uses a finer tile and still passes).
- `terrain.js`: add the attribute to the pooled meshes and the buffer recycling.
- `sandMaterial.js`: `swCrest *= gate; swConcave *= gate; swSlip *= smoothstep(0.25, 0.7, gate);`
  drop `- 0.45 * swConcave` from the tone and use the floor term of T3 instead; the lit rim
  becomes `0.08 * swCrest`, the toe darkening `0.05 * swConcave`. Bump the program cache key.
- Tiers: all. Cost: 0 (one more varying). Tile build time +3% at most.
- Done when: `dunes-noon`, `rocks-highland-noon` and `lt-noon-contrast` show no line that is
  not the crest of a dune taller than about 4 m; big crests keep their sharp terminator.

**T1b. Small dunes become swells (heightfield; guarded).**

- In `duneProfile(u, xc, A, lambda)`, for small amplitudes only:
  - windward length `ww = WIND_RATIO * A * kw`, `kw = 1 + KW_GAIN * (1 - smoothstep(1.2, 6, A))`,
    `KW_GAIN` = 1.4 to start, capped so that `ww <= xc`;
  - lee length `wl = LEE_RATIO * A * kl`, `kl = 1 + 1.2 * (1 - smoothstep(2.5, 5, A))`, capped so
    that `xc + wl <= lambda - 0.5` (lee slope 0.26, about 15 degrees, for A <= 2.5 m: no slip
    face; full 30 degrees from 5 m up);
  - crest rounded with a parabola over `+- rc`, `rc = 0.12 * ww * (1 - smoothstep(2.5, 6, A))`;
  - `profileMask` uses the new lengths. Dunes with A >= 6 m are bit-identical to today.
- Optional, same guard: a floor undulation of +-0.3 m (two octaves of `N2.simplex` at 60 m and
  25 m, stretched 2:1 along the wind) multiplied by `1 - smoothstep(0.4, 3, relief)` and by
  `1 - W[saltglass]`, so corridors and pans are not dead flat. The salt pan stays flat.
- Limits (hard):
  - **No height changes by more than 2.0 m.** Keep the old profile as an unexported
    `duneProfileV1` and export `heightAtV1(x, z)` for tests only. New test
    `tests/look-terrain-heightfield.test.js`: over 400 000 points on a jittered grid across
    the chart, `max |heightAt - heightAtV1| <= 2.0`; and the profile of a dune of 6 m or more
    is unchanged (check with direct calls of `duneProfile` and `duneProfileV1`). If it fails,
    lower `KW_GAIN`, do not raise the limit.
  - **Camp and beacon sites must not move.** `chooseBeaconSites()` and `campTop` run with the
    V1 profile (module flag switched after `BEACON_SITES` is frozen), so they are identical
    by construction. Add a pin test with today's seven `x, z` pairs and `FIRST_CAMP.y`.
  - **Every other placed site must not move.** Before changing anything, record with a Node
    script the output of `computeDressingLayout()` (landmarks), the formation specs of
    `scatter.js`, `planBrinePools()` and `bloomFieldsFor()`; the same test asserts identical
    `x, z` after the change. If one moves, lower the gains or mask the change out within 150 m
    of that site (smoothstep), and say so in the notes.
  - All existing tests pass unchanged.
- Caches: nothing that depends on heights is stored between sessions (only `save.js` and
  `settings.js` use `localStorage`; the map survey and the far shadow bake are rebuilt from
  `heightAt` on every load, and saves hold `x, z, yaw` and re-ground the player). So no stored cache
  needs a bump. Do bump: the terrain program cache key (shader text changed) and export
  `HEIGHTFIELD_REV = 2` from `heightfield.js` so any future stored survey or bake can key on it.
  Tell the integrator in `docs/notes/look-terrain.md` that the minimap relief changes slightly.
- Tiers: all (it is the world). Cost: 0.
- Done when: at golden hour the small forms read as low rounded swells with soft shading, not
  as kerbs; Kessamir pans show no slip faces under 2.5 m; the probe in B1 reports under 70% flat
  samples in Kessamir (under 40% with the floor undulation) and under 28% in the near erg, and
  under 0.5% slip-face samples in Kessamir.
- If the pin test cannot be met in two tries: ship T1a alone and report. T1a removes the lines
  at noon; T1b is what fixes the shapes at low sun.

#### T2. Horizon and sky: far ranges, dust band, high cloud

New files `src/world/sky/farRanges.js`, `src/world/sky/skyLayers.js`. `sky.js` gets an import,
one GLSL include, one call in `SKY_FRAG`, merged uniforms and one update call.

- **Far ranges (all tiers).** Three ring strips (two on Low and Medium), camera-centred,
  drawn right after the dome (`renderOrder -999`, no depth test or write), so the terrain
  covers their feet. Each strip: 720 segments around the compass, base at -1 degree, top at
  `elev(az)`. Distances are notional (40 / 60 / 90 km), so there is no parallax and the
  azimuth is fixed in the world.
  - Far layer: `elev = 1.9 deg * (0.25 + 0.75 * ridged(az))`, smooth.
  - Middle layer: `1.4 deg`, two more octaves, jagged.
  - Near layer: `0.9 deg`, flat-topped: `floor`-quantised plateau heights with short vertical
    steps, so it reads as a line of distant mesas.
  - Each layer is multiplied by a gap mask (a 1D noise of period 2 pi through a smoothstep) so
    20-35% of the compass is empty per layer and gaps do not line up.
  - Noise on the circle: `n(cos(az) * k, sin(az) * k)` with the world seed; built once.
  - Colour per layer, in a small `ShaderMaterial`: the sky's own horizon colour at that azimuth
    (`mix(uHorizon, uHorizonSun, pow(mu * 0.5 + 0.5, 6))`) mixed toward a range tone by
    `k = 0.10 / 0.18 / 0.28` (far to near). Range tone, computed per frame on the CPU with no
    allocation: `#8A5A44 * (keyCol * keyE * 0.5 * sunUp + skyCol * skyE * 0.6) / PI`. A per-vertex
    facing term adds +-10% toward or away from the sun. At night the tone goes to `horizon *
    0.6`. Storm: mix to the horizon colour by `uStorm`.
  - Budget: 4.3 k triangles, 1 draw call, under 3% of the screen with about 10 ALU: under
    0.05 ms on every tier.
  - They write no depth, so the sun-shaft mask treats them as sky. They stand under 2.3
    degrees, so this is accepted; check `lookt-golden-west` for a shaft that starts inside a
    range and, if one shows, darken the mask by the range alpha.
- **Horizon dust band (all tiers; ALU only, about 6 operations in the lowest 6 degrees).** In
  `SKY_FRAG` after the gradient: `band = exp(-max(y, 0.0) / 0.03) * uDust`, `sky = mix(sky,
  hor * vec3(1.10, 1.04, 0.94) * 1.08, 0.35 * band)`, plus a second thin layer
  `smoothstep(0.035, 0.02, y) * 0.12` whose strength varies with azimuth by a 1D noise
  (+-40%). `uDust = clamp(betaDust / 1.2e-4, 0.6, 2.0)`. The fog colour stays the plain horizon
  colour so the terrain edge still dissolves without a seam.
- **High cloud (Medium: one layer; High and Ultra: two layers and sun-side lighting; Low:
  none).** Baked once: a 512 x 512 RGBA tile (worker): R streaked fbm stretched 6:1 (cirrus),
  G Worley-fbm puffs, B fine detail, A low-frequency coverage. In `SKY_FRAG`:
  - `p = rd.xz / (rd.y + 0.10)`; `uv1 = p * 0.045 + uCloudOff.xy`; `uv2 = rot(p, 0.5) * 0.11 +
    uCloudOff.zw`.
  - `d = R(uv1) * 0.65 + G(uv2) * 0.35` (Medium: `R(uv1)` only), modulated by `A(uv1 * 0.3)`.
  - `cover = smoothstep(1.0 - uCover - 0.15, 1.0 - uCover + 0.25, d) * smoothstep(0.03, 0.16,
    rd.y)`.
  - Lighting (High+): one more fetch offset toward the sun, `dS = R(uv1 + sunXZ * 0.012)`,
    `lit = clamp(0.5 + (d - dS) * 2.0, 0.0, 1.0)`.
  - Colour: `uSunRad * 0.045 * mix(0.6, 1.0, lit) + (uZenith * 0.6 + hor * 0.4) * 0.9 + uSunRad
    * 0.25 * pow(mup, 8.0)`. The key hue makes it amber and pink at low sun with no extra
    code; after sunset it falls to the ambient term (grey-violet).
  - `sky = mix(sky, cloudCol, cover * 0.75)`; stars and planet are multiplied by `1 - cover *
    0.75`.
  - `uCover = 0.18 + 0.22 * hash(dayIndex)`, eased over a minute at midnight; offsets drift
    along the wind at 2-5% of the tile per minute; everything times `1 - uStorm`.
  - Cost on Medium: 2 fetches on sky pixels above 2 degrees: about 0.25 ms. Low: 0.
- Done when: every wide capture has something on the horizon; clouds are thin, change shape
  across the frame, are brighter toward the sun and never end in a hard edge.

#### T3. Ground zoning and colour (the noon fix)

New file `src/world/terrainLook/groundZones.js` exporting GLSL strings; `sandMaterial.js`
includes them. Data: `aLook` from T1a; `aLook.w` is written here.

- **Lag gravel amount** (`aLook.w`, worker): region weights x zone x pattern.
  Region base: Kessamir 0.7, Ashen 0.6, Narrows 0.5, Ribs 0.35, Tharn 0.3, Erg 0.25,
  Emberfall 0.2, Saltglass 0. Times `floor` (T1a) times `1 - rock`. Pattern: a noise stretched
  4:1 along the wind (`N2.simplex(a / 240, c / 60)` plus one octave), through
  `smoothstep(-0.1, 0.35, n)`: gravel sheets with pale sand streaks between them, edges broken
  by the per-pixel 40 m noise.
- **Shader terms** (ALU, plus one fetch near the camera):
  - Tone: `0.55 + ... + 0.30 * (look.z - 0.5) - 0.35 * look.y` (fine pale sand toward
    crests, coarse darker sand on floors; `look.z` is neutral on pans by construction).
  - Floor colour: `swSand = mix(swSand, swB * vec3(0.90, 0.89, 0.88), 0.5 * look.y)`.
  - Gravel: `g = look.w * smoothstep(0.35, 0.6, 0.5 + 0.5 * swN40 + grainSpeckle)`; albedo
    toward `#7E6A58` (Kessamir, Narrows), `#5E5650` (Ashen), `#8A735C` elsewhere, with 15% of
    cells in varnished red-brown `#6A4636`; roughness 0.95; ripples x `(1 - 0.8 * g)`; the
    hashed pebble density gets `+ 0.5 * g`; within 12 m the grain texture normal is applied at
    3x strength on gravel (Medium+; this is the one extra fetch, taken only where `g > 0.05`
    and the footprint is under 2.5 cm).
  - Heavy-mineral streaks: `dark = smoothstep(0.62, 0.8, swMac.a) * (1 - swSlip) * (1 - look.z)
    * 0.10`, tint `vec3(0.86, 0.84, 0.88)` (dark, slightly violet), on lower windward slopes.
  - Sky visibility on the ambient: `reflectedLight.indirectDiffuse *= 1.0 - 0.18 * clamp(1.0 -
    2.0 * look.z, 0.0, 1.0)` (the lower halves and corridors of tall dunes are darker than
    their crests at noon; no effect on open pans).
- Keep every colour inside the bible albedo table: check that the erg mean stays within 5% of
  `#C2A075` / `#B08456` weighted by area (pick 9 points in `lookt-dunes-noon`).
- Tiers: all for the vertex-driven terms (ALU only, about 20 operations; they replace the
  removed concave terms); gravel near-normal Medium+. Cost: Low 0 measurable, Medium +0.15 ms.
- Done when: at noon, floor, slope and crest are told apart by value and hue from 5 m to 2 km;
  Kessamir pans show dark gravel with pale wind streaks; nothing has a hard or straight edge.

#### T4. Depth in the air

`sky.js` `FOG_FRAGMENT` and a table in new file `src/world/sky/atmoLayers.js` (not in
`lightTable.js` `STOPS`, which tests pin).

- **Two in-scatter colours (all tiers; about 8 more ALU per fogged pixel, no fetch).**
  `swTd = exp(-swTauD * vec3(1.0, 1.04, 1.10))`, `swTa = exp(-swTauA * vec3(0.45, 1.0, 2.2))`,
  `rgb = rgb * swTd * swTa + swInD * (1.0 - swTd) + swFogAirCol.rgb * (1.0 - swTa) * swTd`.
  `swInD` is today's `swIn` (horizon colour, sun side, glow). `swFogAirCol = zenith * 0.55 +
  horizon * 0.45`. The end-of-terrain fade becomes `mix(rgb, swInD, smoothstep(0.8, 0.98, d /
  viewDistance))`. Far shadows turn blue; far lit sand keeps its warmth.
- **Ground haze layer (Medium+; one more `swLayerDepth`, about 12 ALU).** `swFogParams.w` =
  its beta (0 on Low: the branch is skipped), `swFogAir.w` = `1 / H`. `H = 45 m`, base at
  `uFogBase`. Beta by sun elevation: noon 1.2e-4, morning 1.6e-4, golden and dawn 3.0e-4, dusk
  2.4e-4, night 1.5e-4; 0 in storms (the storm fog takes over). It multiplies `swTd`. From a
  crest it leaves other crests clear and veils the corridors; at golden hour it is the glowing
  dust low over the sand.
- **Haze sheets (High and Ultra only; rank last in this item).** New
  `src/world/sky/hazeSheets.js`: 12 (High) / 24 (Ultra) soft horizontal quads 300-800 m wide in
  corridors 0.6-4 km out, alpha <= 0.12, depth-faded over 40 m, lit with `makeDustMaterial`'s
  model re-implemented locally (do not import from `ambient.js` beyond its exports), drifting
  with the wind. 48 triangles at most. Cost: High +0.3 ms.
- Checks (bible 3.1 must still hold for a ground-level horizontal ray at noon on Low; on
  Medium+ the ground layer may lower T at 1 km from 0.87 to 0.78 for rays that stay within 10 m
  of the floor, and must not lower it by more than 0.03 for a ray 60 m above the floor).
- Cost: Low +0 (ALU only), Medium +0.2 ms.
- Done when: `lookt-golden-layers` shows at least four ranks, each paler at its foot;
  `lookt-ridge-noon` shows blue far shadows and no grey veil over the nearest 300 m.

#### T5. Sparkles and streamer paint

- `swGlitter()`: sparkle radius in pixels, not metres: `grain = 1.0 - smoothstep(0.6 * fp, 1.2 *
  fp, distInMetres)` capped at 0.3 cell; exponent 900; gains 3 (6 mm layer) and 1.5 (30 mm
  layer); colour `directLight.color * vec3(1.0, 0.97, 0.90)`; add a facet term that changes
  with the half vector quantised to 2 degrees, so sparkles turn on and off as the camera
  moves instead of sitting still. Target: 20-60 sparkles in frame, each 1-2 px, none beyond
  25 m, none in shadow.
- Streamers on the surface: cap the albedo change at +8% (`mix(swSand, swSand * 1.08, swStreak)`),
  only where the form gate is above 0.5 and wind is above 0.5, and multiply by the key
  light's shadow term so nothing shows at night or in shade. The visible spindrift is the
  particle system's job (P8).
- Tiers: Medium+ (Low has no glitter today). Cost: 0 (same fetch count).
- Done when: no white dot larger than 2 px in `lookt-glitter-noon`; no stroke in `lookt-night`.

#### T6. Ripples that vary

In `sandMaterial.js`, ALU only, from values already in the shader:

- `swRip *= mix(0.25, 1.0, smoothstep(0.25, 0.65, 0.5 + 0.5 * swN40 + 0.4 * swN170 - 0.5 *
  look.y))`: smooth patches without ripples (about a third of the windward area), fewer ripples
  on floors where the coarse sand is.
- Coarse layer on floors, fine layer on slopes: `R2` gain x `(0.6 + 0.9 * look.y)`, `R1` gain
  x `(1.1 - 0.5 * look.y)`.
- Direction follows the form: rotate the ripple frame by `0.35 * macroSlopeAcrossWind` (the
  macro slope component across the wind, clamped to +-0.4 rad) before the warp; ripples bend
  around dune flanks instead of running ruler-straight.
- No ripples on damp sand: `swRip *= 1.0 - smoothstep(0.0, 0.5, vSwMisc.y)` (the 0.8 m band
  above the water).
- Tiers: all. Cost: 0.
- Done when: `lookt-ripples-low` shows rippled and smooth areas, two visible scales, and a
  change of direction across the frame.

#### T7. Salt crust

`textureBake.js` `bakeSalt()` keeps its layout; add `bakeSaltRidge()` in a new file
`src/world/terrainLook/saltBake.js` (1024 x 1024, own worker slice): R ridge height (0-6 cm,
ragged, wider at triple junctions), G cell tone, B blister / pit mask, A silt stain. Polygons
1.5-3 m (16 cells over 32 m), second level 20-60 m tone patches from the macro texture.

- Shader: cracks become pale raised ridges (`#EFEBE2`, value +10%) with a normal from the
  ridge height (gain 3) and a 4 cm parallax step (High; one step on Medium); thin dark line
  only at the very centre, at most 1 px, 30% strength; silt stain `#B9AE9A` x A, strongest
  near the pan's edge (`vSwSurf.y` low); roughness 0.35-0.6 by blister mask; a sheen term so
  the pan brightens toward a low sun.
- Tiers: Low keeps today's branch with the crack colour changed to `#B9AE9A` (no cost);
  Medium+ the ridge texture (1 fetch replaces the macro blister fetch: 0 net).
- Done when: `lookt-salt` shows ridges that catch light on one side and shade the other at
  0.72, and no black stitched lines at 0.4.

#### T8. Crisp terrain cliffs (camp shelf, Ashen steps, Tharn terraces)

`terrain.worker.js`: on tiles with spacing <= 2 m, an interior vertex whose slope is above 1.2
and whose neighbour across the gradient has slope under 0.5 is moved in xz along the gradient
onto the riser edge (search +-0.45 spacing in 8 steps for the largest slope break), then
re-sampled for height, `aSurf`, `aMisc`, `aLook`. Border vertices never move. The detail UV
comes from `position.xz`, so shading follows. The existing tile tests use a dune tile and are
unaffected; add a test that no vertex moves on a tile without cliffs.

- Also find and remove the white ticks on Ashen risers and the fan facets at the salt plinth
  if they are the terrain's (B12, B13).
- Tiers: all (worker time only, about +5% on tiles with cliffs). Cost: 0 per frame.
- Done when: `lookt-camp-rim` and `lookt-ashen-steps` show step edges as clean lines.

#### T9. Grade and post

- `grade.js`: at noon add a gentle S-curve in display-linear (`c = mix(c, c * c * (3.0 - 2.0 *
  c), 0.12)`) and a shadow tint of `(0.97, 1.0, 1.05)`; no change at other hours beyond what
  the picture needs after T2-T4. Keep bible checks 1-9 passing.
- `post.js`: after T5 the bloom threshold can stay; confirm no halo larger than 4 px around a
  sparkle. No new passes.
- Tiers: all (constants only).

Summary of terrain costs: Low 0 ms (ALU-only changes, 4.3 k triangles); Medium about +0.85 ms
(cloud 0.25, gravel normal 0.15, fog 0.2, salt 0, haze layer included, slack 0.25); High about
+1.6 ms.

### C2. TRACK ROCKS-AND-PROPS (ranked by visible gain)

Medium budget for the whole list: +0.8 ms and +90 k triangles on screen. Low: no new draw
calls except where an item replaces an old one, and no new shader work.

#### P1. Formations: sound meshes with a real silhouette

New file `src/world/rockLook/formationShape.js`; `scatter.js`'s `profileScale()`,
`formationField()` and `FIELD_LOD` delegate to it with one-line edits.

- **P1a. Band-limit the field (fixes sheets, flakes and holes).**
  - Hardness for geometry comes from a box-filtered LUT: `hardnessLod(palette, sy, c)` =
    mean of `0.6 * macro + 0.4 * fine` over `+- 1.0 * c` of section height (prefix sums per
    palette, O(1)). The mesh never sees a bed thinner than two cells.
  - Recess = `erosion * (1 - macroLod)` for the 5-25 m units, plus at most `0.6 m * (1 -
    fineLod)` and only when `c <= 1.0`.
  - After meshing: drop connected components under 40 triangles; weld; check winding against
    the field gradient and flip any quad that disagrees.
  - Budgets (`quads0`, `minCell`): Low 10 000 / 1.3 (as today), Medium 16 000 / 1.2, High
    28 000 / 1.0, Ultra 40 000 / 0.9. LOD 1 and 2 keep factors 2 and 4.
  - New test `tests/look-props-formations.test.js`: for six seeds at LOD 0-2, every edge above
    the apron line is shared by exactly two triangles; the field sampled 0.6 cells behind each
    vertex along its normal is inside rock; no component under 40 triangles.
- **P1b. Profile, caprock, alcoves, buttresses, top line.**
  - Profile for `butte` and `tower`: follow the strata section. Cliff-forming units
    (`macro > 0.5`) stand at 82-86 degrees; slope-forming units lie back at 34-40 degrees.
    Two constraints decide where the steps can go:
    1. The radius at and below `baseY + talus + 3 m` equals today's (colliders, keep-outs,
       the apron and their tests depend on it).
    2. A wrapped butte may never be inside `enclosureR` (the heightfield butte under it; the
       existing `max(f, enclosureR - rr)` stays and wins).
    So: on wrapped buttes, cut the single pedestal into two or three benches (risers 4-10 m,
    treads lying back, all inside today's pedestal envelope and outside the enclosure), and
    build the crown above the heightfield butte's top (cap, one slope unit, a second cliff).
    On free formations the whole height above the base follows the section. `fin` and
    `spire` keep their profiles and gain the caprock and top-line work only.
  - Caprock: force the top 6-14 m to a hard unit that overhangs the unit below by 1.5-3.5 m,
    with bays 8-20 m wide cut into its edge by noise.
  - Alcoves: 2-6 per formation in a soft unit directly under a hard one: subtract ellipsoids
    10-30 m wide, 6-15 m high, 3-8 m deep, flat floor, arched roof. On wrapped buttes place
    them only where the wall stands at least their depth outside the enclosure (the crown and
    the buttresses), otherwise the enclosure clips them flat.
  - Buttresses: 6-10 around the perimeter, `R += (3..7 m) * ridgedCos(phi)`, present only
    within cliff units and tapering upward, so benches interrupt them. The existing 0.9-1.2 m
    fluting stays as the fine scale.
  - Top line: 1-3 raised remnant blocks 5-12 m high covering 10-30% of the top, each with its
    own vertical edge; notches where master joints cross the crown; keep the pinnacles.
  - LOD rule: every feature in this list is at least 5 m in its smallest dimension, so it
    survives LOD 1 (cells up to 3 m); LOD 2 must keep the stepped profile and the top line.
- **P1c. Bands that are not ruled** (`rockMaterial.js`, ALU and one existing fetch):
  - Add a warp to `rkStrataY` in the shader and to `strataY()` (same formula in both, they
    must match): `+ 1.0 * vnoise2(p.xz * 0.015) + 0.2 * vnoise2(p.xz * 0.11)`. It depends on
    x and z only and is kept this small because `tests/rocks-strata.test.js` pins "one metre
    up is one metre of section" and "under 1 m of change over 14 m"; both must still pass.
    Geometry and colour stay aligned because both read the same function. Pavement terraces
    (`paveOffset`) shift by up to 0.3 m with it: check the camp props still stand on the rock.
  - Colour along a bed: `rkAlb *= 0.88 + 0.24 * noise(p.xz / 70.0 + bedIndex)`.
  - Cross-bedding in units thicker than 3 m: lamination phase tilted 12-18 degrees in sets
    2-4 m thick.
  - Varnish runs from the caprock lip: raise `rkVarn` within 15 m below a hard unit; pale
    bleach under overhangs.
- Tiers: geometry on all tiers at their budgets; P1c all tiers (ALU). Triangles on screen
  from formations: Low as today, Medium +15 k, High +45 k. Frame cost Medium +0.2 ms.
- Done when: no sheet, flake or hole in `lookp-butte-face` and `lookp-cliff-under`; in
  `lookp-pans-noon` and `lookp-horizon-2km` each butte shows a stepped profile, a dark band of
  alcoves under the cap and a top line that is not straight.

#### P2. Rock ground: no rectangles, real cracks, grain that holds up close

New files `src/world/rockLook/pavementLook.js` (GLSL strings), `src/world/rockLook/microBake.js`.

- **Edges (B3).** In `buildPavementTile()` emit every cell that has any corner with
  `rock - sandTop > -0.3`. The surface already dives `PAVE.TUCK` under the sand there, so the
  visible edge becomes the curved line where it meets the ground. Add 6 cm of noise to the
  tuck depth along the edge so the line is ragged at the scale of a hand.
- **Distance.** Pavement mesh only within 180 m: in the rock vertex shader (pavement define
  only) lower `y` by `0.8 * smoothstep(120.0, 180.0, dist)`. Set `paveFar` to 0 rings beyond
  that on every tier. Farther out the terrain shader's rock path shows (I4). This also removes
  draw calls on every tier.
- **Joints (B9).** Remove the `rkShoulder` AO band and halve the per-vertex AO on pavement.
  Draw the joint in the shader from `rkJoint()`:
  - crack width 1.5-6 cm by `open` and `master`; interior albedo x 0.12;
  - depth by view: `shade = clamp(width / (depth * tan(viewAngleFromNormal)), 0, 1)`, with
    depth 8-25 cm: the floor of the crack is visible only when looking down into it; the far
    wall is lit, the near wall dark;
  - a chipped lip: 3-5 cm either side with a bevel normal and +10% value, broken by noise;
  - sand fill in 60% of open joints, in the sand colour, level 2-6 cm below the lip.
- **Slab steps.** Keep `PAVE.STEP`; give step faces a dark riser (albedo x 0.6 on faces
  steeper than 60 degrees) so slabs read as stacked.
- **Micro detail.** New 1024 x 1024 detail bake (GPU, as today): relief range 4 cm instead of
  1.2; grain at 2-4 mm; irregular pits (ellipses with random aspect 0.4-1, random depth, 30%
  clustered in lines along the bedding, none perfectly round); spall scars with a sharp upper
  edge; hairline cracks at half today's width. Encode slope / 3 instead of / 8. On pavement
  set `rkFB` to 0.5 instead of 0.15. Roughness 0.78-0.95 from the cavity channel so the
  surface does not shine evenly.
- **Parallax (High and Ultra).** 4-step parallax through the detail height within 6 m on
  pavement only.
- Tiers: edges, distance, joints, micro on all tiers (shader cost equal or lower: one AO term
  removed, crack term is ALU); parallax High+. Frame cost Medium 0 to -0.1 ms.
- Done when: `lookp-rock-close` shows cracks with a lit wall and a dark wall, chipped lips,
  sand in some, grain and pits that do not repeat as a visible pattern; `lookp-pans-noon` has
  no straight or stepped rock edge.

#### P3. Talus, boulders, banked sand, contact

New files `src/world/rockLook/talus.js`, `src/world/props/sandBanks.js`,
`src/world/props/contactShadows.js`.

- **Apron relief.** `skirtSurfaceY()` (walkable height, colliders, tests) does not change.
  The apron mesh is lowered between blocks, never raised: `y = skirtSurfaceY - d`, `d` =
  0-0.5 m from Worley cells 2-6 m, deeper toward the toe, so the surface reads as packed
  rubble with hollows and the Caller never wades in it (the existing test holds). Rows 12 ->
  20 at LOD 0 on Medium+. The relief that stands up comes from the blocks.
- **Blocks.** Keep today's block set and its colliders exactly. Add a second, collider-free
  set on Medium+ (twice today's count, so up to 900 per formation in all; Low unchanged):
  sizes 0.3-1.5 m by a power law, denser toward the toe and under joints and chimneys; 5-10%
  of them run out up to 25 m past the apron onto the ground, sunk 30-50%, resting on
  `walkableGroundAt`. Raise the instance caps to match. The existing "no floating blocks"
  test covers today's set; add the same check for the new set.
- **Banked sand (uses I2).** A second mesh per formation, 5-15 cm above the apron, in the
  terrain's sand look: it covers the outer 25% of the apron on the windward side and up to 70%
  of its height on the lee side (azimuth of `PREVAILING_WIND` +-60 degrees), with a noise
  edge; where it ends it dips 10 cm under the rubble so the boundary is the intersection
  line. C columns x 5 rows, at most 3.6 k triangles per formation at LOD 0. Until I2 exists,
  use the rock material with `aRockAO.w = 2` and note it.
- **Contact.** One instanced mesh of flat radial-gradient quads, multiply blend, lifted 3 cm,
  polygon offset, faded out by 250 m: under boulders >= 0.6 m (radius 1.3 x footprint, max
  darkening 0.30), camp props (replaces the `blobs` list), palm trunks, rib feet, ruin blocks.
  For formations: a ring strip along `rOut`, 8 m wide, darkening 0.2. Caps: Low 64 (within
  40 m only), Medium 200, High 500.
- Tiers: Low gets contact quads near the player only; all else Medium+. Triangles Medium
  +25 k; frame +0.25 ms.
- Done when: `lookp-talus` shows blocks from fist size to house size with the big ones low,
  small ones filling the gaps between them and trailing out onto the sand,
  sand lying on the lee side in the same colour and ripple as the ground, and a dark seam
  where rock meets sand.

#### P4. Small-scale ground life

New file `src/world/props/groundCover.js`, created and updated from `createAmbientSystem()`
(three lines in `fx/ambient.js`). Chunked placement (64 m cells, deterministic hash, built in
slices of 2 ms), instanced, distance-culled, no colliders. Keep-outs, all by reading other
systems, never by editing them: `FIRST_CAMP` (30 m), `BEACON_SITES` (22 m),
`ctx.systems.dressing.landmarks` (each one's `r`), glassbloom fields, water, and anything
`ctx.systems.scatter.obstaclesNear` reports within 2 m.

| Kind | Where (rules use I1, `surfaceAt`, region weights, slope) | Geometry | Per 64 m cell | Draw distance |
|---|---|---|---|---|
| Lag stones 3-15 cm | floors and pans (`relief < 1`), gravel regions, near rock | 3 icosphere variants, 20 tris | Medium 300, High 600, Ultra 900 | 60 m |
| Dry grass tufts | floors, dune feet, wadis; none on slip faces, salt or crests | 5-9 crossed blades, 14-22 tris, wind sway | Medium 40, High 90, Ultra 140 | 120 m |
| Scrub bushes 0.4-1.2 m | interdune floors, pan edges, apron toes; each with a 1-3 m sand tail on its lee side (I2 or sand-coloured mound) | branch clusters, 120-200 tris, LOD at 60 m | Medium 4, High 8, Ultra 12 | 400 m |
| Dead wood, bone fragments | Ribs (bone), erg floors (wood), 1 per 3-6 cells | 60-150 tris | <= 1 | 200 m |

- All use `MeshStandardMaterial` with `onBeforeCompile` for sway and the shared fog; receive
  cascaded shadows; cast shadows only within the first cascade (tufts) or always (bushes).
  Install `terrain.farShadow.install()` on them.
- Colours: tufts `#B9A66A` to `#8E7F52`, bushes grey-green `#6F7355` with dry twigs `#7A6650`.
  Nothing saturated green outside Tharn Hollow.
- Low: none. Medium: +45 k triangles, 4 draw calls, +0.25 ms. High: +90 k.
- Done when: `lookp-floor-life` has a readable foreground: stones, a few tufts with shadows,
  one bush with its sand tail; from 300 m the bushes read as dark dots that give scale.

#### P5. First Camp props

New file `src/world/props/camp.js` exporting a builder with the same return shape as
`buildCampDressing()` (`group`, `blobs`, `cloth.uniforms`, `dispose`); `scatter.js` calls it
instead (one import, one call site; the old function stays in place). Same positions, so the
play track's keep-outs hold.

- **Shade cloth.** 48 x 36 grid. Folds as geometry: 5-7 tension folds running from each tie
  point (amplitude 3-6 cm, fading toward the middle), a sagging belly, a rolled hem 2 cm
  thick. Two sewn panels with a seam (raised 3 mm line with stitch dashes in the shader), one
  patch of a different tone, dirt and sun fade toward the hem and along folds, a few tears
  near one corner. Keep the back-lit glow. Sway stays in the vertex shader.
- **Ropes and poles.** Ropes 12 mm with a twist normal, knots at both ends, a wooden toggle
  at each pole top; poles with bark strips and a worn top; stakes hammered at 60 degrees with
  split heads.
- **Fire.** 11-13 stones of three archetypes and mixed sizes, soot on their inner faces;
  three charred logs with cracked charcoal; a wider ash bed with a pale centre; at night an
  ember emissive that breathes (0.6-1.0, 0.3 Hz) and, on High+, one small point light (range
  5 m, no shadow).
- **Vessels and kit.** Three jars of different shapes, one with a cloth lid and cord, one
  cracked; a water skin on a pole; two sacks; a woven mat (2 x 1.2 m) under the cloth; the
  blanket roll kept; a staff and a coil of rope; a small cairn of flat stones. All original
  shapes.
- **Ground.** A trodden zone: fewer ripples and a slightly darker tone within 6 m is a
  terrain matter and out of scope here; instead scatter 30-40 lag stones and a few footprint
  decals around the fire.
- Tiers: all (Low gets the 22 x 16 cloth and no point light). Triangles +9 k near the camp
  only. Cost: under 0.05 ms.
- Done when: `lookp-camp` reads as a used camp at 3 m and at 30 m: folds cast shadows on the
  cloth, ropes are visible lines, the fire place is black and grey, no two vessels match.

#### P6. Oasis water, shore and palms

`dressing.js` `WATER_FRAG` (small edits) and new file `src/world/props/oasisLook.js`.

- **Water.** Ripple slope 0.05 -> 0.09 near, with a wind-patch mask (low-frequency noise
  drifting with the wind) that switches between ruffled and smooth areas; shallow tint: sand
  colour x `exp(-depth * vec3(1.9, 0.9, 0.6))` so the edge is warm, then green, then dark;
  shore: a 20-40 cm soft band (`smoothstep(0.0, 0.25, depth)` on the alpha), a thin line of
  pale scum along it broken by noise; a glitter path toward a low sun from the ruffled
  patches. Low keeps today's shader with only the shore band and tint (ALU).
- **Palms.** Per-instance height 0.75-1.3, lean, crown size; one in five with a skirt of dead
  brown fronds; one in eight dead or broken; fruit clusters on some. Fix the detached frond
  shadows (B11).
- **Shore plants.** Reeds in dense stands with gaps; tufts and low herbs within 15 m of the
  water (greener than P4's), fallen fronds and husks under the palms.
- Tiers: all; plants scale with the existing `BUDGET`. Cost Medium +0.1 ms near the oasis.
- Done when: `lookp-oasis` shows the bed through the shallows, ruffled and smooth water side
  by side, a soft shore, and palms that differ.

#### P7. Brine pools

`scatter.js` `buildBrinePools()` delegates to new `src/world/props/brinePool.js`: an irregular
outline (noise on the radius, +-25%), a stepped crust rim 3-8 cm high in the salt material,
water with the oasis shader's shallow tint in a milky turquoise-grey and the sky reflection,
salt rafts floating at the edge. Same sites and radii.

- Tiers: all. Under 2 k triangles in total.
- Done when: `lookp-brine` is no longer a green disc.

#### P8. Wind made visible

`fx/ambient.js`: streamers pick crests with `TERRAIN_SAMPLE.form >= 6` (I1) instead of any
1 m rise (until I1 exists: require a 4 m drop within 12 m downwind); visible from wind 0.3 (shorter and thinner), full from 0.6; brighter when backlit.
Ground drift wisps: more at low sun on floors. No change to counts on Low; `MAX_STREAMERS`
56 -> 80 on High+.

- Done when: `lookp-streamers` shows spindrift on the big crest and none on small forms.

Summary of props costs: Low about 0 ms (fewer pavement draws, 64 contact quads); Medium about
+0.75 ms and +85 k triangles worst case (butte country with ground cover); High about +1.6 ms.

---

## D. Capture lists

Add these to `tools/views/look-terrain.json` and `tools/views/look-props.json`. Capture a few
at a time, never two runs at once. "Reuse" means the pose is copied from an existing view so
the old capture in `integration/shots` is the "before". Yaw: 0 looks north, 1.57 west, 3.14
south, 4.71 east. Poses marked *new* are starting points: nudge them until the named subject
fills the frame, then freeze them in the JSON and in the notes. `V(...)` stands for
`ctx.debug.rocks.view({...})`; `Q('medium')` for `ctx.settings.set('quality', 'medium')`.

### D1. `look-terrain.json`

| View | Pose | Time | Before | Pass when |
|---|---|---|---|---|
| `lookt-dunes-noon` | reuse `dunes-noon`: x -1350, z -1350, yaw 2.6, pitch 0.3 | 0.5 | `dunes-noon.png` | No winding line anywhere. Floor, slope and crest differ in value. A dust band and far ranges on the horizon; thin cloud in the sky. Sparkles 1-2 px. |
| `lookt-pans-noon` | reuse `rocks-highland-noon`: `V({x:100, z:-2700, eye:70, yaw:0, pitch:-0.06, fov:60})` | 0.5 | `rocks-highland-noon.png` | No ribbons. Pans show dark gravel sheets with pale streaks along the wind. Low swells have no hatched bands. |
| `lookt-ridge-noon` | reuse `lt-noon-contrast`: x -1350, z -1350, yaw 0, pitch 0.22 | 0.5 | `lt-noon-contrast.png` | The valley floor is darker and coarser than the slopes; far shadows are bluer than near ones; no white strokes. |
| `lookt-golden-layers` | reuse `lt-golden-shadows`: x -1350, z -1350, yaw 4.78, pitch 0.16 | 0.72 | `lt-golden-shadows.png` | At least four dune ranks told apart by haze, each paler at its foot. Small forms are soft swells. |
| `lookt-golden-west` | reuse `dunes-golden`: x -1350, z -1350, yaw 0.6, pitch 0.12 | 0.71 | `dunes-golden.png` | Cloud streaks lit amber from below; glowing low dust toward the sun; the stepped kerbs on the right are gone. |
| `lookt-sunset` | reuse `dunes-sunset-low`: x -900, z 600, yaw 1.6, pitch 0.02 | 0.745 | `dunes-sunset-low.png` | Clouds dark against ember sky near the top, lit near the sun; land has a clean top line. |
| `lookt-night` | reuse `dunes-night`: x -1350, z -1350, yaw 0.6, pitch 0.12 | 0.0 | `dunes-night.png` | No white strokes or patches on the sand. Stars dimmer behind cloud. Far ranges darker than the sky. |
| `lookt-horizon-2km` | reuse `rocks-horizon-2km`: `V({x:-20, z:-75, eye:1.8, yaw:0.05, pitch:0, fov:50})` | 0.66 | `rocks-horizon-2km.png` | No tyre-track lines on the middle ground; a pale band behind the buttes; far ranges visible between them. |
| `lookt-glitter-noon` | *new*: `V({x:-1350, z:-1350, eye:1.6, yaw:2.6, pitch:-0.45, fov:60})` | 0.5 | crop of `dunes-noon.png` | No sparkle larger than 2 px; fewer than 60 in frame; none in the Caller's shadow. |
| `lookt-ripples-low` | *new*: `V({x:-1344, z:-1372, eye:0.6, yaw:1.9, pitch:-0.08, fov:60})` | 0.72 | `sand-ripples-golden.png` | Rippled and smooth patches; two ripple scales; direction changes across the frame; troughs in shadow. |
| `lookt-salt` | reuse `salt-pan`: x -4083, z 382, yaw 1.2, pitch 0.1 | 0.4 | `salt-pan.png` | Polygons 1.5-3 m with raised pale ridges; no black stitched lines; tone patches larger than a polygon. |
| `lookt-salt-low` | same pose, yaw 1.9 | 0.72 | none | Ridges lit on one side and shaded on the other; sheen toward the sun. |
| `lookt-oasis-shore` | *new*: `V({x:3900, z:-3690, eye:1.2, yaw:1.57, pitch:-0.05, fov:60})` | 0.6 | `sand-oasis-shore.png` | No ripples on the damp band; no straight white streaks; sparkles small. |
| `lookt-camp-rim` | reuse `rocks-camp-top`: `V({x:0, z:0, eye:40, yaw:0.3, pitch:-1.0, fov:70})` | 0.36 | `rocks-camp-top.png` | Cliff edges of the shelf are clean lines, no saw-teeth. |
| `lookt-ashen-steps` | reuse `rocks-mesa-steps`: `V({x:3740, z:-1050, eye:1.7, yaw:-1.2, pitch:0.05, fov:60})` | 0.33 | `rocks-mesa-steps.png` | Step edges unbroken; no white ticks. |
| `lookt-sky-east` / `-south` / `-west` / `-north` | *new*: `V({x:0, z:0, eye:3, yaw:4.71 / 3.14 / 1.57 / 0, pitch:0.2, fov:75})` | 0.5 and 0.72 | none | Cloud shapes differ between the four; no repeat visible; ranges and gaps differ; nothing ends in a hard edge. |
| `lookt-medium-dunes` | `lookt-dunes-noon` pose + `Q('medium')` | 0.5 | `sand-perf-medium-dunes.png` | Same content as High except cloud lighting and haze sheets. |
| `lookt-low-dunes` | `lookt-dunes-noon` pose + `Q('low')` | 0.5 | `lt-perf-low.png` | No ribbons, zoned colour, far ranges and dust band present; no cloud; nothing broken. |
| `lookt-lod-a` / `lookt-lod-b` | *new*: x -1350, z -1350 and x -1320, z -1380, both yaw 2.6, pitch 0.2 | 0.5 | none | The same distant dunes look the same in both: no mask, tone or line appears or vanishes between the two positions. |

### D2. `look-props.json`

| View | Pose | Time | Before | Pass when |
|---|---|---|---|---|
| `lookp-pans-noon` | reuse `rocks-highland-noon` (pose above) | 0.5 | `rocks-highland-noon.png` | No rectangular or stair-edged rock patch. Buttes show a stepped profile, alcoves in shadow under the cap, a top line that is not straight, block-covered talus, banked sand on the lee side. |
| `lookp-buttes-golden` | reuse `rocks-buttes-golden`: `V({x:550, z:-2300, eye:2, yaw:0.18, pitch:0.06, fov:55})` | 0.72 | `rocks-buttes-golden.png` | Buttresses lit, recesses and alcoves dark; bands vary along their length. |
| `lookp-horizon-2km` | reuse `rocks-horizon-2km` (pose above) | 0.66 | `rocks-horizon-2km.png` | At 2 km each butte still has steps and a broken top; foreground rock has deep narrow cracks, not flat ribbons. |
| `lookp-butte-face` | reuse `rocks-butte-talus` (copy its `js`) | 0.36 | `rocks-butte-talus.png` | No sheet, flake, tear or black hole. Ledges are solid. Fluting and a buttress visible. |
| `lookp-cliff-under` | reuse `sand-cliff-golden` (x 1246, z -4075; copy its `js`) | 0.7 | `sand-cliff-golden.png` | No floating flap or floating boulder; overhangs are thick and closed. |
| `lookp-talus` | *new*: `const a = ctx.debug.rocks.near(-1272, -3830, 'butte')[0]; const yaw = 3.6; V({x: a.x + Math.sin(yaw) * (a.r + 90), z: a.z + Math.cos(yaw) * (a.r + 90), eye: 2, yaw, pitch: 0.12, fov: 60})` | 0.4 | `rocks-spire-base.png` (nearest match) | Blocks of many sizes, large ones low and beyond the toe; sand on the lee side matches the ground; dark contact seam. |
| `lookp-rock-close` | reuse `rocks-closeup`: `V({x:2, z:-2, eye:1.3, yaw:0.5, pitch:-0.65, fov:60})` | 0.3 | `rocks-closeup.png` | Cracks narrow with a lit and a dark wall and chipped lips; some hold sand; pits irregular; surface has grain; no even shine. |
| `lookp-camp` | reuse `rocks-camp-dawn`: `V({x:3, z:3, eye:1.7, yaw:0.47, pitch:-0.12, fov:60})` | 0.262 | `rocks-camp-dawn.png` | Cloth with folds, seam, patch and dirt; ropes visible; fire place black and grey with varied stones; vessels differ; mat, sacks, water skin present. |
| `lookp-camp-medium` | reuse `rocks-camp-medium`: `Q('medium'); V({x:8, z:10, eye:1.7, yaw:0.2, pitch:-0.08, fov:60})` | 0.3 | `rocks-camp-medium.png` | Same reading at Medium; rock cracks still deep. |
| `lookp-camp-night` | `lookp-camp` pose | 0.0 | none | Embers glow; nothing else self-lit. |
| `lookp-arch` | reuse `rocks-arch` (copy its `js`) | 0.4 | `rocks-arch.png` | Ground slabs stepped with dark risers; no dotted pit pattern; arch has a contact shadow. |
| `lookp-floor-life` | *new*: `V({x:-1290, z:-1420, eye:1.5, yaw:2.6, pitch:-0.15, fov:60})` (a corridor floor near the dune views) | 0.68 | none | Stones, tufts with shadows and at least one bush with a sand tail in the foreground; bushes as dark dots at distance. |
| `lookp-oasis` | reuse `oasis`: x 3491, z -3433, yaw 5.5, pitch 0.1, `js: ctx.debug.dressing?.finish?.()` | 0.66 | `oasis.png` | Bed visible in the shallows, ruffled and smooth water, soft shore with a pale line, palms differ, frond shadows continuous. |
| `lookp-brine` | reuse `rocks-salt-pan` (copy its `js`) | 0.4 | `rocks-salt-pan.png` | Irregular pool with a stepped crust rim, tinted shallows and a sky reflection. |
| `lookp-streamers` | *new*: x -1372, z -1328, yaw 1.9, pitch 0.1, `js: ctx.debug.wind(0.7)` | 0.72 | `sand-streamers-backlit.png` | Lit spindrift along the big crest; none on small forms. |
| `lookp-low-pans` | `lookp-pans-noon` pose + `Q('low')` | 0.5 | none | Formations sound (no sheets), no rectangles; fewer blocks, no ground cover; nothing broken. |
| `lookp-lod-a` / `lookp-lod-b` | *new*: `V({x:100, z:-2700, eye:2, yaw:0, pitch:0.03, fov:50})` and the same from z -2560 | 0.5 | none | The same butte keeps its outline between the two; pavement does not appear or vanish as a patch. |

A reviewer fails any capture, in either list, that shows: a straight or grid-aligned edge in
natural ground; a line on sand that is not a crest, shadow, footprint or ripple; a repeat of
any pattern visible as a pattern; an object without a contact shadow; pure white or pure black
areas larger than 4 px outside the sun, embers and beams.

---

## E. Traps

- **Tiling.** Every baked tile is used at two scales that share no common factor, and one of
  them is rotated or warped. Cloud layers: 0.045 and 0.11 with a 0.5 rad turn. Gravel: world
  hash for placement, texture only for normal detail. Look for repeats in the top-down and the
  low-sun captures, where they show first.
- **Noise that swims.** Every noise on the ground or on rock is a function of world position.
  Never of view position, screen position or camera-relative coordinates. The sparkle twinkle
  uses the half vector only to switch world-fixed facets on and off. Far ranges and clouds are
  fixed to compass azimuth and to a drifting world offset, never to the view.
- **Over-saturated orange.** Sand stays inside the bible table (`#C2A075`, `#B08456`,
  `#B8734A`, `#9A5536`). At golden hour the key light supplies the warmth; do not also warm the
  albedo or the grade. Check: no lit sand pixel with saturation above 0.55 at 0.72; rock at
  noon no redder than `#A9552F`.
- **Haze that flattens everything.** The ground haze is 45 m deep and belongs to the lows.
  Nothing within 300 m may lose more than 6% contrast at noon. If a ridge 1 km away has less
  than 75% of its near contrast at noon from a crest, the haze is too strong. Do not raise the
  table's `betaDust`.
- **Cloud that looks painted.** Coverage under 40%, alpha at most 0.75, soft thresholds, light
  from the sun's side, slow drift, fade out below 4 degrees, different shapes in each compass
  quarter. No hard-edged puff, no cloud brighter than 2.2 times the zenith at noon, no cloud
  that keeps its exact shape for a whole day.
- **Popping.** Masks from `aLook` are broad by construction; check `lookt-lod-a/b`. The
  pavement sinks over 60 m rather than switching off. Ground cover fades by scaling to zero
  over the last 15% of its range. Formation LODs come from one field: after P1 check that the
  caprock overhang does not vanish between LOD 0 and 1. Cloud cover changes over a minute.
- **Low tier cost.** Allowed on Low: constant and ALU-only changes inside code that already
  runs, vertex data, the far ranges (4.3 k triangles), 64 contact quads, fewer pavement draws.
  Not allowed on Low: any new texture fetch in the terrain or sky shader, any new pass, ground
  cover, haze sheets, cloud, point lights. Gate with the existing `SW_Q` define, a uniform that
  is 0 on Low inside a branch, or by not creating the object.
- **Heights.** Any change in `heightfield.js` goes through the three tests of T1b first. Never
  tune the look by editing amplitudes or wavelengths in the tables at the top of the file.
- **Thin geometry.** Any field feature thinner than two mesh cells will tear. Filter the input
  to the cell size (P1a) instead of raising the triangle count to chase it.
- **Seams between the tracks.** Sand on rock props must use I2 or it will not match after T3
  changes the ground colour. Rock ground beyond 180 m is the terrain's: keep the two palettes
  within 8% of each other at the hand-over distance.
- **Shared files.** `scatter.js`, `dressing.js` and `sandMaterial.js` are being edited by other
  tracks. One-line delegations, new files, no moved code.
- **Night and storms.** Every albedo trick must be checked at 0.0 and in `lookt-night`: paint
  shows at night. Clouds, far ranges and haze layers fade with `uStorm`; storms themselves are
  not ours.

---

## F. Order of work and hand-over

1. Terrain: T0 (interface), T1a, then captures. Props: P1a, then captures.
2. Terrain: T2, T3, T1b. Props: P2, P1b.
3. Terrain: T4, T5, T6. Props: P3, P4, P5.
4. Terrain: T7, T8, T9. Props: P6, P7, P8, P1c.

Each track writes `docs/notes/look-<track>.md`: what was built, what was left out and why,
measured or estimated cost per tier, every interface it exposes or uses, and anything the
integrator must do at merge. `npm test` and `npm run build` pass before every commit.
