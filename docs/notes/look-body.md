# Look: the Caller's body (branch `look/body`)

Pass built against `docs/specs/body-realism.md`. The owner's note was the figure and background do not look realistic; this pass is the human from behind and from the side. Costume
unchanged (character-direction.md); all art procedural; no audio.

## What was built

| Spec item | State | Where |
|---|---|---|
| 1 Cloak drape: five tubular folds (`pow(0.5+0.5cos, 0.6)`), depth `0.065 f^1.25` following low-passed compression (0.12 s), secondary fold below f 0.5, swags between the shoulders, `aFold` valley attribute, doubled hem and free edges (6.5 mm), band-limited `hemJitter` | done | `body/drape.js`, `cloth.js` |
| 1 Hem: analytic antialiased edge with two tears, thread fringe only when a thread is over ~1.5 px; dust tide line instead of the airbrushed ramp; narrower worn band; patch stitches faded by `fwidth`; tighter slub fade | done | `body/shading.js` |
| 1 Warp and weft streaks (Medium and up) | done | `body/shading.js` |
| 2 Local wind: mean `0.8 + 4 strength + 12 storm`, two-noise gusts, hashed squalls (0.2/0.3/1.1 s), direction wobble, vertical part; posture reads the same squall 0.15 s later | done | `body/wind.js`, `cloth.js` update |
| 2 Travelling waves in `integrate`, body shelter, tail-wind wrap (`loR`), foot capsules, swept radius, render depenetration, rest rule | NOT done | |
| 3 Sun rim on fibre (K_FUZZ table, shadowed by terrain/cascades, fades in storm), bounce by height and side, fold shading and translucency by `aFold`, dust by world normal, windward sand film in storms (Medium+), leather zones (jerkin / bracers-belt / suede boots) with roughness and clearcoat, colour separation, specular AA (Medium+), wrinkle field at elbows, waist, knees, ankles (Medium+), leather normal map fades to zero beyond 3.5 m | done | `body/shading.js` |
| 4 Caster rule (off sand he casts into the cascades, decal projection off), half-rate own shadow only under 25 ms frames, stronger boot contact core | done | `riderMesh.js updateShadows` |
| 4 Decal parallax, storm-soft decal | NOT done | |
| 5 Contrapposto (pelvis 5.5 cm, roll 0.09, counter-rolls, head tilt), weight shifts every 6 to 11 s (hashed) taken with real steps (a foot moves only while lifted, one at a time, weight moves only when no foot is in the air), free heel light, wind lean (pelvis upwind, spine/chest pitch and roll, gust-followed), storm brace (pelvis down 5 cm, back rounded, head ducked and turned out of a head wind, wider staggered stance), windward forearm across the brow, other hand at the breastbone, both hands at the chest with the wind behind, horn wins, turn lean and head lead | done | `body/posture.js` |
| 5 Slope (uphill/across), exertion breathing, start/stop weight, hood gesture, jump arms | NOT done | |
| 6 Arms driven by the gait phase (`cos(phi+0.4)` lead), forward/back amplitudes jog and sprint, elbows 1.0/1.5 with swing, deeper run bob (7 to 9 cm at a jog), more pelvis yaw and chest counter-yaw, head counter-yaw | done | `body/posture.js` |
| 6 Plant-and-step controller while moving, foot roll about heel/ball, solved pelvis height | NOT done (idle steps only) | |
| 7 Hood: dome over the crown bridging as a cone to a 0.33 m base on the yoke, nape pouch, three nape folds, crown seam | done | `body/forms.js` `HOOD_KEYS`, `hoodRelief` |
| 7 Hood wind motion, yoke shoulder relief | NOT done | |
| 8 Boot shaft: 44 mm ankle, 63 mm calf with the belly back and out, Achilles hollow, ankle bones, three slouch folds (rings redistributed toward the ankle, same count), foot 0.285 x 0.108 m, 60 mm toe box, 22 mm heel block, welt lip | done | `body/forms.js` |
| 8 Sink measurement, sand kick particles | NOT done | |
| 9 Footprints: image locked to the ground under the view ray (no floating plates), born after the boot leaves (0.72 of the plant interval) with a 0.08 s fade-in, one boot-shaped bowl with slumped walls, side-high rim and toe spill ridge, jog and sprint variants in one atlas, 0.30 x 0.50 m quad with a border window (no edges), no sprint stretch, no scuff dither band, shallowing with age | done | `footprints.js` |
| 10 Trouser/sleeve geometry folds | NOT done (shader wrinkles only); hands curl 0.3 rad at rest | |
| 11 Toe bones, cloak over the right shoulder | NOT done | |

Also fixed: the strap gesture (right hand to the left strap) raised the hand beside the head
like a wave because the shoulder twist had the wrong sign for this rig (a positive twist
turns the forearm toward the midline). Now the forearm crosses the chest.

## Files

New: `src/player/body/drape.js`, `wind.js`, `posture.js`, `forms.js`, `shading.js`;
`tests/body-realism.test.js` (21 tests); `tools/views/look-body.json` (23 views).
Edited: `src/player/riderMesh.js` (hooks only), `src/player/cloth.js`, `src/player/footprints.js`.

### Every edit inside `riderMesh.js` (line numbers on `look/body` after the change)

| Lines | Edit |
|---|---|
| 38-41 | four imports (shading, drape, posture, forms) |
| 574, 577 | `riderShader`: `fs = patchBodyShader(...)` before `sh.fragmentShader = fs`; cache key gains `-${bodyTier()}` |
| 1927 | `tuneBodyMaterials(mats, COLORS, qName)` after `createMaterials()` |
| 3002-3003 | `bootR` body calls `bootRadius` (the `BOOT` table is left in place, unused) |
| 3074-3075, 3078-3079 | foot `zH`, `zT`, `width`, `height` from `FOOT` |
| 3113, 3117 | sole path and radius from `SOLE` |
| 3142, 3145 | shaft ring heights from `shaftY` |
| 3445-3446 | hood `keys` = `HOOD_KEYS` |
| 3464 | `rr += hoodRelief(a, vv)` |
| 3862 | `hemJitter` = `hemJitterBand` |
| 3982 | `const posture = createPosture()` after `let shiftV` |
| 4201 | `shiftV = posture.weight(...)` after the old shift line (the old 7 s clock is left in place and overridden) |
| 4305-4308 | strap gesture shoulder values |
| 4342-4343 | `posture.setStance`, `posture.apply` before `addPose(target, layer, groundK)` |
| 4555 | finger curl at rest 0.08 -> 0.3 |
| 4757-4759 | `castSun` adds `!surfaceSand(st)` |
| 4766 | `halfRate` only when `dt < 0.025` |
| 4784 | `uProj` off off sand |
| 4796 | boot contact core 0.5 -> 0.7 |
| 5018 | `setBodyTier(name, mats)` in `applyQuality` |
| 5099 | `updateBodyUniforms(mats.shared, ctx.world, root.position.y)` after `updateEnv()` |

### Every edit inside `cloth.js`

| Lines | Edit |
|---|---|
| 20-21 | imports (drape, wind) |
| 778-785 | `createPieceMesh`: when `folds.drape`, the drape state, a dynamic `aFold` attribute and the edge thickness table |
| 821-836 | `writePiece`: drape pieces use `applyDrape` (the sash keeps `addFolds`); inner layer reads per-vertex thickness |
| 839 | (inner-layer line, per-vertex thickness) |
| 1152-1154 | cloak `dirt` is the free fraction (the shader lays the tide line) |
| 1174 | cloak `folds.drape = { vPin }` |
| 1284-1285 | `localWind = createLocalWind()` |
| 1382-1388 | on foot the cloth wind comes from `localWind` (riding unchanged) |
| 1360 | `localWind` exported on the rig |

`CLOTH_BUDGET`, every export and every `CAPSULE` slot are untouched; `addFolds` is unchanged.

## Quality gating and cost

- Shader tier `#define BODY_TIER` 0..3 from `ctx.quality.preset`, in the program cache key;
  `quality:change` marks the rider materials for recompile (`setBodyTier`).
- All tiers: rim, bounce, fold shading, dust by normal, zones, analytic hem. Medium and up:
  weave streaks, windward film, specular AA, wrinkles.
- Triangles: +0 on every tier (same sweeps, ring counts and grids; shaft rings only moved).
- CPU: the fold field replaces `addFolds` on the cloak (same loops plus a `pow` per render
  vertex: about 2,000 to 3,400 vertices); posture and wind are a few dozen scalar ops. No
  per-frame allocation in the new modules. Not measured with `api.stats` on the target
  machine (the shared GPU made timing captures meaningless): to do.
- Shader warnings seen in captures are not from this pass: `f_rockH` (terrain) and
  `f_ApplyFXAA` (post).

## Captures (`npm run shots -- <view>`)

Best: `body-storm-side`, `body-storm-back`, `body-back-backlit`, `body-hood-back`,
`body-prints-jog`, `body-jog-side`. Checked at noon, golden hour, backlit, night, storm;
Low and Medium (`body-back-5m-low`, `-medium`).

Note: `wx-storm-downwind` (and `body-storm-downwind`, the same setup) no longer frames him
from behind in this build; `body-storm-back` forces the downwind facing with the camera
behind for the comparison.

## Unfinished, and for other owners

- Cloak profile still thin from the side (pin line `CLOAK.aPin` and `SEPARATION.cloakLo`
  unchanged: tests pin them); tail wind does not wrap the cloak; no render depenetration.
- The tether coil pokes through the middle of the cloak's back (pre-existing).
- Hood is static (no wind motion); no shoulder relief on the yoke.
- Gait: no plant-and-step controller while moving or stopping, no foot roll, no slope
  posture; stop and jump unchanged.
- Feet sink not measured; sand kick not built.
- Section 7 items for other owners stand as written in the spec (dust puff cut by the
  ground in `particles.js`, `heightAt` against rendered rock, storm push without velocity,
  cascade detail off sand).
