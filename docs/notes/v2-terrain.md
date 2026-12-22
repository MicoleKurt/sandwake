# v2-terrain: what was built (terrain, sky and lighting pass)

Work order: `docs/specs/v2-terrain-sky.md`. Branch `v2/terrain`, base 720669f (spec commit
fdbdcc8). Captures: `tools/views/v2-terrain.json` (`npm run shots -- v2t-warmup <view> ...`;
always put `v2t-warmup` first, the first view of a run is taken before the terrain is ready).

## Commits

| Commit | What |
|---|---|
| cf9378e | heightfield revision 3 (D1, D2, D6), site guards, worker M1-M3, sand S1 / S2, sky K1 / K2, A1 terrain end |
| cef17ca | A2 far ranges, S4 ripple turning, S3 glints, aureole weights, K5 stars and night cloud |
| 413f7cc | section 8 grade rows (+ dawn row through a 1-line `post.js` hook), terrain fade ends at 0.86 of the view distance |
| (last)  | notes |

## Built, by spec ID

| ID | State | Where / how |
|---|---|---|
| D1 small dunes fill their cell | done | `heightfield.js` `duneProfileV3` / `duneProfileR3`: round stoss `A pow(smoothstep(s), 0.85)`; zibar lee (7 A) under 1.8 m; brink 0.04 Ls past the crest, straight face at tan 32 deg to 0.22 A, parabolic apron, over 3.2 m; blended between; V3 under 5 m, V1 over 7 m. `PROFILE_BUDGET` is still used by the revision 2 path only. |
| D2 crests end, join, bend | done for the 55 m and 150 m layers | `transverseDunesV3`: dislocations (phase + amplitude window, height continuous), two warps (0.10 + 0.38 lambda), crescent plan. Interdune flats (`m` window) only in the 150 m layer: on the 55 m layer it emptied the floors between bigger ridges. **Not applied to T2 / T4 / linear** (deviation: it would move dunes of 6 m and more far beyond the 0.3 A + 3 m limit); they keep their revision 2 crest lines with the R3 profile under 7 m. |
| D3 barchans | NOT built | Kessamir is still 63-70% "flat" by the probe (its zibars are 0.7 m high, so slopes stay under 0.02). |
| D4 star dunes | NOT built | star dunes are still cones; their slope gives `S.lee`. |
| D5 big-dune crests | NOT built | |
| D6 continuous form, `S.lee` | done | every profile writes a smooth window (`profileW`) and a slip weight (`profileLee`); `TERRAIN_SAMPLE.lee` is new. Star form is `min(A, 1.5 x star height)` (no step at the outline). |
| Revision 2 kept | done | `heightAtV2()`; `h = mix(rev2, rev3, guard)`; `HEIGHTFIELD_REV = 3`. |
| 3.7 sites | done | guards 91 -> 133 (`terrainLook/siteGuards.js`, found by iterating `tools/look-terrain-sites.mjs` and `computeBloomFields` until identical; where a moved site was already guarded at its centre a ring of 6 points at 170 m was added). Fixture, `BEACON_SITES`, camp heights and the glassbloom table are unchanged. The guarded patches keep revision 2 ground (with its ribbons) within ~150-260 m of each point: most are in the Ribs, Kessamir, around camp and the dressing sites; a few rings sit in the erg near (-1792, -2242), (-3780, -2240) and (-5370, -4081). |
| M1 blurred continuous form in `aLook.x` | done | `terrain.worker.js` ([1 2 1] over the vertex spacing, padded grid). |
| M2 `aLook2` | done | x slip weight (blurred), y ripple turn angle (stored; the shader uses the integrable height term instead, see S4). Buffer recycled like `aLook` (`terrain.js`). |
| M3 crest snapping only on forms of 6 m and more | done | gate `ss(5, 7, form)`. |
| M4, M5 | NOT built | |
| S1 no outline paint, physical colour | done | `sandMaterial.js`: crest / concave / brink terms gone from tone and value; height on dune (+9% yellow / -7% red), floor -12%, aspect +-3%, slip +6% (from `aLook2.x`), broad noise +-6%, `uDew` dawn moisture (floors / feet -10%, roughness 0.65, ripples x0.8; set in `terrain.js` from `world.time.t`). Program keys `sandwake-terrain-6` / `-prop-6`. Wake block unchanged. |
| S2 terminator and bounce | done | wrapped N.L (w 0.10, normalised) with the warm band; bounce from `uBounceCol` (copied each frame from `world.atmo` in `terrain.js`), cut to 10% on lit faces. |
| S3 glints | partly | radius 0.35 footprint, warm white from the key's luminance (no coloured dots), clamped under 1.4 / exposure (`uSwExposure`). The 8-80 m sheen and >80 m lobe are NOT built. |
| S4 ripples | partly | crests turn with the slope (1.0 x height in the wind coordinate: integrable, no shear). Second-read anti-tiling, granule ripples on floors, streak layer and the bake changes NOT built. |
| S5 slip faces | partly | tongues on every real slip face (x0.6 on small dunes), roughness 0.9, no ripples. Foot band and backlit brink NOT built. |
| S6 dot grid | NOT investigated | |
| A1 one horizon | partly | the terrain fade starts at 0.6 of the view distance (0.5 on Low), ends at 0.86, along a line bent +-6% by a world-space wave (`sky.js` FOG_FRAGMENT). A shared `swHorizonColor()` was NOT factored out (dome and fog already use the same horizon / sun-side colours). |
| A2 far ranges | done | `sky/farRanges.js`: 5 layers (3 on Low / Medium), two dune ranks of rounded asymmetric lobes in sand colour, dust transmission per nominal distance, foot 35% paler, top edge antialiased (opaque list, custom blending), key-lit flanks stronger with a low sun. |
| A3 pool haze, A4 tuning, A5 mirage | NOT built | |
| K1 gradient | done | path-length gradient, molecular phase on the zenith, twilight purple. |
| K2 sun | done | 0.53 deg disc, limb darkening, flattened / reddened near the horizon, three HG lobes (the outer two replace the sky colour). |
| K3 cumulus, K4 cloud shadows | NOT built | |
| K5 night | done | three star scales, five tints, band with lanes, twinkle only low, field turns with the time of day; night cirrus darker than the sky, cover halved at night; faint horizon band and planet lobe. |
| Section 8 grade | done | `fx/grade.js` rows; `gradeFor(..., pm)`; hook in `post.js`. |

## Files touched

Owned: `src/world/heightfield.js`, `terrain.js`, `terrain.worker.js`, `sandMaterial.js`,
`sky.js`, `sky/farRanges.js`, `sky/skyLayers.js`, `terrainLook/siteGuards.js`,
`terrainLook/propLook.js`, `src/fx/grade.js`, `tests/v2-terrain-heightfield.test.js` (new),
`tests/look-terrain-heightfield.test.js` (T1b 2 m test now on `heightAtV2`, REV 3),
`tests/look-terrain-sky.test.js` (grade test updated, not deleted),
`tools/v2-terrain-probe.mjs` (new), this file. Not touched: `textureBake.js`, `textures.js`,
`lightTable.js`, `terrainShadow*.js`, `tools/shots.mjs`.

### Hooks in other files

- `src/fx/post.js` line 363 (1 line changed, marked `// v2-terrain`):
  `gradeFor(elevDeg, night, storm, grade, !world.time || world.time.t >= 0.5);`

### For the other tracks / the integrator

- **Props track:** `sampleLook()` gained `look2` (`[0, 0.5, 0, 0]` for props: a prop's own
  faces are never a slip face). Prop materials have a new uniform `uPropLook2`. Users of
  `createSandPropMaterial` need no change.
- **Minimap relief changes** (heightfield revision 3). Nothing stored depends on heights.
- `TERRAIN_SAMPLE.form` is continuous now (window over crest and lee); `fx/ambient.js`
  `bigCrest()` (`form >= 6`) still finds big crests.
- Walking / riding: no slope over 0.66 was added on sand (test 1 and 2 compare with rev 2).

## Measurements

### Probe (`node tools/v2-terrain-probe.mjs`, `--rev2` for revision 2), this machine

| Site | rev 2 crests / median rise / footprint / spacing / flat (slope < 0.02) / flat runs (12 m within 0.15 m) | rev 3 |
|---|---|---|
| erg (-1350, -1350) | 424 / 2.34 m / 20.5 m / 51.5 m / 23.0% / 19.6% | 331 / 2.04 m / 34.5 m / 56.0 m / 20.9% / 17.1% |
| erg (-900, 600) | 601 / 2.46 / 23.0 / 49.5 / 24.8% / 21.9% | 489 / 2.48 / 32.5 / 51.5 / 17.4% / 14.7% |
| heart (-2600, -2200) | 446 / 3.19 / 20.0 / 52.5 / 19.9% / 17.1% | 323 / 3.14 / 32.5 / 56.0 / 14.5% / 10.6% |
| Kessamir (200, -4700) | 506 / 0.67 / 9.0 / 51.0 / 69.4% / 67.9% | 240 / 0.66 / 40.0 / 57.5 / 70.0% / 62.9% |
| pans (100, -2700) | 385 / 1.92 / 21.5 / 51.5 / 20.6% / 17.4% | 275 / 1.92 / 39.0 / 56.0 / 21.1% / 19.3% |

Footprints grew 1.5-4x (the kerbs are gone). The spec's targets (erg flat under 12%,
footprint 45-52 m) are **not met**: the remaining flats are the floors between the big
linear / megaridge dunes, whose V1 profiles (6 m and more) were left alone by rule (D5 not
built), and a smooth zero-slope toe is counted as "flat" by the slope metric. Crests under
1.8 m: the profile's own lee never exceeds 0.22 (test 3a); the probe's 98th percentile is
higher because small crests ride on the slopes of bigger dunes.

### `sampleTerrain` cost (Node, 100 000 samples, machine shared with three other tracks)

Revision 2 316-474 ms, revision 3 312-491 ms per 100 000 in alternating runs: within the run
noise (+10-25% at most; budget +35%). Build time only, no frame cost.

### Frame time (`npm run perf -- --presets low,medium,high --scenes dunes,ride --seconds 5 --warmup 4 --repeat 2`)

Before: baseline snapshot of fdbdcc8 (`--root .baseline`). Both runs had 2-3 other headless
browsers on the GPU (marked busy by the tool); the attributions are meaningless under that
load (negative values), so only "best second" is worth comparing.

| Preset | Scene | before median / best second (gpu) | after median / best second (gpu) |
|---|---|---|---|
| low | dunes | 18.7 / 14.1 ms (15.2) | 19.3 / 16.4 ms (14.6) |
| low | ride | 19.5 / 17.2 | 37.9 / 19.1 |
| medium | dunes | 33.3 / 23.7 (31.8) | 50.9 / 49.4 (-) |
| medium | ride | 48.7 / 45.8 | 80.7 / 75.0 |
| high | dunes | 68.3 / 39.3 (65.7) | 40.0 / 31.5 (66.3) |
| high | ride | 97.4 / 50.1 (94.0) | 83.1 / 41.7 (124.8) |

The two runs disagree in both directions (High got faster, Medium slower), so a paired run
alternated before / after (`--no-attrib --repeat 3`, dunes):

| Preset | base | after | base | after |
|---|---|---|---|---|
| low, best second | 22.6 ms | 16.5 ms (gpu 15.2) | 22.2 ms | 16.9 ms (gpu 16.1) |
| medium, best second | 35.4 ms | 37.8 ms | 28.0 ms | 30.1 ms |

Reading: Low is not slower (GPU time 14.6-16.1 ms against 15.2 before). Medium is +2 ms
best-second in both pairs: inside the run-to-run spread of this loaded machine (28-35 ms
for the same build), but not proven under the +0.8 ms budget. **Re-measure on a quiet machine
with `--wait-idle 10 --repeat 3`.**

Cost by design: Low adds ALU only (S1 removes about as much as it adds; the far ranges draw
3 layers as before plus a `fwidth` / `asin` per range pixel; the night star loop runs only
at night). No new texture fetch on any tier. Medium / High: the far ranges draw 3 / 5 layers.

## Captures that show the result

`v2t-top-am` (ribbons gone: crescents that end and overlap), `v2t-golden-cross` (no parallel
saw-toothed tongues), `v2t-ride-noon` / `v2t-low-ride-noon` (same forms on Low),
`v2t-dawn-pools` (ranks stepping paler), `v2t-wide-dusk` (gradient orange to violet, ranges
as silhouettes), `v2t-wide-night` / `v2t-sky-night` (stars of several sizes and tints, a band,
dark cirrus), `v2t-sun-noon` (small disc, tight core, wide soft glow, no plateau edge),
`v2t-near-golden` (ripples turning over the dune, with defects).

## Known faults and unfinished (plainly)

- D3, D4, D5, M4, M5, S6, A3, A4, A5, K3, K4 not built; S3, S4, S5, A1 partly (table above).
- Site-guard patches keep revision 2 ground (ribbons) near guarded sites; three of them are
  ring guards in the erg.
- Some T1 (150 m) dunes of 6-10 m moved (D2 applies to the whole layer): e.g. the dune in
  front of `v2t-sun-golden` at (-900, 600) is gone; the 0.3 A + 3 m limit of 3.7 is not
  tested for this layer.
- Big dunes' far shadows still show saw-toothed edges in `v2t-golden-cross` (right side):
  `terrainShadow*.js` is not this track's (spec 9.2).
- `v2t-sky-night`: bright stars near the frame edge of a 75 degree lens look slightly oval.
- Pre-existing, not this track: X3595 "gradient instruction in a loop" and the FXAA
  `f_ApplyFXAA` warning on the Low switch; `tests/worm-visual-fx.test.js` and
  `tests/dressing-review.test.js` time out (5 s) only when the machine is loaded, pass alone.
- The spec's sun "upright streak" (`fx/shafts.js`) and dust devils are other tracks'.

## Review round 1 (fixes after 7e1be32)

| Commit | What |
|---|---|
| 31f35f5 | no rings / chevrons at the brink; slip faces near the feet |
| c565f6a | noon sand colour (tone, exposure, grade) |
| b095203 | one horizon (terrain ends in the near rank's colour), no cream cut-outs, orange low sun, far ranges index per tier |
| a16cc03 | clouds with edges, no Medium arcs, mottled star band, no bands on dune flanks at night |
| 7b8cce2 | seif-foot cliff fixed; tests 8 (allocation) and 9 (slopes) |
| 1423dfe | ripple anti-tiling on High |
| 4d3e6e7 | allocation test made robust |

### Per finding

1. **Contour rings and chevrons (blocker): fixed.** Two causes, both mine. (a) The ripple warp
   at 1.0 x height made the ripple coordinate `x + h`, whose crest lines are height contours
   (closed rings and chevrons wherever the dune curves); back to `RIPPLE_WARP = 0.35`. (b) The
   slip tongues read `uMacro` at `(P . down, P . across)` with `down` turned per pixel by the
   normal: with `P` thousands of metres out, a few degrees of turn sweep the texture through
   rings. Tongues are now read in the fixed wind frame, only on faces that face downwind
   (weight from the smooth vertex normal; an across-wind frame tried in between drew bands
   along linear-dune crests at night), and the slip weight is cut where `N.y > 0.87..0.93`
   (it no longer reaches over the brink). Captures clean on High, Medium, Low:
   `v2t-gamecam-golden`, `v2t-medium-gamecam-golden`, `v2t-low-gamecam-golden`,
   `v2t-wide-golden`, `v2t-shimmer-noon`, `v2t-wide-night`, `v2t-pan-noon`.
2. **Slip faces a blur at foot level: partly.** The 200 m tongue lobe fades within 14 m; narrow
   near tongues (grain map broad noise, 1-2 m x 8 m, Medium+, slip pixels within 40 m); grain
   speckle and grain normal boosted on slip faces; a disturbed band at the foot (`swFootK`);
   crest streamers fade within 22 m (they were pale stains under the feet). `v2t-slip-near`
   (new) still reads soft between 5 and 12 m: the grain layer has faded there (footprint) and
   nothing hands its energy down yet (S4 "no detail horizon" not built).
3. **Noon one dark orange: mostly fixed.** Tone leans to A (base 0.8), floor -8%, noon exposure
   1.44 / morning 1.68 (+20% / +5%, the bible's tuning band; `tests/lighting-table.test.js`
   updated), noon grade sat 1.0 / contrast 0.10, afternoon 1.0 / 0.09 (spec section 8 row
   updated: the 1.04 / 0.20 row's S-curve and saturation made the orange). Lit sand in
   `v2t-gamecam-noon` (180, 152, 113), target (194, 160, 117): -7 / -5 / -4%, hue right; in
   `v2t-ride-noon` from 45 m (173, 138, 101): -11 / -14 / -14% (haze over the far half).
   The ruled seif crest is NOT fixed: D5 summits were built and removed (they doubled the
   steep sand points and moved a butte test and a bloom field); D2 on T2 / T4 and M4 not built.
4. **Horizon strip: partly.** One colour rule: the terrain's end fades to the near dune rank's
   own colour (`swFogEnd`, written by `farRanges.end` each frame, same formula as the rank's
   foot) instead of the pale horizon, and the dune ranks carry 0.75 of their sand tone (was
   0.4). On Low (`v2t-low-horizon-noon`) the band is now hazy sand meeting the land without an
   edge; it is still a band of even tone (no inner ranks) about 40 px tall. A `swHorizonColor()`
   GLSL function was not factored out: the fog computes the dome's `hor` with the same
   uniforms and formula.
5. **Cream cut-outs, white sun: fixed.** Fog in-scatter toward the sun is capped at
   `max(hor, 1.05 x horizonSun)` (the dome's dust-glow colour), so hazed mesas are darker than
   the sky (`v2t-dawn-pools`). Sun disc flattened up to 8 degrees, reddened harder, and dimmed
   along the dust path (`sI` 0.5..40) so the tone map keeps its hue: a warm disc in
   `v2t-sun-golden`, still small (it is 0.53 degrees).
6. **Clouds smears, Medium arcs: partly.** The second cloud read runs on Medium too (its
   unstretched coverage breaks the streaks), cirrus stretch 0.03 : 0.07 (was 21:1), fibres
   from the streak read's fine fbm, narrower threshold, High edges eroded by a fine read:
   `v2t-sky-noon` shows clouds with ragged edges; `v2t-medium-sky-noon` wisps, no arcs.
   K3 (cumulus slab) and K4 (cloud shadows) NOT built.
7. **Half the spec not built: still mostly true.** Built this round: S4 anti-tiling (High),
   parts of S5, test 8 (allocation), test 9 (slopes). NOT built: D3, D4, D5, M4, M5, S3 sheen,
   S6, A3, A4, A5, K3, K4, test 5 (crest ends). Test 3b / 7 thresholds unchanged.
8. **Steeper slopes (minor): fixed where it was a cliff.** The worst point was a small seif
   whose V3 lee mask brought ~8 m of transverse dunes back within 4 m (slope 1.8 at
   (4763, 5647)); linear dunes now let them back over `0.6 wl + 14 m` past the toe. Sand
   points steeper than 0.70 that revision 2 did not have: 90-99 of 207 000 (HEAD before: 91-102,
   with the cliff), test 9 pins it under 0.06% and the cliff square under 0.75. The rest are
   faces of 0.71-0.9 where a small dune meets the foot of a 5-7 m dune's face (the V3 / V1
   blend places the two crests apart): not fixed.
9. **Star band stripes (minor): fixed.** Value-noise mottling, dimmer glow.
10. **Ragged far shadow edges (minor): not this track** (`terrainShadow*.js`): for the
    integrator, `v2t-golden-cross` right side.
11. **Tests timing out / perf (minor):** `npm test` passes 560 / 560 with `--testTimeout=20000`;
    with the default 5 s, `worm-visual-fx` and `dressing-review` (not this track's files)
    still time out at random when other tracks load the machine (CPU 50-80% during this round).
    Perf: see below.
12. **Far ranges rasterised then discarded (minor): fixed.** Low / Medium draw a second index
    (layers 1, 2, 4) sharing the attributes; the shader has no per-layer discard.

### Hooks in other files

Unchanged: only `src/fx/post.js` line 363 (one line, marked).

### Frame time after review 1

`npm run perf -- --presets low,medium,high --scenes dunes,ride --no-attrib --repeat 3 --wait-idle 10`,
then the same with `--root .baseline` (720669f). Both runs waited the full 10 minutes and still
had 3-4 other headless browsers on the GPU (every row flagged busy), so only "best second" is
worth reading, and even that moved by 2x between runs of the same build (base medium ride 64.9).

| Preset | Scene | base best (gpu) | branch best (gpu) |
|---|---|---|---|
| low | dunes | 20.6 ms (34.8) | 17.6 ms (14.0) |
| low | ride | 19.3 (15.4) | 17.7 (15.5) |
| medium | dunes | 27.3 (50.1) | 31.0 (70.3) |
| medium | ride | 64.9 (71.9) | 31.5 (69.7) |
| high | dunes | 25.5 (46.6) | 28.8 (100.7) |
| high | ride | 26.6 (162.9) | 32.9 (72.6) |

Reading: Low is not slower. Cost added this round by design: Low none (the far ranges now
submit three layers instead of rasterising five; the fog end adds 4 ALU); Medium one cloud
fetch per sky pixel and the near-tongue fetch on slip pixels within 40 m; High one ripple fetch
where the 11 cm layer is visible and one cloud fetch per sky pixel. The Medium +0.8 ms and High
budgets are still NOT proven on this machine: re-measure when the other tracks are idle.

### Play-test after review 1 (`npm run playtest`, machine loaded by the other tracks)

- Base snapshot (`.baseline`, 720669f): 26 / 27 (27 `no-debug` timed out waiting for a selector).
- Branch run 1: 20 / 27. 12 `ride-avoid-rock` never got within 148 m of its rock; the ride then
  went to salt-bell, and at 16 the Caller walked into the Waker's body after the dismount
  (capture `shots/playtest/16-wake-beacon.png`: the hide fills the frame) and never reached the
  spire; 17, 19, 22 and 25 follow from that beacon not being woken; 27 as on base.
- Branch run 2: 24 / 27. 12 passed (rock 900 m away, closest 97.5 m), 16 woke ember-reed;
  17 saw the "Six remain" toast instead of the horn toast within 4 s, 18 timed out waiting
  for the Waker, 27 as on base.
- No page errors in any run. The failures move between runs with the route the ride takes;
  none points at terrain or sky (the only height change this round is the seif-foot mask,
  sites identical). Worth a re-run on an idle machine before merging.

## Review round 2 (fixes after 22f2f7a)

| Commit | What |
|---|---|
| 40c9372 | grain to ~40 m on every tier, slip brink drawn by the per-pixel slope, ripples thin out before the brink, noon light |
| 4fcd60a | K3 cumulus, Medium cirrus patches, K4 cloud shadows, orange low sun with a core |
| 6469cc7 | D5 seif summits / saddles and a 200 m crest meander; seif-toe return zone 0.8 wl + 22 m; guard for one bloom candidate |
| ac9d372 | M3 snap blended from 6.5 m (no terraces), near dune rank inner silhouettes, night band beam, softer mottle |
| 1ebe0d4 | Low: coarse grain only where it shows (frame time back to base) |
| 127c708 | cloud shadows High+ only; Medium cumulus billow without an extra fetch |

### Per finding

1. **Sand at the feet a blur (major): fixed, measured.** Causes: on slip pixels the ripples are
   off by design and the 0.8 m grain read is gone ~3 m out, so 3-40 m had nothing; the slip
   mask's edge followed the vertex weight's iso-line, which zig-zags across the triangles
   (the "comb of dark teeth"). Now: a second grain read at 4x the tile (3.2 m) carries the
   grain normal and speckle from ~3 m to ~10 m, and its broad channel a 0.3-3 m mottle to
   ~40 m (Medium+; Low gets the grain part only, where it shows); the near grainflow tongues
   run on every tier (+26%); the slip edge is drawn by the per-pixel slope with the vertex
   weight only as a low gate (0.04-0.35); ripples thin out by `1 - 0.75 ss(0, 0.55, aLook2.x)`
   before the brink instead of stopping at it; the foot band is keyed on slope too.
   `v2t-slip-near` bottom third local contrast 1.44 -> 1.97; `v2t-gamecam-golden` (High,
   Medium, Low): grain up to the feet on the lit face, no teeth at the brink.
2. **Noon / morning carpet (major): partly.** Colour: lit sand in `v2t-ride-noon` (rows
   380-900) (185, 154, 119) against #C2A075 (194, 160, 117): -4.6 / -3.8 / +1.7% (in spec);
   median luminance 159 (`v2t-gamecam-noon` 162). Lever: noon key E 3.0 -> 3.5, morning 2.5 ->
   2.9, sky E 0.75 -> 0.86 / 0.6 -> 0.72 (`lightTable.js`; key : sky stays over 3.5, the test).
   Sky E alone moved the mean by under 1% (the hemisphere term is ~12% of lit sand), so the key
   carried it; exposure untouched. Noon / morning horizon warmer (0xb0aa9e, 0xaeaca6). Crest /
   floor: floor -12% (was -8%), crest +12% (was +9%), tone base 0.9. Far tongue lobe contrast
   halved past 20-40 m. D5 built for `linearDunesV3()`: the ridge is scaled vertically 0.8-1.0
   along its length (summits / saddles every 300-500 m) so footprint and nesting masks stay
   put (scaling A instead moved the lee toe and stacked small dunes onto it: test 9 went to
   0.10%), plus a +-12 m crest meander at ~200 m. The seif in `v2t-ride-noon` now kinks, but
   still reads as one long line from 45 m. NOT built: D2 on T2 / T4, M4 (mesh edges on the
   brink). Crest : floor ratio not measured by a mask (no tool for it).
3. **Sky empty, Medium blob / streak, white sun (major): fixed.** K3: a cumulus layer under
   the cirrus (lower plane, world-anchored), puffs from the Worley channel grouped by the
   coverage channel, a level base (density one step toward the horizon cuts the puff; base
   shaded blue-grey), lit / shaded side from a read toward the sun, billowed rims (High: a
   finer fbm read; Medium: the cirrus read's fbm). Cumulus thin out through dusk, none at
   night. Cirrus threshold widened (cover up), and Medium mixes in the same puff / coverage
   read as High. `v2t-sky-noon`: large cirrus field plus 5+ cumulus with lit tops and shaded
   bases; `v2t-medium-sky-noon`: patches and cumulus, no ruled streak. K4: cloud shadows on
   the sand (High+): the point is projected along the sun to the 2 km cloud plane and the same
   cumulus density is read (2 fetches, lit pixels); the dome is world-anchored by the same
   formula, so a shadow sits under its cloud (salt pan in a 400 m test view shows them).
   Sun: under ~10 degrees the disc REPLACES the sky with orange (red 1.45x the glow's), with a
   core 1-2 radii wide; added light bleached to white in ACES. `v2t-sun-golden` 12 px patch
   (234, 188, 137): blue 0.585 of red; disc + core ~25 px.
4. **Half the spec not built (major): partly.** Built this round: S4 second read (no detail
   horizon), S5 foot band by slope, K3, K4, D5 (linear). Still NOT built: D2 on T2 / T4, D3,
   D4, M4, M5, S3 sheen, S6, A3, A4, A5, test 5 (crest ends). Thresholds NOT restored: the
   probe still gives erg footprint 35 m (spec 45-52) and flat runs 18% (spec 12%); they wait
   on D3 / D2-T2 (the remaining flats are floors between the big dunes). Test 7 stays 1.35.
   Test 9 passes at 0.053% of sand (66 points; base of this round 49) with the D5 meander.
5. **Horizon band on Low / Medium (minor): fixed.** The near dune rank draws an inner line of
   lobes at two scales with the band above it 38% paler (a farther rank), ALU only, and its
   top edge is antialiased over 3 px. `swHorizonColor()` NOT factored out.
6. **Terraces on the crest (minor): fixed.** Snap gate 6.5-9 m and blended by the gate (was a
   switch at 0.5). `v2t-shimmer-noon` crop: no stepped lines.
7. **Arrowhead ticks (minor): not reproduced.** Recaptured `v2t-top-am`: no ticks at the brink.
   Their V shapes in the review capture match the bird flock's shadows (they move between
   captures); the slip edge itself no longer follows the vertex iso-lines either.
8. **Frame time (minor): measured, see below.** The missing GPU column is not the branch: base
   rows also show "-" at random (the timer query is disjoint under load).
9. **Night streak (minor): fixed.** The band's glow is broader, fainter and fades within ~18
   degrees of the planet. Far shadow edges: not this track (unchanged).

### Frame time after review 2

`npm run perf -- --presets <p> --scenes dunes,ride --no-attrib --repeat 2-3 --seconds 5
--warmup 4 --wait-idle 2`, alternated with `--root .baseline`; every row flagged busy (other
tracks' browsers), so best second and GPU only.

| Preset | Scene | base best (gpu) | branch best (gpu) |
|---|---|---|---|
| low | dunes | 16.2 (14.5), 15.8 (-) | 13.6 (13.9), 14.3 (14.1) |
| low | ride | 16.7 (14.6), 15.7 (12.7) | 15.0 (15.0), 16.0 (15.1) |
| medium | dunes | 31.6 (638), 26.3 (33.0) | 9.5 (29.3) |
| medium | ride | 45.7 (-), 47.0 (39.1) | 42.3 (-) |

Low: best second not slower; the ride GPU column is 0.5-2.4 ms over one base run and level
with the other. Before the Low gate (1ebe0d4) Low was 19.3 / 20.6 ms (+3 ms): the mottle read
ran over most of the terrain. Medium: the numbers swing 2-3x between runs of one build; with
cloud shadows on Medium the branch read 38.0 / 50.2 ms against 26.3 / 47.0, so they are High
only now. Cost by design now: Low + one grain fetch near the feet and on slip pixels within 40 m;
Medium + one grain fetch within ~150 m, three cloud fetches per sky pixel (cumulus); High + one
more cloud fetch and two per lit sand pixel (shadows).

### Tests and build

`npm test` 559-560 / 560: `worm-visual-fx` "landing burst" times out at 5 s when the other
tracks load the machine, and passes alone (10 / 10). `npm run build` passes. New helpers:
`tools/v2t-sitediff.mjs` (placed sites and bloom fields against the fixture / table),
`tools/v2t-steep.mjs` (test 9 points with their layer).

### Hooks in other files

Unchanged: only `src/fx/post.js` line 363 (one line, marked).

### For the integrator

- `ctx.world.atmo.cloud` is the sky layers' uniform set (cloud tile, drift, cover); the terrain
  reads it for K4. Clouds are world-anchored now (they keep their place as the camera moves).
- Noon key E 3.5 / morning 2.9 (was 3.0 / 2.5) lights every lit material 15-17% more at those
  hours; Caller, Waker and rock looks should be checked at noon.
- D5 / the meander move linear-dune ground by up to ~12 m sideways and ~20% of their height:
  `v2t-gamecam-golden` now stands on the stoss side of the ridge. All recorded sites identical.

### Play-test after review 2

`npm run playtest` at 1ebe0d4+: 27 / 27 steps passed, 0 page errors (ride-avoid-rock closest
96.9 m, ember-reed woken, all-beacons finale complete, no-debug run clean).
