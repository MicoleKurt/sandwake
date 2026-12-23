# v2-play plan: a 30 minute run, dismount to either side, natural movement

Track `v2/play` (worktree `sandwake-worktrees/v2-play`, base `890a4c1`). Planner's document: the
builders append "What was built", measurements and departures below it. Two work packages, done in
this order in the one worktree: **GAMEPLAY** (sections 1, 2) then **MOTION** (section 3).

Ownership (keeps the merge with the integration branch small):

| Package | Files |
|---|---|
| GAMEPLAY | `world/heightfield.js` (BEACON_DEFS and `chooseBeaconSites` only), `world/terrainLook/siteGuards.js`, `world/glassbloom.js` (FIELD_TABLE only), `tests/fixtures/look-terrain-sites.json`, `worm/wormSim.js` (AI, vigor, idle), `game/ride.js`, new `rideRig/dismountSide.js` and `rideRig/dismountPose.js`, `rideRig/rideRigSystem.js` (stow), `player/camera.js` (exit), `core/save.js`, tutorial / menus / README text, `tools/playtest.mjs`, new `tools/route-model.mjs`, `tools/views/v2-play.json` |
| MOTION | `player/player.js`, `player/body/gait.js`, `player/riderMesh.js` (pose and gait only), `player/body/posture.js` if needed, `player/footprints.js` if needed, `tests/v2-motion.test.js`, `tests/caller-*.test.js`, `tests/body-realism.test.js` |
| Shared, one hook each | `riderMesh.js` dismount layer and landing prints (GAMEPLAY adds, marked `// v2-play`) |

Numbers marked "measured" were run by the planner on this branch (pure modules in Node: a scan of
`goodPlinthSite` over distance and bearing, and `createWormSim` on flat ground, 40 seeds). Numbers
marked "assumed" are the player model and must be replaced by the scripted run (1.6).

## 1. GAMEPLAY: a first run of about 30 minutes

### 1.1 Finding: 3.2 km everywhere is not possible inside the regions

The First Camp's region (the erg) has a bias of 1300 m in `regions.js`, so it reaches 3.0 to 3.4 km
out. With the present rule (own region dominant, weight at least 0.85, sand, dry, slope) the
closest legal site on any bearing is (measured):

| id | region | closest legal | why not taken as is |
|---|---|---|---|
| salt-bell | saltglass | 2900 m | would become the nearest site, so the first beacon and the cairn line would move to the salt flats |
| narrow-voice | narrows | 3100 m | at 3500 m and nearer only 19 to 31 percent of the ground around it is open enough for the Waker |
| quiet-tooth | kessamir | 3150 m | as salt-bell: must stay further than the first beacon |
| low-hum | tharn | 3500 m | |
| ember-reed | emberfall | 3400 m | 3400 and 3450 lie in a hollow: a dune 70 m away stands 10 m over the plinth |
| rib-lantern | ribs | 3550 m | |
| ash-choir | ashen | 3600 m | |

Moving the region borders would reshape the whole chart (terrain, map, every guard): not worth it.
So the sites go to **3.5 to 3.8 km (mean 3.62, was 4.31)** and the rest of the time comes out of the
fixed costs, which were the larger part anyway.

### 1.2 New sites

Bearing is `atan2(z, x)` in degrees (x east, z south: 0 = east, 90 = south). Checked with the
game's own functions under the V1 profile the sites are chosen with **and** under V3.

| id | dist m | bearing | x, z | region weight | nearest rock | plinth top over the highest ground at 70 m | was |
|---|---|---|---|---|---|---|---|
| ember-reed | 3500 | 54 | 2057, 2832 | 0.94 | 600+ | 2.0 | 4200 @ 45 |
| narrow-voice | 3800 | 96 | -397, 3779 | 1.00 | 202 | 4.2 | 4200 @ 90 |
| rib-lantern | 3650 | 130 | -2346, 2796 | 1.00 | 600+ | 2.5 | 4200 @ 133 |
| salt-bell | 3550 | 166 | -3445, 859 | 1.00 | 600+ | 6.0 (salt) | 4200 @ 175 |
| quiet-tooth | 3550 | -96 | -371, -3531 | 1.00 | 100 | 4.2 | 4400 @ -112 |
| low-hum | 3600 | -62 | 1690, -3179 | 0.95 | 600+ | 4.2 | 4800 @ -48 |
| ash-choir | 3700 | -21 | 3454, -1326 | 0.89 | 237 | 4.9 | 4200 @ -15 |

All pass `goodPlinthSite`. Smallest gap in angle 34 degrees, smallest distance between two sites
2.09 km. Ember Reed is still the nearest, so the first known beacon, the cairn line from camp and
the opening direction stay. Narrow Voice gains open ground (share of the ring at 110 to 190 m that
is sand and over 60 m from rock: 0.87, was 0.24), which also shortens its walk in. Low Hum leaves the oasis
(2.05 km from it, was 0.49): change the comment and any line that says it stands by the water.

Tour in the order the chart reveals them (nearest known first, unchanged order):

| leg | camp > ember | > narrow | > rib | > salt | > quiet | > low hum | > ash | total |
|---|---|---|---|---|---|---|---|---|
| now, m | 4200 | 3164 | 3121 | 2975 | 5142 | 4871 | 2639 | **26 112** |
| new, m | 3500 | 2630 | 2183 | 2227 | 5359 | 2091 | 2558 | **20 549** (-21 percent) |

Implementation in `heightfield.js`:

1. `BEACON_DEFS` entries get `at: [dist, bearingDeg]`; `chooseBeaconSites` tries `at` first and then
   falls back to the old search (keep it, with `DEFAULT_DIST` starting at 3600, so a changed
   terrain still gives seven sites). Keep the `rng.range` call per site.
2. Add the seven new sites, their three cairns each (`planCairns`, 120 m) and the new cairn line to
   `siteGuards.js`, so the ground there keeps the V1 profile the plinth height is taken from
   (without guards the sand under Rib Lantern differs by 2 to 3 m between V1 and V3). Leave the old
   guards in place: removing them moves ground elsewhere.
3. The ruins, wrecks, skeletons, formations and bloom fields avoid beacons and are searched on
   the terrain, so some will move. Loop: `node tools/v2t-sitediff.mjs`, add guards, repeat until two
   runs agree; then rewrite the fixture with `tools/look-terrain-sites.mjs` and update `FIELD_TABLE`
   if the printed blooms changed. Known already: the bloom field at (-439, 3732) is 63 m from the new Narrow Voice
   and must move (its plinth is rock, so the search rejects it); no other field, ruin, wreck or skeleton is
   within 250 m of a new site (measured on the present layout). Write in this file which landmarks moved.
4. `tests/look-terrain-heightfield.test.js` pins the seven positions: update. `tests/heightfield.test.js`
   allows 1500 to 5000 m: tighten to 3300 to 4000 and add the checks of 1.7.
5. `tools/views/beacons.json` and `look-beacons.json` hold old coordinates (-2880 3057, 3208 -3570 and
   others): shift every view within 400 m of an old site by that site's move, with a one-off script.

### 1.3 Time budget

One model, in `tools/route-model.mjs` (pure), used by the test and by the scripted run:

`total = 1.2 * (start 120 + lessons 60 + finale 40 + rides + 7 * fixed)` seconds, with
`rides = 1.12 * tour / (s * 62 + (1 - s) * 32)`. 1.12 is wandering and detours, 1.2 is a first
player's mistakes, `s` is the share of ride time spent in a surge (all assumed; 1.6 calibrates).

| per beacon, seconds | now | new | source of the change |
|---|---|---|---|
| walk from the spire to ground that carries a call | 16 | 11 | run at 7 m/s with longer stamina |
| look at the chart, choose | 10 | 10 | |
| three stomps | 1.8 | 1.8 | unchanged: it is the signature |
| call to hooks in range (measured median, player moves 12 s after the pass) | 52 | 28 | T1, T2 (32 measured for T1 alone; T2 saves the call on some legs) |
| haul aboard | 2.6 | 2.2 | T3 |
| speed up and slow down | 7 | 5.5 | T4 |
| dismount | 1.4 | 1.25 | T3 |
| walk in, 200 m, on dunes | 39 | 36 | T5 |
| wake (2.5 s hold) and watch it light | 10 | 10 | unchanged: the reward |
| **sum** | **139.8** | **105.8** | |

| whole run, minutes | now | new |
|---|---|---|
| seven fixed blocks | 16.3 | 12.3 |
| rides (tour x 1.12) | 29.2 km at 38 m/s (s 0.20) = 12.8 | 23.0 km at 40.4 m/s (s 0.28) = 9.5 |
| start, lessons, finale | 3.7 | 3.7 |
| subtotal | 32.8 | 25.5 |
| **x 1.2 for a first player** | **39.4** | **30.6** |

A player who knows the way needs about 25 minutes. If the scripted run shows more than 26 minutes
without mistakes, the first reserve is the approach (`V_PASS` 16 to 20 saves 1 s a call only), then
`SPAWN_MAX` 850 to 750 (about 2 s a call); do not raise cruise or surge speed.

### 1.4 Trims

| id | file and name | now | new | note |
|---|---|---|---|---|
| T1 | `wormSim.js` `AI.SPAWN_MIN`, `SPAWN_MAX` | 900, 1400 | 600, 850 | still out of view behind the camera, further than the body is long |
| T1 | `AI.V_FAR` | 32 | 45 | measured: call to pass 34.1 to 15.1 s, call to hooks (player moving 6 s after the pass) 46.9 to 27.6 s |
| T2 | `runAi` `idle` | leaves after 25 s once the Caller is over 140 m away | stays 150 s while the Caller is within 450 m, 25 s beyond | the Waker waits where it was left while the beacon is woken; walking back to it or calling both work. `present` stays true, so F gives the recall pass |
| T3 | `ride.js` `MOUNT_TIME` | 2.6 | 2.2 | cast 0.4 s kept, flight 1.8 s; hook times 0.25 / 0.31 unchanged; the camera reads the constant |
| T3 | `DISMOUNT_TIME` | 1.4 | 1.25 | 0.15 s release, 1.1 s slide |
| T4 | `setRidden` `vSet`; throttle rate | 14; 9 /s | 22; 14 /s | dismount below 12 m/s stays; `DISMOUNT_ARM` 2 s stays, so a stray E still does nothing |
| T4 | vigor drain, regen | 12, 6 /s | 10, 7 /s | surge share of a steady rider 0.33 to 0.41. Breach cost 35 unchanged |
| T5 | `player.js` stamina drain, regen (MOTION edits) | 18, 12 /s | 7, 15 /s | first run 14 s (100 m), then 3.6 s run to 1.7 s jog |

Not trimmed: the wake hold, the arrival roar, the stomps, the finale clock (3 s and 40 s), the storm.
The stomp cooldown (20 s) stays; with T1 it cannot hide a failed call. `spawnApproach`'s far test in
`ride.js` (`SPAWN_MAX + 100`) follows the constant: 950 m.

### 1.5 Old saves

Ids do not change and the format stays version 1. Lit and known sets, fog and tutorial load as
before; a lit beacon is simply lit at its new place. A saved position can now be (a) inside a new spire
or a formation that moved, (b) on a dune where an old plinth stood. (b) needs nothing (`startGame` reads
`heightAt`). For (a) replace `drySpot` with `safeSpot`: the same 8 m spiral, to 80 m, wanting not
water, over 14 m from every spire, `scatter.groundAt` not more than 1.5 m over `heightAt`, and
`normalAt().y > cos 34`. A record with every beacon lit loads as complete, as now.

### 1.6 Measure it

- `tools/route-model.mjs`: `tourOf(sites)` (reveal order from `initialKnown` and `revealAfterLit`),
  `walkTime(d)` from the player's constants, `firstRunSeconds(opts)`.
- `npm run playtest -- --tour`: after the first beacon, play the other six with no teleport using the
  existing `callAndWatch`, `chaseAndMount`, `rideToward`, `walkTo` and `wakeAt`, and print a table of game
  seconds (the recorder's `gameT`, not the wall clock) per beacon: back, call, wait, mount, ride,
  distance, slow and dismount, walk, wake. Not part of the default 27 steps (about 30 wall minutes).
  Put the table here and set the model's constants from it (the assumed 1.12, `s`, 200 m walk).

### 1.7 GAMEPLAY tests (part 1)

`tests/v2-play-route.test.js`:
- each site: right region, weight at least 0.85, 3300 to 4000 m out, sand or salt around the plinth on
  8 points at 35 m, the top at least 1.5 m over every ground point at 70 m, 60 percent of the ring at
  110 to 190 m open; gaps at least 30 degrees and 1.8 km; Ember Reed nearest to camp;
- the tour is 19.5 to 21.5 km and the reveal order visits all seven;
- `firstRunSeconds()` is 27 to 32 minutes; with the old constants passed in, 37 to 45 (guards the model);
- the wait: 20 seeds of `createWormSim` on flat ground, a Caller walking in at 3.5 m/s 12 s after the pass:
  hooks in range at a median under 36 s, none over 60 s.
`tests/worm-sim-sim.test.js`: vigor test to the new rates (50 after 5 s, 85 after 5 s more; lockout
check 2.2 s); the `idle` hold (stays 60 s with the Caller 300 m off, leaves at 600 m).
`tests/ui-save.test.js`: a record with a position on each new spire and on each old site loads, stands
clear of the spire, keeps its lit list.

## 2. GAMEPLAY: dismount to either side

### 2.1 What happens now

`ride.js` picks the side with more rock room; both read 600 m on open sand, the tie goes to its
`right`, which is `up x forward`: that is the Caller's **left** (camera left, the A side; see the
convention note in `wormSim.js`). So he always leaves on the left. There is no dismount pose either: he
keeps the riding stance while he is carried 26 m sideways and 20 m down, then snaps upright.

### 2.2 State and input

- Side convention everywhere: **+1 the Caller's right (D), -1 his left (A)**; world vector
  `callerRight = forward x up`, flattened. This is the rig's own `side`. Delete the old `right` in
  `ride:dismount` and `_dismounted` and use one helper, so the two cannot disagree again.
- `ctx.state.ride.dismount = { side, landing: Vector3, yaw }`, created once, written at the start.
  `ride:dismount` and `ride:hooks:free` carry `{ side }`.
- `rideRig/dismountSide.js` (pure):
  `chooseSide(moveX, camLateral, rightBlocked, leftBlocked)`:
  1. `moveX > 0.3` wants +1, `< -0.3` wants -1;
  2. else the camera's side: sign of `(camera - saddle) . callerRight` when over 0.5 m;
  3. else +1;
  4. if the wanted side is blocked and the other is not, the other; if both are blocked, the one with
     more rock room (today's rule).
- The keys are also steering keys, so the choice is read when E is pressed and once more at the end of the
  release (t = 0.15 s, before he has moved): a player who presses E and then D is not ignored.
- Prompt: `Dismount` becomes `Dismount - hold A or D to choose the side` (play-test matches
  `/dismount/i`; keep the key cap E). A held side that was blocked says `Rock on that side.` once.
  README and the controls list get the same words.

### 2.3 Blocked side

`sideBlocked(q, side)`; samples at `DISMOUNT_OUT` (26 m) and at -4 m and +4 m along the slide line, so a
side is judged by where he passes and where he takes his first steps. Blocked when any of:
- `rockDistance < 4` m at the landing;
- `scatter.groundAt - heightAt > 0.6` m (formation apron or boulder), or a dressing obstacle
  (`obstaclesNear`) or spire within 2.5 m of the landing;
- `surfaceAt` is water;
- `normalAt().y < cos 34` at the landing (a slip face: he would slide);
- the ground at the landing is more than 8 m under or 6 m over the ground at the saddle's foot, or drops
  more than 4 m between the landing and +4 m (a steep drop).
At most 6 height reads per side, once per dismount. No allocation (module scratch).

### 2.4 The slide, mirrored

`rideRig/dismountPose.js`: `dismountPose(layer, CH, k, side)`, pure, written once for the right and mirrored
by swapping L and R channels and the sign of roll, yaw and x channels; `riderMesh.js` blends it over the ride
layer while `ride.phase === 'dismounting'` (hook marked `// v2-play`).

| k (phase t / 1.25) | pose, right side |
|---|---|
| 0 to 0.12 | release: hands open, the weight goes to the right foot, the chest turns 25 degrees right, the head first |
| 0.12 to 0.3 | steps off over the shoulder of the back: right leg down and out, left knee bent, the left hand trails on the hide |
| 0.3 to 0.85 | slides on the flank seated back on the left hip, body turned 60 degrees to the right, left hand and forearm on the hide, right arm out for balance, both boots ahead |
| 0.85 to 1 | legs reach down, toes first, arms forward |

- Path: start at 0.15 s; the Bezier becomes "over the shoulder, then down the flank": control point on the
  callerRight side at 0.75 R out and 0.9 R up, so he never passes through the body (test: distance to the
  body's axis is at least the radius plus 0.2 m for all k). Time curve `k * k` stays.
- The figure turns from `ride.quat` to upright at the landing yaw over k 0.3 to 1 (today it pops).
  Landing yaw: the Waker's heading turned 40 degrees outward to the chosen side.
- Landing: speed 2 m/s out plus 0.3 of the Waker's speed along it, as now, but on the chosen side. Emit
  `player:land { speed: 6 }` (compression, sound and dust already listen) and leave two boot prints: a flag
  in `riderMesh.js` makes the first `resetFeet` after a ride report both feet. A short scrape of dust where
  he slid (existing `particles.emit('dust')`, 6 puffs, Medium and up).
- Lines and hooks: both hooks free at 0.15 s; the one on the landing side flies home first (0.15 to 0.6 s),
  the other over his back (0.22 to 0.7 s), each line arcing on the landing side. `rigStateFor` gets a
  `dismountSide` argument (default +1). Both are at the belt by `STOW_END` 0.7 s; the play-test counts one
  `ride:hooks:free`.

### 2.5 Camera

`camera.setMode('foot')` sets `yaw = ride.head + ride.orbitYaw + PI`. Add `-side * 0.35` rad, so the
camera starts a little behind and outside him with the flank at the edge of the frame, not across it. The
exit blend (1.2 s, 30 m arc) already clears the back when the camera starts on the other side; check in
the captures and start the blend at t = 0.6 of the slide if the landing is hidden. The camera stays
within 9 m of the Caller 1.2 s after landing (play-test).

### 2.6 Save

No new field. `serialize` stores the saddle while riding; the forced save on `ride:dismount` runs while the
mode is still `riding`, which would store a point under the Waker: during `dismounting` store
`ride.dismount.landing` and its yaw instead. A reload in the middle of a slide then stands him at the landing.
Mid-ride save and Continue stay as they are (`ride-reload` step).

### 2.7 GAMEPLAY tests and views (part 2)

`tests/v2-play-dismount.test.js`: `chooseSide` truth table (keys beat the camera, camera beats the
default, blocked goes over, both blocked takes the room); `sideBlocked` for a wall, a slip face, a 12 m drop,
water and open sand; `callerRight` for heading 0 is -x (the sign that was wrong); the path stays outside the
body on both sides and the right path is the mirror of the left (1e-6); `dismountPose(+1)` equals the mirror of
`dismountPose(-1)` for every channel; `serialize` during a slide gives the landing.
Play-test `dismount`: hold D, press E, expect `ride.dismount.side === 1` and the Caller on the right of the
Waker's heading; the later dismounts (`ensureFoot` or `ride-reload`) use A and no key.
Views (`tools/views/v2-play.json`, `rideHold('dismounting', t)`): `vp-dis-right-0..4`, `vp-dis-left-0..4`
(t 0.1, 0.35, 0.7, 1.05, 1.3 with the foot camera), `vp-dis-back-right`, `vp-dis-back-left`, `vp-dis-prints`.
Look for: a mirror pair, no limb in the hide, both hooks home, the landing in frame.

## 3. MOTION: natural movement

Checked against the code at `890a4c1`: no item of `movement-gaps.md` has been fixed since, except that the
uphill step floor went 0.85 to 0.7 and a clock swing now lasts at least 0.15 s. Line numbers below are of
that commit. Do the items in this order, one commit each; run `v2-motion`, `caller-gait`, `caller-motion`,
`body-realism` tests after each. Two gaps items are changed here, with the reason (3.6, 3.10).

### 3.1 Pace set (`player.js`)

| | now | new | on sand (x 0.85) |
|---|---|---|---|
| walk (`C` toggles; analogue below 0.55) | none | `WALK = 1.85` | 1.57 m/s |
| default WASD | `WALK = 5` | `JOG = 4.1` | 3.49 m/s |
| Shift | `SPRINT = 9` | `RUN = 8.2` | 6.97 m/s |

- `C` toggles the walk (the map uses `C` only while it is open; Caps Lock is not used: browsers report its
  key-up unreliably). Shift overrides it while held. A small toast once: `Walking` / `Jogging`.
- Analogue: `move` length `a` picks a pace, not a multiplier: below 0.55, `0.6 .. WALK`; from 0.55,
  `2.7 .. JOG`; so no input holds a speed in the 1.9 to 2.6 band. Direction from the normalised vector.
- `player:step.sprint` and prints keep their 6.5 m/s threshold (6.97 on sand still counts).
- Uphill `1 / (1 + 1.4 rise)` stays: up a 0.53 face the jog becomes 2.0 m/s, now a real walk.
- README, the controls list and the tutorial say `Shift  Run`, `C  Walk`. `docs/specs/mobile.md` drives
  the stick: tell that track the analogue rule.
Test: `v2-play-motion.test.js` speeds for each pace, surface and stick length; play-test walk above 4 m in
1.8 s still holds (about 6 m).

### 3.2 Walk and run latch (gaps 1, high) (`gait.js` `GAIT`, `gaitParams`, `derive`; `riderMesh.js` 4418)

Now one table and `P.r = smooth(1.9, 2.6, vg)`: a flat hybrid from 1.9 to 2.6 m/s. New: two tables and a
latched weight, so at 2.0 m/s both a walk and a run exist and nothing in between is held.

- State in `riderMesh.js`: `running` on above 2.2, off below 1.9; `rW += (running - rW) * damp(10, dt)`;
  `gaitParams(vg, out, rW)` with `P.r = rW`; without the third argument it uses `vg >= 2.05` (tests, preview).
- `gaitParams` reads both tables and mixes them with `rW`. Rig units:

| | walk: v 0 / 0.7 / 1.4 / 1.9 / 2.3 | run: v 1.8 / 2.6 / 3.2 / 4.25 / 5 / 6.5 / 7.65 / 9 |
|---|---|---|
| step | 0.30 0.52 0.74 0.86 0.93 | 0.68 0.95 1.13 1.44 1.62 1.93 2.07 2.13 |
| Lf | 0.12 0.21 0.30 0.31 0.31 | 0.13 0.18 0.20 0.24 0.24 0.23 0.22 0.22 |
| Lb | 0.16 0.33 0.44 0.45 0.45 | 0.27 0.37 0.38 0.38 0.40 0.46 0.46 0.46 |
| adv | 0.145 all | 0.145 0.145 0.145 0.145 0.14 0.12 0.10 0.10 |
| strikePitch | 0.20 0.26 0.30 0.30 0.30 | 0.20 0.20 0.18 0.10 0.06 0.00 -0.05 -0.08 |
| offPitch | -0.60 -0.90 -1.05 -1.05 -1.05 | -0.90 -0.90 -0.92 -0.95 -1.00 -1.08 -1.10 -1.10 |
| K1 | 0.05 0.09 0.17 0.19 0.20 | 0.20 0.22 0.28 0.36 0.40 0.47 0.52 0.56 |
| K2 | 0.03 0.04 0.06 0.07 0.07 | 0.09 0.09 0.10 0.11 0.13 0.17 0.20 0.22 |
| K3 | 0.02 0.03 0.05 0.05 0.05 | 0.05 0.05 0.05 0.06 0.06 0.07 0.08 0.08 |
| paw | 0 0.01 0.02 0.03 0.03 | 0.03 0.04 0.05 0.06 0.07 0.09 0.10 0.11 |
| width | 0.075 0.068 0.062 0.060 0.060 | 0.065 0.065 0.062 0.058 0.055 0.050 0.045 0.045 |
| Ar | 0 | 0.045 0.045 0.044 0.036 0.030 0.0285 0.0275 0.026 |
| lean | 0 0.02 0.035 0.05 0.055 | 0.08 0.095 0.11 0.125 0.14 0.17 0.19 0.22 |

This table already carries run cadence, stride and bounce (gaps 9), the strike pitch and step width
(gaps 13) and the walk's knee lift (gaps 12). `swingPose`'s `P.vg < 1.9` cap becomes `P.r < 0.5`.
Test: ramp 0 to 4 to 0 m/s over 8 s: `r` crosses once each way, up at 2.2 and down at 1.9 (within 0.05), mix
zone under 0.35 s; the pelvis curve's peak to peak is never under 2.5 cm for `vg` over 1.2 outside the mix;
cadence within 4 percent of the sheet at 1.4, 3.5, 7.0 (114, 170, 205 steps a minute, times 1.015).
Probe: `up-jog` (0.53 grade) shows a walk with 3 to 5 cm of bob, not a glide.

### 3.3 Sway and list (gaps 3, high) (`riderMesh.js` 4557 to 4575)

Replace `stSide / stSp / stanceArc` (jumps 0.8 cm and 1.1 degrees at a strike, favours the left) with
`sway = -sin(TAU (Phi - 0.05))` and `list = -sin(TAU (Phi + 0.07))`; signs checked against the present code
(negative is toward the left foot, and drops the right hip in left stance).
`pelRoll = lerp(0.075, 0.03, r) * list * m`;
`pelX` first term `lerp(lerp(0.035, 0.0195, sat((vg - 0.7) / 0.9)), 0.012, r) * sway * m`.
Test: over one cycle at 1.4, 3.5 and 7 m/s, `f(Phi + 0.5) = -f(Phi)` to 1e-6 and no step over 2 mm or 0.2 degrees
per 1/60 s. Export the two curves from `gait.js` so the test reads them.

### 3.4 Starts, stops, gait initiation (gaps 2, high)

- `player.js` `ACCEL`: `up` 10 to 6, `brake` 14 to 8. `gait.js` `BRAKE.decel` 14 to 8 (same number, import one
  from the other). Jog: up in 0.58 s, stop in 0.44 s over 0.76 m. Run: up in 1.16 s, stop in 0.87 s over 3.0 m.
- **Call conflict found:** the call cancels if the Caller still moves over 1.5 m/s at 0.35 s. From a run at
  8 m/s^2 he would be at 4.2 m/s and every running F press would cancel. While planted for a call use a brake
  of 14 (`approachVelocity(..., brake)`), and move the cancel time from 0.35 to 0.45 s (run: 0.40 s to 1.5 m/s).
  Test: F pressed at 6.97 m/s completes three stomps.
- Braking steps: `beginBrake` durations 0.16 / 0.12 to 0.26 / 0.18; swing conversion `lerp(0.18, 0.12, w)` to
  `lerp(0.26, 0.16, w)` with its cap at 0.26; `liftFoot` 0.14 to 0.2. The closing step 0.32 s stays.
- Initiation: new input `I.go` (the wish is over 0.3 m/s). With `F.active` false and `I.go`, hold the feet
  planted for 0.15 s, or until the body has moved 0.10 m, then `startPhase`. During it, and for the first
  0.25 s, eased: `pelX += 0.03 * stanceSide`, `pelZ -= 0.02`, forward pitch 0.05 rad in all. `stanceSide` is
  the foot `startPhase` will keep planted.
- Lean from acceleration: `0.022 * aLong` to `0.4 * atan(aLong / 9.81)`, clamp kept (-0.22 .. 0.42).
Tests: kinematics table above (within 5 percent); no planted foot moves in the hold; the pelvis passes 2 cm toward the
stance foot before the first lift; a foot is down in every frame of a stop from 3.5 and 6.97 at 30 and 60 Hz.
The old figures in `v2-motion.test.js` ("0.43 s", "14 m/s^2") and `docs/specs/v2-motion.md` 9.1 change.

### 3.5 Arms (gaps 4, high) (`gait.js` `ARM`, `armPose`; `riderMesh.js` 4610)

Columns 1.4 / 1.9 / 2.6 / 4.25 / 7.65 / 9.0:

| | now | new |
|---|---|---|
| F | 0.32 0.40 0.45 0.55 0.95 1.00 | 0.28 0.30 0.42 0.52 0.72 0.85 |
| B | 0.28 0.36 0.55 0.75 1.05 1.10 | 0.20 0.22 0.36 0.48 0.68 0.80 |
| E | 0.25 0.35 0.95 1.35 1.45 1.45 | 0.25 0.32 1.40 1.55 1.57 1.57 |
| plus | 0.15 0.18 0.20 0.20 0.25 0.25 | 0.14 0.15 0.30 0.33 0.35 0.35 |
| minus | 0.05 0.08 0.20 0.25 0.45 0.45 | 0.10 0.12 0.30 0.33 0.35 0.35 |

- Between 1.9 and 2.6 pick the column by the latch: `vA = r < 0.5 ? min(vg, 1.9) : max(vg, 2.6)`, mixed by `r`.
- Elbow and wrist read a second phase 0.12 cycle later than the shoulder.
- Shoulders x 1.06 right, x 0.94 left.
- `shLp / shRp / elL / elR` go through a critical spring (half-life 0.1 s, closed form of the reference sheet)
  with `-0.5 * d(chYaw)/dt` added to the shoulder target, so a stop and a turn swing them.
- The spring lags the target by about 0.14 s at a run: lead its input phase by `0.14 * P.cadence / 2` cycles and check
  the present test (arm peak within 0.06 cycle of the opposite thigh).
Tests: elbow 80 to 100 degrees mean at 3.5 and 7 m/s; total shoulder arc 26 to 32 / 44 to 58 / 72 to 90 degrees at 1.4 /
3.5 / 7; the two sides differ by 5 to 15 percent. `body-realism` test 122 ("further back than forward from 2.6") is
now the reverse: rewrite it to a forward bias of 2 to 6 degrees with the wrist still passing behind the hip line.

**Replaced (v3 arms).** The forearms stood out level in front, the elbows never passed the ribs and the hands were
open. Now `armPose` swings about a middle behind the trunk, further back than forward, in one smooth sweep:

| speed | 1.4 | 1.9 | 2.6 | 4.25 | 7.65 | 9.0 |
|---|---|---|---|---|---|---|
| F | 0.20 | 0.28 | 0.24 | 0.32 | 0.56 | 0.60 |
| B | 0.33 | 0.50 | 0.56 | 0.74 | 0.83 | 0.89 |
| E | 0.29 | 0.36 | 1.42 | 1.52 | 1.54 | 1.54 |
| open | 0.18 | 0.27 | 0.34 | 0.42 | 0.46 | 0.46 |

- The elbow lags 0.12 cycle at a walk, 0.085 at a run; the wrist trails the swing. At a run the arm is quick through the
  middle and held a moment at both ends.
- The shoulders sit 8 mm lower and 6 mm back on the move and each slides 12 mm with its arm; the neck is carried 12 mm
  back with the chin in.
- Hands: middle joints and thumbs have their own bones; half closed at a walk, loose fists at a run, tight on the reins
  and in the stomp. The fingers now start inside the glove.
- Limits found: more than B 0.86 at a run pushes the cloak through the horn (`cape-slung`) unless the elbow goes out
  as it goes back (`out` 0.2 - 0.08 q). At a walk `out` under 0.17 puts the hand in the coil and the thigh.
- The bias tests of `v2-motion` and `body-realism` ask for 6 to 16 degrees further back than forward.

### 3.6 Slope and sand (gaps 6 medium-high, 8 medium)

- `terrainParams` uphill: `slopeLean = min(0.14, 0.3 atan(rs))` (was 0.25, 0.6); downhill `max(-0.14, -0.3 atan(a))`
  (was -0.22, 0.45).
- `kStep` uphill: the gaps' `clamp(1 - 0.25 rs r, 0.94, 1)` **up to a rise of 0.25, blending to the present
  `clamp(1 - 0.9 rs, 0.7, 1)` by 0.5**. Changed from the gaps sheet: the present floor was set in review round 2
  because longer steps up a 0.53 face left him in the air.
- Sand sink 0.06 to 0.04 in every place (`player.js` `SAND_SINK`, `gait.js` `resetFeet` and `sinkOf`,
  `riderMesh.js` `runFeet` and the CONV constant): export one `SAND_SINK` from `gait.js` and use it. Toe extra 0.02 to 0.012.
- Sand gait: `kStep *= lerp(1, 0.94, r)`, `K1, K2 x 1.15`, `Lf x 1.05`, `width x 1.1`, arms 1.1 to 1.0;
  slip total `(0.015 + 0.01 r)(1 + 2 max(rise, 0))`; landing `fEnd` varies 4 percent and `xEnd` 1 cm by a hash of
  the step count (deterministic).
Tests: the climb test (rise 0.5) keeps a foot down at the new uphill speed 2.0 m/s; slip at most 3 cm on the flat;
lean at 15 degrees up is 4.5 degrees plus the speed's own; all sink constants equal (read from one export).

### 3.7 Chest against hips (gaps 5, medium-high) (`gait.js` `pelYawAmp`; `riderMesh.js` 4571, 4586)

- `pelYawAmp`: 0.052 at 1.4, 0.06 at 1.9 (walk); run `lerp(0.09, 0.14, (vg - 2.6) / 4)`, cap 0.14; mixed by `r`.
- `relPh = lerp(lerp(0.07, 0.31, sat((vg - 0.4) / 1.1)), 0.5, r)`;
  `chYaw = lerp(0.9, 1.25, r) * pelYawAmp * -cos(TAU (Phi - 0.02 - relPh + r armShift)) * m`; `spYaw = -0.3 r pelYaw`.
Test: shoulder line against pelvis 5 to 10 degrees peak to peak at 1.4 m/s; phase 100 to 120 degrees at 1.5, 180 at a run.

### 3.8 Turning (gaps 10, medium)

- `approachYaw` limit `10 - 5 s` to `5 - 2.5 s` rad/s (`s = smoothstep(0, 7.65, speed)`).
- Head first: `wishErr` (wish heading minus yaw) into a damper of 0.1 s half-life, `hdYaw += clamp(0.5 wishErr, -0.44, 0.44)`,
  replacing `0.18 * yawRate`; total head yaw against the chest at most 0.9. Then the chest: 0.25 of the same error
  through a 0.14 s damper; the pelvis is the root. That gives head, shoulders, hips in order.
- Bank: clamp `lerp(0.26, 0.45, r)`; shares pelvis / spine / chest 0.25 / 0.15 / 0.10 (was 0.4 / 0.3 / 0.3), head roll `-0.5 bank`.
- Pelvis shift into the turn: the gaps' `-0.9 sin(bank)` is 0.39 m at the run clamp, far past the leg's reach
  (the clamp would drop him). Use `pelX -= clamp(0.9 sin(0.5 bank), -0.12, 0.12)` and halve the inward foot placement
  (`0.04 yawRate`, cap 0.08, to 0.02 and 0.04), or the two cancel.
- Curve speed: `speed *= 1 - 0.15 min(1, |yawErr| / 0.8)`.
Tests: 180 degrees standing takes 0.6 to 1.2 s; on a 90 degree turn the head passes 10 degrees before the chest, the chest
before the root; an S-curve at 7 m/s asks the clamp for under 2 cm. The old turn-rate test (10 and 5) changes to 5 and 2.5.

### 3.9 Landing and jump (gaps 7, medium)

- `landV = -(sand ? 2.0 : 3.0) * sat(speed / 8)`; spring `w = sand ? 5 : 8` (was 16): 13.8 cm at 0.125 s firm, 14.7 cm at
  0.2 s on sand; clamp -0.18. The feet land at pitch -0.25 and ease flat in 0.1 s.
- Jump dip: Space starts a 0.1 s crouch (`landY` target -0.06), then `vel.y = 5.4`. `player:jump` fires at take-off.
Test: depth and time of the deepest point; the play-test jump (over 0.4 m) still passes.

### 3.10 Head and stance knee (gaps 11, 12, medium-low: cheap, do them)

- `hdPitch = 0.85 lean + 0.015 r cos(4 pi (Phi - 0.05)) m - atan((pelY - base) / 1.5) m` in place of `0.6 max(0, lean - 0.05)`;
  the bob is the gait's part only (not `landY`), or a landing would nod him up.
- Walk pelvis base -0.014 to -0.006 and walk amplitude 0.024 to 0.022. The pelvis clamp then works at mid-stance; accept
  only if the walk's largest second difference stays under 2.5 cm (probe), else stop at -0.010.
- Skipped, low: per-stride noise beyond sand, tilt oscillation, sidestep and backward gaits.

### 3.11 Proof that the feet stay put

Every item keeps the heel lock. After 3.2, 3.4, 3.6 and 3.8 run the existing no-slide tests at 1.57, 3.49 and 6.97 m/s
at 30, 60 and 144 Hz (add these speeds): 0 on rock, the slip limit on sand. Probe scenario file `tools/v2p-scenarios.json`
for `tools/motion-probe.mjs`: `walk`, `jog`, `run` (flat), `start`, `stop-jog`, `stop-run`, `turn-90`, `reverse`, `s-curve`,
`up-jog`, `down-run`, `ramp`. Report before and after per scenario: heel drift, pelvis range, largest second difference,
knee at strike / loading / mid / swing, arm lag, flight share. Targets: walk knee 5 to 12 / 15 to 22 / 5 to 12 / 58 to 66.

Views to capture and read as sequences (add to `tools/views/v2-play.json`; the old `v2m-*` views change meaning with the
paces, so take the pace from the key): `vp-walk-side-0..7`, `vp-walk-back-0..4`, `vp-jog-side-0..7`, `vp-jog-back-0..5`,
`vp-run-side-0..7`, `vp-start-side-0..7`, `vp-stop-side-0..7`, `vp-turn-34-0..7`, `vp-up-side-0..5`, `vp-down-back-0..5`,
`vp-land-side-0..5`, `vp-game-cam-walk`, `vp-game-cam-jog`, `vp-game-cam-run`.

No per-frame allocation: new state is numbers or objects made once; no closures in `computePose`, `updateFeet`, `runAi`.
Check with `rider.stats.pose` (0.1 to 0.3 ms today) and `npm run perf -- --cpu --presets low,high --scenes dunes,ride`.

## 4. Play-test changes (`tools/playtest.mjs`)

- `walk`: the pace is now 3.5 to 4.1 m/s; `sprint-jump`: run over 1.3 x jog holds (1.7 x); stamina after 1.8 s of running is
  about 87: assert under 95 instead of under 90. Add 1 s with `C` on: 1.2 to 2.1 m/s, then `C` off.
- `call-arrive`: spawn distance reads `AI.SPAWN_MIN` and `MAX`; `eta` uses `V_FAR`; no change needed.
- `dismount`: side as 2.7. `ride-reload`: unchanged. `hook-mount`: times read `MOUNT_TIME`.
- `ride-to-spire`: the first spire is still Ember Reed or a neighbour; the 240 s limit is ample at 3.5 km.
- `call-after-tutorial`: with T2 the Waker may still be waiting, so the good call can say `turns back` (already accepted).
- Timeouts for `walkTo`: the jog is slower; the longest walk (354 m seen) at 5.9 m/s is 60 s against 180 s.

## 5. Checks and order of work

1. GAMEPLAY: 1.2 sites and guards; 1.4 trims; 1.5 saves; 2 dismount; tests, views; commit each. 2. MOTION: 3.1 to 3.10 in
order. 3. Together: `npm test -- --testTimeout=60000`, `npm run build`, `npm run check-release`, `npm run playtest`, then
`npm run playtest -- --tour` once, table into 1.6. Load timeouts are rerun alone before they are called failures.

Risks: (a) the guard loop may not settle; if after three rounds landmarks still move, accept the moves, record them and check
the captures round each beacon. (b) The two-table gait touches most gait tests: change expected numbers only where this file
gives the new figure. (c) Slower default speed can feel sluggish on long walks; stamina (T5) is the answer, not a faster jog.
(d) The integration branch is still being fixed in `gait.js` and `playtest.mjs`: keep commits per item.

## For the play-test (requests from MOTION to GAMEPLAY)

Paces are in (part 3.1). On sand: jog 3.49 m/s (key W alone), run 6.97 (Shift), walk 1.57 (`C` toggles).

1. `src/game/ride.js`: the call cancels when he still moves over 1.5 m/s at `state.t > 0.35`. Planting for
   a call he now brakes at 14 m/s^2 from up to 8.2 m/s (rock): change `0.35` to `0.45`
   (run on sand: under 1.5 m/s after 0.40 s; on rock 0.48 s, so use `0.5` if rock calls are allowed).
2. `tools/playtest.mjs` `walk`: 1.8 s of W covers about 5.2 m (0.58 s to reach 3.49 m/s); "above 4 m" holds.
3. `sprint-jump`: `b.stamina < 90` becomes `b.stamina < 95` (drain 7/s: about 87 after 1.8 s). Run over jog
   is 2.0 x. A jump now crouches 0.1 s first: `player:jump` and the rise come 0.1 s after Space.
4. Add 1.5 s with `C` tapped once and W held: speed 1.2 to 2.1 m/s on sand; tap `C` again. `ctx.input.walk` is the toggle.
5. UI text: `Shift  Run`, `C  Walk` in the README, the controls list and the tutorial (`sprint` prompt). The toast
   `Walking (C to jog)` / `Jogging (C to walk)` is sent by player.js the first time it goes each way.
6. `riderMesh.js`: landing compression reads `player:land {speed}` as before; `speed: 6` gives the full 14 cm.
   The first `resetFeet` after a ride is `feetReset` in `computePose`.
7. `tests/callride-machine.test.js` line 78 (fails since `414acf0` raised the limit to 0.5 s): `run(b, 0.3, ...)` becomes
   `run(b, 0.35, ...)`, so the walk-off is held for 0.55 s in all.

## 3 (built). MOTION: what was built, measured, changed from the plan

All of 3.1 to 3.10 is in: high gaps 1 to 4, medium 5 to 10, and the cheap 11 and 12. Commits `a29e1db` (tools), `0916fa3`
(the movement), then `06bbbc9` and later for the arms in a stop, the pelvis kicks and the mirrored foot.

### Measured (Node probe, flat, 60 Hz, steady part; before = `5fb6784`)

| | Walk 1.57 (C) before / now / target | Jog 3.49 (W) before / now / target | Run 6.97 (Shift) before / now / target |
|---|---|---|---|
| Cadence, steps/min | 127 / 119 / 120 | 182 / 181 / 170, sand + | 251 / 221 / 205, sand + |
| Stride, m | 1.48 / 1.59 / 1.57 | 2.30 / 2.31 / 2.47 | 3.33 / 3.79 / 4.1 |
| Rise and fall, cm | 4.1 / 4.4 / 4.6 | 7.5 / 7.8 / 8.25 | 6.1 / 5.1 / 5.6 |
| Side sway, cm | 4.0 / 4.0 / 3.9 to 4.2 | - / 2.4 / 2 to 3 | - / 2.4 / 2 to 3 |
| Pelvic list, deg in all | 5.1 / 8.5 / 8 to 10 | - / 3.4 / - | - / 3.3 / - |
| Arm arc (mean of both), deg | 42 / 28 / 26 to 30 | 74 / 52 / 52 | 114 / 75 / 78 |
| Elbow, deg | 18 / 16 / 15 | 66 / 84 / 90 | 79 / 89 / 90 |
| Shoulder lag behind hips, cycle | 0.50 / 0.32 / 0.31 | 0.5 / 0.5 / 0.5 | - / 0.48 / 0.5 |
| Foot slide a stance on sand, mm (the push-off slip) | 26.6 / 13.3 | 35.6 / 9.3 | 13.3 / 8.0 |

On rock the planted feet move 0.0 mm at every pace (4.10 m/s: 174 steps/min, stride 2.83 m; 8.20: 231 against 228).
Walk knee on rock at 1.85 m/s, strike / loading / mid / swing: 15 / 24 / 13.5 / 62 (target 5 to 12 / 15 to 22 / 5 to 12 /
58 to 66); on sand the knee is 5 to 10 deg more bent (15 / 30 / 13.5 / 72), as it should be.
Largest acceleration 6 m/s^2 up (was 10) and 8 down (was 14); 14 only when he plants for a call. A stop takes 0.43 s and
0.73 m from the jog, 0.88 s and 2.98 m from the run. No foot lifts in the first 0.15 s of a start. Turning right round
from a stand: 0.68 s. Landing from a jump: the pelvis goes down 11 cm. Up a 0.53 grade the jog becomes a walk of 1.9 m/s.

### Found by looking and measuring, and fixed

- Pelvis kicks: the reach clamp dropped the pelvis 1 to 2 cm for one frame at a strike on rock, when a walk became a run and
  in most stops and turns. Now the heel rises further before the pelvis gives, the landing leg asks from 70 percent of its
  swing on, and the drop starts and ends at 12 m/s^2 (`riderMesh.js`, "Solved height").
- A stepping foot was mirrored through the body for a frame when he set off backwards (46 cm): `turnPath` in `gait.js`.
- Both arms reached forward in a stop: the elbows open after the swing dies, and bent arms are hardly carried on.

### Departures from the plan

- Walk table: Lf 0.12 0.22 0.32 0.34 0.34, Lb 0.16 0.32 0.42 0.44 0.45, K1 0.05 0.075 0.12 0.135 0.14, `LEG.max` 0.8475:
  the planned table made the hip dip twice in a step.
- The arms' start, stop and turn lag is two damped pendulums over the gait's swing, not a critical spring on the angle
  (that also delayed the swing itself against the legs).
- Banking reads the path's sideways acceleration, not the turn rate, so turning on the spot does not tip him.
- Slowing to a stop he strides on by the clock down to 2.8 m/s and takes timed braking steps only below that.
- Cloak bands in `tests/caller-motion.test.js` moved with the paces (drag goes with speed squared): 7 to 11 deg at the jog,
  30 to 50 at the run.

### Not done, or still off

- Run stride is 8 percent short and cadence 8 percent high on sand (on rock 1 percent): the plan's sand factor.
- Walk loading knee (24 on rock) is 2 deg over the band, mid-stance 1.5 over.
- Down a steep dune (0.53) at a run the cadence is 275 steps/min: short quick steps by design, but quick.
- The first step of a jog down a steep dune still asks the clamp for 4.5 cm over four frames.
- `npm run perf` was not measured: its page did not load within 120 s in three tries on the busy machine. The pose cost in Node,
  old and new run in turn, is the same within the noise (median 0.35 to 0.50 ms now, 0.36 to 0.54 before, under full load).

Tools: `node tools/v2p-node-probe.mjs tools/v2p-scenarios.json [names]` (no browser), `node tools/v2p-gait-report.mjs <name> [t0]`.
Views: `tools/views/v2-play-motion.json` (`vp-*`, 80 frames). A source edit while they run reloads the page and stops them.

## 3 (third pass). Legs, hips and trunk: a heavier, longer stride

What looked wrong was measured on the skeleton: at a walk the heel was lifted by the clock, so the knee folded with
the thigh still upright (never behind the plumb line: a shuffle). At a jog the thigh left the ground at only 10 degrees
behind, the foot reached out in front, and the trunk leaned 5 degrees.

| steady stride (right leg) | walk 1.85, rock | jog 3.48, sand | run 6.97, sand |
|---|---|---|---|
| thigh furthest back at the push-off, deg, before / now | -9 / -16 | -10 / -15 | -15 / -19 |
| trunk lean, deg, before / now | 2 / 2 | 5 / 8 | 10 / 13.5 |
| hip turn, shoulder turn each way, deg, before / now | 3.4, 2 / 4.5, 3.8 | 5.6, 5.7 / 5.5, 7 | 7.6, 7.7 / 7.6, 9.5 |

- Walk: the stance leg stays long until the other foot is down and the heel rises only as the leg asks (`WALK_OFF`); then
  the knee gives and he pushes off over the toes. Lower swing, longer step (108 steps a minute at 1.4 m/s, was 114).
- Jog and run: the foot lands nearer under him, the rear leg drives out longer (`TOE_OFF` 34 to 21 degrees, was 40 to 26; the
  test floor of 15 is kept), 6 cm of rise and fall at a jog instead of 7, more lean, more shoulder against hip.
- Stops: a braking foot comes down early in its step instead of hanging.
- Landing at a run: the leading foot takes the weight and the other comes through half a stride later. Before, both feet
  were in the air again for a quarter of a second while the hips sank.
- A 0.56 dune: the hips stay higher (stance knee median up 77 to 58, down 90 to 79) and the steps up are shorter.
- Speeds, controls, the uneven sand steps, strikes, prints and their sounds are as before; they follow the feet.
- Tests moved to the new intended pose: walk step and cadence, contact lengths, jog bounce, walk twist, hip drop
  downhill. Slide, joint, reach and dip limits are unchanged.

`node tools/gait-strip.mjs walk|jog|run|start|stop` draws the stride as stick figures and prints the joint angles in Node.

## 1 and 2 (built). GAMEPLAY: what was built, measured, changed from the plan

### Sites (`BEACON_DEFS`), not those of 1.2

| id | dist m | bearing | x, z | weight | was |
|---|---|---|---|---|---|
| ember-reed (first) | 3530 | 49 | 2316, 2664 | 0.92 | 4200 @ 45 |
| narrow-voice | 3036 | 102 | -630, 2970 | 0.58 | 4200 @ 90 |
| rib-lantern | 3630 | 137.5 | -2676, 2452 | 0.93 | 4200 @ 133 |
| salt-bell | 3550 | 170 | -3496, 616 | 1.00 | 4200 @ 175 |
| quiet-tooth | 3600 | -96 | -376, -3580 | 1.00 | 4400 @ -112 |
| low-hum | 3600 | -62 | 1690, -3179 | 0.95 | 4800 @ -48 |
| ash-choir | 3700 | -21 | 3454, -1326 | 0.89 | 4200 @ -15 |

Tour in the order played: 20.5 km (was 26.1). The 1.2 spots of Ember Reed, Rib Lantern, Salt Bell and
Quiet Tooth had a cliff at the plinth's foot or a dune over it once the placed landmarks had settled;
they moved a few degrees.

**Narrow Voice.** No test or teleporting play-through had seen it, but the first tour run did: the
Waker could not be ridden to it. From (-397, 3779) it was 580 m on foot (1150 m from the old site).
The next spot, a canyon pocket at (-713, 3150), could be ridden into and not out of: the Waker turns
on a 95 m radius. `tools/ride-room.mjs` measures that for every beacon (states of position and heading
beside the spire that can be reached from the open sand, and those that lead back):

| | low-hum | quiet-tooth | salt-bell | rib-lantern | ash-choir | ember-reed | narrow-voice | pocket |
|---|---|---|---|---|---|---|---|---|
| lead back out | 95 % | 77 % | 95 % | 95 % | 93 % | 95 % | 29 % | 0 % |

The canyon mouth is the best the region offers within 4 km without standing 1.25 km from Rib Lantern.
Simulated rides from Ember Reed (the way the story sends him) to 26 parking spots all left again in
about 24 s with no rock touched. Riding in nose first from Rib Lantern or from camp takes about 90 s
to get out, scraping round, and 2 of 26 and 8 of 26 were still in there after two minutes: then get
off and call from outside. Its own region has only a weight of 0.58 there (`min` in `BEACON_DEFS`).
It is now the nearest site to camp, so the first beacon is named (`FIRST_BEACON`, used by
`initialKnown` and the cairn line) and is still Ember Reed.

Moved with them: the great skeleton, one wreck, all beacon cairns and the camp's cairn line. The bloom
field is back where it was. V1 ground guards added for each (`siteGuards.js`).

A call beside Quiet Tooth or Narrow Voice can fail: the Waker finds no way through the rock and
leaves (simulated with a copy of the spawn rule: 14 of 25 and 15 of 21 calls brought it; 33 to 35 of
34 to 36 at the four open ones). Calling again works. Not changed.

### Time, measured

`npm run playtest -- --tour`, 22 December 2026, game seconds. No teleport, no stop to look or read;
the rider keeps wide of rock (`widestWay`); the script's own route search is left out.

| leg | back to it | wait | ride | slow, off | walk in | wake | all | leg m | walk in m |
|---|---|---|---|---|---|---|---|---|---|
| ember-reed | 21.3 | 28.2 | 79.0 | 7.3 | 21.9 | 6.7 | 166.7 | 3530 | 118 |
| narrow-voice | 15.3 | | 81.5 | 6.6 | 42.8 | 6.6 | 154.9 | 2965 | 230 |
| rib-lantern | 70.1 | | 52.6 | 7.6 | 23.8 | 6.7 | 163.0 | 2108 | 128 |
| salt-bell | 17.6 | | 49.5 | 7.4 | 18.7 | 6.6 | 101.9 | 2008 | 129 |
| quiet-tooth | 15.5 | | 123.1 | 6.8 | 20.2 | 6.6 | 174.4 | 5229 | 113 |
| low-hum | 14.6 | | 57.7 | 7.8 | 19.3 | 6.6 | 108.2 | 2106 | 103 |
| ash-choir | 11.5 | | 58.4 | 7.2 | 17.7 | 6.6 | 103.7 | 2555 | 103 |

("back" holds the call; "all" also the 2.2 s haul aboard.) **16.2 minutes** for the seven, one call: the
Waker still waited at the other six. The model gives 16.9 for the same run. For a first player, who
also reads, looks, takes the lessons and makes mistakes (assumed, not measured with people): **28 minutes
if the Waker always waits, 31 if every beacon needs a call** (39 before). 23 to 26 without mistakes.

### Dismount

As 2.1 to 2.7, but: `DISMOUNT_TIME` 1.6 s, not 1.25 (the slide down 19 m looked thrown); the side is
read at E and once more 0.15 s later, so A or D pressed with E counts; toasts "Rock / Water / Too steep
on that side."; A and D do not steer while he gets off; `safeSpot` (save.js) puts an old save that lies
in a new plinth on the sand beside it. The `vp-dis` views became frame sheets: `node tools/v2p-seq.mjs`.

### Play-test

Script times follow the game's clock (a loaded machine runs the game slower than the wall). New:
`--tour`, `--until <step>`, both dismount sides, a trace when a chase fails.

### Not done, or still off

- One chase in the play-test failed for a reason not found (closest 133 m); it has not come back since.
- On this branch a translucent sheet veils the Caller after he gets off on a flank where the dune
  falls away (`dis-left-game`, 1.4 s on): the sand-line skirt of `wormFx.js` holds its outer edge at
  the height of the Waker's sand line (`yLine - 0.6`), so it hangs over the landing spot. Found by
  hiding the layers one by one. `v2/release` has no skirt any more, so it is left alone here; look at
  `node tools/v2p-seq.mjs dis-left-game` once on the merged branch.
- No person has timed a first run.
