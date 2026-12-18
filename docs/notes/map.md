# Map package: notes for the integrator

Files: `src/ui/map.js`, `src/ui/minimap.js`, `src/ui/map.css`, `tests/map-*.test.js`,
`tools/views/map.json`, plus two files outside the original owned list that need your
explicit acceptance:

- `src/ui/map-survey.js`: the pure survey (sampling, shading, hachures, tiles, label layout)
  and the entry point of the survey Web Workers. A module Worker needs its own file, and
  `map.js` cannot be that file because it imports `map.css` and touches the DOM. Vite emits
  it as `dist/assets/map-survey-*.js`.
- `docs/notes/map.md`: this note. Fold the contract table into PLAN 6 when merging.

No shared file was edited.

## Contracts this package adds (please add to PLAN 6 when merging)

| Addition | Where | Notes |
|---|---|---|
| `ctx.state.fog = { w: 256, h: 256, data: Uint8Array(65536), rev }` | created by the map system if absent | one cell is 46.875 m, 0 unseen, 255 seen; `rev` bumps on every change |
| `ctx.systems.map.getFog()` → `{ w, h, bits, version }`, `setFog(w, h, bits)` | WP3 save contract (wp3 spec, table at the top) | `bits` is 0/1 per cell; `getFog()` is cached per `version`, cheap to poll |
| `ctx.systems.map.encodeFog()` / `loadFog(str)` and pure `encodeFog(data)` / `decodeFog(str)` exports | WP2 spec 9.6 format (`'F1.' + base64(LEB128 runs)`) | either pair works; WP3 may keep its own RLE and use `getFog/setFog` |
| `ctx.systems.map.open()`, `close()`, `isOpen`, `progress` | public methods | `progress` 0..1 for the survey |
| events `map:open`, `map:close` | emitted by the map | for the paper sound in the WP3 audio spec |
| `ctx.systems.hud.ownsTab === true` (read) | optional flag on the HUD system | when set, or when `#hud-minimap` exists, the map leaves Tab to the HUD |
| `ctx.debug.map` = `{ open, close, finish, finishTiles, quality(name), resetFog, revealAll, journey(route), focus(x, z, zoom), focusRegion(name, zoom), stats }` | only with `?debug=1` | `finish()` completes the survey and the minimap detail tile synchronously; `quality('high')` rebuilds the sheet at 2048 px (the shots harness's `?quality=` flag is not read by anything in `src`) |

## Things other packages must do (each has a working fallback here)

1. **WP3 save / Continue**: on Continue, call `ctx.systems.map.setFog(w, h, bits)` (or
   `loadFog(str)`) after `startGame(..., {continued: true})`. A `game:start` with
   `continued: false` resets the fog to the First Camp disc, so a new game never inherits
   old fog. Without a save system the fog lives for the session only.
2. **Tab**: the map polls `ctx.input.pressed('Tab')` in its update (the keydown is
   `preventDefault`ed by `input.js` under pointer lock, so a DOM listener never sees it) and
   toggles `settings.minimap` in play modes. It stands down when the HUD declares ownership
   (`ctx.systems.hud.ownsTab = true`) or provides `#hud-minimap`. If WP3's HUD provides the
   slot it must toggle the setting itself (`input.pressed('Tab')` works the same way).
   Verified in Chrome under real pointer lock: each Tab press flips the setting once.
3. **WP3 HUD, slot**: the minimap mounts in `#hud-minimap` (or `#minimap-slot`), fills it
   with CSS and re-measures through a ResizeObserver, so a slot that is hidden when the
   systems are created (WP3's nav group in title mode) is sized correctly once shown. It
   draws its own brass rim and north tick, so the HUD's own ring and tick are redundant over
   it.
4. **Pause and Esc**: while the chart is open the map catches `KeyM` and `Escape` in the
   capture phase on `window`, so Esc closes the chart instead of pausing. If something
   pauses under the chart (`pauseGame` from P or window blur), the chart hides and keeps the
   play mode to return to; when `resumeGame` puts the mode back to `'map'` the chart shows
   again and M or Esc closes it as usual. Regression test in `tests/map-modes.test.js`;
   also driven in Chrome with `pauseGame`/`resumeGame` from `flow.js`.
5. **WP2 scatter**: symbols come from `ctx.systems.scatter.landmarks = [{ type, x, z }]`
   (WP2 spec 3.3). Types are matched by substring: rib/skeleton, ruin/arch/column,
   wreck/caravan, cairn, bloom, palm/oasis. They are vector-drawn and only where the fog
   is lifted. Absent list: no symbols, nothing breaks.
6. **Quality**: the relief size follows `ctx.quality` (`level ?? name ?? preset`) at boot
   and `quality:change` afterwards: 1024 px at Low and Medium, 2048 px at High and Ultra. A
   new size is built behind the old sheet and swapped in when done.
7. **Waker heading**: the marker turns with the Waker's actual motion; when it is not
   moving it falls back to the WP1 convention `forward = (sin h, cos h)`. While riding, the
   minimap and chart draw one combined rider mark instead of the arrow over the chevron.

## How the survey runs

- Up to four module Workers (`hardwareConcurrency - 2`, at least one) sample `heightAt`
  (1025² nodes, 11.7 m) and `surfaceAt` / `regionAt` (513², with weight-blended region
  washes), then each receives the assembled grids in 1 MB pieces, one piece per frame. The
  first worker also lays out the region names.
- The sheet is shaded by the workers in bands, decoded to `ImageBitmap` in the worker and
  drawn on the main thread with one `drawImage` per band. Hachures, decoration (one element
  per frame) and label placement (one region per frame) follow on the main thread.
- Once the view magnifies the sheet past 1.3x its own pixels (about 1.6x zoom at Medium
  on a 900 px tall screen) the chart is re-shaded at screen resolution in 256 px tiles by the
  workers (fresh `heightAt` samples, own cast shadows), and contours, crests and hachures
  are stroked per tile. The minimap uses a 400 px tile at 4 m per pixel the same way.
- Without Worker support everything runs on the main thread in time slices (the unit tests
  drive this path).

## Budgets measured (headless Chrome on a busy machine, 1600 x 900)

Frame costs are the map system's `update()` time per frame, from a per-frame trace.

- Title screen: worst frame 3.2 ms at Medium and at High, no frame over 6 ms.
- Starting play at once: worst frames 7-15 ms at Medium and 9-20 ms at High, all from the
  minimap's first draws (first upload of the sheet and the progressive fog rebuild), not
  from the survey itself.
- Ready (sheet, hachures, labels done): 3.5-6.5 s at Medium and 5-9.8 s at High. The runs
  were at 5-30 fps because other heavy jobs shared the machine, and readiness scales with
  the CPU the workers get, so these are pessimistic; the earlier main-thread survey needed
  16 s on the same kind of run.
- The fonts the chart and minimap letter with are resolved once at boot (10-17 ms in that
  loading frame) so the first measure or draw never lands in a play frame.
- Memory at Medium: sheet 1216² + veil 1024² + scratch canvases + up to 72 zoom tiles of
  256², about 35 MB of canvas at most.
