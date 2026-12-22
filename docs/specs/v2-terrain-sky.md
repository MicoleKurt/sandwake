# v2 terrain and sky: making the sand sea and the sky read as a real desert

Track `v2/terrain` (worktree `sandwake-worktrees/v2-terrain`, base 720669f). This file is the
work order for the coder of this track. It adds to `scenery-realism.md`, `realism-bible.md`
and `docs/notes/look-terrain.md` / `sand.md`; where it is more specific, it wins.

Direction for this round: more realistic scenery, to the standard of a premium game.

Files this track may change: `src/world/terrain.js`, `terrain.worker.js`, `heightfield.js`
(shape of sand only), `sandMaterial.js`, `textureBake.js`, `textures.js`, `sky.js`,
`src/world/sky/*`, `src/world/terrainLook/*`, `lightTable.js`, `src/fx/grade.js`,
`tools/views/v2-terrain.json`, tests for these, this spec and `docs/notes/v2-terrain.md`.
Anything else is another track's or shared: section 9 lists the only places where a hook of
at most 15 lines may be needed.

Standing rules: all art generated in code; no audio files; original work only; Low must not
get slower; no per-frame allocations; rock, camp, oasis, beacon and every recorded dressing
site stay exactly where they are (3.7).

---

## 1. Evidence

Captured on this branch at 720669f with `npm run shots -- <view>` (1600 x 900, High unless the
name says otherwise). Views are in `tools/views/v2-terrain.json`. Two numeric probes of
`heightfield.js` and a hillshade of `heightAt()` were made in Node (no browser, no shader);
their numbers are quoted in section 2.

| View | Pose | What it is for |
|---|---|---|
| `v2t-top-am`, `v2t-top-noon` | 260 m above (-1350, -1350), looking down, 0.33 / 0.5 | the ribbon fault, with and without shadow |
| `v2t-dbg-top-gate`, `-slip`, `-crest`, `-concave` | same, `uSwDebug` 8 / 3 / 5 / 6 | what the shader paints on the ribbons |
| `v2t-ride-noon`, `-golden`, `-dusk`, `v2t-medium-ride-noon`, `v2t-low-ride-noon` | 45 m up, pitched down (riding camera) | middle distance as seen from the Waker |
| `v2t-mid-lines-noon`, `-am` | 30 m up | same fault, lower |
| `v2t-gamecam-noon`, `-golden`, `v2t-near-noon`, `-golden`, `-dusk` | on-foot camera and 1.7 m eye | near sand, ripples, sparkles |
| `v2t-wide-golden`, `-dusk`, `-night`, `v2t-golden-cross` | 12 m eye | wide views by time of day |
| `v2t-sky-noon`, `v2t-sun-noon`, `v2t-sun-golden`, `v2t-sky-night` | sky | cloud, sun, stars |
| `v2t-horizon-noon`, `v2t-pan-noon`, `v2t-shimmer-noon` | 35 degree lens at the horizon; Kessamir pans; 30 degree lens grazing the sand | horizon, pans, grazing detail |

### 1.1 What still looks fake (worst first)

1. **Winding ribbons** (`v2t-top-am`, `v2t-golden-cross`, `v2t-ride-noon`,
   `v2t-low-ride-noon`, `v2t-pan-noon`). Every corridor is ruled with parallel, worm-like
   ridges about 50 m apart that wind with one regular rhythm, never end and never join. With
   a low sun each throws a dark tongue with a saw-toothed edge; at noon each is a pale band
   with a dark hairline. From the riding camera this is the whole picture. Cause: section 2.
2. **Dune shapes.** Outside the few big ridges nothing has a slip face: 3% of the erg is
   steeper than 0.5 and the median lee slope of the small ridges is 0.26 (probe). The big
   seif ridges are bands of constant width and height with no summits or saddles
   (`v2t-wide-golden`: the crest is one ruled diagonal). Star dunes are a cone with blades,
   not ridges whose faces meet at a summit.
3. **Noon colour** (`v2t-ride-noon`, `v2t-near-noon`, `v2t-gamecam-noon`). One orange-tan
   from the feet to the horizon; the only variation is the ribbon paint. Slopes facing away
   from the sun are not readably darker; no pale crest, no coarse dark corridor floor.
4. **Ripples** (`v2t-gamecam-noon`, `v2t-near-golden`). Good within 6 m. They then stop at a
   visible distance (about 15 m in `v2t-gamecam-noon`: ruled sand at the Caller's feet, smooth
   plastic beyond). Crests are too straight and too evenly spaced over the whole frame
   (`v2t-near-golden` reads as printed corduroy), and they do not turn with the slope.
5. **Dot grid** (`v2t-shimmer-noon`). At a grazing angle the sand 8-30 m away is covered in
   dark discs set in rows. Reading of the picture: the contact ring and cast shadow of the
   hashed pebble layer (`swPebAO`, `swPebShadow`, 0.4 m cells) drawn where no stone is drawn,
   or the 10 cm gravel cells (`swGcF` block). *Confirm by capture* (S6) before fixing.
6. **Sky at noon** (`v2t-sky-noon`, `v2t-sun-noon`). The only cloud is a few large
   out-of-focus smears: nothing has an edge, a base, a lit side or a shaded side. The sun is
   a white ball of fog about 6 degrees across with no disc. The gradient is one mix from
   horizon to zenith; the sky far from the sun is no deeper than the sky beside it.
7. **Horizon** (`v2t-ride-noon`, `v2t-low-ride-noon`, `v2t-horizon-noon`). Three ruled edges
   stacked: the end of the streamed terrain, a pale strip (the fog colour the dome draws
   below y = 0), and the far ranges, which are two flat cut-outs with a hard top edge and no
   change of tone from foot to top. Nothing relates the ranges to the dunes in front.
8. **Shadows** (`v2t-golden-cross`, `v2t-wide-night`). Shadow sides are one flat value: no
   warm light thrown back from the lit slope opposite, no gradient toward the foot. The
   terminator on big dunes is a cut (`v2t-wide-golden`, the near dune).
9. **Sparkles** (`v2t-near-golden`, `v2t-sun-golden`). Few, each 2-4 px after bloom, and
   coloured ones (red, orange) float over dark sand in `v2t-sun-golden`.
10. **Golden hour and dusk** (`v2t-sun-golden`, `v2t-wide-dusk`). The sun is a small white
    dot with a weak glow; the land in front is a flat brown-black with no rim light on crests
    and no glowing dust. Dusk has a pleasing gradient but a third of the frame is a red wash
    with no structure.
11. **Night** (`v2t-sky-night`, `v2t-wide-night`). Cloud covers half the sky as pale blurred
    smears, lighter than the sky everywhere; stars are one size and one colour, spread
    evenly. The ribbons show as dark hairlines on even blue-grey sand.

Not this track (so nobody chases them here): the scatter stones visible as pale specks in
every noon view (`scatter.js`); the upright light streak beside the sun in `v2t-near-golden`
(*confirm*: a beacon beam or `fx/shafts.js`); the dust devil in `v2t-ride-golden`.

Harness note: the first view of a run is captured before the terrain is ready (the tool
prints "not ready after 15 s"; the frame is a grey plane: `v2t-wide-noon` came out this way
twice). Put the throwaway view `v2t-warmup` first in every capture list.

---

## 2. The ribbons: cause

Proved from the height function alone: a hillshade of `heightAt()` over 800 m and 3200 m
squares at (-1350, -1350), with no shader and no mesh, shows the same ribbons. The cause is
the height function; the paint and the mesh then make it worse. Four parts, heaviest first.

### 2.1 `heightfield.js`, `transverseDunes()` + `duneProfile()`: a kerb in a flat cell

Each transverse layer (`T3_AMP` 55 m cells, `T1_AMP` 150 m, `T2_AMP` 290 m, `T4_AMP` 560 m)
puts exactly one ridge in every cell `floor(aw / lambda)`. The ridge's footprint is tied to
its amplitude (`WIND_RATIO * A` plus `LEE_RATIO * A`, stretched a little by the T1b factors
`kw` / `kl`), not to the cell. Probe: along-wind transects every 20 m across 800 m squares,
0.5 m step, every local crest that rises 0.3 m or more:

| Site | crests | median rise | p10 / p90 | median footprint | median spacing | under 6 m | their lee slope | dead flat | slip (> 0.5) |
|---|---|---|---|---|---|---|---|---|---|
| erg (-1350, -1350) | 522 | 2.16 m | 0.79 / 5.69 | 29 m | 51 m | 91% | 0.27 | 23% | 3.3% |
| erg (-900, 600) | 685 | 2.50 m | 1.15 / 6.93 | 31 m | 49 m | 84% | 0.26 | 25% | 5.4% |
| erg heart (-2600, -2200) | 547 | 2.82 m | 1.16 / 9.81 | 31 m | 50 m | 72% | 0.25 | 20% | 3.2% |
| Kessamir (200, -4700) | 695 | 0.73 m | 0.43 / 2.16 | 20.5 m | 49 m | 97% | 0.24 | 61% | 0.7% |
| pans (100, -2700) | 500 | 1.88 m | 0.63 / 6.18 | 34.5 m | 49.5 m | 90% | 0.25 | 20% | 2.2% |

So between the big ridges the ground is a 2 m high, 29 m wide ridge every 50 m, with flat
ground between, a 15 degree lee that is neither a slip face nor a swell, and the same
cross-section along its whole length. Three more properties make it read as a drawn ribbon:

- *Regular winding.* The crest line is `aw = a + 0.3 * lambda * N2.simplex(c / (2.4 * lambda) + sd, a / (5 * lambda))`:
  one octave whose wavelength and amplitude are both tied to the cell, so every ridge swings
  up to about 38 degrees off the across-wind line every 130 m (55 m layer) in the same rhythm.
- *No ends, no joins.* The amplitude factor `0.35 + 0.65 * m` never reaches zero and `cell`
  does not change along `c`, so each ridge runs unbroken across the chart.
- *Creases at the feet.* `profileSide()` meets the flat at the lee toe with a slope break,
  and the T1b budget (`PROFILE_BUDGET` 1.65 m) clamps the V2 change, adding creases where it
  bites.

### 2.2 `terrain.worker.js` + `sandMaterial.js`: the ridge is then outlined in paint

`aLook.x` is `S.form / 16`, and `S.form` is switched by the boolean `profileZone` (the crest
and slip band of whichever layer holds the point). `v2t-dbg-top-gate` shows it: a white band
exactly on every ribbon, black elsewhere, edges stair-stepped at the vertex spacing.
`swGate` and `swBig` come from it and gate `swCrest`, `swConcave` and `swSlip`, and through
them the `swTone` terms (`+ 0.08 * swSlip`, `+ 0.17 * swSlip * swBig`, `+ 0.08 * swCrestP`,
the foot darkening), the ripple gap on crests and the tongues. At noon: a pale band with a
dark line at its foot along every ribbon, whatever the light does.

### 2.3 `terrain.worker.js`: crest snapping and aliasing

On tiles with 2 m spacing or more (`CREST_SNAP_SPACING`) vertices are lifted to the crest
height, which widens a 3-7 m lee into a welt one vertex wide. On 4-16 m tiles a 29 m
footprint is 2-7 vertices, so the ridge beads and its normal changes between LOD levels.

### 2.4 Far terrain shadow

The dark tongues in `v2t-golden-cross` have saw-toothed edges: a 2 m ridge under a low sun
throws a shadow tens of metres long whose edge is resolved by a handful of bake texels. This
goes with 2.1 (ridges under 1.8 m get a round crest and no slip face, so they throw no
hard-edged shadow). `terrainShadow*.js` is not in this track's list: do not edit it for this.

Not the cause (checked in the captures and the hillshade): the macro texture, the ripple and
grain textures, the strata lines.

---

## 3. Dune morphology (heightfield revision 3)

All in `heightfield.js`. `HEIGHTFIELD_REV = 3`. Keep the mechanism that exists: a module flag
(`profileV2` today) is false while the camp and beacon sites are frozen, so sites are chosen
on the V1 ground exactly as now; `siteGuard(x, z)` blends to the *current* (revision 2)
heights within `GUARD_IN` .. `GUARD_OUT` of every recorded site. Revision 3 is therefore
`h = mix(h_rev2, h_rev3, guard)`. Keep the revision 2 path intact and callable
(`heightAtV2()` for tests, like `heightAtV1()`); evaluate it only where `guard < 1` (the
`GUARD_GRID` fast path already says so).

Wind: every form is built in the (a, c) frame of `PREVAILING_WIND`. Slip faces face +a
(downwind) on every transverse, barchan and zibar form; ripples (S4), streaks, cloud drift
(K3) and cloud shadows (K4) use the same vector. Test 3.8.4 asserts it.

Ranked by visible gain. D1, D2 and D6 remove the ribbons: do them first and capture before
going on.

### D1. Small transverse dunes fill their cell (replaces the kerb): highest gain

New `duneProfileV3(u, xc, A, lambda)` used by `transverseDunes()` for every layer where
`A < 6` (blend 5 .. 7 m into the existing V1 profile so nothing pops at the limit).

- The stoss (windward) side runs from the previous cell's lee toe to the crest: length
  `Ls = lambda - wl`, with `wl` the lee length below. There is no flat inside a cell.
- Stoss shape, `s = (u - toe) / Ls` in 0..1: `h = A * pow(s * s * (3 - 2 * s), 0.85)`. Zero
  slope at the toe (no crease), steepest at mid-slope (about `1.5 * A / Ls`, 0.06-0.10 for
  these layers), easing to zero at the crest: a round crest.
- Lee, by height:
  - `A < 1.8 m`: **zibar**, no slip face. Lee is the mirrored stoss curve over `wl = 7 * A`
    (greatest slope about 0.21).
  - `A > 3.2 m`: **slip face**. A straight face at the angle of repose,
    `REPOSE = tan(32 deg) = 0.625`, from the brink down to 22% of `A`, then a parabolic apron
    reaching zero slope at the toe: `wl = (0.78 + 0.44) * A / REPOSE`. The brink sits
    `0.04 * Ls` downwind of the crest (the stoss curve carries on, falling, until it meets
    the face): the brink is a sharp line and the crest above it is round, as on real dunes.
  - between: blend the two lee curves by `smoothstep(1.8, 3.2, A)`.
- Amplitude cap: `A <= lambda / 14` for layers under 6 m (keep `0.105 * lambda` above).
  Height : spacing then lies between 1:14 and 1:40.
- `profileMask`: keep it (it stops small dunes riding on big slip faces) but from the V3
  lengths. Delete `PROFILE_BUDGET`: the guard blend replaces it. `profileZone` goes (D6).

Expected probe after D1 and D2 (same script): erg dead flat 23% to under 12%, in patches
rather than strips; median footprint 29 m to 45-52 m; slip share 3% to 6-10%; no crest under
1.8 m with a lee steeper than 0.22.

### D2. Crest lines end, join and bend like real ones

In `transverseDunes(a, c, lambda, amp, sd)`:

- **Dislocations.** `P = N2.simplex(c / (6 * lambda) + 1.7 * sd, a / (14 * lambda) - sd)`.
  Phase: `aw += 0.5 * lambda * smoothstep(-0.06, 0.06, P)`.
  Amplitude: `A *= smoothstep(0.06, 0.32, abs(P))`.
  Where `P` changes sign the ridge tapers to nothing and its neighbour begins half a
  wavelength along: crests end in low noses and overlap. The amplitude is zero wherever the
  phase is in transition, so the height stays continuous (test 3.8.1).
- **Interdune flats.** `A *= smoothstep(0.18, 0.42, m)` with the existing `m`: where supply
  is low the layer vanishes for 60-200 m. These patches are the flats; the existing +-0.3 m
  undulation and the lag gravel look (`S.lag`) dress them.
- **Bends.** Replace the single warp by two: `0.10 * lambda * simplex(c / (2.4 * lambda) + sd, a / (5 * lambda))`
  plus `0.38 * lambda * simplex(c / (9 * lambda) + sd, a / (20 * lambda))`: the regular
  wiggle down to a third, broad irregular bends added.
- **Crescent plan.** Low parts of a ridge run ahead of high parts:
  `aw -= 0.22 * lambda * (m - 0.5)`. In plan the crest becomes a chain of crescents with
  horns pointing downwind.

Cost: two more `simplex` calls per layer, about 8 per sample in the erg (measure, 3.9).

### D3. Sand-starved ground: isolated barchans over zibars

Kessamir, the Ribs, Ashen, the Narrows bays and Emberfall have `T1_AMP` 2.2-4.5 m in 150 m
cells: today, kerbs on a flat (Kessamir: 61% dead flat, median rise 0.73 m).

- With D1 the `T1` / `T3` layers there become zibars (round, cell-filling, no slip face).
- Add `barchan(x, z)`: a jittered grid like `starCell()` (cell 210 m, at most one dune, fully
  inside its cell, cached in a `Map` of `Float64Array` exactly as `starCache`). It exists
  with probability `0.55 * lagAtCentre` (blended `LAG_BASE`), never where `W[0] > 0.6` (the
  erg), where `W[SALT_R] > 0.3`, where rock stands above the floor by 1 m at the cell centre,
  or where `duneAttenuation()` or `siteGuard()` at the centre is under 1. Height `H` 3-8 m.
  In dune coordinates (`u` along the wind from the centre, `v` across): half-width
  `Wd = 9 * H`; `g = max(0, 1 - (v / Wd)^2)`; local height `Hl = H * g`; local length
  `Ll = 8 * H * sqrt(g)`; horn advance `u0 = 4.4 * H * (v / Wd)^2`. Height is
  `duneProfileV3` with crest at `u0 + 0.6 * Ll`, amplitude `Hl`, cell length `Ll` plus its
  lee: a crescent whose slip face in the middle fades to zibar horns (V3 drops the slip face
  under 1.8 m by itself). Combine: `dune = smax(dune, b, min(1.5, b))`.

### D4. Star dunes: ridges whose faces meet at a summit

`starDune()` keeps its cell, centre, `A`, `R`, arm count and twist (the summit and its height
do not move). New body: for each arm `k` (3-5), with `r` along the twisted arm axis and `t`
the signed distance across it,

- crest height `Hk(r) = A * pow(1 - r / R, 0.8) * (0.55 + 0.45 * (1 - r / R))`,
- section `hk = Hk - (steepSide ? REPOSE : 0.27) * abs(t)`, the steep side alternating with
  `k`, with the D1 apron below 22% of `Hk`,
- `star = smax` over the arms with `k = 3 m`: crests stay knife-sharp (each belongs to one
  arm), the valleys between arms are rounded, and at the summit three to five crest lines
  meet.

### D5. Big dunes (6 m and more): summits, saddles, round crest, apron

- `linearDunes()`: `A *= 0.80 + 0.25 * N.simplex(a / 420 + 5.1 * cell, 0.7 * cell)`: summits
  and saddles every 300-500 m along a seif ridge instead of a wall of constant height.
- Big-dune profile (`profileSide()` at `A >= 6`): ease the stoss slope from 0.26 to 0.10 over
  the last `0.12 * ww` before the brink (lowers the crest by about 2.5% of `A`), and replace
  the last 22% of the lee by the D1 apron (no crease at the toe).
- `T4` megaridges and `T2`: D2 applies (their dislocations fall kilometres apart: rare, as
  they should be).

### D6. `S.form` becomes continuous (removes the painted outline at its source)

`S.form` = the greatest over layers of `A_layer * w`, where `w` is a smooth window over that
layer's crest and lee: 1 from `xc - 0.15 * Ls` to the lee toe, falling to 0 over `0.2 * Ls`
before and `0.5 * wl` after, times the nesting masks as now. No boolean. Zibars
(`A < 1.8`) contribute nothing. `S.relief`, `S.pot`, `S.lag` keep their meaning.
New field `S.lee` (0..1): 1 on a slip face (the profile's own lee slope above 0.5), so the
worker no longer guesses slip faces from normals.

### 3.7 Sites (hard rule)

- Camp, plinths, beacon sites, oasis and rock are untouched (`campRock`, `plinthRock`,
  `regionRock`, `tharnFloor`, `chooseBeaconSites()` on the V1 profile, `duneAttenuation()`).
- Dressing sites recorded in `tests/fixtures/look-terrain-sites.json` stay identical. After
  each heightfield step run `node tools/look-terrain-sites.mjs`; where a site moved, add
  guard points to `terrainLook/siteGuards.js` and repeat until the fixture test passes with
  the fixture unchanged. Expect more than revision 2's 91 guards, because big dunes change.
- `glassbloom` fields: the existing glassbloom test must pass unchanged.
- Height change limits outside guards (test): layers under 6 m are free; a point on a dune
  of 6 m or more moves at most `0.3 * A_local + 3 m`; star summits move under 0.5 m.

### 3.8 Tests (`tests/v2-terrain-heightfield.test.js`)

1. Continuity: over 200 000 random sand points, `abs(h(p + 0.25 m) - h(p)) <= 0.19`
   (no step; slope never above 0.75).
2. Repose: in the three erg squares 5-12% of sand samples have slope 0.5-0.66; none over 0.70.
3. No kerbs: the probe of 2.1 (commit it as `tools/v2-terrain-probe.mjs`): erg dead flat
   under 12%, median footprint at least 0.8 of median spacing, crests under 1.8 m have lee
   slope 0.22 or less.
4. Wind: every sand sample steeper than 0.5 outside star dunes faces within 60 degrees of
   `PREVAILING_WIND` (linear dunes: within 60 degrees of across-wind, either side).
5. Crest ends: along 20 across-wind lines 4 km long, each small layer's crest is lost and
   found again at least once per 1.5 km.
6. Sites: fixture identical; `BEACON_SITES` identical to 720669f; `heightAt` within 38 m of
   the camp identical.
7. `S.form` has no jump: `abs(form(p + 1 m) - form(p)) < 1.2 m` over 100 000 points.
8. Allocation: 100 000 `sampleTerrain` calls allocate nothing after warm-up.

### 3.9 Cost

Build time only (worker tiles, minimap, scatter queries): no frame cost on any tier.
Before the first edit, measure `sampleTerrain` over 400 000 points in Node (ms per 100 000)
and the tile build time; record both in the notes. Budget: `sampleTerrain` at most +35%. If
over, cache per-cell values (amplitude hash, `m`) the way `starCell` does.

### 3.10 Traps

- `profileMask` from new lengths can erase a small dune riding a big lee (T1b found 3.2 m
  jumps). Test 1 catches it.
- A phase jump with amplitude above zero is a cliff across the wind: the amplitude window
  must be zero wherever `smoothstep(-0.06, 0.06, P)` is neither 0 nor 1.
- `smax` with a fixed `k` at a dune's outline makes a moat or a step: scale `k` with the
  smaller height, as `starDune` does.
- The minimap relief changes: say so in the notes. Nothing stored depends on heights.
- The Caller walks on this and the Waker reads `heightAt`: no slope over 0.66 on sand, no
  interface change.

---

## 4. Mesh and vertex data (`terrain.worker.js`, `terrain.js`)

- **M1.** `aLook.x = S.form / 16` as now, but from the continuous form (D6), then blurred
  `[1 2 1]` in both axes on the padded grid so tiles agree at borders (extend the existing
  border test). `v2t-dbg-top-gate` must show soft blobs on dunes over 2 m only.
- **M2.** New attribute `aLook2` (Uint8 x4, normalised): x `S.lee`, y the local
  wind-deflection angle for ripples (S4), z and w free. Recycle its buffer exactly like
  `aLook`. Do not pack `lee` into `aMisc.x`: crest and lee overlap at the brink.
- **M3.** Crest snapping (`CREST_SNAP_SPACING`) only where `form >= 6 m` at the vertex.
  Smaller forms are round now and must not be lifted into welts.
- **M4.** The crest-following triangulation follows the brink (`lee` crossing 0.5) where one
  exists, so the sharp line in the mesh is the brink and the round crest stays round.
- **M5.** The fade of narrow forms out of the detail-slope texture is keyed on footprint
  (`Ls + wl`, under 3 vertex spacings), not on height.

Views `v2t-lod-a` / `v2t-lod-b` (the same dunes from two positions 40 m apart, 30 m up): the
same crests in both, no line present in one and absent in the other.

---

## 5. Sand shading (`sandMaterial.js`, `textureBake.js`, `textures.js`)

Program cache keys become `sandwake-terrain-6` / `sandwake-terrain-prop-6`. The wake block
(`VERT_NORMAL` loop, `DEPTH_WAKE`, depth material) stays textually unchanged. The prop
variant (`SW_PROP`, `createSandPropMaterial`, `sampleLook`) must keep matching the ground:
every new look input needs a prop default and a `sampleLook` value.

Ranked by visible gain.

### S1. No outline paint; colour from continuous physical fields (all tiers, ALU only)

Delete from `swTone` and the value terms everything keyed on `swCrest`, `swConcave`,
`swCrestP` and the brink band as lines. Keep `swSlip`, now from `aLook2.x` (the real slip
face) at full strength, for: no ripples, grainflow tongues, fresh pale tone. No gate is
needed: every slip face is on a dune over 1.8 m.

Colour then comes from continuous inputs that are already per-vertex or free:

| Input | Source | Effect on albedo (linear, relative to `SAND_ALBEDO`) |
|---|---|---|
| height on the dune | `aLook.z` | crest +9% value, toward yellow (G x1.02, B x0.97); foot -7%, toward red (G x0.97, B x0.94): grains sort by height |
| interdune floor | `aLook.y`, `aLook.w` | -12% value, coarse lag; gravel look on pans as now |
| aspect to the wind | `dot(N.xz, wind)` | stoss faces +3% and smoother; lee faces that are not slip faces -3% |
| slope | `N.y`, `aLook2.x` | slip face +6%, no ripples, tongues; other slopes over 0.35: ripples x0.6 |
| broad noise | `n170`, `n900`, 40 m macro | +-6% (was +-10%: the zoning now carries the variation) |
| moisture | new uniform `uDew` (set in `terrain.js` from the time of day: 1 at 0.24-0.27, 0 by 0.33) x `aLook.y` | dawn only: floors and feet -10% value, roughness 0.8 to 0.65, ripples x0.8. Oasis wet zone unchanged |

Pass: in `v2t-ride-noon` and `v2t-top-noon` floor, slope and crest differ by at least 12% in
value with a visible hue step, and there is no line that is not a brink, a shadow edge or a
footprint. Measure the mean of three 40 px squares (crest, mid-slope, floor) in the PNG:
crest : floor at least 1.12. The lit erg mean at noon stays within 6% of `#C2A075` (the
check revision 2 skipped).

### S2. Soft terminator and bounce light (all tiers, ALU; one uniform)

In `FRAG_LIGHTS` (the block patched after `getDirectionalLightInfo`):

- **Terminator.** Replace the hard `N.L` clamp on the form term by a wrapped one, `w = 0.10`:
  `d = clamp((NdL + w) / (1 + w), 0, 1)`, and tint the band `NdL` in -0.10..0.20 by
  `vec3(1.0, 0.84, 0.66)` at strength 0.5: the edge of every self-shaded slope gets a narrow
  warm fringe instead of a cut. Cast shadow (`sandwakeTerrainShadow`, the shadow map) still
  multiplies in full.
- **Bounce.** Add irradiance from sunlit sand:
  `Eb = uBounceCol * swSand * (0.5 * (1 - N.y) + 0.35 * swFloorK) * (0.4 + 0.6 * (1 - swTs))`,
  where `uBounceCol` is `world.atmo.uniforms.uBounceCol` (the sky already computes it:
  `L.bounce`), `swFloorK` is `aLook.y` (a face low in a corridor sees lit slopes) and `swTs`
  the terrain shadow. Shadows beside a lit face go warm and lighter toward the foot; shadows
  open to the sky stay blue. The `HemisphereLight` ground term stays as it is; cap the gain
  on a fully lit pixel at 4%.
- Pass: in `v2t-wide-golden` the shaded lee of the near dune is visibly warmer and 15-30%
  brighter near its foot than near the brink; `v2t-golden-cross`: no shadow is one flat value.

### S3. Grain glints at the right scale (Low: none; Medium: one layer; High / Ultra: two)

`swGlitter()` today: 6 mm and 30 mm cells, gains 3.0 / 1.5, radius up to 0.8 of the
footprint, cut at 15-25 m; bloom then spreads each to 2-4 px.

- Size: radius `0.35 * fp`.
- Energy: scale by `clamp(grainArea / pixelArea, 0, 1)` and clamp so the pixel stays under
  `1.4 / uExposure` in luminance (the bloom threshold in `post.js` is `1.5 / exposure`).
  Glints are warm white (`vec3(1.0, 0.97, 0.90)`), never coloured.
- Distance, cross-faded over one octave of footprint, no cut: 0-8 m discrete glints;
  8-80 m a **glint sheen**: the same facet lobe against a normal perturbed by a hash of
  `floor(swP.xz / fp)`, density falling as `1 / fp`, which reads as faint twinkling points
  along the sun's reflection path; beyond 80 m a plain narrow lobe (roughness 0.55, F0 0.04):
  a soft sheen on the sun side of far dunes with a low sun, nothing at noon.
- Pass in `v2t-near-noon` and `v2t-near-golden`: under 0.4% of sand pixels above display
  value 240; no bright blob over 2 px (connected components in the PNG); no coloured dot.

### S4. Wind ripples: right scale, turning with the slope, no tiling, no detail horizon

- **Scale.** Keep 11.1 cm (`RIPPLE_TILE_M / RIPPLE_CRESTS`): real impact ripples are 7-14 cm.
  Bring mean height : wavelength to 1:16 (`RIPPLE_HMAX` is `lambda / 14 * 1.3` today). On
  floors (`aLook.y`) lean on the coarse layer: granule ripples 0.4-1 m.
- **Bake** (`makeRippleHeight`): one crest ending or Y-junction per 0.5 m2 (counted in the
  texture test), crest wander +-12 degrees, wavelength varying +-25% over 1-3 m patches.
  `rippleProfile` (asymmetric) stays.
- **Direction.** Ripples lie across the local wind, which bends over the dune. Per vertex
  (`aLook2.y`): an angle within +-35 degrees from `atan(1.2 * dot(gradH, across))`; the
  shader turns the ripple UV basis by it. Where the angle changes fast, fade ripples x0.5.
- **No tiling.** Two reads of the ripple map at different offsets and a 0.16 rad turn
  (`swR2Uv` exists), blended by the 40 m macro noise with contrast restored
  (`(a * w + b * (1 - w) - 0.5) / sqrt(w * w + (1 - w) * (1 - w)) + 0.5`).
  High / Ultra: both reads. Medium: one read whose offset changes per 6 m macro cell across
  a blend band. Low: as now.
- **No detail horizon.** Each layer fades over one octave of its own footprint and hands its
  energy down, so mean brightness, roughness and anisotropy are continuous:

  | Layer | Wavelength | Full until | Gone by | What it leaves behind |
  |---|---|---|---|---|
  | fine ripples | 11 cm | footprint 0.03 m | 0.09 m | mean trough darkening, roughness, a sheen across the wind |
  | coarse ripples | 46 cm | 0.12 m | 0.4 m | same, smaller |
  | **new: streak layer** | 2.5-6 m, stretched 3:1 along the wind | 0.8 m (150-300 m away) | 2.5 m | the 40 m tone |
  | dune skin and 40 / 170 / 900 m tone | as now | horizon | | |

  The streak layer is another use of the existing `uMacro` fetch (no new fetch): +-5% value
  and a 0.04 slope, strongest on stoss slopes and floors, absent on slip faces.
- Pass, by sequence: `v2t-walk-0` .. `v2t-walk-4` (the on-foot camera moved 3 m per frame
  along a stoss slope): no frame has a line across the picture where ripples stop; crests
  stop being countable where they are under 2 px apart, not before. `v2t-near-golden`: no two
  crests run parallel and unbroken for more than 1.5 m.

### S5. Slip faces look like slip faces (Medium+: one fetch on slip faces only, as now)

Grainflow tongues 1-3 m wide starting at the brink, each a slightly paler, smoother lobe with
a darker rim, fading 80-260 m as now; a 0.3-0.6 m band of disturbed sand at the foot; no
ripples; roughness 0.9. Brink: a 1-2 px lit edge only when backlit (`swBack`).
Pass: `v2t-slip-near` (pose it 6 m from a slip face of 8 m or more once D1 exists, time
0.36): tongues read, the face tone is even, the foot is an apron with no dark line.

### S6. Dot grid (`v2t-shimmer-noon`)

Confirm first: capture `v2t-shimmer-noon` with the pebble block skipped, then with the
gravel-cell block skipped (add `uSwDebug` 12 and 13 for this). Then: a contact ring or
shadow is drawn only where its stone is drawn (same hash, radius and fade `swPf`); stones
are jittered inside cells and absent from 60% of them, so no row forms; the layer has faded
before a cell is under 3 px. Pass: no disc pattern at any distance in `v2t-shimmer-noon`
and `v2t-near-noon`.

### 5.7 Cost budget for section 5 (frame time, measured as in 10.2)

| Tier | Budget for all of section 5 | New fetches |
|---|---|---|
| Low | 0 ms: S1 deletes about as much ALU as it adds; S2 adds about 14 ALU, paid for by removing the `swConcave` / brink terms | 0 |
| Medium | +0.35 ms | 0 (the second ripple offset replaces a read, it does not add one) |
| High / Ultra | +0.6 ms | +1 (second ripple read) |

These are budgets, not measurements: nothing here is built yet. The coder measures each item
alone and records the number next to its budget in the notes.

### 5.8 Traps

- Never darken by curvature (`swConcave`, convexity lines): that is what the ribbons were.
- A wrapped diffuse term lifts the whole shaded side unless normalised (`/ (1 + w)`); check
  lit : shadow stays 3-4.5 at noon (bible).
- Clamp glints in scene luminance times `uExposure`, or they vanish at low exposure.
- Turning ripple UVs per vertex shears the texture where the angle changes fast: fade there.
- `uDew` must not touch the oasis shore terms (`swWet`, `swDamp`).
- The notes record an X3595 "gradient instruction in a loop" warning on Medium / Low: take
  gradients outside every loop and branch (`textureGrad`) for each new read.

---

## 6. Distance (`sky.js`, `sky/atmoLayers.js`, `sky/farRanges.js`)

### A1. One horizon, no ruled edges (all tiers, ALU): highest gain here

- The colour the dome draws below y = 0 (`below` in `SKY_FRAG`) and the colour the terrain
  fades to at the view distance (`swIn` in `FOG_FRAGMENT`) must be one function of
  direction: put it in `sky/atmoLayers.js` as GLSL (`swHorizonColor(rd)`), used by the dome,
  the fog chunk and `farRanges.js`, with the dust band (`skyDustBand`) inside it.
- Terrain end: the fade `smoothstep(0.8, 0.98, swFd / swFogAir.z)` starts at 0.6 (0.5 on
  Low, where the view distance is short) and the distance is perturbed by +-6% world noise,
  so the end of the streamed terrain is never a straight line.
- Pass: `v2t-horizon-noon`, `v2t-low-ride-noon`, `v2t-ride-noon`: no straight edge within
  1.5 degrees of the horizon other than the ranges' own soft tops; no pale strip.

### A2. Far ranges that belong to the land (Low / Medium: 3 layers; High / Ultra: 5)

`sky/farRanges.js` (`rangeElevation(layer, az, n)`, `createFarRanges`):

- The nearest two layers are **dune ranks**: rounded, asymmetric profiles built from
  overlapping lobes `pow(max(0, 1 - sq((az - c) / w)), 0.7)`, 0.3-0.9 degrees high, sand
  coloured, so the streamed dunes appear to carry on. Behind them the rock ranges (existing
  shapes), then one very low pale layer.
- Each layer: a vertical gradient (the foot 35% nearer the horizon colour than the top); the
  top edge antialiased over 1.5 px; in-scatter from the same fog functions at a nominal
  distance (8, 14, 22, 35, 60 km), so layers pale and blue with distance by the same physics
  as the terrain.
- Light: `N.L` from the profile's slope along azimuth gives each range a lit and a shaded
  flank in the morning and at golden hour; at dusk and night they are silhouettes darker
  than the sky behind.
- Pass: `v2t-horizon-noon`: four or more ranks told apart, each paler at its foot, none with
  a razor edge. `v2t-wide-dusk`: silhouettes, never lighter than the sky.

### A3. Layered haze (Low: off as now; Medium+: about 10 ALU per fogged pixel)

The T4 haze sheets were never built. Do it analytically in `FOG_FRAGMENT`, no geometry:

- A third layer, pool haze: scale height 12 m above the low ground (`swFogParams.z`),
  density by sun elevation from a second column of `HAZE_STOPS` in `atmoLayers.js`: dawn
  2.2e-3, golden 1.4e-3, noon 0.25e-3, night 0.6e-3 per metre. Modulated by one world-space
  value noise at the fragment (`0.55 + 0.45 * n(P.xz / 380)`) so it lies in pools.
- Its in-scatter toward the sun: `swFogSunColor` x 1.25 with a forward lobe
  `pow(max(mu, 0), 8)`: at golden hour corridors toward the sun glow; away from it they sit
  in blue-grey mist.
- Pass: `v2t-wide-golden` and `v2t-dawn-pools` (0.262, 30 m up, toward the sun): haze lies in
  the lows with crests standing out of it; each rank a clear step paler. At noon it is nearly
  absent: mean saturation of the nearest 300 m in `v2t-ride-noon` unchanged within 3%.

### A4. Aerial perspective tuning (all tiers, constants)

Keep the two-colour in-scatter. Set `betaDust` / `hDust` in `lightTable.js` `STOPS` so that
at noon a lit sand pixel has lost half its contrast at 2.5-3.5 km and 85% at 7 km. Today the
erg in `v2t-sky-noon` is hazed almost evenly from 800 m and the nearer ranks do not separate.
Far shadows turn blue (`swFogAirCol`); far lit faces stay warm.

### A5. Heat shimmer and mirage (shimmer: High+, exists; mirage: Medium+, ALU)

- Shimmer is already in the tone pass of `post.js` (`uShimmer`, `quality.heatShimmer`, up to
  2 px, High / Ultra). Verify by sequence: three frames 0.2 s apart of `v2t-shimmer-far`
  (a far crest line through a 20 degree lens at noon): the far crest moves 1-2 px, nothing
  nearer than 150 m moves. Changing its strength or mask is a `post.js` hook (section 9).
- **Mirage** (new, in `FOG_FRAGMENT`): at noon, far flat ground seen at a grazing angle
  shows a wavering pale sliver of sky.
  `k = uMirage * smoothstep(500.0, 1400.0, swFd) * smoothstep(0.016, 0.004, abs(swRd.y)) * swFlat`
  mixes the fogged colour toward `swHorizonColor(rd)` x 1.06; its lower edge moves by
  `0.003 * sin(P.x / 40.0 + 1.7 * t)`. `uMirage` goes in the free slot `swFogGlow.w`:
  noon weight x (camera under 6 m above the local ground) x (1 - storm). `swFlat` is 1 on the
  terrain material where `N.y > 0.995` (define `SW_FOG_FLAT` in `sandMaterial.js`), else 0.
- Pass: `v2t-pan-low-noon` (Kessamir pan, 1.6 m eye, 35 degree lens): a thin bright broken
  band on the far flat, not a ruled line; absent at 0.36 and from 45 m up.

### 6.6 Traps

- `fogUniforms()` and the fog chunk are shared by every material (I3): new terms are guarded
  by a uniform that is 0 on Low, not by a define other materials lack.
- Noise in the fog chunk runs on every fogged pixel of every material: one value noise (four
  hashes), skipped when the pool density is 0.
- Far ranges draw after the dome and before the terrain, `depthWrite` off, planet and stars
  behind them as now.
- The weather track reads `uStorm`: every new term multiplies `(1 - uStorm)`.

---

## 7. Sky (`sky.js` `SKY_FRAG`, `sky/skyLayers.js`, `sky/cloudBake(.worker).js`, `lightTable.js`)

The ringed planet, the ring-light at night, the day length and the `STOPS` names stay.

### K1. Gradient (all tiers, ALU)

Today: `mix(hor, uZenith, 1 - exp(-y * 5.5))`. Replace with three terms anchored on the same
`STOPS` colours (the art direction stays in the table):

- Vertical: path length `m(y) = 1 / (y + 0.15 * pow(y + 0.065, 0.6))` (the form already used
  for `airMass`); `t = 1 - exp(-0.11 * m)`; `sky = mix(uZenith, hor, t)`. The lowest 10
  degrees whiten fast, the upper sky stays deep.
- Angular: the molecular phase `0.75 * (1 + mu * mu)`, normalised to 1 at 90 degrees from
  the sun, applied to the zenith term at strength 0.35: the sky is deepest about 90 degrees
  from the sun and brighter toward and away from it.
- Twilight: between -6 and +4 degrees of sun the zenith is deeper and a little purple
  (R x0.90, G x0.94).
- Keep the belt and earth-shadow terms.
- Pass: `v2t-sky-noon`: the sky 90 degrees from the sun is at least 15% darker than the sky
  30 degrees from it; the lowest 5 degrees are pale and warm. `v2t-wide-dusk`: the glow
  runs through orange and pink to violet over at least 25 degrees of azimuth.

### K2. Sun disc and glow (all tiers, ALU)

- Disc 0.53 degrees with limb darkening (`1 - 0.45 * (1 - sqrt(1 - r * r))`), HDR as now.
  Under 3 degrees of elevation: flattened to 0.85 vertically and reddened by the dust
  (`exp(-tau * airMass)` per channel with the fog's own coefficients): the setting sun is an
  orange-red oblate disc, not a white dot.
- Aureole: replace `0.9 * pow(mup, 5000.0) + 0.07 * pow(mup, 300.0)` and the flat Mie mix
  by three forward lobes of the form `(1 - g * g) / pow(1 + g * g - 2 * g * mu, 1.5)`:
  g 0.995 (weight 1.0, the hot degree around the disc), g 0.96 (0.20, to about 8 degrees),
  g 0.80 (0.06 x `uMie`, the wide dust glow to 25-40 degrees). The outer two take the
  sun-side horizon colour times the key hue (as `mieCol` now) and replace sky colour rather
  than add to it, which keeps the glow amber instead of lavender.
- Pass: `v2t-sun-noon`: a small sharp disc in a tight white core inside a wide glow that
  falls off smoothly, with no edge. `v2t-sun-golden`: an orange disc about three times
  brighter than its glow, glow warm out to 20 degrees, crests in front of it rimmed.

### K3. Clouds with real forms (Low: none; Medium: 3 fetches; High: 7; Ultra: 11)

Two layers, both in the dome shader (no geometry, no new pass).

- **Cirrus** (exists): re-bake at 1024 on High / Ultra (512 below) as fibres: ridged noise
  warped along the wind at 8:1, with hooked tails (a second warp across the wind on the
  downwind third of each streak). Alpha at most 0.45. Filaments, not smears.
- **Scattered cumulus** (new): a slab from 1800 m to 2500 m above the camp level, hit per
  pixel. Bake in `cloudBake.js` on the same worker, a second 512 RGBA tile: R coverage
  shapes (cellular noise summed over octaves, cells 1.2-3 km: separate heaps with gaps),
  G billow detail, B fine erosion, A a height-profile helper. Density at slab height `hN`:
  `d = remap(R * hProfile(hN), 1 - cover, 1, 0, 1)` eroded by G and B; `hProfile` gives a
  flat base (sharp at `hN` 0.07) and rounded tops.
  - Medium: 2 samples along the view ray (`hN` 0.25 and 0.6) + 1 toward the sun.
  - High: 4 steps + 3 light samples at the densest step.
  - Ultra: 8 steps + 3 light samples.
  Light: sun x exponential extinction toward the sun x a powder term x a two-lobe forward /
  back phase, plus ambient `mix(hor * 0.55 + uBounceCol * 0.5, uZenith * 0.9, hN)`: bright
  tops, grey-tan flat bases warmed by the ground, silver edges toward the sun, dark against
  the glow at sunset.
  Cover: `coverForDay(day)` gains a cumulus term: none on about a third of days; otherwise
  growing from 0 at 0.36 to 6-22% by 0.55-0.68 and gone by 0.80 (heat-driven: none at night
  or dawn). Night keeps thin cirrus only, cover capped at 0.18.
  Drift: along `PREVAILING_WIND`, 9 m/s at the slab; cirrus faster, same heading.
  Far cloud fades into the dust band through the fog functions at the hit distance, so
  clouds shrink and stack toward the horizon.
- Pass: `v2t-sky-noon` on a cumulus day (the view pins the day through a debug field on
  `world.atmo`, to be added): separate clouds, each with a flat base, a lit side and a shaded
  side; smaller and closer toward the horizon. `v2t-sky-seq-0..2` (same view, clock running,
  20 s apart): clouds move downwind together and hold their shapes. `v2t-sun-golden`:
  undersides amber, then pink; cirrus as bright filaments.

### K4. Cloud shadows on the land (Low: none; Medium+: one fetch per lit pixel)

- `sky.js` puts on `world.atmo`: `cloud = { texture, uniforms: { uCloudSh: vec4 (offset.xy, 1 / tile metres, cover), uCloudShDir: vec4 (sunDir.xz / sunDir.y * slab mid height, strength, unused) } }`.
- Shadow at world point `P`: the cumulus tile's R at
  `(P.xz + uCloudShDir.xy) * uCloudSh.z + uCloudSh.xy`, read with `textureLod` at level 2.5
  (an edge 60-120 m wide: a cloud 2 km up has a wide penumbra);
  `sh = 1 - strength * smoothstep(1 - cover, 1 - cover + 0.25, R)`, strength 0.6, fading to 0
  under 6 degrees of sun and in storms.
- Where: (a) `sandMaterial.js` multiplies `swSunFactor` (key light only; sky light and
  bounce stay, so a cloud shadow is bluer and still lit) and defines `SW_CLOUD_SH_DONE`.
  (b) Every other fogged material: in `FOG_FRAGMENT` (global through
  `installAtmosphere()`), unless `SW_CLOUD_SH_DONE`:
  `gl_FragColor.rgb *= mix(vec3(1.0), vec3(0.60, 0.66, 0.78), 1.0 - sh)` before the fog. An
  approximation (it dims ambient too), but rocks, props, the Caller and the Waker share the
  sand's moving shadow with one edit and no hook in another track's file.
- Pass: `v2t-cloudsh-seq-0..3` (45 m up, noon, cumulus day, 15 s apart): soft shadows two to
  three times the size of a big dune drift downwind; a rock or the Caller inside one is
  dimmed with the sand around it; edges never sharp, never jagged.
- Test: project one cloud texel to the ground along the sun in JS and compare with the
  shader's lookup formula (shared constants): the shadow lies under the cloud seen in the sky.

### K5. Stars and night (all tiers, ALU)

- Stars: three cell scales (few bright, more medium, many faint) so counts rise steeply as
  brightness falls; tint from a five-entry table (blue-white to orange); only stars within 15
  degrees of the horizon twinkle; a broad band of denser faint stars with a soft glow and
  dark lanes on a great circle tilted 55 degrees, fixed to the star field.
- The star field turns slowly with the time of day (one rotation matrix).
- Night gradient: near-black blue zenith, a faint paler band low on the horizon, and a
  12 degree lobe of scattered light around the planet.
- Night cloud: thin cirrus only, lit on the planet's side, darker than the sky away from it
  (cloud hides stars; it does not glow).
- Land: keep the blue-grey ring-light; check crest : shadow 2.2-3 in `v2t-wide-night`.
- Pass: `v2t-sky-night`: stars of visibly different brightness and tint, a denser band, no
  pale smear over more than a fifth of the frame.

### 7.6 Cost budget for section 7

| Tier | Budget | Notes |
|---|---|---|
| Low | 0 ms net: K1, K2, K5 swap ALU for ALU; no cloud, no cloud shadow | dome instruction count within +10% of today |
| Medium | +0.45 ms: cumulus 3 fetches on sky pixels, cloud shadow 1 fetch on lit ground | |
| High | +0.9 ms | |
| Ultra | +1.4 ms | |

Budgets, not measurements (nothing is built). Bakes: the cumulus tile in the existing cloud
worker, or in 25 ms slices on the main-thread fallback; cirrus at 1024 on High / Ultra only;
nothing starts on Low.

### 7.7 Traps

- A flat slab puts cloud at the horizon at infinite distance: intersect a curved shell (a
  600 km radius is enough) or fade by distance.
- Two-sample marching bands: offset the start by a per-pixel hash fixed in screen space and
  stable between frames (there is no temporal antialiasing to hide shimmer).
- `fx/shafts.js` marches near a low sun: in revision 2 cloud edges there became strokes on
  the sand (review item 11). Keep the glare-hole logic; near the sun `cloud.w` stays soft.
- The fog-chunk cloud shadow also dims additive and emissive fogged materials (beams,
  particles): a material opts out with `material.defines.SW_CLOUD_SH_DONE = 1`; tell the
  integrator which ones need it.
- `tests/look-terrain-sky.test.js` asserts cloud tiers and cover ranges: update, do not
  delete.
- Planet and stars sit behind cloud: keep `( 1.0 - cloud.w )`.

---

## 8. Time-of-day colour grading (`fx/grade.js`, `lightTable.js`)

`gradeFor(elevDeg, night, storm, out)` stays pure and keeps its fields (`sat`, `shadowTint`,
`highTint`, `bloom`, `contrast`); `post.js` already reads them. The tested limits stay
(saturation never above 1.08, tints within a few percent).

| Time | sat | contrast | shadow tint weight | highlight tint weight | bloom | The look |
|---|---|---|---|---|---|---|
| Noon (elevation over 45) | 1.00 (review 1; was 1.04) | 0.10 (was 0.20) | 0.05 | 0.02 | 0.06 | hard, clear, deep sky, sand not washed out |
| Morning / afternoon (20-40) | 1.00 (was 1.02) | 0.09 (was 0.12) | 0.05 | 0.03 | 0.06 | neutral |
| Golden (2-12) | 0.97 | 0.08 | 0.08 | 0.07 | 0.07 | warm lights, blue-violet shadows, soft |
| Dusk (-6 to 1) | 0.93 | 0.05 | 0.09 | 0.04 | 0.08 | low contrast, violet |
| Night | 0.86 | 0.10 | 0.07 | 0.00 | 0.10 | less colour, not a blue wash |
| Dawn (morning side, 0-8) | 0.95 | 0.07 | 0.08 | 0.04 | 0.07 | cooler than golden: dawn is not a mirrored sunset |

`gradeFor` must tell dawn from dusk: add an optional fifth argument `pm` (default true);
`post.js` passes it (a one-line hook, section 9), otherwise the dawn row is skipped.

`lightTable.js` `STOPS` (exposure, key : sky): after S2, re-check from captures: noon lit
sand display luminance 160-195, lit : shadow 3-4.5, shadow B / R at least 1.5 times the lit
B / R; golden lit : shadow 5-8. Adjust `skyE` and `exposure` only, in 5% steps.

Pass: `v2t-wide-noon`, `v2t-wide-golden`, `v2t-wide-dusk`, `v2t-wide-night`,
`v2t-dawn-pools` side by side: each reads as its hour with the HUD covered; none has clipped
sand (under 0.5% of sand pixels at 255) or crushed shadow (under 1% at 0-8).

---

## 9. Hooks outside this track's files

Avoid if possible. Each is at most 15 changed lines, additive, marked
`// v2-terrain: <why>`, and listed in `docs/notes/v2-terrain.md` with file and exact lines.

1. `src/fx/post.js`: pass `pm` to `gradeFor` (1 line); the shimmer strength or mask, only if
   the A5 sequence check fails (up to 6 lines).
2. `src/world/terrainShadow*.js`: none. If jagged far-shadow edges remain on dunes of 6 m and
   more after section 3 (`v2t-golden-cross`), report it in the notes with the capture.
3. `tools/shots.mjs`: none. Use `v2t-warmup` first instead of changing the harness.

No edits in `scatter.js`, `dressing.js`, `rockMaterial.js`, props, the character, calling or
riding. Users of `createSandPropMaterial` get the new look without changes; tell the props
track in the notes that `sampleLook()` gained fields.

---

## 10. Order, measurement, acceptance

### 10.1 Order (commit after each step; `npm test` and `npm run build` green each time)

| # | Items | Why here |
|---|---|---|
| 1 | D1, D2, D6, M1, M3, and the deletions of S1 | the ribbons: what the owner sees first. Capture `v2t-top-am`, `v2t-ride-noon`, `v2t-golden-cross` before and after |
| 2 | Site guards re-derived; tests 3.8 | nothing else lands on a heightfield that moves sites |
| 3 | S2 bounce and terminator; S1 colour zoning | noon stops being flat |
| 4 | A1 horizon; A2 far ranges | the horizon line |
| 5 | K1 gradient; K2 sun | cheap, in every frame of every view |
| 6 | S4 ripples; S6 dots; S3 glints; M2, M4, S5 | near ground |
| 7 | K3 clouds; K4 cloud shadows | the largest cost: measure alone |
| 8 | D3 barchans; D4 star dunes; D5 big-dune crests | a second heightfield pass, more guard work |
| 9 | A3 pool haze; A4; A5 mirage; K5 night; section 8 grade | polish |

### 10.2 Baseline, measured before any change

`npm run perf -- --presets low,medium,high --scenes dunes,ride --seconds 5 --warmup 4 --repeat 2`
on this machine (Intel UHD, 1920 x 1080, uncapped), at 720669f:

| Preset | Scene | median ms | p95 | best second | gpu | terrain (attributed) | post (attributed) | note |
|---|---|---|---|---|---|---|---|---|
| low | dunes | 18.0 | 33.3 | 15.9 | 13.7 | 8.4 | 4.1 | busy (tool flag) |
| low | ride | 16.9 | 19.8 | 16.6 | - | 10.0 | 5.1 |  |
| medium | dunes | 30.5 | 57.3 | 18.3 | 28.4 | 3.2 | -2.8 | disturbed |
| medium | ride | 42.5 | 67.3 | 40.5 | - | 22.7 | 14.1 |  |
| high | dunes | 54.3 | 58.6 | 17.6 | 51.2 | -9.7 | 10.2 | disturbed |
| high | ride | 97.1 | 116.3 | 77.7 | 75.2 | 54.8 | 32.3 | busy (tool flag) |

Three other tracks were using the GPU and CPU during this run; the Medium and High rows
show it (p95 near twice the median, negative attributions). The "best second" column is the
one to trust. Re-run with `--wait-idle 10 --repeat 3` on a quiet machine before the first
code change and record it in the notes. The terrain attribution is what section 5 is held
to. The dome is not attributed separately: measure sections 6 and 7 by a pair of runs with
the dome and far ranges hidden through debug code in a `v2t-perf-*` view.

Rule: after each numbered step run the same command. A step does not land if Low frame time
rises beyond run-to-run noise (best of three), or if the tier's total for this spec is
exceeded: Medium +0.8 ms, High +1.5 ms, Ultra +2.0 ms.

### 10.3 Acceptance views (`tools/views/v2-terrain.json`)

Defined now: every `v2t-*` view named in section 1, plus `v2t-warmup`, `v2t-lod-a`,
`v2t-lod-b`, `v2t-walk-0..4`, `v2t-dawn-pools`, `v2t-pan-low-noon`, `v2t-shimmer-far`.
To be added by the coder when the feature exists: `v2t-slip-near`, `v2t-sky-seq-*`,
`v2t-cloudsh-seq-*`, `v2t-perf-*`.

| View | Pass | Fail |
|---|---|---|
| `v2t-top-am`, `v2t-top-noon` | dunes of several sizes; crests that end, overlap and bend irregularly; flats in patches; no two neighbouring crests alike | parallel winding bands at one spacing; a band of paint on each |
| `v2t-dbg-top-gate` | soft blobs on dunes over 2 m | bands, stair-steps |
| `v2t-ride-noon`, `v2t-medium-ride-noon`, `v2t-low-ride-noon` | readable dune forms with a lit and a less-lit side; three tones (crest, slope, floor); Low shows the same forms | lines that are not brinks or shadow edges; one flat colour |
| `v2t-golden-cross`, `v2t-ride-golden` | long smooth-edged shadows from dunes with slip faces; warm light in shadows near lit faces | saw-toothed dark tongues; flat grey shadow |
| `v2t-gamecam-noon`, `v2t-walk-0..4` | ripples until they are under 2 px, then a continuous streaked surface | a ruled edge between rippled and smooth sand |
| `v2t-near-golden` | ripples with defects, turning with the slope; 1 px glints | corduroy; 3 px dots; coloured dots |
| `v2t-shimmer-noon` | no disc pattern | rows of discs |
| `v2t-horizon-noon`, `v2t-pan-low-noon` | four or more ranks, soft tops, paler feet; a mirage sliver on the pan | cut-outs; pale strip; ruled terrain end |
| `v2t-sky-noon`, `v2t-sky-seq-*` | cumulus with base, lit and shaded side, perspective toward the horizon; cirrus filaments; sky deepest away from the sun | smears; even blue |
| `v2t-sun-noon`, `v2t-sun-golden` | disc, tight core, wide glow; an orange oblate disc at the horizon | a ball of fog; a white dot |
| `v2t-cloudsh-seq-*` | soft moving shadows shared by sand, rock and the Caller | none; hard or jagged edges; sand shaded but the Caller not |
| `v2t-wide-dusk`, `v2t-wide-night`, `v2t-sky-night` | a gradient with structure; stars of several brightnesses and a band; thin dark cirrus | red wash; pale smears; even dots |
| `v2t-dawn-pools`, `v2t-wide-golden` | haze lying in the lows, ranks stepping paler | even milk; no depth |
| `v2t-lod-a`, `v2t-lod-b` | the same crests from both positions | a line in one, not the other |

For everything that moves (clouds, cloud shadows, shimmer, mirage, twinkle, dew): at least
three frames of the same view at different times, compared frame to frame, with what changed
between them written in the notes.

A picture passes only when judged in the capture at game-camera distance. Code that exists
but does not read on screen is not done.

### 10.4 Notes to leave

`docs/notes/v2-terrain.md`: what was built against each ID here (D1-D6, M1-M5, S1-S6, A1-A5,
K1-K5, grade); what was not; the measured cost per tier per step beside its budget; the guard
count; hooks with file and lines; every fault seen in captures that belongs to another track.
