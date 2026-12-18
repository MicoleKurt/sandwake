# Storms and ambient life: integration notes

Package files: `src/world/weather.js`, `src/fx/ambient.js`, `src/core/debug.js` (`storm()` only),
`tests/weather-*.test.js`, `tools/views/weather.json`. Nothing else was edited. This notes file is
outside the declared files; the integrator decides whether package notes live in `docs/notes`.

## New public surface (PLAN 6 should list these, with this merge)

| Where | What |
|---|---|
| `ctx.world.storm` | 0..1 storm envelope from the pure scheduler (12 s smootherstep in, hold, 15 s out). Unchanged contract. |
| `ctx.world.stormWarning` | 0..1 during the 20 s before a storm, 1 while it lasts, 0 otherwise. |
| `ctx.world.stormFog` | `{ density, color }` (spec 7.2): this frame's fog density after the storm terms (warning haze +15%, the dust ahead of the arriving wall, gust-breathing visibility) and the fog colour. |
| `ctx.world.windPush` | `Vector2`, m/s: the storm's push on a walking player (1.6 * storm * gust, x0.2 in the lee of rock 1.5 m higher 6 m upwind). |
| `ctx.world.wind.strength` | Now continuous: the storm boost eases in with the warning and out with the ramp-out, and the value is critically damped (about 2 s). |
| `ctx.systems.world.weather` | `startStorm()` (PLAN name), `triggerStorm(duration = 75, warning = 0)`, `schedule` (read-only: `phase`, `countdown`, `storm`, `warning`, `windBoost`, `duration`), `push`, `lateUpdate(dt, t)` (called by the ambient system). |
| events | `storm:start` when the ramp begins, `storm:end` when it returns to 0 (also on `debug.calm()`). Listens for `debug:storm` and `game:complete` (no storm for 180 s; a warning already under way runs on). |
| `ctx.systems.particles` types | `spindrift` (crest streamers) and `devilDust` (dust devil debris), registered by `ambient.js` on its first update. |
| `fx/ambient.js` exports | `makeDustMaterial`, `refreshDustLighting`, `advanceDustFlow`, `qualityName`, `isCrest`, `traceCrest`, plus pure helpers used by the tests. |
| debug (`?debug=1`) | `debug.storm(duration, warning)`, `debug.wind(strength or null)`, `debug.calm()`, `debug.dustDevil(distance)`. |

## Integrator actions

1. **Player push and footsteps.** `weather.js` displaces `state.player.position` by `windPush * dt`
   in mode `foot` (it runs before `player`). `player.js` counts that drift as walking, so an idle
   player in a storm emits `player:step` (about 4 in 5 s). Either subtract `ctx.world.windPush * dt`
   from the stride distance in `player.js`, or let the player system apply `windPush` itself and
   remove the displacement in `pushPlayer()` so it is not applied twice.
2. **Storm fog.** Weather applies its fog terms to the shared height fog in `lateUpdate()`, which the
   ambient system calls after the sky has written the frame's fog (spec 7.2 gives fog to weather).
   If `sky.js` later reads `ctx.world.stormFog` itself, remove the write in `lateUpdate()`.
3. **Requests to the sky owner** (`sky.js`), which this package cannot do from its own files:
   - A front-line shadow: dim the sun on the ground as the wall arrives
     (`ctx.systems.world.weather.schedule` and `wallDistance()` give the distance); today the ground
     stays in full sun until the storm envelope rises.
   - Tint the fog and sky horizon toward the wall's brown as it arrives, so the brown front does not
     give way to a paler fog of a different colour.
   - Optionally modulate fog density with wind-advected world-space noise (this package's
     `storm-air` slices do this locally, within 90 m).
4. **Request to the sand-material owner** (`sandMaterial.js`): the saltation veil of realism-bible
   2.7 (wind-advected noise that brightens albedo and softens ripples on windward slopes and crests,
   with the footprint fade). This package only adds ground-hugging wisps within about 65 m; the
   veil is what carries blowing sand out to the horizon.
5. **Item 4 of the previous version of these notes is withdrawn.** The dark radial bands at dusk
   came from this package's old draped sand sheets, not from `sandMaterial.js`; the sheets are gone.
   Do not change `sandMaterial.js` for it.
6. **Storm grade.** `src/fx/post.js` already desaturates and warms the frame from `ctx.world.storm`,
   so the spec's CSS `mix-blend-mode: color` overlay was not added (it would double the grade).
7. **Shared dust shading.** `weather.js` imports `makeDustMaterial`, `refreshDustLighting`,
   `advanceDustFlow`, `qualityName` and `STREAK_BOX`/`AIR_PERIOD` from `fx/ambient.js`. Both files
   are this package's; if the integrator prefers, move the shared block to a neutral module
   (for example `src/fx/dustShading.js`) that both import.
8. **Camera stub and quality in the shot harness.** The camera stub has no yaw/pitch setters, so the
   views aim by setting `state.player.yaw` and emitting `game:start {continued: true}`; pitch stays
   at 0.12. `quality.js` ignores `?quality=high` and Auto falls to Low in slow headless frames, so
   the views call `ctx.settings.set('quality', ...)`.
9. **Depth texture.** Billboards and wisps fade against a ground plane or their own height above
   the ground because no scene depth texture is exposed. If `post.js` exposes one, the soft-particle
   fade of realism-bible section 6 can replace those approximations, and storm dust can move to a
   half-resolution target.

## Budgets (per preset)

| | Low | Medium | High | Ultra |
|---|---|---|---|---|
| Storm streaks | 1,500 | 4,000 | 8,000 | 12,000 |
| Storm billows | 16 | 40 | 40 | 60 |
| Storm-air slices | 3 | 4 | 6 | 6 |
| Storm wall (lobes + body) | no | no | yes | yes |
| Ground-drift wisps | 70 | 140 | 240 | 340 |
| Crest streamer instances | 12 | 28 | 42 | 56 |
| Dust devils (8 debris puffs each) | 1 | 2 | 3 | 3 |
| Birds | 5 | 7 | 9 | 9 |
| Motes | 0 | 150 | 300 | 300 |

All dust noise samples one baked 64^3 tiling noise volume (built once, about 10 ms at startup).
Every wind-driven motion is integrated per frame on the CPU (`createDustFlow`), never `time * speed`.
No allocation in any `update`.
