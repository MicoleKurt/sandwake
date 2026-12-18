# UI package (wp/ui): notes for the integrator

Files owned and changed: `src/ui/hud.js`, `src/ui/menus.js`, `src/ui/styles.css`,
`src/game/tutorial.js`, `src/core/save.js`, `index.html`, `README.md`, `LICENSE`,
`public/favicon.svg`, `tests/ui-*.test.js`, `tools/views/ui.json`, this file.
Nothing else was edited. Every item below has a working fallback in the UI code.

## Action needed outside the UI files

1. **`src/core/settings.js`**: main (a2cf3a2) already has `hudScale: 1`,
   `reducedMotion: 'system'` and `musicSource: 'auto'` in `DEFAULT_SETTINGS`. This branch
   forked before that, so `menus.js` still fills any of the three that are `undefined` from
   `localStorage['sandwake.ui.v1']`. On main the core settings win and the side store is
   inert; delete `UI_DEFAULTS`/`UI_STORE` and `persistUi` in `menus.js` after the merge. `menus.js` also sets
   the derived key `reducedMotionResolved` (boolean) for optional consumers (camera shake).

2. **Audio system (`src/audio/audio.js`) — player-track API used by Settings.** The menus
   call, guarded:
   - `ctx.systems.audio.userTrack.setFile(file: File) → Promise<boolean>`: play and store
     the picked file (false = could not be played; the menu toasts
     "That file could not be played.").
   - `ctx.systems.audio.userTrack.remove() → Promise<void>`: delete the stored file.
   - `ctx.systems.audio.ui(name)` for `hover`, `select`, `back`, `slider` ticks.
   The file picker (`<input type=file>`) lives in `menus.js`. The current file name comes
   from the documented `music:user {name}` event (and `music:original`). Without
   `userTrack.setFile` the button is disabled and reads "Unavailable in this build".
   "Music source" writes the spec key `musicSource` (`'original'` = Original score,
   `'auto'` = My music) and mirrors it onto the older boolean `useUserMusic` for the
   foundation stub. Once the audio package reads `musicSource`, drop the mirror.

3. **Map system (`src/ui/map.js`)**:
   - Pause menu shows a **Map** button only if `ctx.systems.map.open()` exists.
   - Fog persistence uses `ctx.systems.map.getFog() → {w, h, bits, version}` and
     `setFog(w, h, bits)` (WP3 contract). Fallback: `ctx.state.fog.data` (a square
     `Uint8Array` 0..255, WP2 layout, thresholded at 128) and bumping `ctx.state.fog.rev`.
     If neither exists, the save omits `fog`.
   - Until a child is mounted in `#minimap-slot`, the HUD draws a 1 px ring and an ember
     north tick there (spec 5.2); both hide automatically (`:has()`) once the map mounts.
   - The HUD provides `#minimap-slot` (176 × 176 px, top right, inside `#hud-minimap`,
     hidden when setting `minimap` is false) for `createMinimap` to mount into.
   - **Tab**: both WP2 (minimap spec) and WP3 (HUD spec) say they toggle `minimap` on Tab.
     The HUD toggles only if the setting is unchanged 120 ms after the key press, so
     whichever package lands, exactly one toggle happens.

4. **New events** (add to PLAN 6.3): `ui:photo {on}` (photo mode, emitted by the HUD) and
   `save:loaded {data}` (emitted after Continue restored state). `ctx.world.north` is read
   if present, else north = −Z.

5. **Objectives**: on Continue, `save.apply` writes `known`/`lit` straight onto
   `ctx.state.objectives.beacons` and recomputes `litCount`, then emits `save:loaded`.
   If the objectives system keeps its own copy it should resync on `save:loaded`.

6. **Shots harness**: `tools/shots.mjs` clicks the page centre to start; with the real
   title screen that click lands on the vista (no button), and the harness then forces
   `mode = 'foot'`, which the menus handle (title hides). Nothing to change.

## Debug helpers (with `?debug=1`)

`ctx.debug.ui.title()` returns to the title vista, `ctx.debug.ui.pause(panel?)` opens the
pause dialog (`'settings'` or `'credits'`), `ctx.debug.ui.card(id, name)` shows a region
title card now.

## Flow summary

- Title: Continue (only with a valid save), Begin (asks before erasing a save), Settings,
  Credits. Buttons wait for `terrain.stats.ready` (10 s fallback) while the vista fades in.
- Begin/Continue request pointer lock inside the gesture, fade to black, then
  `startGame` (Continue: `save.apply(data)`, which calls `startGame` with `continued:true`).
- Pause: Esc/P, or losing pointer lock in play. Resume re-locks first; if the browser
  refuses (too soon after Esc) it stays paused and shows "Click to resume".
- Quit to title and Reset progress reload the page (after saving / clearing), which
  guarantees every system starts clean. `save.clear()` suppresses every later write,
  including the `pagehide` save the reload triggers, until the next `game:start`.
- The inline "Start over?" confirm puts Cancel first (where Begin was), marks it as the
  default, and ignores clicks for 450 ms after opening, so a double-click on Begin
  cannot erase a save.
- The HUD's surge glow follows `worm:surge:start` / `worm:surge:end` (cleared on
  `ride:dismount` and `game:start`), not the Shift key.
