# v2-motion notes: the Caller walks and runs like a person

Track `v2/motion`, base `720669f`. Spec: `docs/specs/v2-motion.md`.

## What was built

- `src/player/body/gait.js` (new, pure, no three.js, allocation-free): the speed tables of
  section 4 (`GAIT`, `gaitParams`), terrain factors of section 10 (`terrainParams`), the foot
  roll (`rollAnkle`, heel rocker then ball pivot), the stance pitch, the swing path
  (Catmull-Rom heights through K1..K3, forward ease with the reach-past "paw", pitch keys,
  sideways bow), the closed form (`footPose`), the pelvis curve (`pelvisCurve`), pelvis yaw
  amplitude, the arm table (`armPose`), the ground-speed tracker (borrowed from
  `save/look/body`, extended with `ds` and the travel direction, tested), the lean spring
  (9 rad/s, damping 0.6) and the foot state machine (`createFeet`, `updateFeet`,
  `resetFeet`). A planted foot is locked at its heel contact point in world space; the only
  way off the ground is a swing; the only horizontal motion of a lock is the sand push-off
  slip. Lift happens on the clock (duty factor), or early on reach, distance behind, distance
  aside or twist. Starts set the clock so the rear foot swings first; stops land the swing
  foot at the idle place ahead of the predicted stop point; idle steps (posture.js wanted
  places, turning on the spot, a foot more than 12 cm off) are timed 0.32 s swings.
  Air: feet follow the closed form with the body and lock where they land.
- `src/player/riderMesh.js` (pose and gait code only): the ground layer is rebuilt on the
  model: measured ground travel drives the clock (the storm push now steps instead of
  sliding), pelvis vault/bounce, roll and side shift from the stance, lean from speed +
  acceleration + slope through the spring, counter-rotation, chest nod at landings, head held
  steady against the chain (yaw and roll), bank and head lead in turns, arms from the gait
  clock, plumb trunk across slopes, idle neutral stance, breathing with exertion (rate and
  shoulder rise grow after sprinting). Feet come from the state machine (rig targets from the
  world locks) blended with the air, ride and mount channels; the pelvis is clamped after
  smoothing so no planted leg is asked past `LEG.max` (logged once under
  `ctx.debug.motionClamp` if it bites more than 3 frames). Per-channel smoothing 14/s at rest,
  45/s moving. Knee pole a little wider in swing. Foot yaw from the lock (toe-out 0.12 walk,
  0.07 run). Ground for the feet includes rock pavement and talus (`scatter.groundAt`,
  read-only), clamped to 0.45 m from the root (ledges, wading). Shin cloth capsule ends at the
  heel. Fingers curl 0.3 walk to 0.55 sprint. Compatibility exports kept (`stepLength` is the
  table, `stanceShape` gives `(Lf+Lb)/2` and the duty factor, `phaseLock` kept but unused).
- Hooks for v2-callride (section 15), in riderMesh's own API:
  `rider.setOverlay(fn | null)` with `fn(target, CH, dt, info)`; `info.freeFoot = -1 | 1`
  releases that foot and drives it from its channels (rig offsets from the root: x, y above
  ankle height, z forward negative, toe pitch); back to 0 locks it where it is and reports a
  plant with `plants.stomp = true`. `rider.channels` exposes `CH`.
  `rider.setHandTargets(left | null, right | null)` (world points, wrist) solved by a two-bone
  arm IK, eased in/out over 0.25 s. `rider.gait` exposes the feet, params, lean, exertion.
- `src/player/player.js` (movement feel only): `approachVelocity` (ground 10 m/s^2 speeding up,
  14 braking or reversing; air and slide unchanged) and `approachYaw` (eased, limited to
  10 rad/s standing down to 5 at a sprint; facing follows the velocity above 1.2 m/s, else
  the wish). `player:step { surface, sprint, side, x, z, speed }` is emitted per foot strike
  (from `rider.plants.count`); the distance counter is gone. Top speeds, sand/water factors,
  uphill slow-down, stamina, jump, gravity, slide unchanged.
- `src/player/body/posture.js`: lost the gait block, the arm swing and the turn roll (now in
  the gait); keeps weight shift, idle wanted places, wind lean, storm brace.

Files touched: `src/player/body/gait.js` (new), `src/player/riderMesh.js`,
`src/player/body/posture.js`, `src/player/player.js`, `tests/v2-motion.test.js` (new),
`tests/caller-gait.test.js`, `tests/body-realism.test.js`, this file.
**No hooks in any other track's file.**

## Numbers changed from the spec, and why

- Idle pelvis `-0.008` instead of `-0.02`: with -0.02 the standing knees measured 31 and 23
  degrees (probe) and read as a squat in `v2m-idle-side`; -0.008 gives about 22.
- `aLong` low-pass 8/s instead of 5/s: the trunk was only 0.01 rad forward 0.25 s into a
  start; the start needs the lean before the first strike.
- Arms read `min(vg, v + 0.4)` instead of `vg`: in `v2m-stop-side` the forearms stayed out in
  front for 0.6 s after stopping because `vg` lags.
- Head yaw counter: 0.9 of the actual chest chain yaw (`pelYaw + spYaw - 0.5 pelYaw + chYaw`,
  as the bones compose it) instead of `0.7 * (chYaw + spYaw + pelYaw)`; the spec's sum does not
  match how `applyPose` composes the spine.
- Pelvis yaw uses `-cos(2 pi (Phi - 0.02))` (right hip furthest forward at right strike, as
  the text asks); the `sin` in the table would peak a quarter cycle early.
- Sprint pitch etc. as the spec. `Lc` is the heel's travel; the spec's
  `sp = (Lf + 0.075 - zHeel)/Lc` is written `(Lf - 0.075 - heel)/Lc` so the ankle (not the
  heel) is at `Lf` at the strike.
- Swing floor: the sole is kept above the higher of the two grounds until w 0.6, faded out by
  0.85 (applying it to the end would stop a downhill landing).

## Measurements

Live game, medium quality, sand at (420, 220), 5 s per gait, actual ankle bone each frame
(`measure.mjs` probe, headless, 9 to 17 fps under load):

| gait | speed | stances | heel-contact drift (planted) | IK error (bone vs commanded) | lock motion |
|---|---|---|---|---|---|
| jog (W) | 4.25 | 5 | 0.10 mm | < 1e-12 m | 50 mm (sand push-off slip, last 30 % of stance) |
| sprint | 7.65 | 14 | 0.77 mm | < 1e-12 m | 46 mm (slip) |
| walk (stick 33 %) | 1.40 | 8 | 0.90 mm | < 1e-12 m | 29 mm (slip) |

The heel contact point stays within 1 mm through the stance at all three gaits (limit 2 cm).
The only horizontal motion is the specified sand slip (3 to 6 cm); on rock the lock does not
move (unit test, exactly 0 at 30, 60, 144 Hz, jittered dt, S-curve, stop, reversal).

Unit tests (`tests/v2-motion.test.js`, 21): tables, contact/flight times, reach with the
pelvis curve (worst over-reach well under 3 cm before the clamp), flight at a run and double
support at a walk (closed form and live feet), pelvis peak-to-peak within 15 %, arms, the
45/s smoother keeps > 92 % at 4.5 steps/s, no slide, strike spacing equal to the step length
within 4 %, sides alternate, sand slip <= 6 cm, tilted plane, long frames, determinism,
terrain factors, ground speed, lean spring overshoot, player kinematics (stand to 4.25 m/s
in 0.425 s, sprint stop in 0.55 s over 2.09 m, jog stop 0.30 s over 0.65 m, turn-rate limits).

`npm test`: 570 passed (with `--testTimeout=60000`; under the load of four tracks a few
unrelated heavy tests, e.g. `worm-visual-fx` "landing burst", `rocks-landmarks` LODs, time out
at the 5 s default; they pass alone and failed the same way at the base commit).
`npm run build`: passes.

## Captures (shots/, git-ignored) looked at

`v2m-jog-side-0..7`, `v2m-sprint-side-0..7`, `v2m-walk-side-0..7`, `v2m-jog-back-0..5`,
`v2m-sprint-back-0..5`, `v2m-walk-back-0..3`, `v2m-start-side-0..7`, `v2m-stop-side-0..7`,
`v2m-turn-34-0..7`, `v2m-idle-side-0..3`, `v2m-idle-back-0..3`, `v2m-up-side-0..5`,
`caller-prints`, `body-prints-jog`, `caller-ride`, `caller-horn`, `caller-slope`,
`caller-game-cam`. Seen: real stride lengths, heel strike and toe-off, a flight phase at jog
and sprint, the rear heel kicked under the seat and the knee driven forward at a sprint, double
support and a straight stance leg at a walk, arms opposite the legs with the hand behind the
hip, soles toward the camera from behind, shorter steps and more lean up a dune, braced
braking steps and a closing step at a stop. Ride and horn poses unchanged.

## Performance

Before (base 720669f + spec only), `npm run perf -- --presets low --scenes dunes --repeat 3`:
low dunes fps 48, med 31.8 ms, best 20.9 ms (another headless browser on the GPU).
`--cpu --presets low,high`: low player 2.16 ms mean / 2.10 median; high player 5.97 / 4.10.
After (commit 3b4a77f), same commands, same busy machine:

| run | before | after |
|---|---|---|
| low dunes, `--repeat 3` | fps 48, med 31.8 ms, best 20.9 ms | fps 61, med 20.7 ms, best 16.3 ms |
| `--cpu` low, player system mean / median | 2.16 / 2.10 ms | 3.89 / 2.60 ms (post 6.9 -> 14.6 ms median in the same run: heavy contention) |
| `--cpu` high, player system mean / median | 5.97 / 4.10 ms | 4.16 / 3.60 ms |

Direct `rider.stats.pose` on Low (median of frames, base 720669f exported to a scratch folder
vs this branch, two alternating runs each): idle 0.8 / 0.4 ms base vs 0.5 / 0.7 ms branch,
running 0.3 / 0.2 ms base vs 0.3 / 0.4 ms branch. `performance.now` here resolves 0.1 ms
and other tracks were rendering at the same time, so the spec's 0.03 ms budget cannot be
confirmed or refuted with these numbers; the frame time on Low did not get worse. Height
queries per frame went down (the feet sample the ground once per strike and once at w 0.6
instead of twice a frame). No per-frame allocation was added (scratch objects and the two
ground/normal callbacks are created once).

## Play-test

`npm run playtest` (commit 3b4a77f): 25 of 27 steps passed, 0 page errors.
06 walk: "moved 8.2 m at 5.0 m/s, ground gap <= 0.00 m, camera within 6.1 m" PASS.
07 sprint-jump: "sprint 8.5 m/s vs walk 5.0 m/s, stamina 68, jump 0.68 m" PASS.
15 dismount and 16 wake-beacon (walking 243 m) PASS; ride steps unchanged and PASS.
FAIL 25 all-beacons-finale: "timed out after 20 s waiting for terrain tiles and far-shadow
bakes"; FAIL 27 no-debug: page.waitForSelector timeout. Both are load timeouts on a machine
running four tracks' browsers (an earlier run had the GPU process crash at step 24); neither
touches the gait.


## Review round 1 (after 8ebe920)

The reviewer drove the player at a fixed time step with a bone probe. That probe is now in
the repository: `tools/motion-probe.mjs` (fixed-step runs in one page load, bone rows every
step, optional contact sheets, optional `flat` ground for clean numbers) and
`tools/motion-probe-report.mjs` (pelvis range and jumps, frames with no foot down, swing
heights, knee and thigh angles, arm timing, strikes with the ankle ahead of the hip). The
`measure.mjs` numbers in the section above came from a probe that was never committed;
treat them as superseded by the table below. Spec: section 21 lists every change.

| finding | what was wrong (cause) | fix | result (probe, 60 Hz unless said) |
|---|---|---|---|
| blocker: reversal | travel direction lerped through zero then normalised: an opposite direction stayed on the old side (for ever on an exact axis) | rotate toward the new travel by atan2(cross, dot), snap when more than 90 degrees off; a jump of the travel frame re-bases the swings and restarts the clock as a start | W then S at camera yaw 0 and 1: every strike after the turn 0.17 to 0.27 m ahead of the hip, pelvis never under 0.895 (standing 0.956); recovers at once on the exact axis |
| major: stops float | the clock runs on distance and `vg < 0.9` (lagging) decided "stopping" | `player.js` hands the rider its target velocity; with the wish nothing or reversed the swing in the air becomes a timed braking step (0.05 to 0.18 s), stance feet step only while the other holds; gait activity reads the body's own speed | sprint stop: a foot down in every frame from the release, braking steps heel first, standing by 0.55 s; jog stop: lands 0.15 s after release, a settle step after; no swing foot held up after the stop |
| major: 30 fps pops | lift tested after the fact; the pelvis curve read on the clock before the feet advanced it; the clamp dropped the pelvis at once | lift tested ahead (clock half a frame, reach a frame); the pelvis curve moved on with the clock (`pelD`); the clamp lifts a late-stance foot instead of dropping more than 2 cm and is rate-limited to 0.6 m/s | 20 s at 30 Hz: jumps over 6 cm 51 -> 0, pelvis min 0.789 -> 0.904, largest second difference 21.4 -> 3.8 cm; 20 Hz: 6 -> 0 jumps, min 0.794 -> 0.905; 60 Hz 12 s: second difference 12.6 -> 2.5 cm; Low: 5.3 -> 2.2 cm |
| major: arms late | arm clock peaked just after the opposite strike (right only at a walk) | phase advance `r (0.61 - beta)` cycles for arms and chest yaw | right wrist vs left thigh, lag 0: jog -0.27 -> +0.95, sprint -0.46 -> +0.93; walk unchanged (+0.84) |
| major: walk high-step | walk base -0.018 plus -0.01 on sand left both knees bent; on a slope the probe also read the slope (the reviewer's 0.29 m rise was measured with the root dropping 0.3 m/s); a sand toe-off popped up 6 cm (the sink was added back to the swing start) | walk base -0.014 (full reach at mid-stance, the clamp holds the knee at about 12 degrees), no sand base, no spline overshoot, swing starts at the sunk height | flat sand, 1.4 m/s: stance knee min 13 / 14 degrees left / right (was 18 / 34), medians equal (24 / 24); swing ankle 0.19 above the sunk standing ankle (0.13 above the surface); swing knee max 70 (was 93 to 99) |
| major: steep downhill | K's not reduced; landing ground predicted without the rest of the swing's travel and the swing's ground interpolated by w, so the heel kick rode the higher take-off ground | low swings, shorter push, more stance, kStep 0.8 floor, more lean back; landing ground guessed at lift with the swing's travel and refined; ground under the foot by its progress; the pelvis follows a lower landing over the second half of the swing | grade 0.53 jog: swing ankle at least 0.21 m under the hip, flight 48 -> 36 percent; no boot above the cloak hem from behind |
| minor: uphill cadence | kStep floor 0.6 | floor 0.85, run bounce scaled by it | 0.53 grade: 3.3 steps/s (was 4.7) |
| minor: knee lift | K2 0.30 m under the hip | K2, K3, paw lowered from 2.6 m/s up, run base -0.02 | thigh peak 50 (was 82 to 85) at a jog, 57 (was 98) at a sprint, in the probe (world angle incl. lean) |
| minor: views | real-time stepping, a plant in shot | fixed 1/60 s stepping inside each view (input, camera and player stepped together), sequences at (420, 180), settle 6, HUD cards cleared, downhill sets | `v2m-stop-side-0..7` now show consecutive braking frames to the stand; `v2m-down-steep-back-0..5` captured |
| minor: cloak from behind | spec 14 not done | not done this round | arms still mostly hidden from behind at a jog |
| minor: perf | not measured | measured, base against tip (below) | Low not slower |

Probe runs (flat ground, `tools/motion-probe.mjs`, 60 Hz): walk 1.4 m/s no flight, a
straight leg at mid-stance; jog 4.25 m/s flight 48 percent, strikes 0.237 m ahead of the hip
every step; sprint 7.65 m/s flight 62 percent, thigh 57; jog at 30 Hz flight 58 percent.
Contact sheets looked at (shots/probe, git-ignored): `m-D-walk-side`, `m-D-jog-side`,
`m-D-sprint-side`, `m-D-stop-side`, `m-S-reverse-side`, `m-S-jog-back`,
`m-S-down-back`, `m-S-down-side`. Seen: a heel-strike walk with a straight stance leg; a
run with the arm forward opposite the forward thigh; braking steps with a foot down to the
stand; a reversal that brakes, turns and runs off with the feet under the body; down a dune
face the boot stays under the cloak from behind.

Performance (round 1), base 720669f (git archive in a scratch folder, `--root`) against
the branch tip, same session, one after the other; 3 to 6 other headless browsers (other
tracks) were on the GPU the whole time, so read "best":

| run | base 720669f | tip |
|---|---|---|
| `--presets low --scenes dunes --no-attrib --repeat 3` best / fps | 17.1 ms / 58 | 17.3 ms / 58 |
| `--cpu --presets low`, player system mean / median | 2.05 / 2.00 ms | 1.79 / 1.60 ms |
| `--cpu --presets high`, player system mean / median | 4.26 / 4.10 ms | 3.39 / 3.20 ms |

Added per frame: two `hypot` per swinging foot (the ground under it), a pelvis curve
evaluation twice, one ground sample per swing start (the landing guess). No allocation:
the new state lives in the foot objects and `footRig`; `rider.wish` is created once.

Tests and play-test (round 1): `npm test` 578 of 578 (55 files) in one run; `npm run build`
passes; `npm run playtest` 27 of 27 steps, 0 page errors (06 walk: 10.0 m at 5.0 m/s;
07 sprint-jump: 8.6 m/s, jump 0.75 m; 16 wake-beacon walked 354 m). The two 5 s timeouts
the reviewer saw (`dressing-review`, `worm-visual-fx`) belong to other tracks; one
(`worm-visual-fx` landing burst) timed out once here under load and passed alone and in
the next full run.

Unfinished after round 1:

- The cloak (spec 14): not done; from behind at a jog the arms are mostly hidden.
- After a reversal the first swing from the restart is a full-length clock swing; while it
  is in the air the planted leg is stretched up to 6 cm beyond reach for about 4 frames
  (lifted early at 5 cm of asked drop when the other foot is up).
- Flight at a jog is 48 percent at 60 Hz (contact 0.18 s from the table); a real jog at
  4.25 m/s has longer contact. Not changed this round.
- The probe's `flat` mode turns the scatter ground off, which makes scatter's own builders
  log NaN bounding spheres; the non-flat runs are the ones to check page errors with.

## Unfinished / known (before round 1)

- The cloak (section 14): only the shin capsule change is done. The cloth parameters were not
  tuned; from the side at a jog the cloak still swings as broad panels and at a sprint it
  sometimes trails in a board. The extended cloth test (14.5, braking profile and capsule
  depth) is not written.
- `v2m-turn-34`: braking and the pivot work, but the reversal frame shows a twisted pivot
  pose with the head looking back; prints during the hard brake land close together in a
  line (they read as doubled at a glance). Needs another pass.
- `v2m-start-side`: the first step is short as specified but the trunk lean before the first
  strike is still small (about 0.06 rad at 0.35 s).
- Distance LOD: beyond 25 m feet are flat (no roll); the every-other-frame pose beyond 60 m
  is not done (the pose is cheap).
- Water wading uses the 0.45 m ledge clamp for the feet; not captured.
- Shader warnings seen in probes (`X3595 gradient instruction in a loop`, `f_ApplyFXAA`)
  come from terrain and post-processing shaders, not from files of this track.

## Review round 2 (after 7c2545c)

Spec: section 22 lists every change. Probe: the reviewer's scenario files (up, down, upwalk,
sprint-up, sprint-down, upfoot, risefoot, reversal, stops, flat gaits) re-run on the tip with
`tools/motion-probe.mjs` (60 Hz, High); "old" is the reviewer's run on 7c2545c, same sites.
Swing penetration excludes the lift frame (w < 0.1), where the sunk sand stance is intended.

| finding | cause | fix | result (probe, old -> new) |
|---|---|---|---|
| major: swing foot under the sand up a rise, then a 20 to 30 cm jump | `feetGround` clamped every ground to 0.45 m from the root's: the landing guess ~1.2 m up a 0.53 grade was clamped into the slope; refined at w 0.6 (nearer, unclamped) it jumped; the early floor used the higher of take-off and landing ground and lifted the foot at once | `footGroundClamp` (band widens 0.8 m per metre out); refined guess blended over w 0.6..0.85; swing sole floored on the real ground (every frame High/Medium, w 0.3 and 0.6 on Low) through the foot's plane; the swing foot turns to the landing normal and lands at its resting height on the plane | jog up 0.53: heel/ball under the sand 0.207 -> 0.000 m (toe tip 0.022), swing ankle jump in a frame 0.219 -> 0.070; sprint up the face 0.403 -> 0.003, jump 0.325 -> 0.059; sprint over the gentle rise 0.297 -> 0.001, jump 0.322 -> 0.134 (flat sprint has 0.122: the swing's own pace) |
| major: sprint downhill boot at waist height from behind | the same clamp held the landing ground 0.5 m above the real one, plus a full sprint heel kick | the clamp; K's lowered with run weight; heel kick at most 0.24 m on steep faces | sprint down 0.53: swing ankle above the hip +0.022 -> -0.195 m, knee fold 170 -> 142 degrees (flat sprint 134); jog down -0.160 -> -0.280, fold 145 -> 127; unit test (plane, clamp): sprint fold 120, ankle 0.375 under the hip |
| minor: steep climb is a bound | steps 0.77 m at 2.4 m/s, flight; the pelvis stood on the rear foot, 0.2 m lower on the slope; the rear foot left early out of reach | steps to 0.7 of the table, duty factor 0.55 under 3.5 m/s, stance forward, knees bent 6 cm, heel rise earlier, heel kick down with rise; pelvis measures a rear foot from the slope | jog key up 0.53 (2.41 m/s): flight 27 % -> 0 %, pelvis range 14.2 -> 2.7 cm, step 0.77 -> 0.63 m (4.0 steps/s); 33 % walk up: pelvis 0.692..0.913 -> 0.876..0.903, knee fold 110 -> 102; sprint key up: pelvis range 12.3 -> 4.9 cm, flight 52 -> 27 % |
| minor: cloak hides the arms from behind | spec 14 not done | not done (below) | - |
| minor: down-mod views on flat ground | the site's 6 m gradient did not hold over the run (and the views move along +X) | `v2m-down-mod-*` moved to (399, 180) heading +X; the script throws unless the run drops 0.5 m | captured: the run descends; side view reads as a jog down a face |
| minor: reversal flight and clamp log | a restart on a travel jump began a full clock swing (or re-based one already in the air) | restart step: 0.2 s timed, lands 0.12..0.35 m ahead; planted foot waits for 0.6 s unless 10 cm out of reach | D then A: pelvis min 0.886 -> 0.906; W then S: 0.858 -> 0.906; no frame with both feet up under 3 m/s (unit test at 30 and 60 Hz); no `motionClamp` log in either; strikes 0.22..0.30 m ahead of the hip |
| minor: test run / play-test | other tracks' heavy tests time out under load | none in this track | see below |

New views: `v2m-upfoot-side-0..7` (up the 0.53 face at a jog, consecutive 1/60 s frames from
2.2 s), `v2m-down-steep-sprint-back-0..5` (sprint down the face from behind). Captured and
looked at: `v2m-upfoot-side-0..5`, `v2m-down-steep-sprint-back-0..5`, `v2m-down-mod-side-3`,
`v2m-down-mod-back-2`; probe sheets `m-n2-up-sd`, `m-n2-upwalk-sd`, `m-n2-sprint-down`,
`m-n3-reverse-sd`. Seen: feet on the slope face, forward knee up and the rear leg pushing
from the ball on a climb; from behind down the face the boots stay under the hem; the
reversal brakes, pivots and runs off with the feet under him. Flat walk, jog, sprint, stops
and starts are unchanged in the probe (same pelvis range, flight, strikes, step length).

Tests added (`tests/v2-motion.test.js`): up a 0.3 and 0.5 plane at 2.41, 4.25, 7.65 m/s
(sole never more than 3 cm under, swing ankle second difference under 8 cm and frame step
under 10 cm at 60 Hz, sole at 20 Hz), the ground clamp, down 0.53 at 4.25 and 7.65 at 60 and
30 Hz (ankle 0.25 m under the hip, knee fold under 126), climbing 0.5 at 2.41 m/s (no flight,
pelvis range under 9 cm, steps 0.5..0.7 m), the reversal restart (no both-feet-up run over
0.05 s under 3 m/s). The test harness can now give the ground normal and the riderMesh clamp.

Performance (round 2): `npm run perf -- --cpu --presets low,high --scenes dunes`, base
7c2545c (git archive, `--root`) and the tip alternated, 41 to 57 Chrome processes of other
tracks on the machine: player system median, low base 2.5 / 2.2 / 2.0 ms against tip 2.3 /
2.0 ms; high base 4.0 / 2.0 / 3.6 against tip 3.2 / 3.5. `rider.stats.pose` median in the
probes 0.1 to 0.3 ms both before and after. Added per frame on High/Medium: one ground sample
per swinging foot and one normal sample per refined landing; on Low two ground samples per
swing. No allocation (new state lives in the foot objects; one module scratch object).

Unfinished after round 2:

- The cloak (spec 14, round-2 minor 4): not done. Narrowing the yoke and parting the side
  panels with the arm capsules is a cloth-pin and collider change that needs its own pass and
  its own test (14.5); from behind the arms still read mostly through the cloak edge.
- Sprinting down the steep face the swing knee still folds to about 142 degrees in the live
  mesh (134 on the level); the unit model gives 120. The boot stays under the hem.
- On a climb a walk is now short and quick (0.44 m, 2.6 steps/s at 1.12 m/s); it reads as
  a careful climb in the sheet, but the forward lean of the trunk could be stronger.
- `ctx.debug.motionClamp` still logs once at the very start of a probe on a steep slope
  (vg 0.1, 4 cm, the spawn settling).

Tests and play-test (round 2, tip before this notes commit): `npm test` 582 of 583 in one
run with 57 Chrome processes of other tracks on the machine; the one failure is
`tests/worm-visual-fx.test.js` "landing burst" timing out at 5 s (6.9 s), which passed alone
earlier in this round (with `dressing-review` and `rocks-landmarks`, which timed out in an
earlier full run and also pass alone). Not this track's file; reported to its owner through
these notes. `npm run build` passes. `npm run playtest`: 24 of 27, 0 page errors.
01 to 14, 16 and 19 to 27 pass: 02 begin passes this time ("HUD up, Beacons 0 / 7");
06 walk 9.2 m at 5.0 m/s, ground gap <= 0.00 m; 07 sprint 8.4 m/s, jump 0.67 m; 16 walked
258 m and woke the spire. FAIL 15 dismount ("camera 33.2 m from the Caller", 1.2 s after the
dismount), FAIL 17 horn-after-tutorial (the toast seen was "Graphics adjusted: Low, 75%
resolution": Auto dropped the preset under load), FAIL 18 ride-reload (timed out after 60 s
waiting for the Waker). None of the three touches the gait (camera follow, toast queue, the
Waker's approach); round 1 passed all three on a quieter machine. The base was not re-run
for comparison this round.
