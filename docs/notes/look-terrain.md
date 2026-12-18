# look-terrain: scenery realism pass (terrain and sky track)

Work order: `docs/specs/scenery-realism.md`, section C1. Branch `look/terrain`.
Captures: `tools/views/look-terrain.json` (`npm run shots -- lookt-...`).

## What was built

| Item | State | Where |
|---|---|---|
| T0 / I2 sand look on prop meshes | done | `sandMaterial.js` `SW_PROP` variant, `terrain.look.createSandPropMaterial({ red, dark, salt, x, z })`, `terrain.look.sampleLook(x, z, out)` (`terrainLook/propLook.js`) |
| T1a masks follow dune size | done | `heightfield.js` (I1 fields), `terrain.worker.js` (`aLook`), `terrain.js`, `sandMaterial.js` |
| T1b small dunes become swells | done, with deviations (below) | `heightfield.js`, `terrainLook/siteGuards.js` |
| T2 far ranges, dust band, high cloud | done | `sky/farRanges.js`, `sky/skyLayers.js`, `sky/cloudBake(.worker).js`, `sky.js` |
| T3 ground zoning and colour | done | `sandMaterial.js` (GLSL inline, not a separate `groundZones.js`), worker `aLook.w` |
| T4 two in-scatter colours + ground haze | done; haze sheets NOT built | `sky.js` `FOG_FRAGMENT`, `sky/atmoLayers.js` |
| T5 sparkles and streamer paint | done | `sandMaterial.js` |
| T6 ripples that vary | done | `sandMaterial.js` |
| T7 salt crust | done in a cheaper form (no new bake; analytic ridge, see review round 1) | `sandMaterial.js` salt branch, `textureBake.js` `bakeSalt()` |
| T8 crisp terrain cliffs | done (vertex sliding); ticks / plinth facets not investigated | `terrain.worker.js` |
| T9 grade | done | `grade.js` (`contrast`), `post.js` (`uContrast`) |

### Interfaces

- **I1** `TERRAIN_SAMPLE.form` / `.relief` / `.pot` (metres), plus `.lag` (lag-gravel region
  weight 0..1). Pure, allocation-free. `form` uses the V1 crest / slip zone lengths.
- **I2** `ctx.systems.world.terrain.look.createSandPropMaterial({ red, dark, salt })` returns a
  `MeshStandardMaterial`; geometry needs `position` and `normal` (instancing supported). One
  shared program (`SW_PROP`), `uPropSurf` / `uPropLook` / `uPropNoise` per material. With `{ x, z }`
  (or `material.userData.placeAt(x, z)`) the prop takes the ground look at that point:
  floor, height on the dune, gravel, tone noises, salt / red / dark; explicit `red`, `dark`,
  `salt` override the ground. No wake displacement; faces never
  turn to rock however steep. Checked with test mounds (`lookt-prop-sand-golden`): same
  colour and ripples as the dune around them.
- **I3** `fogUniforms()` returns `swFogAirCol` too. `swFogParams.w` (ground haze beta) and
  `swFogAir.w` (1 / 45 m) were "unused" slots and are now set every frame by the sky.
  Debug: `ctx.world.atmo.hazeScale = 0` turns the ground haze off.

## Files touched

New: `src/world/sky/{farRanges,skyLayers,cloudBake,cloudBake.worker,atmoLayers}.js`,
`src/world/terrainLook/siteGuards.js`, `tools/look-terrain-sites.mjs`,
`tools/views/look-terrain.json`, `tests/look-terrain-{heightfield,sky,tiles}.test.js`,
`tests/fixtures/look-terrain-sites.json`, this file.

Edited (all owned by this track; listed for the merge):

- `src/world/sandMaterial.js`. **The wake block (`VERT_NORMAL` loop, `DEPTH_WAKE`, depth
  material) is textually unchanged.** Additions: `VERT_PARS` (attribute `aLook` /
  `uPropSurf` under `#ifdef SW_PROP`, varyings `vSwLook`, `vSwNW`), a `#ifdef SW_PROP` block
  appended *after* the wake loop in `VERT_NORMAL`, `VERT_BEGIN` (`vSwLook`, prop defaults),
  `FRAG_PARS` (varyings, new `swGlitter`), many local edits in `FRAG_ALBEDO` (gate, zoning,
  gravel, ripples, streamers, salt), `FRAG_LIGHTS` glitter gains, `FRAG_AO` sky visibility,
  `makePropMaterial()`, `createSandPropMaterial` in the returned object, program cache key
  `sandwake-terrain-5` (and `sandwake-terrain-prop-5`). Debug modes 8 gate, 9 floor,
  10 height on dune, 11 gravel.
- `src/world/terrain.js`: three small edits (attribute `aLook`, its buffer recycling, `look`).
- `src/world/terrain.worker.js`: scratch grids, `aLook`, smoothed coarse slopes, gated crest
  snapping, T8 cliff pass, `look` in the buffers and transfer list.
- `src/world/heightfield.js`: I1 fields, `HEIGHTFIELD_REV = 2`, V2 dune profile, site guards,
  `heightAtV1()` / `duneProfilePair()` (tests only).
- `src/world/sky.js`: imports, `fogAirCol`, fog chunk (two colours, ground haze), `SKY_FRAG`
  (dust band, clouds), dome `defines`, ranges and layers creation / update / dispose.
- `src/fx/grade.js`, `src/fx/post.js`: noon S-curve (`contrast` / `uContrast`).
- Not touched: `quality.js`, `weather.js`, `worm/*`, `game/*`, `ui/*`, `audio/*`, `player/*`,
  `main.js`, `scatter.js`, `dressing.js`. (`textureBake.js`: only `bakeSalt()`, review round 1.)

Integrator: **the minimap relief changes slightly** (small dunes are wider and lower).
Nothing stored between sessions depends on heights; `HEIGHTFIELD_REV` is exported for any
future cache.

## Deviations and things not finished (plainly)

- **T1b masks keep V1 lengths.** With `profileMask` on the new lengths, a stretched lee mask
  erased whole smaller dunes riding on it (3.2 m height changes). The mask and the I1 zone
  use V1 lengths; only the profile shape changes.
- **T1b 2 m limit** needed more than lowering `KW_GAIN` (now 0.8): several layers under 6 m
  stack. A per-sample change budget (1.65 m over all V2 layers, plus the +-0.3 m undulation)
  guarantees it; the test measures 1.73 m max over 400 000 points.
- **T1b sites.** Dressing landmarks (cairns snap to crests, ruins and wrecks search the whole
  chart) and `computeBloomFields` moved with the new heights. `siteGuards.js` keeps V1
  heights within 150 m of each recorded site (blend to 260 m), plus the earlier search
  candidates that the new ground would have accepted (found by iterating until identical).
  91 guard points. The test asserts every recorded site is identical; `bloomFieldsFor`
  returns a static table, so `computeBloomFields` is checked by the existing glassbloom test.
  If any track changes site placement, re-run `node tools/look-terrain-sites.mjs` and extend
  the guard list the same way.
- **T1b probe:** Kessamir flat 80.6% -> 69.3% (target < 70% met; < 40% with undulation NOT
  met: the undulation is stretched along the wind and the probe measures slope along the
  wind), erg 35.7% -> 26.0% (< 28% met), Kessamir slip faces 1.57% -> 0.01% (met).
- **Dunes of 6 m and more are unchanged by rule**, so the stepped slip faces on the right of
  `lookt-golden-west` remain (they are real 6-10 m dunes).
- **T2**: the cloud's coverage modulation uses the cirrus tile's own A channel (no third
  fetch). Shaft mask darkening by range alpha not needed (no shaft seen starting in a range).
  Thin cloud clears within ~20 degrees of a low sun (glare), which also keeps the shafts
  from streaking.
- **T3**: GLSL lives in `sandMaterial.js`, not a separate `groundZones.js`. The gravel near
  normal reuses the existing grain fetch (x3 gain on gravel), so no extra fetch. The erg
  mean-albedo check against `#C2A075` / `#B08456` was NOT done numerically.
- **T4 haze sheets (High / Ultra) NOT built.**
- **T7** without `saltBake.js`: ridges, centre hairline, tone patches and sheen come from the
  existing salt and macro textures (no new bake, no parallax step).
- **T8**: vertices do slide onto riser edges (test), but the visible gain on `lookt-camp-rim`
  is small; the white ticks on Ashen risers and the plinth fan facets were not investigated.
- `lookt-lod-a/b` (re-posed in review round 1: 30 m up, 40 m apart) show the same dunes the
  same way from both positions.

## Quality gating and cost (estimates; no perf tool was run, as instructed)

| Feature | Low | Medium | High / Ultra |
|---|---|---|---|
| Masks, zoning, gravel tone, streak cap, ripple variety, salt ridges | ALU only, ~25 ops | same | same |
| Sparkles | none (as before) | 6 mm layer | both layers |
| Far ranges (1 draw, 4.3 k tris, 2 layers drawn on Low / Medium) | yes, < 0.05 ms | yes | 3 layers |
| Dust band | ALU in the dome | same | same |
| High cloud | none (no fetch) | 1 fetch above 2 deg, ~0.2 ms | 3 fetches + lighting, ~0.35 ms |
| Ground haze | off (`swFogParams.w = 0`, branch skipped) | ~12 ALU per fogged pixel, ~0.15 ms | same |
| Two in-scatter colours | ~8 ALU per fogged pixel | same | same |
| Noon S-curve | 1 mix in the tone pass | same | same |
| Cloud bake | not started | 512 px in a worker once (main-thread fallback in 25 ms slices) | same |

Estimated Medium total: about +0.5-0.7 ms; Low: ALU only, no new pass, fetch or object
except the far ranges (allowed). CPU: `heightAt` is about 15-30% slower with the V2 profile
(noisy measurements on a loaded machine; the V1 path costs the same as before), which also
lengthens tile builds by about that much; T8 adds about 10% on tiles with cliffs.

## Capture notes

- The terrain texture bake (`textures.js`, worker) is not waited for by `tools/shots.mjs`;
  with the GPU and CPU shared by several agents some captures came out with no ripples at
  all. Not caused by this track; re-capture if a frame has smooth sand everywhere.
- Pale flat patches and short glowing strokes on the sand in several captures are the
  ambient ground drift wisps and crest streamers (`fx/ambient.js`, props track): hiding
  `ground-drift` / `crest-streamers` removes them (checked).
- Console: `f_rockH` uninitialised warning is `rockMaterial.js` (props track). On the
  Medium / Low switch an X3595 "gradient instruction in a loop" and an FXAA
  `f_ApplyFXAA` warning appear; not traced to this track's shaders.

## Review round 1: what changed (and what did not)

Captures for this round were taken with a copy of the harness that waits for the texture bake
(`terrain.textures.ready`) and for all formations, with long timeouts; `tools/shots.mjs` (not
this track's file) still does not wait for either, see "Capture notes". Do not edit a source
file while a capture runs: Vite reloads the page and the remaining views come out half-loaded.

| # | Finding | State | What was done |
|---|---|---|---|
| 1 | Wood-grain streaks on mid-distance sand | fixed | `sandMaterial.js`: heavy-mineral and drift streaks sit in patches (`swPatch`, from the 170 m and 900 m vertex noises, about a third of the area), are weaker (x0.94, drift 0.06), fade with the footprint (`swStrFade`, gone by ~300 m) and the macro lookup is bent across the wind by the vertex noises, so nothing runs ruler-straight. ALU only. |
| 2 | Tyre-track welts with tread hatching | hatching and paint fixed; a soft crest band remains | `aLook.x` now stores form height / 16 m. The shader derives `swGate` (2-6 m) and `swBig` (6-14 m): slip-face tongues, the pale slip tone, the brink band, the crest tone, the ripple gap on crests and the foot darkening are full strength only on big dunes; tongues fade 80-260 m; the lit crest rim shows only with a low sun. `terrain.worker.js`: on sand, where the form is under 5 m (blend to 9 m), detail slope and convexity come from a 4-sample span blurred [1 2 1] across it, so the brink and the narrow lee of a dune that tapers out shade as a soft swell instead of a hairline pair. It uses the padded grid only, so tiles agree along borders (tested). What remains in `lookt-ride30-noon`: the real brink of the 9 m+ dune (a thin line with small notches from the mesh) and low-contrast soft S bands where small dunes run. The geometry itself is unchanged (see 12). |
| 3 | No cloud at golden hour, sunset, night | fixed | `sky/skyLayers.js`: glare hole narrowed to a few degrees, coverage threshold lowered and daily cover 0.26-0.40, cirrus read in a wind frame stretched 3.5:1, under-lighting in the key colour with a low sun, darker than the sky after sunset, and a pale veil at night (stars are dimmed behind it by the existing coverage term). |
| 4 | Oasis beach lost its ripples | fixed | The ripple cut is keyed on height above the water (10-35 cm), not on the wet-zone attribute, which spans the whole flat beach. |
| 5 | I2 sand on props does not match | fixed | Normals go through the inverse transpose (model and instance matrix), so a flattened mound is not shaded like a tall one. New `uPropLook` / `uPropNoise` per material and `terrain.look.sampleLook(x, z, out)` (`terrainLook/propLook.js`): pass `{ x, z }` to `createSandPropMaterial` or call `material.userData.placeAt(x, z)` and the prop takes the floor, height-on-dune, gravel, tone noises, salt, red and dark of the ground there. Checked from two yaw angles at noon and at 0.72. |
| 6 | Salt lattice, beaded ridges, no tone patches | fixed; plinth teeth are not terrain | Far pan: ridge relief and blister sheen fade with the footprint. Ridge: one smooth pressure ridge centred on the crack, its slope computed in the shader from the distance-to-crack channel (the baked slope texels were the beads; they now only shape polygon interiors). Tile read at 1.5x (polygons about 1.3-2.5 m). Tone patches: silt-stained areas tens of metres across (noon salt sits on the shoulder of the tone curve, so the stain has to go most of the way to `#B9AE9A` to show). The red saw-teeth at the plinth foot: `uSwDebug = 2` shows no terrain rock there (`dbg-salt-rock`), they are the plinth mesh's own skirt (beacons / props). |
| 7 | Floors and gravel have no material up close | partly | Ripple floor raised (0.45), ripples on gravel x0.5, stones in 10 cm cells out to ~12 m with their own value (0.6-1.3), sand in the gaps and a domed normal on Medium+, far mean 10% darker. Dusk foreground is still soft: with no key light the ripples only show through grain sorting and cavity. |
| 8 | T8 no visible effect; Ashen ticks | partly | Slid vertices now also re-sample `aLook`, the wet zone and their normal (tested). The alternating triangles on the camp ramp risers under the pavement are still there with the pavement hidden (`dbg-camp-nopave`), so stale vertex data was not the cause; not found. The camp teeth belong to the pavement mesh (props, P2). Ashen: the capture with pavement hidden is the same as with it, so the pale ticks are the terrain's drifted sand on ledges; that sand is now darkened in basalt country. |
| 9 | Pale strokes from the ambient ground drift | not this track | `src/fx/ambient.js`; still visible in `lookt-sunset`, `lookt-golden-west`, `lookt-glitter-noon`. |
| 10 | `lookt-lod-b` did not test LOD | fixed | Both views now look from 30 m up at the same dunes from two positions 40 m apart. |
| 11 | Pale ruled wedge under a low sun | fixed | It was the screen-space shafts, not the sand: `post.js` scales the shaft light by `1 - exp(-distance / 500 m)` (full on the sky, growing with distance on the ground). High / Ultra only, one depth fetch. |
| 12 | Terraced ledges from 6-10 m dunes | not fixed | Needs `duneProfile()` to round dunes up to 10 m: the spec keeps dunes of 6 m and more bit-identical (a test asserts it) and the 91 site guards would have to be derived again. Left for the spec owner. The softened detail slope (2) takes some of the edge off them in shading only. |
| 13 | Sparkles over 2 px; golden sand too saturated | fixed / partly | Sparkle radius capped at 0.8 footprint. `grade.js`: the low-sun saturation boost (+5%) is now -3%. |

Other edits this round: program cache keys `sandwake-terrain-5` / `sandwake-terrain-prop-5`;
`textureBake.js` `bakeSalt()` (weaker 15 cm wobble, one broad rim) is now touched by this
track; new `tests/look-terrain-review.test.js`; new view `lookt-gravel-near`, `lookt-prop-sand-noon-b`.

Cost of this round: Low gets no new fetch or pass (the worker change is build time only, a few
percent on sand tiles; the shader changes are ALU). Medium: the gravel normal is ALU in a
branch near the camera. High / Ultra: one depth fetch per pixel for the shaft fade.
