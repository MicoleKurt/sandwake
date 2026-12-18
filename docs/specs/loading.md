# Loading: a real 0 to 100 percent, then play without hitches

Track: device/load. Status: specification, no game code yet. Written from the code at commit
052cbab and from reading the sibling worktrees `scale-perf` and `look-ui`. No browser was run
for this document, so every duration below is either quoted from `docs/notes/release-prep.md`
(one machine, GPU shared with other work) or marked as an estimate. Step 1 of the build order
measures before anything is changed.

Owner's words this answers: "add a loading starting page so everything loads before starting
like upto 100 percent", "smooth on both pc and mobile while maintaining realistic graphics".

Files this track may write: `src/ui/loading.js`, `src/ui/loading.css`, `index.html` (the
`#boot` block, its inline style and script only), `src/main.js` (boot sequence and steps
only), new `src/core/preload.js`, new `tools/loadtest.mjs`, the `loadtest` script line in
`package.json`, tests `tests/device-load-*.test.js`, `docs/notes/device-load.md`.
Everything else is in section 10, "For integration".

---

## 0. What the code does today (read, not measured)

### 0.1 Boot order (`src/main.js`, `boot()`)

`installAtmosphere()` → events, settings, quality, engine → `step('world')` → input, terrain,
sky (sun, cascade lights, hemisphere light, fog), weather, dressing layout, bloom fields →
`step('scatter')` → `createScatterSystem` → `step('beacons')` → beacons → `step('glassbloom')`
→ glassbloom → `step('dressing')` → dressing → `step('ambient')` → ambient →
`step('creatures')` → worm, ride, player, camera, footprints, particles, objectives, tutorial,
save, audio, hud, menus, map, post (fourteen systems in one task) → `step('shaders', ctx)` →
`renderer.setAnimationLoop(...)`. The loader then polls: first frame, `terrain.stats`,
`terrain.farShadow.state`, `#title.ready`, and hands over at 60 s whatever the state
(`GIVE_UP` in `src/ui/loading.js`).

### 0.2 What is not built when boot returns

| Thing | Where | When it is really built |
|---|---|---|
| Ruins, skeletons, cairns, wrecks, the oasis (meshes, five textures, water, reflection target) | `dressing.js`, `jobs` run by `runJobs()` inside `update()` | Over many frames after boot (8 ms per frame on the title). `S.dressing.ready` says when. |
| Rock archetypes, camp dressing, brine pools, landmark plans, formation shapes and geometry, pavement tiles, small-rock chunks | `scatter.js`, `jobs` run inside `update()` | Over many frames after boot (`TITLE_SLICE_MS` 6 ms), streamed around First Camp while the title shows. |
| Chart survey (heights 1025², classes 513², sheet, hachures, labels) | `map.js` workers, `pump()` inside `update()` | After boot. `S.map.progress` 0..1. |
| Terrain tiles | `terrain.js` workers | After boot, around `camera.position` only. `terrain.stats.ready`. |
| Sand, rock and salt textures | `textures.js` worker | After boot. `getTerrainTextures().ready`. |
| Far dune shadow maps | `terrainShadow.js` workers | After boot. `farShadow.state.near.valid`, `.far.valid`. |
| The Waker's mesh group (seven materials, seven depth materials, two shadow proxies) | `wormMesh.js`: "Not added to the scene until `writeSpine` has run once" | At the first summon. It is not in `ctx.scene` before that. |
| The whole audio graph (noise buffers, a 12 s slow-noise buffer, two impulse responses, every synth, the score) | `audio.js` `unlock()` | Synchronously inside the first `pointerdown` or `keydown`, which is the click on Begin. |
| Chart view (view canvas, fog canvas, hatch pattern, first layout of `#map-root`) | `map.js` | At the first map open. |

### 0.3 Where shader programs first compile today

1. `getRockResources()` (`rockMaterial.js`), reached from the first `createRockMaterial(ctx)`
   in `createScatterSystem`: three `bakeTarget()` calls, each a real `renderer.render` of
   `BAKE_FRAG` (fbm and cellular noise). The first one compiles that shader synchronously.
   This is the likely bulk of the "scatter is one 14 to 21 s task" in release-prep.md: the
   rest of `createScatterSystem` only queues generator jobs. To confirm in step 1.
2. `bakeHideTextures()` (`wormMaterial.js`) in `createWormSystem`: the same pattern, part of
   the 2.5 s "creatures" task.
3. `step('shaders')` in `loading.js`: `renderer.compileAsync(scene, camera)`. It compiles the
   **wrong variants**. `WebGLPrograms.getParameters()` (three r187, lines 120, 179 to 189,
   217) reads `renderer.getRenderTarget()`: with no target bound the key gets
   `toneMapping = ACESFilmic` and `outputColorSpace = srgb`. The game draws the scene inside
   `EffectComposer`, into a half-float target, where the key is `NoToneMapping` and
   `srgb-linear`. So the 43 programs it built are never used, and the first frame builds the
   right ones synchronously. This, not only the post passes, is why release-prep.md saw 43
   programs after the pre-compile, 89 after the first frame and an 11 to 28 s freeze.
   `menus.js` (line 846) repeats the same call with the same wrong state before it enables
   Begin.
4. The first frame: every scene material in its real variant, every post pass
   (`sandwake-tone`, `sandwake-finish`, FXAA, bloom, `AOPass`, `ShaftsPass`), every shadow
   depth program (`sandwake-terrain-depth-2`, `sandwake-rock-depth-1`,
   `sandwake-glassbloom-depth-2`, three's shared `MeshDepthMaterial` in each object variant).
5. Later, in the title or in play: each dressing mesh as its job finishes; the oasis
   reflection pass (`createReflection` in `dressing.js` draws layer 1 with its own two lights
   and no shadows, so palms and reeds need a second program each, compiled when the water
   first enters the view); the Waker at the first summon; everything again when the quality
   preset changes (`SW_Q` in `sandMaterial.js`, `WK_POM` in `wormMaterial.js`, stone detail in
   `beacons.js`, and the number of cascade lights, which changes `NUM_DIR_LIGHT_SHADOWS` and
   so the key of every lit material).

### 0.4 Two facts about the title that matter at Begin

- The title camera orbits a point near (180, -260) at 140 m (`vistaPose` in `menus.js`).
  First Camp is at (0, 0). The terrain streams around `camera.position` only, so at Begin the
  camera jumps about 300 m and the finest terrain rings around the camp are not built. The
  refill runs after `game:start` at 24 tile uploads per frame (`APPLY_PER_FRAME_BOOST`).
  `scatter.js` already streams around First Camp while the title shows; the terrain does not.
- Continue starts at the saved spot, which can be kilometres away, at the saved time of day
  (`save.apply`), so the sun, the cascades and the far-shadow bake all change at that moment.

---

## 1. What "loaded" means

100% is shown when, and only when, every row below is true. `window.__sandwakeLoad.checks`
holds one boolean per row id, so a tool can see which one is missing.

| id | Ready means | How it is known |
|---|---|---|
| `systems` | All 22 systems of `SYSTEM_ORDER` exist | boot reached the end of creation |
| `textures` | Sand, rock, salt textures baked and uploaded; rock detail, macro and noise bakes done; the Waker's hide textures baked; dressing's five textures generated and uploaded; footprint mask, ambient 3D noise uploaded | `getTerrainTextures(renderer).ready`; `renderer.initTexture()` called for each (section 2.5) |
| `rocks` | Rock archetypes, camp dressing, brine pools, the landmark plan, every landmark's shape and coarse level, full detail for landmarks within `lod0` of the start spot, pavement rings and small-rock chunks around the start spot | `S.scatter.loadState` (section 10, hook S1) |
| `dressing` | Every dressing mesh built | `S.dressing.ready` |
| `chart` | Chart survey complete, minimap detail tile ready, chart view rehearsed once | `S.map.progress >= 1`; `S.map.warm()` done (hook M1) |
| `audio` | AudioContext created (suspended), buffers, bus graph, synths and score built | `S.audio.prepared` (hook A1). Only `resume()` is left for the first gesture. |
| `programs.main` | Every material of every object, in the scene or not (the Waker group, storm meshes, beacon beams, particles), has its program for the main pass in the key the game draws with (section 2.3), and the program reports ready | program list, `isReady()` |
| `programs.depth` | Every `customDepthMaterial` in use has its shadow program | same |
| `programs.reflect` | Oasis reflection variants of every object on the reflection layer | same |
| `programs.post` | Tone, finish, FXAA, bloom, AO and shafts programs for the starting tier; and, when Quality is Auto, the post programs of every preset on Auto's ladder (they are small) | same |
| `drawn` | Every object group has been drawn once through the real pass chain, with its real geometry and into the real target formats, and the shadow pass has drawn every caster type (section 2.4) | warm-up frames done, and two more frames created no program and uploaded no texture |
| `terrain` | Every terrain tile wanted for the title view and for the start spot is built, applied and drawn once | `terrain.stats.ready` with the start spot pinned (hook T1) |
| `shadow` | First near and far dune-shadow bakes valid, cascades rendered | `farShadow.state.near.valid && .far.valid` (far only on Low) |
| `character` | The Caller's mesh, cloak and materials built, compiled and drawn (part of `programs.*` and `drawn`, listed because the owner will look at it first) | as above |
| `tier` | The quality tier is settled: fixed by the setting, or Auto has taken its first decision behind the loading screen (section 2.8) | `ctx.quality.autoInfo?.state`, or not Auto |
| `title` | The title is ready and Begin and Continue are enabled | `#title.ready` |

"Start spot" is First Camp, and also the saved spot when a save exists (`S.save.load()`),
set by `main.js` as `ctx.world.startSpots = [{x, z, yaw}, ...]`.

Things first seen later and where they sit in the table: worm mesh, materials and effects
(`programs.main`, `programs.depth`, `drawn`); storm wall, streaks, air and puffs
(`weather.js`, in the scene but hidden: `programs.main`, `drawn`); beacon wake beam, crown,
shaft glow, decals and the one `beacon-light` (in the scene from creation: `programs.main`,
`drawn`); the finale (uniform changes only in `beacons.js`, `glassbloom.js`, DOM in `hud.js`:
nothing extra); the map (`chart`); the tether (`ride.js`, in the scene, hidden).

What 100% does not cover, stated on purpose:

- **A quality preset change in play.** Lit materials for another preset are a full second
  set of programs. Section 2.8 makes a change unlikely after 100% and says how it is shown
  when it does happen.
- **Continue to a spot far from the title view.** The ground within `PIN_RADIUS` of the saved
  spot is ready at 100%. The distant rings and the saved time of day's far-shadow bake load
  behind the arrival fade, which holds until they are in (hook U2, section 4.2).

---

## 2. How each item is prepared without freezing the page

All of this lives in new `src/core/preload.js`, driven by `src/main.js`. `src/ui/loading.js`
only shows progress; it no longer calls `compileAsync` itself.

### 2.1 Rules

- No planned main-thread task over 50 ms while loading. A call that cannot be split (one
  `renderer.compile()` over one batch, one warm-up frame, one system's `create`) is its own
  task with a yield before and after.
- The measured target on the development PC, alone on the machine: no long task over 250 ms
  from first paint to 100%. Hard requirement everywhere: no long task over 2 s.
- Every stage reports real units (jobs done of total, programs ready of total, tiles ready of
  total). Nothing is "eased" towards a number.

### 2.2 The pieces of `src/core/preload.js`

```js
/** Yield to the event loop; paints at most every `paintEveryMs` (default 100). */
export function createYielder({ paintEveryMs = 100, now = performance.now.bind(performance) } = {}): { yield(): Promise<void>, paint(): Promise<void> }

/** Run a generator in slices of `sliceMs`, yielding between slices. Resolves with its return value. */
export async function runSliced(gen, yielder, sliceMs = 12)

/** Pure: batch plan for a list of materials (section 2.3). Tested. */
export function planBatches(count, batchSize)

/** Pure: the cache key for a bake (section 5.3). Tested. */
export function bakeKey(name, size, sourceText)

export function createPreloader(ctx, { report, order }) → {
  state,                 // { done, partial, checks, programs: {total, ready, forced, leaked: []}, tasks: {...}, shaderErrors: [] }
  build(): Promise<void>,      // 2.6 pump: builders run without rendering until built
  compileNow(object): void,    // 2.3 queue an object's materials for the main set (non-blocking)
  compile(): Promise<void>,    // 2.3 every set, every program ready
  warm(): Promise<void>,       // 2.4 hidden warm-up frames (needs the animation loop running)
  settle(): Promise<void>,     // 2.8 tier decision, final checks
  afterFrame(dt, t): void,     // called by the loop while !state.done
  dispose(): void,
}
```

`report` is given by the loader: `{ begin(id), unit(id, done, total, detail?), end(id), note(text), fail(kind, err) }`.
`ctx.systems.preload` is set by `main.js` but is not in `SYSTEM_ORDER` (no per-frame update
after 100%).

### 2.3 Programs: compiled asynchronously, in the key the game uses

**The key must match play exactly.** `WebGLPrograms.getProgramCacheKey` depends on state that
is easy to get wrong. `preload.compile()` sets all of it before each `renderer.compile()`:

| Key input | In play | What `compile()` does |
|---|---|---|
| render target → `toneMapping`, `outputColorSpace` | scene, shadow and reflection passes draw into render targets: `NoToneMapping`, linear | Binds a private 4×4 half-float `WebGLRenderTarget` (`renderer.setRenderTarget(warmTarget)`) around the call, then restores. Never the default framebuffer. |
| lights (count of each kind, count of shadow-casting directional lights) | main pass: sun + cascade helpers + `sky-ambient` + `beacon-light`. Reflection pass: `rSun` + `rHemi`, no shadows. Post and bake quads: none (three draws them with a `Mesh` as the scene). | Per set, below. The main set runs only after `createBeaconSystem` (the last creator of a layer-0 light). |
| object kind (instanced, instance colour, skinned, morph), geometry (`color` with 4 items, `tangent`) | the real object | Compiles real objects with their real geometry, never a stand-in of another class. |
| fog (`fogExp2` is in every key, also for materials that ignore fog), environment | main and reflection: `FogExp2` from `sky.js`. Shadow pass, post and bake quads: no fog (three uses an empty scene there). No environment anywhere. | Per set, below. |
| material defines (`SW_Q`, `WK_POM`, `RK_HOLE`, `RK_PAVE`, `SW_FACE`, `SW_SWAY`...) | the tier in use | Compile only after `tier` cannot change any more for the stage (2.8 handles a change). |
| transparent + double sided | two programs (back, front) | `renderer.compile()` does both already. |
| last post pass draws to the screen | key has the renderer's tone mapping and sRGB | Post materials are compiled twice, once with the target bound and once with `null`. They are small. |

**The sets.** Each set is one or more `renderer.compile(object, camera, targetScene)` calls.
The third argument decides which lights and which fog go into the key, so it differs per set:

1. `main`: `renderer.compile(ctx.scene, ctx.camera)`, and
   `renderer.compile(S.worm.object3d, ctx.camera, ctx.scene)` (hook W1; the group is not in
   the scene). `compile()` walks hidden objects too, so storm meshes, the tether and empty
   particle pools are included.
2. `depth`: a throwaway group holding, for every distinct (depth material, object class,
   geometry attribute set) among the meshes of set 1 with `castShadow` and a
   `customDepthMaterial`, one stand-in of the same class (`Mesh`, `InstancedMesh` with the
   same `instanceColor` presence) sharing the **same geometry object and the same depth
   material instance**. Before compiling, each depth material gets the fields
   `WebGLShadowMap.getDepthMaterial()` will give it at the first shadow pass, from its
   caster's material: `side` (`shadowSide ?? {Front: Back, Back: Front, Double: Double}`),
   `alphaMap`, `alphaTest`, `map`, `displacementMap`, `displacementScale`,
   `displacementBias`. The call is `renderer.compile(group, sun.shadow.camera, ctx.scene)`
   with `ctx.scene.fog` set to `null` for the duration of the call and restored in a
   `finally` (the shadow pass draws with an empty scene: same lights, no fog). The stand-ins
   are dropped afterwards; the materials are never cloned and never disposed (a disposed
   clone would free the program it compiled). three's own shared `MeshDepthMaterial` cannot
   be reached from outside; its few small programs are left to the warm-up shadow pass (2.4),
   which is also the safety net for anything this set misses.
3. `reflect`: the objects of set 1 that have layer `REFLECT_LAYER` enabled, with
   `renderer.compile(obj, reflectCamera, ctx.scene)` where `reflectCamera.layers.set(REFLECT_LAYER)`
   (hook D1 exports the constant), so the light set is the reflection pass's own (`rSun`,
   `rHemi`, no shadows) and the fog is the scene's.
4. `post`: for each material found by walking `S.post.passes` (hook P1: each pass's own
   properties that are a `Material`, an array of them, or a `FullScreenQuad` with one), a
   `Mesh` on a full-screen triangle compiled as three draws it: `renderer.compile(mesh,
   orthoCamera)` with **no** target scene (no lights, no fog), once with the warm target
   bound and once with `null`. Plus "keeper" passes for the other presets on Auto's ladder:
   `new AOPass(camera, {samples})`, `new ShaftsPass(camera, samples)`,
   `new UnrealBloomPass(new Vector2(16, 16), ...)`, `new ShaderPass(FXAAShader)`, built at
   16×16 and kept alive in `preload` so their programs survive a composer rebuild.
5. `bake`: the bake quads of 2.5, compiled inside their own modules with their own scene.

After any `compile()` call the scene's light state belongs to that call's camera; the next
real frame rebuilds it, so nothing needs restoring, but no draw may happen in between.

**Batches and progress.** `renderer.compile()` builds shader source on the main thread
(`onBeforeCompile` string work, a few ms per material), so the sets are fed in batches:
`batchSize` 12 on desktop, 6 when `navigator.deviceMemory <= 4` or the device is touch-only.
After each batch `preload` reads the new entries of `renderer.info.programs` (three's
`WebGLProgram` objects: `name`, `cacheKey`, `isReady()`, `getUniforms()`, `getAttributes()`):

- With `KHR_parallel_shader_compile` (`renderer.extensions.has(...)`): poll `isReady()`
  every 16 ms, never blocking. `report.unit('shaders', ready, total, name)` gives true
  per-program progress. The next batch is submitted when at most `batchSize / 2` programs are
  still compiling, which bounds the driver's memory (phones).
- Without it: each new program is forced one per task with `program.getUniforms()` (this
  blocks until that one program has linked), with a yield between programs. The page is
  blocked for one program at a time, never the whole set.
- When a program is ready, `program.getUniforms()` and `program.getAttributes()` are called
  in slices, so the uniform and attribute lookups (a few ms each, about a hundred programs)
  do not land in the first frame.
- A program not ready after 60 s is recorded as failed (section 7) and skipped.

**Compile early, in parallel with building.** The driver compiles on its own threads. So
`main.js` calls `preload.compileNow(S.x)` right after each system from beacons onward is
created, and again for dressing and scatter meshes as their jobs finish (2.6); `compile()` at
the end only sweeps what is left. Expected effect: shader wall time overlaps the 10 to 20 s
of building instead of following it.

### 2.4 Warm-up frames behind the loading screen

A ready program is not the end. The first draw of each program with a given vertex layout
and target format can still cost (ANGLE on Direct3D builds its final shader variants at that
point; to confirm in step 1 with the per-frame program and long-task log), textures upload at
first use, shadow maps and the composer's targets are allocated at first use, and three's
shared depth material compiles in the first shadow pass.

`preload.warm()` runs after `compile()`, with the animation loop running under `#boot`
(opaque, so nothing is seen). Each animation frame is a normal title frame followed by one
warm-up draw from `afterFrame()`:

1. Take the next **group**: one top-level child of `ctx.scene` (`terrain`, `rocks`, the
   dressing root, each beacon group, weather meshes, effects...), or `S.worm.object3d`.
2. Save and override, for that group only: `visible = true` up the parent chain,
   `frustumCulled = false`, `InstancedMesh.count = max(1, count)`,
   `geometry.instanceCount` likewise, `castShadow` as it is; every other top-level child
   that is not a light, does not contain a light and is not the camera gets
   `visible = false`. **Lights are never hidden**: a hidden light changes the key of every
   lit material and the frame would compile a second, useless set. The Waker group is added
   to the scene for its frame and removed after.
3. Set `ctx.camera` to the warm pose for the group (start spot for most; a pose over the
   oasis for the water, so `water.onBeforeRender` runs the real reflection pass with
   `cam === camera`), mark every shadow-casting light `shadow.needsUpdate = true`, and draw
   through the real chain: `S.post.update(0, t)`.
4. Restore every saved value, the camera and the Waker's parent.

Then: the uploads still pending are flushed with `renderer.initTexture(tex)` one per task
(largest first: sand ripple 2048², rock detail 1024², hide maps), and the stage ends when two
consecutive normal frames create no program (`renderer.info.programs.length` unchanged),
upload no texture (`renderer.info.memory.textures` unchanged) and take under 50 ms.

After the last warm-up draw: every shadow-casting light gets `shadow.needsUpdate = true`
once more (a warm frame may have left the Waker in a cascade map), and one normal frame is
drawn before the cover lifts. This is the answer to the trap "warm-up changes what the first
real frame looks like": warm frames call no system `update`, advance no clock, emit no
event, and every overridden value is restored in a `finally`.

**Leak detector.** From 100% on, `preload` keeps `state.programs.leaked`: the `name` and
`cacheKey` of any program that appears in `renderer.info.programs` later, with the time and
`ctx.state.mode`. In debug builds it also logs `[preload] program compiled after load: ...`.
`tools/loadtest.mjs` fails on any leak in its windows. This is how a material added by
another track without a warm path is caught.

### 2.5 Bakes that compile a shader at creation

`bakeTarget()` (`rockMaterial.js`) and `bakeHideTextures()` (`wormMaterial.js`) render with a
shader nobody compiled, inside a system's `create`. Fix, by hooks R1 and W2: each module
exports `prepare…(renderer): Promise<void>` that (a) creates the bake material, (b) compiles
it with `renderer.compileAsync(quadScene, cam)` while its real bake target is bound, (c)
renders the bakes one per task. `main.js` awaits `prepareRockResources(renderer)` in the
`scatter` step and `prepareWakerBakes(renderer, quality)` in the `creatures` step, before the
systems are created; `getRockResources()` then finds its resources already made. With the
bake cache (5.3) a repeat visit skips both.

CPU work in `create` calls that stays synchronous (measure in step 1, split only if over
250 ms): `buildLUTTextures`, `buildSandMap` (64²), `bakeNoise3D(64)` in `ambient.js`,
`bakeMask()` in `footprints.js`, the Caller's mesh in `riderMesh.js`, plate and membrane
geometry in `wormMesh.js`. `main.js` puts a yield between every `createXSystem` call (today
fourteen run in one task), so each is its own task and the bar moves between them.

### 2.6 Building without rendering: the pump

Dressing, scatter, the chart and the terrain only build inside `update()`, and today the
only thing that calls `update()` is the frame loop, whose last system draws. `preload.build()`
runs the builders with no draw:

```
loop until built:
  S.world.update(dt, t)        // terrain dispatch and apply, far shadow, sky (sun direction)
  S.scatter.update(dt, t)      // one job slice, streamed around the start spot
  S.dressing.update(dt, t)     // one job slice
  S.map.update(dt, t)          // chart pump
  compileNow(new meshes since the last pass)
  report.unit(...) for rocks, dressing, chart, terrain
  await yielder.yield()        // paints every 100 ms
```

`dt` is the real time since the last pass, clamped to `MAX_DT` like the frame loop. The
camera sits at the first start spot for the whole pump (boot leaves it at (0, 60, 20), next
to First Camp, and `menus.js` has not run yet). The other eighteen systems are not updated
here: they have nothing to build. Each pass is about 25 ms of slices, so about three times
the build rate of a 60 fps title, with no draw cost. "Built" is: `S.dressing.ready`,
`S.scatter.loadState.ready`, `S.map.progress >= 1`, `terrain.stats.ready`,
`textures.ready`, far shadow valid. Workers (terrain, textures, far shadow, chart) keep
running through every other stage; nothing here adds a worker.

### 2.7 Audio, chart view, terrain at the start spot

- **Audio** (hook A1): `S.audio.prepare()` does what `unlock()` does today except `resume()`,
  the master fade-in and `music.start()`: `new AudioContext({latencyHint: 'interactive'})`
  (allowed without a gesture, it stays suspended), `createKit`, `buildGraph`, `createSynths`,
  `createMusic`. `prepare()` is called from `preload.build()`; `createKit` is the heavy part
  and gets a task of its own. `unlock()` then only resumes and starts.
- **Chart view** (hook M1): `S.map.warm()` lays out `#map-root` once with
  `visibility: hidden`, sizes the view canvas, builds the fog canvas and hatch pattern and
  draws the sheet once, so the first M press reuses all of it.
- **Terrain at the start spot** (hook T1): `terrain.setFocus(ctx.world.startSpots, radius)`.
  Tiles within `radius` of a pinned spot are wanted and split as if the camera stood there.
  `radius` is `quality.viewDistance` on Medium and above, `PIN_RADIUS` 1200 m on Low and on
  touch-only devices (memory). The pin is cleared 5 s after `game:start`.

### 2.8 Quality tier: decided before 100%

`scale-perf` replaces the Auto preset with a ladder (`AUTO_LADDER`, `createAutoTuner`): the
start rung is guessed from the GPU name (integrated GPUs start on Low), remembered in
`localStorage` (`sandwake.auto.v1`), and moved by measured frame time: render scale often,
preset "rarely". A preset move emits `quality:change`, which rebuilds the composer, changes
`SW_Q`, `WK_POM`, the cascade count and so every lit program: a multi-second freeze if it
happens in play.

- `preload.settle()` runs only when `ctx.quality.auto` and no rung is remembered: about 3 s
  of normal frames from the start-spot pose behind `#boot`, fed to the tuner (hook Q1:
  `qualityCtl.calibrate(frameMs)` returns the rung it would choose). If the preset changes,
  `compile()` and `warm()` run again for the new preset (first visit only; the stage label
  says so), and the result is remembered.
- After 100%, hook Q2: a preset step waits for `ctx.systems.preload.state.done` and is not
  taken in the first 60 s of play unless the frame time is over twice the target.
- When a preset step does happen in play, it is a declared event, not a hidden hitch:
  `scale-perf` already toasts "Graphics adjusted: ..."; `preload` listens to
  `quality:change`, runs `compile()` for whatever is new and reports the freeze in
  `state.tierSwitches`. `loadtest` reports these on their own line, outside the 100 ms budget.
- Recommendation to `scale-perf` (hook Q3, larger than a hook): keep the number of
  shadow-casting cascade lights constant across presets (unused cascades with `autoUpdate`
  off and a 16×16 map; the shader already selects live cascades by the `swShadowInfo.x`
  uniform). Then `NUM_DIR_LIGHT_SHADOWS` never changes and a preset step recompiles three
  material families, not everything.

---

## 3. Progress model

### 3.1 Stages

In order. The label is what the player reads; ids are what `step(id)` and the tests use.
Existing `await step('world' | 'scatter' | 'beacons' | 'glassbloom' | 'dressing' | 'ambient'
| 'creatures' | 'shaders')` lines in `main.js` keep their names and positions, so branches
that move system lines still merge.

| id | Label | Work | Units |
|---|---|---|---|
| `start` | Starting | bundle, renderer, settings, quality | 1 |
| `world` | Shaping the dunes | input, terrain, sky, weather, layout | systems created |
| `scatter` | Raising rock and stone | rock bakes (2.5), `createScatterSystem` | bake steps |
| `beacons` | Raising the beacons | beacons | 1 |
| `glassbloom` | Growing glassbloom | glassbloom | 1 |
| `dressing` | Setting ruins and bones | dressing system | 1 |
| `ambient` | Stirring the air | ambient | 1 |
| `creatures` | Waking the Waker | hide bakes, worm, ride, player, camera, footprints, particles, objectives, tutorial, save, audio, hud, menus, map, post, one task each | systems created of 14 |
| `build` | Building the world | the pump (2.6): rocks, dressing, chart, terrain, audio | sum of job, tile and survey units |
| `shaders` | Preparing light and shadow | `compile()` | programs ready of total |
| `warm` | Rehearsing the first moments | `warm()` | groups drawn of total, then textures |
| `settle` | Checking the ground at camp | start-spot terrain, shadows, tier (`Measuring this device` while calibrating) | checks true of total |
| `ready` | Ready | `#title.ready` | 1 |

### 3.2 The number

```js
// src/ui/loading.js, pure and tested
export function createProgress(weights)  // weights: Record<stageId, ms>
  .begin(id, now) .unit(id, done, total, now) .end(id, now)
  .value(now) → 0..1     .label() → string     .stalledFor(now) → ms
```

- **Weights are times.** A stage's share is its measured duration divided by the total.
  Defaults ship in `loading.js` as two tables, `WEIGHTS.cold` and `WEIGHTS.warm`, pasted from
  `npm run loadtest -- --emit-weights` (medians over the runs on the development PC). After
  each successful load the measured durations are stored (`localStorage`
  `sandwake.load.v1`: `{ v, tier, gpu, stages: {id: ms}, warm: true }`) and used as the
  weights of the next visit on that device, so the bar runs at an even pace there.
  Provisional defaults until step 1 measures the new pipeline (percent, cold): start 1,
  world 3, scatter 12, beacons 1, glassbloom 1, dressing 1, ambient 1, creatures 6, build 22,
  shaders 30, warm 12, settle 9, ready 1.
- **Inside a stage** the value is `done / total` of its units. When a stage's next unit is
  slow, a bounded time estimate fills in: at most 85% of the weight of the unit in progress,
  following elapsed time over that unit's expected time. It can never finish a unit.
- **Monotonic**: `value()` is the running maximum. If a total grows (more programs found),
  the fraction is held, not lowered.
- **Honest**: `value()` is capped at 0.99 until every check in section 1 is true. 100% is set
  by completion only, never by a timer. `GIVE_UP`, `SHADER_CAP` and `SHADOW_CAP` are removed.
  The debug shortcut "a tool started play, so complete" stays, only under `?debug=1`.
- **Never frozen for 2 s**: three layers. (1) No task over 2 s exists by design (2.1).
  (2) The fill is a compositor transition (`transform: scaleX`), set before any long call,
  and the track carries a compositor-only glint, so there is movement even while the main
  thread is busy. (3) `stalledFor()`: if no unit finished for 8 s the detail line appears
  with the running task in plain words ("Preparing light and shadow: 41 of 96"); at 20 s the
  slow-device choice appears (section 7). Time while `document.hidden` does not count.
- **Label**: the stage label; `aria-valuetext` is "42 percent. Preparing light and shadow."

### 3.3 Begin and Continue before 100%

Five locks, each tested:

1. `#app` and `#ui` are `inert` until `reveal()` (already so).
2. `#boot` is opaque and above them, and takes focus (`tabindex="-1"`) while loading.
3. `reveal()` is called from one place only, when every check is true (or the player chose
   "Start anyway", section 7, which sets `state.partial`).
4. `menus.js` enables its buttons only when `ctx.systems.preload.state.done` (hook U1); its
   own `compileAsync` and its 10 s timer are skipped when `preload` exists.
5. `loadtest` presses Enter and clicks where Begin will be, ten times during loading, and
   fails if `game:start` fires or `ctx.state.mode` leaves `'title'`.

---

## 4. Hitch budget after Begin

### 4.1 The budget

At a fixed quality tier, on the tier Auto chose for the device:

- First 60 s of play (from the first frame after the Begin or Continue fade lifts): no frame
  interval over 100 ms. Over 50 ms is a warning.
- The same in a window from 0.5 s before to 5 s after each of: first worm call
  (`horn:sound` → `worm:summoned`), first sight of the Waker (it enters the frustum), first
  mount (`ride:mount:start` → `ride:mount:done`), first storm (`storm:start`), first map
  open (`map:open`), first beacon wake (`beacon:wake:progress` → `beacon:lit`).
- No program compiled and no long task over 100 ms in any of these windows.

### 4.2 The arrival fade

`menus.js` fades to black for 0.6 s, then calls `startGame` (hook U2): the fade stays up
until `terrain.stats.ready` and one frame under 50 ms, at most 4 s, with the title's hairline
shown after 1 s. For Begin with the start spot pinned this adds nothing. For Continue to a
far spot it is where the distant rings and the saved hour's shadow bake finish. The 60 s
window starts when the fade lifts; frames under the fade are reported separately
("arrival: 0.8 s, longest frame 140 ms").

### 4.3 `tools/loadtest.mjs` (`npm run loadtest`)

```
npm run loadtest                         5 cold + 5 warm runs, desktop profile, full scenario
npm run loadtest -- --runs 3 --profile phone-portrait
npm run loadtest -- --load-only          stops at 100% (no play)
npm run loadtest -- --dev                dev server instead of the production build
npm run loadtest -- --headed --trace     one headed run, saves a Chrome trace of the worst hitch
npm run loadtest -- --emit-weights       prints WEIGHTS tables for loading.js
```

- **Serving**: `vite build`, then `dist/` served by a small static server inside the tool on
  127.0.0.1 under `/sandwake/`, so workers are bundled and the page runs at a sub-path, as
  on GitHub Pages.
- **Browser**: as `tools/shots.mjs` (installed Chrome, then Edge; `--use-angle=d3d11
  --enable-gpu --ignore-gpu-blocklist --mute-audio`) plus
  `--disable-renderer-backgrounding --disable-background-timer-throttling
  --disable-backgrounding-occluded-windows`. One browser at a time. Timeouts: 240 s to 100%.
- **Cold and warm**: each run uses `chromium.launchPersistentContext(dir)`. Cold = a new
  empty `dir`. Warm = the same `dir` relaunched, so the HTTP cache, the browser's shader
  cache and the bake cache are all present.
- **Profiles**: `desktop` 1600×900; `laptop` 1366×768; `phone-portrait` 390×844, device
  scale 3, touch, mobile user agent, CPU throttled 4× over CDP
  (`Emulation.setCPUThrottlingRate`); `phone-landscape` 844×390; `small-phone` 320×568 and
  568×320 (layout check only, `--load-only`).
- **In-page recorder** (`addInitScript`, before any game code):
  `PerformanceObserver({type: 'longtask', buffered: true})`; a `requestAnimationFrame` chain
  recording every interval; `performance.mark` entries written by the loader at each stage
  start and end (`sw:<id>:start`, `sw:<id>:end`); and, once `window.__sandwake` exists
  (`?debug=1`), a wrapper on `ctx.events.emit` that timestamps every event, plus a per-frame
  sample of `renderer.info.programs.length`, `renderer.info.memory.textures`,
  `.geometries`, `terrain.stats`, `S.scatter.loadState.jobs`, `ctx.quality.preset`,
  `performance.memory.usedJSHeapSize`.
- **Scenario** after 100% (real input where possible, `ctx.debug` where travel would take
  minutes): click Begin; walk and turn for 8 s; `debug.summon({distance: 230})`; when the
  Waker arrives `debug.mount()`; ride 15 s with a surge; `debug.storm(20, 0)`; press M, wait
  2 s, press M; dismount; then `debug.teleport` to 60 m from the nearest spire, wait until
  `terrain.stats.ready` plus 2 s (the teleport is excluded from the budget and reported on
  its own), hold the wake key until `beacon:lit`, wait 10 s. A second scenario, `--continue`,
  seeds a save 4 km from camp at a different hour and uses Continue.
- **Cause of each hitch**: for every frame over the budget the report gives the time, the
  window it fell in, the last event before it, and what changed in that frame: programs
  created (their names), textures or geometries created, terrain tiles applied, scatter or
  dressing jobs run, a quality change, a heap drop (garbage collection), an overlapping long
  task. Example line: `12.43 s  184 ms  worm:summoned +0.21 s  cause: 3 programs
  [waker-plate, waker-plate-depth, waker-membrane]`.
- **Several runs, spread reported**: per metric the median, minimum and maximum over the
  runs (time to first paint, to each stage, to 100%, longest task while loading, longest
  bar stall, programs at 100%, programs leaked after, hitches per window). A hitch seen in
  at least two runs at the same event is "reproducible"; seen once is "noise candidate" and
  listed, not failed. Exit code 1 when a reproducible hitch, a leaked program, a failed lock
  (3.3) or a stall over 2 s exists. Output: `shots/loadtest/<stamp>/report.md` and
  `report.json` (git-ignored).
- **What emulation proves and does not**: layout at phone sizes, touch-only code paths, the
  order and honesty of progress, relative cost between builds. It does not prove phone GPU
  speed or shader compile time (the PC's driver compiles), iOS Safari behaviour (no
  `KHR_parallel_shader_compile` guarantees, different audio unlock, tab memory limits), or
  thermal throttling. Those need a real phone; the notes file must say so next to every
  phone number.

---

## 5. Load time

### 5.1 Where the time goes now

From release-prep.md, one machine with a shared GPU, total 34 to 61 s:

| Part | Seconds | Kind |
|---|---|---|
| `createScatterSystem` | 13.9 (14 to 21) | one task; suspected: the rock bake shader compile (0.3 item 1) |
| beacons to ambient | 0.2 | |
| creatures block | 2.5 | one task; includes the hide bake compile |
| shader pre-compile | 5.1 | async, but the wrong variants (0.3 item 3): wasted |
| first frame | 28 (11 to 28) | one task; every real program, sync |
| terrain and shadows | 9.3 | workers |
| not counted before the bar ends | | dressing, scatter and chart jobs still running in the title and in play |

### 5.2 What gets faster, with expected gains (estimates until measured)

| Change | Expected gain | Why |
|---|---|---|
| Compile the right variants once | minus the 5 s wasted set; the 11 to 28 s freeze becomes parallel work with a moving bar | 0.3 item 3 |
| Start compiling while building (2.3) | shader wall time overlaps 10 to 20 s of building; on a machine with free cores the shaders stage shrinks to what building does not cover | driver threads |
| Pump without drawing (2.6) | building about 3× faster than at title frame rate, and finished before 100% instead of in play | no draw cost between slices |
| Async bake shader (2.5) | removes a 14 to 21 s freeze; total time about the same on first visit | same compile, off the main thread |
| Order: workers first | terrain textures, chart survey and far-shadow workers start in `world`, before anything else, and run under every later stage | already mostly so; `createMapSystem` moves up if scale-play agrees (hook M2) |
| Remove `menus.js` second pre-compile | minus up to 4 s on the title | wrong variants again |

### 5.3 Repeat visits

1. **The browser's shader cache.** Chrome keeps compiled programs on disk keyed by source.
   It only helps if the source text is identical each visit. Rule for every shader in the
   game (a test in `tools/loadtest.mjs` checks it): no time, random number or session value
   inside GLSL text or `defines`; the list of program keys at 100% must be equal on two
   runs. Expected: the shaders stage drops to a small part of its cold time. This is the
   largest repeat-visit gain and costs nothing; measure it (cold against warm) before
   building the next item.
2. **Bake cache** (`preload.bakeCache`, Cache Storage `sandwake-bake-v1`, raw RGBA as
   `Response(ArrayBuffer)`): rock detail, macro and noise; the Waker's hide maps; dressing's
   five generated textures; the chart sheet and its grids; the far-shadow maps for the title
   hour. Key = `bakeKey(name, size, sourceText)`, a hash of the bake's own shader or function
   text, so a code change invalidates it without a version number. Read at boot into memory
   (`peek(key)` is synchronous for the bake sites, hooks R2, W3, D2, M3); written after 100%
   in idle time (`requestIdleCallback`), never while loading; skipped when
   `navigator.deviceMemory <= 4` for the large ones. About 15 to 25 MB in all. A miss, a
   quota error or blocked storage is silent: the bake runs as on a first visit.
3. **Weights memory** (3.2) so the bar is even on this device.
4. **Tier memory** (`sandwake.auto.v1`, scale-perf) so `settle` does not calibrate again.

### 5.4 Targets

Provisional, to be confirmed or changed in the notes after step 1, never silently:

| Case | First visit to 100% | Repeat visit to 100% |
|---|---|---|
| Development PC (Intel UHD, Low tier), nothing else running | 40 s | 15 s |
| Desktop with a discrete GPU | 12 s | 6 s |
| Phone (cannot be measured here) | state the emulated number and that it is not a phone number | same |

In every case: first paint of the loading screen under 1 s after the HTML arrives, longest
bar stall under 2 s, no task over 250 ms on the development PC alone.

---

## 6. The look

The loading screen is the title's lockup on a dark ground: the same wordmark in the same
place, so at hand-over the dark ground fades to the vista and nothing else moves.

### 6.1 Layout (desktop and landscape tablets)

Values are look-ui's (`polish/tokens.css`, `title.css`, `fit.js`), repeated here because
`#boot` paints before the bundle:

- One design pixel `--b-u = 1px × clamp(0.85, min(w/1600, h/900), 1.4)`, set on `<html>` by
  the inline head script before first paint and on resize (same formula as `fitScale`).
  Compact when `h < 620 || w < 1100` (same as `isCompact`).
- Grid line `--b-gx: max(72u, 6vw)` (32u when compact). Column starts at `24vh` (12vh
  compact).
- Wordmark: the SVG of `polish/wordmark.js` `wordmarkSvg()` inlined in `#boot` (its header
  says it is built as a string so the static HTML can carry it), width
  `min(46vw, 760u)` (compact `min(52vw, 620u)`), `margin-left: -5.4%`. Ids are prefixed
  `b-wm-` so they do not collide with the title's copy. Until look-ui merges, the current
  `#title .logo` markup is used the same way.
- Under it, where the title has its menu (`9vh` below the lockup, on the grid line): the
  stage label, 12u, weight 600, tracking 0.18em, upper case, colour `--ink-2`; under the
  label a hairline track 240u wide, 1 px, `--hair`; the fill is `--ink`, `scaleX` from the
  left; the percent sits at the right end of the track in tabular figures. A second line
  (detail, `--ink-3`, same size) appears only when stalled (3.2).
- **The wake line is the second progress mark**: the teal `.wake` path under the dune crest
  (`pathLength="100"`, `stroke-dasharray="100"`) gets `stroke-dashoffset = 100 − percent`,
  so the wake draws across the wordmark as the world loads and is complete at 100%.
- Ground: `#0e0a07` with the existing low warm glow; no picture, no tips, no spinner.
- Colours and type: `--ink #f3ead8`, `--ink-2` 82%, `--ink-3` 66%, `--hair` 22%, teal
  `#58d6c4`, serif and sans stacks copied from `styles.css` (`--serif`, `--sans`). Web-safe
  stacks only; no font files.
- Hand-over: at 100% the label reads "Ready" for 300 ms, then `#boot` fades (0.6 s) while
  the title underneath already shows its lockup at the same coordinates and its menu fades
  in. Focus goes to Continue or Begin.

### 6.2 Phones

- Portrait (`w < 600`): column at `max(7vw, env(safe-area-inset-left))`, top `22dvh`;
  wordmark `min(86vw, 420px)`; label 12 px minimum; track `min(86vw, 420px)`; percent on
  the label line, right aligned.
- Landscape and short (`h < 480`): top `12dvh`; wordmark `min(44vw, 360px)`; label and track
  beside nothing else; the whole column fits 568×320 without scrolling.
- `dvh` with a `vh` fallback, so the address bar does not move the lockup. Safe-area insets
  on all four sides (`viewport-fit=cover` is the mobile engineer's head tag; the CSS is
  correct with or without it).
- Buttons in failure panels are at least 44 px high, full width under 480 px.
- The title's own phone layout is not settled in look-ui. Until it is, the hand-over on
  phones cross-fades the lockup (200 ms) instead of holding it; "For integration" item U3
  asks look-ui to adopt the same phone metrics.
- The touch note ("you cannot play") and the "Continue anyway" gate (`confirmTouch()`,
  `.b-touch`) stay only until the mobile engineer's touch controls land; then both are
  deleted and a phone goes straight to loading. This decision is theirs; the notes record
  which state shipped.

### 6.3 Accessibility

- `role="progressbar"`, `aria-valuemin="0"`, `aria-valuemax="100"`, `aria-valuenow`,
  `aria-valuetext` (percent and stage), `aria-label="Loading Sandwake"`.
- The stage label is the only `aria-live="polite"` text (thirteen changes at most); the
  percent is not announced. "Ready" is announced once.
- `prefers-reduced-motion: reduce`: no glint, no breathing glow, no wake drawing (the wake
  is shown complete and static), fill changes without transition, fade 0.2 s. The percent
  text is then the movement.
- `prefers-contrast: more`: track 2 px, `--ink` for all text. `forced-colors: active`:
  `CanvasText` for text and fill, `Canvas` ground.
- Contrast: ink on ground about 15:1, `--ink-3` about 7:1. No text under 11 px.
- Failure panels: `role="alert"`, focus moves to the first button, Details stays a
  `<details>`.

---

## 7. Failure and slow cases

| Case | Detected by | What the player sees | State for tools |
|---|---|---|---|
| No WebGL2 | inline head script (kept) | existing `nogl` panel | `failed`, `nogl` |
| A file failed to download | inline head script (kept) | existing `fetch` panel | `failed`, `fetch` |
| Context lost, also while compiling | capture listener on `#app` (kept) | existing `lost` panel, plus "Start with lower quality" when not on Low | `failed`, `lost` |
| Exception in boot or in `preload` | `try` in `startWithLoader`, `report.fail` | existing `error` panel with the stage id in Details | `failed`, `error` |
| A shader fails to compile or link | `renderer.debug.onShaderError` set by `preload` (needs `checkShaderErrors` true while loading); a program not ready after 60 s | If the material is critical (name starts `sandwake-terrain`, `sandwake-tone`, the sky dome): new `shader` panel, "Sandwake could not prepare its graphics", with GPU name, program name and the first lines of the log in Details, buttons Reload and "Start with lower quality". Otherwise loading continues, the object will be missing, and the error is logged. | `shaderErrors: [{name, log}]`; `failed`, `shader` when critical |
| No `KHR_parallel_shader_compile` | `renderer.extensions.has` | nothing different; programs are forced one per task (2.3), the bar still moves per program | `programs.forced` count |
| Workers unavailable | each system already falls back to the main thread | slower `build` stage, still sliced by the pump | `note` |
| Storage blocked (`localStorage`, Cache Storage throw or reject) | `try` around every access | nothing; default weights, no bake cache, no tier memory | `storage: 'blocked'` |
| Tab hidden while loading | `document.visibilityState` | nothing; timers pause the stall clock, work resumes on return (warm-up frames need animation frames) | |
| Very slow device | `stalledFor()` | 8 s without a finished unit: the detail line names the task. 20 s on one task: a quiet row under the bar: "This is taking longer than usual." with "Keep waiting" (focused), and "Start with lower quality" (sets the `quality` setting to `low` and reloads; hidden on Low), and on Low "Start anyway" (reveals the title with the percent as it is and the line "Some scenes will finish loading as you play"; sets `state.partial`). The bar never jumps to 100% by itself. | `state: 'slow'`, `partial` |
| Loading finished but a check is false after 120 s with no unit moving | watchdog over `checks` | the same slow row, naming the missing check | `checks` |

"Start with lower quality" uses `settings.set('quality', 'low')` then `location.reload()`;
it never edits the URL.

---

## 8. `src/main.js`: the new boot sequence

Only the boot sequence changes. Existing `step` lines stay where they are.

```js
export async function boot(container, step = async () => {}, report = NO_REPORT) {
  ...                                        // unchanged up to engine.resize()
  await step('world');
  ...                                        // input, terrain, sky, weather, layout
  ctx.world.startSpots = [{ x: FIRST_CAMP.x, z: FIRST_CAMP.z, yaw: FIRST_CAMP.yaw }];
  await step('scatter');
  await prepareRockResources?.(ctx.renderer);          // hook R1; absent → today's sync path
  S.scatter = createScatterSystem(ctx);
  await step('beacons');   S.beacons = createBeaconSystem(ctx);
  const preload = (S.preload = createPreloader(ctx, { report, order: SYSTEM_ORDER }));
  preload.compileNow(ctx.scene);                       // lights are final from here
  await step('glassbloom'); ...                        // each followed by preload.compileNow(new objects)
  await step('creatures');
  await prepareWakerBakes?.(ctx.renderer, ctx.quality); // hook W2
  for (const [name, create] of CREATURES) {            // worm ... post, one task each
    S[name] = create(ctx);
    report.unit('creatures', ++n, CREATURES.length, name);
    await step.tick();                                 // yield, paint at most every 100 ms
  }
  const saved = S.save.load?.();
  if (saved?.player) ctx.world.startSpots.push({ x: saved.player.x, z: saved.player.z, yaw: saved.player.yaw });
  await step('build');    await preload.build();
  await step('shaders');  await preload.compile();
  engine.renderer.setAnimationLoop(loop);              // loop body unchanged, plus:
                                                       //   if (!preload.state.done) preload.afterFrame(dt, elapsed);
  await step('warm');     await preload.warm();
  await step('settle');   await preload.settle();
  return ctx;
}
```

`step(id)` in `loading.js` becomes: end the previous stage, begin `id`, paint. `step.tick()`
is the shared yielder. `startWithLoader((step, report) => boot(container, step, report))`.
`window.__sandwake` is still withheld until `settle` ends, so tools that wait for it get a
finished game; `__sandwakeLoad` gains `checks`, `programs`, `tasks`, `partial`, `storage`,
`shaderErrors`, and keeps `state`, `stage`, `progress`, `fractions`, `times`, `failure`.

The mobile engineer's one import and one registration line go where they like among the
system lines; if their system builds anything, it reports through `step`.

---

## 9. Build order, ranked

1. **`tools/loadtest.mjs` first, then a baseline**: 5 cold and 5 warm runs of today's build,
   with the program log. Confirms or corrects 0.3 (wrong variants, bake compile) and 5.1.
   Nothing else starts before this is in the notes.
2. **Right-variant compile** (`preload.compile()` with the target bound, post in both
   states, depth stand-ins, the Waker group through hook W1, per-program progress, no
   `compileAsync` in `loading.js`). Removes the first-frame freeze. Smallest change, largest
   effect.
3. **The pump and the honest bar** (`preload.build()`, `createProgress`, stages and weights,
   yields between creates, `GIVE_UP` removed, the five locks).
4. **Warm-up frames and the leak detector** (`preload.warm()`, shadow refresh, texture
   flush, reflection pose).
5. **Bake compiles off the main thread** (hooks R1, W2). Removes the scatter freeze.
6. **Audio prepared, chart view rehearsed, start spot pinned, arrival fade** (hooks A1, M1,
   T1, U2).
7. **The look** (6.1 to 6.3) with captures at 1600×900, 1366×768, 390×844, 844×390, 320×568,
   568×320, at 0%, mid, stalled, 100%, and each failure panel.
8. **Failure and slow cases** (section 7), each forced once in a test page.
9. **Repeat visits**: shader-source determinism check, weights memory, then the bake cache.
10. **Tier settled before 100%** (hooks Q1, Q2, with scale-perf).

Each step ends with `npm test`, `npm run build`, a loadtest of at least 3 runs, and a line in
`docs/notes/device-load.md` with the spread.

### 9.1 Traps

- **Wrong key, compiled twice.** Any difference in the table of 2.3 gives a second program at
  first draw: a target not bound, the scene's fog on a depth or post material, lights passed
  to a post quad, a light hidden during a warm frame. Guard: `preload` counts the programs
  each warm frame creates (expected: only three's shared depth material variants) and
  records the rest by name in `state.programs.missed`; after `warm()`, the number of
  programs must not grow in two normal frames; the leak detector names any that do later.
- **Disposing what you compiled.** A program is freed when the last material using it is
  disposed. Never compile a clone and dispose it. Keeper passes stay alive in `preload`.
- **Warm-up that changes the first real frame.** Overrides restored in `finally`; no system
  `update`, no events, no clock; shadows forced to re-render after; one normal frame before
  the cover lifts. Check: a capture of the first frame after Begin with and without
  `?nowarm=1` must match.
- **Warm-up inside a render.** `renderer.compile()` resets the scene's render state; call it
  only between frames, never from `onBeforeRender`.
- **Instanced meshes with count 0, hidden parents, culled objects** draw nothing, so nothing
  is warmed. The override in 2.4 covers all three; a group whose draw-call count is 0 in its
  warm frame is reported.
- **Memory spikes on phones.** Batches of 6 with at most 3 compiling; one group per warm
  frame; one large texture upload per task; keeper passes at 16×16; start-spot pin limited
  to 1200 m; no bake-cache writes while loading and none of the large ones on low-memory
  devices; every throwaway scene, stand-in and bake material dropped at once. A lost
  context during loading goes to the `lost` panel with the lower-quality button.
- **The quality tier changing under the compile.** `scale-perf` corrects its GPU guess on
  `render:gpu`, and Auto can move. `preload` listens to `quality:change` from its creation;
  a change before 100% restarts `compile()` and `warm()` for what changed (programs already
  ready are kept by the cache).
- **`menus.js` enabling Begin by its own timer** (10 s of title updates). Harmless under
  `#boot` (inert), removed by hook U1.
- **Light visibility.** Hiding or showing a light, or adding a shadow-casting light, changes
  the key of every lit material. `beacons.js` already keeps `beacon-light` always present
  for this reason. Rule for all tracks: lights are created at boot and never toggled with
  `visible`.
- **Hidden tab.** No animation frames: `warm()` waits; the stall clock stops.
- **Measuring on this machine.** CPU at 100%, GPU at 97%: a single run proves nothing. Every
  number in the notes is a median with its minimum and maximum over at least 3 runs.

---

## 10. For integration (other engineers' files)

Each is small, additive and marked `// device: <why>`. `preload` works without any of them
(the item it serves then stays unprepared and `loadtest` reports it), except W1.

| id | File (owner) | Patch | Serves |
|---|---|---|---|
| W1 | `src/worm/wormSystem.js` (scale-play) | In the returned `system`: `get object3d() { return mesh?.object3d ?? group; }, // device: preload compiles and warms the Waker before the first summon` | first worm call |
| W2 | `src/worm/wormMaterial.js` | `export async function prepareWakerBakes(renderer, quality)`: build the bake material, `await renderer.compileAsync(scene, cam)` with the bake target bound, store the result where `bakeHideTextures` finds it. About 12 lines. | creatures freeze |
| W3 | same | In `bakeHideTextures`: `const hit = peekBake(key); if (hit) return fromPixels(hit);` and `offerBake(key, target)` after the bake. 4 lines. | repeat visit |
| R1 | `src/world/rockMaterial.js` | `export async function prepareRockResources(renderer)`: create the `BAKE_FRAG` material once, compile it asynchronously with a bake target bound, then run the three `bakeTarget` renders one per task and fill `resources`. `getRockResources` unchanged (it returns the prepared entry). About 14 lines. | scatter freeze |
| R2 | same | Bake cache peek and offer in `bakeTarget`, 4 lines. | repeat visit |
| S1 | `src/world/scatter.js` (look-props, scale-play) | In the returned object: `get loadState() { return { jobs: jobs.length, ready: archReady && !!camp && forms.length > 0 && forms.every((f) => f.mesh) && nearDone() }; }, // device: loading progress` with `nearDone()` true when no tile or chunk request for the current focus is pending. And in `update`: `const spot = ctx.world.startSpots?.[0] ?? FIRST_CAMP;` used for `sx`, `sz` on the title. About 10 lines. No time-slicing change is needed in `scatter.js` itself: its work is already in generator jobs; the freeze is in R1. If step 1 shows another synchronous block (suspect: `buildCampDressing` in the archetype job's callback), it becomes a generator job the same way. | rocks at the start spot, honest bar |
| D1 | `src/world/dressing.js` | `export const REFLECT_LAYER = CONV.REFLECT_LAYER; // device: preload compiles the reflection variants` | oasis first view |
| D2 | same | Bake cache peek and offer around `genBone`, `genStone`, `genWood`, `genBark`, `genRipple`. | repeat visit |
| T1 | `src/world/terrain.js` (look-terrain) | A `focus` array; in `visit()`, after `d` is computed: for each pinned spot within its radius, `d = Math.min(d, distance to that spot)`; the root loop bounds include the pinned spots; returned API gains `setFocus(spots, radius)` which sets `dirty = true`. About 12 lines. | terrain at the start spot |
| P1 | `src/fx/post.js` (scale-perf) | In the returned object: `get passes() { return composer ? composer.passes : []; }, // device: preload compiles the post programs`. And `export { TonePass }` so a keeper can be built for the no-FXAA variant. 4 lines. | post programs |
| P2 | `src/world/shadows.js` (scale-perf) | None needed: `preload` sets `shadow.needsUpdate` on the lights it finds by traversal. Note only: with scale-perf's static refresh, `needsUpdate = true` must still force a render (three does this). | shadow programs |
| Q1 | `src/core/quality.js` (scale-perf) | `calibrate(frameMs)` on the controller: feed frames to the tuner before play, return the rung. Their design; about 10 lines. | tier before 100% |
| Q2 | same | A preset step is held while `!ctx.systems.preload?.state.done` and for 60 s after `game:start` unless the frame time is over twice the target. | no tier freeze in the first minute |
| Q3 | `src/world/shadows.js` | Constant number of cascade lights across presets (2.8). Larger than a hook: a proposal, with the reason. | cheap tier change |
| A1 | `src/audio/audio.js` (scale-play) | Split `unlock()`: `prepare()` (context, kit, graph, synths, music built, `api.prepared = true`) and `unlock()` (`prepare()` if needed, `resume()`, fade-in, `music.start()`, `syncBeacons()`, `userTrack.onUnlock`). Expose `prepare` and `prepared` on the API. About 12 moved or added lines. Risk to check on a real iPhone: a context created outside a gesture. | no freeze on the Begin click |
| M1 | `src/ui/map.js` (scale-play) | `warm()` on the public API (2.7). About 12 lines. | first map open |
| M2 | `src/main.js` order | Create `map` earlier so its workers start sooner. Not done by this track: the fixed system order is PLAN 6.1. Proposal only. | load time |
| M3 | `src/ui/map.js` | Bake cache for the sheet and grids. | repeat visit |
| U1 | `src/ui/menus.js` (look-ui, scale-perf) | In `update()`, title branch: `if (ctx.systems.preload) { if (ctx.systems.preload.state.done) setReady(); } else { ...existing timer and compileAsync... } // device: Begin only at 100%`. 4 lines. | lock 4 |
| U2 | same | In `fadeThrough`: after `fn()`, keep `fade.classList` `on` until `ctx.systems.world.terrain.stats.ready` and one frame under 50 ms, at most 4 s. About 10 lines. | arrival |
| U3 | `src/ui/polish/title.css` (look-ui) | Phone metrics of 6.2 for the title lockup, so it does not move at hand-over. | look |
| F1 | all tracks | Rule, no patch: a new material is in the scene (or reachable from `preload`) at creation; lights are never toggled; no session value in shader text. `loadtest` enforces it. | everything |

Exact line ranges and the final text of each patch go in `docs/notes/device-load.md` as each
one is made or handed over.

---

## 11. Tests (Vitest, node)

`tests/device-load-progress.test.js`: `createProgress` is monotonic under any order of
calls; never reaches 1 before every stage ended; in-stage estimate capped at 85% of a unit;
growing totals do not lower the value; `stalledFor` ignores hidden time; label of the first
unfinished stage; weights from a stored table and from defaults.
`tests/device-load-preload.test.js`: `planBatches`; `runSliced` with a fake clock (slice
length respected, return value passed, exceptions surface); `bakeKey` changes with source
text and size; the override and restore of 2.4 on a mock object tree, including a throw in
the draw; depth stand-in class selection.
`tests/device-load-loader.test.js`: the five locks as far as they are pure (no `reveal`
before all checks; "Start anyway" only on Low; storage errors swallowed).
`tests/device-load-report.test.js`: the loadtest's pure parts (median and spread, hitch
windows, "reproducible" rule, cause attribution from a recorded frame log).
