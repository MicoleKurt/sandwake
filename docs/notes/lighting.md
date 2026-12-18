# Lighting package notes (wp/lighting)

Owner files: `src/world/sky.js`, `src/world/lightTable.js` (new), `src/world/shadows.js` (new),
`src/fx/post.js`, `src/fx/ao.js` (new), `src/fx/shafts.js` (new), `src/fx/grade.js` (new),
`src/core/quality.js`, `src/core/engine.js` (unchanged), `tests/lighting-*.test.js`,
`tools/views/lighting.json`.

## What other packages can rely on

All existing contracts are kept: `installAtmosphere()`, `fogUniforms()`, `DAY_SECONDS`,
`START_TIME`, `PLANET_DIR`, `ctx.systems.world.sky.{sun, hemi, dome}`, `ctx.world.sunDir /
sunColor / fogColor`, `uWakePoints` and tile attributes (untouched), all quality fields.

Changed meaning (same names):
- `ctx.world.sunColor` is still the key light colour times its intensity (irradiance), as
  `particles.js` expects. It is the ring-light at night.
- `sky.hemi`: `color` = sky irradiance (Table 1A sky colour x sky E), `groundColor` = sand
  bounce irradiance, `intensity` = 1. `hemi.color * hemi.intensity` is still "the ambient".
- `sky.sun` is the key light *and* shadow cascade 0 (finest box, 18-40 m half size). Its
  `shadow.camera` box is no longer the only shadow box. Layers enabled on
  `sky.sun.shadow.camera` (for example the Waker's shadow-proxy layer) are mirrored to every
  cascade each frame, so such casters cast into all cascades.
- `quality.shadowRange` = half size of the outermost cascade (the area that has sun shadows).
- `fogUniforms()` now returns five uniforms (`swFogParams`, `swFogAir`, `swFogSun`,
  `swFogSunColor`, `swFogGlow`). Code that merges the returned object (particles.js does) needs
  no change.
- `PLANET_DIR` moved lower (about 12 deg up, still NNW) so the planet sits in normal third-person
  frames; the night key comes from `RING_LIGHT_DIR` (planet azimuth, 24 deg up, bible 1.1).

Added:
- `ctx.world.atmo.uniforms` (bible 0.8, shared by identity; read-only for other packages):
  `uSunDir` (true sun, may be below the horizon), `uKeyDir` (direction actually lit from: sun
  clamped to >= 3 deg, or the ring-light), `uSunCol` (key hue), `uSunE`, `uSkyCol`, `uSkyE`,
  `uBounceCol`, `uFogHorizon`, `uFogSunSide`, `uBetaDust`, `uHDust`, `uBetaAir`, `uHAir`,
  `uFogBase`, `uExposure`, `uShadowStrength`, `uNight`, `uStorm`. Also on `sky.atmo`.
- `swCascadeShadow()` GLSL function, available in every program that includes
  `shadowmap_pars_fragment` with shadows on (returns 0..1, 1 = lit, strength applied).
- `float swSunShadow` GLSL global, declared in `shadowmap_pars_fragment` (always, 1.0 by
  default) and set by the patched light loop to the sun's cascaded shadow. Code after
  `#include <lights_fragment_begin>` reads it instead of regex-capturing the stock
  `getShadow( directionalShadowMap[ i ] ...)` line, which no longer exists for the sun.
- `swShadowInfo` uniform (x = live cascade count), shared by reference through
  `THREE.ShaderLib`; custom ShaderMaterials with `lights: true` merge `cascadeUniforms()` from
  `world/shadows.js`.
- `sky.cascades` (cascade manager: `lights`, `sizes`, `invalidate()`).
- `quality.shadowCascades` (half sizes, finest first), `quality.aoSamples`, `quality.shaftSamples`.
- `?quality=low|medium|high|ultra` URL parameter pins a preset for the page load (the
  screenshot harness already passes `quality=high`; before this it was ignored and captures
  ran on Auto, which switches preset mid-run).
- `ctx.systems.post.debugAO = true` shows the AO buffer; `ctx.systems.post.bloom` is the bloom pass.

## How the shadows work (for anyone touching materials)

Cascaded sun shadows with no per-material setup. The sun plus 0-2 helper DirectionalLights
(intensity 0, `castShadow`) each own one shadow map; boxes are fixed-size, texel-snapped,
centred on the ground ahead of the camera, and follow the continuous key direction (no
quantised hops). `installAtmosphere()` patches three's `lights_fragment_begin`: light 0 (the
sun) gets `swSunShadow = swCascadeShadow()`, lights 1..count-1 (the helpers, by the live
`swShadowInfo.x`) are skipped, and every other directional light - shadowed or not - takes
three's stock path with its own `getShadow`. Every MeshStandard/Physical/Lambert/Phong
material (including onBeforeCompile ones) receives all cascades. After the loop, `directLight`
still holds the shadowed sun, so sandMaterial's code after `#include <lights_fragment_begin>`
(wrap light, glitter) keeps working, and wp/sand's `directLight.color *= swSunFactor` (far
horizon shadow) still multiplies the sun after the cascade term: in a pixel both cover, the
result is the product, which never goes below full shadow (no double-darkening below the
ambient floor).

Presets (half sizes, 2048 maps unless noted), sized for the bible's casters (Caller, rocks,
scatter, Waker) now that terrain shadows itself through wp/sand's baked horizon term:
Low `[90]` @1024, Medium `[40, 160]`, High `[22, 100, 320]`, Ultra `[18, 80, 400]`. Cascade 0
re-renders every frame; the others alternate frames (`FULL_RATE_CASCADES = 1`), so Medium
costs about 1.5 cascade renders, High 2 and Ultra 2 per frame. Normal-offset bias 1.4 texels,
depth bias 3 cm + 0.6 texel; on coarse maps (texel > 10 cm, Low) 0.8 texel and 0.35 texel so
the Caller's shadow stays attached to the feet. PCF radius 1-1.5 texels (three's PCF is a
5-tap rotated Vogel disc; wider kernels only add grain). Checked at t = 0.26 (sun 3 deg) with
no acne on High (`lt-lowsun-acne`) and Low (`lt-low-acne`).

## Integrator: please act on these

1. **Camera yaw/pitch in `tools/shots.mjs` are ignored.** `camera.js` exposes `yaw` and
   `pitch` as getters only, so `cam.yaw = view.yaw` silently does nothing and every default
   view is captured at whatever yaw the camera had. Fix in `src/player/camera.js`: add
   `set yaw(v) { yaw = v; }` and `set pitch(v) { pitch = clamp(v) }` (or a `setView(yaw,
   pitch)` used by the harness). My `tools/views/lighting.json` views aim the camera by
   injecting one frame of mouse look through `ctx.input.look` as a workaround; they keep working
   after the fix.
2. **Exposure is the bible's Table 1A exactly** (`EXPOSURE_TRIM = 1.0`, noon 1.2; pinned by a
   test). It is tuned for wp/sand's bible sand albedo. On main's old sand material (albedo
   ~0.56 luminance) lit sand reads pale and creamy (noon Y ~190, S 0.22): that is the old
   material, not the light. Verified on a scratch merge of wp/lighting + wp/sand + wp/rocks:
   noon lit sand `#C19F77` (target `#D0AC7C`), noon cast shadow Y 53-57 (target 68), noon
   horizon `#ABAEAF` (`#B6B8B4`), golden antisolar horizon `#A59CA5` (`#AFA3A2`), golden sky
   within 15 deg of the sun hue 29-32 (amber, was lavender), camp-dawn 0.02% of pixels below
   Y 16 (was 9%).
3. **Terrain must not cast into the shadow map** (bible 1.5): wp/sand already sets
   `castShadow = false` on terrain and adds the far horizon term. The cascade sizes above
   assume that merge; on main alone (terrain still casting) dune-on-dune shadows end at the
   outer cascade.
4. **wp/caller (`riderMesh.js`)**: its regex on the stock
   `directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ]...`
   line no longer finds the sun (that line now only exists for non-sun shadowed lights), so
   `gCMain` would stay 1.0. Replace the regex with `gCMain = swSunShadow;` placed after
   `#include <lights_fragment_begin>` (the first replace on
   `getDirectionalLightInfo( directionalLight, directLight );` still matches and can stay).
5. **wp/worm-visual**: enabling `SHADOW_LAYER` on `sky.sun.shadow.camera` keeps working; the
   cascades mirror the sun's layer mask every frame.
6. **Shadow-casting DirectionalLights from other packages**: add them after the sky system is
   created (scene order decides which lights three sorts first). They get their own stock
   shadow and lighting; they are never mistaken for cascades (the skip uses the live cascade
   count). Point and spot lights are unaffected.
7. **A custom ShaderMaterial that wants the sun shadow** (e.g. a particle shadow tap): build it
   with `lights: true`, merge `cascadeUniforms()` and call `swCascadeShadow()`, or sample
   `sky.sun.shadow.map` with `sky.sun.shadow.matrix` (cascade 0 only).
8. **Colour pipeline is single-pass:** the scene renders to a half-float target, exposure + ACES
   (three's exact operator) + black lift + grade + sRGB happen once in post.js's tone pass.
   Materials must not tone map or encode themselves. Do not add `OutputPass` anywhere.
9. **AO** (High/Ultra only, 12/16 samples, half res, 2.5 m disc): rotated by a 4x4
   interleaved-gradient tile and cleaned by one 4x4 depth-aware box blur; a thickness test
   (samples > ~1 m nearer the camera are ignored) prevents halos behind figures; multi-bounce
   lift instead of a squared term. The tone pass floors it at 0.6 and fades it in pixels that
   are already in cast shadow. Measured contact band at the Caller's base and at a spire base:
   9-20% darker than open sand, never black (noon cast shadow under the feet Y 53 vs 37
   before). `ctx.systems.post.debugAO = true` now shows the raw AO buffer (`lt-ao-debug-*`).
10. **Performance.** Medium now runs no SSAO, and its second cascade at half rate; with wp/sand
    the shadow pass no longer draws terrain at all. Tiering: AO High+, shafts High+ (low sun
    near the frame only), bloom Medium+, MSAA 4x on High/Ultra (FXAA on Low/Medium), shimmer
    High+ with a high sun. I still could not get trustworthy frame times: the headless GPU
    here is a shared, loaded integrated chip (overlay fps in one run: Low 34, Medium 44, High
    31, Ultra 18 - Low slower than Medium shows the noise). Please measure the `lt-perf-*`
    views (they print overlay fps through `console.warn`) on a GTX 1650-class GPU after the
    wp/sand merge and record ms/frame here. If High misses 60 fps: `high.msaa = 0, fxaa = true`
    first, then drop High's third cascade.

## Integration status (integration branch)

1. Camera setters: `camera.js` already had `yaw` / `pitch` setters on integration; the harness
   aims views with them. Nothing to do.
2. Exposure: `EXPOSURE_TRIM` 1.0, noon 1.2 kept. terrain.js's foundation-sky albedo boost
   (`uSandComp`) was always on because the sky is created after the terrain; it is now off.
3. Terrain casting: wp/sand round 2 casts near tiles again (<= 96 m, plus a low-sun corridor).
4. riderMesh: the sun term reads `swSunShadow` (set after the cascade line inside the loop,
   which also carries the cloak translucency, and again after the chunk).
5. / 6. No other package adds a shadow-casting DirectionalLight (dressing's reflection lights
   do not cast and live on the reflection layer).
7. Particles take the far terrain shadow through `sampleAt()` instead (no shadow tap).
8. No `OutputPass` anywhere.
9. Storm nights: integration had darkened the storm fog and removed the storm exposure lift at
   night; sky.js now scales the table's storm sky, fog and ambient down with `L.night`.
10. Performance on the owner's Intel UHD (headless, `sand-perf-*`): Medium GPU frame median
    18.6-20.9 ms with terrain (11.0-15.2 ms without), High 37.8 ms (20.1 ms without).
