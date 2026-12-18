# WP1 worm-sim: notes for the integrator

Package: Waker simulation, glue system, ride state machine, ride camera, player hooks.
Files: `src/worm/wormSim.js`, `src/worm/wormSystem.js`, `src/game/ride.js`,
`src/player/camera.js`, `src/player/player.js`, `src/core/debug.js` (summon/mount only),
`tests/worm-sim-sim.test.js`, `tests/worm-sim-ride.test.js`, `tools/views/worm-sim.json`.

## Must act on

1. **Breach and rear (spec and PLAN deviation).** `target-look.md` requires the front
   third 40-60 m above the dunes, so `BREACH_H` is 44 (spec 4.4 said 30) and the breach
   lasts `BREACH_T` ~4.9 s (spec: 3 s): a 1.2 s thrust out of the sand, a 2.5 g arc, a
   0.9 s levelling dive, so the fall reads heavy and the path bends with >= 20 m radius.
   The lift fades along the body over s 30-110 m and the arc-length march evaluates the
   weight at each node's own s, so segments stay at DS within 10% and adjacent frames never
   kink more than 0.25 rad (tested). The roar (not ridden) rears the front 84 m: shoulders
   heave first (1.8 s), the head follows (full height ~3.5 s, head speed < 30 m/s), an
   S-curve (lean back at the base, forward above, beak curled down), a slow sway, turned
   toward the target; the base heaves to emergence ~0.8; the column plants (speed <= 3).
   Ridden roar never pitches anything at or behind the saddle: jaw, sails and a head lift
   of at most 0.35 rad over s < 22. PLAN 3.2 ("~30 m") and spec 4.4 / 9.3 / 11 ("saddle
   rises about 30 m", 3 s) should be updated to 44 m and ~4.9 s.
2. **Mesh / material / fx interface: adapted to wp/worm-visual** (docs/notes/worm-visual.md).
   `wormSystem.js` now drives that package as it exists:
   - `mats = createWormMaterial(ctx)`, `mesh = createWormMesh(ctx, mats, opts)`,
     `fx = createWormFx(ctx, opts)` (extra `opts` are ignored by that package).
   - Every frame while present: `mesh.writeSpine(sim.spine, hx, hy, hz)` (world-space
     spine; the mesh keeps its own spine texture and group placement, so its `object3d`
     is **not** re-parented under a second moving group), `mesh.setVisible(inFrustum)`,
     rig uniforms written as `.value` into `mesh.uniforms` / material uniforms (`uJaw`,
     `uJawLow`, `uHeadYaw`, `uSail`, `uSpeed01` and `uSpeed`, `uGlow`, `uSurge`,
     `uDust`, `uWet`, `uSandColor` copied from the terrain material's `uSandColor` when
     present), `mesh.update(dt, t, rig)`, and `fx.update(dt, t, { spine, speed, emergence,
     velocity, phase, surging, rearing })` with `rearing = state.rear`. While no Waker is
     present: `mesh.setVisible(false)` and `fx.update(dt, t, null)` (clears wake points).
   - Older contract (no `writeSpine`, non-null `object3d`): parented under a group at the
     head and our head-relative `tSpine` is uploaded. Neither (the foundation stub): a
     temporary debug tube (closed, tapered wedge snout) is drawn from the spine.
   - Verified by copying the three wp/worm-visual files into this worktree, running
     `npm test`, `npm run build` and all package views (no page errors), then restoring the
     stubs before committing. **Merge wp/worm-visual and re-shoot the package views**; the
     committed branch alone still shows the debug tube.
3. **Additive state fields** (spec section 0, plus two): `state.worm.yawRate`, `surging`,
   `saddleFwd` (Vector3), `jaw`, `sub` (AI sub-step, e.g. 'far'/'pass'), `rear` (0..1);
   `state.ride = { phase, lean: {lat, lon}, quat, tether: {active, a, b, slack}, mountT }`.
   Please append to PLAN 6.2.
4. **Worm system public API** (used by ride.js, debug and shot views): `spawnApproach(target,
   { distance?, sandOnly? }) -> boolean` (false = no sand spawn found; the horn then says
   "Nothing answers here" and uses the 3 s failure cooldown), `spawnNear(center, dist)`
   (debug mount), `setPhase`, `setRidden`, `addVigor`, `remove`, plus read-only `sim`,
   `spine`, `tSpine`, `rig`, `realMesh`. Ride system: `machine` (now also
   `summonFailed()`), `summonNow({distance})`, `mountNow()`.
5. **Ride camera: spec 8.1 table revised** (art review). Default close chase framing:
   28-34 m behind the saddle (speed), 18 -> 14 degrees elevation, 6 m lateral offset to the
   outside of the turn (springy, keeps its side when straight), look-at 32-36 m ahead of
   the saddle and 3.5 m below the body line so the head and leading curve sit in the frame,
   FOV 60-62 at cruise to 76 at surge (+2 kick). The mouse wheel blends to the old wide
   framing (40-55 m, 18 -> 13 degrees, FOV 78-92). The elevation is higher than the
   review's 9-12 degrees because worm-visual's lateral sails hide the saddle from a lower
   camera (checked in captures). Mount and exit blends swing up through a 14 m arc so the
   path from a side-on foot camera does not cut through the body; a blend that would start
   more than 150 m away snaps. Please update the spec 8.1 table.
6. **Camera**: `yaw` and `pitch` have setters (the shots harness assigns them; before
   this change the assignment was silently ignored, so the foundation's own views now
   really use their yaw/pitch). The shake is a trauma model (spec 8.1) shared by all modes;
   `shake(amount)` still works. `camera.ride` exposes ride-camera internals (shot views
   set `orbitYaw`, `orbitPitch`, `zoom`, `mouseIdle`). On foot, while `state.worm.rear`
   is over 0.3 and the animal is in front, the view tips up so the reared head stays in frame.
7. **Rider orientation**: while riding or dismounting, `player.js` applies
   `state.ride.quat` (saddle frame times lean); while mounting the figure stays upright on
   `player.yaw` and slerps to `ride.quat` over the last 30% of the flight. WP2's rider
   mesh may read `state.ride.lean` for cloth.

## Behaviour notes

- Nodes are placed along the head path at true 3D arc length (path plus breach lift); the
  lift weight is evaluated at each node's own arc distance, so the body does not stretch.
- Heading convention: forward = (sin h, cos h); increasing h turns screen-left, so the D
  key maps to `steer = -1`. Player yaw = heading + PI (the figure faces -z).
- `rockDistance` is a ring search (~0.5 ms). The sim keeps a lazily filled 16 m grid of
  exact distances (1-Lipschitz lower bounds, at most ~23 m low) for the head and feelers and
  the stun gradient, and queries the exact distance only within 30 m of rock, at most once
  per step. Riding around a butte averages < 0.3 rockDistance calls per step once warm
  (tested). The grid could move to the terrain worker at load; not needed so far.
- Summon: 24 candidates over the full circle at 350-600 m, never on rock or within 60 m of
  it; the approach line must keep 80 m from rock except over the last 100 m before the
  player (`min(80, playerRock - 10)`). Fallback: the sand candidate with the most clearance.
  Approach watchdog: no 30 m of progress in 8 s, or two collisions, switches to 'leaving';
  a horn while the Waker is leaving or more than 700 m away respawns it.
- Circle: the orbit centre walks away from rock (up to 30 m from the player) and the radius
  shrinks to `clamp(max(clear - 45, offset + 26), 35, 60)`; inside 26 m of the player the
  head path blends to "away" (tested with rock 45 m from the player).
- Dismount side and push-out velocity use the saddle / touched node's own forward, not the
  head heading. `mountReady` also requires `rear < 0.05`.
- Tests live in `tests/worm-sim-*.test.js` (spec 9 named `wormSim.test.js` / `ride.test.js`);
  `worm-sim-motion.test.js` covers breach shape, rear staging, ridden roar, the approach
  watchdog, circling near rock and rock-sensing cost.
- Shot views: `waker-approach-far` (emergence 0.12 at ~250 m), `waker-approach` (pass at
  ~40 m), `waker-rear`, `waker-circle`, `ride-mount`, `ride-mount-side` (0.8 s into a
  side-on mount), `ride-cruise`, `ride-surge`, `ride-wake` (wide front-quarter view of a
  surging ride for bow wave, spray, plume, furrow and berm), `ride-breach`, `ride-turn`.
  The on-foot views search for a spot and facing with a clear view of the ground 40-170 m
  out, so the creature is not hidden by a swell.
- No new particle types were registered: all Waker FX belong to `wormFx.js`.
