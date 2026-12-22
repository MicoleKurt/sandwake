# v2 Call and Ride: the stomping call and the two hooked reins

Track `v2-callride`, branch `v2/callride`, base `720669f`. This is a specification: no game
code is written in this step. It covers two requests: a stomp that
calls the Waker, and a ride that visibly shows two attached hooks.

**Originality, said first.** Both pieces are our own designs, built from the Caller's
existing costume and the Waker's existing ring anatomy, with their own names, shapes and
colours. The call is done with the body only: no device, stake or tool. The riding rig is a
pair of **anchor hooks** with **reins**: short forged hooks that stay set in a ring groove
while the Caller stands behind them and holds two braided lines, the way a charioteer holds
long reins. The hooks only anchor the rider. They do not open, lift or pry anything on the
animal, and steering is never explained that way: the Waker answers a pull on a rein as a
horse does. The two words banned by the project brief are not used in code, comments,
commit messages, wording or docs, and nothing here takes a name, prop shape, costume or
shot from any film, book or game.

Contents: 0 facts read from the code; A the stomping call; B the anchor hooks and reins;
C riding camera; D hooks in other tracks' files; E quality tiers and cost; F views with
pass/fail; G tests; H play-test steps; I traps; J wording; K build order.

---

## 0. Facts read from the code (what the design stands on)

| Fact | Where | Value |
| --- | --- | --- |
| Call hold time | `src/game/ride.js` `HORN_TIME` | 1.8 s, cooldown 20 s ok / 3 s failed |
| Phases | `createRideMachine()` | `foot`, `horn`, `waiting`, `mounting`, `riding`, `dismounting` |
| Events | same | `horn:start`, `horn:cancel`, `horn:sound {ok, reason}`, `ride:mount:start`, `ride:mount:done`, `ride:dismount`; internal `_summon`, `_recall`, `_dismounted` |
| Mount | `MOUNT_TIME`, `FLIGHT_T0` | 2.6 s: cast 0 to 0.25, tug 0.25 to 0.4, Bezier flight 0.4 to 2.6 |
| Dismount | `DISMOUNT_TIME` | 1.4 s slide to `saddle + right * DISMOUNT_OUT` |
| Today's line | `ride.js` `updateTetherMesh` | one 16-point camera-facing ribbon, 4 cm, floor 1.3 px, straight chord with a parabolic sag (it passes through the body when thrown from beside the flank) |
| Saddle | `wormSim.js` | `WORM.SADDLE_S = 76`, `bodyRadius(76) = 19 m`, `state.saddle = spine + saddleUp * 0.94 R` |
| Ring grooves near the saddle | `wormMesh.js` `ringLayout()` seed 11 | harness groove `SAIL.groove = 74.26` (1.74 m ahead of the saddle, already holds the strap); the next groove ahead is at `s = 70.11` (5.89 m ahead); grooves are 0.34 m wide here and up to 1.24 m below the band crown at the centre |
| Saddle pad | `wormMesh.js` `buildRigGeometry` | 2.8 x 2.6 m from s = 74.86 to 77.66: the saddle point is mid-pad |
| Rider on the saddle | `riderMesh.js` ride layer | a braced kneel, both fists on two short strands from a saddle ring (`ropeL`/`ropeR` bones, `ROPE_ANCHOR (0, 0.03, -0.66)`) |
| Rig space | `riderMesh.js` | figure faces -z, +x is the right side, origin on the ground or saddle surface |
| Pose channels | `riderMesh.js` `CH` | `pelX pelY pelZ pelPitch pelYaw pelRoll spPitch spYaw spRoll chPitch chYaw chRoll nkPitch hdPitch hdYaw hdRoll shLp shLr shLy elL wrLp wrLr shRp shRr shRy elR wrRp wrRr breath fLx fLy fLz fRx fRy fRz toeL toeR gndL gndR` |
| Channel signs (from existing layers) | slide, horn, ride, mount layers | `spPitch`, `pelPitch` negative = forward; `hdPitch` positive = head up; `sh?p` positive = arm forward and up (2.4 = overhead); `sh?r` positive = arm out from the side; `el?` positive = bend; `f?z` negative = foot forward; `f?y` = sole height above the ground under that foot; `toe?` negative = toes down, positive = toes up (heel first) |
| Feet | `applyPose` | each foot target is `groundLocal + ankleH + f?y`, ground sampled under that foot while `gnd? = 1`; plants are only logged while `speed > 0.35`, so a standing stomp leaves no print by itself |
| Walking while F is held | `player.js` | nothing stops it today: the Caller can walk with the horn at the lips |
| Riding camera | `camera.js` `updateRide` | 64 to 74 m behind the saddle, 24 to 21 degrees up, FOV 60 to 80, wheel `ride.zoom` 0 to 1 in steps of 0.25 |
| Rider size at that camera | capture `ride-cruise` at 1600 x 900 | the kneeling Caller is about 15 px tall and the handhold strands are invisible: nothing a line or a hook could read against |
| Particles | `fx/particles.js` | `emit(type, position, velocity, opts)`, `register(type, def)`, budget from `ctx.quality.particleBudget` |
| Prints | `player/footprints.js` | `ctx.systems.footprints.stamp(x, z, yaw, side, sprint)`, multiply blend, strength 1.3 when `sprint` |
| Camera shake | `camera.js` | `ctx.systems.camera.shake(amount)`: trauma, amplitude `trauma^2 * 0.35 m`, 1 s decay |
| Sound | `audio.js`, `synths.js` | `horn:start` plays `hornCharge`, `horn:sound` plays `horn` or `hornFail`, `worm:summoned` plays `reply` 1.2 s plus the travel time later, `ride:mount:start` plays `tether` |
| Groove glow | `wormMesh.js` line 1224 | lights on every `horn:sound`, also a failed one (existing fault, see D) |
| Views | `tools/shots.mjs` | a view is `{name, x, z, time, yaw, pitch, js, settle}`; one capture per view |

Faults that exist today and that this work removes: the thrown line passes through the
Waker's flank; the rider cannot be seen at the riding camera; F can be held while walking.

---

## A. Summon by stomping

### A.1 The act

Hold **F** on foot. The Caller stops, sets the feet wide, lifts the right knee high and
drives the heel into the sand, three times, one stomp every 0.6 s. Arms are out for balance
and drop with each blow; the cloak jolts with the pelvis. The third stomp is the call.
Releasing before it cancels. The same right foot stomps each time: alternating feet reads as
marching on the spot, which is the awkward look the owner wants gone.

The bone horn stays slung on the back as costume. It is never raised and makes no sound.

### A.2 Timing against the states and events

`HORN_TIME` stays 1.8 s, and the phase name `horn` and the three `horn:*` events stay, so
the tutorial, HUD ring, audio wiring, groove glow and play-test hooks keep working.

New exported constant in `src/game/ride.js`: `STOMP_TIMES = [0.6, 1.2, 1.8]`.
New additive event, emitted by the machine: `call:stomp { n, ok }` with `n` 1 to 3.

| Phase time | Machine (`ride.js`) | Body (`src/call/stompPose.js`) | Effects (`src/call/`) |
| --- | --- | --- | --- |
| 0 | `horn:start` (only when `inp.grounded`) | feet widen 0 to 0.18 s, arms rise | HUD prompt "Stomping", hold ring starts |
| 0.15 to 0.42 | | right knee lifts to the peak | |
| 0.42 to 0.48 | | hang at the peak, arms highest | |
| 0.48 to 0.60 | | heel driven down | |
| 0.60 | `call:stomp {n:1, ok}` | impact, body compresses 0.11 m | thud, dust burst, print, ring to 15 m, camera nudge |
| 0.60 to 1.20 | | recover, lift, hang, drive | |
| 1.20 | `call:stomp {n:2, ok}` | impact | thud, dust, deeper bowl, ring to 18 m, nudge |
| 1.20 to 1.80 | | bigger wind-up (peak 0.52 m) | |
| 1.80 | `call:stomp {n:3, ok}` then `horn:sound {ok, reason}`, then `_summon` or `_recall` | hardest impact, compress 0.15 m | deep thud, large dust, deepest bowl, ring to 30 m, nudge |
| 1.80 to 2.30 | phase is already `waiting` (or back to `foot` on a failed call) | recovery: the foot stays planted, the body rises, arms settle (the pose plays this out by itself over 0.5 s) | ring still travelling until 3.6 s |
| about 4.5 | `worm:summoned` fires at 1.8 s; the existing `reply` voice sounds 1.2 s plus distance/343 s later | | answer tremor (A.7) |
| release before 1.8 | `horn:cancel`, back to `returnPhase` | the raised foot is set down gently in 0.25 s, no impact | nothing; stomps already made keep their rings |

Rules in the machine:

- `ok` on stomps 1 and 2 is a cheap look-ahead (`inp.surface` is sand or salt and no
  cooldown) so the effects can already answer "this ground carries nothing" on rock. The
  full `hornResult` (with the `rockDistance` ring search) still runs once, on the frame the
  third stomp lands, exactly as today.
- Stomps are emitted by crossing `STOMP_TIMES[i]` (`while (state.stomps < 2 && state.t >=
  STOMP_TIMES[state.stomps])`), so a long frame cannot skip one.
- `RideInput` gains `grounded: boolean`. The call starts only on the ground, and leaving
  the ground during `horn` cancels it (`horn:cancel`).
- A second call while the Waker approaches still recalls it: unchanged.
- The system writes `ride.t = machine.state.t` every frame (additive field on
  `ctx.state.ride`) so the pose and the rig read one clock.

### A.3 The pose, as numbers

File `src/call/stompPose.js`, pure and allocation-free:
`stompPose(t, held, out)` fills a small fixed object and
`applyStompPose(layer, CH, w)` blends it into the ground layer with
`layer[k] += (v - layer[k]) * w`. `w` rises over 0.18 s when the phase is `horn` and falls
over 0.5 s after it ends. One stomp cycle is 0.6 s; `u` is the cycle phase 0 to 1 with the
impact at `u = 1`.

Foot height curve of the right foot, `H` = 0.42 m (stomps 1 and 2) or 0.52 m (stomp 3):

- `u` 0 to 0.25: planted (0). In the first cycle the stance widens here.
- `u` 0.25 to 0.70: lift, `H * easeOutCubic((u - 0.25) / 0.45)`.
- `u` 0.70 to 0.80: hang at `H`.
- `u` 0.80 to 1.00: drive, `H * (1 - x * x)` with `x = (u - 0.8) / 0.2`: it accelerates into
  the ground and arrives at 7 m/s (8.7 m/s on the third).
- At impact the sole goes 0.03 m into sand (0.04 on the third), 0 on rock, and returns to 0
  over 0.2 s. Never deeper: see trap I.1.

Channel targets (radians and metres; "base" is held for the whole act, the others are
blended by the curves named; left = stance leg, right = stomping leg):

| Channel | Base stance | Knee at the peak | Impact (decays over 0.22 s) |
| --- | --- | --- | --- |
| `fLx` / `fRx` | -0.21 / +0.21 (0.42 m apart) | same | same |
| `fLz` / `fRz` | +0.03 / -0.04 | `fRz` -0.12 | `fRz` -0.04 |
| `fRy` | 0 | `H` | -0.03 (sand) |
| `toeR` | 0 | -0.35 (toes hang) | +0.28 (heel first), flat after 0.08 s |
| `gndL` / `gndR` | 1 / 1 | 1 / 1 | 1 / 1 |
| `pelY` | -0.06 | -0.02 | -0.11 (third: -0.15) |
| `pelX` | -0.03 | -0.08 (weight over the left leg) | +0.02 (thrown onto the right) |
| `pelRoll` | 0 | 0.07 toward the stance side | 0.05 toward the stomp side |
| `pelPitch` | -0.05 | -0.02 | -0.12 |
| `spPitch` | -0.06 | +0.04 (rears a little) | -0.22 |
| `chPitch` | -0.03 | +0.03 | -0.10 |
| `hdPitch` | +0.05 | 0 | +0.16 (eyes stay level) |
| `shLr` / `shRr` | 0.55 / 0.55 | 0.85 / 0.85 | 0.45 / 0.45 |
| `shLp` / `shRp` | 0.15 / 0.10 | 0.30 / 0.20 | -0.10 / -0.10 |
| `elL` / `elR` | 0.45 / 0.45 | 0.35 / 0.35 | 0.80 / 0.80 |
| `wrLp` / `wrRp` | 0 | 0.15 | -0.2 |
| `breath` | 0 | 0 | 0 |

The sign of `pelRoll` is not proven by the existing layers: the implementer checks it in the
first capture and flips it if the hip rises on the wrong side.

Smoothing: the body channels pass the rig's own pose smoothing; the foot channels do not
(`SMOOTHED = CH.fLx`), so the heel lands on the frame the curve says. The impact transient
is added after smoothing would have eaten it: `stompPose` therefore writes the impact values
0.03 s early for the smoothed channels only.

Facing and movement: the body keeps the yaw it had when F went down; the camera stays free.
Walking input is ignored while the phase is `horn` (hook D.2 in `player.js`). Until that
hook is merged, the fallback lives in `ride.js`: horizontal speed above 1.5 m/s during
`horn` cancels the call.

Cloak: the 0.11 m pelvis drop in 0.05 s moves the cloak pins and jolts the simulated cloak
without any new code. If the capture shows no visible jolt, ask v2-motion for a cloth
impulse (listed in D.6, not required).

### A.4 The ring over the sand

File `src/call/sandRings.js`. One mesh, one draw call, drawn only while a ring is alive.

- **Mesh:** a polar disc, 48 spokes x 25 circles (1,200 vertices), radius 0 to 32 m with the
  circles spaced `r = 32 * (i / 24)^1.3`. Vertex heights are sampled from
  `ctx.world.heightAt` **once per call**, centred on the stomping foot, 100 vertices per
  frame starting at `horn:start` (done in 12 frames, long before the first stomp at 0.6 s).
  The disc therefore lies on the dunes: up a slip face, over a crest, down the far side.
- **Following the drawn terrain, not only the analytic one:** the terrain mesh is a
  level-of-detail grid, so analytic heights can sit a few centimetres above or below the
  drawn sand between its vertices. The ring uses the same answer the footprints use (read
  `footprints.js`, "image locked to the ground under the view ray"): it is drawn with
  `depthTest` on, `depthWrite` off, `polygonOffset` (-2, -2) and a 0.05 m lift along the
  local normal, and its strength fades to 0 where the terrain's far level of detail begins
  (beyond 90 m from the camera, like `CONV.fadeFar`). Pass/fail F.3 checks a crest.
- **Shader:** multiply blend (`dst * src`, as the prints), so it needs no lighting or fog
  code and works on any terrain shader. Up to three rings at once in one draw, as uniforms
  `uRing[3] = (birthTime, reach, strength, ripples)`. For each fragment with radius `r` and
  radial direction `d` (in the ground plane):
  - front radius `R(a) = reach * (1 - (1 - a / T)^2.2)` for age `a`, life `T`;
  - band half-width `wd = 0.45 + 0.55 * R / reach` metres;
  - profile `p = x * exp(-x * x)` with `x = (r - R) / wd`: a crest with a trough behind it,
    plus `ripples - 1` weaker copies 1.2 m and 2.4 m behind (0.5 and 0.25 of the strength);
  - amplitude `A = strength * (1 - R / reach)^0.8 * smoothstep(0, 0.08, a)`;
  - output multiplier `1 + A * (0.30 * p * dot(d, sunXZ) * lowSun - 0.05 * abs(p))`,
    clamped to 0.80 to 1.18, where `sunXZ` is the sun direction flattened and `lowSun =
    1 - 0.7 * sunDir.y`. The side of the crest facing the sun brightens, the far side
    darkens; at noon the small unconditional darkening and the dust skirt still show it.
  - On salt the strength is 0.4; on rock there is no ring.
- **Numbers per stomp:**

| Stomp | reach | life `T` | strength | ripples | speed |
| --- | --- | --- | --- | --- | --- |
| 1 | 15 m | 1.1 s | 0.65 | 1 | about 30 m/s at birth, slowing to 0 |
| 2 | 18 m | 1.2 s | 0.80 | 2 | about 33 m/s at birth |
| 3 (the call) | 30 m | 1.8 s | 1.00 | 3 | about 37 m/s at birth |

- **Dust skirt** (Medium and above): while a ring travels, every 0.08 s six low puffs are
  emitted on the front at random bearings (`particles.emit('stompSkirt', ...)`, 2 particles
  each, 0.25 to 0.6 m, alpha 0.12, life 0.7 s, velocity 1.2 m/s outward and 0.2 up). The
  third ring emits ten bearings. Heights for these come from the disc's stored samples, not
  new `heightAt` calls.
- The disc is reused: a new call re-samples it at the new place. A ring still alive from
  the previous call (possible only after a cancel and an immediate retry) is dropped.

### A.5 Dust at the foot and the pressed print

File `src/call/stompFx.js`, on `call:stomp`:

- Position: `player.position + right * 0.21 + forward * 0.04` with
  `forward = (-sin yaw, 0, -cos yaw)`, `right = (cos yaw, 0, -sin yaw)`, `y = heightAt`.
- `particles.register('stompDust', { count: 10, life: 1.1, size0: 0.18, size1: 0.9,
  speed: 1.6, up: 0.5, spread: 0.18, inherit: 0, drag: 2.4, gravity: -0.3,
  windFollow: 0.6, alpha: 0.26, color: [0.72, 0.52, 0.33] })` and
  `'stompGrit'` (ballistic grains: count 8, life 0.45, size 0.05 to 0.08, speed 2.2, up 1.4,
  gravity -9.8, alpha 0.7). Third stomp: counts 18 and 14, speed x 1.3. On rock: 3 dust
  particles, no grit. On Low: counts halved by the particle budget as for every emitter.
- Print: at stomp 1, `ctx.systems.footprints?.stamp(x, z, yaw, 1, true)` (the deepest
  strength the print system has). Around it, a **pressed bowl**: one instanced multiply-blend
  quad of 0.7 m from `src/call/stompFx.js` (pool of 4), a shallow radial dish with a raised
  rim, lit like the ring (rim toward the sun brighter, far wall darker). Depth 0.5, 0.75 and
  1.0 over the three stomps (the same instance deepens); it ages out with the prints (40 to
  60 s, faster in wind, using the exported `printFade` and `printAgeRate`).
- Camera: `ctx.systems.camera?.shake(0.14)` for stomps 1 and 2 (7 mm, 0.01 degree),
  `shake(0.24)` for the third (2 cm). That is the whole nudge: no change to `camera.js`.

### A.6 Sound, all synthesised (`src/audio/synths.js`, wired in `audio.js`)

New one-shots, added to `ONE_SHOTS` and `PEAK_TARGET_DB`:

| Name | When | Layers | Peak |
| --- | --- | --- | --- |
| `stomp` | `call:stomp` n 1, 2, ok | (1) sub: sine gliding 62 to 34 Hz in 0.16 s, 4 ms attack, decay 0.11 s; (2) body, so it exists on laptop speakers: sine 150 to 95 Hz in 0.07 s at -6 dB under the sub; (3) blow: brown noise through a 180 Hz lowpass, 60 ms; (4) sandy tail: pink noise through a bandpass swept 1.8 kHz to 700 Hz (Q 0.8) over 0.35 s, 15 ms attack, at -15 dB under the sub; (5) grit: 5 to 8 ticks at 3 to 6 kHz scattered over 0.08 to 0.4 s (skipped when `audioBudget` is low) | -9 dB |
| `stompCall` | n 3 with `horn:sound.ok` | the same, deeper and longer: sub 52 to 27 Hz in 0.28 s, decay 0.22 s; body 120 to 70 Hz; tail 0.6 s; plus a send to `sendOpen` (the open-desert slapback) at -12 dB and, scaled by `rockiness`, to `sendLong` | -5 dB |
| `stompFail` | any stomp with `ok === false` | a short dry knock: `knock` at 240 and 610 Hz, 40 ms, with a 30 ms highpassed noise tick; no sub, no tail | -14 dB |
| `hookSet` | each hook biting (B) | iron on hide: `knock` at 310, 870 and 1,420 Hz (Q 14, 90 ms) over a 140 to 90 Hz glide of 50 ms | -12 dB |
| `hookFree` | hooks released (B) | scrape and ring: `knock` at 520 and 1,310 Hz (Q 20, 120 ms) and a 0.15 s bandpassed noise drag | -18 dB |
| `lineCreak` | rein tension change (B), at most one per 0.8 s, Medium audio budget and above | sawtooth 70 to 110 Hz, amplitude wobble 18 to 30 Hz, through a 600 Hz bandpass, 0.25 s | -30 dB |

Built from the helpers already in the file (`glide`, `knock`, `tick`, `envAD`, `sweep`,
`v.noise`, `v.filter`). Voices use `VOICE_PRIORITY.horn` for the stomps (the key keeps its
name) and `VOICE_PRIORITY.tether` for the hooks and lines.

Wiring changes in `audio.js`:

- `horn:start`: no sound (the `charge` voice and its two kills go).
- `call:stomp`: `stomp`, `stompCall` or `stompFail` as above. `horn:sound` itself plays
  nothing any more: the third `call:stomp` carries the sound.
- `worm:summoned` to `reply`: unchanged. It is the answer.
- `ride:mount:start` to `tether`: keep the name; the voice becomes two rope whooshes 60 ms
  apart followed by the rope creak, and its click and knock at `tc` are removed (the bite is
  `hookSet` on `ride:hooks:set`).
- `hornCharge`, `horn`, `hornFail` leave `ONE_SHOTS`, `PEAK_TARGET_DB`, `shotDur` (line 852)
  and the debug scenes (lines 616 and 906 to 919 use `stompCall` instead). `hornVoice`,
  `hornEnv` and `hornCents` are deleted unless a grep at build time shows `music.js` or a
  test still imports them; the score's horn-series melody in `music.js` is music and stays.
- No audio file is added or referenced anywhere.

### A.7 The answer

Unchanged sound, one small addition so the answer is also felt: `src/call/callSystem.js`
starts a timer on `worm:summoned` of `1.2 + distance / 343` seconds (the same delay the
`reply` voice computes; distance from `ctx.state.worm.position`), then `camera.shake(0.10)`
and, on Medium and above, 6 `stompGrit` grains hopping within 2 m of the Caller. Wording:
the existing "The sand answers. Wait for it." and "Wait. Watch the sand." stay.

### A.8 Files (all new, `src/call/`)

- `callSystem.js`: `createCallSystem(ctx)` registered as `ctx.systems.call` in `main.js`
  after `S.ride`. Listens to `horn:start`, `horn:cancel`, `horn:sound`, `call:stomp`,
  `worm:summoned`. Exposes `pose(layer, CH)` (hook D.1), `state` and, with debug,
  `ctx.debug.call = { freeze(t | null), stomp(n, ok = true), ring(n, age) }` for the views.
  Writes `ctx.state.call = { active, t, n, x, y, z }`.
- `stompPose.js`: the curves and the table above, pure.
- `sandRings.js`: the disc, its sampling queue, the shader.
- `stompFx.js`: dust, grit, print, bowl, camera nudge.
- `update(dt)` returns at once when nothing is active: an idle call system costs nothing.

---

## B. Riding with two anchor hooks and reins

### B.1 The design

Two forged iron **anchor hooks**, 0.90 m long, set into the ring groove ahead of the saddle
pad, one to each side of the back. From the eye of each a 44 mm braided **rein** runs back
to one of the Caller's fists. The Caller stands on the pad in a half-crouch, feet apart,
leaning back against the two reins. Each rein has crimson whippings, and each hook carries a
short crimson pennon at its eye: the Caller's sash colour, and the mark that makes the hooks
findable from the riding camera.

Where they sit: the groove at `s = 70.11` (the one ahead of the harness groove, which is
already full of strap), at `theta = +-0.12 rad` from the dorsal line: 2.4 m to each side,
5.9 m ahead of the Caller's feet. The two reins make a narrow V opening forward, 24 degrees
either side of straight ahead, each about 5.5 m long. This is "just ahead of the saddle" on
a 420 m animal, and the V is the shape that reads from behind.

How a hook holds: the Caller is behind the hook and pulls tailward, so the blade drops into
the groove and its point bites the **tail-side wall**, under the rolled shoulder of the band
behind it. The shank lies back over that band toward the Caller and lifts off the hide when
the rein is tight. Pulling seats it; a flick forward frees it. Nothing is levered open.

### B.2 The hook mesh (`src/rideRig/hookGeometry.js`)

Built in code by sweeping a changing cross-section along a centre line
(`buildHookGeometry(tier)`), one geometry shared by both hooks. Hook space: +Y from the bend
toward the eye, the blade in the YZ plane, the point toward +Y on the -Z side.

| Part | Shape | Size |
| --- | --- | --- |
| Eye | torus | outer radius 0.035, bar 0.009 |
| Collar | forged swelling under the eye | 0.03 long, radius 0.021 |
| Grip | bar wrapped in leather cord (ridged) | 0.20 long, radius 0.019 |
| Shank | square bar with a quarter-turn forged twist halfway (it catches the light and is ours) | 0.40 long, 0.022 across |
| Bend and blade | centre line turns 205 degrees at radius 0.085 (throat 0.17 m); the section flattens from the square bar to a broad leaf | leaf 0.075 wide, 0.012 thick at the belly, tapering to a chisel point |
| Spur | short stub on the outside of the bend, for stepping the hook home with a boot | 0.04 |

Triangles: Low 140, Medium 260, High 420, Ultra 620. Vertex colours: forge black `#24221f`,
worn steel `#8b877d` along the inner edge of the blade and the point, rust `#4a2f22` at the
roots of the grip and the spur, a light sand dusting on up-facing surfaces. Material:
one `MeshStandardMaterial`, vertex colours, roughness 0.6, metalness 0.6 **with the rider's
environment map** (riderMesh builds one for brass and leather; reach it through
`ctx.systems.player.rider` if exposed, otherwise metalness 0.3 so the iron is never a black
hole). No textures.

Pennon: a crimson strip 0.45 x 0.07 m, 6 segments, tied at the eye. Its wave runs in the
vertex shader (amplitude and frequency from the relative wind speed, a uniform); the CPU
only aims it down the relative wind. Low: 0.25 m and static.

### B.3 The reins

**Look.** Diameter 44 mm. Colour `#b8a67c` fibre, darker `#6f5d40` in the lay; three
crimson whippings 0.12 m long (0.15 m from each end, and one at the middle) in the sash
colour from `riderMesh.js` `COLORS`. Three-strand lay drawn in the fragment shader from the
tube's (around, along) coordinates as a helical normal and shade. Roughness 0.95, metal 0.
The tube radius has a screen floor in the vertex shader: `max(0.022 m, 1.4 px)` (the same
rule today's ribbon has on the CPU), so a rein is never thinner than 2.8 px.
One dynamic geometry holds both reins; Low draws a three-vertex camera-facing ribbon
instead of a tube.

**Model (`src/rideRig/rope.js`, pure, no allocations after creation).**
`createRope(n)` holds `Float32Array`s for position, previous position and a rest length.
`stepRope(rope, dt, A, B, L, env)`:

1. **Frame.** Everything is simulated in the **saddle frame**: origin
   `state.worm.saddle`, y = `saddleUp`, z = `-saddleFwd`, x = y cross z. Both ends are
   nearly still in that frame whatever the Waker's speed, so 56 or 62 m/s adds no error and
   no jitter. The mesh object is placed at the saddle with that orientation and the
   vertices stay small local numbers.
2. **Accelerations** applied to the free particles, all turned into the frame:
   gravity (0, -9.81, 0); the frame's own acceleration with the sign reversed (second
   difference of the saddle position, low-passed 0.1 s, clamped to 40 m/s^2): this is what
   throws the reins up in a breach and back in a surge; air drag from the relative wind
   `v = wind - saddleVelocity`, perpendicular part only, `0.012 * |v| * v_perp`, clamped to
   50 m/s^2: at 32 m/s the reins bow about 12 m/s^2 tailward; flutter, value noise per
   particle at 3 to 7 Hz of 15 percent of the drag.
3. **Integration.** Verlet with damping 0.985, fixed step 1/120 s, at most 4 steps a frame
   (`dt` clamped to 1/30).
4. **Constraints.** Ends pinned exactly: particle 0 on the hook eye `A`, the last on the
   fist `B`. Distance constraints between neighbours, swept forward then backward, repeated
   by tier. Then collision: each particle is pushed out to `surface + 0.022 + 0.03` above
   the hide, where the surface under a frame point is the body section (0.94 R up, 1.06 R
   across, as `state.saddle` and `buildRigGeometry` use) plus `ringOffset` at
   `s = SADDLE_S + z`, and loses half its sideways speed while touching. A slack rein
   therefore lies on the band between the hook and the Caller instead of passing through it.
   Last, a guarantee pass: if any segment is over 1.01 of its rest length, two more
   constraint sweeps.
5. **Length is derived, never stretched.** `L = clamp(|AB| * (1 + slack), 2.5, 9)` and the
   segment rest length is `L / (n - 1)`. The Caller takes line in and pays it out through
   the fists; the spare is the 0.35 m tail that hangs from each fist (Medium and above: one
   swinging segment with a knot). Because `L` follows the real distance between eye and
   fist, a rein cannot stretch, whatever the pose does.
6. **Slack** per rein, low-passed (0.15 s to tighten, 0.35 s to loosen):

| Situation | slack | What is seen |
| --- | --- | --- |
| slow, 8 m/s | 0.07 | both reins hang in a curve, about 0.9 m of sag, resting on the band |
| cruise, 32 m/s | 0.02 | near straight, bowed a little by the wind, fluttering |
| surge | 0.004 | bar taut, the Caller leaning far back |
| steering, pull side | 0.003 | that rein snaps straight, its hook shank lifts |
| steering, other side | 0.12 | that rein swings wide and slaps the band |
| breach, in the air | 0.18 after a 0.1 s kick of 6 m/s upward on the free particles | both reins whip up and float |
| `worm:breach:land` | 0.004 for 0.3 s, then by speed | both crack taut; `lineCreak` at -24 dB |

   `lineSlack(speed01, steer, surging, phase, side)` is a pure exported function. `steer` is
   the same value the worm system uses (`-input.move.x`).
7. **Hook follows rein.** The hook pivots about its bite point: the shank aims at the
   second rope particle, held between 8 and 35 degrees above the hide, low-passed at 12 Hz.

**Cost.** Per tier, both reins together:

| Tier | particles each | sweeps | collision | drawn as | pennon, fist tails, creak |
| --- | --- | --- | --- | --- | --- |
| Low | 8 | 2 | flat floor at the pad height only | ribbon, 8 points | static pennon, none, none |
| Medium | 10 | 3 | full | tube, 5 around x 14 rings | yes |
| High | 12 | 4 | full | tube, 6 x 20 | yes; hooks cast shadow |
| Ultra | 16 | 6 | full | tube, 8 x 28 | yes; hooks and reins cast shadow |

High is 24 particles x 4 steps x 4 sweeps, about 3,000 constraint solves a frame: well under
0.05 ms. Draw calls while riding: reins 1, hooks 1 (instanced x 2), pennons 1. Removed at
the same time: today's ribbon mesh (always in the scene) and the two handhold strands.

### B.4 Mount, ride, dismount

File `src/rideRig/rideRigSystem.js`: `createRideRigSystem(ctx)`, registered as
`ctx.systems.rideRig` in `main.js` after `S.ride`. Its state is derived every frame from
`ctx.state.ride.phase` and `ride.t`, not only from events, so `ctx.debug.mount()` (which
jumps straight to riding) gives a complete rig.

| Rig state | Ride phase and time | What happens |
| --- | --- | --- |
| `belt` | `foot`, `horn`, `waiting` | hooks hang at the hips (B.6) |
| `throw` | `mounting`, 0 to 0.25 (left hook 0.06 to 0.31) | hooks leave the hands on shallow arcs to the two bite points, each trailing its rein |
| `set` | at 0.25 and 0.31 | `ride:hooks:set { side }` (new, additive): `hookSet` sound, 4 hide-coloured dust particles at the bite, the pennon snaps out |
| `haul` | `mounting`, 0.31 to 2.6 | reins taut from 0.31 to 0.40 (the existing 0.3 m tug), then the Caller is hauled up the existing Bezier arc hand over hand; the reins shorten |
| `ride` | `riding` | the simulated reins (B.3); started from the last drawn curve so nothing pops |
| `release` | `dismounting`, 0 to 0.15 | the Caller flicks both reins forward; `ride:hooks:free` (new); `hookFree` sound |
| `stow` | `dismounting`, 0.15 to 0.70 | hooks fly back along the reins to the hips while the Caller slides; reins shorten to nothing |
| `belt` | from 0.70 | hooks hang at the hips again |

While thrown and hauled (reins up to 70 m long) the reins are **not** simulated. Each is a
16-point curve: fist, then the point where a straight line from the fist touches the body's
cross-section at the hook's `s`, then along the hide to the hook, with a parabolic sag on
the free part only. It bends over the shoulder of the animal instead of cutting through the
flank as today's line does.

`ride.js` changes: the ribbon mesh and `updateTetherMesh` are removed; the prompt text
becomes "Throw the hooks" (the id stays `tether`); `ride.tether` stays in the state and
mirrors the right rein (`active`, `a`, `b`, `slack`) because `docs/PLAN.md` documents it;
new additive `ride.lines = [right, left]`, each `{ set, a, b, slack, tension }`, written by
the rig. The mount flight, seat, lean pendulum and dismount slide are not touched: the
earlier riding rework on `scale/play` broke mounting and is not merged; nothing here
depends on it.

### B.5 The riding stance, as numbers

File `src/rideRig/reinPose.js`: `applyReinPose(layer, CH, s)` **replaces** the kneel in the
ride layer (hook D.1). `s` carries `speed01`, `steer` (-1 to 1, low-passed 0.12 s), `surge`
(0 or 1, low-passed), `breach`, and `bounce` from riderMesh. Feet are on the pad plane
(`f?y = 0`; riding already has `gnd = 0`).

| Channel | Slow (8 m/s) | Cruise | Surge | Added when steering toward side `k` (+1 right, -1 left), scaled by the steer amount |
| --- | --- | --- | --- | --- |
| `fLx` / `fRx` | -0.25 / +0.25 | same | -0.27 / +0.27 | |
| `fLz` / `fRz` (left foot leads) | -0.16 / +0.20 | -0.18 / +0.22 | -0.20 / +0.26 | |
| `toeL` / `toeR` | 0 | 0 | 0 | |
| `pelY` | -0.08 + bounce | -0.16 + bounce | -0.24 + bounce | -0.03 |
| `pelZ` (hips behind the feet) | +0.06 | +0.14 | +0.26 | |
| `pelX` | 0 | 0 | 0 | 0.06 toward `k` |
| `pelPitch` | +0.04 | +0.12 | +0.22 | |
| `spPitch` | +0.03 | +0.08 | +0.12 | |
| `chPitch` | +0.02 | +0.05 | +0.06 | |
| `chYaw` | 0 | 0 | 0 | 0.18 toward `k` |
| `hdPitch` | -0.04 | -0.12 | -0.22 (eyes on the horizon) | |
| `hdYaw` | `headYaw * 0.5` | same | same | |
| `shLp` / `shRp` | 0.80 | 1.00 | 1.10 | pull side 0.70, other side 1.20 |
| `shLr` / `shRr` | 0.18 | 0.22 | 0.25 | pull side 0.10 |
| `elL` / `elR` | 0.90 (hands near the belt) | 0.50 | 0.22 (arms almost straight) | pull side 1.25 (fist to the hip), other side 0.20 |
| `wrLp` / `wrRp` | 0.20 | 0.10 | 0 | |

Total lean back is the sum of `pelPitch`, `spPitch` and `chPitch`: 0.09, 0.25 and 0.40 rad.
In a breach the lean goes to 0.05 and the elbows to 0.9 for the time in the air, then to the
surge column for 0.3 s on landing. Whole-body lean into the turn still comes from
`ride.quat` (the existing pendulum); the rig adds an **anticipation** of `0.10 * steer` rad
of roll to `ride.lean.lat` in `ride.js`, so the Caller leans when the player pulls, a beat
before the Waker's own turn arrives.

The fists are not driven to the reins; the reins end on the fists (`sockets.handL`,
`sockets.handR` plus a grip offset of (-side * 0.012, -0.075, 0) in wrist space, the offset
riderMesh already uses for its strands). Fingers already close with `gripW` while riding.

### B.6 Hooks on the costume, on foot

Each hook hangs in a leather frog on the belt at the hip, like a short sword: eye up at belt
height (0.97 m), at `+-100` degrees round the belt from the front (just behind the side
seam), raked back 28 degrees, blade low behind the thigh at about 0.2 m, flat against the
leg, points turned inward. Beside each eye hangs a small coil of its rein (5 turns, radius
0.07, static, Medium and above).

They are separate meshes placed every frame from `sockets.pelvis.matrixWorld` and a fixed
local offset (no parenting into the rider's skinned mesh, no allocation). Each has a
one-angle pendulum about the side-to-side axis: natural frequency 6.5 rad/s, damping ratio
0.35, driven by the fore-and-aft acceleration of the pelvis socket, clamped to +-0.35 rad.
Standing: still. Walking: a slow swing. Sprinting: they trail back.

The right hip already carries a coiled line with a small brass hook in riderMesh's own
geometry (v2-motion's file). It stays as the costume's coil; see D.5 for the request to drop
only its brass hook so three hooks are not seen on one hip.

### B.7 Files (all new, `src/rideRig/`)

`rideRigSystem.js` (states, attach logic, events, debug: `ctx.debug.rideRig = { state(),
slack(right, left), freeze(on), stretch() }`), `rope.js` (pure rope), `reinMesh.js` (tube
and ribbon, shader), `hookGeometry.js`, `hookPlacement.js` (bite points from the spine:
`surfacePoint(spine, s, theta, lift, out)` and the groove wall, see D.3), `reinPose.js`,
`rideFraming.js` (C).

---

## C. The riding camera

Measured: at today's default (64 m behind, FOV 60) the Caller is about 15 px tall at
1600 x 900. A 44 mm rein would be half a pixel. The rig cannot read without a closer default.

Proposal, as a **For integration** patch to `src/player/camera.js` (it belongs to no track
this round; 10 changed lines in `updateRide`, marked `// v2-callride: rider framing`):

- The wheel keeps its 0 to 1 range and 0.25 steps, with three stops instead of two:
  `ride.zoom = 0` is the new **rider framing** (default), 0.5 is today's close chase, 1 is
  today's wide framing. Inside `updateRide` the old formulas read
  `z = max(0, ride.zoom * 2 - 1)`.
- `src/rideRig/rideFraming.js` exports the pure
  `rideFraming(speed01, zoom, breachK, out)` and the camera blends each of its own values
  toward it by `out.w = (1 - smoothstep(0, 0.5, zoom)) * (1 - breachK)`:

| Value | Rider framing | Today (zoom 0) |
| --- | --- | --- |
| distance behind the saddle | 24 m at 8 m/s, 27.3 at cruise, 30 at surge | 64 to 74 m |
| elevation | 21 to 19 degrees | 24 to 21 |
| side offset | 4.5 m to the outside of the turn | 12 m |
| look ahead of the saddle | 46 to 56 m | 70 to 80 m |
| look point below the saddle line | 3 m | 8 m |
| FOV | 58 at 8 m/s, 60 at cruise, 70 at surge | 60, 62, 80 |

- Result by the numbers (camera 11 m above and 22 m behind the saddle, the Caller about
  25 m away): the standing Caller is about 6 percent of the frame height (55 px at 900
  high, 66 px at 1080), placed about 70 percent down the frame and a fifth of the
  half-width off centre, clear of the Vigor gauge. The reins span about 3 m on screen
  (95 px) as a V rising from the fists. Each hook is a 17 to 22 px dark mark with its
  crimson pennon. The horizon sits in the top third and the head still leads the frame.
  These are computed, not captured: F.5 is the proof.
- In a breach `breachK` returns the camera to today's long framing, so the body cannot
  swallow a camera 9 m above it. One more guard inside `rideFraming`: when
  `saddleFwd.y < -0.15` (nose down) the elevation rises by `asin(-saddleFwd.y)`.
- The mount blend, the terrain arm (minimum 18 m), shake and roll are unchanged.
- Honest limit: at this camera a hook is a silhouette and a pennon, not a detailed object.
  Its detail is seen in the mount (the camera starts beside the Caller), in the photo mode
  and in the close-up view F.6. Bringing the camera inside 20 m was considered on paper and
  rejected: the 38 m back stops reading as an animal.
- Consequence for other tools: every existing ride view and the `npm run perf` ride scenes
  were framed for the old default. They must set `ctx.systems.camera.ride.zoom = 0.5` to
  keep comparing like with like; the new default is measured as its own scene.
- The rider's far level of detail in riderMesh (`RIDER_LOD`) was tuned for a rider nobody
  could see. If the clustered copy looks lumpy at 55 px, v2-motion raises its switch
  distance beyond 32 m while riding (D.6).

---

## D. Hooks in other tracks' files

Every one is additive, local, marked `// v2-callride: <why>`, and listed again in
`docs/notes/v2-callride.md` with final line numbers.

**D.1 `src/player/riderMesh.js` (v2-motion), 8 changed lines:**

| # | Near line | Change |
| --- | --- | --- |
| 1 | 4195 | `hornHeld = onFoot && !!preview?.horn;` so the horn is only raised by the old preview views and never by F or `horn:*` (the horn stays slung) |
| 2 | after 4350 (`posture.apply`), before `addPose(target, layer, groundK)` | `if (onFoot) ctx.systems.call?.pose?.(layer, CH);` (2 lines with its comment): the stomp |
| 3 | 4406, before `addPose(target, layer, rideW)` | `ctx.systems.rideRig?.pose?.(layer, CH, bounce);` (2 lines): the rein stance and two-handed grip replace the kneel |
| 4 | 4580 | `if (gripW < 0.5 \|\| ctx.systems.rideRig) {` so the two handhold strands are not drawn beside the reins |
| 5 | 3941 | `handL: B.wristL,` in `sockets` |

**D.2 `src/player/player.js` (v2-motion), 3 lines near 169:** while
`ctx.state.ride?.phase === 'horn'` treat `input.move` as zero (feet planted while
stomping). Fallback without it: A.3.

**D.3 `src/worm/wormMesh.js` (no owner), 12 lines, additive export:**
`rigSurfacePoint(th, s, lift, out)` wrapping the `ell`/`surf` math `buildRigGeometry`
already uses, so the hook bite points come from the same formula as the drawn hide, and
line 1224: `(e) => { if (e?.ok !== false) callT = 4; }` so a failed call no longer lights
the grooves. If the vertex shader's peristaltic swell is not zero at s = 70 (it is faded
"around the saddle"; `swellAt(s, phase)` in `wormMaterial.js` is its JS twin and is only
read, not changed), `hookPlacement.js` multiplies the radius by `swellAt`.

**D.4 `src/player/camera.js` (no owner):** section C, 10 lines.

**D.5 `src/player/riderMesh.js` geometry, request only:** drop the small brass hook under
the right-hip coil (lines 3381 to 3400); keep the coil. If refused, nothing breaks: it reads
as a clip.

**D.6 Requests, not needed for a pass:** two capsules for the belt hooks in the cloak
colliders (riderMesh 4878 to 4890); a cloth impulse on `call:stomp`; rider far-detail
distance while riding.

**D.7 Wording outside this track's files, for integration:** `README.md` lines 4, 6, 31,
32 and `index.html` line 9 (description) and line 122 (tagline), texts in J.

---

## E. Quality tiers and cost

| Item | Low | Medium | High | Ultra |
| --- | --- | --- | --- | --- |
| Ring disc | 32 x 17 (544 vertices), 1 ripple | 48 x 25 | 48 x 25 | 64 x 33 |
| Ring dust skirt | off | on | on | on |
| Stomp dust and grit | by particle budget | full | full | full |
| Pressed bowl | on (4 quads) | on | on | on |
| Answer tremor grains | off | on | on | on |
| Reins | 8 particles, 2 sweeps, ribbon | 10, 3, tube | 12, 4, tube | 16, 6, tube |
| Hooks | 140 triangles | 260 | 420 | 620 |
| Pennon | static | waving | waving | waving |
| Hook and rein shadows | off | off | hooks | both |
| Belt pendulum | on | on | on | on |
| `lineCreak`, grit ticks | off | on | on | on |

Rules: no allocation in any `update`; every array is created once at start or on
`quality:change`. Idle cost is zero: the ring mesh and the stomp emitters do nothing unless
a call is active, and the rope does not step on foot (only two pendulum angles do).

Measuring: `npm run perf` on the base commit and after each of the two features, on Low and
High, with the ride scenes pinned to `ride.zoom = 0.5` and then again at the new default.
Report all numbers in the notes. Accept: Low is not slower (within the run-to-run noise of
the tool, and never more than 0.1 ms a frame); High gains at most 0.3 ms a frame riding and
0.2 ms during a call. The closer camera puts more of the near-detail hide on screen: if the
new default costs more than 0.5 ms on Low, Low starts at `ride.zoom = 0.25`. No perf run was
made for this spec (it adds no code); the base numbers are the first thing step K.1 records.

---

## F. Views with pass/fail

New file `tools/views/v2-callride.json`, written together with the code (the views call
`ctx.debug.call` and `ctx.debug.rideRig`, which do not exist yet, and a view file that
throws would break `npm run shots` for every track). One capture per view, so a moving
thing is a row of views frozen at successive times. All at 1600 x 900. Site: open sand at
(-1350, -1350), the site the existing views use; the dune view sits on a slip face found
with `world.normalAt`.

| # | Views | How | Pass | Fail |
| --- | --- | --- | --- | --- |
| F.1 | `cr-stomp-back-1` to `-6` | game foot camera from behind, `ctx.debug.call.freeze(t)` at 0.30, 0.42, 0.55, 0.60, 0.68, 1.80 | wide stance in 1; knee at hip height in 2; foot still clearly off the sand in 3; in 4 the sole is on the sand, the body is lower than in 2 by a visible amount, dust is at the foot; 5 shows the rebound; 6 is visibly bigger than 4 (deeper crouch, more dust). Arms out in all, lower in 4 and 6. Horn on the back in all six | any frame that could be the walk cycle; a foot below the sand surface; the horn in the hand; the left foot off the ground |
| F.2 | `cr-stomp-side-1` to `-6` | side camera 4.2 m, same times | the thigh passes horizontal in 2; heel-first contact in 4; spine pitches forward in 4 and 6; the cloak hem is displaced between 3 and 5 | knee bending the wrong way; the stance foot sliding between frames; the pelvis not dropping |
| F.3 | `cr-rings-lowsun-1` to `-3`, `cr-rings-crest` | time 0.74, camera 9 m behind and 3 m up, `ctx.debug.call.ring(3, age)` at ages 0.25, 0.7, 1.3; the crest view stands 6 m below a dune crest | a bright-and-dark ripple is visible in all three, larger each time, reaching about 30 m in the third; on the slope the ring is an ellipse lying on the sand; it crosses the crest with no gap and no floating band; ring 1 (`ring(1, 0.7)` in an extra view) is clearly smaller and fainter | a flat disc cutting through or floating over the dune; hard polygon edges; a ring visible through the Caller's legs; nothing visible at all |
| F.4 | `cr-rings-noon` | time 0.5, age 0.7 | the ring is still findable (dark line and dust skirt) | invisible |
| F.5 | `cr-ride-slow`, `cr-ride-cruise`, `cr-ride-turn-left`, `cr-ride-turn-right`, `cr-ride-surge`, `cr-ride-breach` | the real riding camera at its default, speeds 8, 32, 32 with A or D held 2 s, 62, and a breach at its top | the Caller is 50 px tall or more (35 at surge), standing, leaning back; two reins, each 2.5 px wide or more, run from the fists to two hooks; both pennons visible; slow: reins sag and touch the band; cruise: nearly straight; turn-left: the left rein is straight, the right one hangs, the Caller leans left with the left fist at the hip; surge: both bar straight, arms straight; breach: both reins curve upward | the Caller kneeling; a rein ending in the air or inside the body; a rein passing through the hide; hooks not findable; the Vigor gauge over the Caller |
| F.6 | `cr-hook-close` | camera 2.2 m from the left hook, low sun | the blade is down in the groove with its point under the tail-side band; the shank lies back over the band and lifts toward the rein; twist, grip wrap, eye and whipping are readable; iron looks like iron, not black plastic | hook floating over the groove or sunk through the band; the point on the head side; the rein not meeting the eye |
| F.7 | `cr-foot-hooks-back`, `cr-foot-hooks-side`, `cr-foot-walk-1` to `-3`, `cr-foot-sprint` | the game foot camera, standing, then walking at three phases, then sprinting | two hooks visible at the hips from behind and from the side; they do not pass through the thighs or the cloak; they swing a little between the walk frames and trail back in the sprint | hooks hidden by the cloak from behind; a blade through a leg; hooks rigid in every frame |
| F.8 | `cr-mount-1` to `-4`, `cr-dismount-1` to `-3` | mount frozen at 0.15, 0.31, 1.2, 2.5; dismount at 0.10, 0.45, 1.2 | two lines leave the hands; at 0.31 both hooks are in the groove and the lines bend over the shoulder of the body, never through it; at 2.5 the Caller is nearly standing with both reins; in the dismount the hooks are free, then on the way back, then at the hips | one line only; a line through the flank; hooks still set after the Caller has left |
| F.9 | `cr-ride-cruise-low`, `cr-stomp-back-4-low` | quality Low | the same reads as F.5 and F.1 with simpler geometry | anything missing that the pass list names |

Every capture is opened and judged by eye. A thing that exists in the scene graph but does
not read in the capture is not done.

---

## G. Tests (Vitest)

New files: `tests/callride-machine.test.js`, `tests/callride-stomp.test.js`,
`tests/callride-rope.test.js`, `tests/callride-rig.test.js`, `tests/callride-audio.test.js`.

- Machine: holding F for 1.8 s on sand yields `horn:start`, `call:stomp` 1 at 0.6, 2 at 1.2,
  3 at 1.8, then `horn:sound {ok: true}` and `_summon`, in that order; a 0.25 s frame across
  0.6 still yields stomp 1; release at 1.0 yields exactly one stomp and `horn:cancel`; on
  rock all three stomps carry `ok: false` and the toast contains "open sand"; not grounded
  never starts; recall and cooldown behave as before (the existing ride tests stay green
  with only their wording updated).
- Stomp pose: foot height is 0 at each stomp time and equals `H` at `u = 0.75`; never below
  -0.04; the left foot height is always 0; the third peak is higher than the first;
  `stompPose` allocates nothing (run 10,000 times with a frozen object).
- Rings: `ringRadius` is monotonic, 0 at birth, equal to the reach at end of life; the third
  reach is 30 and the first 15.
- Rope: after `stepRope` no segment is longer than 1.01 of rest for 600 steps with the
  fist end moved along a recorded pose path and frame accelerations up to 40 m/s^2; no
  particle is below the floor; with slack 0.07 and no wind the midpoint sag is 0.8 to 1.0 m
  on a 5.5 m rein; with slack 0.004 the largest distance from the chord is under 0.15 m; a
  uniform frame velocity of 62 m/s with zero acceleration and no wind term gives the same
  shape as 0 m/s (the frame rule); results are finite for `dt` of 0, 1/240 and 0.1.
- Slack: `lineSlack` gives the pull side under 0.01 and the other side over 0.1 at full
  steer; both under 0.01 in a surge.
- Rig: rig state follows the table in B.4 for a scripted mount, ride and dismount, and for
  an instant `mountNow`; the bite points are `0.12 rad` either side at `s = 70.11` and lie
  within the groove (between the groove centre and its tail-side lip).
- Framing: `rideFraming` gives 24 m and weight 1 at speed 0, zoom 0; weight 0 at zoom 0.5
  and in a full breach.
- Audio: the three stomp voices and the three rig voices render non-silent and within
  `PEAK_TOLERANCE_DB` of their targets in the existing offline level test; `ONE_SHOTS` no
  longer lists the horn voices; no source file references an audio file extension.
- Words: a test greps `src/`, `docs/PLAN.md`, `tools/` and `tests/` for the two banned
  words (assembled in the test from pieces so the test itself stays clean) and for
  player-visible "Sound the horn", "Throw tether".

---

## H. Play-test (`tools/playtest.mjs`)

- `hornAndWatch` becomes `callAndWatch`: same holds, and it also returns the `call:stomp`
  events seen. New checks in every step that uses it: two stomps before `horn:sound`, 0.5 to
  0.7 game seconds apart, and a third within one frame of `horn:sound`; the prompt while
  holding reads "Stomping"; the hold ring shows.
- Steps renamed: `horn-on-rock` to `call-on-rock`, `horn-arrive` to `call-arrive`,
  `horn-after-tutorial` to `call-after-tutorial`. Their toast patterns (`/open sand/i`) keep
  matching the new wording by design.
- New step `call-cancel` after `call-on-rock`, on sand: hold F for 1.0 game second, release:
  `horn:cancel`, exactly one `call:stomp`, no `horn:sound`, no Waker, the Caller can walk
  within 0.5 s.
- New check in `call-arrive`: the Caller's position changes by less than 0.3 m while F is
  held with W also down (feet planted).
- `chaseAndMount`: the prompt test `/tether/i` becomes `/hooks/i`.
- `tether-mount` becomes `hook-mount`; after `ride:mount:done` it asserts two
  `ride:hooks:set` events (sides 1 and -1) since the mount started, rig state `ride`, and
  both `ctx.state.ride.lines[i].set`.
- New step `reins` during the first ride: for 10 game seconds of cruise, a left turn, a
  right turn and a surge, sample `ctx.debug.rideRig.stretch()` every frame: never above
  1.01; in the left turn the left slack is below 0.01 and the right above 0.08; no rope
  particle below the hide.
- `dismount`: afterwards one `ride:hooks:free`, rig state `belt` within 1.5 s.
- The header comment and the final summary lines use the new words.

---

## I. Traps

1. **Foot through the sand.** The stomp foot's height is measured from the ground under
   that foot (`gndR` stays 1), so it lands on the slope it stands on. The sink is capped at
   0.04 m, applied only on sand or salt, and gone in 0.2 s. On a steep face the pelvis drop
   plus the sink must not push the stance knee past straight: on slopes over 25 degrees
   `pelY` impact is halved. Check F.1 frame 4 on a slope too.
2. **Rings floating or buried on slopes.** Heights are sampled per call under the real
   place, not a flat disc. The drawn terrain differs from the analytic one between its
   vertices and at coarse levels of detail: polygon offset, a 0.05 m lift and the distance
   fade deal with it, and F.3 includes a crest. Do not write depth. Do not sample `heightAt`
   every frame (1,200 calls): once per call, spread over 12 frames.
3. **Rings on rock or over water.** Strength is multiplied per vertex by the surface under
   it (sand 1, salt 0.4, rock and water 0), sampled with the heights, so a ring stops at a
   rock shelf instead of painting it.
4. **Ropes stretching.** Excluded by construction: the rest length follows the real
   eye-to-fist distance. The guarantee pass and the 1.01 test are the proof.
5. **Ropes jittering at 56 m/s.** Simulated in the saddle frame with a fixed 1/120 s step;
   the mesh carries local coordinates. Never simulate in world space; never feed the raw
   saddle acceleration (it is the second difference of a position: low-pass and clamp it).
   The hook's bite point must come from the same frame's spine as the saddle, or the rein's
   far end shivers by one frame of travel (0.9 m at 56 m/s): `rideRig` updates after
   `S.worm` and `S.ride`, in the same frame.
6. **Lines clipping the back.** The collision surface is the real section plus
   `ringOffset`, not a plane; the thrown lines bend round the body. Low uses a flat floor,
   so its slack is capped at 0.04 to keep the rein off the band.
7. **Rider unreadable at the riding camera.** Section C. Without the camera patch the rig
   fails F.5 whatever else is right: the patch is part of the feature, not an extra.
8. **Hook floating over or sunk in the groove.** The hide is displaced in the vertex shader
   (ring relief, swell, bend squash). Use `rigSurfacePoint` (D.3) and `swellAt`; judge in
   F.6 at two swell phases.
9. **Pops at state changes.** Thrown curve to simulated rope at `ride:mount:done`: start the
   particles on the curve. Kneel to stance: `rideW` already blends. Camera: `ride.snap` is
   handled by the existing blend.
10. **The horn rising anyway.** riderMesh raises it from `horn:*` events and from F: both
    paths end in `hornHeld` (D.1 line 1). The old `caller-horn` views keep working through
    `preview.horn`.
11. **A failed call that looks like a good one.** Stomps on rock: dry knock, small dust, no
    ring, no sub. The third stomp's sound is chosen from `horn:sound.ok`, not from the
    look-ahead.
12. **Stomping while walking, in the air, or on the saddle.** `grounded`, the movement lock
    and the existing phase gate cover the three.
13. **Belt hooks through legs or cloak.** Flat against the outside of the thigh, raked
    back, pendulum clamped; F.7 at sprint.
14. **Wording drift.** `hornToast`, the tutorial table, the HUD prompt, `index.html`,
    `README.md`, `docs/PLAN.md`, the play-test regexes and the tests all carry the words:
    change them in one commit and let test G "Words" hold them.
15. **Perf comparisons.** The camera default changes what the perf scenes show: pin
    `ride.zoom`.

---

## J. Wording (exact)

Internal ids and names stay (`horn`, `tether`, `hornToast`, `STEP_NAMES`, the `horn:*`
events): only what the player reads changes.

| Where | Now | New |
| --- | --- | --- |
| `ride.js` `hornToast` near-rock / close | Too close to rock. The horn needs open sand, away from rock. | Too close to rock. Stomp on open sand, well away from it. |
| `hornToast` rock / surface | The horn needs open sand, away from rock. | Rock carries nothing. Stomp on open sand. |
| `hornToast` cooldown | Not yet. Let the last call fade. | unchanged |
| `hornToast` other | The horn will not sound here. | The ground will not carry it here. |
| `summonFailed` | Nothing answers here. Try open sand. | unchanged |
| recall toast | It turns back toward the horn. | It feels you. It turns back. |
| after `worm:summoned` | The sand answers. Wait for it. | unchanged |
| mount prompt (E) | Throw tether | Throw the hooks |
| dismount prompt, slow toast | Dismount / Slow down to dismount | unchanged |
| `tutorial.js` `P.horn` (F) | Hold — sound the horn | Hold — stomp to call |
| `tutorial.js` `P.tether` | Get close to the ridge behind its head | unchanged |
| tutorial toast on `worm:leave` | It will come again. Sound the horn. | It will come again. Stomp the sand. |
| tutorial toast on `worm:summoned` | Wait. Watch the sand. | unchanged |
| `hud.js` prompt on `horn:start` (F) | Sounding the horn | Stomping |
| controls rows (`docs/PLAN.md` 183, 184; `README.md` 31, 32) | F (hold): Sound horn. E: Tether / wake beacon (hold) | F (hold): Stomp to call. E: Throw hooks / wake beacon (hold) |
| `index.html` tagline | Call · Tether · Ride | Call · Hook · Ride |
| `index.html` description, `README.md` line 4 | Sound the horn, ride ... / sound a bone horn and wait | Stomp the sand, ride ... / stomp the open sand and wait |
| `README.md` line 6 | Throw a tether, ride it | Throw two hooks, take the reins and ride it |

`docs/PLAN.md`, line by line: 27 keeps the bone horn in the costume and adds "two iron
anchor hooks at the hips"; 48 to 49 "Walk, stomp the sand, wait, watch the swell come for
you, hook on, ride."; 58 "hold **F** to stomp out the call (three stomps)"; 60 "Press **E**
near its saddle ridge to throw two hooks and be hauled aboard."; 80 "on the call"; 88 adds
"and, while ridden, the Caller's two anchor hooks in the groove ahead of the pad"; 112
"Call: hold F for 1.8 s (three stomps, one every 0.6 s; the third calls) ..."; 117 "Call
success"; 122 `E — Throw the hooks`, the timing text unchanged; 211 "the stomp (sub thud
with a sandy tail), footsteps per surface, hook bite and rope creak"; 382 adds `t` and
`lines: [{ set, a, b, slack, tension } x 2]`; 397 adds `call:stomp {n, ok}`,
`ride:hooks:set {side}`, `ride:hooks:free`; 488 to 492 "Hook range", prompt text, and "A
call while the Waker is idle ..."; 582 "call → arrive → hooks → ride → dismount → wake
beacon → finale". The Credits line stays as agreed.

---

## K. Build order and commits

Each step ends with `npm test`, `npm run build`, captures judged, and a commit on
`v2/callride` (never pushed).

1. Base `npm run perf` numbers recorded. Machine: `STOMP_TIMES`, `call:stomp`, `grounded`,
   `ride.t`; tests G machine.
2. `src/call/` pose and hook D.1 lines 1, 2 and 5, D.2; views F.1, F.2.
3. Rings, dust, print, bowl, nudge; views F.3, F.4. Perf run.
4. Stomp sounds and audio wiring; audio tests.
5. Wording J in this track's files, play-test call steps, `docs/PLAN.md`.
6. `src/rideRig/` hooks, placement (D.3), belt carry; views F.6, F.7.
7. Rope, reins mesh, stance (D.1 lines 3, 4), ride state; tests G rope; views F.5 with the
   camera patch applied in this worktree.
8. Mount and dismount sequence, removal of the old ribbon, rig sounds; views F.8.
9. Camera patch C written out as a For-integration diff in the notes; Low tier views F.9;
   perf runs; play-test rig steps.
10. `docs/notes/v2-callride.md`: what is done, what is not, every hook with file and
    lines, perf numbers, known faults.
