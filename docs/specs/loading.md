# Loading and brand, v2: a premium 0 to 100 percent screen, and the Sandwake logo

Track: v2/loading. Status: built. Written from the code at commit 720669f; where the build
differs from this plan (measured weights, no Waker rehearsal needed, menus not held, texture
uploads, Low-preset shadow rule, mark size) see `docs/notes/v2-loading.md`, "LOADING log";
for the review-2 fix round (recorded rock bakes, HUD rehearsal, silent workers, held user
track, measure checks) see "LOADING fix round (review 2)" there.
This replaces the earlier device/load plan (in git history at 720669f). Its findings about
shader keys are kept (section L4); its larger items (load-test tool, bake cache, quality-tier
calibration, start-spot pin, arrival fade) are out of this round and listed in L10.

Direction: a premium loading page with a real percentage, everything loaded before the game
starts, plus a logo and a thumbnail for the game.

Files this track writes: `index.html`, `src/main.js` (boot sequence only), `src/ui/loading.js`,
`src/ui/loading.css`, new `src/ui/loading/*`, new `src/core/preload*.js`, `public/brand/*`,
`public/favicon.svg`, `tools/brand/*`, `tools/check-release.mjs` (social card and brand file
allow-lists only), `tests/loading*.test.js`, `tests/brand*.test.js`,
`tools/views/v2-loading.json`, `docs/brand.md`, `docs/notes/v2-loading.md`, this file.
For L10 also: new `src/world/terrainTiles.js`, `pin` and `retireSilent` in `src/world/terrain.js`, `spot`
in `src/core/save.js`, `groundAt` on the player system, `tests/loading-saved.test.js`.
For L11 also: new `src/core/arrival.js`, the `held` lines of the main loop in `src/main.js`, and
`fadeThrough` with its listeners in `src/ui/menus.js` (UI track's file, listed in the notes), and the
cover wait in `tools/playtest.mjs`.
No other file is edited. `README.md` and `package.json` are not edited.

Hard limits: nothing from any existing film, book or game (names, lettering, symbols,
imagery). No downloaded assets or fonts, no audio files. The only mention of another work is
the existing credit line in Credits and README.

---

# PART 1: LOADING

## L1. Rules

1. First paint is the loading screen: markup and critical CSS are inline in `index.html`, so
   it shows before any script runs. No WebGL, no canvas, no web font, no image request.
2. The percentage is real. It is the weighted sum of stages (L2), each stage reports units of
   finished work, and the number never goes down. The shown number may lag the real one (it
   rises at most 40 points per second so jumps read as motion) but is never ahead of it.
   100 is set only when every check in L5 is true.
3. The title is not shown and Begin cannot be pressed before 100: `#app` and `#ui` are
   `inert` under an opaque `#boot` until `reveal()`, and `reveal()` has one caller.
4. Never stuck: each stage has a stall timeout (L6) with a plain message, Retry and Keep
   waiting.
5. No edits to other tracks' files. Progress comes from wrapping their existing calls in
   `main.js` and `preload.js` and from reading their existing public state (L3).

## L2. Stages, weights, and the exact calls each one wraps

Weights sum to 100. `sync` units finish inside `boot()` in order; `async` units finish later
(workers, sliced jobs) and are polled by the pump (L3). A stage's fraction is its sync share
times sync units done plus its async share times async units done, with the split below.

| # | id | Label shown | Weight | Sync units (file: call) | Async units (how it is known) | Stall timeout |
|---|---|---|---|---|---|---|
| 1 | `module` | Loading the game | 3 (plan 4) | bundle downloaded, parsed and `startWithLoader()` entered (`src/ui/loading.js`) | none | 30 s (inline script) |
| 2 | `engine` | Starting the renderer | 2 | `src/main.js`: `installAtmosphere()`, `createEvents()`, `createSettingsSystem()`, `createQuality()`, `createEngine()` (`src/core/engine.js`, makes the WebGL2 context), `createDebug()`, `engine.resize()` | none | 15 s |
| 3 | `terrain` | Shaping the dunes | 12 (plan 14) | 30%: `createInputSystem`, `createTerrainSystem` (`src/world/terrain.js`), `createSkySystem`, `createWeatherSystem`, `computeDressingLayout`, `bloomFieldsFor` + `setLandmarkExclusions` (6 units) | 70%: `terrain.stats`: 60% of it the title view, `(tiles - pending) / tiles`, done at `stats.ready`; 40% the ground at a saved spot, `pinnedReady / pinned` (L10; without a save it follows the title's tiles) | 60 s |
| 4 | `textures` | Baking sand and stone | 6 (plan 10) | 30%: `getRockResources(ctx.renderer)` (`src/world/rockMaterial.js`, exported and cached per renderer; called from `main.js` just before `createScatterSystem` so its three bakes are a task of their own) | 70%: `getTerrainTextures(renderer).ready` (worker, 40%); `terrain.farShadow.state.near.valid` and `.far.valid` (15% each; soft cap 8 s after the terrain is ready, as today, because the bake can be off) | 60 s |
| 5 | `scenery` | Raising rock, ruins and beacons | 22 (plan 14) | 40%: `createScatterSystem`, `createBeaconSystem`, `createGlassbloomSystem`, `createDressingSystem`, `createAmbientSystem` (5 units) | 60%: `S.dressing.ready` (30%); scatter settled (30%): `renderer.info.memory.geometries` unchanged over 45 pump passes while `S.scatter.update` runs | 90 s |
| 6 | `waker` | Waking the Waker | 5 (plan 6) | 70%: `createWormSystem` (`src/worm/wormSystem.js`; runs `bakeHideTextures` inside `createWormMaterial`), `createRideSystem` | 30%: the Waker's mesh group captured and drawn once (L4.3) | 45 s |
| 7 | `caller` | Dressing the Caller | 12 (plan 8) | 50%: `createPlayerSystem` (`src/player/player.js` → `createRiderMesh` → `createCallerHead`, which starts `headBake.worker.js`), `createCameraSystem`, `createFootprintSystem`, `createParticleSystem` | 50%: head bake messages seen on the worker tap (L3.2), one unit per message, done when the message with `final: true` has arrived and the loop has then run (messages + 2) frames, since `head.update()` applies one per frame. Soft cap 20 s after the loop starts (the main-thread fallback bake cannot be seen). | 60 s |
| 8 | `interface` | Drawing the chart | 12 (plan 6) | 50%: `createObjectiveSystem`, `createTutorialSystem`, `createSaveSystem`, `createAudioSystem`, `createHudSystem`, `createMenuSystem`, `createMapSystem`, `createPostSystem` (8 units, one task each) | 50%: `S.map.progress` (0..1, public getter in `src/ui/map.js`) | 60 s |
| 9 | `audio` | Tuning the wind | 2 (plan 4) | the audio graph built before the first click (L4.4) | none | 20 s |
| 10 | `shaders` | Preparing light and shadow | 12 (plan 18) | none | programs ready of programs created (L4.1) | 90 s |
| 11 | `frames` | Rehearsing the first moments | 12 (plan 14) | none | 70%: warm groups drawn of total; 15%: three quiet frames; 15%: `#title.ready` and terrain ready at the title view (L4.2) | 60 s |

The system creation order in `main.js` does not change (PLAN 6.1). Only the yields between
calls and the `step(id)` names change. Label rule: while `boot()` is inside a step the label
is that step's; during the pump it is the earliest unfinished stage; at 100 it is "Ready".

Weights are the first estimate from the timings in `docs/notes/release-prep.md`. Step 1 of
the build (L9) measures three loads and corrects the table in `src/ui/loading/stages.js`.

## L3. How progress is reported without touching other tracks

### L3.1 Files

- `src/ui/loading/stages.js`: the table above as data (`STAGES`: id, label, weight, sync
  share, timeout). Pure.
- `src/ui/loading/progress.js`: `createProgress(STAGES)` → `{ sync(id, done, total),
  async(id, key, done, total), finish(id), complete(), value(), percent(), stageId(),
  label(), stalledFor(now, hidden) }`. Pure, tested. `value()` is a running maximum; a
  growing total holds the fraction instead of lowering it; `percent()` is
  `floor(value * 100)` capped at 99 until `complete()` is called.
- `src/ui/loading/view.js`: the DOM (`#boot`): sets `aria-valuenow`, the fill transform, the
  number, the label, failure and timeout panels; the display easing; the fade.
- `src/ui/loading/flags.js`: parses `?loadhold=`, `?loadfail=`, `?loadstep=` (L8). Pure.
- `src/ui/loading.js`: `startWithLoader(boot)`, wiring only. Keeps `window.__sandwakeLoad`
  with `state`, `stage`, `progress`, `fractions`, `times`, `failure`, and adds `percent`,
  `stageId`, `soft` (soft caps taken), `timeouts`.
- `src/core/preload.js`: `createPreloader(ctx, report)` → `{ pump(), compile(), warm(),
  state, dispose() }`. `src/core/preload-workers.js`: the worker tap.
  `src/core/preload-warm.js`: pure helpers (group list, override and restore, quiet detector).

### L3.2 The three ways a system reports, none of which edits it

1. **Wrapped calls in `main.js`.** `boot(container, report)` calls each `createXSystem(ctx)`
   as today, then `report.sync(stageId, ++n, total)` and `await report.tick()` (a yield that
   paints at most every 100 ms). Fourteen systems that ran in one task become one task each.
2. **Public state polled by the pump.** `terrain.stats`, `getTerrainTextures().ready`,
   `terrain.farShadow.state`, `S.dressing.ready`, `S.map.progress`, `S.audio.ready`,
   `renderer.info.memory`, `renderer.info.programs`, `#title.ready`. All exist today.
3. **The worker tap.** Before any system is created, `main.js` calls `tapWorkers()`, which
   replaces `window.Worker` with a subclass that records, per script URL, the number of
   messages received (`addEventListener('message')` on each new worker, read only). The head
   bake (`headBake.worker.js`) is followed this way; the other five workers already have
   public state. The original `Worker` is restored at `reveal()`. A worker that never sends
   a message (or fails to load) ends the load with the download panel (L6).
4. **Recorded GPU bakes** (fix round). `getRockResources(renderer)` bakes four textures inside
   one synchronous call, and on a cold start the first draw of each bake program blocked the
   main thread until the driver had compiled it (30 to 55 s for the micro-detail program on
   Windows, D3D11). `core/preload-bakes.js` runs that call with `renderer.render` recorded
   instead of executed, compiles the recorded programs with `compileAsync` while boot goes
   on, and the preloader replays the draws one per frame once they are ready (part `rock` of
   the textures stage); the warm phase waits for them before the title. A recorded shader that
   calls its height function five times for the slope is rewritten to one call in a loop
   (`singleCallSite`), which cuts that compile to 2 to 4 s.

### L3.3 The pump (building without drawing)

Dressing, scatter, the chart and terrain build only inside `update()`, and the frame loop
would draw, which compiles every shader in one frozen task. So after the last system is
created `preload.pump()` loops `S.world.update`, `S.scatter.update`, `S.dressing.update`,
`S.map.update` with a real clamped `dt`, reports the async units of stages 3, 4, 5 and 8,
and yields each pass. It ends when those four stages are finished or soft-capped.

## L4. Warm-up method

### L4.1 Shaders: asynchronous, in the key the game draws with

The game draws the scene inside `EffectComposer` into a half-float target, so the program
key has no tone mapping and a linear output; `compileAsync` with no target bound (what
`loading.js` and `menus.js` do today) builds a set that is never used. `preload.compile()`:

- makes a private 4×4 half-float `WebGLRenderTarget`, binds it, and for each top-level child
  of `ctx.scene` calls `renderer.compileAsync(child, ctx.camera, ctx.scene)` (the third
  argument gives the scene's lights and fog to the key), restoring the target after each call
  returns its promise. Hidden objects are walked too (storm meshes, tether, particle pools).
- progress: after each call, `renderer.info.programs` is read; units are programs whose
  `isReady()` is true of programs created. With `KHR_parallel_shader_compile` nothing blocks;
  without it each call blocks for one child only.
- while `preload` lives, `ctx.renderer.compileAsync` is shadowed on the instance by a function
  that resolves at once after this stage (and restored at `reveal()`), so the second, wrong
  compile that `menus.js` starts before it sets `#title.ready` costs nothing.

Shadow depth programs, post passes and the oasis reflection variants cannot be reached from
outside their modules; they compile in the warm frames below, one small task each.

### L4.2 First frames, drawn under the cover

`#boot` is opaque, so frames drawn to the real canvas are not seen. After `compile()`,
`main.js` installs the animation loop with one change: `menus` is not updated until
`preload.state.warmed`, so the camera stays at the boot pose beside First Camp (where Begin
puts the player) and `#title.ready` cannot be set early. Then `preload.warm()`:

1. One normal frame (all systems but `menus`). The post chain, shadow maps and targets are
   created here.
2. One frame per **warm group**: every object in the scene that has a material and is not
   visible, grouped by top-level ancestor, plus the Waker group (L4.3). For that frame the
   group is forced visible up its parent chain, `frustumCulled = false`, instance counts at
   least 1; then `S.post.update(0, t)` draws through the real chain; every value is restored
   in a `finally`. Lights are never hidden or shown (that would change every lit key). No
   event is emitted and no clock advances in these draws.
3. Quiet detector: three frames in a row that create no program, no texture and no geometry
   (`renderer.info`).
4. `state.warmed = true`: `menus` starts updating, the title camera takes its vista, terrain
   streams there. Wait for `#title.ready`, `terrain.stats.ready`, and three more quiet
   frames; set `shadow.needsUpdate` on every shadow light; then 100 and `reveal()`.

`window.__sandwake` (debug) is withheld until the loop is installed, so
`tools/playtest.mjs`, which waits for it and then for `#title.ready`, keeps working. Under
`?debug=1`, a tool that has already started play completes the loader at once (as today).

### L4.3 The Waker, without a hook

Its mesh group joins the scene only at the first summon. `preload.warm()` rehearses one:
`ctx.events.emit` is shadowed with a no-op, `ctx.state.worm` and `ctx.state.mode` are
copied, the scene's children are listed, `S.worm.spawnNear(FIRST_CAMP, dist)` and one
`S.worm.update(1/60, t)` run, the new child is the Waker group, `S.worm.remove()` runs, the
state copy and `emit` are put back. The group is then a warm group like any other (added to
the scene for its frame only). If no new child appears, `soft.waker = 'not captured'` is
recorded and loading goes on.

### L4.4 Audio, without a hook

`audio.js` builds its whole graph in `unlock()` on the first `pointerdown` or `keydown` on
`window`, which is the click on Begin. In the `audio` stage `preload` dispatches one plain
`new Event('pointerdown')` on `window` (the only other window listener for it is
`userTrack.js`, checked), so `unlock()` runs now: the context is created suspended, buffers,
buses, synths and score are built, and the real first click only resumes it. Done when
`S.audio.ready` is true. Browsers log one autoplay warning; that is expected. Fix round:
during that synthetic gesture `audio.userTrack.onUnlock` is held and called on the first
trusted `pointerdown` or `keydown` (the Begin click), so the player's own music file is
neither requested nor played under the cover and its gesture retry is kept.

### L4.5 Fallback hooks (only if a no-edit route fails in practice)

Each under 15 lines, marked `// v2/loading hook`, listed in `docs/notes/v2-loading.md` when
made: `wormSystem.js` `get object3d()`; `audio.js` `prepare()` split from `unlock()`;
`riderMesh.js` `get headReady()`.

## L5. What 100 means

All true: stages 1 to 11 finished (or soft-capped, recorded in `__sandwakeLoad.soft`);
no new program, texture or geometry for three frames at the title view; `#title.ready`.
With a valid save, also the near ground at the saved spot, or its time is up (L10; recorded in
`__sandwakeLoad.soft.terrain`). Not covered, on purpose: a quality preset change in play, and the
far ground at the saved spot (it streams in after the cover lifts).

## L6. Failure handling

| Case | Detected by | Shown | `__sandwakeLoad` |
|---|---|---|---|
| No WebGL2 | inline head script (kept) | "Sandwake needs WebGL2" with the four steps, Reload | `failed`, `nogl` |
| A file did not download | inline head script (kept) | existing panel, Reload | `failed`, `fetch` |
| Script never starts | inline script: no loader 30 s after `load` (was 5 s; phones on slow links) | "Sandwake could not start", Reload | `failed`, `error` |
| Exception in boot or preload | `try` in `startWithLoader`, `window` error listener | same panel, stage id and stack in Details | `failed`, `error` |
| Context lost | capture listener on `#app` (kept) | existing panel, Reload | `failed`, `lost` |
| A worker script never answers | the worker tap: an `error` event that is not a script error, or a worker created but silent for 90 s (terrain) or 60 s (head bake) | the download panel, Reload (instead of a soft cap that would hand over a world without terrain) | `failed`, `fetch`, reason in `soft.failure` |
| A stage stalls | `stalledFor()`: no unit finished in that stage's timeout; time with the tab hidden is not counted | Under the line: "Still working on: <label>. This is taking longer than expected." Buttons **Retry** (reload) and **Keep waiting** (restarts that stage's clock). The number stays where it is. | `state: 'slow'`, `timeouts: [id]` |

Buttons are at least 44 px high, full width under 480 px. Panels are `role="alert"`; focus
moves to the first button. Nothing ever jumps the number to 100.

## L7. Screen layout and motion

### L7.1 Composition (all sizes, centred)

Back to front: ground `#0e0a07`; a low ember glow on the horizon (radial gradient,
`#7a3d16` at 38% to transparent, centred at 50% 64%); three dune ridges (inline SVG paths,
each 2400 units wide and periodic at 1200, fills `#1a120b`, `#22170d`, `#2c1d10`, front
ridge with a 1 px crest line `#b8842f` at 35%); a vignette. Then one centred column:

1. The mark (B2), then the wordmark, both inline SVG.
2. The percentage: sans, weight 200, tabular figures, colour `#f3ead8`, with a smaller `%`
   in gold `#e8b860`.
3. The progress line: a 1 px track `#f3ead8` at 16%, a 2 px fill with gradient `#b8842f` →
   `#f6dc9a`, scaled from the left with `transform: scaleX`, a soft 6 px gold glow at its tip.
4. The step name: sans 600, upper case, tracking 0.18em, colour `#c9bda6`.
5. Hidden until needed: the stall message and its two buttons.

| | Desktop (1600×900 reference) | Phone portrait (390×844, and 360 wide) | Short landscape (h < 480) |
|---|---|---|---|
| Column width | `min(560px, 72vw)` | `min(84vw, 420px)` | `min(52vw, 420px)` |
| Column centre | 46% of height | 44% of `dvh` | 50% |
| Mark height | 96 px | 72 px | 44 px |
| Wordmark width | 420 px | 76% of column | 240 px |
| Percentage size | 96 px | 72 px | 44 px |
| Step name size | 12 px | 12 px | 11 px |
| Gaps (mark, word, number, line, name) | 20, 44, 18, 16 px | 16, 36, 16, 14 px | 8, 14, 10, 8 px |

Safe-area insets on all sides; `viewport-fit=cover` is added to the viewport tag. No
scrolling at 320×568 or 568×320. The touch gate ("Continue anyway" before loading) is
removed: a phone loads straight away.

### L7.2 Motion

- Ridges drift left by one period: 160 s, 110 s, 70 s, linear, infinite (`translateX`,
  compositor only, so they keep moving while the main thread is busy).
- Glow breathes: opacity 0.85 to 1, 9 s.
- A glint crosses the filled part of the line every 2.4 s.
- The mark's arc segments light one by one with progress (segment k of 7 at k/7).
- Hand-over: at 100 the name reads "Ready" for 400 ms, then `#boot` fades over 900 ms
  (opacity, plus the column rising 8 px) onto the live title. Focus goes to Continue or Begin.
- `prefers-reduced-motion: reduce`: no drift, no breathing, no glint, no rise; the fill
  changes without a transition; fade 200 ms. The number is then the only movement.

### L7.3 Accessibility

`.b-track` is `role="progressbar"` with `aria-label="Loading Sandwake"`, `aria-valuemin="0"`,
`aria-valuemax="100"`, `aria-valuenow`, and `aria-valuetext` "42 percent. Preparing light and
shadow." The step name is the only `aria-live="polite"` text. Text contrast on `#0e0a07`:
all text colours at least 7:1 (a test computes it). No text under 11 px. The secondary line
(`.b-hint`: first visit, or a long stall) is not a live region; `aria-valuetext` carries it.
`prefers-contrast: more`: 2 px track, all text `#f3ead8`. `forced-colors`: system colours.

## L8. Debug flags, tests, captures

Flags (any build, they only affect the loading screen):
`?loadhold=N` shows the screen held at N percent with the label of the stage N falls in and
does not boot the game (`state: 'held'`); `?loadstep=<id>` overrides that label;
`?loadfail=nogl|fetch|lost|error|timeout` shows that panel; `?loadhold=N&loadwait=1` shows the
shader-compile wait with the first-visit line.

Tests (Vitest, node, `--testTimeout=60000`):
- `tests/loading-progress.test.js`: weights sum to 100; monotonic under any call order;
  never 100 before `complete()`; growing totals do not lower the value; label rule; stall
  clock ignores hidden time; display easing never exceeds the real value.
- `tests/loading-stages.test.js`: ids unique, every stage has a label, a weight and a
  timeout; `flags.js` parsing; `loadhold` maps N to the right stage.
- `tests/loading-preload.test.js`: worker tap with a fake `Worker`; warm override and
  restore on a mock tree, also when the draw throws; quiet detector; the `compileAsync`
  shadow is put back.
- `tests/loading-html.test.js`: `index.html` as text: `#boot` comes before the module
  script; inline style present and under 8 kB; progressbar attributes; a reduced-motion
  rule; no `http` font or image URL inside `#boot`; the meta tags of B5.

Captures: `node tools/brand/shoot-loading.mjs` starts Vite, opens each entry of
`tools/brand/loading-views.json` in the installed Chrome or Edge (as `tools/shots.mjs`) and
writes `shots/loading/<name>.png`:

| Name | Size | Query |
|---|---|---|
| `load-desktop-000`, `-037`, `-072`, `-100` | 1600×900 | `?loadhold=0`, `37`, `72`, `100` |
| `load-phone-000`, `-037`, `-072`, `-100` | 390×844, scale 2, touch | same |
| `load-small-037` | 360×640, scale 2, touch | `?loadhold=37` |
| `load-landscape-037` | 844×390, touch | `?loadhold=37` |
| `load-desktop-timeout`, `load-phone-timeout` | both | `?loadhold=61&loadfail=timeout` |
| `load-desktop-nogl`, `load-phone-nogl` | both | `?loadfail=nogl` |
| `load-desktop-reduced` | 1600×900, reduced motion | `?loadhold=37` |
| `load-real-desktop`, `load-real-phone` | both | no flag: a real load, captured at the first paint, at 50 and just before the fade |

`tools/views/v2-loading.json` holds ordinary game views for `npm run shots` (same shape as
the other view files, because `tools/shots.mjs` loads every file in that folder):
`v2l-title-after-load` and `v2l-camp-first-frame`. Every capture is opened and looked at
before it is called done.

## L9. Build order

1. Measure: three loads of today's build with stage times; correct the weights.
2. `stages.js`, `progress.js`, `flags.js` and their tests.
3. `index.html` markup and critical CSS, `view.js`, `loading.css`; captures with `loadhold`.
4. `main.js` boot sequence with wrapped calls and yields; the pump.
5. `preload.compile()` and the `compileAsync` shadow.
6. Warm frames, the Waker rehearsal, the audio stage, the worker tap.
7. Timeouts and failure panels; captures of each.
8. `npm run build`, `npm run check-release`, the loading tests, `npm run playtest` once.

## L10. Not in this round

The load-test tool with hitch budgets, the bake cache for repeat visits, quality-tier
calibration behind the cover.

**Added later: the ground at a saved spot is built during loading.** Without it, Continue stayed
black until about 200 tiles had been built (L11).

- **Where.** `save.spot()` is the place `save.apply()` puts the player; the terrain picks tiles by the
  camera, 5.4 m behind him (`arrivalEye`). The preloader calls `terrain.pin(eye)` in its first frame.
- **Which tiles** (`src/world/terrainTiles.js`, pure). All that the view at the spot wants within
  1500 m, the widest ring L11 checks, and all that lies on a wide tile of the title view covering that
  ground: the terrain keeps such a tile on screen, over finished ones, until every replacement on it
  is ready. Nearest first, at most 180, 220, 280 and 340 tiles (Low to Ultra), 38 to 72 MB of arrays.
- **Memory.** The limits are below the size of the full view at the new place, which Continue holds
  beside the old one in any case, so the peak of the tile pool does not rise. Pinned tiles are hidden
  and are not uploaded to the graphics card before they are shown. A new game frees them at once
  (they are not pooled).
- **The title's tiles come first.** Pinned tiles have their own queue, used only when the present
  view needs nothing; they neither evict its tiles nor are evicted by it. `terrain.stats` (`ready`,
  `pending`, `tiles`) still speaks for the present view only.
- **Time.** The pump, the compile and the warm frames do not wait for them. When everything else is
  ready the loading screen waits up to 20 s more ("Shaping the dunes"), or until no tile has come for
  8 s. What is missing goes on building behind the title.
- **No save:** nothing is pinned, no phase changes, and the bar runs as before. If the workers cannot
  run, nothing is pinned either (the main thread would pay for it).

## L11. Begin and Continue: black until the ground is drawn

Order: 600 ms fade to black (as before); the player and the camera move; the black stays until the
ground there is right; one full frame of every system under the cover; 1.2 s fade in.
Code: `src/core/arrival.js`, called by `fadeThrough()` in `src/ui/menus.js` and by the main loop.

**What "right" means.** `terrain.stats.ready` is not used for the normal case: it still speaks for
the title view during the first frames after the move, and it waits for tiles 8 km away. The wait
reads the terrain meshes that are drawn (`groundFault`): there is a tile under the camera and it
is below the camera; on rings of 0, 8, 20, 60, 150, 350, 800 and 1500 m around the player there is
a tile, and it is either at its final detail or within 0.35 m (feet) to 15 m (1500 m) of the true
height. After 5 s the allowance from 60 m out is four times wider, and a tile may be missing from
800 m out, if all the ground inside is right. Within 40 m of rock the wait also gives the pavement
up to 2 s more. With a save, most of this ground was built behind the loading screen (L10).

**The feet.** The rock colliders can push the held player sideways. When the hold ends, before the
last covered frame, his height is set to the ground he can stand on at that place
(`player.groundAt`: sand, pavement or wading floor) and his speed to zero.

**Silent workers.** At the first stall, terrain workers that have owed an answer for 5 s are retired
the way a worker error retires them (`terrain.retireSilent`): their tiles go to the other workers, or
to the main thread, one per frame. The wait then goes on once more, inside the same 40 s.

**It always ends.** `window.__sandwakeArrival = { why, ms, frames, pending, waited, retired }`:

| `why` | When | Console warning |
|---|---|---|
| `ground` | the ground is right (normal case) | no |
| `settled` | the terrain has nothing left to build | no |
| `stall` | no tile arrived for 8 s and no silent worker could be retired, or again after that | yes |
| `cap` | 40 s, tiles still arriving | yes |
| `timer` | the frame loop itself stopped, 50 s (not while the tab is hidden) | yes |

**While it is black.** Only the systems that build and draw the place run. The Waker, the ride, the
player, footprints, particles, objectives, tutorial, save, HUD and chart stand still (`FROZEN`),
their clock and the time of day too, so the opening lines and the region card start after the lift.
Repeated clicks do nothing. Escape, P or a lost pointer lock: the player arrives with the pause
dialog open. Movement keys pass (a held W walks on arrival), other keys are dropped, mouse
movement is discarded. A click asks for the pointer lock again if it is missing.

**The line.** After 0.7 s: "Shaping the dunes", `#arrival`, 12 px, the colour and tracking of the
loading step name, a thin gold line above it, `role="status"`. It fades with the cover. Reduced
motion uses the game's own rule for all UI transitions.

Tests: `tests/loading-arrival.test.js`, `tests/loading-saved.test.js` (L10). Captures and frame records:
`node tools/brand/shoot-arrival.mjs` (options in its header).

---

# PART 2: BRAND

## B1. Concept

**The wake in the sand.** The mark is the Waker's back rising out of a dune and going under
again: a gold arc of seven ring segments over one long sand line, with a short second line
behind it, the wake. The wordmark is a light, wide-spaced monoline SANDWAKE drawn as paths.
Warm sand and gold on near-black. No teeth, no eye, no figure, no planet, no emblem frame.

## B2. The mark: exact geometry (`logo-mark.svg`, viewBox `0 0 96 96`)

- Dune line: `M6 70 C26 70 40 60 54 58 C64 57 70 66 90 68`, no fill, stroke `#f3ead8`,
  width 3, round caps. Long windward slope from the left, crest near x 55, short lee side.
- Arc: circle centre (48, 64), radius 28, from 188° to 352° going over the top, that is
  `M20.27 67.9 A28 28 0 0 1 75.73 67.9`. Stroke width 9, butt caps, no fill. Length 80.1;
  `stroke-dasharray="9.56 2.2"` gives seven segments and six gaps. Stroke is a linear
  gradient along x from `#b8842f` (x 20) through `#e8b860` (x 48) to `#f6dc9a` (x 76): the
  leading end is the brightest. The arc is clipped to the region above the dune line
  (`clipPath`: the dune path closed with `V0 H6 Z`), so it reads as coming out of the sand.
- Wake: `M58 78 C68 77 76 80 88 80`, stroke `#e8b860`, width 2, round caps, opacity 0.55.
- Clear space: 12 units on every side (already inside the viewBox). Minimum size 20 px.

## B3. The wordmark: exact geometry (`wordmark.svg`, viewBox `0 0 830 124`)

Strokes only, `fill="none"`, stroke `#f3ead8`, width 8, butt caps, miter joins (limit 6).
Cap height 100, drawn in a group translated by (12, 12). Gap between letters 34.

| Letter | x offset | Width | Path (local, y 0 top, 100 baseline) |
|---|---|---|---|
| S | 0 | 56 | `M52 14 C44 4 32 0 26 0 C10 0 2 12 2 24 C2 40 14 46 28 50 C42 54 54 60 54 76 C54 90 42 100 28 100 C16 100 6 94 0 84` |
| A | 90 | 76 | `M0 100 L38 0 L76 100 M14 68 H62` |
| N | 200 | 70 | `M0 100 V0 L70 100 V0` |
| D | 304 | 68 | `M0 0 H26 C54 0 68 22 68 50 C68 78 54 100 26 100 H0 Z` |
| W | 406 | 104 | `M0 0 L26 100 L52 22 L78 100 L104 0` |
| A | 544 | 76 | as the first A |
| K | 654 | 64 | `M0 0 V100 M62 0 L2 58 M22 40 L64 100` |
| E | 752 | 54 | `M54 0 H0 V100 H54 M0 50 H44` |

Total drawn width 806. The art director's pass after the first render may move single
points by up to 3 units for optical spacing (A–N and W–A pairs first) and must record the
final numbers in `docs/brand.md`.

`logo.svg` (viewBox `0 0 880 330`): the mark scaled 1.75 at (356, 0), the wordmark at
(25, 194). On dark only; a version for light grounds is not made in this round.

## B4. Palette and type

| Name | Hex | Use |
|---|---|---|
| Night | `#0e0a07` | ground, theme colour, icon ground |
| Umber 1, 2, 3 | `#1a120b`, `#22170d`, `#2c1d10` | dune ridges, far to near |
| Ember | `#7a3d16` | horizon glow, low alpha only |
| Bone | `#f3ead8` | wordmark, dune line, main text |
| Dust | `#c9bda6` | secondary text |
| Dune | `#d9b77e` | sand fills in the social card |
| Gold deep, gold, gold light | `#b8842f`, `#e8b860`, `#f6dc9a` | the arc, the progress line, accents |
| Wake teal | `#58d6c4` | in-game accent only; never in the logo |

Type: no font files. Display and wordmark: drawn paths. Headings in pages:
`'Iowan Old Style', 'Palatino Linotype', Palatino, 'Book Antiqua', 'URW Palladio L', P052, Georgia, serif`.
Interface and numbers:
`'Segoe UI Variable Text', 'Segoe UI', system-ui, -apple-system, 'Helvetica Neue', 'Noto Sans', Arial, sans-serif`
(both copied from `src/ui/styles.css`).

## B5. Files, sizes, meta tags

All in `public/brand/`. SVGs are hand-written; PNGs are rendered from them by
`node tools/brand/build.mjs` with `playwright-core` and the installed Chrome or Edge (the
same launch code as `tools/shots.mjs`; no new dependency) and committed.

| File | Size | Notes |
|---|---|---|
| `logo.svg` | 880×330 | mark over wordmark, transparent |
| `logo-mark.svg` | 96×96 | transparent |
| `wordmark.svg` | 830×124 | transparent |
| `favicon.svg` (also copied to `public/favicon.svg`) | 64×64 | Night ground, corner radius 14; the mark simplified: arc width 8 with five segments, dune line width 4, no wake |
| `icon.svg` | 512×512 | full-bleed Night ground, mark at 62% (maskable safe zone) |
| `favicon-32.png` | 32×32 | from `favicon.svg` |
| `apple-touch-icon.png` | 180×180 | from `icon.svg`, opaque, square corners |
| `icon-192.png`, `icon-512.png` | 192, 512 | from `favicon.svg` scaled (rounded, transparent corners) |
| `icon-maskable-512.png` | 512×512 | from `icon.svg` |
| `social-card.svg` | 1280×640 | source of the card |
| `social-card.png` | 1280×640 | Night to Umber sky, ember glow at (800, 400), four dune ridges, one small segmented arc on a far ridge at the right third, `logo.svg` 560 wide centred at (640, 270), under it "Call the Waker. Ride the Vael Erg." in the sans stack, 26 px, Dust, tracking 0.12em. 80 px safe margin. A real screenshot replaces the dune scene later. |
| `site.webmanifest` | | `name` "Sandwake", `short_name` "Sandwake", `start_url` "../", `scope` "../", `display` "fullscreen", `orientation` "landscape", `background_color` and `theme_color` `#0e0a07`, icons 192, 512, maskable 512 (relative paths) |

`index.html` head (replacing the current title, description, icon and social tags):

```html
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<meta name="theme-color" content="#0e0a07" />
<meta name="color-scheme" content="dark" />
<title>Sandwake: call the Waker, ride the open desert</title>
<meta name="description" content="Sandwake is an original open-world desert game that runs in the browser. Sound the horn, ride a colossal burrowing Waker across the Vael Erg and wake seven beacon spires. Free, no install; needs WebGL2." />
<link rel="canonical" href="https://micolekurt.github.io/sandwake/" />
<link rel="icon" type="image/svg+xml" href="./brand/favicon.svg" />
<link rel="icon" type="image/png" sizes="32x32" href="./brand/favicon-32.png" />
<link rel="apple-touch-icon" href="./brand/apple-touch-icon.png" />
<link rel="manifest" href="./brand/site.webmanifest" />
<meta property="og:type" content="website" />
<meta property="og:site_name" content="Sandwake" />
<meta property="og:url" content="https://micolekurt.github.io/sandwake/" />
<meta property="og:title" content="Sandwake" />
<meta property="og:description" content="An original open-world desert game in the browser: call a colossal Waker, ride it across the dunes and wake seven beacon spires." />
<meta property="og:image" content="https://micolekurt.github.io/sandwake/brand/social-card.png" />
<meta property="og:image:width" content="1280" />
<meta property="og:image:height" content="640" />
<meta property="og:image:alt" content="The Sandwake logo, a gold segmented arc rising from a dune line, over dark dunes." />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="Sandwake" />
<meta name="twitter:description" content="An original open-world desert game in the browser: call a colossal Waker, ride it across the dunes and wake seven beacon spires." />
<meta name="twitter:image" content="https://micolekurt.github.io/sandwake/brand/social-card.png" />
```

## B6. `tools/check-release.mjs`

Today it warns "no social card" and would also reject the new PNGs (tracked images and
`dist/` contents are allow-listed). Changes, all about the card and brand files:
`ALLOWED_TRACKED` gains `^public/brand/[^/]+\.png$`; `DIST_ALLOWED` gains
`^brand/[^/]+\.(png|webmanifest)$`; the image check strips the Pages base
`https://micolekurt.github.io/sandwake/` from `og:image` and `twitter:image` and looks for
the remaining path in `dist/`; it also reads the PNG header and fails unless the card is
1280×640. Result: no warning, and a real failure if the card goes missing.

## B7. Tests and documents

- `tests/brand-assets.test.js`: every file of B5 exists; each SVG has a `viewBox`, no
  `<text>` (except `social-card.svg`), no `<image>`, no `href` to another host, and uses only
  colours of B4; PNG sizes read from the header; the manifest parses and its icon files
  exist; contrast of Bone, Dust and Gold on Night is at least 7:1.
- `tests/brand-meta.test.js`: the tags of B5 are in `index.html`; image URLs are absolute
  and start with the Pages base.
- `docs/brand.md`: concept, the final geometry, palette, type, clear space and minimum
  sizes, do and do not (no recolouring, no effects, no stretching, never on a light or busy
  ground without the Night plate), the file list.
- `docs/notes/v2-loading.md`: progress log, measured weights, any hook made, the README
  header draft (README itself is rewritten later).
