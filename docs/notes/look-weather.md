# look/weather: storm and wind realism pass

Branch `look/weather`. Direction: `docs/specs/storm-realism.md`. All art procedural; no assets.

## What was built

| Spec item | State | Where |
|---|---|---|
| 0 Foundations | Done | `weatherLook/tiers.js`, `noiseBake.js` (flow 256^2 RG8, gust 64^2 R8, billow volume 64^3 RG8 baked ~3 ms a frame over the first frames), `gustField.js` (one gust field, CPU sampler = GPU texel maths), `groundWindow.js` (two toroidal R32F height levels, 0.5 m / 2.5 m, nearest-first fill), `dustKit.js` (shared uniforms, `hg`, `dustLit` with the 1.15x / 2.2x brightness limit, `gustAt`, `groundH`, far terrain shadow, material factory). Field axes are the prevailing wind and every pattern is sampled relative to a snapped camera origin (no swing or crawl far from the origin). |
| 1 Front | Done, close range weak | `weatherLook/haboob.js`. 620 m tall (+-22%), drawn 8.4 km wide with a bow, 28 m/s on every tier, on the horizon 90 s before the ramp (`APPROACH`, start distance `min(2716, 0.8 * viewDistance)`). Density field = foot held back, face leaning back, lobes and clefts plus stacked rounded billow rows, inverted-Worley cauliflower crown. Ray-marched wall-space bake (sun, ambient, depth, alpha; light marched toward the sun) refreshed one strip a frame; one displaced shell with eroded crown detail on Medium+. Periodic in 2560 m so the bake wraps without a seam. |
| 2 Light inside | Done | `stormLight.js` (pure), `stormSky.js`, `index.js afterSky/lateUpdate`. Canopy cover by direction; key `K = mix(1, 0.06 + 0.12 (1 - density), sunCover)` applied relative to the table (never doubled); ambient rises and ground ambient lerps toward sky under the canopy; cascade shadow strength x (1 - sunCover); fog colour away from / toward the sun and glow from the light table's own full-storm horizon; lull/band density `beta x (0.45 + 1.1 gust)`. Storm sky shell after the dome: canopy edge, lighter overhead, sun smear and a dull disc that comes and goes, overhead streaming (Medium+). Inside the storm the shell uses the fog in-scatter itself, so sky and fogged land meet without a seam. |
| 3 Streaming air | Done | `stormAir.js`. View slices (Low 2, Medium 3, High 5, Ultra 6) sampling one wind-aligned, height-sheared field; only the air's own in-scatter colour, brighter where denser; nearest slice (3 m) between lens and Caller drawn last. Old billows and dark slices deleted. |
| 4 Saltation sheet | Done (calm streamers subtle) | `saltation.js`. Two nested grids snapped to their lattice, heights and normals from the ground window, 1-3 shells whose height scales with the storm (10-30 cm in a breeze, up to 0.9 m in a storm). Meandering streamers, windward and flats only (dead air under slip faces), grazing-path boost, wake round the Caller, `dustLit` with the far terrain shadow (cool and dull in a dune's shadow). |
| 5 Grains | Done | `grains.js` lens specks (within 6 m, all view directions) and streak ribbons (3-10 m, fade by projected length), pixel-clamped; `grit` particle type emitted off the Caller's downwind side at `storm x gust`. Old 1.5k-12k streaks deleted. |
| 6 Crest plumes | Done | `crests.js` (pure brink test: lip with a 1.2 m drop in the lee, across the wind only; rejects ridges along the wind and swells) scanning the far ground window; `crestPlumes.js` stateless sprites per brink, stretched along velocity, lit by the terrain shadow at their height, faded near the lens. |
| 7 Edges | Mostly | One clock (front distance) drives the wall fade, canopy sweep, sun cut and `storm:front`; lulls via the gust field; clearing = canopy fades with the envelope plus a 120 s dust tail (fog x3 plus a small additive haze, sheet runs on at calm strength). Tier switch or teleport mid-storm rebuilds without the 1 s fade. |
| 8 Particles | Done | `fx/particles.js` (API unchanged): HG forward lobe with the shared brightness limit, cool sky-only ambient in shade, soft fade into the sand via the ground window, 64-bucket back-to-front sort on Medium+. `opts.stretch` not added. |
| 9 Deposit | Interface | `ctx.world.sandDrift = { cover, gust }` (rises 1/40 s of full storm, decays over 180 s). |
| 10 Dust devil | Not started | Ambient's strip is untouched. |

## Files touched

New: `src/world/weatherLook/{index,tiers,noiseBake,gustField,groundWindow,dustKit,stormLight,haboob,stormSky,stormAir,saltation,grains,crests,crestPlumes}.js`, `tests/weather-look.test.js`, `tools/views/look-weather.json`, this file.
Changed: `src/world/weather.js` (old wall, lobes, billows, air slices and streaks removed; `WALL_SPEED` 28, `APPROACH` 90, `wallDistance` finite from the approach; debug hooks; push follows the gust field), `src/fx/particles.js`.
`buildWallLobes`, `stormFogTerms` and every other export of `weather.js` are kept.

## Published state and debug hooks

- `ctx.world.wind.gust` (0..1 at the player), `ctx.world.stormLook = { cover, sunCover, density, gust, visibility, frontDistance, handledBy: { sky, light } }`, `ctx.world.sandDrift`, `ctx.world.weatherLook = { owns, groundWindow, items }`, event `storm:front`.
- `ctx.debug.front(m | null)`, `ctx.debug.gust(v | null)`, `ctx.debug.weatherLook(name, on)` with names `front sky light fog air sheet grains plumes grit`.
- Storm views fast-forward the scheduler in their `js` (`schedule.update(0.05, true)` x N) so a frame is the same storm time whatever the headless frame rate.

## Quality gating (`tiers.js`, read from `ctx.quality.preset`, refreshed on `quality:change`)

| | Low | Medium | High | Ultra |
|---|---|---|---|---|
| Ground window | far only, 128 cells/frame | both, 256 | both, 512 | both, 512 |
| Wall bake | 256x64, 10 steps, 1/16 a frame, 1 light tap | 512x128, 16, 1/8, 1 tap | 768x192, 24, 1/8, 2 taps | 1024x256 |
| Wall erosion taps | 0 | 1 | 2 | 2 |
| Sky overhead taps | 0 | 1 | 2 | 2 |
| Air slices | 2 | 3 | 5 | 6 |
| Sheet shells / radius | 1 / 40 m, storms only | 2 / 110 m | 3 / 160 m | 3 / 160 m |
| Specks / ribbons / grit | 300 / 150 / 60 | 800 / 400 / 150 | 1500 / 900 / 300 | 2500 / 1400 / 300 |
| Brinks x sprites | 24 x 6 | 64 x 10 | 128 x 14 | 192 x 14 |
| Particle sort | no | yes | yes | yes |

Low already takes two of the spec's fallbacks pre-emptively (sheet radius 40 m; no sheet in a calm wind). The wall stays on Low.

## Cost

Measured with the `[perf]` frame-rate line of the debug overlay in headless Chrome, `lw-pb-*` views (Low and Medium x calm / windy / approach / inside), before (commit 4fcb418) and after. The GPU was shared with several other agents' captures during both runs and the numbers are noise-dominated (the same baseline view read 13 fps in one run and 51 fps in another), so they prove nothing either way:

| fps | low calm | low windy | low approach | low inside | med windy | med approach | med inside |
|---|---|---|---|---|---|---|---|
| before | n/a (hitch) | 13 / 51 | 22 | 18 | 26 | 25 | 24 |
| after | n/a (hitch) | 35 | 22 | 39 | 13 | 21 | 19 |

By construction: inside a storm the old 3-6 full-screen slices with three 3D fetches each and 16-60 billows are replaced by 2-5 slices with two 2D fetches and a gust fetch, and 1.5k-12k streaks by 450-2400 specks and ribbons. Outside a storm, new cost is the wall (one shell plus a bake strip, only from the approach to the arrival), the sheet in a calm wind (Medium+ only) and plumes (small sprites). CPU: ground window 128-512 `heightAt` a frame (~0.15-0.6 ms), brink scan 400 candidates a frame only while the wind is active, volume bake once at boot (~3 ms a frame for the first frames). **The integrator should measure on the Intel UHD machine** with `lw-perf-*` (or `lw-pb-*`-style views) and, if Low is slower, set `plumeSprites: 0` and `wallStrips: 32` on Low first.

## What the integrator must wire

Nothing is required: every interface has a fallback inside this track. Requests to other owners (spec section 6):

- `sky.js`: may take over the storm sky / fog / light (`stormLook.handledBy.sky / .light = true`); otherwise this track draws the storm sky shell and rewrites the shared fog colour objects after the sky.
- `terrainShadow.js`: multiply far shadow strength by `1 - stormLook.sunCover`.
- `sandMaterial.js`: glitter x `1 - stormLook.sunCover` and ripple contrast x `1 - 0.5 sandDrift.cover`. Glitter is still visible inside a storm (sand owner).
- `post.js`: storm grade weight 0.6 -> 0.3.
- `player/cloth.js`: replace its private gust sine with `0.6 + 0.8 * ctx.world.wind.gust`; listen to `storm:front`.
- `fx/ambient.js`: skip updating `ground-drift` and `crest-streamers` when `ctx.world.weatherLook.owns` says so (this track hides them by name).
- `audio.js`: `storm:front`, `stormLook.density`.

## Unfinished / known issues

- **Front under ~200 m**: the shell fades between 170 m and 20 m and the canopy takes over; the close view (`lw-front-overhead`) reads as translucent veils and a flat canopy, not a towering rolling foot. It needs a near-field treatment (a second, denser near shell or a camera-local volume slice set).
- Calm-wind streamers (`lw-sheet-golden`) read as a sunlit haze over the slopes more than as distinct sinuous snakes; storm sheet reads well.
- Item 10 (dust devil) not started; ambient's strip remains.
- Extra wall shells (35 m / 80 m deeper) not built: the single shell is displaced by the baked depth instead.
- Tier switch / teleport do not fade over 1 s.
- `wx-*` views were not re-aimed (`wx-crest-streamers`); `lw-crest-*` positions are the spec's computed ones.
- The X3595 "gradient instruction in a loop" and `f_rockH` / `f_ApplyFXAA` warnings come from other owners' shaders (present on the baseline commit); this track's shaders compile without warnings.
- The region title card shows on the first capture of a run (UI, not weather).
