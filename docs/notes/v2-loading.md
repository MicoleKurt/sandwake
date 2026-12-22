# v2/loading: notes

Plan: `docs/specs/loading.md` (PART 1 LOADING, PART 2 BRAND). This file is the working log:
what was decided, what was measured, any hook made in another track's file, and the README
header draft.

## Status

- Plan written from commit 720669f.
- LOADING built (see "LOADING log" below): screen, real percentage, preloader, failure and
  stall panels, tests, captures, measurements. No file of another track was edited.
- BRAND built (see "BRAND log").
- LOADING fix round after review 2 (see "LOADING fix round (review 2)"): rock bakes off the
  main thread, HUD rehearsal, silent workers fail with Reload, user track held, measure checks.
- LOADING fix round after review 3 (see "LOADING fix round (review 3)"): rock bake compile cut
  from about a minute to 2 to 4 s, first-visit line; playtest still to be re-run on a quiet machine.
- Arrival after Begin and Continue (see "ARRIVAL round", spec L11): the black cover stays until
  the ground at the new spot is drawn. Edits `src/ui/menus.js` (UI track's file).

## Split of the work

LOADING (spec L1 to L10)
1. Pure parts and tests: `src/ui/loading/stages.js`, `progress.js`, `flags.js`.
2. The screen: inline markup and critical CSS in `index.html`, `src/ui/loading/view.js`,
   `src/ui/loading.css`. Captures with `?loadhold=`.
3. The boot sequence in `src/main.js`: one task per system, the eleven stages, the pump.
4. `src/core/preload.js`, `preload-workers.js`, `preload-warm.js`: right-key shader compile,
   warm frames, the Waker rehearsal, the audio stage, the worker tap.
5. Stall timeouts, Retry, failure panels.

BRAND (spec B1 to B7)
1. SVGs by hand in `public/brand/`: `logo-mark.svg`, `wordmark.svg`, `logo.svg`,
   `favicon.svg`, `icon.svg`, `social-card.svg`.
2. `tools/brand/build.mjs`: PNGs and the copy to `public/favicon.svg`.
3. `site.webmanifest`, head tags in `index.html`.
4. `tools/check-release.mjs`: allow-lists and the card check.
5. `docs/brand.md`, brand tests.

The two parts meet in `index.html` (head tags are BRAND, `#boot` is LOADING, the inline mark
and wordmark come from BRAND) and nowhere else.

## Decisions that differ from the code today

| Today | v2 |
|---|---|
| 13 stages, the bar follows time estimates for shaders and gives up at 60 s | 11 stages with real units; no give-up timer; stall timeout with Retry |
| `compileAsync` with no target bound (wrong program set) | compile with a half-float target bound, per top-level child |
| First frame compiles everything in one frozen task | pump without drawing, then compile, then warm frames under the cover |
| Audio graph built on the Begin click | built in the `audio` stage |
| Touch-only devices must tap "Continue anyway" before loading | removed; loads straight away |
| Head script reports "did not start" 5 s after `load` | 30 s |
| `summary` card, no image | `summary_large_image`, 1280×640 card |

## Hooks in other tracks' files

None planned. Routes that avoid them (spec L3.2, L4.3, L4.4): wrapped calls in `main.js`,
polling public state, the worker tap, the Waker rehearsal through `S.worm`'s public calls,
a plain `pointerdown` event for audio, an instance shadow of `renderer.compileAsync`.

Fallbacks, only if a route fails when built (each under 15 lines, marked
`// v2/loading hook`, recorded here with file and lines):

| id | File | Hook | Replaces |
|---|---|---|---|
| W1 | `src/worm/wormSystem.js` | `get object3d()` on the system | the rehearsal capture |
| A1 | `src/audio/audio.js` | `prepare()` split from `unlock()` | the synthetic event |
| H1 | `src/player/riderMesh.js` | `get headReady()` | the worker tap for the head bake |

Made for loading: none. Every route worked without a hook (see "Things to verify", answered below).

Made for the arrival (L11), in `src/ui/menus.js`: `fadeThrough`, `liftCover`, `onCoverKey`, the
click on `#fade`, the `starting` branch of `onLockChange`, and `arrival` on the returned object.

## Things to verify first when building (answers in the LOADING log)

- `window.Worker` replaced before `createTerrainSystem`: confirm no module creates a worker
  at import time.
- `S.worm.spawnNear(center, dist)` plus one `update` really adds the mesh group, and
  `remove()` leaves `ctx.state.worm` as it was once the copy is restored.
- `unlock()` on a synthetic event: the context stays suspended, the master fade starts on
  resume, `userTrack.js` does nothing harmful.
- `S.player.update` in title mode calls `rider.update` (the head applies one bake message
  per call).
- `renderer.compileAsync(child, camera, scene)` with the target bound gives the same program
  keys as the first real frame: count programs before and after frame 1; new ones should be
  depth, post and reflection only.
- `tools/playtest.mjs`: `#title.ready` within 30 s of `window.__sandwake` appearing, and its
  click on Begin lands after the fade.

## Contracts kept

- `#title.ready` is still set by `menus.js`; the loop does not update `menus` until the warm
  frames are done, so it appears in the last second or two under the cover, and
  `window.__sandwake` is withheld until the hand-over.
- `window.__sandwakeLoad`: `state` (`loading`, `slow`, `held`, `done`, `failed`), `stage`,
  `progress` (0..1), `fractions`, `times`, `failure`; new: `percent`, `stageId`, `soft`,
  `timeouts`.
- `SYSTEM_ORDER` and the creation order are unchanged.

## Checks to run before calling it done

`npx vitest run tests/loading-*.test.js tests/brand-*.test.js --testTimeout=60000`,
`npm run build`, `npm run check-release` (no social card warning),
`node tools/brand/build.mjs`, `node tools/brand/shoot-loading.mjs` and look at every image in
`shots/loading/`, `npm run playtest` once.

## LOADING log

### What was built

| File | What |
|---|---|
| `index.html` | `#boot` markup and critical style inline (5.6 kB of style, under the 8 kB test limit): sky glow, three drifting dune ridges (inline SVG, periodic at 1200), vignette, the mark with seven arc segments lit by progress, the wordmark (both inline copies of `public/brand/logo-mark.svg` and `wordmark.svg`; the mark's viewBox is cropped to its ink, `2 26 92 48`), the number, the gold line with its tip, the step name, the stall panel, the four failure panels. Head script: "did not start" after 30 s (was 5 s). Touch gate removed. |
| `src/ui/loading/stages.js` | the eleven stages as data (weight, label, sync share, async parts, timeout) |
| `src/ui/loading/progress.js` | `createProgress`: running maximum per part and overall, 99 cap until `complete()`, label rule, stall clock without hidden-tab time; `easeShown` (at most 40 points per second, never ahead) |
| `src/ui/loading/flags.js` | `?loadhold=N`, `?loadstep=id`, `?loadfail=nogl,fetch,lost,error,timeout` |
| `src/ui/loading/view.js` | DOM: number, fill and tip transforms, segments, `aria-valuenow` and `aria-valuetext`, stall and failure panels, fade |
| `src/ui/loading.js` | `startWithLoader(boot)`: report object, render loop, stall detection, errors, context loss, hand-over (Ready 400 ms, fade 900 ms or 200 ms reduced, focus to Begin or Continue) |
| `src/ui/loading.css` | non-critical: failure details, `prefers-contrast: more`, `forced-colors` |
| `src/core/preload.js` | the preloader: pump (no draw), compile (half-float target bound, per scene child, plus `initTexture` for every material texture, 6 per frame), warm (one frame, one frame per hidden group, quiet frames), settle (`#title.ready`, terrain ready, 3 quiet frames, shadow maps flagged), then 100 |
| `src/core/preload-workers.js` | the worker tap |
| `src/core/preload-warm.js` | hidden groups, force and restore, quiet detector |
| `src/main.js` | `boot(container, report)`: every system in its own task with `report.sync` and a yield; `getRockResources` called before scatter as its own task; the frame loop skips `post` and Auto quality while the preloader is active |
| `tools/brand/shoot-loading.mjs`, `tools/brand/loading-views.json` | captures (`shots/loading/`) and `--measure` |
| `tools/views/v2-loading.json` | game views `v2l-camp-first-frame`, `v2l-title-after-load` for `npm run shots` |
| `tests/loading-progress.test.js`, `loading-stages.test.js`, `loading-preload.test.js`, `loading-html.test.js` | 25 tests |

### Differences from the plan, and why

- **Weights** changed after measuring (table below): scenery 22, caller 12, interface 12,
  shaders 12, frames 12 (plan: 14, 8, 6, 18, 14). Cold loads spend most of their time in
  system creation and the scatter build; compile and warm frames took 2 to 10 s.
- **Waker**: its group is created hidden in the scene by `createWormSystem` (it is not added
  at the first summon, as the plan assumed), so the spawn rehearsal (L4.3) is not needed: the
  group is one of the hidden warm groups. `waker` is all sync now.
- **menus is held until the warm frames are done** (as planned): the first build let it run
  during the pump, so `#title.ready` appeared under the cover long before the hand-over, and
  the playtest's no-debug step (which waits for `#title.ready`, then clicks Begin with a 30 s
  limit) timed out on the `inert` title on a busy machine. Now `#title.ready` appears in the
  settle phase, under 2 s before `inert` is lifted. Its own `compileAsync` call resolves at
  once (instance shadow). `window.__sandwake` is also withheld until the hand-over.
- **Pump uses the real frame loop** (rAF) instead of a separate loop: every system updates,
  `post` does not, so nothing is drawn until the warm phase.
- **Texture uploads** added to the shaders stage (`renderer.initTexture` for every texture a
  material references), so first draws do not upload.
- **Auto quality** does not judge the build frames under the cover (`qualityCtl.update` is
  skipped while loading, `disturb()` at the hand-over).
- **Far shadow on Low**: the Low preset never bakes the near map, so near counts as done once
  the far map is valid and near never started.
- **Mark size**: the brand mark's ink fills only the middle of its 96 viewBox; the screen
  crops it (`viewBox 2 26 92 48`) and shows it at 138×72 px (desktop), 107×56 (phone),
  69×36 (short landscape).

### Answers to "things to verify"

- No module creates a worker at import time (all six `new Worker` calls are inside system
  constructors or later), so the tap set before `createInputSystem` sees the head bake.
- Waker: see above (group exists hidden from creation).
- Audio: the synthetic `pointerdown` builds the graph during the pump (`audio` stage done
  on the first pump frame in every run). Playtest step 02 reports "audio running" after the
  Begin click. `userTrack.onGesture` (only armed when a stored user track failed to play) is
  consumed by the synthetic event; the next real gesture is not retried in that case. Not
  hit in tests; noted.
- `S.player.update` in title mode calls `rider.update` (player.js line 156), so the head
  applies its bake messages during the pump; the head stage finished on its own signal in
  every measured run (no soft cap).
- Program counts at each step are in `__sandwakeLoad.programs` (compiled, first frame, after
  the warm groups, at the title).
- Playtest: see "Checks" below.

### Measurements (built game, `vite preview`, headless Chrome, 1600×900, shared busy machine)

`node tools/brand/shoot-loading.mjs --measure --runs 2`. "Longest frame" is the longest
interval between animation frames in the 10 s after the Begin click.

| | First paint | FCP | Title handed over | Longest frame after Start | Frames over 100 ms | over 50 ms | Median |
|---|---|---|---|---|---|---|---|
| before, run 1 (cold) | 240 ms | 772 ms | 60.8 s | 1267 ms | 6 | 16 | 17 ms |
| before, run 2 | 128 ms | 212 ms | 24.5 s | 317 ms | 5 | 8 | 17 ms |
| after, run 1 (cold, machine loaded, median 33 ms) | 312 ms | 912 ms | 61.3 s | 384 ms | 14 | 72 | 33 ms |
| after, run 2 | 248 ms | 248 ms | 20.5 s | 117 ms | 2 | 6 | 17 ms |
| final, run 1 (cold, busy, median 33 ms) | 252 ms | 736 ms | 61.2 s | 333 ms | 7 | 17 | 33 ms |
| final, run 2 | 228 ms | 228 ms | 31.2 s | **83 ms** | **0** | 1 | 17 ms |

"after" = the build before menus was held; "final" = the committed build. A third pair of
runs in between, on a machine so loaded that first paint took 4.9 s in one run, gave 366 ms
(cold) and 83 ms (warm, 0 frames over 100 ms).

Shader programs (`__sandwakeLoad.programs`, final run 2): 90 after the compile, 101 after the
first warm frame (shadow depth and post passes), 107 after the 33 warm groups, 107 at the
title, and **107 after 10 s of play**: nothing compiles after Start. 42 textures uploaded
before the first frame.

Before = commit 720669f code (old loader). The old loader handed over when its 13 stages were
done or after a 60 s give-up; the new one only at real 100.

Stage completion times, after run 2 (ms): engine 173, waker 4555, audio 13315, caller 13598,
textures 14979, interface 15442, terrain 15906, scenery 17834, shaders 18179, frames 19720.
After run 1 (cold): waker 41342, audio 42783, textures 44545, caller 45194, interface 46412,
terrain 46820, scenery 49976, shaders 54575, frames 60393.

### Captures (looked at)

`shots/loading/`: load-desktop-000, -037, -080, -100; load-phone-000, -037, -080, -100;
load-small-037 (360×640), load-tiny-037 (320×568), load-landscape-037 (844×390);
load-desktop-timeout, load-phone-timeout; load-desktop-nogl, load-phone-nogl;
load-desktop-error; load-desktop-reduced; load-real-desktop-a..d and load-real-phone-a..d
(a real load: first paint, about 50, at 100 just before the fade, the title after it).

### Checks

- `npx vitest run tests/loading-*.test.js tests/brand-*.test.js --testTimeout=60000`:
  6 files, 39 tests passed (25 loading, 14 brand). Also `perf-auto`, `ui-menus`, `ui-polish`:
  37 passed.
- `npm run build`: built; the chunk-size warning (over 1500 kB) was there before.
- `npm run check-release`: "OK (24 built files checked, git index clean of audio and
  downloaded art)", no social card warning.
- `npm run playtest`, run 1 (menus not yet held): 26/27, `27 no-debug` failed (Begin
  clicked on the inert title: `#title.ready` came long before the hand-over). Fixed by
  holding menus. Run 2: 25/27, `01 title`, `02 begin` and `27 no-debug` pass; `17
  horn-after-tutorial` (toast missed among "Six remain" and "Graphics adjusted: Low") and
  `18 ride-reload` (Waker did not arrive within 60 s) failed; both passed in run 1 with the
  same boot path and the machine was more loaded in run 2 (step 25 took 72 s against 56 s).
  0 page errors in both runs.

### Not done in this round

- The plan's L10 list (load-test tool with hitch budgets, bake cache, quality calibration
  under the cover, start-spot pin, arrival fade for Continue).
- The remaining frames over 100 ms after Start were not traced to their source (traced in
  the fix round, below).
- The loading screen's mark and wordmark are inline copies of the brand SVGs: if
  `public/brand/logo-mark.svg` or `wordmark.svg` change, copy the paths into `index.html`.

## LOADING fix round (review 2)

Seven findings from the review of the built game. What was done, what was measured, what is
still open. No file of another track was edited (no `// v2/loading hook`).

### What changed

| Finding | Change |
|---|---|
| 8 % held for 44 to 73 s | The rock bakes are recorded, not run: `core/preload-bakes.js` runs `getRockResources(renderer)` with `renderer.render` captured, compiles the captured programs with `compileAsync` (the main thread stays free), and the preloader replays the draws once they are compiled: full-target draws split into 128-row strips, one strip per frame, each waiting on a WebGL2 fence, so every strip counted is finished on the GPU (part `rock` of the textures stage, 84 of its 100). Boot now creates every system in 3 to 4 s instead of blocking at 8 %. `report.enter()` repaints the label (the next `tick()` paints even inside its 100 ms throttle). The scene compile and the warm frames run beside the rock compile; only the end of the warm phase waits for it, drawing every 0.5 s meanwhile. Weights re-set from per-unit times (`__sandwakeLoad.units`). `--measure` fails a run when any whole percent is held longer than 10 s (`longestHold`, `holdsOver3s`, `percentAt`). |
| Hitches after Begin | Traced (`--trace`, Chrome trace of the 10 s after Begin): the frames of 150 and 285 ms about one second after Begin were the GPU process compiling about 15 raster shader programs (`GrShaderCache::store`) for the first paint of the HUD and the 2D canvases of the compass and the minimap, not WebGL. The warm phase now rehearses the play HUD for 12 frames under the cover (`rehearseHud` in `core/preload.js`: the HUD and chart systems' updates see the play mode inside their own calls only, every HUD element shown by a temporary style, the cover at 99.5 % opacity so the browser does not skip painting what lies under it). Raster programs compiled after Begin went from about 15 to 3. Shader programs: 107 before and after 10 s of play in every run. `?loadprobe` (`core/preload-probe.js`) times every system for 12 s after Begin; `--measure` prints the long frames with their slowest systems. |
| Silent worker handed over a world without terrain | The worker tap also counts load failures (an `error` event that is not a script error). A terrain worker created but silent for 90 s, a head-bake worker silent for 60 s, or a load failure of either ends the load with the download panel (Reload), reason in `__sandwakeLoad.soft.failure`; soft caps stay for workers that answered and are only slow. Tests in `tests/loading-bakes.test.js`. End to end: `node tools/brand/shoot-loading.mjs --silent-worker terrain.worker` (request held open) gave the download panel at 96 s, 66 %, Reload focused, no hand-over (`shots/loading/load-silent-worker.png`). |
| `__sandwake` withheld, playtest margin thin | With `?debug=1` (tools/playtest.mjs) the context is given back when only the last quiet frames are left (`report.nearTitle()`, after the rock bakes and the HUD rehearsal), so the title follows within seconds and well inside the 30 s the playtest gives `#title.ready`. The cold load is also shorter (40 to 72 s on this machine against 60 to 75 s, see below). |
| `programs.compiled` was 0 | Recorded when the compile phase ends; the programs part cannot reach 1 before `compileAsync` resolved. 92 in every run. |
| Bundle download not shown | The first label is "Downloading the game" (inline markup and the `module` stage), so the screen says what it waits for while the script downloads. Head-script comment says 30 s. The WebGL2 advice no longer sends phone players to a desktop. |
| Music file requested under the cover | During the synthetic gesture `audio.userTrack.onUnlock` is held and called on the first trusted `pointerdown` or `keydown` (the Begin click), so no music GET and no play attempt happen before it and the gesture retry is kept. `--measure` lists requests for `soundtrack`: only the HEAD probe that `src/audio/userTrack.js` sends at creation on local hosts (`vite preview` on 127.0.0.1) remains; it never runs on GitHub Pages (`shouldProbe`). Its 404 on local preview is that probe, not the loader. |

Tried and reverted: letting menus run from the start (title vista moving during the load,
`#title.ready` held back by the preloader). The warm frames were then drawn from the vista and
the ground around First Camp was first drawn after Begin: 6 and 4 frames over 100 ms. Menus is
held until warmed again; the class hold-back (`holdTitle`) stays as a guard.

### Measurements (built game, `vite preview`, headless Chrome D3D11, shared machine)

`node tools/brand/shoot-loading.mjs --measure [--phone]`; desktop 1600×900, phone 390×844
touch. Hand-over = `__sandwakeLoad.state === 'done'`. Frames = intervals in the 10 s after
the Begin click. Rock = time for the slowest rock bake program to compile (it runs beside
everything else).

| Run | Hand-over | Rock compile | Longest hold | Frames over 100 ms | Longest frame | Median |
|---|---|---|---|---|---|---|
| before (review) desktop | 74 to 75 s | in boot, blocking | 8 % for 39 to 73 s | 6 | 267 ms | 17 ms |
| desktop A | 63.3 s | 49.3 s | 81 % for 21.2 s | **0** | 84 ms | 33 ms |
| desktop B | 56.1 s | 42.6 s | 81 % for 24.8 s | 1 (100.x ms) | 100 ms | 33 ms |
| phone A | 72.8 s | 59.2 s | 81 % for 34.4 s | 1 | 133 ms | 17 ms |
| phone B | **35.8 s** | 24.6 s | 81 % for 8.7 s | **0** | 67 ms | 17 ms |
| desktop C (strips) | 65.3 s | 53.2 s | 81 % for 22.3 s | 1 | 117 ms | 33 ms |

Phone B passed every `--measure` check (no hold over 10 s, no frame over 100 ms, no music
request before the click). The other runs fail the hold check, always at 81 % (waiting for
the rock micro-detail program, see open items) and some also at 96 to 98 % (7 to 10 s, a
GPU-process task right after the last bake strip, see open items).

The one remaining long frame after Begin in every run is the first play frame: `scatter`
takes about 71 ms (the arrival burst and the instance refill around the new camera; scatter
streams around First Camp on the title but fills instances around the vista camera), and the
next interval is 90 to 135 ms while the GPU uploads those 8 to 12 new geometries and paints
the HUD (3 raster programs left).

### Open (outside this track's files, or not solved)

- **The micro-detail bake program** (`src/world/rockLook/microBake.js`, `FRAG`) takes 25 to
  59 s to compile on a cold start through ANGLE on D3D11 (the rock bake program in
  `rockMaterial.js` 7 to 25 s), measured per program by `__sandwakeLoad.bakes[0].perDraw`.
  Nothing blocks any more, but the percentage holds at 81 % for that compile once everything
  else is done. Real players on Windows Chrome with a cold shader cache pay the same cost.
  Fix belongs to the rocks owner: smaller bake shaders (for example height in one pass and
  slopes from it in a second pass, as `wormMaterial.js` does, instead of five inlined height
  evaluations per texel), or fewer unrolled loops.
- **A 7 to 10 s GPU-process task** right after the last bake strip (seen in a trace of the
  load as one 7.2 s `Scheduler::RunTask` on the GPU main thread with no WebGL command inside;
  the renderer is idle meanwhile). Cause not found; it holds 96 to 98 % in most runs.
- **The first play frame** (`scatter` arrival burst and instance refill, about 71 ms, by
  design under the arrival fade) plus the GPU upload after it: 90 to 135 ms. Needs scatter to
  fill instances around First Camp on the title (scatter track).
- **Three raster programs** still compile on the first real HUD paint (about 57 ms of GPU
  time), probably text and canvas states the rehearsal does not reach.
- Acceptance "3 measured runs with no frame over 100 ms in the first 10 s" is met in 2 of 6
  runs here (0, 1 at 100.x ms, 1, 0, 1, 1), on a machine shared with other agents (median
  frame 33 to 50 ms in half the runs).

### Checks (fix round)

- `npx vitest run tests/loading-*.test.js tests/brand-*.test.js tests/ui-menus.test.js tests/perf-auto.test.js --testTimeout=60000`: all passed (vitest ran 43 files, 340 tests).
- `npm run build`: built (chunk-size warning as before). `npm run check-release`: OK, 27 built files, no social card warning.
- `node tools/brand/shoot-loading.mjs --silent-worker terrain.worker`: passed (download panel at 96 s).
- `npm run playtest` (alone): 26/27, 0 page errors. 01 title, 02 begin (audio running, pointer
  locked), 18 ride-reload and 22 reload-continue pass with the loader. 27 no-debug failed: its
  own 40 s wait for `#title.ready` after `load` on a fresh page; the load did not hang (a
  separate dev-server check right after: `?debug=1` cold 59.0 s, then a fresh page without
  debug 21.6 s with the shader cache warm). The 40 s in tools/playtest.mjs line 1526 is shorter
  than a cold load on this machine; for the playtest owner.
- Captures looked at: `shots/loading/` load-desktop-000 ("Downloading the game"), -037,
  -064, -080, -100; load-phone-000, -037, -064, -080, -100; load-small-037; load-phone-nogl (new
  phone wording); load-phone-fetch; load-phone-timeout; load-silent-worker.

### For the playtest owner

`tools/playtest.mjs` waits 120 s for `window.__sandwake` and then 30 s for `#title.ready`.
With `?debug=1` the loader now gives `__sandwake` back seconds before `#title.ready`, so the
120 s covers the cold load (35 to 73 s measured here; more on a busier machine). If a run
times out in `installRecorder`, the load took over 120 s: raise that timeout rather than the
30 s one.

## LOADING fix round (review 3)

Four findings. No file of another track was edited (no `// v2/loading hook`).

### The cause of the long hold, and the fix

The rock bake shaders (`src/world/rockLook/microBake.js`, `src/world/rockMaterial.js`) call
their height function five times (once at the texel, four times around it for the slope). The
Direct3D compiler inlines all five copies and optimises them together. `singleCallSite` in
`core/preload-bakes.js` rewrites those three lines of a recorded material into one call inside a
loop that runs to a uniform (so it cannot be unrolled again).

| Program (Chrome, D3D11, busy machine) | Five calls | One call in a loop | Texels |
|---|---|---|---|
| micro detail, this branch | 58.0 s | 2.3 s | 1141 of 4194304 channel values differ, by at most 9 of 255 |
| micro detail, `integration` (newer shader) | 68.0 s | 2.6 s | 3497 of 4194304 differ, by at most 11 |
| shared detail (`rockMaterial.js`, mode 0) | 27.3 s | 2.1 s | identical |

The GPU also draws it 2 to 4 times faster. A shader not written this way is left alone and only
compiles slowly; `tests/loading-bakes.test.js` runs the real bakes and fails when the rewrite
no longer applies.

**For the rocks owner:** the lasting fix is the same loop written in the two shaders' own
`main()`; the rewrite then finds nothing to do, and its two "applies to the real" tests should
be changed to count call sites only.

Tried and dropped: a never-taken `discard` in the bake shaders, meant to make ANGLE compile them
without optimisation. Repeated runs showed no difference (59 and 67 s with it, 64 and 58 s without).

### Other changes

| Finding | Change |
|---|---|
| 97 to 98 % held about 10 s | It was the GPU main thread (7.3 s in one `CommandBuffer::Flush`, seen with `--trace-load`) right after the bake draws of the micro-detail program; it went away with the rewrite. |
| Compile counted by strips | Each of the 7 recorded draws counts when its program is ready (`COMPILE_SHARE`), and the rock part's weight is small, so a slow compile costs few points. |
| Same step name for a long wait | While only the bake compile is left the step line says "Compiling stone detail". |
| First visit not explained | A second line under the step name, from 8 s into a first visit: "First visit: the graphics are prepared once, which can take a minute. Later visits start faster." Later visits show a shorter line, and only when the percentage has stood still for 8 s. The first finished load stores `sandwake.loader.visited` in localStorage. |
| Programs compiled one by one in the first warm frame | `compileFrame` (`core/preload-warm.js`) compiles what a warm frame would draw, in parallel, before it is drawn. |
| "Cold" runs were warm | `--measure --cold` starts a new browser with an empty shader cache for every run; without it only run 1 is cold. |

### Measurements (built game, headless Chrome D3D11, 1600x900)

| Run | Machine | `#title.ready` | Micro-detail compile | Longest hold | Frames over 100 ms after Begin |
|---|---|---|---|---|---|
| cold, before the rewrite | quiet | 43.3 s | 31.6 s | 91 % for 15.4 s | 0 |
| warm, before the rewrite | quiet | 18.6 s, 9.3 s | 0.1 s or less | 50 % for 8.8 s, 69 % for 1.6 s | 0, 0 |
| cold x3, after (`--runs 3 --cold`) | busy (median frame 17 to 50 ms) | 40.0, 49.0, 46.0 s | 2.9, 4.2, 3.0 s | 4.2, 5.2, 5.9 s | 7, 7, 7 |

- The hold check (no percent over 10 s) passes in all three cold runs after the rewrite. All three
  exit 1 on the frame check.
- Those 21 slow frames came with no new program after Begin (107 before and after). The three
  quiet runs, which had everything but the rewrite, had none. **Not re-measured on a quiet
  machine after the rewrite**: the CPU stayed at 100 % (other jobs) from 11:22 to 11:51.
- On a machine this overloaded a hold can still pass 10 s: later runs, with the early scene
  compile below, held 98 to 99 % for up to 30 s while everything else was just as slow.
- The 4 to 5 s stall from the review was not seen in the quiet runs.

### Checks

- `npx vitest run tests/loading*.test.js tests/brand*.test.js`: 7 files, 53 tests passed.
  `npm run build`: built. `npm run check-release`: OK, 27 files.
- `node tools/playtest.mjs`, CPU at 100 %: **23/27, exit 1**, 0 page errors.
  - 27 no-debug: `#title.ready` not within its 40 s.
  - 02 begin: 0 pavement triangles 0.8 s after Begin (scatter builds in fixed ms slices per frame).
  - 12 ride-avoid-rock: no rock within 1.2 km of where the Waker was.
  - 18 ride-reload: continued 33.3 m from the saddle.
  02, 12 and 18 passed in the review's run. Contention is the likely cause, not a proven one.
- Captures looked at: load-desktop-wait, load-phone-wait, load-small-wait, load-landscape-wait,
  load-real-phone-b, load-real-desktop-d.

### Open

- Re-run on a quiet machine: `npm run playtest` and
  `node tools/brand/shoot-loading.mjs --measure --runs 3 --cold --trace`.
- **Playtest owner:** step 27 opens a second game page beside the first and waits 40 s
  (`tools/playtest.mjs` line 1526). A quiet warm load needs 9 to 19 s, a busy one more than 40 s.
  Please use the 120 s the other steps use.
- **Scatter owner:** the first play frame still spends about 70 ms in `scatter` (arrival burst).
  Filling First Camp on the title would remove it.
- Tried, not kept: compiling the scene's programs while terrain and scenery stream in. The compile
  phase fell from 5.6 to 2.5 s in one pair of runs, but the streaming took longer in the same runs
  and the machine was too busy to tell why. Worth a comparison on a quiet machine.

## ARRIVAL round: the white ground after Continue

### Cause

Not missing tiles, a placeholder or the salt pan. The white is the pale haze of the sky dome below
the horizon, seen through the ground. The terrain keeps old tiles on screen until all their
replacements are built; 4 km from the title view these are 1536 m wide with 32 m between vertices.
At a far spot their surface can lie above the camera. The camera then looks at back faces, which
are not drawn, and the jagged edges are the wide triangles.

| Evidence (before the fix, High, save at 31,3829 in the narrows) | Value |
|---|---|
| Tile drawn under the player | 1536 m |
| Drawn ground above the true ground | 12.2 m |
| Camera below the drawn ground | 5.4 m |
| Ground points ahead that had a tile | all |
| `terrain.stats.ready` right after the move | true for 4 to 5 frames (still the title's) |
| Terrain hidden on purpose (`--no-ground`) | the same grey-white sheet |

A node calculation over 1602 spots on High puts the camera under the drawn ground at 28 of them and
the player more than 1 m off it at 114. So most far spots only show floating feet, a few go white.

Second fault in the same frame: the camera moved after the world had updated, so the first frame
drew the sky dome from outside (a black disc) and scatter threw away First Camp's pavement.

### Tried and changed

- Waiting for tiles of the right size: up to the cap on this machine, at spots that already looked
  right (ember, High: 25 s). Now the heights are compared, and the allowance widens after 5 s.
- Freezing the whole clock: scatter merges its pavement on that clock, so the cliff foot had black
  gaps at the lift. Now only the frozen systems' clock stops.
- Cap 25 s: reached with tiles still arriving on this machine. Now 40 s; a dead worker is caught by
  the 8 s stall rule.

### Measurements (built game, headless Chrome, 1280x720)

The CPU was at or near 100 % with other browsers running: **all times are upper bounds.** "Black after
the move" is on top of the 600 ms fade.

| Start | Preset | Black after the move | Ended by | Wrong frames shown |
|---|---|---|---|---|
| Continue, narrows, before | High | 0.8 s | no wait | yes, white sheet |
| Continue, narrows | High | 24.5 s | ground | 0 |
| Continue, narrows (Escape and double click) | Medium | 14.6 s | ground | 0, pause dialog open |
| Continue, ember (before the camera change) | High | 5.4 s | ground | 0 |
| Continue, ember | Low | 7.8 s (2.7 s before the camera change) | ground | 0 |
| Continue, narrows, terrain worker dead | Medium | 8.9 s | stall, warning | 71, as expected |
| Begin, First Camp (double click) | High | 0.53 s, 2 waiting frames, no line | ground | 0 |
| Begin, First Camp | Low | 0.09 s, 2 waiting frames, no line | ground | 0 |

In every run the time of day did not move under the cover, and `tut:look` and `region:enter` came
after the lift.

### Playtest (busy machine, twice)

- First run: steps 19 to 22 failed because the script pressed M and Escape while the cover was
  still up. `tools/playtest.mjs` now waits for the cover after Begin and Continue
  (`coverLifted`); all four passed in the second run.
- 18 ride-reload fails in both runs (41 and 82 m from the saddle), as it did before this round (33 m).
  Likely the script: it notes the saddle before the reload, and the Waker runs on until the page
  closes and saves again. Step 22 restores the position to 0.01 m.
- 15 dismount failed in the second run only (camera 24.9 m from the Caller), cause not looked into.
- 25 all-beacons-finale failed in the second run only (terrain or far shadow not ready 20 s after a
  debug teleport). Totals: 21 of 27, then 23 of 27; no page errors.
- 27 no-debug: `#title.ready` not within its 40 s, as before.

### Open

- The wait on a quiet machine is not measured. It was the time to build about 200 tiles at the worst
  spots; the loading screen builds most of them now (next section).
- **Rocks owner:** black patches at cliff rims and in gaps between cliff pieces in the narrows. They
  are there in the settled frame too, so they are not an arrival problem.
- The far shadow bake is not waited for. `tools/shots.mjs` prints "terrain or far-shadow bake not
  ready after 15 s" for either of the two, so that line alone does not prove missing ground.
- The debug `teleport` moves the player without a cover, so captures taken right after it can still
  show the white sheet. No other relocation in play was found (no respawn, no cut on dismount).

### The saved spot built during loading (v2/release)

How it works: spec L10 and L11. One run each, built game, headless Chrome, 1280x720, High, save at
31,3829 in the narrows, **busy PC (CPU 67 to 100 %), so upper bounds and not a fair race**:

| | Black after the move | Tiles left at the lift | First drawn frame at the new spot |
|---|---|---|---|
| before | 17.0 s | 77 | 1536 m tile under the player, 12.4 m too high |
| after | 2.0 s | 58, all far | 48 m tile, right height |

All 227 pinned tiles were in before the rest of the load was, so they added no wait at the end. That
load took 114 s and ended with two soft caps (`caller`: head bake not finished; `frames`: not quiet).
The load time and soft caps of the "before" run were not recorded, so whether the extra worker load
slows the rest of the load is not known. What is left of the 2.0 s is the first frame at the new
place (1.4 s) and the pavement beside the rock.

## BRAND log

- First `logo.svg`, `logo-mark.svg`, `wordmark.svg` committed early (86cb982) so the loading
  screen can use `public/brand/logo.svg`; then the icons, manifest and card (d58a064), the
  head tags and check-release (97ccd3a), tests (cd4cdaf).
- Final geometry, palette and usage: `docs/brand.md`. Changes from spec B2 to B5, all found by
  rendering and looking:
  - Mark: drawing moved up 8 units to centre it in the 96 box; dune line 2.5 (was 3, too
    heavy next to the arc); wake shorter and lighter (`M62 76 C70 75.2 78 77 87 77`, 1.75,
    opacity 0.6).
  - Wordmark: miter spikes at A, N, W and K ran far past the cap line and baseline. The
    letters are now clipped to the band y -4..104 and slanted strokes extended 6 units past
    it, so every point is cut flat. Spacing: A–N and W–A each closed by 3 units.
  - Logo: mark at scale 2.3 (1.75 looked timid over an 806-wide wordmark).
  - Icon: mark at scale 4 (62% of the box) with a faint Ember glow; 3.3 read too small.
  - Social card: logo 640 wide (560 was thin at 160 px thumbnail width), tagline at y 412,
    dunes with more relief, small far arc at x 1000. PNGs are rendered with
    `--disable-lcd-text` so no colour fringes are baked into the text.
- `tools/check-release.mjs`: brand PNGs allowed in git and dist (`brand/*.png`,
  `brand/site.webmanifest`); `<link rel="canonical">` exempt from the remote-URL scan like the
  meta tags; og:image and twitter:image on the Pages base map to a file in dist/ that must
  exist and be a 1280×640 PNG (a real failure, not a warning). `npm run check-release` and
  `--strict` pass with no warning; a missing card and a 512×512 card both fail (tested).
- Head tags: title, description (no longer "desktop browsers, keyboard and mouse", per the
  plan), canonical, the four icon and manifest links, og:url, og:image with size and alt,
  twitter summary_large_image with image and alt. Only the head meta/link block was touched.
- Not done this round: the real screenshot behind the card.

### BRAND fixes (review round 1)

- Title screen: the old font-set serif SANDWAKE with the teal wake line in `#title .brand`
  is gone. `index.html` now carries the brand lockup inline
  (`svg.logo.sw-wordmark.sw-brand-logo`, the paths of `public/brand/logo.svg`, mark flush
  left over the S, ids `sw-title-*`); the sr-only h1 and the tagline are kept. It has the
  class `sw-wordmark`, so `src/ui/polish/wordmark.js` (`mountWordmark`) finds it and does
  not mount its serif wordmark; `placeDune` finds no `<text>` and returns through its own
  catch. One logotype on the loading screen and the title, no edit in the polish track's
  files. Inline `style="margin-left: 0"` cancels the polish rule's -5.4% (that offset was
  for the serif text's start inside its 1200 box). `tools/playtest.mjs` still finds
  `#title svg.logo`.
- Narrow portrait screens: one rule in the `index.html` inline style, under 600 px wide and
  portrait, widens `#title .brand` to min(72vw, 400px) when it holds the brand lockup and
  keeps the tagline on one line (tracking 0.3em). The polish column (46 to 52vw) left the
  lockup under 200 px at 390 px and wrapped "Call · Tether · Ride". Hand-over note for the
  polish track: if `src/ui/polish/title.css` takes this over, delete the rule in index.html.
  Seen but not ours: the foot-note wraps to two lines at 360 px.
- Manifest orientation `any` (was `landscape`, which would lock an installed phone copy).
- Favicon: `favicon.svg` is now the tab-size drawing with three wide segments that stay
  apart at 16 px; the five-segment drawing moved to `icon-any.svg` and feeds icon-192 and
  icon-512. New `favicon-16.png` and its link tag.
- `logo-light.svg`: dark-on-light lockup (Night strokes, Ember to Gold deep arc); usage in
  `docs/brand.md`.
- `tools/check-release.mjs` allowances beyond the card check, all needed for the build and
  release check to pass with the brand files: (1) tracked files may include
  `public/brand/*.png` (ALLOWED_TRACKED); (2) dist may include `brand/*.png` and
  `brand/site.webmanifest` (DIST_ALLOWED); (3) `<link rel="canonical">` is skipped by the
  remote-URL scan of HTML, like `<meta>` tags. The card check itself: og:image and
  twitter:image on the Pages base must map to a 1280×640 PNG in dist/.
- Captures (looked at): `shots/loading/title-desktop.png` (1600×900),
  `shots/loading/title-phone.png` (390×844), `shots/loading/title-small.png` (360×640),
  made with `node tools/brand/shoot-title.mjs`.

## README header block (draft; README.md itself is rewritten later with final screenshots)

```markdown
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/brand/logo.svg">
    <img src="public/brand/social-card.png" alt="Sandwake" width="440">
  </picture>
</p>

<p align="center">
  <b>Call the Waker. Ride the Vael Erg.</b><br>
  An original open-world desert game that runs in the browser.
</p>

<p align="center">
  <a href="https://micolekurt.github.io/sandwake/"><b>Play now</b></a>
  &nbsp;·&nbsp; free &nbsp;·&nbsp; no install &nbsp;·&nbsp; WebGL2
</p>

<p align="center">
  <img src="public/brand/social-card.png" alt="Sandwake: a gold segmented arc rising from a dune line, over dark dunes" width="820">
</p>
```

Notes for whoever rewrites the README: the logo is drawn for dark grounds, so the
`<picture>` shows the transparent logo only on GitHub's dark theme and the card (which has its
own dark ground) on the light theme; if the card below stays, the light theme shows it twice,
so then drop the second image or swap the fallback for a dark-plate logo; the card image
is replaced by a real screenshot when one exists; the credit line stays exactly as it is.
