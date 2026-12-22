# v2-join notes: terrain, props, motion and call/ride in one build

Branch `integration`, based on 720669f. `scale/play` was not merged wholesale: v2/callride already
carries what it needed (the big Waker, the no-timer call).

## Merges

All with `--no-ff`, tests and build after each.

| Merge | Commit | Conflicts | Resolution |
|---|---|---|---|
| v2/terrain | dec7c23 | none | - |
| v2/props | 1cd4185 | none | - |
| v2/motion | cf1d0b2 | none (`cad2412` before it gives the heavy landing-burst test 30 s) | - |
| v2/callride | 0cfbf3d | one, `src/player/riderMesh.js` | Both sides rewrote the same stretch of the pose update. Kept v2/motion's ground layer whole (new `posture.apply` signature, zeroed foot channels, foot state machine) and moved v2/callride's stomp to the overlay point after it: the call poses the body and frees the right foot, blended from where the gait holds that foot now, so the stamp starts from the real stance and the foot goes back to the state machine at the end. |

After the merges: `69e3b99` (play-test and an allocation in the gait loop), `890a4c1` (gait), then
the commits of this join pass.

## Changes made by the join (every hook is marked `// v2-join:`)

| File | Lines | What |
|---|---|---|
| `src/player/riderMesh.js` | 4757 | the stomp poses the body after the gait, foot freed from its present place |
| `src/player/body/gait.js` | 1191, 1213, 1260 | shortest swing; landing refined and swing ground sampled on Low |
| `src/world/sandMaterial.js` | 342, 967 | striped rock only near bare rock; drift on far slabs |
| `src/world/rockMaterial.js` | 705-740 (helpers), 911-950 | apron stones |
| `src/world/props/groundCover.js` | 127, 187, 479 | shrub drift mesh, leaf sprays, true ground height |
| `src/world/sky/skyLayers.js` | 123, 147 | cumulus billows and shade |
| `src/worm/wormFx.js` | 30 (`groundSandAt`), 757, 846, 1301, 1420 | region sand colour for dust, trail and skirt |
| `src/game/ride.js` | 27 (`CALL_PLANT_TIME`), 202 | call out of a sprint; when E may dismount |
| `src/world/scatter.js` | 2719-2724, 2989 (`nearPaved`), 3502, 3527 | camp floor whole before Begin, near ring first on arrival |
| `src/ui/menus.js` | 880 | Begin waits for that floor |
| `src/world/heightfield.js` | `undulation()`, `HB` | same heights, less work |

Why each was needed:

- **Gait** (review finding of v2/motion, "swing foot under the sand, then a jump"). A clock swing
  lasts at least 0.15 s (starting up a slope snapped the ankle 20 to 26 cm in one frame), and Low
  refines its landing at w 0.6 and samples the swing ground six times instead of twice.
  Probe, up a 0.53 face: High sprint ankle step 0.178 -> 0.142 m, Low 0.256 -> 0.139 m. On Low the
  swing sole is still up to 6 cm under a rise for 2 frames.
- **Steep sand drawn as striped rock.** v2/props' strata rule keys on slope; v2/terrain's star dunes
  are now steep sand. `swRockSteep` fades out where the rock lies deeper than 0.6 m.
- **Striped slab beyond the pavement** (review finding of v2/props, owner v2/terrain). Gentle rock
  past 90 to 220 m now gathers drift patches like the paved ground near it.
- **Apron pattern.** The merged talus shader read as giraffe hide at 6 m: its cellular noise makes
  equal tiles with dark seams. Replaced by angular stones of three sizes (1.35, 0.47, 0.17 m cells)
  half sunk in fines, computed (no extra texture reads); cache key `sandwake-rock-8`.
- **Waker dust and trail** were cream on the red sand of Emberfall. They take the region's sand
  colour, sampled at the head four times a second (no allocation), each trail section keeps its own.
- **Shrub drifts** showed as near-white boards floating off the slope: now one instanced mesh with
  the region's colour lying on the ground (400 m range, no shadow pass); leaf blobs are sprays of
  small leaves for the same triangles; shrubs stand on the ground itself, not the 8 m grid.
- **Call out of a sprint** was dropped without a word: a call was cancelled above 1.5 m/s after 0.35 s,
  but v2/motion brakes a sprint in 0.51 s. The limit is now 0.75 s (test: a sprint, then F held).
- **Stray E after a mount** threw the Caller off: dismounting was armed at once when the Waker landed
  the mount at 12 m/s or more. It is armed 2 s after the mount, always (test added).
- **Half-paved camp.** Begin could open with pavement on one side of a tile line and the props floating
  over the other. The title now builds the First Camp floor first and Begin waits for it (at most the
  10 s it could already wait); an arrival builds the near ring in 70 ms slices for up to 0.9 s.
- **`sampleTerrain`**: two needless noise reads and one `pow` removed; bit-identical over 300 000
  random points.
- **Tests**: 30 s limit, and the shelter cloth bound (400 ms, unchanged) is read as CPU time. Both
  failed only when other programs held every core.

## Play-test

`npm run playtest` at d4ff481: 29/29, 0 page errors (Low, other headless browsers on the same GPU). The
run just before it, same game code, had 24/29: two faults of the tool itself (F let go too close to
the second stomp; the way round the Waker's head) and three steps that need the beacon the second one
missed. Both are fixed in the tool.

| # | Step | Result | s | Detail |
|---|---|---|---|---|
| 01 | title | pass | 15.9 | title visible, Begin enabled, no Continue on a fresh profile |
| 02 | begin | pass | 8.9 | HUD up, "Beacons 0 / 7", pointer locked, audio running, camp paved (47608 tris) within 1.5 s |
| 03 | tutorial-prompt | pass | 2.8 | prompt "Move the mouse — look around" (tut:look) |
| 04 | look | pass | 2.3 | camera yaw turned 0.48 rad for 220 px |
| 05 | call-on-rock | pass | 4.0 | on rock: ring and "Stomping" while held, 3 dry stomps, toast "Rock carries nothing. Stomp on open sand." |
| 06 | walk | pass | 5.1 | moved 10.3 m at 5.0 m/s, ground gap <= 0.00 m, camera within 6.1 m |
| 07 | sprint-jump | pass | 4.5 | sprint 8.8 m/s vs walk 5.0 m/s (game velocity), stamina 62, jump 0.75 m |
| 08 | call-cancel | pass | 32.0 | one stomp, cancelled, walking again within 0.5 s, no Waker |
| 09 | call-arrive | pass | 46.4 | walked 180 m to sand; 3 stomps 0.61 s apart, drift 0.00 m with W held; spawned 1261 m away (eta 40.0 s), arrived at 98 m |
| 10 | hook-mount | pass | 61.5 | missed the pass, caught the circling saddle after 54 s (closest 69.5 m); stray E taps ignored; toast "Ride to the diamond on the compass: a sleeping beacon."; cloak top 1.53 m above the feet during the haul; captures at mount t 0.22, 1.10, 2.02 s |
| 11 | ride-cruise-steer | pass | 19.0 | cruise 31.8 m/s, 223 m covered, KeyA first; A 0.66 (KeyA peak 0.31 rad/s) / D -0.40 rad, rider within 0.00 m of the seat |
| 12 | reins | pass | 9.2 | low, 323 frames: stretch at most 1.0090, lowest clearance 0.114 m; left pull slack L 0.004 / R 0.040; right pull R 0.004 / L 0.039 |
| 13 | ride-surge | pass | 4.7 | surge peak 58.9 m/s, vigor 56 |
| 14 | ride-avoid-rock | pass | 65.5 | aimed at rock 1300 m away and held course for 8 s at under 148 m; closest head-to-rock 89.5 m, no collision |
| 15 | ride-map-pause | pass | 4.1 | chart froze the ride (Waker moved 0.00 m, clock still) and closed to riding; pause and Resume back to riding |
| 16 | ride-to-spire | pass | 115.2 | rode 3919 m toward salt-bell in 99 s; saddle 272 m from the spire |
| 17 | dismount | pass | 12.9 | standing 26.2 m from the saddle, on salt |
| 18 | wake-beacon | pass | 159.8 | walked 332 m from the dismount and woke salt-bell: tally 1/7, light 1, minimap lit glyph |
| 19 | call-after-tutorial | pass | 27.0 | plinth: "Rock carries nothing. Stomp on open sand."; 15 m from rock (no sand by salt-bell: teleported to rib-lantern): "Too close to rock. Stomp on open sand, well away from it."; open sand: "The sand answers. Wait for it."; ring shown each time |
| 20 | ride-reload | pass | 157.9 | reloaded mid-ride; continued on foot 0.0 m from the saddle spot |
| 21 | map | pass | 5.2 | chart opened with W held and closed with M; sheet fully in view, marker on screen, camp bearing within 0.0 deg; 7.9% revealed |
| 22 | pause-map-button | pass | 6.0 | pause → Map opened the chart; M closed it to play |
| 23 | pause-settings | pass | 5.9 | paused with Esc; Invert Y on, master 0.70 (saved); resumed with lock |
| 24 | reload-continue | pass | 31.1 | Continue restored position (0.00 m), time 0.621, beacon salt-bell, settings |
| 25 | storm | pass | 32.1 | storm rose to 0.96 and cleared |
| 26 | day-night | pass | 8.2 | sun height -0.93..0.93 through 0..1 |
| 27 | all-beacons-finale | pass | 67.9 | woke 6 more (teleport for travel, prompt read from the screen at each: low-hum, quiet-tooth, rib-lantern, ash-choir, narrow-voice, ember-reed); game:complete fired; still playable |
| 28 | audio | pass | 2.1 | context running; master 0.39, music 0.49, effects 0.81; "Use my own music…" enabled |
| 29 | no-debug | pass | 80.5 | no debug API; Begin, walk, pause/Resume (real pointer lock), pause → Map, M close; no errors |

The tool changed: its timeouts, holds and settles run on a "player clock" that slows with the game
under 20 fps (the loop clamps dt to 0.05 s), so it measures the game rather than the load of the
machine; `walkTo` goes round a parked Waker (420 m of body) the way a player does; the rock for
`ride-avoid-rock` may be up to 3 km away.

## Frame time

PERF

## Review findings carried into the join

| Track | Finding | State after the join |
|---|---|---|
| motion | swing foot under the sand up a rise, then a 20 to 30 cm jump | fixed; Low keeps up to 6 cm for 2 frames |
| motion | sprint down a steep dune, boot at waist height beside the cloak | fixed by the track, checked from behind |
| call/ride | stomp wind-up with both arms straight out, open hands | fixed by the track, checked at the peak from behind and the side: fists folded at the chest, knee up |
| call/ride | tall brown pole at the start of the mount | fixed by the track; measured on a real E-key mount in every play-test (cloak top 1.48 m above the feet) |
| terrain | featureless sand at the feet, no grain on lit slip faces | fixed: ripples and grain read to the feet at noon and golden hour |
| terrain | soft tan carpet at noon | partly: colour in spec, ridges kink; far dunes are still soft at noon |
| terrain | empty sky, Medium blob and ruled streak, small white sun | fixed; the join also redrew the cumulus, which were smooth lenses each with a navy twin |
| terrain | half the spec not built, loosened tests | open, list below |
| props | formation foot floats, melted lower tier, bare cone | foot and apron fixed, stones on the apron redrawn; the lower tier keeps a rounded plan |
| props | black triangles and floating slabs on canyon walls | hidden inside the wraps; not seen in any joined view |
| props | camp rock at noon a smooth orange clay with a tan ribbon | partly: plates, stains and dark cracks; still soft between the cracks |
| props | Low floor smeared | partly: tone at stride scale; Low's 0.75 render scale keeps it soft |
| props | striped slab and red patches on the pans | fixed (sand rules above) |

## What remains wrong

- **Not built from the terrain spec**: D2 on the two largest transverse layers, D3 (crescent dunes),
  D4 (star dune arms; the cone stays), M4 (mesh edges on the brink), M5, S3 sheen, S6, A3 to A5 (pool
  haze, tuning, mirage). The probe thresholds loosened by v2/terrain are not restored: erg footprint
  35 m (spec 45 to 52), flat runs 18% (spec 12%), test 7 at 1.35.
- **Not built from the props spec**: crack parallax, the third joint set, baked grain colour, D1; P1
  (palms) only started.
- **Cloak from behind** still hides most of the arm swing (motion spec 14: narrower yoke and parted
  side panels need their own cloth pass).
- **Camp rock** is soft between the cracks at noon; far mesas keep a pale skirt band; pale lower tiers
  keep a rounded plan.
- **Apron stones** are drawn, not modelled: at 2 m they are flat and a little blurred.
- **Dismount** can leave the 420 m Waker lying between the Caller and the spire (v2/play owns the
  choice of side). A player has to walk round it.
- **Terrain tiles** cost about a third more to build than before (`sampleTerrain` +41% in Node, over the
  track's +35% budget; a 64-cell tile 47 -> 62 to 78 ms of CPU, measured under load). They are built in workers, so
  frames do not wait, but on a starved machine bare gaps can show for longer after a jump.
- **Low** logs three shader compiler warnings (X3595 twice, X4000 once), as the base did.
