# The Caller from behind and from the side: body realism direction

Owner's words on a frame of the Caller from behind in a sandstorm: "human and background
doesnt look realistic". Before that: "make all super realistic like playing premium game".
The background belongs to other teams. This file is the direction for the human as the
player sees it for the whole game: from behind at 4 to 8 m, from the side in turns, small
on a crest. It directs code; it contains none.

Read with: `docs/specs/character-direction.md` (the costume: unchanged, we make it real),
`docs/specs/realism-bible.md`, `docs/specs/target-look.md`, `docs/notes/caller.md`,
`docs/notes/lighting.md`, `docs/notes/sand.md`. Line numbers below are those of commit
`c7720c7` (branch `look/body`); find by function name when they have drifted.

Hard rules that bind every item here:

- Original work. No nose or mouth apparatus, no moulded tube-and-pad suit, no glowing eyes,
  no curved crystalline dagger, no likeness of a real person or of any existing character.
  The costume of character-direction.md stays: dark layered leathers, ochre cloak fastened
  at the left shoulder, red sash, teal cowl, horn on a strap, goggles.
- All art procedural, in code. No downloaded model, texture, motion capture, photo or audio.
- Owned files only: `src/player/riderMesh.js` (body, limbs, hands, costume, hood and cowl,
  boots, own shadow, pose and gait; NOT head, face, eyes, hair, NOT level-of-detail
  plumbing), `src/player/cloth.js` (keep `CLOTH_BUDGET` and every export),
  `src/player/footprints.js`, new files under `src/player/body/`,
  `tools/views/look-body.json`, `tests/caller-*.test.js` and new `tests/body-*.test.js`,
  `docs/notes/look-body.md`.
- `riderMesh.js` is edited by two other engineers. New work goes into new modules under
  `src/player/body/`; `riderMesh.js` gets one-line calls at the hook points of section 3.0.
  No reformatting, reordering, renaming or moving of existing code.
- Intel UHD target. About 113k triangles today. Low: zero added triangles. Medium: at most
  15% more. New shader work is gated by `ctx.quality.preset`. No per-frame allocation.

---

## 0. What the captures show

Looked at, in `integration/shots`: caller-run-back, caller-back-rest, caller-back-backlit,
caller-game-cam, caller-game-idle, caller-walk-side, caller-run-side, caller-run-34,
caller-jump, caller-slope, caller-stop, caller-turn, caller-storm, caller-horn-back,
caller-ride, caller-legs-boots, caller-hands-belt, caller-prints, caller-silhouette-30m,
sand-caller-dune-shadow, wx-storm-downwind, playtest/06-walk, playtest/07-sprint-jump.

The brief's list, checked one by one:

| Brief | Verdict | What the picture shows |
|---|---|---|
| Cloak is a streaky slab, board-straight, zigzag hem, no thickness, no weave, does not blow in the storm | Confirmed, with one precision | In caller-back-rest it is a flat ochre panel the width of the shoulders, shaded like a card. In caller-run-back and wx-storm-downwind the same panel is in its own shade and the only structure is thin regular dark stripes. The hem is rows of small square teeth. In profile (caller-walk-side) the cloak is a striped ribbon 10 cm deep hanging off the back of the shoulder. In wx-storm-downwind the wind is on his back, so the cloak would not stream; but it also does not press on the body, wrap, or flap at the hem. |
| Hood is a smooth capsule, shoulders shapeless | Confirmed | wx-storm-downwind: a bullet on a coat hanger. No nape folds, no break at the neck, no shoulder points, no strap pressure. |
| Legs are thin straight posts with no knee, calf or fold | Confirmed, cause corrected | From behind nothing above mid-calf shows. What shows is the boot shaft: the boots are knee-high (`BOOT_TOP` 0.476 m). The posts are boots, not trousers. Trousers matter in the side views, where the whole body is smooth dark tubing. |
| Boots small and flat, feet do not sink | Confirmed | caller-legs-boots: slipper feet, 15 mm sole, whole sole and welt above the sand. No sand line on the boot. |
| Upright, symmetric, no weight, no lean, no hand raised, arms hidden | Confirmed | caller-back-rest, caller-slope, caller-stop, wx-storm-downwind: feet parallel, pelvis level, spine vertical. On the slope the body stays plumb. In the storm he stands as in still air. |
| Shadow shows an arm the figure does not have | Corrected | The ground shadow is a true projection of the figure (the decal reads the Caller's own depth map). The limb in caller-run-back is the forearm, which the run pose carries bent in front of the chest where the cloak hides it from a camera behind. The shadow is honest; the pose is wrong. Separately, on rock there is no shadow at all (playtest/06, 07). |
| A rectangular patch with a hard edge behind the feet | Corrected | It is not a footprint quad (those are 0.18 m wide; the patch is about 0.6 m). Most likely two hard horizontal lines where camera-facing dust sprites meet the ground, round the first pair of prints (inferred from the picture and from where the sprites are emitted; confirm with one capture with the particle mesh hidden). Inside it, the fine dither band under the prints is the sprint scuff noise of `footprints.js`. Footprints have their own, different fault: see below. |
| Lit flat, no rim, no bounce, weak contact | Confirmed | caller-back-backlit: sun low ahead and no bright edge on hair, hood or cloak. caller-run-back: the shaded back is one dark value from collar to hem. |
| One dark colour | Confirmed | Jerkin, shirt, trousers, boots, bracers and belt sit within a few percent of each other in value and all are matte. |

Found in addition:

1. **Footprints float.** In caller-walk-side a dark flat plate, longer than the boot, lies
   under each foot and stays behind as a black dash ("skis"). The print quad is drawn 3.5 cm
   above the ground and appears at heel strike, under the boot.
2. **On rock the Caller appears buried to the hem and casts no shadow** (playtest/06-walk,
   07-sprint-jump): no legs show below the cloak, no contact, no cast shadow on the camp
   shelf.
3. **Gait floats.** caller-walk-side and caller-run-side: the body travels level while the
   feet step; both hands are carried in front; the stride is short for the speed.
4. **Stop and jump have no weight.** caller-stop: bolt upright the moment the keys are
   released, only the sash moves. caller-jump: knees tucked alike, arms hanging, cloak
   hanging straight down in mid-air.
5. **Marks that read as debug.** The darned patches on the cloak are dotted rectangles at
   5 m (caller-back-rest). The hem fades to pale through an airbrushed gradient. Boot shafts
   sparkle with pixel noise. Close views show moire stripes on cloak and trousers
   (caller-storm).
6. **The hood appears in one frame.** Hood, cowl and hair swap by visibility with no gesture.

---

## 1. The target, in visible terms

### From behind at 5 m (the game camera; golden hour and noon)

- The cloak is cloth with weight. Four to six deep tubular folds start below the shoulder
  blades and widen to the hem; each has a lit flank, a dark flank and a shadowed valley, so
  the back shows broad vertical bands of light and dark that change with the sun, never thin
  regular stripes. Between the shoulders the cloth lies flatter, pinched under the horn
  strap, with two or three shallow swags hanging between the shoulder points.
- The hem is a soft uneven curve with a visible edge: a doubled, slightly lighter rim that
  catches light, two real tears, loose threads only when the camera is near. Dust lies in
  the valleys and along the hem with a ragged tide line.
- The shoulders have points. The cloth drops from the neck to each shoulder tip, breaks
  over it and falls. The strap presses a groove. The fabric bunches toward the toggle on the
  left shoulder.
- Below the hem two real lower legs: calf swelling outward and back, narrowing to the
  ankle, slouch folds in the soft boot above the heel, a heel block, a sole with a lip. The
  feet stand in the sand, not on it: the sole is not visible, a dark line joins boot and
  ground.
- He stands like a person: weight on one leg, that hip higher, the opposite shoulder a
  little lower, the free knee soft, the free foot turned out. The head is not centred over
  the feet. Every 6 to 11 s he shifts, with a real small step.
- Materials separate at this distance: wool cloak soft with a pale edge glow, oiled jerkin
  dark with one broad highlight on the shoulder line, suede boots lighter and dusty, linen
  matte, brass a hard glint, bone horn smooth and pale, red sash.
- Light sits him in the scene: against a low sun a thin bright edge on hood, hair, shoulder
  and cloak rim, the cloak's thin edges glowing warm; in his own shade the lower half is
  warmer and lighter (sand bounce), the top cooler (sky); the shadow leaves from the boots
  and matches the silhouette.

### From the side

- The cloak has depth: the folds give it 7 to 10 cm of thickness in profile and its side
  edge rolls, showing the darker lining. It hangs from the shoulder point, not from the
  spine.
- Sleeves and trousers are clothing: folds stacked at the elbow, bagging above the bracer,
  creases behind the knee, cloth bloused over the boot top.
- Jog (4.25 m/s, the normal travelling pace): a visible flight, the body rising and falling
  7 to 9 cm, heel or midfoot landing ahead of the hip, the boot rolling to the toe and
  leaving far behind, the rear heel flicking up to the hem. Arms swing from the shoulder,
  each hand passing the hip, opposite to the legs. A little sand leaves the toe.
- Sprint: 10 degrees of lean, elbows near 90 degrees, heels to the back of the thigh,
  cloak streaming at 35 to 55 degrees with a rippling edge, not a flat triangle.

### At 30 m

- One mass with a small head: cloak, legs, the red point of the sash. Three or four light
  and dark bands on the cloak still resolve. Hips and shoulders counter-rotate, the hem
  swings a beat late, the legs open and close with a clear gap. No shimmer, no dots.

### On a slope

- Uphill: trunk forward of the hips by about half the slope angle, shorter steps, knees
  higher, the cloak hanging plumb away from the leaning back. Downhill: trunk back, heels
  dug in, longer sliding steps, arms a little out. Across: the uphill knee bent, the
  downhill leg long, pelvis shifted uphill, trunk plumb. Each boot lies on its own patch of
  slope and sinks deeper on a slip face.

### In wind (no storm)

- The cloak leans downwind a few degrees and breathes with the gusts; the hem and the free
  edges flutter, the middle stays heavy. With the wind in his face the middle of the cloak
  hangs in his lee while its edges stream; with the wind on his back it lies on him and
  shows the back and the calves; with a side wind it swings off to one side and the
  windward edge curls.

### In a storm (the owner's frame, wx-storm-downwind)

- Braced: knees bent, feet staggered and wider, back rounded, shoulders up, head ducked and
  turned out of the wind. The windward forearm is raised across the brow with the hand on
  the hood's edge; the elbow breaks the silhouette at head height. The other hand holds the
  cloak closed at the chest.
- The hood is cloth: pressed against the skull on the windward side, bellied and trembling
  on the lee side, deep folds at the nape.
- The cloak whips. Wind on the back: it wraps the body, the right edge flies forward past
  the hip, the hem snaps ahead between gusts. Wind in the face: the edges crack out behind,
  the hem lifts to knee height in squalls. A squall makes him give a step.
- Sand film lightens the windward side of hood, shoulders and cloak. The shadow is a soft
  pool. Prints behind him fill in ten seconds.

---

## 2. Each fault and its cause in code

| # | Fault | Cause (file, function) |
|---|---|---|
| C1 | Cloak is a flat board with thin stripes | `cloth.js` `addFolds` (836) and `buildCloak` (1071): fold relief is capped at `maxA: 0.013` (13 mm), nine folds (`CLOAK_PARAMS.folds`), sinusoidal, on a panel 0.8 m wide. The formula asks for 14 to 16 mm of amplitude and is capped at 13; after the per-fold depth factors the relief is about 1 cm peak to valley on a panel 0.6 to 0.85 m wide, under two pixels at 5 m. The sim grid cannot buckle by itself: Low is 13 x 10 with 4 pinned yoke rows, so six free rows over about 0.9 m. |
| C2 | Ribbon in profile | Same 13 mm relief, plus `CLOAK.aPin` 1.85 rad in `riderMesh.js` (3595): below the pin line the cloak covers only the back 148 degrees, and `SEPARATION.cloakLo` (cloth.js 969) keeps every free particle behind the frontal plane. `CLOAK_PARAMS.thick` is 2.5 mm. |
| C3 | Paper zigzag hem | Three sources. `hemJitter` (`riderMesh.js` 3869) uses 41.7 and 83.1 rad terms that alias on 13 to 23 columns, giving every column a random length. `cloakFringeTexture` (626) cuts a 29-cycle toothed edge and 520 threads. The cloak material uses `alphaTest: 0.5` (750), a hard cut with no antialiasing, so at 5 m the threads become square teeth. |
| C4 | No weave or wear at 5 m | `riderShader` (436): the slub runs at 40 x 285 cells per metre and is faded out by `fwidth`, the weave normal map is scaled down by 85% beyond 3.5 m (553). Nothing lives between 1 cm and 30 cm, which is the band 5 m shows. Dust is `0.9 * sm(0.45, 1, v)` (cloth.js 1133): a smooth ramp. Patch outlines are a hard `step` dash (518) with no distance fade. |
| C5 | Does not respond to the storm | `createClothRig.update` (cloth.js 1341): wind is one vector for the whole cloth, gust is two sines of +-15%, `wind[1]` is always 0, no squalls, no change of direction. `integrate` (312): flutter is one wave along the cloth's length, worth at most 1.4 m/s. Nothing models the body's wind shadow. `solveSector` with `cloakLo` 92 degrees forbids the cloak from wrapping forward in a tail wind, and the colliders stop it at the back: the result is no visible motion. |
| C6 | Flat triangle when streaming | Same: one wind vector, a 13-column grid, bend stiffness along rows (`bendKu` 0.55, `bend2Ku` 0.3), and relief that goes to zero when the rows are stretched. |
| H1 | Hood is a capsule | `riderMesh.js` hood block (3441-3487): `keys` hold `rx` 0.10 to 0.116 and `rz` 0.098 to 0.13 from crown to collar, so the profile is a cylinder with a cap. Fold terms are 4 to 6 mm. It is skinned rigidly to head and neck: no motion of its own. Toggled by `meshOf.hood.visible` (4570). |
| H2 | Shapeless shoulders | `YOKE` table and `yokePoint` (3585-3622): a smooth ellipse per height, 6 mm of sine relief. No shoulder point, no blade, no strap groove. The yoke is four pinned sim rows, upsampled; no relief is added on them (`rowWeight` starts at the pin line). No clavicle bone: the shoulder never moves. |
| L1 | Legs are posts from behind | `BOOT` table and `bootR` (2987-3001): radius 48 to 60 mm, a 7 mm calf, a straight axis. Lateral taper calf to ankle is about 12 mm a side; a leg has about 25. No slouch folds (`crease` is 1.2 mm). |
| L2 | Tubes from the side | Legs block (3004-3067): trouser folds are 1 mm, blousing 3.5 mm. Arms block (2770+): fitted tubes. One material and near-equal colours (M1). |
| B1 | Boots small and flat | Boots block (3070-3200): foot 0.27 m long, 0.10 m wide, toe box 52 mm; sole is a 7.5 mm radius sweep with a 4 mm heel. No toe bone: `sole` is skinned to the ankle only, so the foot cannot bend at toe-off. |
| B2 | Feet do not sink | Not proven from code. `groundY` (4149) subtracts `CONV.sandSink` 0.06 on sand and `player.js` places the root 6 cm low, so the sole should be 6 cm under `heightAt`. The captures show the whole sole. Either the rendered sand lies lower than `world.heightAt` there, or the sink is lost. First task of item 8: measure (view `body-feet-contact`). |
| P1 | Mannequin stance | `computePose` (4156). The contrapposto exists and is invisible: `pelX` 0.034 m, `pelRoll` 0.05 rad, `spRoll` 0.03, foot offset 5.5 cm (4264-4291), switched on a fixed 7 s clock. Breathing is 0.012 rad and 4 mm. |
| P2 | No lean into wind, no brace, no shielding hand | `computePose` never reads `ctx.world.wind` or `windPush`. `ctx.world.storm` is read only by `wearState` (1392) for the hood and goggles. |
| P3 | Plumb on slopes | Line 4285: slope adds `0.5 * slopeAlong` to spine and chest pitch only, clamped to 0.3; cross slope is ignored; pelvis and arms do not react. |
| P4 | Stop, start, turn without weight | Line 4172: `moveW` blends to idle in 1/8 s on speed alone. Line 4273: `fs.planted = cyc.planted || m < 0.5` and the world lock (4465) only holds above 0.35 m/s, so on stopping both feet glide from their gait positions to the idle stance. Turning on the spot rotates planted feet with the root. |
| P5 | Storm drift slides the feet | `weather.js` moves `state.player.position` by `windPush * dt` (up to 1.6 m/s) while `p.velocity` stays zero. `computePose` takes speed from `p.velocity` (4162): no steps are taken. |
| G1 | Floating gait | `stanceShape` (106): `reach` is capped at `0.3 + 0.08 g`, so each foot is on the ground for 22% of the cycle at 4.25 m/s and 17% at 7.65 m/s. Both feet are in the air 55% and 65% of the time, while the pelvis bob (4276) is +-1.8 to +-2.6 cm and the lift 9.5 to 13 cm. The body glides while the feet paddle. |
| G2 | Foot slides at heel strike and toe-off | `applyPose` (4540): the roll adds height only (`pivot`), not the forward shift of the ankle over the heel or the ball; the world lock holds the ankle, so the contact point moves up to 4 cm. |
| G3 | Hands carried in front | 4296-4305: `armA` 0.3 to 0.95 rad times `fwdness`, plus a constant forward offset `0.1 g` and elbows fixed at up to 1.45 rad. Arms are smoothed at 14/s (`CONV.smooth`), which at sprint cadence costs 22% of amplitude and 38 degrees of phase. |
| G4 | Weak hip and shoulder motion | 4281-4289: `pelYaw` 0.1, `chYaw` 0.14, `pelRoll` 0.04 at most, `pelX` 1.2 cm. |
| M1 | One dark colour | `COLORS` (1404): jerkin `#3a332d`, shirt `#34302c`, trousers `#3b3630`, boot `#3d3128`, bracer `#3e322a`, belt `#3d342b`. `createMaterials` (678): one `leatherM` (roughness 0.62, clearcoat 0.16) for jerkin, boots, bracers, gloves and pouches; one `cloth` (roughness 0.95) for shirt, trousers, cowl, hood, wraps. Macro creases use `cCrease(vRest * 6.0)`: wavelengths near half a metre, 1.75 to 4 mm high. |
| M2 | Noise sparkle on boots | Leather normal map (10 cm tile) still at 15% beyond 3.5 m, clearcoat and environment reflection on top, no specular antialiasing from the normal map. |
| S1 | Flat light, no rim | `riderShader` lift block (489): a constant `uCBounce * (0.6 - 0.4 nW.y)` and a sky term on `pow(1 - N.V, 2.5)`. Nothing depends on the sun's direction, on height above the ground, or on which side is shaded. Translucency is `0.22 / pi` and identical in folds. |
| S2 | Pasted on the ground | `createGroundShadow` (1560): contact occlusion peaks at 0.5 under a boot and its core is 6 cm wide: a smudge, not a contact line. The decal is lifted 2.5 cm (1778) and reads the shadow at the lifted point, so at a low camera the shadow starts in front of the boot. Boots take no sand line. |
| S3 | No shadow on rock, none on props | `updateShadows` (4755): `castSun = !onFoot || !useOwn`, so on foot the Caller is not in the sun's shadow map at all. His only shadow is the decal, laid on a 0.4 m lattice of `heightAt`. Where the rendered ground is a mesh that differs from `heightAt` (rock shelves) the decal is under it. |
| S4 | Shadow lags | 4766-4778: on Low and Medium the own map is redrawn every other frame and translated between; at 20 fps the limbs in the shadow are a frame behind the body. |
| F1 | Footprints are floating plates | `footprints.js` `CONV.lift` 0.035 and the vertex shader (215): the image is drawn on the lifted quad, so at a camera 7 degrees above the ground it is displaced 28 cm toward the camera. It is stamped at plant (`applyPose` 4489), under the boot, and multiplies the boot's own pixels. |
| F2 | Prints are a stamped logo | `bakeMask` (115): two ellipses and an arch (a figure 8), a 1.5 cm wall, tread ridges, a uniform rim. Dry sand holds none of that. The rim is clipped at the quad's sides (0.096 m of rim in a 0.09 m half width). Sprint stretches the quad (`iB.w`) over a clamped texture row. |
| F3 | Hard-edged patch behind the feet | Outside the owned files, and inferred (see section 0): `src/fx/particles.js` emits the step puff at `p.position.y + 0.02`, so sprites 0.25 to 1.2 m across sit half under the ground and are cut by it along a straight line. See section 7. |

---

## 3. Build list, largest visible gain first

### 3.0 Where the code goes

New modules, all pure where possible and tested in Vitest:

| File | Holds |
|---|---|
| `src/player/body/drape.js` | Fold field, yoke relief, hem profile, thickness, render-vertex depenetration. |
| `src/player/body/wind.js` | Local wind: mean, gusts, squalls, direction, vertical part, body shelter. |
| `src/player/body/posture.js` | Additive pose layers: stance, breathing and exertion, wind lean, slope, storm brace and shield, turn lean, start and stop. |
| `src/player/body/steps.js` | Plant-and-step controller, duty factor, foot roll, solved pelvis height. |
| `src/player/body/forms.js` | Radius and profile functions: calf and boot, sole, trousers, sleeves, hood, shoulders. |
| `src/player/body/shading.js` | GLSL chunks and `patchBodyShader`, per-zone material table, tier defines, shared uniforms. |
| `src/player/body/ground.js` | Sink depth by surface, decal parallax helper, sand kick emitter. |

Hook points in `riderMesh.js` (each a one to three line edit, nothing moved):

1. Imports, after line 37.
2. After `const mats = createMaterials()` (1921): `tuneBodyMaterials(mats, COLORS, tier)`.
3. End of `mat.onBeforeCompile` in `riderShader`, before `sh.fragmentShader = fs` (570):
   `fs = patchBodyShader(sh, fs, o, tier)`, which also adds the body uniforms (`uCStorm`,
   `uCWind`, `uCFeetY`, joint bends) to `sh.uniforms`; the cache key gains the tier.
4. Boot, leg, arm, hood and yoke blocks: the bodies of `bootR`, `legR`, the foot `width`,
   `height` and sole radius, the hood `keys`, and `yokePoint`'s relief line call into
   `forms.js`. Same sweeps, same ring counts.
5. `computePose`, before `addPose(target, layer, groundK)` (4347):
   `applyPosture(layer, CH, postureIn)`. Speed at 4162 comes from `steps.groundSpeed()`.
6. `applyPose`: the plant and lock block (4462-4510) and the roll line (4540) call
   `steps.js`. `plants` keeps its shape.
7. `clothRider` (4824): add `wind(out)` and `strapPath`; `extraWind` stays.
8. `updateShadows` (4760, 4769): the caster rule and the half-rate rule of item 4.
9. `setPreview`: accept `phase` (gait phase in radians, frozen), `wind`
   (`{ x, z, storm }`) and `shift` (0..1 through a weight shift) so captures are repeatable.

`cloth.js` is owned: edit `addFolds`, `writePiece`, `integrate`, `solveSector`,
`createClothRig.update` in place; leave lines 908-913 (`CLOTH_BUDGET`) alone; add, never
rename, exports and `CAPSULE` slots.

Tests pin today's numbers (`caller-motion` cloak angles 10 to 15 and 35 to 55 degrees,
`caller-gait` stance travel, `caller-cloak` sector and strands). Where this file changes a
behaviour on purpose, change the test in the same commit and say so in
`docs/notes/look-body.md`.

### Item 1. Cloak drape: fold volume, hem, cloth at 5 m

The largest area of the figure in the game camera. Static look first.

**Fold field** (`drape.js`, called from `addFolds`). Keep the sim grid and the render grid
(61 to 73 columns, 28 to 46 rows: enough, no new triangles). Replace the relief:

- Five primary folds, not nine. Phase warped as today so spacing is uneven; each fold a
  fixed depth factor 0.6 to 1.0 from a hash of its index. The pattern is fixed to the
  cloth: it never animates by itself.
- Cross-section is a tube, not a sine: `P = pow(0.5 + 0.5 cos(phase), 0.6)`, giving broad
  rounded crests and narrow sharp valleys.
- Depth grows down the cloak. With `f` the free fraction (0 at the pin line, 1 at the hem),
  peak-to-valley depth at rest is `0.065 * f^1.25` metres: 2.7 cm at mid-back, 6.5 cm at
  the hem.
- Depth still follows compression, as now: `A = (lambda / pi) * sqrt(max(0, G * rest / d - 1))`
  with gather `G` 1.12 at the pin line to 1.60 at the hem (a flared cut), depth
  `min(2A, cap)`, cap rising from `0.065 f^1.25` to `0.09 f` as a row is squeezed by legs
  or a turn. Rows stretched by wind (`d` to `G * rest`) flatten to under 1.5 cm.
  Low-pass the compression per segment with a 0.12 s time constant so folds never flicker.
- A secondary fold at 2.3 times the frequency, 30% of the depth, only below `f` 0.5.
- Outward only (as now). Normals recomputed after displacement (as now).
- Upper back: two or three swags hanging between the shoulder points, 8 to 12 mm, phase
  lines curved like a smile (`phase = 2 pi (2.2 v - 0.35 (2 ub - 1)^2)`, `ub` 0..1 between
  the shoulder points), fading out by `f` 0.25.
- Strap and horn: all relief multiplied by `smoothstep(0.02, 0.06, distance to the strap
  path)`, plus a 5 mm bulge at 4 to 7 cm either side; zero relief within 3 cm of the horn's
  axis, so the horn never sinks into a fold. The rider passes the strap polyline in rest
  space (`clothRider.strapPath`).
- Write a dynamic per-vertex float `aFold` (valley amount 0..1, from `1 - P` times depth
  over 0.065) for shading.
- Self-shadow: the folds are real displaced geometry, so they enter the Caller's own
  shadow map (2.5 mm texels, 12 taps) and shade each other and the legs with no new pass.
  Check the slope-scaled bias on fold flanks at a low sun (no acne, no light leaking into
  valleys); `aFold` darkens valleys on every tier where the map is too coarse or a frame
  late.

**Hem and thickness.**

- Band-limit `hemJitter`: no term above `cols / 4` cycles. Use
  `0.022 sin(2 pi 1.1 u + 0.4) + 0.012 sin(2 pi 2.7 u + 2.0)`.
- Edge by an analytic signed distance in `uv1`, antialiased with `fwidth`: a clean uneven
  curve plus two tears (V notches at u 0.31, depth 7% of the length, width 3.5%; and
  u 0.78, depth 4.5%). The thread fringe of `cloakFringeTexture` is used only where one
  thread is over 1.5 pixels wide (about 2.5 m and nearer); beyond that the clean edge.
  Low keeps `alphaTest` on the analytic edge; tiers with MSAA use alpha to coverage. The
  shadow pass's depth material (`depthOf`, 4983) follows the same edge.
- Thickness varies: 2.5 mm in the body of the cloth, 6.5 mm over the last two render rows
  and the last two columns at each free edge (a doubled hem). The existing edge strips get
  a normal blended toward the edge's outward direction and a tone 12% lighter (worn rim).
  Free: same triangles.
- The hem row and the two free edge columns are 1.6 times heavier (`invMass` 0.6): the
  edge swings as a weight and lags.

**Cloth at 5 m** (cloak fragment terms, `shading.js`):

- Warp streaks at 1.4 cm by 12 cm (`vMUv * vec2(70, 8)`), +-7%, and weft at 11 cm by
  1.8 cm, +-4%, each faded by its own `fwidth` (bible 2.2). Medium and up.
- Fold shading: ambient and bounce multiplied by `1 - 0.5 aFold`; translucency by
  `1 - 0.6 aFold` (doubled cloth passes less light). All tiers: one multiply.
- Dust: replaces the ramp. `dust = saturate(0.55 tide + 0.5 aFold f + 0.35 up)`, where
  `tide = smoothstep(0.78, 0.92, v + 0.07 noise(vMUv * 6))` and `up` is the upward part of
  the normal on the shoulders. Dust is matte (roughness 1, no sheen).
- Patches become cloth: a panel 8% darker with its weave turned 90 degrees and a 2 mm
  raised edge in the normal; the dashed stitch only inside 2.5 m (`fwidth` fade).
- Slub fade tightened to `1 - smoothstep(0.15, 0.5, fw)`: no moire in close views.

Done when `body-back-5m`, `body-back-backlit`, `body-side-idle`, `body-30m` pass (section 5).

### Item 2. Cloak in wind, in motion and in the storm; collision

**Wind** (`wind.js`, pure; `createClothRig.update` reads it instead of lines 1349-1356):

- Mean speed on foot `0.8 + 4 strength + 12 storm` m/s (2 m/s on a normal day, 16 at the
  height of a storm). Riding as today.
- Gust factor `1 + a1 n(0.31 t) + a2 n(1.3 t + 7)`, `n` a smooth noise in -1..1,
  `a1 = 0.25 + 0.15 storm`, `a2 = 0.12 + 0.2 storm`.
- Squalls when storm is above 0.3: the next one 2.5 to 6 s after the last (a hashed
  sequence, not `Math.random`), envelope 0.2 s attack, 0.3 s hold, 1.1 s decay; speed
  times `1 + 0.55 e`, direction swung by up to 18 degrees. Publish `squall` (0..1) so the
  body reacts to the same gust 0.15 s after the cloth.
- Direction wobble +-12 degrees in calm, +-25 in storm, 0.2 to 0.6 Hz.
- Vertical part `U (0.06 n(0.9 t) + 0.12 e h)`.
- Turbulence across the cloth (`integrate`): replace the single wave by two travelling
  waves carried by the wind: phase `k (p . w) - omega t` with wavelength 0.45 m moving at
  60% of the wind speed, and one across at 0.19 m; amplitude
  `flutter * edgeWeight * min(1, rl / 6) * (1 + 1.5 storm)`. Ripples run downwind along
  the cloth instead of the sheet swinging as one.
- Body shelter: for each triangle, `along` = distance downwind of the body axis,
  `lateral` = distance from the line through the axis along the wind. Wind is multiplied
  by `1 - 0.65 exp(-(lateral / 0.22)^2) smoothstep(0, 0.15, along) smoothstep(0.9, 0.3, along)`.
  Head wind: the middle of the cloak hangs in the lee, the edges stream. Tail wind: full
  pressure onto the back.

**Tail-wind wrap.** `solveSector` accepts separate limits for the right and left side
(`loR`, `loL`, default `lo`). Right: `lerp(92, 62 degrees, smoothstep(4, 12, tail wind))`.
Left stays at 92 degrees: the sash tail lives there and `SEPARATION` holds unchanged. The
right edge can fly forward past the hip; the left cannot cross the sash.

**Weight.** Stretch under 3% at sprint (`LRA_SLACK` 1.03, a structural pass after the
long-range pass). Target damping: released from 30 degrees the hem settles within one and
a half swings, period about 1.7 s. No change to drag constants unless the `caller-motion`
angles leave their ranges.

**Collision.**

- Add `CAPSULE.footL`, `CAPSULE.footR` (slots 12, 13; `CAPSULE_COUNT` 14): ankle to heel,
  radius 0.055, so the
  heel that flicks up in a sprint pushes the cloak instead of passing through it.
- Swept radius: each leg capsule's radius grows by its speed relative to the body times
  the substep, at most 3 cm.
- Render-vertex depenetration (`drape.js`, after folds): every outer render vertex below
  the hip is pushed out of the thigh, shin and foot capsules to radius plus 8 mm; the
  forearm capsules too on Medium and up. About 1,700 vertices by 6 capsules. Low: leg
  capsules only, rows below `f` 0.4.
- Rest: a free particle in contact and slower than 2 cm/s relative to the body is put to
  rest (`prev` = `pos` minus the body's motion). No shiver on a standing figure.
- Guards: per-substep displacement relative to the pins' mean motion capped at 0.2 m; a
  non-finite position resets the piece (`resetPiece`).

Done when `body-wind-head`, `body-wind-tail`, `body-wind-cross`, `body-storm-downwind`,
`body-storm-upwind`, `body-sprint-back`, `body-sprint-34` pass.

### Item 3. Light and materials on the figure

One shader pass (`shading.js`), all tiers unless noted. Cheap, and it answers "flat",
"pasted" and "one colour" together.

**Sun rim on fibre** (cloth, cloak, hood, hair, sash; weaker on skin and leather). At the
end of the directional loop, where `gCSun`, `gCMain` and `gCSelf` are known:

```glsl
// inside the directional loop: geometryNormal, geometryViewDir, directLight are in view space
float nv   = saturate( dot( geometryNormal, geometryViewDir ) );
float back = saturate( - dot( geometryViewDir, directLight.direction ) * 0.5 + 0.5 );   // 1 looking into the sun
float wrap = saturate( ( dot( geometryNormal, directLight.direction ) + 0.45 ) / 1.45 );
float rim  = pow( 1.0 - nv, 3.0 ) * mix( 0.25, 1.0, back * back ) * wrap;
reflectedLight.directDiffuse += RECIPROCAL_PI * K_FUZZ * mix( diffuseColor.rgb, vec3( 0.80, 0.72, 0.60 ), 0.4 )
	* gCSun * gCMain * mix( 1.0, gCSelf, 0.5 ) * rim * ( 1.0 - 0.8 * uCStorm );
```

`K_FUZZ`: wool cloak 0.55, hair 0.6, linen (shirt, trousers, cowl, hood, wraps) 0.30,
sash 0.25, skin 0.18, leather 0.08. It is shadowed by terrain and cascades (`gCMain`), so
there is no rim in a dune's shade, and it fades in a storm.

**Translucent edges.** Cloak `trans` 0.22 to 0.38, times `1 - 0.6 aFold`, so single
layers at the edges glow and the folded middle does not.

**Bounce that knows where the ground is.** In the lift block replace the constant term:

- `h` = height of the fragment above the feet (`vCWorld.y - uCFeetY`).
- Bounce `uCBounce * (0.5 - 0.5 nW.y) * mix(1.25, 0.6, saturate(h / 1.8))`: strongest on
  downward faces and low on the body.
- His own shadow removes the lit sand next to him on the far side:
  `bounce *= 1 - 0.5 * saturate(dot(normalize(nW.xz), -uCLightW.xz)) * (1 - smoothstep(0.3, 1.0, h))`.
  The lower legs on the shadow side go darker: that is what seats him.
- Sky term on upward faces `uCSky * (0.5 + 0.5 nW.y)` unchanged in strength.

**Dust on everything.** `dust = saturate(aDirt k1 + up k2 + cavity k3 + windward storm k4)`
with a soft noise edge: `up` = upward part of the world normal (shoulders, hood top, toe
caps, tops of folds), `windward = saturate(dot(nW, -uCWind.xyz))` (a sand film on the
windward side in a storm). Dust albedo `vec3(0.718, 0.604, 0.416) * 0.75`, roughness 1.
This lifts the dark leathers out of black the way real travel gear is lifted, and it
gives the storm a direction on the figure. Windward film: Medium and up.

**Material separation.** Values stay inside character-direction.md; the split is by
response, by dust and by using the range the direction allows.

| Part | Base colour | Roughness | Other | Reads at 5 m as |
|---|---|---|---|---|
| Jerkin (oiled leather) | `#2f2925`, seam and edge wear to `#564a3e` | 0.46 | clearcoat 0.25 at 0.5 | darkest, one broad highlight on shoulders and back seams |
| Bracers, belt, pouches | `#4a3526` | 0.42 | clearcoat 0.2 | warm polished brown, small highlights |
| Boots (suede, dusty) | `#4a3a2e`, dust to 45% at toes and welt | 0.80 | no clearcoat, `K_FUZZ` 0.2 | lighter than the trousers, soft |
| Gloves | `#4a3b30` | 0.6 | | as today |
| Undershirt (linen) | `#34302c` | 0.97 | sheen 0.15 | flat charcoal, no highlight |
| Trousers (woven) | `#413c36`, dust from the knee down | 0.95 | sheen 0.2 | lighter and greyer than the jerkin |
| Cloak (wool) | as today | 0.94 | sheen 0.45, fuzz rim | soft ochre mass with a pale edge |
| Sash | as today | 0.55 | anisotropy along the warp on High and up | the one saturated note, slight gloss |
| Cowl and hood | as today | 0.95 | sheen 0.3 | dusty teal |
| Brass | as today | 0.35 (bible) | worn edges brighter | a hard glint |
| Horn | as today | 0.38 | | smooth pale bone |

The leather parts share one material. Separate them in the shader by rest-space zone
(`vRest`): boots below y 0.49; belt and pouches y 0.90 to 1.03; arms beyond |x| 0.17
below the shoulder; the rest is the jerkin. No new vertex attribute, no edit to
`createPartSet`.

**Creases that show.** Add a wrinkle field with 6 to 10 cm wavelength and 2 to 4 mm
height to leather and cloth normals, masked to the elbows, waist, knee backs and boot
ankles (rest-space zones), faded by `fwidth`. On High and up its strength follows the
joint's bend (four uniforms: elbow and knee flex).

**Specular antialiasing** (leather, brass): roughness squared gains
`min(0.18, 0.5 * (|dFdx(n)|^2 + |dFdy(n)|^2))` from the mapped normal, and the leather
normal map fades to zero, not 15%, beyond 3.5 m. No sparkle on the boots.

Done when `body-back-backlit`, `body-back-shade`, `body-materials-5m`, `body-storm-side`
pass.

### Item 4. Shadow and contact

- **Decal parallax** (ground shadow fragment, 1626): the decal stays lifted but reads the
  shadow, and the contact term, at the point where the view ray meets the real ground:
  `p = vW - Vw * (0.025 / max(dot(Vw, n), 0.05))`, `Vw` the unit vector from the fragment
  to the camera. The shadow then starts at the sole from every camera height.
- **Contact**: under each boot a tight core (0.75 within 1.5 cm of the sole outline) and a
  halo (0.25 fading over 10 cm); the body term stays. On the figure, the lowest 4 cm of
  each boot darken by 35% toward the sole (it already bakes a ground plane in `bakeAO`;
  make it show).
- **Caster rule** (4760): the Caller always casts into the sun's cascades when the
  surface under him is not sand, and the decal's projected shadow is off there
  (`uProj` 0); on sand as today. Rocks, props and the Waker then receive his shadow. Ask
  the lighting owner whether the nearest cascade is fine enough for him on Low (section 7).
- **Rate** (4769): half rate only when the frame is shorter than 25 ms; otherwise redraw
  every frame while moving. The shadow never shows a pose the body has left.
- **Storm**: decal strength times `1 - 0.7 storm`, penumbra floor raised to 6 cm: a soft
  pool, as in the frame.

Done when `body-shadow-low`, `body-feet-contact`, `body-rock-contact` pass.

### Item 5. Posture: weight, breath, wind, slope, storm

All in `posture.js` as additive layers on the ground layer (hook 5). Inputs: time, real
ground speed and acceleration, yaw rate, slope along and across the facing (from the
terrain normal), wind relative to the facing and `squall` (from `wind.js`), storm, idle
time, exertion. Outputs: offsets on the `CH` channels and desired foot targets for the
step controller. Every output is bounded and continuous; tested.

**Standing.**

| Channel | Now | Target |
|---|---|---|
| Pelvis toward the loaded leg | 3.4 cm | 5.5 cm |
| Pelvis roll (loaded hip up) | 0.05 rad | 0.09 |
| Spine and chest counter-roll | 0.03, 0.025 | 0.05, 0.04 |
| Free knee | straight | bent 12 to 15 degrees, heel light |
| Free foot | 5.5 cm ahead | 10 to 12 cm ahead and out, toe out 20 degrees |
| Head | centred | 1.5 cm toward the loaded side, 3 degrees of tilt |
| Shift interval | 7 s fixed | 6 to 11 s, hashed |
| Shift | a blend | 0.9 s: weight moves, pelvis dips 1 cm, the freed foot takes a real 5 to 10 cm step |

Arms hang with elbows bent 15 to 25 degrees, palms toward the thighs, fingers curled
(finger bone 0.45 rad, not 0.08).

**Breathing and exertion.** At rest 0.22 Hz: chest pitch +-0.015, shoulders 5 mm. An
`exertion` value rises with sprinting (full after 6 s) and decays at 0.15 per second;
at full it gives 0.6 Hz, chest +-0.035, shoulders 12 mm, a 0.08 rad stoop. From behind:
the yoke rises and falls after a run.

**Wind lean.** Lean toward the wind `0.02 + 0.22 storm + 0.05 strength` rad, clamped at
0.26, times a gust follower lagging 0.6 s. Split: pelvis shifted upwind 4 to 12 cm with
the feet planted (the whole body tips from the ankles), spine 35%, chest 25%. Resolve the
wind into the facing: the forward part goes to pitch, the side part to roll and pelvis x.
Stance widens 8 cm along the wind's axis, upwind foot ahead. On a squall: a stagger, one
6 to 10 cm step downwind through the step controller, arms out 0.15 rad for half a second.

**Slope.** With `a` the slope along the facing and `c` across (both as tangents, clamped
+-0.6): trunk pitch `-0.55 atan(a)` spread over pelvis 40%, spine 35%, chest 25%; step
length times `1 - 0.35 max(a, 0)`, swing lift plus `0.05 max(a, 0)`; downhill
(`a < -0.2`): trunk back 0.1, arms out 0.2, heel strike pitch plus 0.15. Across: pelvis
3 to 5 cm uphill, pelvis roll to keep the trunk plumb, uphill knee bent by the IK.
Standing still on a slope uses the same terms at 60%.

**Storm brace and shield** (blend in from storm 0.3 to 0.6; the hood is up by then).

- Legs and trunk: pelvis down 5 cm, stance staggered and 8 cm wider, spine pitch -0.18,
  chest -0.12, shoulders up 12 mm, head down 0.2 rad and turned 25 degrees away from the
  wind when it comes from the front half.
- Shield arm (the windward side; switch sides only after the wind has been on the other
  side for 1.5 s): shoulder pitch 1.25, abduction 0.35, twist -0.5, elbow 1.9, wrist
  turned so the back of the hand meets the wind; the hand sits at the hood's edge by the
  temple. Aim it with the existing two-bone solve (as `placeHorn` does) at a socket on
  the head, so it follows the head.
- Other hand: at the breastbone holding the cloak edge: shoulder pitch 0.5, twist -0.7,
  elbow 1.7.
- Wind from behind: no shield; both hands to the chest, a deeper stoop.
- Moving in a storm: the same, arm swing at 30%, the shield arm held.
- The horn raise wins over the shield arm.

**Turn, start, stop.** Head leads a turn (`hdYaw` plus `0.12 * yaw rate`, at most 0.35);
the body rolls into it (`0.06 * v * yaw rate / 9.81`, at most 0.2). Start: the trunk
tips 0.12 s before the first step, which is 60% length. Stop: trunk back 0.1 rad, pelvis
down 3 cm, then a spring back (1.2 Hz, damping 0.5); the feet are handled by item 6.

**Hood gesture.** Raising and lowering the hood takes 0.45 s: the right hand goes to the
nape and sweeps over the crown; the visibility swap happens at the midpoint behind the
arm.

**Jump.** Take-off: arms swing back then up. Air: lead knee up, rear leg trailing, arms
out 0.5 rad. Descent: legs reach for the ground. Landing spring as today.

Done when `body-back-5m`, `body-idle-shift`, `body-slope-up`, `body-slope-across`,
`body-storm-downwind`, `body-storm-upwind`, `body-storm-walk`, `body-stop` pass.

### Item 6. Feet that never slide; gait

**Plant-and-step controller** (`steps.js`). One rule above all: a foot changes its world
position only while it is in the air.

- Each foot keeps a world plant (position and yaw) and a state: planted, or swinging
  (from, to, duration, lift).
- Ground speed is measured from the root's real displacement per frame (low-pass 12/s),
  not from `p.velocity`. Storm push, slides and moving ground then drive steps.
- Moving: as today, the gait decides when a foot leaves and where it lands; the swing
  starts from the foot's actual plant; on landing the plant is locked until the stance
  ends.
- Slow or still (under 0.35 m/s): feet stay where they are. Posture supplies the wanted
  stance. A foot is released to step when its error exceeds 0.14 m, or its yaw error
  0.6 rad, or the pelvis has moved more than 6 cm outside the line between the feet. One
  foot at a time; weight goes to the other 0.1 s before; swing 0.26 to 0.34 s, lift 3.5
  to 6 cm, eased.
- Stopping: finish the current swing to a target at most 0.25 m ahead, then one closing
  step with the trailing foot.
- Fast turn on the spot (over 3 rad/s): a planted foot may spin on its ball, position
  fixed.
- Test: across a run, a stop, a turn on the spot and a storm drift, a foot with zero lift
  moves less than 1 mm per frame in world x and z.

**Duty and stance.** The ankle sweeps from 0.26 m ahead of the hip (0.32 below 2 m/s) to
0.44 m behind (0.46 at sprint); the roll adds 0.16 m. Stance travel `T` is 0.86 to 0.90 m,
and the stance share of the cycle is `clamp(T / (2 * stepLength), 0.20, 0.68)`: 0.30 at
4.25 m/s, 0.21 at 7.65 m/s, above 0.5 (a walk, both feet down) only below about 1.6 m/s.
Stance length still equals body travel: the test of that stays, with the new numbers.

**Roll.** The foot is a rigid sole with a heel point (5.5 cm behind the ankle, 8 cm
below) and a ball (13 cm ahead). With the toes up the ankle is placed by rotating its
rest offset about the planted heel; with the heel up, about the planted ball. Line 4540
becomes that rotation: the contact point stays still, the ankle travels. Over the stance:
strike pitch +0.26 rad at a jog (+0.10 at a sprint, a midfoot landing), flat by 18%, heel
off from 55%, -0.95 rad at toe-off (-1.15 at a sprint). Swing: -0.35 mid-swing, back to
the strike pitch by the end. Rear heel lift in swing 0.22 m at a jog, 0.40 at a sprint
(the sole shows under the hem from behind).

**Pelvis height follows the legs.** Running (everything above about 1.6 m/s): through the
stance the pelvis dips by `C sin(pi w)`, `C` 5 cm at a jog and 4 cm at a sprint (the
stance knee bends to about 40 degrees at mid-stance); in flight it rides a ballistic arc
(about 2 cm at a jog, 3.5 cm at a sprint). Lowest at mid-stance, highest in mid-flight, 7
to 9 cm apart at a jog. Below 1.6 m/s it vaults instead: highest at mid-stance, 3 to 4 cm.
On top of either, a hard limit: when a planted leg would be straighter than 98.5% of its
length the pelvis is lowered (low-passed at 30/s); the foot is never moved. No knee pops
at full reach. Replaces the scripted `bob` (4276).

**Hips, shoulders, arms, head.**

| Channel | Now | Jog | Sprint |
|---|---|---|---|
| Pelvis yaw | 0.10 | 0.14 | 0.22 |
| Chest counter-yaw | 0.14 | 0.16 | 0.20 |
| Pelvis roll (swing hip drops) | 0.04 | 0.07 | 0.05 |
| Pelvis side sway | 1.2 cm | 2.5 cm | 1.5 cm |
| Shoulder swing | 0.50 rad | +0.45 / -0.35 | +0.75 / -0.50 |
| Elbow | fixed 0.65 / 1.40 | 1.0 +-0.25 with the swing | 1.5 +-0.15 |
| Whole-body lean | 0.03 to 0.08 | 0.09 | 0.19 |

Arms are driven by the gait phase (`sin(phi + 0.4)`, a lead that cancels the smoothing
lag), not by the foot offset; the forward offset `0.1 g` goes; each hand passes the hip.
The head counter-rotates 60% of the chest's yaw and roll so it stays level.

Done when `body-jog-p0` to `body-jog-p75`, `body-jog-side`, `body-sprint-side`,
`body-sprint-back`, `body-stop`, `body-turn` pass.

### Item 7. Hood and shoulders

**Hood** (`forms.js` profile for the block at 3441). Same grid (30 x 56). The cloth
follows the skull only over the crown; from the occiput it bridges straight to the
shoulders, so the neck disappears and the outline from behind is a cone from head width
(0.21 m) to a base of 0.34 m lying on the yoke. A pouch of slack 2.5 cm deep hangs at the
nape. Three deep folds run down the nape (12 to 18 mm), a seam ridge of 3 mm runs over
the crown to a soft point set 3 cm back that droops. The hood sits 6 mm off-centre. The
face opening's edge rolls outward 8 mm.

The hood gets its own material instance (a clone of `cloth`, key `hood`) so it can move:
a vertex term displaces it along its normal by a travelling wave along the local wind,
`A * sin(k (p . w) - omega t)`, `A` up to 12 mm in a storm, weighted by a rest-space mask
that is 1 at the nape pouch and the opening's edge and 0 on the crown, and reduced to
zero on the windward side (cloth pressed to the skull) by `1 - saturate(dot(n, -w))`.
Medium and up; on Low the hood is static.

**Shoulders** (`drape.js` yoke relief, added on the pinned rows of the render grid, a
table computed once per render vertex): a shoulder point 6 mm proud at x +-0.20,
y 1.455; the trapezius slope from the neck to it; a soft plateau over each shoulder blade
(8 mm at x +-0.09, y 1.33) with the spine's channel between (5 mm); the strap groove
(5 mm deep, 3 cm wide, bulging either side); five gather folds fanning from the toggle at
the left shoulder (6 to 10 mm). When the arm swings, the shoulder point's relief moves
with the shoulder bone's pitch by up to 1 cm (no new bone).

Done when `body-hood-back`, `body-storm-downwind`, `body-back-5m` pass.

### Item 8. Lower legs and boots: volume, sink, sand

**Shape** (`forms.js`; same sweeps and ring counts).

- Shaft: ankle radius 44 mm at y 0.11, calf 66 mm at y 0.33 with the belly back and
  outward (the outer belly 2 cm higher than the inner), Achilles hollow above the heel,
  ankle bones as 4 mm bumps. Lateral taper calf to ankle at least 22 mm a side.
- Slouch: three compression folds round the ankle between y 0.10 and 0.20, 5 to 8 mm
  deep, 3 cm apart, deepest in front and behind; diagonal wrinkles on the inner shaft.
- Cuff: flares 8 mm more, dips 1.5 cm at the back, uneven.
- Foot: length 0.285 m, width 0.108 m, toe box 60 mm high, heel counter 75 mm wide.
- Sole: 12 mm with a 22 mm heel block and a welt lip standing 4 mm proud all round; toe
  spring. From behind the heel block must show.
- Stance: toes out 7 to 10 degrees (as today), heels 12 to 15 cm apart.

**Sink.** First measure where the rendered sand is under the boots (`body-feet-contact`).
Then place the soles below the rendered surface, by surface, in `ground.js`: soft sand
3.5 to 4.5 cm; firm windward sand 2 cm; slip face (sand, slope over 25 degrees) 8 to 10 cm
with a slide of the plant; rock and salt 0. Heel 1.5 cm deeper at strike, toe 2 cm deeper
at push-off. The terrain's own depth buffer does the cut. The boot's lowest 3 cm take a
sand film (dust term at full) so the line is soft.

**Sand kick** (`ground.js`, through `ctx.systems.particles.register` and `emit`; no edit
to `particles.js`). Toe-off: 6 to 10 grains thrown back and up at 30 to 50 degrees,
1.2 to 2.5 m/s, sprites 3 to 6 cm, life 0.35 s, gravity -9.8, wind follow 0.9. Heel
strike: two low side puffs of 12 cm, alpha 0.15. Sprint: twice as many, 1.5 times the
speed. Slip face: a short sheet of grains sliding downhill from each step. Low: 4 grains,
no puffs.

Done when `body-feet-contact`, `body-feet-step`, `body-legs-back`, `body-sprint-side` pass.

### Item 9. Footprints as impressions

In `footprints.js`.

- **Lock the image to the ground.** Keep the quad lifted; in the fragment shift the
  lookup to where the view ray meets the ground: in the print's tangent frame
  `uv -= Vt.xy / max(Vt.z, 0.08) * (lift / size)`; discard outside 0..1. No more plates.
- **Appear after the boot leaves.** A print is born at plant time plus the stance time
  (0.72 times the interval between the last two plants, clamped 0.1 to 0.5 s) and fades in
  over 0.08 s.
- **A bowl, not a logo.** Re-bake the mask: one boot-shaped oval 30 by 11.5 cm with only
  a slight waist; walls slumped over 3 to 4 cm; a rim 5 mm high and 4 cm wide, higher at
  the sides than at heel and toe; a spill ridge 7 mm high behind the toe; no tread. Two
  variants in one atlas: jog (heel bowl deeper, 2.5 cm) and sprint (toe pit deeper, 3.5 cm,
  ridge 1 cm, a fan of bright kicked grains 10 to 25 cm behind). A third for slip faces: a
  trough 1.6 times as long with a tongue of slid sand below.
- **No edge, ever.** Quad 0.30 by 0.50 m; the whole effect multiplied by a window that is
  zero at the border (`smoothstep(0, 0.12, min(uv, 1 - uv))` in both axes). Sprint no
  longer stretches the quad over a clamped row.
- **Age.** Prints shallow as they age (depth times `1 - age / 60`) instead of only
  fading; in a storm they fill in 8 to 12 s.
- **Track.** Left and right prints 8 to 12 cm apart at a jog, nearly in line at a sprint,
  each turned out 5 to 8 degrees (from the foot's own yaw).

Done when `body-prints-jog`, `body-prints-low`, `body-prints-sprint` pass.

### Item 10. Trousers, sleeves, hands

- Trousers (`legR`): thigh radius 86 mm at the top, knee 60 mm; folds of 5 to 7 mm behind
  the knee (three), diagonal drag folds from hip to knee (4 mm), blousing over the boot
  top 18 mm in six uneven lobes. Same rings.
- Sleeves: three folds at the elbow (4 mm), an 8 mm overhang above the bracer.
- Hands: relaxed curl in the rest geometry, finger bone at 0.45 rad, forearm turned so
  the palm faces the thigh; in a jog a loose fist, in a sprint the hand blades.

Done when `body-side-idle`, `body-jog-side` pass.

### Item 11. Optional, after everything above passes

- **Toe bones** (two bones): the front 35% of each foot bends at toe-off. Visible only in
  side views.
- **Cloak over the right shoulder.** The direction fastens the cloak at the left shoulder.
  Worn that way the right panel would fall forward over the right shoulder and arm to the
  elbow: pin line on the right brought to 75 degrees, the right sector limit at 62 degrees
  always. It gives the profile real mass. It also puts cloth over the horn arm. Only with
  the arm capsules proven in `body-horn-side`; drop it at the first clipping.

---

## 4. Tier and cost

Triangles: Low +0, Medium +0 to 1.5k, High +3 to 6k (the hem bead and tears are the only
new triangles, High and up). CPU figures are estimates for the Low grid on the target
machine; measure with `api.stats` and write the real ones in `docs/notes/look-body.md`.

| Item | Low | Medium | High / Ultra | Cost |
|---|---|---|---|---|
| 1 Fold field, hem profile, thickness, `aFold` | yes | yes | yes | CPU +0.08 to 0.15 ms; no triangles |
| 1 Analytic hem edge | alpha test | alpha test | alpha to coverage, threads near | none |
| 1 Warp and weft streaks, cloth patches | no | yes | yes | 2 noise lookups on cloak pixels |
| 2 Wind model, squalls, shelter, travelling waves | yes | yes | yes | under 0.02 ms |
| 2 Tail-wind wrap, foot capsules, swept radius, rest, guards | yes | yes | yes | 2 more capsules in the solver |
| 2 Render depenetration | legs, lower rows | legs and forearms | all | +0.05 to 0.2 ms |
| 3 Sun rim, bounce by height and side, fold shading, dust by normal | yes | yes | yes | about 20 instructions on character pixels |
| 3 Material table by zone, colour tuning | yes | yes | yes | none |
| 3 Windward sand film, wrinkle field | no | yes | yes, bend-driven on High | 1 to 2 noise lookups |
| 3 Specular antialiasing | no | yes | yes | 4 derivatives |
| 3 Sash anisotropy | no | no | yes | one program variant |
| 4 Decal parallax, contact, caster and rate rules | yes | yes | yes | none; one more caster in the cascade off sand |
| 5 Posture layers, exertion, hood gesture, jump | yes | yes | yes | under 0.02 ms |
| 6 Step controller, duty, roll, solved pelvis | yes | yes | yes | under 0.03 ms |
| 7 Hood shape, shoulder relief | yes | yes | yes | none (same grids) |
| 7 Hood wind motion | static | yes | yes | one material instance, a vertex sine |
| 8 Calf, boot, sole shape; sink | yes | yes | yes | none (same rings) |
| 8 Sand kick | 4 grains | 6 to 10 and puffs | same, slope sheets | inside the particle budget (600 on Low) |
| 9 Footprints | yes | yes | yes | same pool; a few more instructions on small quads |
| 10 Trousers, sleeves, hands | yes | yes | yes | none |

Shader tiers are `#define`s set in `patchBodyShader` and carried in the program cache key
(`caller-<key>-<tier>`); on `quality:change` mark the rider materials for recompile.
Budget for the whole list: CPU at most +0.4 ms a frame on Low, GPU frame time on Low
within 3% of today in `body-back-5m-low`.

---

## 5. Captures: `tools/views/look-body.json`

Capture the "before" set from the existing caller views first, then add these. Reuse the
`js` of the named caller view (camera rig, key releases, preview reset) and change only
what is listed. Few views per run, never two runs at once. The harness runs at 15 to
19 fps and the cloth takes at most four substeps a frame, so cloth in captures moves at
about two thirds speed: judge shape, not timing.

Storm views use the real storm, as `wx-storm-downwind` does
(`ctx.debug.calm(); ctx.debug.storm(75, 0)`, settle 12). Facing: with
`w = ctx.world.wind.dir`, facing into the wind is `yaw = Math.atan2(w.x, w.y)`.

| View | Setup | Passes when the picture shows |
|---|---|---|
| `body-back-5m` | as caller-back-rest, camera at 5 m | at least four cloak folds each with a lit flank, a dark flank and a shadowed valley; fold depth at the hem visibly more than a wrist's width; no row of teeth on the hem, two tears; a lighter rim on the hem; shoulder points and strap groove; hips tilted, one knee soft, feet not parallel; no dotted rectangles |
| `body-back-5m-low`, `body-back-5m-medium` | same, `ctx.settings.set('quality', ...)` | the same reading at each tier; frame time printed and within budget |
| `body-back-backlit` | as caller-back-backlit | a thin bright edge on hair or hood, both shoulders and the cloak's rim; the cloak's free edges glow warmer than its middle; the shaded legs lighter and warmer than the shaded shoulders |
| `body-back-shade` | idle, sun ahead of him (the light of caller-run-back), camera behind at 5 m | the shaded back is not one value: folds still read; lower half warmer than upper; boots not black |
| `body-side-idle` | as caller-profile-idle | the cloak is at least 7 cm deep in profile and shows lining at its edge; folds at the elbow and behind the knee; calf and ankle distinct; hand curled, palm in |
| `body-idle-shift` | as caller-back-rest, `preview({ shift: 0.5 })` (mid weight shift) | one foot off the ground or just set down away from the other; pelvis over the standing foot |
| `body-materials-5m` | noon, three-quarter back at 5 m | six parts told apart without zooming: cloak, jerkin, trousers, boots, sash, horn; one highlight on leather, none on the shirt; a glint on brass |
| `body-legs-back` | from behind, 2.5 m, camera 0.5 m high | calf wider than ankle by a clear margin; slouch folds above the heel; heel block and sole lip visible; no pixel noise on the shaft |
| `body-feet-contact` | idle, 1.5 m, camera 0.25 m high, side-on | sole not visible, the sand line crosses the boot above the welt; a dark line where boot meets sand; no plate, no gap |
| `body-feet-step` | `preview({ speed: 4.25, phase: ... })` at toe-off, same camera | heel up, toe buried, grains in the air behind the toe; the other foot landing heel first; no dark plate under either foot |
| `body-jog-p0`, `-p25`, `-p50`, `-p75` | as caller-walk-side, `preview({ speed: 4.25, phase })` at four phases | p0: heel strike ahead of the hip, opposite arm forward; p25: mid-stance, body at its lowest, knee bent; p50: toe-off far behind; p75: both feet clear of the ground, body at its highest. Head height differs between p25 and p75 by 7 to 9 cm (measure against the horizon) |
| `body-jog-side` | as caller-walk-side (live keys) | one hand ahead of the hip and one behind; cloak swung back 10 to 15 degrees with a rippled edge |
| `body-sprint-side` | as caller-run-side | lean near 10 degrees; rear heel at the hem or higher; elbows near 90 degrees, hands on opposite sides of the body; cloak at 35 to 55 degrees with folds still in it, not a flat sheet |
| `body-sprint-back` | as caller-run-back | elbows show alternately beyond the cloak's outline; the shadow has no limb that the figure does not show; cloak edge rippled; no rectangle on the ground behind (see section 7 if the dust sprite remains) |
| `body-sprint-34` | as caller-run-34 | no leg or heel through the cloak; no cloak through the horn |
| `body-stop` | as caller-stop, captured 0.25 s after release | trunk leaning back, knees bent, one foot ahead braking, cloak and sash thrown forward; captured again at 1.2 s: standing on both feet, which did not slide (prints end under the boots) |
| `body-turn` | as caller-turn | body rolled into the turn, head ahead of the chest, inside foot planted |
| `body-jump` | as caller-jump | knees at different heights, arms away from the body, cloak lifted off the legs |
| `body-slope-up` | on the slope of caller-slope, facing uphill, walking, camera side-on at 4 m | trunk forward of the hips, short step, knee high; cloak plumb, clear of the back |
| `body-slope-across` | same slope, facing across, idle, camera behind | uphill knee bent, downhill leg long, trunk plumb, each boot on its own gradient and sunk |
| `body-30m` | as caller-silhouette-30m, `preview({ speed: 4.25 })` | reads as a walking person: a gap between the legs, arms off the body, cloak wider at the hem than at the shoulders, uneven hem; light and dark bands on the cloak; no shimmer |
| `body-wind-head` | `ctx.debug.wind(0.9)`, facing into the wind, camera behind at 5 m, settle 4 | the cloak's edges stream back while its middle hangs nearer the body; hem fluttering |
| `body-wind-tail` | same, facing downwind | the cloak lies on the back and the calves and shows their shape; the right edge forward of the hip |
| `body-wind-cross` | same, wind from his left | the cloak swung to the right as a whole, windward edge curled; he leans left |
| `body-storm-downwind` | exactly the setup of `wx-storm-downwind` (x -1350, z -1350, time 0.6, yaw 4.2, pitch 0.12, same `js`, settle 12) | set beside `integration/shots/wx-storm-downwind.png`: back rounded, knees bent, feet staggered, head ducked, both arms forward of the body; the cloak wrapped on the back with the hem or the right edge flying ahead, no straight-hanging board; the hood a cone with nape folds, not a capsule; a paler sand film on the windward side; a soft shadow pool joined to the boots |
| `body-storm-upwind` | same storm, facing into the wind, default camera | leaning into the wind at 10 degrees or more; windward forearm raised across the brow, the elbow outside the head's outline; cloak edges cracking out behind, hem lifted |
| `body-storm-side` | same storm, camera side-on at 4 m | the lean, the bent knees and the raised arm in profile; the lee side of the hood bellied |
| `body-storm-walk` | same storm, walking into the wind | shield arm held, the other arm swinging little, short steps, prints behind already softened |
| `body-hood-back` | `preview({ storm: true })`, from behind at 2.5 m | no neck: cloth runs from the back of the skull to the shoulders; three nape folds; crown seam and a drooping point; base spread on the yoke |
| `body-shadow-low` | sun 8 degrees up, behind-left, camera above and behind at 6 m | the shadow leaves from under the boots with no gap at any part of the frame; legs, cloak and head recognisable in it; soft at the head, sharp at the feet |
| `body-rock-contact` | on the camp shelf (x 0, z 0), idle, camera behind at 5 m | legs visible to the boots, a cast shadow and a dark contact on the rock. If the legs are buried, the fault is the ground height (section 7); record it |
| `body-prints-jog` | as caller-prints | each print a soft oval bowl with a lit wall and a shadowed wall, no figure 8, no outline of a quad |
| `body-prints-low` | as caller-walk-side, looking back along the track | prints lie in the sand: a shadowed slit with a bright far lip, not a black dash hovering over it |
| `body-prints-sprint` | as caller-run-back | toe pits, a ridge behind each, a scatter of grains; no rectangle, no dither band |
| `body-horn-side` | horn raised (`preview({ horn: true })`), side-on, only for item 11 | no cloth through the arm |

A reviewer fails the set if, in any view: cloth passes through a limb or the horn; a foot
has moved between two prints while planted; anything flickers between two captures of
the same view; a hard rectangle or a hovering plate lies on the sand.

---

## 6. Traps

1. **Cloak through the legs.** Particles collide, the surface between them does not, and
   the fold relief is added after the solve. Keep relief outward only, run the
   depenetration pass after it, and keep the swept radius. Check `body-sprint-34` and
   `body-turn` at Low, where the grid is coarsest.
2. **Folds through the horn and strap.** Deep folds will swallow the horn unless the
   relief is masked under it. The horn is on the chest bone and the cloth moves: mask
   generously (3 cm).
3. **Jitter.** Resting contact, colliders that move in steps at half-rate, and
   compression that changes sign each frame all shiver at 5 m. Rest rule, low-passed
   compression, fold phase fixed to the cloth.
4. **Cloth exploding at speed.** A sprint into a storm gust is 25 m/s of relative wind on
   a grid with two solver passes. Keep `MAX_REL_WIND`, cap per-substep displacement
   relative to the body, reset on a non-finite value, and never raise drag and flutter
   together. Teleports and scripted turns already reset: do not weaken those guards.
5. **Rubber.** Stretch over 3%, slow undamped swinging, smooth curves with no creases and
   the whole sheet moving as one all read as rubber. Stiff in length, soft in bending,
   heavily damped by air, creased in section (the 0.6 exponent), rippling along the wind.
6. **Foot sliding.** Every blend that moves a planted foot is a slide: idle to move,
   stop, turn on the spot, storm drift, slope adjust, pose smoothing. Only the step
   controller moves feet. The foot channels are deliberately unsmoothed: keep them so.
7. **Over-animated idle.** At 5 m the head should move under 1.5 cm from breath and sway.
   No continuous sine sway. Shifts at least 6 s apart; the hand-to-strap gesture and looks
   at most once in 8 to 14 s. In a storm he is braced and still; the cloth does the moving.
8. **Rim on everything.** A rim that ignores the sun or the shade is a cartoon outline.
   It must vanish in terrain shade, in his own shade, in storms and at noon from behind.
9. **Moire and sparkle.** Every detail layer fades by its own pixel footprint. Check the
   30 m view and the Low tier (render scale 0.75).
10. **Double shadow.** Casting into the cascades while the decal also projects darkens
    sand twice. One or the other by surface, never both.
11. **Floating decals.** Any quad lifted off the ground must read the ground under the
    view ray. A new decal without that will float at the low camera.
12. **Shield arm.** It can cut through the hood, the horn strap and the goggles, and it
    fights the horn raise. Aim it at a head socket, clamp the elbow outside the hood,
    give the horn priority, and never flip sides in under 1.5 s.
13. **Tests that pin old numbers.** Cloak angles, stance travel, sector limits and
    strand counts are tested. Change the test with the behaviour, in the same commit.
14. **Merge.** `riderMesh.js` is being edited in two other branches (head swap, level of
    detail). Hooks only; no formatting; no moves. `cloth.js` lines 908-913 belong to the
    performance engineer.
15. **Allocation.** No arrays, vectors or closures created per frame in any new module;
    scratch objects at module scope, as `riderMesh.js` does.
16. **Stale pose in the cloth.** The cloth must read the colliders of this frame's pose
    (after `applyPose` and `updateMatrixWorld`), and posture must read the same `squall`
    the cloth reads.

---

## 7. Outside the owned files: to hand to their owners

These are visible on the Caller and cannot be fixed from here. Each goes into
`docs/notes/look-body.md` for the integrator.

1. **Foot dust cut by the ground** (`src/fx/particles.js`, the `player:step` emitter): the
   puff is emitted at `p.position.y + 0.02`, so sprites up to 1.2 m across are half under
   the sand and end in a straight line. This is the rectangle behind the feet. Fix there:
   emit at half the end size above the ground, or fade alpha by height above the ground,
   and shrink the puff; with item 8's sand kick in place it can be much smaller.
2. **Ground height on rock** (terrain and rocks): on the camp shelf the rendered rock is
   above `world.heightAt` by about the height of the cloak's hem. The Caller, his cloak's
   ground plane, his shadow decal and his prints all use `heightAt`. Needed:
   `world.heightAt` within 2 cm of the rendered ground wherever the player can stand.
3. **Rendered sand against `heightAt`** (sand): the 6 cm sink does not show. Item 8
   measures the offset; if the rendered surface lies below `heightAt` on purpose, publish
   the offset.
4. **Storm push** (`src/world/weather.js`): displacement of the player with no velocity.
   Item 6 turns it into steps; `ctx.world.windPush` and `ctx.world.wind` must stay
   published as they are.
5. **Cascade detail for the Caller as a caster** (lighting): off sand he will cast into
   the sun's cascades (item 4). On Low the single 90 m cascade gives about 18 cm texels: a
   blob. Either accept the blob there or keep a small near cascade.
