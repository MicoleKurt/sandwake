# look/beacons: integration notes

Track: `look/beacons`. The work order is `docs/specs/beacon-realism.md`. These notes cover what was built, what other tracks can rely on, and what is still open. Round 2 (the review of e8597f1) is summarised at the end.

## What was built

Everything new is in `src/world/beaconLook/`:

| File | Contents | Spec |
|---|---|---|
| `sites.js` | A frozen table of seven identities (`SITE_LOOK`): total height 44–60 m, lantern size, foot and top widths, twist, lean (Quiet Tooth), hoop radius, band and height, throat, finial (Ember Reed), hanging tubes (Ash Choir), fallen and missing block counts, site stone, tint, varnish, salt (Salt Bell), drift on both sides (Narrow Voice), a sheared head (Quiet Tooth, `shear`) and a bell-flared hoop (Salt Bell, `flare`). | B10 |
| `emit.js` | A flat-shaded emitter with a per-vertex transform (the twist is applied at every vertex, T12), smooth-normal triangles, and `chamferBox`. | — |
| `shaft.js` | `planShaft` (pure, tested): five stages, courses, running-bond joints, seam pieces with gaps, missing top-corner blocks. `buildShaftGeometry(plan, {lod, yaw, stage})` builds chamfered V-jointed ashlar, a dark core behind every course (no joint shows the sky), bed joints that close at one depth for both courses, the scoured windward foot (smooth normals, continuous round the arris), door-high niches with bronze grilles, bronze cramps over the niche and a plugged lifting socket, the seam slot with glass pieces that butt at joint width, string courses, the cornice (broken at the damaged corner, gone on a sheared head), lifting bosses, the bronze lantern and wake plates with conduit strips. `stage` builds one stage only, so the near shaft is built over five frames. Near LOD about 12k triangles, mid about 2k. | B3, B6 |
| `stoneTex.js` | A 512² tileable dressed-stone map (0.5 m tile): round point-chisel pits 1–2 cm across struck along diagonal passes over a fine grain. RG slope, B height, A cavity; mipmapped, anisotropy 4. | B5 |
| `stoneMaterial.js` | Shaft and site stone. Tooling from the dressed-stone map, normal from its stored slope in the block's tangent frame (no screen-space derivative of a height). A 6 cm drafted margin round every block with the field 3 mm proud and a tooled line at its edge. Weathering: blasted windward foot and arrises, varnish streaks, verdigris stain under the bronze. Sand bounce into indirect diffuse (lifts the shade, T2), raised up to 6.5x on faces turned away from a low sun (daylight only: the dune faces lit square-on by the low sun face the shaded side), so the shaded shaft reads about Y 50-60 at golden hour and not black. Sand: the terrain's albedo scale, grain, two-scale ripples; sand edges from a continuous coverage pushed by two octaves of world noise, thinning toward the rock. Screen-space dithered LOD cross-fade (`uLodFade`). Glass: seam pieces with a body below the clip and only the head piece clipping, an across-slot and along-piece gradient, the niche back wall lit behind dark bars, and the wake plate as cast bronze with a lit inlaid ring. | B1, B5, B7, B8 |
| `bronze.js` | The hoop: nine cast I-section segments (17 cm flanges) with 4 cm gaps, doubled joint plates 7 cm thick with six 6.5 cm rivet heads each, collars, cast arms, stays, optional tubes and an optional bell flare. Patina from the baked exposure and the normal only (noise only frays the borders), verdigris greyed and faded with distance, oxide #5A4630, a weak ground term in the cheap reflection. The seam under-light reaches only the hoop's inner face, at a third of the old level. | B6 |
| `beam.js` | The far beam strip: lit-cylinder profile, dust falloff `D(h)`, aureole (Medium+, fades in over 13 m above the mouth: no hard lower edge), path and lobe, transmittance, energy-kept minimum width (2 px half-width by day, 3.5 px at night, widened with the finale), a Gaussian core with a low skirt when clamped, far night threads biased green, day threads fading out by about 25 degrees, strata, scintillation, ignition front, finale band. Hands over to the near column within 60–110 m (Medium+). Lantern glow spreads to fill its pixel minimum far away. | B2 |
| `beamNear.js` | The near column (Medium+): a prism round the axis whose fragments march the view ray through the lit cylinder and integrate `D(h)` over the chord (16 steps, 24 on High). Converges overhead, brighter than at eye level, no quad edge. Motes (High+): 360 grains drifting in the light round the mouth. | B2, B11 |
| `farSpire.js` | Far LOD beyond 1500 m: all seven spires in one instanced draw, a shaft strip at least 1.5 px wide and a hoop bar at least 1 px tall, alpha scaled by true over drawn width, lit from the atmosphere uniforms and fogged with the scene fog. | B3 far, T7 |
| `courtShadow.js` | Multiply-blended shadow fans behind the kerb and fallen blocks, and the Caller's shadow quad, for the beacon light at night (the point light has no shadow map). | B8 |
| `court.js` | Steps, court (paving rings of varied width with long slabs across two rings, heaved and sunk slabs, missing slabs), kerb (collects shadow casters), sand bed (denser near the steps, a sand skirt banked against the bottom step), fallen blocks, and the mound: tapered sand lobes (lee apron and a smaller crosswind skirt) with a per-fragment coverage, the causeway, marker stelae and the windward debris skirt. | B4, B9 |
| `staging.js` | `pieceBrightness`, `wakeFillY`, `lightPlacement` (settles at `LIGHT_SETTLED_Y` = 6.5 m; climbs to at most 14 m at 35% while waking), `settleFlicker`, `lanternLevel`, `plateLevel`. | B7 |

### `src/world/beacons.js`

This file is ours. Its visual parts were replaced and the frozen logic is untouched (`BEACON_ORDER`, `BEACON_TOTAL`, `computeBeaconSites`, `WAKE`, `PED_SIDES`, `stepWakeProgress`, `nextNear`, `ignition`, `finaleBeam`, `beamHalfWidth`, `beamStorm`, `triangleSdf`, `collide`, `toLocal`, `light1`, the prompt, every event, the save-restore path, `spires`, `lightAll`, `lightBeacon`).

- Build: eleven steps per spire, one per frame: five shaft stages, the shaft merge, steps, paving with kerb and fallen blocks, bed, mound, then one merge of all site stone and sand into a single draw plus the shadow fans.
- Draws per built spire: near shaft stone, glass, bronze, hoop, site, fallen = 6 (as before the look pass). The fan draw is only visible at night near a lit spire.
- LOD: near and mid stone dither into each other over 40 m before the near distance (200 m Low/Medium, 300 m High); mid hidden and the far LOD drawn beyond 1500 m.
- One `PointLight` (#40D8CC, 44 cd) on the axis of the nearest lit or waking spire, settled 6.5 m up.
- Display values: seam body 1.3 (head piece 2.6), niche 1.1, under-light 3 x seam at a third of the old factor, dormant hum 0.09 at night and 0.012 at dusk.

## Edits to files others touch

None. Imports from other tracks' files are read-only: `sandColorAt` (rockMaterial.js), `scatter.groundAt`, `world.atmo.uniforms`, `world.farShadow.install`, and `fogUniforms` (sky.js) for the far LOD.

## Quality gating

| | Low | Medium | High+ |
|---|---|---|---|
| Stone fetches per pixel | 2 (tone, dressed-stone map) | 3 (+ streaks) | 3 |
| Sand edge fragments | + 2 noise fetches | same | same |
| Beam | strip only (as before) | + aureole, strata, near column (16 steps) | + scintillation, near column 24 steps, motes |
| Near/mid LOD switch | 200 m | 200 m | 300 m |
| Particles | none | yes | yes |

## Cost

Measured with `lb-perf-low/-medium/-high` (lit Rib Lantern at 90 m, night), frame time as the median of rAF intervals over 4 s, three runs each, headless Chrome on the shared integrated GPU, against c7720c7 (the build before the look pass). See the table at the end of this file. About fifty browser processes from other agents were on the same GPU, so single numbers swing by a factor of two; treat the table as an upper bound on the noise, not as a result. e8597f1 itself was not measured.

## What the integrator must wire

Nothing in `main.js`. Everything hangs off `createBeaconSystem`, which needs `ctx.systems.scatter` first (it already is).

Requests to other tracks:
- **I-1 (scatter):** `BEACON_COURT_R = 16.5` exclusion.
- **I-2 (player and camera):** use `beacons.groundAt` (not needed while paving stays within 7 cm).
- **I-3 (heightfield):** give each plinth its own outline (the left half of the mound is still the machined dome with contour lines; the sand lobes only break the lee and crosswind outline).
- **I-6 (lighting, new):** the spire's sun shadow. See "Spire shadow" below.

## Spire shadow

The shaft, hoop and site meshes all cast (`castShadow`), and every geometry has a bounding sphere (the emitter computes it; merges recompute it). The row of dark dashes on the sand left of the mound in `lb-100m-day` was checked with a pair of captures, casting on and off: it is the real shadow of the top 15 m (hoop ring, arms, stays, lantern), lying on rippled sand about 110 m from the camera and seen at a grazing angle, so the ring's outline reads as short streaks. The lower shadow crosses the court and the back of the mound, out of that view. Nothing in the geometry is broken. What is still missing is range: at golden hour the shadow is about 200 m long and most of it falls outside the cascades (High: 22/100/320 m half-sizes, `src/world/shadows.js`), and the far terrain shadow (`terrainShadow.js`) takes no casters. Request to the lighting track: let `farShadow` take a short list of analytic casters (a capsule per spire: base, height, radius, plus a ring) so the long shadow reaches the ground beyond the cascades. Beacons can hand over `{x, y, z, h, r, hoopY, hoopR}` per spire from `spires`.

## Unfinished and known issues

- The long golden-hour spire shadow beyond the cascades (above; lighting track).
- The Caller has no rim from the beacon light; that is the player material (player track).
- Tread wear and tally marks; release afterglow of pieces.
- Point-light shadow fans are flat decals 13 cm above the ground: on the tallest drift heaps they hide under the sand.
- **Harness:** `npm run shots` times out at the 30 s page load under GPU contention. A scratch copy with long timeouts and a frozen copy of `src` (so edits during a run do not hot-reload the page) was used; not committed.
- **Shader warnings:** X4000 `f_rockH` (rocks track) and, on the switch to Low, X3595 in the FXAA post pass; none from beacon programs.

## Round 2: review of e8597f1

| Finding | State | What changed |
|---|---|---|
| Night court a flat mint sheet (blocker) | fixed | Light 44 cd, #40D8CC, 6.5 m up the axis: Y 97 at the steps, 73 mid-court, 39 at the kerb (2.5x), hue 173-190. Kerb and fallen-block shadow fans and the Caller's shadow quad (`courtShadow.js`). The Caller's rim is the player material (player track). |
| Mound apron checkerboard, straight edge (blocker) | fixed | Tapered sand lobes with a per-fragment coverage and a feathered, wind-frayed edge; sand from the terrain's albedo; a smaller crosswind skirt. The windward half of the mound is still the heightfield dome (I-3). |
| Stone a pixel maze at arm's length (blocker) | fixed | 512² dressed-stone map, normal from stored slope, drafted margins, cramps and a plugged socket by the niche. |
| Sky through the bed joints | fixed | Dark core behind every course; both courses share one depth at a bed joint. |
| Windward undercut creased, hole at the arris | partly | Erosion is continuous round the arris (no gap) with smooth normals. Seen edge-on the vertical joints still wander with the scour; it reads as weathered blocks more than as one horizontal band. |
| Court sand and paving pale clay | partly | Sand from the terrain albedo with grain and ripples (drift Y 160-165 against desert sand 164-170); pavers 20-35 Y under the sand, with dust in patches and not a full coat; rings broken up; sand banked over the bedrock at the step. From 15 m the heaved slabs are still plain flat-shaded polygons, and a few bedrock chips show near the kerb. |
| Beam from underneath a lampshade | fixed | Ray-marched near column (`beamNear.js`); the aureole fades in above the mouth; motes on High. From the foot the whole column above the lantern spans about 9 degrees, so it shows as a short spike converging on the zenith. |
| Finale and far night beams weak | fixed | Wider night floor with a Gaussian skirt, green-biased far colour, finale width and band reach the shader; lantern glints. |
| Hoop blotchy, no rivets | fixed | Patina from exposure and normal only, oxide #5A4630, joint plates and rivets enlarged, under-light on the inner face only. |
| Shaded stone crushed to black | fixed | Bounce into indirect diffuse plus the low-sun lift: shaded faces Y 47-58 at golden hour (were 27-37). Noon faces read Y 70-85, under the spec's 95-130: the albedo is the spec's #5C5148 and was not raised. |
| Spire shadow broken fragments | not a fault / request | See "Spire shadow". |
| 3 km day spire a ghost | fixed | `farSpire.js`: one instanced draw, 1.5 px minimum shaft, hoop bar. |
| Seams, grille, plate flat white | fixed | Body below the clip, head piece clips, gradients, dark bars on a lit niche back, bronze plate with an inlaid ring. |
| Cost unmeasured, build hitch | partly | Build sliced into eleven steps; site stone merged (6 draws per spire); dithered LOD cross-fade. Measured, but on a busy GPU (below). |
| Dormant niche saturated at dusk | fixed | Hum 0.012 at dusk. |
| Sites share one silhouette | fixed | Quiet Tooth sheared head, Salt Bell flared hoop. |
| Day beam at 3 km a hairline | fixed | Gaussian core with a low skirt, fades out by about 25 degrees. |

### Frame time (median ms over 4 s, three runs in a row; lit Rib Lantern at 90 m, night)

| Tier | c7720c7 | this branch | Beacon draws / triangles in view |
|---|---|---|---|
| Low | 21.3, 19.1, 18.6 | 67.6 (first run after the tier switch, compiling), 36.5, 33.0 | 43 / 193k before, 19 / 138k now |
| Medium | 35.7, 36.1, 35.8 | 42.1, 35.5, 42.3 | same |
| High | 143.0, 148.6, 102.3 | 77.8, 78.5, 74.8 | 20 / 138k now |

The two columns were run ten minutes apart with other agents' captures on the same GPU. A later interleaved Low and Medium pass (old, new, old) gave Low 53.1, 41.5, 30.3 (old), 77.9, 30.2, 29.5 (new), 28.5, 20.5 (old) and Medium 42.1, 44.0, 65.0 (old) against 36.8, 39.2, 36.6 (new). So: Medium and High are not slower within this noise; Low is not settled (the old build ranged 19-53 ms, the new 30-37 ms) and must be measured again on a quiet machine before release. On Low the new work adds no beam cost (strip only), two stone fetches per pixel as before, two noise fetches on sand-edge fragments, and the far-LOD and shadow-fan draws.

A second interleaved pass on the final code, with the GPU busier still (old, new, old, new; three samples each): Low 23.7, 33.5, 65.6 (old) / 60.1, 48.3, 87.9 (new) / 63.0, 63.3, 46.5 (old) / 43.2, 20.3, 29.5 (new); Medium 59.0, 82.6, 39.4 (old) / 93.4, 45.2, 42.4 (new) / 67.4, 70.9, 71.7 (old) / 93.4, 70.9, 73.7 (new). Best samples: Low 18.6 ms old, 20.3 ms new; Medium 35.7 ms old, 35.5 ms new. The first sample after a tier switch is always the slowest on this branch (p90 0.5-0.9 s): the beacon materials recompile on `quality:change`. That is a one-off hitch when the player changes the preset, not a steady cost, but it is larger than before the look pass.
