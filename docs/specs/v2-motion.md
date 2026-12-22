# v2-motion: the Caller walks and runs like a person

Track `v2/motion` (worktree `sandwake-worktrees/v2-motion`, base `720669f`). The present
walk looks awkward. This is the specification for replacing it. It is written to
be coded as it stands: every number is a starting value that must survive the captures in
section 17; change a number only with a capture that shows why, and record it in
`docs/notes/v2-motion.md`.

Files this track may change: `src/player/riderMesh.js` (pose, gait and body code only),
`src/player/body/*`, `src/player/cloth.js`, `src/player/footprints.js`, `src/player/player.js`
(movement feel only), `tools/views/v2-motion.json`, tests for these, this spec, the notes.
Nothing else. All motion is computed: no recorded or downloaded motion, no audio files.

Conventions used below (as in the code): the rig faces -Z, +X is the Caller's right, rig
space has its origin at the feet. "Forward" distances are positive ahead of the hip joint.
Angles are radians unless marked. `CH.*` are the pose channels of `riderMesh.js`
(`shRp` positive swings the right upper arm forward, `elR` positive bends the elbow,
`toeR` positive lifts the toes, negative lifts the heel, `pelPitch`/`spPitch`/`chPitch`
negative lean forward, `hdPitch` positive lifts the chin). Sides: -1 left, +1 right.

## 1. Evidence: what is wrong now

Captured on this branch at `720669f` with the sequences of section 17 (side camera 4.6 m,
back camera 5.5 m, frames 40 to 90 ms apart; 52 frames, every one opened, as contact sheets
per sequence). Speeds are the game's: W on sand is 4.25 m/s, W+Shift 7.65 m/s.

| Sequence | Seen in the frames |
|---|---|
| `v2m-jog-side-0..7` (4.25 m/s) | Both knees bent about 35 to 45 degrees in every frame. Feet never more than about 0.5 m apart; the rear foot rises a few centimetres. One foot is always flat on the sand: no flight. Trunk vertical. Both hands in front of the hip line in every frame; elbows about 60 degrees. Head, shoulders and belt at the same height in all eight frames: no bounce. The cloak is one straight board at about 45 degrees. |
| `v2m-sprint-side-0..5` (7.65 m/s) | The same shuffle, faster. Feet about 0.5 m apart while the body covers 2.16 m a step. No flight. Trunk vertical or leaning back. Both forearms held forward at chest and hip height; no hand ever passes behind the hip. Rear shin lifts to about 30 degrees, heel no higher than the other ankle. Cloak a straight board. |
| `v2m-walk-side-0,2,4,6` (stick at 33 percent, about 1.4 m/s) | Three of four frames show the feet together and both knees bent, like standing with a wobble; steps of about 0.2 m. No heel strike, no toe-off, no straight leg. Hands in front. |
| `v2m-jog-back-*`, `v2m-sprint-back-*` | The cloak hides everything down to the calf; below it two boots alternate on a narrow track. The shoulders do not turn or rise, the head does not move, no elbow shows outside the cloak, no sole shows. At a sprint the cloak flaps open in ragged lobes but the body under it is still. Nothing says "running" except the ground moving. |
| `v2m-start-side-1..6` | Full speed pose within 0.25 s of the key. No lean before the first step, no push. |
| `v2m-stop-side-1..7` | 0.36 s after release he stands bolt upright with feet together: a 7.65 m/s sprint stops in about 0.25 s (about 3 g). No braking step, no lean back, no settling. The cloak and sash are thrown forward round the hips and a lobe of cloak passes in front of the thigh. |
| `v2m-turn-34-1..6` (sprint, then reverse) | He spins 180 degrees on the spot in about 0.3 s, upright, legs crossing through each other in two frames, no lean, no planted foot; the cloak wraps the front of the body. |
| `v2m-idle-side-*`, `v2m-idle-back-*` | Acceptable weight shift, but the stance is sway-backed (hips forward of the heels, shoulders behind), arms hang with the hands ahead of the thighs, and from behind nothing moves that a player would see. |
| `v2m-up-side-0..3`, `v2m-up-back-*` (dune face) | The same shuffle and the same step size as on the flat; hands forward; the rear toe digs through the sand surface. |

Causes in the code (all in `computePose` / `applyPose` of `riderMesh.js` and
`body/posture.js`):

1. `stanceShape` caps the foot excursion at `0.30 + 0.08 g` (0.32 m at a jog, 0.37 m at a
   sprint) while `stepLength` is 1.44 m and 2.16 m. The feet cover a quarter of the step; the
   rest is the body gliding. That is the "feet stay under the body while the ground passes".
2. Swing height is `lerp(0.08, 0.13, g)` plus a kick of `0.2 g^2` (1.8 cm at a jog): the leg
   never folds, so there is no knee drive and no heel behind.
3. The pelvis bob is 1 to 3 cm and has no flight arc; `pelY` carries a constant drop and
   `pelZ`/`pelPitch` push the hips forward, which bends both knees all the time.
4. Lean is `lerp(0.03, 0.08, g)` (2 to 5 degrees) plus a small acceleration term.
5. `armSwing` gives the shoulder 0.45 forward and 0.35 back at a jog with the elbow at 1.0:
   with that elbow the hand is ahead of the hip even at the back of the swing. Sprint is the
   same with 1.5 at the elbow. The 14/s pose smoothing then removes a quarter of it.
6. `player.js` eases velocity with `1 - exp(-12 dt)` (time constant 83 ms) and yaw the same
   way: starts, stops and reversals faster than any body can make them, so no weight can show.
7. `player:step` is emitted by distance in `player.js` (1.45 m and 2.1 m) and the gait phase
   is pulled toward it (`phaseLock` 0.35): two clocks, so the planted foot is nudged every step.
8. Planted feet are locked in world only while the formula agrees within 0.3 m, then
   released with a pop; the formula itself (item 1) cannot agree with the ground at speed.
9. Idle: `spPitch`/`chPitch` near zero with the pelvis forward gives the sway-back; arms
   `shLp 0.06`, elbows 0.3 to 0.4 put the hands in front.

Note on names: the keyboard's default pace (4.25 m/s on sand, 5 on rock) is a steady run,
not a walk. A true walk (below about 2 m/s) is seen on the touch stick under about 45
percent, in starts and stops, on steep climbs and wading. The gait must be right at all of
them; the speeds themselves do not change.

## 2. Design in one page

One gait model, continuous in speed from 0 to 9 m/s. No separate walk, jog and sprint
poses to cross-fade: every parameter is a table over ground speed, so there is nothing to pop.

- The clock is distance. The phase advances by ground actually covered, divided by twice the
  step length for the current speed.
- Each foot is a small state machine: STANCE (locked to a point on the ground in world
  space, rolling heel to ball to toe) or SWING (a path in rig space from where it left the
  ground to where it will land). A locked foot cannot slide, by construction.
- The pelvis height is solved, not guessed: a target curve (vault at a walk, bounce with a
  flight arc at a run) clamped so that neither leg is asked to be longer than it is.
- Lean, arm swing, hip and shoulder rotation come from the same phase and from measured
  acceleration and turn rate, so starts, stops and turns carry weight.
- `player.js` gets human acceleration and turn limits (top speeds unchanged) and stops owning
  footfalls: the gait reports each foot strike and `player:step` follows it.

New module `src/player/body/gait.js` (pure, no three.js, no ctx, allocation-free, tested)
holds the tables and maths; `riderMesh.js` keeps the rig, IK and wiring; `body/posture.js`
keeps wind, storm brace and the idle stepper and loses its gait block.

## 3. Rig facts the numbers rest on

`CONV.thigh 0.43`, `CONV.shin 0.42` (leg 0.85), `CONV.ankleH 0.08`, `CONV.pelvisY 0.95`, hip
joint 0.03 below the pelvis bone (standing hip height 0.92, standing knee flexion about 17
degrees). Foot (`body/forms.js` `FOOT`): heel 0.075 behind the ankle, toe tip 0.21 ahead;
ball of the foot 0.14 ahead of the ankle. Use `LEG_MAX = 0.845` (0.995 of the leg) as the
longest hip-to-ankle distance ever requested. Upper arm about 0.28, forearm about 0.26.

## 4. Gait tables (`GAIT` in `body/gait.js`)

Piecewise linear in the gait speed `vg` (section 5), clamped at both ends. Stored as
`Float32Array`s; `gaitParams(vg, out)` fills a reused object.

| v m/s | 0 | 0.7 | 1.4 | 1.9 | 2.6 | 3.2 | 4.25 | 5.0 | 6.5 | 7.65 | 9.0 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `step` m (foot to other foot) | 0.30 | 0.52 | 0.74 | 0.86 | 0.98 | 1.12 | 1.44 | 1.56 | 1.70 | 1.82 | 2.00 |
| `Lf` m (ankle ahead of hip at strike) | 0.12 | 0.21 | 0.30 | 0.31 | 0.18 | 0.20 | 0.24 | 0.24 | 0.23 | 0.22 | 0.22 |
| `Lb` m (ankle behind hip at toe-off) | 0.16 | 0.33 | 0.44 | 0.45 | 0.37 | 0.38 | 0.38 | 0.40 | 0.42 | 0.42 | 0.43 |
| `adv` m (ankle travel over the planted foot) | 0.145 | 0.145 | 0.145 | 0.145 | 0.145 | 0.145 | 0.145 | 0.14 | 0.12 | 0.10 | 0.10 |
| `strikePitch` (toes up +) | 0.20 | 0.26 | 0.30 | 0.30 | 0.14 | 0.10 | 0.08 | 0.06 | 0.00 | -0.05 | -0.08 |
| `offPitch` (heel up -) | -0.60 | -0.90 | -1.05 | -1.05 | -0.90 | -0.92 | -0.95 | -1.00 | -1.08 | -1.10 | -1.10 |
| `K1` m (ankle rise at swing 0.25) | 0.05 | 0.07 | 0.13 | 0.15 | 0.22 | 0.28 | 0.36 | 0.40 | 0.47 | 0.52 | 0.56 |
| `K2` m (ankle rise at swing 0.50) | 0.03 | 0.04 | 0.06 | 0.07 | 0.09 | 0.10 | 0.11 | 0.13 | 0.17 | 0.20 | 0.22 |
| `K3` m (ankle rise at swing 0.75) | 0.02 | 0.03 | 0.05 | 0.05 | 0.05 | 0.05 | 0.06 | 0.06 | 0.07 | 0.08 | 0.08 |
| `paw` m (reach past the landing point) | 0.00 | 0.01 | 0.02 | 0.03 | 0.04 | 0.05 | 0.06 | 0.07 | 0.09 | 0.10 | 0.11 |
| `width` m (ankle from the midline) | 0.095 | 0.09 | 0.085 | 0.08 | 0.07 | 0.065 | 0.06 | 0.055 | 0.05 | 0.045 | 0.045 |
| `Ar` m (run bounce amplitude) | 0 | 0 | 0 | 0 | 0.040 | 0.040 | 0.040 | 0.040 | 0.036 | 0.032 | 0.030 |
| `lean` (forward, whole body) | 0.00 | 0.02 | 0.035 | 0.05 | 0.08 | 0.10 | 0.12 | 0.14 | 0.18 | 0.21 | 0.24 |

Review round 1 lowered `K2`, `K3` and `paw` from 2.6 m/s up (section 21): with the ankle
still 0.30 m up as it passed under the hip the swing thigh rose to 85 degrees at a jog and
above the hip at a sprint.

Derived, never stored:

- Contact length `Lc = Lf + Lb + adv` (ground covered while one foot is planted).
- Duty factor `beta = Lc / (2 step)` (share of the cycle a foot is planted).
- Run weight `r = smoothstep(1.9, 2.6, vg)`; sprint weight `s = smoothstep(5.0, 7.65, vg)`.

What the table gives (checked numerically over 0.3 to 9 m/s in steps of 0.05: the reach
never exceeds `LEG_MAX` by more than 1 mm, which the pelvis clamp of section 7 absorbs):

| v | cadence steps/s | `Lc` | `beta` | contact s | flight per step s | knee at strike / mid-stance / toe-off (deg) |
|---|---|---|---|---|---|---|
| 0.7 | 1.35 | 0.685 | 0.66 | 0.98 | none (two feet down) | 29 / 19 / 38 |
| 1.4 | 1.89 | 0.885 | 0.60 | 0.63 | none | 18 / 11 / 13 |
| 1.9 | 2.21 | 0.905 | 0.53 | 0.48 | none | 21 / 2 to 8 / 14 |
| 2.6 | 2.65 | 0.695 | 0.35 | 0.27 | 0.11 | 15 / 51 / 13 |
| 4.25 | 2.95 | 0.765 | 0.27 | 0.18 | 0.16 | 17 / 51 / 28 |
| 7.65 | 4.20 | 0.740 | 0.20 | 0.10 | 0.14 | 30 / 48 / 24 |
| 9.0 | 4.50 | 0.750 | 0.19 | 0.08 | 0.14 | 33 / 48 / 22 |

`beta` crosses 0.5 near 2.05 m/s: below it there is always a foot on the ground (walk),
above it there is a flight phase (run). Nothing switches; the flight grows from zero.

Compatibility: `riderMesh.js` keeps exporting `stepLength`, `advanceGait`, `phaseLock`,
`stanceShape`, `footCycle`, `twoBoneAngles` (`tests/caller-contract.test.js` lists them).
`stepLength(v)` returns the table's `step`; `advanceGait(phi, v, dt)` keeps its meaning with
the new step; `stanceShape(v)` returns `{ reach: (Lf + Lb) / 2, stance: beta }`; `footCycle`
stays as a closed-form path for tests; `phaseLock` stays exported but is no longer called.
`tests/caller-gait.test.js` is updated to the new numbers.

## 5. Inputs and the clock

Per frame, on foot, before the pose:

- Ground travel. Borrow `createGroundSpeed` / `updateGroundSpeed` from branch
  `save/look/body` (`src/player/body/gait.js` there): root displacement per frame gives
  `ds` (metres this frame), `v` (m/s, smoothed 10/s), the travel direction in world and the
  components along and across the facing. Displacement faster than 20 m/s is a teleport and
  is ignored. This makes the storm push (which moves the position without touching
  `player.velocity`) step instead of slide. Check that piece with its own test before use.
- `vg`: the gait speed, `v` low-passed at 6/s. Tables read `vg`; the clock reads `ds`.
- `aLong`: acceleration along the travel direction, from `v`, low-passed at 5/s, clamped
  to -16..12 m/s^2. `yawRate`: root yaw rate, low-passed at 8/s, clamped to +-10 rad/s.
- `rise`: ground rise per metre along the travel direction, and `side`: rise per metre to
  the right, both from `ctx.world.normalAt` at the root (already sampled once a frame),
  low-passed at 6/s, clamped to +-0.8.
- `sand`: `ctx.state.player.surface === 'sand'`.

Clock: `Phi` in 0..1, `Phi += ds / (2 * step(vg) * kStep)` where `kStep` is the slope and
sand factor of section 10. Left foot strikes at `Phi = 0`, right at `Phi = 0.5`. A foot's own
cycle position is `u = frac(Phi + (side > 0 ? 0.5 : 0))`; it is planted for `u < beta`.
Keep the old `phi` (radians) as `Phi * 2 pi` for `posture.apply`.

Move weight `m`: 1 while `v > 0.25` or any foot is in SWING from a gait step, else easing to
0 at 8/s (section 9.2). While `ctx.debug.caller.preview` is set, `v` is `preview.speed`,
`Phi` advances with it, and `preview.phase` (0..1), when given, sets `Phi` outright (borrowed
from `save/look/body`; needed for repeatable captures).

## 6. Feet

### 6.1 Stance: world lock and roll

At strike the foot stores `lockX, lockZ` (world position of the heel contact point),
`lockYaw` (foot heading: travel direction plus toe-out of 0.12 at a walk, 0.07 at a run,
outward) and the ground height and normal there (section 11). While planted:

- Stance progress `sp` in 0..1: `sp = (Lf + 0.075 - zHeel) / Lc`, `zHeel` being the lock
  point's forward distance ahead of the hip joint this frame (rig space, along travel).
- Foot pitch: `strikePitch * (1 - smoothstep(0, 0.14, sp))` for the heel rocker, 0 while
  flat, then `offPitch * smoothstep(h0, 1, sp)` with `h0 = lerp(0.55, 0.42, r)` for the heel
  rise.
- Ankle from the pivot, in the foot's own vertical plane (x forward from the lock point,
  y up from the ground, `a = |pitch|`):
  - toes up (pitch >= 0, pivot on the heel): `x = 0.075 cos a - 0.08 sin a`, `y = 0.08 cos a + 0.075 sin a`;
  - heel up (pitch < 0, pivot on the ball): `x = 0.215 - 0.14 cos a + 0.08 sin a`, `y = 0.14 sin a + 0.08 cos a`.

  Both give `(0.075, 0.08)` when flat. This replaces the `pivot` term in `applyPose`, which
  only raised the ankle; the ankle must also travel forward over the planted foot (`adv`).
- The foot's yaw stays `lockYaw` in world; its tilt follows the stored ground normal
  (`footOrientation`), limited to 0.5 from level.

The foot leaves the ground (STANCE to SWING) when any of these holds, and not before 0.08 s
of stance: `u >= beta`; the hip-to-ankle distance would exceed `LEG_MAX` after the pelvis
clamp; the lock point is more than `Lb + 0.20` behind or 0.25 to the side of where the
closed form puts it; the foot's world yaw differs from the body's by more than 0.9. Early
lift does not touch `Phi`; the swing is simply longer. Never release a lock by snapping the
foot to the formula: the only way off the ground is a swing.

### 6.2 Swing

Swing progress `w = (u - uLift) / (1 - uLift)` (0 at lift, 1 when `u` wraps to 0). The path
is in rig space, starting at the ankle's rig position at lift `P0` and its pitch `th0`:

- Forward: with `peak = Lf + paw` and `wp = 0.82`,
  `z = P0.z + (peak - P0.z) * ease(w / wp)` for `w < wp`, where
  `ease(x) = e*e*(3 - 2e)`, `e = x^1.25` (the foot trails first, then swings through);
  `z = peak - paw * ((w - wp) / (1 - wp))^2` for `w >= wp` (the foot reaches past the
  landing point and comes back to meet the ground: no forward skid at the strike).
- Height above the standing ankle height: uniform Catmull-Rom through
  `[y0, K1, K2, K3, yStrike]` at `w = 0, 0.25, 0.5, 0.75, 1`, `y0` being the lift height
  from the roll and `yStrike` the ankle height the strike pitch gives (section 6.1), plus
  the ground-height difference between lift and landing points blended linearly in `w`.
  Never below the higher of the two ground heights plus 0.01.
- Pitch: from `th0` to `-lerp(0.9, 1.3, s)` at `w = 0.25` (sole turned up behind: this is
  what the camera behind sees), `-0.3` at `w = 0.6`, `strikePitch` by `w = 0.9`. Smoothstep
  between keys.
- Sideways: smoothstep from `P0.x` to `side * width`, plus an outward bow of 0.015 at
  mid-swing so the ankles never pass through each other, plus the turn shift of section 9.3.
- Each step varies: step length `+-3 percent`, width `+-0.008`, K-heights `+-6 percent`,
  from a hash of the step count (deterministic). Left and right use different hash seeds.

At `w = 1` the foot becomes STANCE and locks where it is. That is the foot strike: increment
`plants.count`, fill `plants` and `plants.log` exactly as now (`x, z, yaw, side, sprint`),
with `sprint = vg > 6.5`. Keep the rule that a foot landing within 0.28 m of its own last
print (pivoting on the spot) locks but reports no plant.

Swing ankle targets pass through the same two-bone solve (`solveLeg`). With the K table the
knee flexes about 55 degrees in mid-swing at a walk, about 105 at a jog and about 130 at a
sprint, the thigh reaching about 20, 35 and 55 degrees forward: the knee drive.

Knee direction: the pole in `solveLeg` stays forward with `side * 0.12` outward; add
`0.10 * r` more outward during swing so the folded shin clears the cloak.

### 6.3 What may move a planted foot

Only two things, both deliberate (section 10): the sink into soft sand, and the push-off
slip on sand. Nothing else. A reviewer overlaying two frames of the same stance must find
the boot on the same ripples.

### 6.4 Closed form

`gait.js` also provides the same motion as a pure function of `(Phi, vg)` in rig space
(`footPose(u, params, out)`: stance `zHeel = Lf + 0.075 - sp * Lc` with `sp = u / beta`,
swing from the nominal lift point). It drives previews (`ctx.debug.caller.preview`, where
the body does not travel) and the tests. On a straight run at constant speed the locked foot
and the closed form must agree within 1 cm (test).

## 7. Pelvis

Height, as an offset from `CONV.pelvisY` (`CH.pelY`), with `th = 4 pi (Phi - beta / 2)`
(`cos th = 1` at each mid-stance, `-1` halfway between):

    base = lerp(-0.018, -0.032, r)
    amp  = (1 - r) * 0.024 * clamp(step / 0.74, 0.5, 1.25)  -  r * Ar
    pelY = base + amp * cos(th)

Walking (`r = 0`): highest at mid-stance over a nearly straight leg, lowest when both feet
are down: about 4.8 cm peak to peak at 1.4 m/s. Running (`r = 1`): lowest at mid-stance
(about -7 cm, knee about 50 degrees), highest in mid-flight (about +1 cm): 8 cm peak to peak
at a jog, 6.4 at a sprint. The rise from toe-off to the top is about 3 cm, which is what
0.15 s of flight gives under gravity: the arc is the right size for the air time. Near
2.2 m/s the amplitude passes through zero: a flat, quick shuffle, which is what people do
at that speed.

Then the clamp (solved height): for each planted foot compute the highest pelvis offset at
which hip-to-ankle is `LEG_MAX`; `pelY` is the lower of the curve and those limits, minus
0.005. If the clamp bites for more than 3 frames running, a table value is wrong: log it
once under `ctx.debug`. Add `landY` (existing landing spring) and the lowest planted
`groundLocal` as now.

Other pelvis channels (all times `m`):

| Channel | Value |
|---|---|
| `pelYaw` | The hip of the swinging leg travels forward with it: amplitude `A` times `sin(2 pi (Phi - 0.02))`, signed so the right hip is ahead at right strike; `A` = 0.07 at 1.4 m/s, 0.10 at 1.9, 0.09 at 4.25, 0.12 at 7.65 (linear between). |
| `pelRoll` | Walk: the swing-side hip drops 0.045 at mid-stance. Run: 0.03. From the stance foot's `sp` (`sin(pi sp)`), signed by side. |
| `pelX` | Over the stance foot: 0.02 at a walk, 0.012 at a run, toward the planted side, peaking at mid-stance. |
| `pelZ` | From the lean, section 8. Remove the constant `-0.09 g m` and the constant `pelPitch -0.17 g m`. |

## 8. Trunk, head, arms

Lean (one scalar `leanT`, forward positive):

    leanT = lean(vg) + 0.022 * aLong + slopeLean (section 10) + wind lean (posture.js, unchanged)
    clamp to -0.22 .. 0.42

followed by a spring with natural frequency 9 rad/s and damping ratio 0.6 (about 10 percent
overshoot: the trunk rocks once when he stops). Distribution: `pelPitch = -0.40 lean`,
`spPitch = -0.33 lean`, `chPitch = -0.27 lean`, `pelZ = -0.30 * sin(lean)` (the hips ride
ahead of the feet as the body tips; feet are measured from the hip, so they follow), and the
head counters `0.60 lean` beyond the first 0.05 (`hdPitch`), so the eyes stay on the
horizon. At 7.65 m/s steady the trunk is 12 degrees forward; pushing off from a stand it
reaches about 12 degrees before the first foot lands; braking from a sprint it comes
upright and then 8 to 12 degrees back.

Counter-rotation: `chYaw = -1.25 * pelYaw` (shoulders turn against the hips; net about 3
degrees at a walk, 6 at a sprint, opposite in sign to the pelvis), `spYaw = -0.3 * pelYaw`.
`spRoll = -0.5 * pelRoll`, `chRoll = -0.3 * pelRoll` (shoulders stay near level over the
tilting pelvis). Twice a step the chest pitches `+-0.015 r` (nods forward at each landing).

Head stabilisation: `hdYaw -= 0.7 * (chYaw + spYaw + pelYaw)`,
`hdRoll -= 0.8 * (pelRoll + spRoll + chRoll)`, and the pitch counter above. The head keeps
90 percent of the pelvis' vertical travel (do not flatten it: a head on rails reads as a
puppet) but its facing and tilt stay within 0.035 of steady through a cycle. The camera look
(`headYaw`, `headPitchLook`) and the turn lead (section 9.3) are added after.

Arms, opposite the legs. `a = cos(2 pi (Phi - 0.04))` is +1 just after left strike, when the
right arm is furthest forward. Right arm uses `q = a`, left uses `q = -a`
(-1 back .. +1 forward):

| | 1.4 m/s | 1.9 | 2.6 | 4.25 | 7.65 | 9.0 |
|---|---|---|---|---|---|---|
| shoulder forward `F` | 0.32 | 0.40 | 0.45 | 0.55 | 0.95 | 1.00 |
| shoulder back `B` | 0.28 | 0.36 | 0.55 | 0.75 | 1.05 | 1.10 |
| elbow centre `E` | 0.25 | 0.35 | 0.95 | 1.35 | 1.45 | 1.45 |
| elbow, forward end `plus` | 0.15 | 0.18 | 0.20 | 0.20 | 0.25 | 0.25 |
| elbow, back end `minus` | 0.05 | 0.08 | 0.20 | 0.25 | 0.45 | 0.45 |

`shXp = q >= 0 ? F q : B q`; `elX = E + (q >= 0 ? plus * q : minus * q)` (the elbow closes
as the hand comes forward and opens as it goes back); `shXr` (out from the body) 0.08 at a
walk, 0.16 from 2.6 m/s; `shXy` (twist toward the midline) `0.25 * r * max(q, 0)`; wrist
`wrXp = 0.1 - 0.15 * q * r`. Below 0.7 m/s scale `F`, `B` by `v / 0.7`. With these the hand
at the back of a jog swing is about 0.10 m behind the shoulder line at hip height (behind
the hip seam), at a sprint 0.25 m behind; at the front of a jog swing it is in front of the
lower chest, at a sprint level with the chin, never crossing the midline. The storm brace
scaling (`1 - 0.7 B`) in `posture.js` still applies. Fingers: `curlBase` 0.3 at a walk to
0.55 at a sprint (loose fists).

Smoothing: gait-driven channels must reach the bones at full size. `applyPose` smooths every
channel below `SMOOTHED` at `CONV.smooth` (14/s), which at 4.2 steps/s removes about 25
percent of the arm swing and delays it 60 ms. Give the smoother a per-channel rate: 45/s for
the pelvis, spine, chest, head and arm channels while `m > 0.5`, 14/s otherwise (blend the
rate with `m`). Test: at 4.5 steps/s the smoothed arm channel keeps at least 92 percent of
its amplitude.

`armSwing` in `posture.js` is replaced by `armPose` in `gait.js`; the test
"arms swing opposite each other, more forward than back" in `tests/body-realism.test.js`
becomes "opposite each other; further back than forward from 2.6 m/s up; the hand passes
behind the hip line".

## 9. Starts, stops, turns (`player.js` and the gait)

### 9.1 Movement feel in `player.js`

Changed by `docs/notes/v2-play.md` part 3 (read that first; the figures below are the first version): paces are now
walk 1.85 (C), jog 4.1 (default), run 8.2 (Shift) m/s on rock, times 0.85 on sand (1.57 / 3.49 / 6.97); acceleration 6,
braking 8, planting for a call 14 m/s^2; the facing turns at most 5 rad/s standing and 2.5 at a run; walk and run are
two gait tables chosen by a latch (up at 2.2, down at 1.9 m/s), not one table over speed.

Top speeds, sand and water factors, the uphill slow-down, stamina, jump, gravity, slide and
ground follow stay exactly as they are (`WALK 5`, `SPRINT 9`). Three changes:

1. Acceleration on the ground is rate-limited instead of exponential: move `vel` toward the
   target by at most `rate * dt`, `rate = 10 m/s^2` when the target is faster or within 60
   degrees of the current velocity, `14 m/s^2` when braking or reversing. (In the air keep
   the present `2`; on a slide keep `2.5`.) Stand to 4.25 m/s takes 0.43 s; 7.65 m/s to a
   stand takes 0.55 s over 2.1 m; jog to a stand 0.30 s over 0.65 m.
2. Facing follows travel, with a turn-rate limit. Target yaw is the velocity direction while
   the speed is above 1.2 m/s, else the wish direction; with no input the yaw is left alone.
   Ease as now (`1 - exp(-12 dt)`), then clamp the change to `wMax * dt`,
   `wMax = lerp(10, 5, smoothstep(0, 7.65, speed))` rad/s. A reversal at a sprint therefore
   brakes facing forward, pivots as the speed passes through zero (0.3 s), and runs back.
3. `player:step` comes from the feet. Emit `player:step { surface, sprint, side, x, z, speed }`
   once per increment of `rider.plants.count` (the extra fields are additive; `audio.js`,
   `particles.js` and `footprints.js` read only `surface` and `sprint` today). Delete the
   distance counter (`stride`, `len`) and the `player:step` listener in `riderMesh.js` that
   calls `phaseLock`. Sound, prints, dust and boots now agree by construction.

`tools/playtest.mjs` stays valid: its walk step needs more than 4 m in 1.8 s (this gives
about 6.7 m) and reads speed from 0.6 s on (reached by 0.43 s); sprint must exceed 1.3
times walk. The comment in `tests/caller-motion.test.js` about yaw easing stays true (the
turn is now never faster than 10 rad/s, far below the cloth's `TURN_RATE_JUMP`). Run the
playtest once after this change and report it in the notes.

### 9.2 Start and stop in the gait

Start (idle to moving, `v` rising through 0.25): do not reset anything. Set `Phi` so that
the foot further back along the wish direction is at its toe-off (`u = beta`) and begins its
swing from where it stands; the other foot stays locked where it stands. The table makes the
first step short (0.3 to 0.5 m) and each next one longer. The acceleration term has the
trunk leaning before the first strike.

Stop (no input, `v` falling): step length shrinks with `vg`; the trunk comes back. When
`vg < 0.9` and `aLong < 0`: the foot in the air lands at its idle place (the wanted place
from `posture.js`, `feet[side].wz/.wx`) under the predicted stop point (root plus
`v^2 / 28` along travel); then, if the other foot is more than 0.12 m from its own idle
place, the idle stepper in `posture.js` (`POSTURE.stepErr`, `stepTime 0.32`,
`stepLift 0.045`) takes one closing step. `m` falls to 0 only when no foot is in a gait
swing. Arms ease to the hang over 0.4 s.

Landing from a jump: the existing `landY` spring; both feet lock where they land; if
moving, `Phi` is set so the rear foot swings first.

### 9.3 Turns

- Bank: roll into the turn `bank = clamp(0.6 * atan(v * yawRate / 9.81), -0.26, 0.26)`,
  split `pelRoll 0.4`, `spRoll 0.3`, `chRoll 0.3` (replaces `turnRoll` in `posture.js`).
- Head leads: `hdYaw += clamp(0.18 * yawRate, -0.4, 0.4)` (replaces the `0.12 * yr` term).
- Feet: landing points shift toward the inside of the turn by
  `clamp(0.04 * yawRate, -0.08, 0.08)` m; the outside step is longer because the lock is in
  world and the body is rotating. A planted foot keeps its world heading; past 0.9 of
  difference it lifts (section 6.1), so no foot ever spins on the ground.
- Turning on the spot (speed below 1.2): the idle stepper steps the feet round, one at a
  time, whenever the body yaw is more than 0.6 from a foot's heading.

## 10. Slopes and soft sand

Slope along travel (`rise`):

| | Uphill (`rise > 0`) | Downhill (`rise < 0`) |
|---|---|---|
| Step factor `kStep` | `clamp(1 - 0.9 rise, 0.6, 1)` (shorter, quicker) | `clamp(1 + 0.3 abs(rise), 1, 1.15)` |
| `slopeLean` | `+0.6 atan(rise)`, at most +0.25 | `-0.35 atan(abs(rise))`, at least -0.15 |
| Swing heights `K1..K3` | `* (1 + 0.6 rise)` | unchanged |
| `strikePitch` | `- 0.4 rise` (lands on the ball) | `+ 0.15 abs(rise)`, capped at 0.4 (heel digs) |
| `Lf` | `* (1 - 0.3 rise)` | `* (1 + 0.2 abs(rise))` |
| `base` pelvis | unchanged | `- 0.05 abs(rise)` (sits into the slope) |

`player.js` already slows him uphill (`speed / (1 + 1.4 rise)`), so on a dune face the
tables read a lower `vg` as well: the two together give a visibly shorter step and a higher
knee. Across a slope (`side`): each foot lands at its own ground height (section 11), so
the uphill knee bends more by itself; add `spRoll`, `chRoll` of
`clamp(0.25 atan(side), -0.12, 0.12)` toward the hill so the trunk stays plumb, and shift
`pelX` 0.02 toward the hill.

Soft sand (`sand` true):

- Sink: a planted foot's ground height goes down by `CONV.sandSink` (0.06, as `player.js`)
  times `smoothstep(0, 0.3, sp)`: it lands on the surface and settles in. (Today both feet
  are sunk at all times.) From `sp > 0.7` the ball sinks a further 0.02.
- Slip: from `sp = 0.7` to 1 the lock point moves back along travel by
  `(0.03 + 0.03 r) * (1 + 2 max(rise, 0))` m. This is the push in loose sand, and the only
  horizontal motion a planted foot may have.
- `kStep *= 0.94`; pelvis `base -= 0.01`; arm swing `* 1.1` (working harder).

Rock and pavement: no sink, no slip. Water (`surface === 'water'`): `K1..K3 * 1.6` below
2 m/s (lifting the feet out), `kStep *= 0.85`, arms out `shXr + 0.15`.

## 11. Foot placement on the terrain

- Ground under a foot: `groundY(x, z)` in `riderMesh.js` becomes the higher of
  `ctx.world.heightAt(x, z)` and `ctx.systems.scatter?.groundAt?.(x, z)` when that is more
  than 0.05 above it (the same rule as `player.js` `groundAt`, read-only, so boots stand on
  rock pavement and talus instead of inside it). The sand sink of section 10 goes on top.
- Sampled once at the strike (height and `normalAt`) and kept for the whole stance; the
  swing blends between the lift and landing heights. This replaces sampling both feet every
  frame: fewer height queries than today, and a planted foot no longer rides ripples as the
  rig-space target drifts.
- The landing height is not known until the strike; from `w = 0.6` on, predict the landing
  point (rig-space `Lf` ahead, carried forward by the root velocity for the remaining swing
  time) and sample it once at `w = 0.6` and again at the strike.
- The root (`player.position.y`) is the ground under the body on the player's own rule; the
  pelvis rides at `CONV.pelvisY + pelY + lowest planted groundLocal` as now, clamped by
  section 7 for both feet, so on a steep face the downhill leg is long and the uphill leg
  folded, and neither stretches.
- Limits: foot tilt to the ground normal at most 0.5; a landing point more than 0.45 above
  or below the root's ground is treated as 0.45 (a ledge), and the foot lifts early from it.
- On slopes steeper than the slide limit the existing slide layer (`slideW`) takes over and
  both feet lock under the slide pose as now.

## 12. Idle

Keep the weight shift and stepping of `posture.js`. Change:

- Neutral stance: `spPitch -0.03`, `chPitch -0.02`, `hdPitch +0.03`, `pelZ 0` (ears over
  shoulders over hips over ankles from the side; no sway-back). Knees unlocked: idle `pelY`
  -0.02 stays.
- Arms hang at the sides: `shXp 0.0` (right) and `0.03` (left), `elX 0.20` and `0.26`,
  `shXr 0.07`, hands beside the thigh seam, not in front of it.
- Breathing: `CH.breath` rate 0.22 Hz at rest. Exertion `E` (0..1) rises 0.25/s above
  6.5 m/s, 0.06/s between 2.6 and 6.5, falls 0.08/s otherwise. Rate `0.22 + 0.35 E` Hz,
  shoulders rise `0.004 + 0.007 E` m (`B.shoulderL/R.position.y`), `chPitch` swings
  `0.012 + 0.02 E`, `spPitch` opposite at half. After a long sprint he stands heaving for
  about 10 s. While moving, breathing is not shown (the gait owns the chest).
- Sway: `pelX` 4 mm at 0.3 Hz and `pelZ` 3 mm at 0.19 Hz (existing small term kept),
  fingers as now. Left and right timings differ (the rates above are not multiples).
- From behind at 5.5 m the breathing must move the shoulder line and the cloak yoke by at
  least 2 pixels at 1600 px width when `E > 0.5`.

## 13. Blending, with no pop

| From / to | Rule |
|---|---|
| Any speed to any speed | One model; tables read `vg` (6/s low-pass). No state switch between walk and run. |
| Idle to moving and back | Section 9.2: feet start from and end at locked places; `m` only gates the upper body, at 8/s. |
| Ground to air (`airW`) | Feet unlock at take-off and blend to the air layer; `Phi` keeps running so the legs keep cycling in a long drop. On landing both feet lock where they are. |
| Foot to mounting / riding (`mountW`, `rideW`) | Existing layers; all locks are dropped when `onFoot` goes false, and set fresh on dismount. |
| Slide (`slideW`) | Existing layer over the ground layer. |
| Horn (`hornW`), strap gesture, storm brace | Existing; they blend over the arm channels after the gait writes them. |
| Teleport (`player:teleport`), `game:start` | Drop locks, set feet to the idle places, zero `aLong`, `yawRate`, the lean spring. |

Every hand-over is a continuous function or a foot swing. Test: stepping the full pose
through each transition at 60 Hz, no channel changes by more than 0.12 in a frame and no
ankle target moves more than 0.09 m in a frame (0.16 m in swing at a sprint).

## 14. The cloak (`cloth.js`)

The cloth is already simulated in world space from pins on the yoke with body capsules;
most of what is missing is that the body under it does not move. With this spec the pins
rise and fall 6 to 8 cm a step, the chest turns and the arms swing, and that drives it.
Required results and the changes allowed to get them:

1. Step wave. At a jog the hem must rise and fall at step frequency, lagging the yoke by a
   quarter to half a cycle, at least 6 cm peak to peak; from the side the cloak shows a
   shallow S, not a board. If the present parameters damp it out, tune only
   `CLOAK_PARAMS.damp`, `bendK`, `bend2K`, `cDrag`, `dragPow` and report each change.
2. Lift. Mean angle of the back panel from vertical: under 8 degrees at 1.4 m/s, 15 to 25
   at 4.25, 35 to 50 at 7.65 (`tests/caller-motion.test.js` has 10 to 15 and 35 to 55 for
   the two game speeds; change the first band to 15 to 25 only if a capture needs it).
3. Legs. The shin capsules (`CAPSULE.shinL/R`, filled in `fillColliders`) end at the heel
   point (ankle-local `(0, -0.06, 0.075)`), not at the ankle, so the heel that now kicks up
   behind pushes the cloak out instead of passing through it. No new capsule slot.
4. Arms. `CAPSULE.armL/R` and `foreL/R` stay; with the elbows now passing behind the trunk
   the cloak edge must ride over the forearm on the back swing. From behind the elbows show
   outside the cloak silhouette at a run.
5. Stops and turns. With 14 m/s^2 braking the cloth swings forward and settles; it must
   not wrap past the frontal plane (`SEPARATION.cloakLo`) by more than 0.05 m and no
   rendered vertex may be inside the torso or thigh capsules. Extend the existing test
   "keeps cloak and sash apart through a run, a hard stop and a reversal" with the new
   braking profile and a check of the capsule depth.
6. The lean. With the trunk 7 to 12 degrees forward the cloak hangs clear of the back at
   the hem; check the hem does not cut the calves from the side at a sprint.
7. The sash tail (`SASH_PARAMS`) needs no change; check it after the hips start turning.

`CLOTH_BUDGET` and every export stay as they are.

## 15. Hooks other tracks will ask for

`v2-callride` needs a stomp pose on foot and a two-handed rein grip while riding. Leave room
so their request is small:

- `rider.setOverlay(fn | null)`: `fn(target, CH, dt, info)` is called in `computePose` after
  the mount layer and before the `gndL/gndR` weights, and may write any channel. If it sets
  `info.freeFoot` to -1 or 1, that foot's lock is released and its
  `fXx / fXy / fXz / toeX` channels are used as given (a raised and driven foot); when
  `info.freeFoot` returns to 0 the foot locks where it comes down and reports a plant with
  `plants.stomp = true`.
- `rider.setHandTargets(left | null, right | null)`: world points; each given hand is placed
  by the two-bone arm solve already used in `placeHorn`, weight `gripW`.

These two entry points are the whole surface; the poses themselves belong to `v2-callride`.

## 16. Quality tiers and cost

The gait is scalar arithmetic on about 40 channels; the legs were already solved every
frame. Height queries go down (once per strike and once per swing, not twice per frame).

| | Low | Medium | High / Ultra |
|---|---|---|---|
| Phase, tables, foot locks, roll, swing, pelvis solve, lean, arms, head, breathing | yes | yes | yes |
| Per-foot ground height at strike | yes | yes | yes |
| Per-foot ground normal (foot tilt) | the root's normal for both feet | yes | yes |
| Landing prediction sample at `w = 0.6` | no (strike only) | yes | yes |
| Sand sink ramp and push-off slip | sink only | yes | yes |
| Per-step variation | yes | yes | yes |
| Cloth | `CLOTH_BUDGET` unchanged | unchanged | unchanged |

Distance: beyond 25 m (`lodFar`) skip the foot roll (flat foot, lift by height only) and the
per-foot normals; beyond 60 m compute the pose every other frame with doubled `dt`.

Rules: no allocation per frame (all scratch objects created once in `createRiderMesh` /
`createPosture`; tables are module constants; functions fill `out` arguments); no closures
created in `update`. Budget: `rider.stats.pose` on Low must not rise by more than 0.03 ms
and the Low frame time in `npm run perf -- --presets low --scenes dunes --repeat 3` must not
rise beyond noise; run it before the first code change and after the last and put both
tables in the notes, with `npm run perf -- --cpu --presets low,high --scenes dunes`.

## 17. Views and pass / fail

`tools/views/v2-motion.json` holds 83 views in 13 sequences. Each view replays the same run
from a teleport and freezes the player system at a fixed simulation time, so frame `i + 1`
is a fixed time after frame `i` whatever the frame rate. Capture a sequence with
`npm run shots -- v2m-jog-side-0 v2m-jog-side-1 ...` (one browser at a time; about 30 s a
frame on a busy machine; naming no view runs every view in the project). The first frame of
a run may still show the region title card. Open every frame, in order.

| Sequence (frames, spacing) | Pass, visible in the frames |
|---|---|
| `v2m-walk-side-0..7` (90 ms, 1.4 m/s) | A frame with the front leg nearly straight, heel down and toes up, the rear foot on its toes. A frame with both feet on the ground about 0.7 m apart. A mid-stance frame with one straight leg under the hip and the other knee bent about 55 degrees passing it. Head highest in the mid-stance frame, lowest in the two-feet frame. One hand ahead of the hip, the other behind it. |
| `v2m-jog-side-0..7` (50 ms, 4.25 m/s) | At least one frame with both feet clear of the ground. A frame with the rear shin at or above horizontal and the heel within 10 cm of the other knee's height. A frame with the front thigh about 35 degrees forward. The planted leg bent about 50 degrees in mid-stance and nearly straight at toe-off. Trunk about 7 degrees forward in every frame. One hand in front of the lower chest while the other is behind the hip seam. Belt line 6 to 9 cm higher in the flight frame than in mid-stance. |
| `v2m-sprint-side-0..7` (40 ms, 7.65 m/s) | Two or more frames in flight. Rear heel close under the seat in one frame; front thigh about 55 degrees in another. Trunk about 12 degrees forward. Front hand at chin height, back hand clearly behind the hip with the elbow high. Feet up to about 1 m apart in flight. |
| `v2m-walk-back-0..4`, `v2m-jog-back-0..5`, `v2m-sprint-back-0..5` | The head and shoulder line rise and fall between frames (run). The shoulders turn: one shoulder nearer the camera, then the other. An elbow shows outside the cloak on alternate sides at a run. The sole of the rear boot faces the camera in at least one run frame. The cloak hem moves up and down and side to side with the steps and is never a still tent. Boot tracks about 9 cm (walk) to 5 cm (sprint) either side of a line. |
| `v2m-start-side-0..7` (80 ms) | Trunk tipped forward before the first foot lands. First step visibly shorter than the third. No frame at full stride before 0.3 s. |
| `v2m-stop-side-0..7` (90 ms, from a sprint) | Still moving at 0.27 s and stopped by about 0.6 s. Trunk upright then leaning back with a leg braced ahead. Two or three shortening steps. A last closing step. No frame with feet together before 0.5 s. Cloak swings forward but stays behind the hips. |
| `v2m-turn-34-0..7` (90 ms, sprint then reverse) | Braking frames facing the old way; one pivot frame with a planted foot and the body leaning into the turn; then leaning the new way with a short first step. Legs never cross through each other. Cloak never in front of the chest. |
| `v2m-idle-side-0..3`, `v2m-idle-back-0..3` (2.5 s) | Plumb from the side; hands at the thigh seam; a weight shift between frames; after a sprint the shoulder line differs between frames (breathing). |
| `v2m-up-side-0..5`, `v2m-up-back-0..3` (dune face) | Steps visibly shorter than on the flat, trunk further forward, the uphill knee more bent, each sole lying on the slope, no toe or heel under the sand surface beyond the sink, hands still swinging. |

In every sequence (the sliding check): pick two frames in which the same foot is planted;
the boot sits on the same ripples of sand in both. Only the last 30 percent of a stance on
sand may show the 3 to 6 cm push-off slip.

Also run the existing `caller-run-side`, `caller-run-34`, `caller-run-back`,
`caller-walk-side`, `caller-turn`, `caller-stop`, `caller-game-cam`, `caller-slope`,
`caller-prints`, `caller-prints-start`, `body-jog-side`, `body-sprint-side`,
`body-prints-jog` and `caller-ride`, `caller-horn` (the last two must be unchanged).
`caller-prints` and `body-prints-jog`: prints alternate left and right, spaced by the step
length for the speed, each under where a boot was, none doubled.

## 18. Tests (Vitest)

`tests/v2-motion.test.js` (new) and edits to `tests/caller-gait.test.js`,
`tests/body-realism.test.js`, `tests/caller-motion.test.js`:

1. Tables: monotone `step`; `beta > 0.5` below 1.9 m/s and `< 0.5` above 2.3; cadence
   between 1.3 and 4.6 steps/s; `Lc`, flight time and contact time as section 4 within 2 percent.
2. Reach: for speeds 0.3 to 9 in steps of 0.05 and `u` over the cycle, the closed-form
   ankle is never further than `LEG_MAX + 0.002` from the hip with the pelvis curve.
3. No slide: drive the foot state machine along a straight line at 1.4, 4.25, 7.65 and 9
   m/s, on an S-curve, through a start, a stop and a reversal, at 30, 60 and 144 Hz and
   with jittered `dt`; while planted, a foot's world point moves 0 (rock) or only the
   specified slip (sand). Locked and closed-form feet agree within 1 cm on the straight.
4. Flight: at 4.25 and 7.65 m/s there are instants with neither foot planted; at 1.4 m/s
   there is none and there are instants with both.
5. Pelvis: highest at mid-stance at 1.4 m/s; lowest at mid-stance and highest in flight at
   4.25; peak to peak within 15 percent of section 7.
6. Arms: opposite phase; right arm forward at left strike; hand behind the hip line at the
   back of the swing from 2.6 m/s; amplitude kept through the smoother.
7. Continuity (section 13) through every transition and through a sweep of speed 0 to 9 to
   0 over 6 s.
8. Step events: one `plants.count` increment per strike; spacing equals `step(v)` within
   4 percent on the straight; sides alternate.
9. Slope and sand factors of section 10; foot height on a tilted plane equals the plane.
10. `player.js` kinematics as pure helpers (`approachVelocity`, `approachYaw`, exported for
    the test): times and distances of section 9.1 within 5 percent.
11. Determinism: same inputs, same pose; no `NaN` for `dt = 0`, `dt = 0.1`, speed 0, 30.

`npm test` and `npm run build` pass before every commit.

## 19. Traps

- Foot sliding. Never write a planted foot from a formula; never release a lock except into
  a swing; never let `player:step` or any other clock pull the phase. Smoothing must not
  touch the foot channels (they are already outside `SMOOTHED`; keep it so).
- Knee pop. The two-bone solve snaps when the target reaches full length. Keep every target
  within `LEG_MAX`; clamp the pelvis, not the foot. Keep the knee pole continuous (no sign
  flip when the ankle passes under the hip).
- The bent-knee shuffle returning. If the pelvis clamp bites all the time the legs stay
  bent: fix the table, do not lower the pelvis.
- Over-animation. Shoulders, hips and head move a few degrees. If a reviewer notices the
  hips swinging before the legs, halve it. No bounce at a walk beyond 5 cm.
- Robotic symmetry. Keep the per-step variation, the unequal idle rates, the 4 percent
  arm lag; left and right must not be mirror images in time.
- Floating. At 4.25 m/s the flight is 0.16 s; if it reads as drifting, raise `Lb` and `Lf`
  together (longer contact) before touching cadence.
- Head on rails, or head bobbling: keep the vertical travel, remove yaw and roll.
- Cloak clipping: the heel through the back panel, elbows through the side edges, the cloak
  thrown forward at a stop. Check items 3 to 5 of section 14 in the stop and turn frames.
- Frame rate. Everything is driven by `ds` and `dt` with exponential or spring easing;
  test at 30 and 144 Hz. `dt` is capped by the loop; a long frame must not launch a foot.
- Low end. No per-frame allocation; Low must not get slower.
- Riding and the horn must look exactly as before; all foot locks are off when not on foot.
- Originality: the motion is built from these numbers only; the costume is unchanged.

## 20. Order of work (commit after each, tests and build green)

1. `body/gait.js` tables, closed form, tests 1, 2, 4, 5, 11. Perf baseline recorded.
2. Foot state machine and world lock, roll, swing, terrain sampling; tests 3, 8, 9.
   Captures `v2m-jog-side`, `v2m-sprint-side`, `v2m-walk-side`.
3. Pelvis solve, lean, counter-rotation, head, arms, smoother rates; tests 5, 6, 7. Same
   captures plus the three back sequences.
4. `player.js` feel and `player:step` from the feet; test 10; playtest; captures start,
   stop, turn, prints.
5. Slopes and sand; captures `v2m-up-*`, `caller-slope`.
6. Idle and breathing; captures idle.
7. Cloak checks and capsule change; `tests/caller-motion.test.js`; all sequences again.
8. Quality gates, perf after, `docs/notes/v2-motion.md` (what was built, every edit in
   another owner's file with lines, numbers changed from this spec and why, what is left).

## 21. Review round 1 (changes to the sections above)

A reviewer drove the player at a fixed time step and probed the bones. What changed, with the
section it overrides; numbers are the ones in the code.

- **Travel direction (5).** `updateGroundSpeed` rotates the travel direction toward this
  frame's travel by `atan2(cross, dot) * (1 - exp(-14 dt))`; if the new travel is more than
  90 degrees off (`dot < 0`) it snaps. The old lerp-then-normalise of the unit vector could
  not pass through zero: a reversal trailed for 1.3 to 1.7 s, on an exact axis for ever.
- **Reversal (9.2).** A travel frame that turns more than 0.3 rad in one frame re-bases the
  swings (their paths are written in it) and restarts the clock as a start does
  (`startPhase`). A start also takes a foot already in swing (an idle step, a pivot) as
  its first gait swing, and the planted foot keeps its stance (at most half way through it).
  Placement steps (behind, aside, twisted) wait for the other foot to be down.
- **Stops (9.2).** `player.js` writes the target velocity into `rider.wish`; the rider sets
  `stop` when the wish along the travel is under 0.3 m/s and the wish is nothing or more
  than about 150 degrees off, and `vStop` to the body's own speed. While stopping, a foot in
  a clock swing becomes a timed braking step: 0.18 to 0.12 s with the other foot down, never
  after that foot runs out of reach; with both up the foot further on lands first in 0.05 to
  0.1 s and the other 0.14 s after it. A braking step lands heel first (pitch 0.18) ahead of
  the hip by `min(0.3, v^2 / 28)` m. A planted foot steps only while the other holds and
  only if it would end more than 0.2 behind the hip's stop point (or out of reach). Gait
  activity reads `min(v, vStop + 0.15)` (the measured speed lags 0.1 s).
- **Coarse frames (6.3, 7).** Lift is tested ahead: the clock with half this frame's
  advance added (the stance ends centred on its frame), the reach with the hip moved on by
  `v dt`; out of reach means more than 3 cm of drop (5 cm while the other foot is up).
  The pelvis offset the feet are given was read on the clock before this frame's advance;
  `updateFeet` moves it on with the curve and returns the change in `pelD`, which riderMesh adds to the pelvis channel. In the clamp, a
  foot past 0.7 of its stance that would need more than 2 cm of drop is lifted
  (`liftFoot`) instead, and the remaining drop is rate-limited to 0.6 m/s. The debug log
  `motionClamp` now fires above 3 cm (the walk asks for full reach at mid-stance).
- **Arms and shoulders (8).** Phase advance `armShift(r, beta) = r * (0.61 - beta)` cycles:
  none at a walk, about 0.34 at a jog and 0.41 at a sprint, which puts the forward extreme of
  each arm with the opposite thigh's forward peak (closed form within 0.03 cycle). The
  chest yaw takes the same advance.
- **Walk (4, 7).** Pelvis base `lerp(-0.014, -0.02, r)` (was -0.018 to -0.032): the vault
  asks for the leg's full reach at mid-stance and the clamp holds it at `LEG.max`, about
  12 degrees of knee. Sand no longer lowers the base (-0.01 removed); the pelvis stands on
  the lowest planted foot already. Below 1.9 m/s the swing never rises above
  `max(y0, K1)`. A foot leaving sand starts its swing at its sunk height and the swing
  floor eases in over the first fifth of the swing (it popped up 6 cm at every toe-off).
- **Slopes (10).** Uphill: `kStep = clamp(1 - 0.9 rise, 0.85, 1)` (floor was 0.6) and the
  run bounce scaled by it. Downhill (a = -rise): `kStep = clamp(1 - 0.3 a, 0.85, 1)` (was
  up to 1.15), K1 to K3 times `max(0.4, 1 - 0.8 a)`, `Lb` times `max(0.5, 1 - 0.5 a)`, lean
  back up to -0.22. The landing ground is guessed when the swing starts (ahead by the
  swing's travel) and refined at w 0.6 on Medium and High; the swing floor uses the higher
  ground only for the first 0.3 of the swing.
- **Views (17).** Every `v2m-*` sequence steps the player at a fixed 1/60 s inside the view
  script up to its frame time, then freezes; flat sequences moved to clear sand; settle 6 s.
  New: `v2m-down-steep-side-0..7`, `v2m-down-steep-back-0..5` (grade about 0.53) and
  `v2m-down-mod-side-0..7`, `v2m-down-mod-back-0..5` (about 0.29).
- **Tests (18).** `tests/v2-motion.test.js`, block "review round 1": reversal on an exact
  axis, strikes ahead after a reversal (30, 60, 144 Hz, rock and sand), a foot down through
  every braking frame below 3 m/s and no swing foot held up after the stop, no clamp jump
  over 20 s at 20, 30 and 60 Hz, arm and thigh peaks within 0.06 cycle and the thigh under
  45 / 58 degrees, the walk's mid-stance knee under 15 degrees on both sides with a swing
  rise under 0.16 m, no jump at a sand toe-off, and the swing ankle 0.25 m under the hip
  down a 0.5 grade.


## 22. Review round 2 (changes to the sections above)

- **Ground for a foot (11).** `footGroundClamp(h, rootY, d)`: a ground more than
  `0.45 + min(1.2, 0.8 d)` m from the root's (d = horizontal distance from the root) is a
  ledge or the bed under water and is clamped; a slope is not. With a flat 0.45 m band a
  landing guess 1.2 m up a 0.53 grade was clamped into the sand (the swing foot ran under the
  slope for four frames, then jumped 20 to 30 cm when the guess was refined), and down a dune
  the guess sat 0.5 m too high (the sprint's heel kick reached the hip).
- **Swing ground (6.2).** The landing guess refined at w 0.6 is blended in over w 0.6 to
  0.85 (the first guess is kept). The swing sole (heel and ball; the toes bend) is kept
  1.2 cm above the real ground under the ankle, through the plane of the foot's ground normal:
  sampled every frame on High and Medium, on Low at w 0.3 and 0.6 as an offset from the
  planned ground eased at 20/s. The floor that held the foot over the higher of take-off and
  landing ground early in the swing is gone (up a slope it lifted the foot to the landing's
  height at once). A swing foot turns from the take-off normal to the landing normal over
  w 0.3 to 0.9 (riderMesh poses a swing foot on that normal) and its path ends at the resting
  ankle height over the landing plane (`restGap`), so the strike is continuous with the stance.
  `lockAt` inverts the ankle on the foot's plane.
- **Downhill (10).** K's scale by `max(0.35, 1 - (0.8 + 0.3 r) a)`; from a 0.1 grade
  (fully at 0.25) the heel kick K1 is at most 0.24 m.
- **Uphill (10).** `kStep` floor 0.7 (was 0.85): about 0.62 m steps at 2.4 m/s on a 0.53
  sand grade, 4 steps a second. K1 scales by `max(0.45, 1 - rise)` (the heel kick), K2 and K3
  by `1 + 0.6 rise`. Under 3.5 m/s on a climb over 0.15 to 0.3 the contact length rises to
  1.1 step (duty factor 0.55: no flight). From 0.1 to 0.4 the stance shifts forward (`Lb` to
  at most 0.2 m, `Lf` takes the rest: behind, the slope falls out of reach). Pelvis base
  `-0.06 * smooth(0.1, 0.5, rise)` (knees bent) and the heel rise starts 0.25 of the stance
  earlier (`P.hRise`). In riderMesh, climbing, a planted foot behind the hip is measured
  from the slope through the root for the pelvis' lowest-foot rule (the pelvis sank 14 cm
  onto the rear foot at every step).
- **Reversal restart (9.2).** A start or restart on a travel-frame jump under 3 m/s makes
  the rear foot's first step a 0.2 s timed step landing `clamp(0.12 + 0.2 v, 0.12, 0.35)` m
  ahead of its idle place; for 0.6 s after it a planted foot does not leave while the other
  is up unless the hip would drop more than 10 cm.
