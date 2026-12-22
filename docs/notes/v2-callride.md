# v2-callride notes: the stomping call and the two anchor hooks

Track `v2-callride`, branch `v2/callride`, base `720669f`. Spec: `docs/specs/v2-call-and-ride.md`.
Both pieces are original: the call is made with the body only (three right-heel stomps), the
rig is a pair of forged anchor hooks set in a ring groove with a braided rein from each to a fist.
The bone horn stays slung on the back as costume. No audio file is added or referenced.

## What was built

### A. The stomping call (`src/call/`)

- `game/ride.js` machine: `STOMP_TIMES = [0.6, 1.2, 1.8]`, `call:stomp {n, ok}` emitted by
  crossing the times (a long frame cannot skip one); stomps 1 and 2 carry a cheap look-ahead
  `ok` (sand or salt, no cooldown), stomp 3 carries the full result and comes in the same frame
  as `horn:sound`. `RideInput.grounded` (the call only starts on the ground; leaving it cancels)
  and `hSpeed` (moving faster than 1.5 m/s after 0.35 s cancels: fallback for the movement
  lock). A **release latch**: after a call ends (answered, refused or cancelled) F must be let
  go before the next one, so a held key does not keep the Caller stomping. `ride.t` mirrors
  the phase clock. Phase and event names (`horn`, `horn:*`) are unchanged.
- `stompPose.js` (pure, allocation-free): lift, hang, drive of the right foot (0.42 m, 0.52 m
  on the third), heel-first contact, capped 3 to 4 cm sink on sand, body drop and forward
  pitch at impact with the smoothed channels led 0.03 s, arms out for balance, half the drop
  on slopes over 25 degrees, a gentle set-down on cancel.
- `sandRings.js`: one polar disc (48 x 25, Low 32 x 17, Ultra 64 x 33) sampled from the
  terrain once per call (100 vertices a frame from `horn:start`), multiply-blended ripple
  rings, up to three per draw, strength per vertex from the surface (sand 1, salt 0.4, rock 0).
- `stompFx.js`: dust and ballistic grit at the foot, the deepest print, a pressed bowl that
  deepens over the three stomps and fades with the prints, camera nudge, the ring's dust skirt
  (Medium and up), grains hopping when the Waker's answer arrives.
- `callSystem.js`: wires the events, exposes `pose(layer, CH)`, `ctx.state.call`, debug
  `ctx.debug.call.{freeze, stomp, ring}` (holds release themselves after 30 s). Idle cost: one
  early return.
- Audio (`synths.js`, `audio.js`): `stomp`, `stompCall`, `stompFail`, `hookSet`, `hookFree`,
  `lineCreak`, all synthesised; `horn:start` and `horn:sound` play nothing now, `call:stomp`
  carries the sound. The horn one-shots left `ONE_SHOTS`/`PEAK_TARGET_DB` (`hornEnv` and
  `hornCents` stay: `tests/audio-math.test.js` imports them). The `tether` voice became two
  whooshes and the creak. Offline level check (`ctx.debug.audioCheck()`): stomp -9.0 (target
  -9), stompCall -5.0 (-5), stompFail -14.0 (-14), hookSet -13.8 (-12), hookFree -18.0 (-18),
  lineCreak -30.0 (-30), tether -10.0 (-10): all "ok".
- `worm/wormMesh.js`: a refused call no longer lights the grooves.

### B. The anchor hooks and reins (`src/rideRig/`)

- `hookPlacement.js`: the groove ahead of the harness groove (`HOOK_S` = 70.105), 0.12 rad
  either side, the bend at the tail-side lip (`BITE_INTO` 0.95 of the half-width; the first
  try at 0.6 put the bend at the groove floor, 0.75 m down, and the hooks could not be seen);
  `spineFrame` mirrors the shader's `wkSpineAt`, `surfacePoint` the body's radius plus ring
  relief, `hideHeight` the hide under a saddle-frame point. Needed no change to `wormMesh.js`
  (the D.3 export was not required: the layout helpers are already exported).
- `hookGeometry.js`: swept hook (eye ring, collar, cord-wrapped grip, square shank with a
  quarter twist, 205 degree bend flattening into a leaf blade, spur), vertex colours, 0.9 m;
  pennon strip; belt coil.
- `rope.js` (pure): Verlet rein in the saddle frame, fixed 1/120 s steps, pinned ends, derived
  length, collision with the hide, guarantee passes (sweeps, follow-the-leader, chord), and
  `lineSlack`.
- `reinMesh.js`: both reins in one CPU-built tube with a 1.4 px screen floor, three-strand lay
  shading and crimson whippings; Low uses three sides.
- `reinPose.js`: the standing rein stance (half-crouch, left foot leading, lean back growing
  with speed, a pulled fist to the hip when steering), replacing the kneel.
- `rideFraming.js`: rider framing for the riding camera.
- `rideRigSystem.js`: states from ride phase and time (belt, throw, set, ride, release, stow),
  `ride:hooks:set {side}`, `ride:hooks:free`, `ride:line:creak`, `ride.lines = [right, left]`,
  the right rein mirrored into `ride.tether`, hook aim (8 to 35 degrees, lifted until the eye
  clears the band), pennons down the relative wind, belt pendulum, debug
  `ctx.debug.rideRig.{state, slack, freeze, stretch, clearance}`.
- `game/ride.js`: the old ribbon mesh and `updateTetherMesh` are gone; 0.1 x steer of lean
  anticipation; debug `ctx.debug.rideHold(phase, t)` holds a mount or dismount for views.

## Hooks in other tracks' files (all marked `// v2-callride`)

| File | Lines (after this branch) | Change |
| --- | --- | --- |
| `src/player/riderMesh.js` (v2-motion) | 3942 | `handL: B.wristL` socket |
| | 4196 | `hornHeld` only from `preview.horn` (horn stays slung) |
| | 4352-4353 | call pose into the ground layer |
| | 4409-4410 | rein stance replaces the kneel in the ride layer |
| | 4569 | finger curl takes the call's fist (`ctx.systems.call.fist()`) |
| | 4585 | handhold strands hidden when the rig exists |
| | 4933-4934 | cloth ground: the saddle plane while mounting only within 3 m of the saddle |
| `src/player/player.js` (v2-motion) | 169-172 | movement input zeroed while the ride phase is `horn` |
| `src/player/camera.js` (no owner) | 26, 112, 269-271, 276, 283, 356-357, 375 | rider framing blend (zoom 0 = new framing, 0.5 = old chase, 1 = wide) |
| `src/worm/wormMesh.js` (no owner) | 1224 | groove glow only on `ok` calls |
| `src/main.js` | 41-42, 106, 108, 252, 254 | imports, `SYSTEM_ORDER` entries (`call` after `ride`, `rideRig` after `player`), creation |

riderMesh: 10 changed lines; player.js: 4; camera.js: 10.

Requests for v2-motion (not needed for a pass): drop or move the small brass hook and ring
under the right-hip coil (`riderMesh.js` costume, still there in cr-foot-walk-2: with the new
anchor hook three hooks read on one hip; not this track's file, so not changed here); cloak
capsules for the belt hooks; a cloth impulse on `call:stomp`; rider far-detail distance while
riding. Please keep the two round-2 hooks above when merging (the fist line and the mounting
ground plane): without the second the cloak is thrown up to the saddle at every mount start.

## Departures from the spec, with reasons (from the captures)

- Stomp arms: a counter-swing (closed fists folded in front of the sternum, driven down at the
  impact) instead of the spec's arms out (review round 1: arms out read as a T-pose from
  behind; round 2: flex 0.8 with elbows 1.1 reached forward like a sleepwalker); impact pelvis
  drop 0.19 m (0.24 on the third), the knee lifted outward (fRx 0.34 at the peak).
- Ring shader: band width 1.1 + 2.0 R/reach, sun term 1.2, darkening 0.85 |p| (spec 0.45 + 0.55 and
  0.30: the ring measured a 5 percent change and could not be found); the disc is double-sided.
- Rider framing 15.5 / 17.5 / 21 m, look point 4.5 m below (spec 24 / 27.3 / 30 and -3: the
  standing Caller measured 35 to 45 px at 19 / 21.5).
- Pennon 0.9 x 0.16 m (Low 0.55 x 0.14), turned toward the camera about its stream line
  (0.45 x 0.07 and then 0.7 x 0.12 were flecks at the riding camera).
- Hooks: carried at 0.68 size along the thigh; set hooks stand 28 to 55 degrees up (spec 8 to
  35) with a screen-size floor. Cruise rein slack 0.006 (spec 0.02); standing slack 0.02
  (was 0.07: the slow rein lay on the hide).
- Hooks carried at 0.58 size (round 2; 0.68 in round 1) so the blade tips stay above the hem.
- Pennon: swallow-tailed, tapering to 70 percent, fold shading in the colour (not only the
  normal), no camera twist within 6 m.
- Taut rein sag: with 0.4 percent slack a rein under gravity sags about 0.21 m on 5.5 m (a
  catenary); the spec's 0.15 m is not reachable; the test asserts under 0.26 m and under a
  third of the slack sag.
- Hook triangles: Low 240, Medium 272, High 366, Ultra 530 (spec 140 / 260 / 420 / 620).
- Low draws the rein as a three-sided tube, not a ribbon.

## Measurements

- Play-test (`npm run playtest`), third run: 28 of 29 steps pass, 0 page errors. Every call,
  mount, riding, steering, surge, reins, dismount, wake-beacon and finale step passes. The one
  failure is `no-debug` (a second fresh page must show the title within 40 s): on this shared
  machine the base commit `720669f` also fails to reach the title within 90 s (same probe, run
  back to back), so it is load, not this branch. Earlier runs also lost `ride-avoid-rock` once
  ("no rock within 1.2 km", depends on where the ride went) and `reins` once (a rein end not
  pinned on a frame with no whole step: fixed in rope.js).
  Reins step (Low): stretch at most 1.0089, lowest clearance 0.064 m, a pull takes that rein to
  0.008 slack and lets the other go to the Low cap 0.040.
  or reworded.
- Rope: stretch at most 1.007 to 1.009 at cruise in the captures; lowest particle clearance
  0.052 m above the hide.
- Perf, base `720669f` (machine shared with three other tracks' browsers; read "best"):
  Low dunes 14.1 ms, Low ride 16.3 ms, High dunes 35.8 ms, High ride 103.3 ms.
  After (all four rows measured with another browser on the GPU): Low dunes 15.6, Low ride
  17.9, High dunes 29.0, High ride 104.5 ms. The dunes scene runs none of the new code beyond
  two early returns, so its spread (14.1 to 15.6) is the run-to-run noise on this machine; Low
  ride moved by the same amount within that noise. The ride scene now shows the closer rider
  framing (more near hide on screen); `tools/perf.mjs` is not this track's file and was not
  changed to pin `ride.zoom`, so like-for-like ride numbers on a quiet machine are still owed.

## Review round 1 (fixes on top of 465a730)

Each finding was reproduced in a capture first. Commits 095e06b, b8b7810, 26025a4, 1f79838,
9a1afe0.

- **Belt hooks on foot** (`hookCarry.js`, `rideRigSystem.js` `placeBelt`). Cause: a 0.9 m hook hung by
  its eye from a 0.97 m belt reaches the ankle whatever the rake; the placement also assumed
  the pelvis joint at 1.0 m (it is 0.96, riderMesh `Y.pelvis`). Now the hook is carried at 0.68
  size (0.61 m), eye 1.07 m up on a loop over the belt at the outside of the hip (0.215 m out),
  shank along the thigh raked back 10 degrees, blade curled forward in the leg's own plane,
  pendulum limited to 0.2 rad. The spare rein is a braided coil wound on the grip (vertex
  colour lay) riding the hook's own matrix, so no extra object sits at the hip. Lowest point:
  0.37 to 0.43 m while walking on a dune (probe over the instance matrices and geometry),
  `beltLowest` >= 0.35 over the whole swing (test). From behind the cloak covers them; from the
  side they read as two hooks along the thighs. The scale grows to the set size during the
  0.25 s throw and shrinks back during the stow, so the change is not seen.
- **Hooks while riding.** Causes: metalness 0.45 with no environment map renders black; the
  shank was aimed 8 to 35 degrees up along the rein, nearly along the riding camera's view
  ray, so it projected to a dot; the pennon streamed edge-on toward the camera. Now:
  metalness 0.18, lighter iron (#3d3832) and brighter worn steel (#c4bdae); the set shank
  stands 20 degrees above the rein's line, 28 to 55 degrees above the hide; a screen-size
  floor (`readScale`) thickens a set hook up to 3.2 times across the bar (2.9 through it, 1.4
  along) until the bar is about 2.6 px wide; pennons 0.9 x 0.16 m (Low 0.55 x 0.14), shaded by
  a wave-and-fold normal, twisted about the stream line toward the camera, scaled a little
  with the floor. Rider framing 15.5 / 17.5 / 21 m (was 19 / 21.5 / 24.5), look point 4.5 m
  below: the Caller measured 58 to 70 px head to saddle at cruise on High and Low (probe),
  clear of the Vigor gauge.
- **Stomp from behind** (`stompPose.js`). The arms-out table (0.7 / 1.0 / 0.6 rad abduction) is
  replaced by a counter-swing: fists rise near the chest with the knee (shoulder flex 0.7 to
  0.8, elbows 1.1 to 1.2, left arm a little wider), driven down at the impact (flex -0.15 to
  -0.2, elbows 0.5); chest winds 0.1 to 0.12 rad toward the stance side and unwinds; the knee
  comes up and out (fRx 0.22 / 0.34 / 0.25, pelYaw -0.1); deeper drop (spPitch -0.34,
  pelvis -0.19, third stomp -0.24, half on steep faces). cr-stomp-back-2: no T-pose, the
  raised boot shows beside the cloak.
- **Pressed print.** Cause: `stompFx.stomp` stamped a sprint print whenever `k === 0`, and the
  views' frozen call re-fires stomp 1 every 0.45 s, so prints stacked (each multiplies the
  sand: dark floors to black, bright rims to white); the sprint print alone is also very dark
  at low sun. Now one ordinary right-boot print per call (`printed` flag), the bowl clamped to
  0.88..1.05 with a soft edge, and the effects centred on the impact foot (0.25 m right, the
  pose's fRx at the impact). In the real F hold the play-test probe counted 1 print and 1
  bowl.
- **Rings** (`sandRings.js`). The radius was already exact (vLocal is the linear ground offset);
  the lobes came from the disc's chords cutting under convex crests and the 0.05 m normal
  lift. Now the disc is denser (Medium 56 x 29, High 72 x 33, Ultra 96 x 41, Low unchanged)
  and lifted along the view ray (0.15 m + 1.5 percent of the distance, at most 0.6 m), which
  keeps every point on its pixel. Band 1.1 + 2.0 R/reach m, an unconditional darkening 0.85
  |p| and a thin bright crest; dust skirt 8 / 14 puffs per emission, darker and denser.
  cr-rings-crest and cr-rings-slope (33 degree face) show no lobes. At noon on flat sand the
  ring itself is still faint at age 0.7 (R about 20 m seen at a grazing angle); the dust
  skirt is what reads there. Left as partly fixed.
- **Wording.** index.html description and tagline (Call · Hook · Ride), README intro and
  controls per spec J; README now gives 420 m. The words test scans index.html and README.md.
- **Play-test.** ride-reload compared with a snapshot taken before `page.reload`, whose own
  pagehide saves again seconds later; save.js stores the saddle XZ correctly. The step now
  records the saddle in the pagehide handler and compares with that. call-after-tutorial
  waits 11 s for the refusal toast (it queues behind the beacon's two toasts).
- **Cruise reins.** `CRUISE_SLACK` 0.006 (spec 0.02 gave a 0.5 m catenary on 5.5 m).
- **Mount and dismount views** get a side camera on the Caller, the lines and the bites.
- **Low shader warnings.** X3595 (gradient in a loop) comes from a texture read inside a loop;
  `sandRings.js` has no texture or derivative in its loop. The footprint shader
  (`footprints.js`, self-shadow march with `texture2D` in a 4-step loop) is the likely source;
  not this track's file. X4000 names `f_ApplyFXAA` (post). Neither is from this branch.

Measured after the fixes (machine at 100 percent CPU with the other tracks' browsers):

- `npm test`: 578 tests; the only failures are 5 s timeouts under load in files this branch
  does not touch (worm-visual-fx landing burst), which pass alone.
- `npm run playtest`, two runs: run 1 26 of 29 (19 call-after-tutorial: the refusal toast
  queued behind the beacon's toasts; 20 ride-reload: no Waker came, a knock-on of 19; 29
  no-debug). Run 2, after the play-test fixes, 27 of 29: 19 and 20 pass (ride-reload 0.0 m
  from the saddle), 02 begin failed once on "HUD not shown" (passed in run 1, hud.js not
  touched), 29 no-debug as on base. 0 page errors in both. Reins step: stretch at most 1.0090,
  lowest clearance 0.230 m.
- `npm run perf -- --presets low,high --scenes dunes,ride` (4 other headless browsers on the
  GPU, every row marked busy): Low dunes 33.6 ms median, best second 19.5; Low ride 31.9,
  best 30.1; High dunes 77.4, best 47.7; High ride not reached (terrain not ready in 30 s).
  Base and round-0 numbers above were taken on a quieter machine (Low dunes best 14.1), so
  these rows are load, not a regression that can be read: the dunes scene runs none of the
  new code. Added per-frame work is a handful of vector operations for the hook scale and the
  pennon twist; the denser ring disc is built once per tier and drawn only while a ring
  lives (Low keeps 32 x 17). Like-for-like numbers on a quiet machine are still owed.

Seen while checking, for v2-motion: in cr-mount-1 and cr-mount-3 (held mount, `rideHold`)
the cloak stretches into a tall tan slab above the hauled Caller: a cloth blow-up during the
haul. Not reproduced in live play here; cloth.js is v2-motion's.

## Unfinished and known faults

- The ring at noon on flat ground is faint at grazing angles (see above).
- Fist rein tails (the spare 0.35 m) are not drawn.
- The rider far-detail switch (`RIDER_LOD`) was not touched.
- Hook and rein shadows: hooks cast on High and Ultra; reins on Ultra only.
- Belt hooks are not in the cloak's colliders (request above); with the carry along the thigh
  and the 0.2 rad swing limit they stay clear of the hem in the captures.
- The right hip still carries the costume's small brass hook and ring above the new hook
  (request to v2-motion; riderMesh costume is their code).
- Low logs X3595 (gradient in a loop) twice and X4000 (`f_ApplyFXAA`) once; the same Low view
  on base `720669f` logs the identical three (round 2, back-to-back runs): they predate this
  branch. For the owners of `src/player/footprints.js` and the post pass.
- Carried hooks in deep shade are still dark (an emissive floor of 0.35 x #2a2622 lifts them
  off black); they are iron.

## Review round 2 (fixes on top of 443f2fa)

Each finding was reproduced in a capture or probe first. Commits 60c5134, e05a8fb, 663967d,
39748cd, 5233eae.

- **Stomp arms reaching forward** (`stompPose.js`, `callSystem.js`, riderMesh 4569). Cause: the
  table itself, not a later overwrite: shoulder flex 0.8 plus elbow 1.1 puts the forearm level
  and pointing ahead. Now flex 0.18 / 0.34 / -0.12 (base, peak, impact), elbows 1.3 / 1.85 /
  0.7, an inward shoulder twist 0.25 / 0.5 / 0.1 so the forearms cross in front of the body,
  and `fist()` closes the fingers for the whole call. Probe at the peak (rig space): right wrist
  0.30 m ahead of the chest at chest height, left 0.28 m; side and three-quarter captures show
  folded fists before the sternum with the knee up.
- **Cloak pole at the mount start** (riderMesh 4933-4934). Cause found by a bounds probe: the
  cloth's ground plane while `mounting` was the Waker's saddle plane, which at the start of the
  haul is tens of metres above the Caller standing on the sand, and the solver pushed every
  cloak particle up to it (cloth bounds 24 m tall). Live play has the same geometry, so it was
  not a `rideHold` artefact. The saddle plane now applies while mounting only within 3 m of the
  saddle. Play-test `hook-mount` measures the cloak's top every frame of a real E-key mount:
  1.49 to 1.53 m above the feet (asserted under 3.2), and saves `mount-t0.1/0.3/0.6.png`.
- **Thrown lines folded into a zigzag** (found in the new play-test mount captures): the line's
  push onto the body section assumed a straight tube along the saddle frame; 60 m from the
  saddle of a circling Waker the phantom tube is far from the real body. The push fades out from
  12 to 22 m along the frame.
- **Ring views empty**: debug `ring()` re-centres whenever the Caller is more than 1 m from the
  ring centre; the four views use age 0.35 and a camera 16 m back, 7 m up. cr-rings-flat-noon
  shows a full ring round the Caller; cr-rings-slope and -crest a smooth band.
- **Skirt beads**: three puffs per point, 0.5x to 1.6x, strung along the tangent, radius
  jittered 0.6 m, alpha 0.2, life 0.7 s; a ring held by debug `ring()` emits once.
- **Mount and dismount views**: cr-mount-2, -3 and cr-dismount-2, -3 now look along the reins
  from 7 m behind the hands; new cr-mount-bite looks down at both hooks in the groove.
- **Pennon slab**: swallow-tail and taper, fold shading in the colour and a faint dyed glow on
  the crests (not dependent on light), no camera twist within 6 m; cr-hook-close moved to the
  other side of the hook.
- **Slow reins**: standing slack 0.02 (was 0.07); lay shading floor 0.78 and 6 percent
  self-colour. cr-ride-slow shows both cream reins from the fists to the pennons. Play-test
  reins step: lowest clearance 0.39 m.
- **Carried hooks**: emissive floor (#2a2622 x 0.35); carried at 0.58 size, eye 1.08 m; no tips
  below the hem in cr-foot-hooks-back.
- **Low warnings**: same three on base 720669f (see known faults). No GL_INVALID_VALUE in this
  round's Low captures.
- **Play-test**: `walkTo` strafes round a stall (under 1 m gained in 5 s). Run on this branch:
  27 of 29, 0 page errors; 14 ride-avoid-rock (route never came within 600 m of rock) and 29
  no-debug (fails on base too) are the two failures; wake-beacon, call-after-tutorial, map and
  reload-continue pass. Note: editing src while the play-test runs makes Vite reload the page
  and fails every later step (an earlier run this round).
- **Perf** (`npm run perf -- --presets low,high --scenes dunes,ride`, every row busy with other
  tracks' browsers): best second Low dunes 24.6 ms, Low ride 22.0, High dunes 22.3, High ride
  181.1 (terrain not ready in 30 s). Not comparable to the quiet base numbers. The round's
  added cost: 12 more triangles per pennon (24 each), a few fragment operations on the pennon
  and rein, a distance test for the pennon twist; the skirt emits the same 3 particles per
  point as before (three emits of one instead of one of three; Low emits no skirt).
