# Sand package notes (wp/sand)

Owner files: `src/world/sandMaterial.js`, `textures.js`, `terrain.js`, `terrain.worker.js`, plus new
`textureBake.js`, `textures.worker.js`, `terrainShadow.js`, `terrainShadow.worker.js`,
`terrainShadowCore.js`, `terrainShadowConfig.js`, `halfFloat.js`, `oasisWater.js`; tests
`tests/sand-*.test.js`; views `tools/views/sand.json`.

## What the package does (rounds 1 and 2)

- **Macro normals from the true heightfield.** Each tile ships a `(2n+1)^2` RGBA16F detail texture
  (0.5 m texels near the camera): RG = heightfield slope, B = rock exposure, A = convexity. On steep
  faces (N.y < ~0.7) the normal leans on the interpolated vertex normal, and rock / sand / pavement
  masks follow a 4-tap blurred slope plus world noise, so neither texels nor triangles show on cliffs.
- **Crest-following triangulation** (per-tile index buffers) and, on tiles with >= 2 m vertex
  spacing (never under the player), **crest snapping**: a vertex next to a sharp crest is raised to
  the crest height found within half a spacing, so far silhouettes do not dip into scallops.
- **Ripples (bible 2.3)**: 11.1 cm layer (2048^2 ripple map on High / Ultra, 1024 below) and a 46 cm
  layer at 0.4 of the fine layer's slope, plus a 6 m "dune skin" (Medium+). Parallax: a 3-step
  search through the 46 cm layer on High, one step for the fine layer on Medium. Trough
  self-shadow: 3 taps (High) / 2 taps (Medium) with a crisp 1.2 mm ramp; the 46 cm trough shadow is
  0.3 strength, High only. Where a layer has faded, its mean trough darkening stays, the 46 cm layer
  fades over 0.25-0.9 of its wavelength and wind streaks (2-3 m across) carry to ~200 m: no detail
  horizon. Grain sorting (crests paler, troughs darker, +-11% / +-6%) and a ripple cavity term on
  the ambient make ripples read at noon.
- **Grain layer** near the camera: micro normal and +-6-8% speckle from the grain texture at 0.8 m
  (and 0.15 m on High); glitter densities raised (0.35 / 0.5 per cell).
- **Mid-distance dunes**: 40 m / 170 m / 900 m tone noise at +-10% (170 / 900 m now vertex data),
  tone B in interdune lows (convexity) and on the lee of the dune skin, lit crest rim, concave foot
  darkening, slip faces with 2-4 m wide avalanche tongues (+-18%) and a paler fresh band under the
  brink.
- **Rock ground**: two textures. `rock` (4 m) is slab-surface micro detail only. `rockJ` (19.2 m,
  1024^2) holds three non-orthogonal joint sets (1.5-5 m apart, some open-ended) and slabs stepped
  3-6 cm (connected-component labelling); the shader warps it with the macro field and turns it 0.6
  rad, so no grid repeats. Parallax occlusion through `rockJ` (10 linear + 3 binary steps on High, 4
  on Medium, within ~10 m) with a 3-tap self-shadow; own palette (#9A5E40 .. #C9A983 beds, #8E4B33,
  varnish #573A2E), cavity AO 0.6 on the ambient; sand only in open joints and the lowest slabs.
- **Cliffs**: bed coordinate warped in 3D (2.5 n(0.015 p) + 0.35 n(0.11 p)), laminae with random
  shade per lamina (no regular sine), both side projections blended (no hard x / z switch), hard
  beds as ledges with an overhang shadow under them at high sun, vertical fluting 1-3 m apart.
- **Pebbles**: elliptical stones fully inside their 0.4 m cell (no cut-off AO or shadow lines),
  slope gain 0.2, mid-brown / pale / red palette, contact AO ring and an attached cast shadow.
- **Salt**: crack coverage antialiased by the screen width (always at least ~1 px, never beaded),
  rim slope gain 2.4, blistered crust (macro texture at 2.5 m) with +-4% mottling.
- **Oasis**: new `oasisWater.js` (replaces the flat black disc): two drifting chop layers, Fresnel
  (capped at 0.6) sky reflection from the sky's zenith / horizon colours, sun glint, depth tint and
  opacity from a depth map baked by a terrain worker, so shallows show the sand and the edge is soft.
  Shore: crisp swash line ~0.09 m above the water (AA by screen width, wandering with noise), wet
  albedo x0.55 roughness 0.3 with a sky reflection term, damp ramp x0.8 above it.
- **Streamers**: crest band plus slip-face brink, brighter when backlit; view `sand-streamers*`
  forces wind 0.85. They stay subtle as a surface tint: real spindrift needs particles (see below).

## Shadows (review blocker 2)

- **Terrain casts into the sun shadow map again**: tiles <= 96 m always; tiles up to 384 m when they
  lie toward a sun lower than ~31 deg, inside the shadow box's width, up to 600 m (High / Ultra) or
  280 m (below) along the sun. The cast depth is pushed away from the light along the ray (0.5 m, up
  to 3 m on grazing faces; `sandMaterial` depthMaterial, `castDir` kept current from the `sun`
  light), so the terrain never self-acnes at low sun while anything more than a few metres behind a
  crest falls into its shadow. Everything that receives the shadow map (the Caller, rocks, props)
  is in dune shadow near the player with no setup (`dunes-sunset-low`, `sand-caller-dune-shadow`).
- **`terrain.farShadow.install(material)`**: patches any MeshStandard / Physical / Lambert / Phong
  material (chains existing onBeforeCompile and cache key; handles instancing and skinning) so its
  directional light is multiplied by `sandwakeTerrainShadow(worldPos)`. Use it for objects beyond the
  shadow box. It reads the ground's shadow at the object's xz, right for objects up to a few metres
  tall (not for 100 m buttes; those rely on the shadow map / cascades).
- **`terrain.farShadow.sampleAt(x, y, z)`**: CPU lookup (1 lit .. 0 shadow, includes height above
  ground) for particles and vertex-lit things.
- **Bakes**: one RGBA16F texture per level (RG newest bake, BA previous bake shifted into its rect by
  the worker): 1 fetch inside the near map (the far level is skipped there), far map 768^2 (18.75 m)
  with a B-spline filter on High, bilinear below. Re-bake thresholds TAN_EPS 0.025 / AZ_EPS 0.02 (the
  blend and per-texel extrapolation cover the gap), min interval 0.5 s / 2 s, no re-bake for sun
  motion while a level holds no shadow and the sun is climbing; Low keeps only the far level every 5 s.
  Measured duty cycle at sunset: near 10-18%, far 8-20% of one worker; upload 0.3-2.5 ms per bake
  (`renderer.initTexture`, logged by the perf views).
- Penumbra is at least half a texel of the level sampled; the far level's trust ramp starts one
  texel later.

## Performance (review blocker 1)

Cause found: every tile has its own material instance and three sorts opaque draws by material id
before depth, so the terrain was drawn in random order (heavy overdraw of a costly shader). Tiles
now get a front-to-back `renderOrder` (after other opaque objects). Fetch cuts: macro texture (warp,
40 m noise, streaks, skin in one fetch) replaces four fetches; 170 m / 900 m noise moved to
`aMisc.z/w`; packed A/B shadow bakes; ripple layers, grain, slip tongues, drift lines, trough march,
pebble shadow and glitter only where visible / lit; anisotropy 8x High, 4x Medium, 2x Low.

A/B on this machine (1600 x 900, shared GPU, back to back against a copy of main, terrain cost =
median GPU frame with terrain minus without):

| View | main | this branch |
|---|---|---|
| Medium dunes | 6.4 / 5.3 ms | 7.4 / 7.2 ms, then 6.7 ms with the shorter Medium cast corridor |
| Medium erg | 5.1 / 5.5 ms | 7.1 / 7.0 ms, then 6.5 ms |
| Medium camp (rock, parallax) | 4.9 / 5.3 ms | 7.2 / 6.9 ms |
| High dunes | 5.6 / 5.0 ms | 8.5 / 8.4 ms |

So Medium sand is about 1.15-1.25x main, rock about 1.35x, High about 1.6x (parallax, 2048 ripple
map, POM 13 steps, second grain and glitter layers). Bible budget 4.5 ms is not met on this GPU by
main either. Re-measure on the reference GPU with `sand-perf-*`.

## Contracts kept / added (PLAN 6.2, 6.4)

Kept: `uWakePoints`, `terrain.material.depthMaterial`, `terrain.material.uniforms`,
`terrain.stats.ready`, tile attributes `aSurf`, `aMisc` (layout kept; z / w were 0 and now hold broad
tone noise, y is now the oasis wet *zone* 0..1 within ~0.8 m above the water),
`getTerrainTextures()` keys, `RIPPLE_TILE_M`, `STRATA_REPEAT_M`.

Added: `terrain.farShadow` (`uniforms`, `glsl`, `state`, `install`, `sampleAt`, `setQuality`,
`stats`), `terrain.water` (oasis water), texture keys `macro` and `rockJ`, constants `MACRO_TILE_M`,
`ROCKJ_TILE_M`, `ROCK_H_MIN`, `ROCK_H_RANGE`, terrain uniforms `uSunDirW`, `uRippleAmount`,
`uSwDebug` (1 wet, 2 rock, 3 slip, 4 terrain shadow, 5 crest, 6 concave, 7 steep blend; drawn
unlit), `uSandComp` (see below), `terrain.material.castDir`. The far-shadow uniforms changed
(`uTerrainShadowNear/Far`, `...NearRect/FarRect`, `uTerrainShadowTanA`, `uTerrainShadowSun`,
`uTerrainShadowBlend`); merge `farShadow.uniforms` by reference rather than naming them.

## For the integrator / other owners

1. **Lighting (`wp/lighting`) is a merge precondition for the tone checklist.** With the foundation
   sky the bible albedos read too dark, so `uSandComp` = 1 brightens the terrain albedo by 18% and
   floors the red Emberfall green / blue. terrain.js sets it automatically: 1 when `ctx.world.atmo`
   is absent (foundation sky), 0 when the lighting package's atmosphere exists. After merging
   lighting: set its `EXPOSURE_TRIM` to 1.0 and noon exposure back to 1.2 (its notes item 2: the
   sand albedo now follows the bible), then re-run checklist items 1-6 (noon Y 160-195, lit:shadow
   3-4.5, shadow B/R >= 1.5x lit). Shadow coolness and the lit-to-shadow ratio come from the key:sky
   levels and bounce colour, not from this package.
2. **Lighting merge, shader patch:** sandMaterial replaces `#include <lights_fragment_begin>` with
   `THREE.ShaderChunk.lights_fragment_begin` patched after `getDirectionalLightInfo(...)`; if the
   lighting package patches that chunk globally (cascades), keep that call text so both patches
   apply. Lighting's note 3 (cast tiles <= 128 m, combine `min(cascade, horizon)`) is what this
   package now does (<= 96 m plus the low-sun corridor; horizon term multiplies only the key).
3. **Call `terrain.farShadow.install(material)`** on: the Caller (`riderMesh`), `rockMaterial`,
   `scatter`, `dressing` (it carries its own `farShadowU` system on its branch: replace it with
   this), the worm / Waker materials, `beacons`. Particles (`fx/particles.js`) can use
   `sampleAt(x, y, z)` per emitter or per particle batch.
4. **heightfield / rocks owners:** real ledge geometry is still needed for cliffs and mesas; the
   terrain shader fakes ledges with normals, an overhang shadow and fluting, but the silhouette is
   the heightfield's. The Tharn beach is very flat (slope ~0.03) and Emberfall nearly flat.
5. **shots.mjs owner:** please add a wait on `terrain.stats.ready` plus
   `terrain.farShadow.state.near.busy / far.busy` false. Until then every sand view has a 4.5 s settle
   (7 s total) so captures do not show streaming stand-in tiles.
6. **Particles:** spindrift should be particles; the convexity channel (detail A) marks crests and
   the worker can export crest points per tile if wanted.
7. `getTerrainTextures()` keeps the ripple size of the first call (2048 if the game starts on High);
   switching preset later does not rebake it.

## Views (`tools/views/sand.json`, generated; every view sets its own camera)

Round 1 views plus: `sand-caller-dune-shadow` (acceptance: Caller inside a dune shadow at t = 0.73)
and `-wide`, `sand-noon-1m7`, `sand-morning-0m5`, `sand-topdown-6m`, `sand-topdown-30m-shadow`,
`sand-topdown-200m-shadow`, `sand-camp-topdown-16m`, `sand-streamers` / `-backlit` (wind 0.85),
`sand-ember-dusk-clear`. Perf views print GPU time with / without terrain and the far-shadow bake
stats; keep `sand-perf-restore` last.

## Known gaps

- Medium terrain cost is ~1.15-1.25x main on sand, ~1.35x on rock; High ~1.6x.
- Streamers are only a surface tint; without particles they stay subtle.
- Wet sand and the water are judged on the foundation sky; the water reflection uses the sky's
  zenith / horizon colours, so it will change with the lighting package.
- Far crests at 800 m+ are still polylines at 16 m spacing (no stair-steps or scallops).
- `install()` uses the ground's shadow at the object's xz (fine up to a few metres of height).

## Integration status (integration branch)

1. `uSandComp` is 0: the lighting package is merged (the old test saw no atmosphere because
   the sky is created after the terrain). EXPOSURE_TRIM 1.0, noon 1.2.
2. The cascaded light loop keeps `getDirectionalLightInfo( directionalLight, directLight );`;
   sandMaterial's and install()'s patches both still apply.
3. `ctx.world.farShadow` = `terrain.farShadow`. `install(material, opts)` gained `opts.lift`
   ('origin' or a GLSL expression) and `opts.ground` (uniform) so tall things clear a crest,
   and now hooks the end of the vertex `main()` (rocks and dressing replace
   `<project_vertex>`). Installed on: the Caller (from the feet), small rock / crystal / salt /
   pavement (formations keep the cascades only), beacon stone (from the plinth), Waker body
   (from the sand under each spine node), trail and sand line, dressing props (from each
   instance's origin; mounds as ground; the Ribs' bone excluded). Dressing's rib far-shadow
   strips stay: they cast the ribs, which the terrain bake does not contain.
4. Particles: `sampleAt()` per particle at emission, an eighth refreshed each frame.
5. shots.mjs and playtest.mjs wait for `terrain.stats.ready` and the bakes (`busy` false).
6. Oasis water: dressing's water is kept (planar palm reflections, depth transparency, wading
   rings); `oasisWater.js` is removed. Swapped in for dressing's water under the lighting package, every
   capture rendered fully black (cause not traced), and it lacks the reflections.
7. Texture keys `macro` / `rockJ`: only terrain.js reads terrain textures; nothing else to update.
