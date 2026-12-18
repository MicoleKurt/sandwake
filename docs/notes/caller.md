# The Caller (character-direction.md), second art-review pass

Package files: `src/player/riderMesh.js`, `src/player/cloth.js`, `src/player/footprints.js`
(unchanged), `tests/caller-*.test.js`, `tools/views/caller.json`, this note.

## What the Caller is

- **Body.** Lean adult, 1.75 m to the crown in rig space, scaled 1.015 (about 1.78 m with the
  hair). The torso has an S profile (seat, lumbar hollow, chest, shoulder blades) and is
  narrower than the deltoids at the shoulder line. Arms change cross-section along their
  length (deltoid, biceps, triceps, narrower elbow with its point, full forearm flattening to
  the wrist); the elbow skin blend is 6 cm. Legs have outer and front thigh, inner knee,
  kneecap and narrower knee sides. Idle is a relaxed contrapposto that alternates every 7 s
  (weight on one leg, the other foot forward and out, hip and shoulder tilt, bent elbows,
  slow sway).
- **Head.** A denser head surface (warped grid, finest over the face) with brow ridge,
  glabella, temples, eye sockets, cheekbones, a narrow nasal bridge to a rounded tip with
  wings, philtrum, modelled lips, chin and jaw angle. Eyes are separate eyeballs (12.4 mm
  radius) with a dark brown iris about 11.6 mm across, limbal ring, pupil and corneal bulge,
  looking ahead and converging slightly, in a glossy clear-coated material; the skin sinks
  behind them inside the opening, and upper and lower lid shells with rounded margins and
  lashes cover the transition and tuck under the socket skin. Ears stand off the skull with
  a rim, concha and lobe. Hair is four overlapping card layers (dense base, two looser
  layers, sparse lifted strays at crown and nape) with finer, softer strands, an uneven
  hairline, and the scalp under them speckled with roots and matte.
- **Leathers.** As before (jerkin with welt seams, side lacing, stitched hem; undershirt;
  belt, pouches, tether coil), plus: a flat stitched armhole binding instead of the ring;
  bracers fitted to the forearm (3.8 mm over the sleeve) with stitched edges and lace;
  gloves that hug the hand with a thenar pad the thumb grows from; fingers with joints,
  creases, nails and small gaps. Trousers blouse a little over the boots and tuck into them;
  rounded, low quilted knee patches. Boots: a heel block, instep seam, welt stitching round
  the sole, a turned-down top with a rolled fold, and two diagonal cloth strips crossing at
  the ankle.
- **Shading.** Leather, cloth, hair and the cloak get a bounce-and-sky-rim lift so shaded
  panels stay umber and charcoal instead of crushing to black. Dust uses a soft low-frequency
  mask. The own shadow map is read with a 12-tap Poisson disc rotated per pixel and a
  slope-scaled bias (no texel stair-steps); hair cards and the frayed hems cast their
  cut-outs.
- **Cloak.** One simulated surface from the neckline to mid-calf: the first 4 rows are the
  yoke over the shoulders, pinned to skinned anchors (so yoke and cloak share normals,
  colour and shading, with no seam), the rest hangs free. The render adds fold relief: the
  cloth is cut 1.55 times its pin line at the yoke and 1.22 times at the hem, and every
  rendered vertex lifts along its normal by the fold depth that width needs
  ((wavelength / pi) * sqrt(gather - 1), capped at 13 mm), driven per segment by the cloth's
  compression, so legs and turns deepen the flutes and wind flattens them. Each fold has its
  own depth. The rendered cloth is 2.5 mm thick. Translucency is a warm lift of about a
  fifth of the direct light, tinted by the cloth, with the body behind it as a soft core
  (14-texel disc filter, deep bias, 35 percent floor); it was pi times too bright before
  (missing 1/pi). Teal stitches and the left-shoulder bone toggle stay on the yoke.
- **Sash.** Narrow band with a soft folded knot and a short second loop at the left hip;
  the tail is 5 x 12 cloth (0.64 m, to mid-shin) with soft cross bending, lengthwise creases
  and a square frayed end, hanging down the outside of the left thigh in front of the cloak.
- **Horn.** Smooth polished bone with growth bands and an aged tip, strong taper, carved
  bone mouthpiece, two brass bands. It lies across the upper back as a crescent: mouthpiece
  at the back of the right shoulder, well clear of the collar, bell low on the left. The
  strap is a flat plaited leather band over both shoulder points and in a sling across the
  chest (no round, ribbed tube near the neck).
- **Cowl.** Dusty teal-grey (not sand-beige). The storm hood follows the skull with a soft
  peak, folds into the neck and tucks inside the yoke; the face wrap follows the nose and
  jaw with diagonal creases. `wearState(mode, storm, preview)` unchanged.

## Cloth (cloth.js)

- Grids (`CLOTH_BUDGET`): Low 13 x 10, Medium 15 x 11, High 19 x 14, Ultra 23 x 16, each
  with 4 pinned yoke rows (`pinRows`). At least 3 strands per side panel and in the back
  panel at every preset (tested).
- Drag grows faster than linearly with air speed (`dragPow` 2.2, `dragRef` 5 m/s), so a walk
  (4.25 m/s on sand) sways the back about 11 degrees and a sprint (7.65 m/s) streams it about
  43 (tested at the real speeds). Lift is capped at 70 degrees (`hang` 0.34). Flutter is
  weighted toward the hem and the free edges (`flutterEdge`).
- Separation by design (`SEPARATION`): the cloak's free particles stay behind the frontal
  plane through the body axis (bearing at least 92 degrees), the sash tail in front of it
  (bearing at most 84 degrees). Both regions are convex, so no sash segment can cross a
  cloak triangle; the tests check segment against triangle through straight runs, a
  sustained circle, a tight walking circle, an S-curve and a run, hard stop and reversal.
- Turns: pins sweep round the body axis across the substeps (`env.spin`) instead of cutting
  the chord. Only a scripted yaw jump eases the cloth back to rest, over 0.18 s; it is told
  apart by rate (over 45 rad/s and 0.7 rad in a frame: player turns ease at most 12 pi rad/s
  at any frame rate), so a fast turn at 30 fps no longer snaps it (`turnResponse`, tested).
  Resyncs after skipped frames still snap (nobody saw them).
- Colliders: seat sphere plus two hip spheres over the pouches (the cloak rests on the
  back instead of standing off it), the torso as two capsules side by side, thighs, shins,
  arms, coil. New slots `SPHERE.hipL/hipR`, `CAPSULE.torso2`; the old names are unchanged.
- Past 60 m the cloth steps every other frame with the accumulated time (a distant cloak
  still sways); out of view it is skipped and resynced on return.

## Contract

All earlier exports and the rider's shape are kept (`createRiderMesh` returns `group`,
`object3d`, `sockets`, `plants`, `setPreview`, `update(dt, state | t)`, `stats`, `clothStats`,
`dispose`; `debug.caller.preview`; `resolveState`, `saddleOrigin`, gait helpers; `arcFrame`,
`wearState`). Sockets: `hemRing` is again a fixed ring of 20 sockets on the pelvis at hip
height (index 0 straight ahead, then to the right); the cloak's pin line is the new
`cloakPins` (one socket per cloak column, rebuilt with the preset); `packTop` is the horn's
mouthpiece at the back of the right shoulder. cloth.js adds `turnResponse`, `SASH_PARAMS`,
`SEPARATION`; `rider.cloakAnchor(c, cols, out, r, rows)` takes an optional yoke row.

## Shadows and level of detail

- The ground decal's projected shadow fades with the sun reaching the Caller: a march
  through the heightfield toward the light from hip and head height over the shadow range,
  re-taken after 0.5 m of travel or a light change and eased (no long shadow on sand a
  butte already shades). The bounce lift uses the same visibility.
- On Low and Medium the own shadow map is refreshed every other frame; between passes its
  lookups are translated with the body, so the shadow stays joined to the boots.
- Beyond 25 m the own shadow pass is off (the sun's map takes the Caller) and the eyes,
  lenses, cords and stitches, and the hair cards (the scalp is hair-coloured) are hidden.

## Cost

Measured in headless Chrome on the real GPU. The harness runs at 15 to 19 fps, so the
cloth takes the maximum 4 substeps per frame and the figures overstate a 60 fps frame.

About 113k triangles in 14 draws with everything visible, about 95k beyond 25 m; the own
shadow pass draws the same set minus eyes (and minus brass, lens and cord on Low).
CPU per frame, 120-frame means: Low 2.6 ms, Medium 1.2 ms, High 2.6 ms (pose 0.1 to 0.3,
cloth 0.8 to 1.3, shadow 0.3 to 1.3 of which the own pass 0.2 to 1.0). The headless timers
are noisy and the reviewer's 60 fps measurements (1.1 to 1.8 ms) are the better guide.
`createRiderMesh` builds and bakes AO on the main thread (a few hundred ms) at start-up.
The WP2 budget of 7,500 triangles predates character-direction.md and cannot carry this
level of detail; a budget of about 120k near and a proper reduced mesh for distance and
for the shadow pass are the next steps (see integrator notes).

## Views (`tools/views/caller.json`, generated)

Hero and spec shots in open sand at (420, 220) unless noted: `caller-back-rest` (golden hour,
6 m), `caller-front34`, `caller-back-backlit`, `caller-head-noon`, `caller-head-golden`,
`caller-head-front`, `caller-head-profile` (0.6 m), `caller-hands-belt`, `caller-legs-boots`,
`caller-profile-idle`, `caller-storm`, `caller-storm-head`, `caller-ride`, `caller-horn`,
`caller-horn-back`, straight runs with a world-fixed camera and full stamina
(`caller-run-side` true profile, `caller-run-34`, `caller-run-back`, `caller-walk-side`),
`caller-turn`, `caller-stop`, `caller-game-cam` (default camera, walking), `caller-game-idle`,
`caller-shade` (in a butte's shade at (120, 0)), `caller-slope`, `caller-jump`,
`caller-silhouette-30m`, `caller-silhouette-100m` (long lens, about 60 px tall),
`caller-prints`, `caller-prints-start`.

## For the integrator

- Nothing outside this package needs to change.
- PLAN section 1 and `docs/specs/wp2-caller-world-map.md` sections 1 and 11 still describe
  the old robes; point them at character-direction.md. The WP2 triangle budget (1.3) needs
  revisiting for this design.
- The storm cowl reads `ctx.world.storm`; the weather system must keep writing it.
- Outside this package: the foot-dust effect hides the legs below the knee in some walking
  and turning shots.

## Integration status (integration branch)

- PLAN section 1 and wp2-caller-world-map.md sections 1 and 11 now point at
  character-direction.md; nothing outside this package used `hemRing`.
- Foot dust (fx/particles.js): size 0.85 m (sprint 1.2), alpha 0.22 (sprint 0.28), lower and
  slower rise, emitted at the sand 0.25 m behind the boot; shins stay visible.
- The cascaded sun shadow is read from `swSunShadow`; the far terrain shadow is installed on
  every rider material, measured from the feet.
- Under the lighting package `hemi.groundColor` is already the sand's bounce irradiance, so
  `readLight()` no longer adds the sun a second time to `uCBounce`.
